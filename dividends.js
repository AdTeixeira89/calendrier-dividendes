/* ==================================================================
   dividends.js — MOTEUR CENTRAL des dividendes (module PUR : ni DOM, ni stockage ; testé sous Node).

   Trois catégories indépendantes :
     A. PERÇU       versements réellement crédités : relevés / CSV importés des courtiers, ou saisie manuelle.
                    C'est la SEULE source de « Dividendes perçus » (aucune estimation n'y entre jamais).
     B. DÛ          droits théoriques : quantité détenue la veille du détachement (achats / ventes datés) × dividende de marché.
                    Calculé à la demande (Engine.dividendProposals), jamais stocké dans les versements.
     C. PRÉVISION   versements futurs estimés (Engine.runRate / buildEvents). Calculé à la demande.

   Ce module : classification A, totaux (brut / retenue / net, par courtier, par entreprise, par mois), import idempotent
   (identifiant stable, compte rendu), migration réversible des anciennes données.
   Rien n'est inventé : un net ou une retenue inconnus restent inconnus (signalés), jamais remplacés par le brut.
   ================================================================== */
(function (root) {
  'use strict';
  const Ledger = (typeof require === 'function' && typeof module !== 'undefined' && !root.Ledger) ? require('./ledger.js') : root.Ledger;
  const r2 = (x) => Math.round(x * 100) / 100;
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const dateOf = (p) => p.payDate || p.exDate || null;
  const cents = (v) => Math.round(num(v) * 100);
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); };

  /* ---------- A. classification ---------- */
  /* Un versement est PERÇU s'il vient d'un courtier (relevé, CSV) ou d'une saisie de l'utilisateur.
     Les estimations (« market-history »), les brouillons générés (« auto ») et tout versement marqué « à vérifier » ne le sont jamais. */
  function isReal(p) {
    if (!p || p.estimated || p.verified === false) return false;
    return p.source !== 'auto' && p.source !== 'market-history';
  }
  /* Un versement est un DIVIDENDE sauf s'il porte une autre nature (kind) : l'indemnité de rompus d'une attribution d'actions gratuites est un revenu perçu,
     compté dans les totaux et visible dans l'historique sous son vrai libellé, mais exclue des analyses propres aux dividendes (rapprochement, délais, dû, calendrier). */
  const isDividend = (p) => isReal(p) && p.kind !== 'rompu';
  const ROMPU_CAT = 'Indemnisation des rompus', ROMPU_TYPE = 'Indemnisation de fractions d\'actions';
  const knownIds = (state) => new Set((state.holdings || []).concat(state.archive || []).map((h) => h.id));
  /* Versements perçus rattachés à une position existante (un versement orphelin n'est jamais compté). */
  /* INDEMNITÉ DE ROMPUS : une écriture par clé (opération × position) ; montant nul ou vide = écriture supprimée. Idempotent. */
  function setRompu(state, spec, deps) {
    state.payments = state.payments || [];
    const i = state.payments.findIndex((p) => p.kind === 'rompu' && p.rompuKey === spec.key), amt = spec.amount == null || spec.amount === '' ? null : Number(spec.amount);
    if (amt === null || !(amt > 0)) { if (i >= 0) state.payments.splice(i, 1); return { ok: true, removed: i >= 0 }; }
    const h = (state.holdings || []).concat(state.archive || []).find((x) => x.id === spec.holdingId); if (!h) return { ok: false, error: 'Position introuvable.' };
    const base = { holdingId: h.id, ticker: h.displayTicker || h.ticker || '', name: h.name || '', exDate: null, payDate: spec.date || null, qty: null, perShare: null, gross: r2(amt), tax: null, fees: null, net: r2(amt),
      currency: h.costCurrency || h.currency || 'EUR', source: 'manual', verified: true, kind: 'rompu', category: ROMPU_CAT, rompuType: ROMPU_TYPE, dateKnown: !!spec.date,
      label: spec.label || ('Régularisation rompus ' + (h.name || h.ticker || '') + ' ' + String(spec.date || spec.year || '').slice(0, 4)).trim(), rompuKey: spec.key };
    if (i >= 0) { state.payments[i] = Object.assign({}, state.payments[i], base); return { ok: true, updated: true, id: state.payments[i].id }; }
    const p = Object.assign({ id: deps.uid(), origin: { broker: '', file: 'saisie : indemnité de rompus', at: (deps && deps.today) || '' } }, base); state.payments.push(p); return { ok: true, added: true, id: p.id };
  }
  /* Saisie d'une indemnisation de rompus INDÉPENDANTE d'une attribution enregistrée (virement reçu : « ROMPUS AIR LIQUIDE 2026 »). Date exacte facultative : sans date, l'année seule est
     conservée (date de repère au 1er janvier, marquée « à compléter » : dateKnown = false). Catégorie propre : jamais un dividende, jamais une action gratuite ; ne touche ni la quantité ni le PRU. */
  function addRompu(state, spec, deps) {
    const h = (state.holdings || []).concat(state.archive || []).find((x) => x.id === spec.holdingId); if (!h) return { ok: false, error: 'Position introuvable.' };
    const amt = Number(spec.amount); if (!(amt > 0)) return { ok: false, error: 'Indiquez le montant encaissé.' };
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(spec.date || '')) ? spec.date : null, year = String(spec.year || '').match(/^\d{4}$/) ? String(spec.year) : (date ? date.slice(0, 4) : '');
    if (!date && !year) return { ok: false, error: 'Indiquez une date ou au moins l\'année.' };
    state.payments = state.payments || [];
    const key = spec.key || ('manual:' + (spec.id || deps.uid())), ex = state.payments.find((p) => p.kind === 'rompu' && (p.rompuKey === key || (spec.id && p.id === spec.id)));
    const label = spec.label && String(spec.label).trim() ? String(spec.label).trim() : 'Régularisation rompus ' + (h.name || h.ticker || '') + ' ' + year;
    const base = { holdingId: h.id, ticker: h.displayTicker || h.ticker || '', name: h.name || '', exDate: null, payDate: date || (year + '-01-01'), qty: null, perShare: null, gross: r2(amt), tax: null, fees: null, net: r2(amt),
      currency: spec.currency || h.costCurrency || h.currency || 'EUR', source: 'manual', verified: true, kind: 'rompu', category: ROMPU_CAT, rompuType: ROMPU_TYPE, dateKnown: !!date, year, label, rompuKey: key, note: spec.note || undefined };
    if (ex) { Object.assign(ex, base); return { ok: true, updated: true, id: ex.id }; }
    const p = Object.assign({ id: deps.uid(), origin: { broker: '', file: 'saisie : indemnisation des rompus', at: (deps && deps.today) || '' } }, base); state.payments.push(p); return { ok: true, added: true, id: p.id };
  }
  const rompuPayments = (state) => realPayments(state).filter((p) => p.kind === 'rompu');
  function realPayments(state) { const k = knownIds(state); return (state.payments || []).filter((p) => isReal(p) && k.has(p.holdingId)); }
  /* Anciennes estimations encore présentes dans les versements, ou déjà rangées dans state.estimates. */
  function estimatesOf(state) { return (state.payments || []).filter((p) => !isReal(p)).concat(state.estimates || []); }

  /* Montants normalisés d'un versement : retenue et net restent null s'ils ne sont pas connus. */
  function amounts(p) {
    const gross = num(p.gross), fees = p.fees == null ? 0 : num(p.fees);
    let tax = p.tax == null ? null : Math.abs(num(p.tax)), net = p.net == null ? null : num(p.net);
    if (net === null && tax !== null) net = gross - tax - fees;
    if (tax === null && net !== null) tax = Math.max(0, gross - net - fees);
    return { gross, tax, net };
  }

  /* ---------- totaux ---------- */
  const brokerName = (state, h) => { const a = h && (state.accounts || []).find((x) => x.id === h.account); return a ? a.name : 'Sans compte'; };
  const companyKey = (state, h, p) => {
    const isin = h ? Ledger.canon(state.isinAlias || {}, Ledger.holdingIsin(h)) : '';
    return isin ? 'i:' + isin : 'n:' + Ledger.norm((h && h.name) || p.name || p.ticker || '?').replace(/ /g, '');
  };
  /* o : { from, to (ISO, inclus), ids (Set d'ids de positions | null), accounts (Set d'ids de comptes | null), convert(v, cur) → nombre | null, year (pour la série mensuelle) }
     Retourne les totaux convertis + le détail. Les montants non convertibles (taux absent) sont comptés à part, jamais ignorés en silence. */
  function summary(state, o) {
    o = o || {}; const convert = o.convert || ((v) => v), insts = new Map((state.holdings || []).concat(state.archive || []).map((h) => [h.id, h]));
    const out = { count: 0, gross: 0, tax: 0, net: 0, taxUnknown: 0, netUnknown: 0, netUnknownGross: 0, unconverted: 0, byBroker: [], byCompany: [], byMonth: [], items: [], rompu: { count: 0, gross: 0, items: [] } };
    const brokers = new Map(), cos = new Map(); if (o.year) for (let m = 0; m < 12; m++) out.byMonth.push({ gross: 0, tax: 0, net: 0, count: 0 });
    const bump = (t, a) => { t.count++; t.gross += a.g; if (a.t !== null) t.tax += a.t; if (a.n !== null) t.net += a.n; };
    realPayments(state).forEach((p) => {
      const d = dateOf(p); if (!d || (o.from && d < o.from) || (o.to && d > o.to)) return;
      const h = insts.get(p.holdingId); if (o.ids && !o.ids.has(p.holdingId)) return; if (o.accounts && !(h && o.accounts.has(h.account))) return;
      const am = amounts(p), cur = p.currency || (h && h.currency) || 'EUR', g = convert(am.gross, cur);
      if (p.kind === 'rompu') { if (g !== null) { out.rompu.count++; out.rompu.gross += g; out.rompu.items.push({ id: p.id, holdingId: p.holdingId, date: d, gross: g, label: p.label, dateKnown: p.dateKnown !== false }); } return; }       // catégorie séparée : hors dividendes
      if (g === null) { out.unconverted++; return; }
      const t = am.tax === null ? null : convert(am.tax, cur), n = am.net === null ? null : convert(am.net, cur);
      const a = { g, t, n }; out.count++; out.gross += g; if (t === null) out.taxUnknown++; else out.tax += t; if (n === null) { out.netUnknown++; out.netUnknownGross += g; } else out.net += n;
      const bn = brokerName(state, h), bk = h ? h.account || '' : '', ck = companyKey(state, h, p);
      const b = brokers.get(bk) || { id: bk, name: bn, count: 0, gross: 0, tax: 0, net: 0 }; brokers.set(bk, b); bump(b, a);
      const c = cos.get(ck) || { key: ck, name: (h && h.name) || p.name || p.ticker || '—', count: 0, gross: 0, tax: 0, net: 0, ids: new Set(), brokers: new Set() }; cos.set(ck, c); bump(c, a); c.ids.add(p.holdingId); c.brokers.add(bn);
      if (o.year && d.slice(0, 4) === String(o.year)) { const m = out.byMonth[Number(d.slice(5, 7)) - 1]; bump(m, a); }
      out.items.push({ id: p.id, holdingId: p.holdingId, companyKey: ck, broker: bn, date: d, currency: cur, gross: am.gross, tax: am.tax, net: am.net, grossC: g, taxC: t, netC: n, origin: p.origin || null, source: p.source || 'manual', extId: p.extId || null });
    });
    out.byBroker = Array.from(brokers.values()).sort((x, y) => y.gross - x.gross);
    out.byCompany = Array.from(cos.values()).map((c) => Object.assign(c, { ids: Array.from(c.ids), brokers: Array.from(c.brokers) })).sort((x, y) => y.gross - x.gross);
    out.items.sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
    ['gross', 'tax', 'net', 'netUnknownGross'].forEach((k) => { out[k] = r2(out[k]); });
    return out;
  }

  /* B. Droits théoriques non encore enregistrés (calcul à la demande ; Engine.dividendProposals reconstitue la quantité à chaque détachement). */
  function entitled(state, today, uid, opt) {
    const E = root.Engine || (typeof require === 'function' ? require('./engine.js') : null);
    return E.dividendProposals(state, today, uid || (() => 'x'), opt || {});
  }

  /* ---------- rattachement d'un versement sans date de détachement à SON détachement ----------
     Un versement ne se rattache qu'à UN détachement : le dernier détachement connu qui le précède (≤ date de paiement, 45 jours au plus), jamais un mois voisin.
     Univers des détachements : historique de marché de la position + détachements déjà portés par ses versements + ceux fournis. Montants : écart de 25 % au plus (prime de fidélité, change). */
  const DAY = 86400000, days = (d) => Date.parse(d) / DAY, LAG_MAX = 45, TOL = 0.25;
  const exUniverse = (state, holdingId, extra) => {
    const h = (state.holdings || []).concat(state.archive || []).find((x) => x.id === holdingId), set = new Set(extra || []);
    if (h && h.divHist && Array.isArray(h.divHist.items)) h.divHist.items.forEach((it) => { if (it && it[0]) set.add(it[0]); });
    (state.payments || []).forEach((p) => { if (p.holdingId === holdingId && p.exDate) set.add(p.exDate); });
    return Array.from(set).sort();
  };
  const exOfPayDate = (payDate, exs) => { let best = null; if (!payDate) return null; exs.forEach((e) => { if (e <= payDate && days(payDate) - days(e) <= LAG_MAX && (!best || e > best)) best = e; }); return best; };
  const close = (a, b) => !(a > 0) || !(b > 0) || Math.abs(a - b) <= TOL * Math.max(a, b);
  /* Le versement p (déjà enregistré) couvre-t-il le détachement ex de la position (dû de montant gross / perShare par titre) ? */
  function covers(state, p, row, universe) {
    if (!p || p.holdingId !== row.holdingId || p.kind === 'rompu') return false;
    if (p.exDate) return p.exDate === row.exDate;
    if (exOfPayDate(p.payDate, universe) !== row.exDate) return false;
    const ps = num(p.perShare) > 0 ? num(p.perShare) : (num(p.qty) > 0 ? num(p.gross) / num(p.qty) : null);
    return ps !== null && num(row.perShare) > 0 ? close(ps, num(row.perShare)) : close(num(p.gross), num(row.gross));
  }

  /* ---------- import idempotent ----------
     incoming : [{ account, holdingId, isin, name, payDate, currency, gross, tax, net, qty, perShare, brokerId (identifiant du courtier, sinon null), origin }]
     Identifiant stable : l'identifiant du courtier s'il existe ; sinon une empreinte (compte, ISIN ou nom, date, devise, brut, retenue) + n° d'occurrence DANS le fichier,
     de sorte que deux versements légitimes identiques (même montant, même date) sont conservés tous les deux, et qu'un fichier réimporté redonne les mêmes identifiants. */
  function stableIds(items, prefix) {
    const seen = {}, seenB = {};
    items.forEach((it) => {
      if (it.brokerId) {      // identifiant du courtier, préfixé par le compte (deux courtiers peuvent réutiliser le même) ; répété dans un fichier : n° d'occurrence
        const base = 'b:' + (it.account || (it.origin && it.origin.broker) || '') + ':' + it.brokerId; seenB[base] = (seenB[base] || 0) + 1;
        it.extId = seenB[base] > 1 ? base + '#' + seenB[base] : base; it.legacyExt = it.brokerId; if (seenB[base] > 1) it.repeatedId = true; return;
      }
      const base = [it.account || '', it.isin || Ledger.norm(it.name || ''), it.payDate, it.currency || '', cents(it.gross), it.tax == null ? '' : cents(it.tax)].join('|');
      seen[base] = (seen[base] || 0) + 1; it.extId = (prefix || 'fp') + ':' + hash(base) + ':' + seen[base];
    });
    return items;
  }
  /* Rapprochement avec l'existant (pur) : { fresh, known, updated, ignored, anomalies }.
     1. même identifiant → connu (ou mis à jour si un montant a changé, avec historique des révisions) ;
     2. identifiant d'ancien format (opts.legacyIds(it) → liste) ou même position + même date + même devise + même brut → adopté (l'ancien versement reçoit l'identifiant) ;
     3. sinon nouveau. Jamais de suppression, jamais de rapprochement « à peu près » entre deux versements réels. */
  function reconcile(state, incoming, opts) {
    opts = opts || {}; const res = { fresh: [], known: [], updated: [], adopted: [], ignored: [], anomalies: [], repeated: 0 };
    const real = (state.payments || []).filter(isReal), byExt = new Map(), byPrev = new Map(); real.forEach((p) => { if (p.extId) byExt.set(p.extId, p); (p.prevExtIds || []).forEach((x) => byPrev.set(x, p)); });
    const used = new Set();
    const ok = (it) => it.payDate && num(it.gross) > 0 && it.holdingId;
    // versements existants déjà désignés par leur identifiant dans ce fichier : une correction ne peut jamais en prendre un autre ligne
    const claimed = new Set(); incoming.forEach((it) => { if (ok(it) && byExt.has(it.extId)) claimed.add(byExt.get(it.extId).id); });
    const core = (x) => [x.holdingId, x.payDate, x.currency || '', cents(x.gross)].join('|');
    incoming.forEach((it) => {
      if (it.repeatedId) res.repeated++;
      if (!ok(it)) { res.ignored.push({ item: it, reason: !it.payDate ? 'date manquante' : !(num(it.gross) > 0) ? 'montant brut nul ou manquant' : 'position introuvable' }); return; }
      let ex = byExt.get(it.extId), how = 'id';
      if (!ex && it.legacyExt) {        // ancien format : identifiant du courtier sans préfixe, accepté sauf si le courtier d'origine est connu et différent
        const lx = byExt.get(it.legacyExt); if (lx && !used.has(lx.id) && !(it.origin && it.origin.broker && lx.origin && lx.origin.broker && lx.origin.broker !== it.origin.broker)) { ex = lx; how = 'legacy'; }
      }
      if (!ex && opts.legacyIds) for (const id of opts.legacyIds(it)) { ex = byExt.get(id); if (ex) break; }
      if (!ex && it.brokerId && it.origin && it.origin.broker) {      // même courtier, même identifiant, mais rangé dans un autre compte du même courtier : c'est le même versement (il suit la position désignée)
        ex = real.find((p) => !used.has(p.id) && p.brokerRef === it.brokerId && p.origin && p.origin.broker === it.origin.broker && p.holdingId !== it.holdingId); if (ex) how = 'relink';
      }
      if (!ex && byPrev.has(it.extId)) { res.ignored.push({ item: it, reason: 'version remplacée par une correction ultérieure du courtier' }); return; }
      if (!ex) { ex = real.find((p) => !used.has(p.id) && !p.extId && p.holdingId === it.holdingId && p.payDate === it.payDate && (p.currency || '') === (it.currency || '') && cents(p.gross) === cents(it.gross)); how = 'adopt'; }
      if (!ex && !it.brokerId) {      // CORRECTION du courtier : même position, date, devise et brut, retenue différente, et l'ancienne ligne n'est plus dans le fichier → elle est remplacée
        ex = real.find((p) => !used.has(p.id) && !claimed.has(p.id) && p.extId && !/^b:/.test(p.extId) && !p.calculated && core(p) === core(it)); if (ex) how = 'correct';
      }
      if (!ex) {       // versement CALCULÉ (sans relevé) : le relevé réel du MÊME détachement le remplace (dernier détachement avant le paiement, montant comparable) ; jamais le mois voisin
        const calcs = real.filter((p) => p.calculated && !used.has(p.id) && p.holdingId === it.holdingId && (p.currency || '') === (it.currency || '') && p.exDate);
        if (calcs.length) {
          const ex0 = it.exDate || exOfPayDate(it.payDate, exUniverse(state, it.holdingId, calcs.map((c) => c.exDate).concat(it.exDate ? [it.exDate] : [])));
          const c = calcs.find((p) => p.exDate === ex0 && (it.exDate ? true : days(it.payDate) - days(p.exDate) <= LAG_MAX));
          const ps = c && num(c.perShare) > 0 ? num(c.perShare) : null, ips = num(it.perShare) > 0 ? num(it.perShare) : (num(it.qty) > 0 ? num(it.gross) / num(it.qty) : null);
          if (c && (ps !== null && ips !== null ? close(ps, ips) : close(num(c.gross), num(it.gross)))) { ex = c; how = 'calc'; }
        }
      }
      if (ex && used.has(ex.id)) { res.anomalies.push({ item: it, reason: 'versement déjà rapproché d\'une autre ligne du fichier' }); ex = null; how = ''; }
      if (!ex) { res.fresh.push(it); return; }
      used.add(ex.id);
      const diff = []; if (how === 'calc') diff.push('calculated'); if (cents(ex.gross) !== cents(it.gross)) diff.push('gross'); if ((ex.tax == null) !== (it.tax == null) || (it.tax != null && cents(ex.tax) !== cents(it.tax))) diff.push('tax');
      if (ex.net != null && it.net != null && cents(ex.net) !== cents(it.net)) diff.push('net');
      if (ex.currency && it.currency && ex.currency !== it.currency) diff.push('currency');
      if (ex.qty != null && it.qty != null && Math.abs(num(ex.qty) - num(it.qty)) > 1e-9) diff.push('qty');
      if (ex.payDate !== it.payDate) diff.push('payDate'); if (ex.holdingId !== it.holdingId) diff.push('holdingId');
      if (how === 'correct') diff.push('correction');
      if (how === 'adopt' || (how === 'legacy' && !diff.length)) res.adopted.push({ id: ex.id, item: it }); else if (!diff.length) res.known.push({ id: ex.id, item: it }); else res.updated.push({ id: ex.id, item: it, diff });
    });
    return res;
  }
  /* DIVIDENDES CALCULÉS (position sans relevé du courtier, ex. actions au nominatif pur) : les « dus » (quantité détenue la veille du détachement × dividende par titre de marché,
     Engine.dividendProposals) sont enregistrés comme versements reçus, marqués « calculé » (calculated:true + base du calcul), modifiables et supprimables.
     Idempotent : un détachement déjà couvert par un versement réel n'est jamais enregistré une seconde fois. Quand un relevé réel du courtier arrive ensuite (import), il REMPLACE le
     versement calculé du même détachement (reconcile) : jamais de double compte. */
  function recordDue(state, rows, deps) {
    deps = deps || {}; const now = deps.today || new Date().toISOString().slice(0, 10); let added = 0; const ids = [];
    state.payments = state.payments || []; const known = state.payments.filter(isReal);
    (rows || []).forEach((r) => {
      if (!r || !r.holdingId || !(num(r.gross) > 0) || !r.exDate) return;
      const uni = exUniverse(state, r.holdingId, (rows || []).filter((x) => x && x.holdingId === r.holdingId && x.exDate).map((x) => x.exDate));
      if (known.some((p) => covers(state, p, r, uni))) return;       // déjà couvert : même détachement, ou relevé sans date de détachement rattaché à celui-ci
      const p = { id: deps.uid(), holdingId: r.holdingId, ticker: r.ticker || '', name: r.name || '', exDate: r.exDate, payDate: null, qty: r.qty == null ? null : r.qty, perShare: r.perShare == null ? null : r.perShare,
        gross: r2(num(r.gross)), tax: r.tax == null ? null : r2(num(r.tax)), taxEstimated: r.tax != null && r.taxEstimated !== false ? true : undefined, fees: null, net: r.net == null ? null : r2(num(r.net)), currency: r.currency || 'EUR', source: 'manual', verified: true,
        calculated: true, basis: { perShare: r.perShare == null ? null : r.perShare, qty: r.qty == null ? null : r.qty, bonus: r.bonus > 0 ? r.bonus : undefined, from: 'market-history', at: now }, origin: { broker: deps.broker || '', file: 'calculé : quantité détenue × dividende de marché', at: now } };
      state.payments.push(p); known.push(p); added++; ids.push(p.id);
    });
    return { added, ids };
  }
  /* Applique un rapprochement : ajoute les nouveaux, met à jour les modifiés (révision conservée), donne l'identifiant aux adoptés. Retourne le compte rendu. */
  function applyReconcile(state, res, ctx) {
    ctx = ctx || {}; const uid = ctx.uid, now = ctx.at || new Date().toISOString(), importId = ctx.importId || null;
    const byId = new Map((state.payments || []).map((p) => [p.id, p]));
    const build = (it) => ({ id: uid(), holdingId: it.holdingId, ticker: it.ticker || '', name: it.name || '', exDate: it.exDate || null, payDate: it.payDate, qty: it.qty == null ? null : it.qty, perShare: it.perShare == null ? null : it.perShare,
      gross: r2(num(it.gross)), tax: it.tax == null ? null : r2(Math.abs(num(it.tax))), fees: null, net: it.net == null ? null : r2(num(it.net)), currency: it.currency, source: it.source || 'csv', verified: true, extId: it.extId, brokerRef: it.brokerId || undefined,
      amountBasis: it.amountBasis, origin: Object.assign({ importId, at: now }, it.origin || {}) });
    res.fresh.forEach((it) => { state.payments.push(build(it)); });
    res.adopted.forEach(({ id, item }) => { const p = byId.get(id); if (!p) return; p.extId = item.extId; p.origin = p.origin || Object.assign({ importId, at: now }, item.origin || {}); });
    res.updated.forEach(({ id, item, diff }) => {
      const p = byId.get(id); if (!p) return;
      p.revisions = (p.revisions || []).concat([{ at: now, importId, extId: p.extId || null, before: { gross: p.gross, tax: p.tax, net: p.net, payDate: p.payDate, holdingId: p.holdingId, currency: p.currency || null, qty: p.qty == null ? null : p.qty } }]);
      if (p.extId && p.extId !== item.extId) p.prevExtIds = (p.prevExtIds || []).concat([p.extId]);     // l'ancienne version du relevé n'est pas recréée si on la réimporte
      p.gross = r2(num(item.gross)); p.tax = item.tax == null ? null : r2(Math.abs(num(item.tax))); p.net = item.net == null ? null : r2(num(item.net)); p.payDate = item.payDate; p.extId = item.extId;
      if (diff.indexOf('currency') >= 0 && item.currency) p.currency = item.currency;
      if (diff.indexOf('qty') >= 0 && item.qty != null) { p.qty = item.qty; if (item.perShare != null) p.perShare = item.perShare; }
      // même versement (même identifiant du courtier) mais position différente : il suit la position désignée par le fichier (ex. opérations replacées dans le bon portefeuille)
      if (diff.indexOf('calculated') >= 0) { delete p.calculated; delete p.basis; }
      if (diff.indexOf('holdingId') >= 0) { p.holdingId = item.holdingId; if (item.account) p.account = item.account; if (item.ticker) p.ticker = item.ticker; if (item.name) p.name = item.name; }
    });
    return { fresh: res.fresh.length, known: res.known.length, updated: res.updated.length, adopted: res.adopted.length, ignored: res.ignored.length, anomalies: res.anomalies.length, repeated: res.repeated || 0 };
  }

  /* Délai « détachement → paiement » appris des versements RÉELS de chaque position (médiane des 6 derniers), puis calendrier de paiement recalculé.
     Les versements ne sont jamais modifiés : seule la prévision de date en profite. Sans versement réel, le délai par défaut (10 j) reste indicatif. */
  function learnPayLags(state, M, nowISO) {
    const today = nowISO || new Date().toISOString().slice(0, 10), dn = (s) => Date.parse(s) / 86400000; let changed = 0;
    const real = realPayments(state).filter((p) => p.payDate && p.kind !== 'rompu');
    (state.holdings || []).forEach((h) => {
      const dv = h.dividend; if (!dv || !Array.isArray(dv.history) || !dv.history.length) return;
      const hist = dv.history.map((x) => x.exDate).filter(Boolean).sort(), used = new Set(), lags = [];
      real.filter((p) => p.holdingId === h.id).sort((a, b) => (a.payDate < b.payDate ? -1 : 1)).forEach((p) => {
        let ex = null; hist.forEach((e) => { if (e <= p.payDate && !used.has(e) && dn(p.payDate) - dn(e) <= 100) ex = e; });
        if (ex) { used.add(ex); lags.push(Math.round(dn(p.payDate) - dn(ex))); }
      });
      if (!lags.length) return;
      const r = lags.slice(-6).sort((a, b) => a - b), med = Math.round(r.length % 2 ? r[(r.length - 1) / 2] : (r[r.length / 2 - 1] + r[r.length / 2]) / 2);
      if (dv.payLagDays !== med || dv.payLagN !== lags.length) { dv.payLagDays = med; dv.payLagN = lags.length; changed++; if (M && M.deriveSchedule) M.deriveSchedule(h, today); }
    });
    return changed;
  }

  /* Journal des importations de dividendes (conservé : nom du fichier, date, compte rendu). */
  function logImport(state, e) { state.dividendImports = (state.dividendImports || []).concat([{ id: e.id, at: e.at || new Date().toISOString(), kind: e.kind, name: e.name || null, account: e.account || null, report: e.report }]).slice(-300); }

  /* ---------- migration réversible des anciennes données ----------
     1. versements réels sans position → rattachés (ISIN, sinon nom) ou position archivée « relevé seul » (Ledger.auditPayments) ;
     2. brut Trade Republic lu comme net → corrigé (Ledger.auditPayments, classe « tr_gross ») ;
     3. TOUTES les estimations (« auto », « market-history », « à vérifier ») sont rangées dans state.estimates (catégorie B) : conservées, jamais comptées.
     Rien n'est supprimé. L'état d'avant est conservé dans state.migrations (annulation possible). */
  function planMigration(state) {
    const audit = Ledger.auditPayments(state), items = audit.items.filter((i) => i.kind === 'orphan_relink' || i.kind === 'orphan_stub' || i.kind === 'tr_gross');
    const estimates = (state.payments || []).filter((p) => !isReal(p)).map((p) => p.id);
    return { audit, items, estimates, empty: !items.length && !estimates.length };
  }
  function applyMigration(state, plan, ctx) {
    ctx = ctx || {}; const at = ctx.at || new Date().toISOString(), id = 'div-v3-' + (ctx.id || hash(at));
    const before = { payments: JSON.parse(JSON.stringify(state.payments || [])), archive: JSON.parse(JSON.stringify(state.archive || [])), estimates: JSON.parse(JSON.stringify(state.estimates || [])) };
    // les estimations liées à une position supprimée ne sont pas rattachées : elles sont simplement rangées
    const keys = new Set(plan.items.map((i) => i.key)), r = Ledger.applyAudit(state, { items: plan.audit.items.filter((i) => keys.has(i.key)), stubs: plan.audit.stubs }, keys, ctx.uid);
    const moved = (state.payments || []).filter((p) => !isReal(p)); state.estimates = (state.estimates || []).concat(moved.map((p) => Object.assign({}, p, { movedAt: at, movedBy: id })));
    state.payments = (state.payments || []).filter((p) => isReal(p));
    state.migrations = (state.migrations || []).concat([{ id, at, label: 'Dividendes : séparation perçu / dû / prévision', before, report: { relinked: r.relinked, stubs: r.stubs, regrossed: r.regrossed, estimatesMoved: moved.length } }]);
    return state.migrations[state.migrations.length - 1].report;
  }
  function undoMigration(state, id) {
    const m = (state.migrations || []).find((x) => x.id === id); if (!m) return false;
    state.payments = m.before.payments; state.archive = m.before.archive; state.estimates = m.before.estimates; state.migrations = state.migrations.filter((x) => x.id !== id); return true;
  }

  /* Continuité des dividendes pendant la détention (de from à to) : repère les périodes anormalement longues sans dividende par rapport à
     l'intervalle habituel (médiane) de la société. Aucune conclusion avec moins de 3 dividendes connus ou hors de l'historique connu. */
  function continuity(exDates, from, to) {
    const ds = Array.from(new Set((exDates || []).filter(Boolean))).sort();
    if (ds.length < 3 || !from || !to || to < ds[0]) return { status: 'insufficient', gaps: [], medianDays: null };
    const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000, ints = [];
    for (let i = 1; i < ds.length; i++) ints.push(days(ds[i - 1], ds[i]));
    const sorted = ints.slice().sort((a, b) => a - b), med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
    const limit = Math.max(med * 1.6, med + 45), gaps = [];
    const consider = (a, b) => { const s = a > from ? a : from, en = b < to ? b : to; if (en > s && days(s, en) >= 30 && days(a, b) > limit) gaps.push({ from: s, to: en, days: Math.round(days(s, en)) }); };
    for (let i = 1; i < ds.length; i++) consider(ds[i - 1], ds[i]);
    const last = ds[ds.length - 1]; if (to > last && days(last, to) > limit) { const s = last > from ? last : from; if (days(s, to) >= 30) gaps.push({ from: s, to, days: Math.round(days(s, to)) }); }
    return { status: gaps.length ? 'interrupted' : 'continuous', gaps, medianDays: Math.round(med) };
  }
  /* Analyse d'une position : dividendes auxquels on avait droit (quantité détenue la veille du détachement), évolution annuelle par titre, interruptions.
     items : [[exDate, montant par titre]] (historique de la société) ; qtyBefore(exDate) : quantité détenue la veille (ou null). */
  function analyse(items, from, to, qtyBefore, today) {
    const its = (items || []).filter((x) => x && x[0] && Number(x[1]) > 0).map((x) => ({ ex: x[0], amt: Number(x[1]) })).sort((p, q) => (p.ex < q.ex ? -1 : p.ex > q.ex ? 1 : 0));
    const out = { pays: false, rows: [], eligibleGross: 0, years: [], decreases: [], continuity: null, latest: its.length ? its[its.length - 1] : null };
    if (!its.length) return out;
    const t = today || to, dd = new Date(t + 'T00:00:00Z'); dd.setUTCMonth(dd.getUTCMonth() - 18); const y18 = dd.toISOString().slice(0, 10);
    out.pays = its.some((d) => d.ex >= from && d.ex <= to) || its[its.length - 1].ex >= y18;
    its.filter((d) => d.ex >= from && d.ex <= to).forEach((d) => { const q = qtyBefore ? qtyBefore(d.ex) : null; if (q > 1e-9) { const g = Math.round(q * d.amt * 100) / 100; out.rows.push({ ex: d.ex, amt: d.amt, qty: q, gross: g }); out.eligibleGross += g; } });
    out.eligibleGross = Math.round(out.eligibleGross * 100) / 100;
    const by = {}; its.forEach((d) => { const y = d.ex.slice(0, 4); by[y] = (by[y] || 0) + d.amt; });
    const y0 = Number(from.slice(0, 4)), y1 = Math.min(Number(to.slice(0, 4)), Number(t.slice(0, 4)) - 1);      // années complètes seulement
    for (let y = Math.max(y0, Number(its[0].ex.slice(0, 4))); y <= y1; y++) {
      const cur = by[String(y)] || 0, prev = out.years.length && out.years[out.years.length - 1].year === y - 1 ? out.years[out.years.length - 1].perShare : null;
      out.years.push({ year: y, perShare: Math.round(cur * 1e4) / 1e4, change: prev > 0 && cur > 0 ? Math.round((cur - prev) / prev * 1e4) / 1e4 : null });
    }
    out.decreases = out.years.filter((y) => y.change !== null && y.change < -0.03).map((y) => y.year);
    out.continuity = continuity(its.map((d) => d.ex), from, to);
    return out;
  }
  root.Dividends = { analyse, continuity,  isReal, realPayments, estimatesOf, amounts, summary, entitled, stableIds, reconcile, applyReconcile, recordDue, covers, exUniverse, setRompu, addRompu, rompuPayments, isDividend, ROMPU_CAT, ROMPU_TYPE, logImport, learnPayLags, planMigration, applyMigration, undoMigration, dateOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Dividends;
})(typeof self !== 'undefined' ? self : this);
