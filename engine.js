/* ==================================================================
   engine.js — calculs de dividendes (fonctions pures, sans DOM).
   Modèle de données, statuts des versements, prévisions, indicateurs.
   Chargé par la page ET testable sous Node.

   Statuts d'un versement :
     received    versement enregistré (saisi, importé ou à vérifier)
     confirmed   date/montant annoncés (confirmés par la société)
     forecast    prévision calculée à partir de l'historique (jamais confirmée)
     unrecorded  date passée sans versement enregistré (à vérifier)
   ================================================================== */
(function (root) {
  const P = (typeof require === 'function' && typeof module !== 'undefined' && !root.Payouts)
    ? require('./payouts.js').Payouts : root.Payouts;

  const Ledger = (typeof require === 'function' && typeof module !== 'undefined' && !root.Ledger) ? require('./ledger.js') : root.Ledger;
  const D = (typeof require === 'function' && typeof module !== 'undefined' && !root.Dividends) ? require('./dividends.js') : root.Dividends;   // moteur central : seule source du « perçu »

  const pad2 = (n) => String(n).padStart(2, '0');
  const iso = (y, m, d) => y + '-' + pad2(m) + '-' + pad2(d);
  const parse = (s) => { if (!s) return null; const a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); };
  const toISO = (d) => iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  const ym = (s) => (s || '').slice(0, 7);
  const addDaysISO = (s, n) => new Date(Date.parse(s) + n * 86400000).toISOString().slice(0, 10);
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };

  const TYPES = { stock: 'Action', etf_dist: 'ETF distribuant', etf_acc: 'ETF capitalisant' };

  /* ---------- modèle ---------- */
  function isAccumulating(h) { return h.type === 'etf_acc'; }

  /* Un actif génère-t-il des prévisions ? (jamais inventer de dividende) */
  function isPayer(h, todayISO) {
    const d = h.dividend || {};
    return !isAccumulating(h) && !d.none && num(d.lastAmount) > 0 && !!d.anchorMonth && P.freqMonths(d.frequency) > 0 && !dividendStopped(h, todayISO);
  }
  /* Dividende ARRÊTÉ : les données de marché enregistrées sur l'actif (historique des détachements) montrent que le dernier dividende date de plus de 18 mois (même règle que l'actualisation :
     « verse un dividende s'il en a versé un dans les 18 derniers mois »). Protège contre un réglage resté périmé (ex. société qui a suspendu son dividende). Jamais si la société a annoncé un
     versement (dividend.confirmed) ; sans historique de marché, aucun jugement. */
  function dividendStopped(h, todayISO) {
    const d = h.dividend || {}, hist = Array.isArray(d.history) ? d.history : [];
    if (!hist.length || (Array.isArray(d.confirmed) && d.confirmed.length)) return false;
    const last = hist.reduce((m, x) => (x && x.exDate && x.exDate > m ? x.exDate : m), ''); if (!last) return false;
    const t = String(todayISO || toISO(new Date())), y = Number(t.slice(0, 4)), mo = Number(t.slice(5, 7)) - 1 - 18, yy = y + Math.floor(mo / 12), mm = ((mo % 12) + 12) % 12 + 1;
    return last < yy + '-' + pad2(mm) + '-' + t.slice(8, 10);
  }

  /* Statut de la donnée de dividende d'un actif (pour filtres et badges). */
  function dividendStatus(h) {
    const d = h.dividend || {};
    if (isAccumulating(h)) return 'accumulating';
    if (d.none || dividendStopped(h)) return 'none';
    if (isPayer(h)) return 'payer';
    if (num(d.lastAmount) > 0 && d.frequency === 'irregular') return 'irregular';
    return 'missing';
  }

  /* Devise du dividende : celle choisie dans la fiche (ex. HKD) ; à défaut, celle de la cotation. Le dividende par titre est exprimé dans cette devise. */
  function divCur(h) { return (h.dividend && h.dividend.currency) || h.currency || 'EUR'; }
  function annualPerShare(h) {
    if (!isPayer(h)) return 0;
    const sl = h.dividend.slots;
    if (Array.isArray(sl) && sl.length) return sl.reduce(function (s, x) { return s + num(x.amount); }, 0);
    const step = P.freqMonths(h.dividend.frequency);
    return num(h.dividend.lastAmount) * (12 / step);
  }
  /* Dividende annuel par titre ramené dans la devise de la position (pour le comparer au cours ou au prix de revient). */
  function annualInPos(h, convert) {
    const a = annualPerShare(h), dc = divCur(h), pc = h.currency || 'EUR'; if (!a || dc === pc || !convert) return a;
    const x = convert(a, dc), y = convert(1, pc); return x !== null && y ? x / y : 0;
  }
  function taxRate(h) {
    const r = h.dividend && h.dividend.taxRate;
    return (r === null || r === undefined || r === '' || !isFinite(Number(r))) ? null : Number(r);
  }
  /* null / absent / vide = INCONNU ; 0 est une vraie valeur (actions gratuites : PRU 0 ; titre sans valeur : cours 0). */
  const known0 = (x) => x !== null && x !== undefined && x !== '' && isFinite(Number(x)) && Number(x) >= 0;
  function invested(h) { return known0(h.avgCost) && h.quantity > 0 ? h.quantity * Number(h.avgCost) : null; }
  /* Devise du prix de revient (peut différer de celle de l'actif : ex. action en USD achetée via un compte en EUR). */
  function costCur(h) { return h.costCurrency || h.currency || 'EUR'; }
  /* Valeur de marché de la position : quantité × dernier cours (devise de l'actif). */
  function value(h) { return known0(h.price) && h.quantity > 0 ? h.quantity * Number(h.price) : null; }

  /* Quantité détenue à une date : on utilise les opérations seulement si elles
     reconstituent exactement la quantité actuelle (sinon l'historique est
     incomplet et la quantité actuelle reste la référence). */
  function quantityAt(state, h, dateISO) {
    const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    if (!txs.length) return num(h.quantity);
    const signed = (t) => (t.type === 'buy' ? 1 : -1) * num(t.qty);
    const total = txs.reduce((s, t) => s + signed(t), 0);
    if (Math.abs(total - num(h.quantity)) > 1e-6) return num(h.quantity);
    return Math.max(0, txs.filter((t) => t.date <= dateISO).reduce((s, t) => s + signed(t), 0));
  }

  /* UN SEUL calcul du « dû » d'un détachement (prévisions du calendrier ET dividendes calculés) : quantité détenue la veille du détachement, + prime de fidélité éventuelle.
     Prime (h.dividend.loyalty = { pct, years }, saisie par l'utilisateur : l'éligibilité ne se devine pas) : pct % de plus sur les titres détenus sans interruption depuis `years` ans avant le détachement
     (quantité minimale détenue sur la période). Sans historique d'opérations, seule la date d'ajout (addedAt) peut l'établir. */
  function loyaltyOf(h) { const l = h.dividend && h.dividend.loyalty; return l && num(l.pct) > 0 && num(l.years) > 0 ? { pct: num(l.pct), years: num(l.years) } : null; }
  function bonusQtyAt(state, h, exDate, qtyBefore, qty) {
    const l = loyaltyOf(h); if (!l || !(qty > 0)) return 0;
    const start = addDaysISO(exDate, -Math.round(l.years * 365.25)), txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    if (!txs.length) return h.addedAt && h.addedAt <= start ? qty : 0;
    let m = Math.min(qty, qtyBefore(start));
    txs.filter((t) => t.type === 'sell' && t.date >= start && t.date < exDate).forEach((t) => { m = Math.min(m, qtyBefore(addDaysISO(t.date, 1))); });
    return Math.max(0, m);
  }
  /* → { qty, bonusQty, bonus (montant), gross } pour un dividende par titre `ps` détaché à `exDate`. qtyBefore(dateISO) = quantité détenue avant ce jour. */
  function dueAt(state, h, exDate, ps, qtyBefore) {
    const qty = qtyBefore(exDate), bq = bonusQtyAt(state, h, exDate, qtyBefore, qty), l = loyaltyOf(h);
    const bonus = bq > 0 && l ? ps * bq * l.pct / 100 : 0;
    return { qty, bonusQty: bq, bonus, gross: ps * qty + bonus };
  }

  /* Position et prix de revient moyen pondéré : UN SEUL moteur de coût moyen, le grand livre (Ledger.run), pour tous les chemins d'import.
     Ordre : date, heure, puis achat avant vente ; frais d'achat dans le coût, frais de vente dans le résultat ; splits validés, livraisons gratuites et retraits gérés ;
     un montant inconnu rend le PRU INCONNU (null), jamais un PRU inventé ; une vente supérieure à la détention est plafonnée et signalée (negative).
     - positionFromEntries(led) : résumé d'un résultat Ledger.run ;
     - positionFromTransactions(txs) : à partir d'une liste d'opérations seule (sans opérations sur titres) ;
     - positionFor(state, h) : à partir des opérations enregistrées de la position h ET des opérations sur titres validées (state.corp). */
  function positionFromEntries(led, cur) {
    return { quantity: led.qty, avgCost: led.pru, cost: led.cost, costCurrency: cur || null, negative: led.negative, costUnknown: led.costUnknown, realized: led.realized, realizedKnown: led.realizedKnown };
  }
  function positionFromTransactions(txs) {
    const st = { transactions: (txs || []).map((t) => Object.assign({}, t, { holdingId: '_' })) }, e = Ledger.entriesFor(st, { id: '_' });
    return positionFromEntries(Ledger.run(e.entries), e.cur);
  }
  function positionFor(state, h) {
    const e = Ledger.entriesFor(state, h);
    return positionFromEntries(Ledger.run(e.entries), e.cur);
  }

  /* ---------- événements ---------- */
  function eventNet(e) { return e.net !== null && e.net !== undefined ? e.net : null; }

  function makeEvent(base, over) { return Object.assign({ id: '', holdingId: '', ticker: '', name: '', logo: null, currency: 'EUR', account: null,
    date: '', dateKind: 'pay', status: 'forecast', perShare: 0, qty: 0, gross: 0, tax: null, net: null, verified: true }, base, over); }

  /* Tous les versements (reçus, confirmés, prévus) entre deux dates incluses.
     Dédoublonnage : un versement reçu supprime la prévision du même actif
     dans le même mois (que le mois soit celui du détachement ou du paiement). */
  function buildEvents(state, from, to, today, filterIds) {
    today = today || new Date();
    const todayISO = toISO(today);
    const oldestUnrecorded = toISO(new Date(today.getFullYear(), today.getMonth() - 13, today.getDate()));
    const fromISO = toISO(from), toISO_ = toISO(to);
    const holdings = state.holdings || [];
    const byId = {};
    holdings.forEach((h) => { byId[h.id] = h; }); (state.archive || []).forEach((a) => { byId[a.id] = byId[a.id] || a; });
    const keep = (hid) => !filterIds || filterIds.has(hid);
    const events = [];
    const taken = new Set();   // holdingId|YYYY-MM déjà couverts par un versement réel
    const realCnt = {};        // holdingId|YYYY-MM → nombre de versements réels (un versement réel ne remplace qu'UN versement confirmé du mois)

    D.realPayments(state).filter((p) => p.kind !== 'rompu').forEach((p) => {            // uniquement les versements réellement perçus ; estimations et prévisions sont calculées à part
      [p.exDate, p.payDate].forEach((d) => { if (d) taken.add(p.holdingId + '|' + ym(d)); });
      Array.from(new Set([p.exDate, p.payDate].filter(Boolean).map(ym))).forEach((k) => { realCnt[p.holdingId + '|' + k] = (realCnt[p.holdingId + '|' + k] || 0) + 1; });
      const date = p.payDate || p.exDate;
      if (!date || date < fromISO || date > toISO_ || !keep(p.holdingId) || !byId[p.holdingId]) return;
      const h = byId[p.holdingId];
      events.push(makeEvent({
        id: p.id, holdingId: p.holdingId, ticker: p.ticker || (h && (h.displayTicker || h.ticker)) || '?', name: p.name || (h && h.name) || '',
        logo: h ? h.logo : null, isin: h ? h.isin : null, currency: p.currency || (h && h.currency) || 'EUR', account: h ? h.account : null
      }, {
        date, dateKind: p.payDate ? 'pay' : 'ex', status: 'received', perShare: num(p.perShare), qty: num(p.qty),
        gross: num(p.gross), tax: p.tax == null ? null : Math.abs(num(p.tax)), net: p.net == null ? null : num(p.net),
        verified: true, paymentId: p.id
      }));
    });

    holdings.forEach((h) => {
      if (!keep(h.id) || !isPayer(h, todayISO) && !((h.dividend || {}).confirmed || []).length) return;
      const base = { holdingId: h.id, ticker: h.displayTicker || h.ticker, name: h.name || '', logo: h.logo, isin: h.isin, currency: h.currency || 'EUR', account: h.account };
      const rate = taxRate(h);
      // Dividendes DÉJÀ DÉTACHÉS (date de détachement passée, données de marché) mais pas encore reçus : paiement attendu à « détachement + délai » (délai appris de vos versements réels).
      // Le droit est acquis : c'est un dividende confirmé « à recevoir », pas une prévision. Rapproché de vos versements réels : dès que le versement est enregistré, il disparaît ici.
      const dvd = h.dividend || {}, lag = Number(dvd.payLagDays) >= 0 && dvd.payLagDays !== null ? Number(dvd.payLagDays) : 10, mine = D.realPayments(state).filter((p) => p.holdingId === h.id && p.kind !== 'rompu'), usedPay = new Set();
      (Array.isArray(dvd.history) ? dvd.history.slice().sort((a, b) => (a.exDate < b.exDate ? -1 : 1)) : []).forEach((x) => {
        if (!x.exDate || x.exDate > todayISO || !(num(x.amount) > 0)) return;
        const exp = addDaysISO(x.exDate, lag), hi = addDaysISO(exp, 21);
        const rec = mine.find((p) => { const pd = p.payDate || p.exDate; return !usedPay.has(p.id) && pd >= x.exDate && pd <= hi; });
        if (rec) { usedPay.add(rec.id); return; }
        taken.add(h.id + '|' + ym(exp));
        if (exp < fromISO || exp > toISO_ || exp < oldestUnrecorded || (h.addedAt && exp < h.addedAt)) return;
        const du = dueAt(state, h, x.exDate, num(x.amount), (d) => quantityAt(state, h, addDaysISO(d, -1))); if (!(du.qty > 0)) return;
        const g = du.gross;
        events.push(makeEvent(base, { id: 'd-' + h.id + '-' + x.exDate, date: exp, dateKind: 'pay', status: exp >= todayISO ? 'confirmed' : 'unrecorded', detached: true, exDate: x.exDate, perShare: num(x.amount), qty: du.qty, bonus: du.bonus || 0, gross: g,
          tax: rate === null ? null : g * rate / 100, net: rate === null ? null : g * (1 - rate / 100), taxEstimated: rate !== null }));
      });
      const qtyBefore = (d) => quantityAt(state, h, addDaysISO(d, -1));
      for (let y = from.getFullYear(); y <= to.getFullYear(); y++) {
        for (let m = 1; m <= 12; m++) {
          const key = h.id + '|' + y + '-' + pad2(m), mo = y + '-' + pad2(m);
          const confs = ((h.dividend || {}).confirmed || []).filter((c) => c.payDate && ym(c.payDate) === mo).sort((a, b) => (a.payDate < b.payDate ? -1 : 1));
          const list = [];
          if (confs.length) {
            // versements annoncés / confirmés : TOUS conservés ; chaque versement réel du mois n'en remplace qu'un
            const nReal = realCnt[key] || 0; if (nReal === 0 && taken.has(key)) continue;
            confs.slice(nReal).forEach((c) => list.push({ date: c.payDate, exDate: c.exDate || null, amount: num(c.amount) || num((h.dividend || {}).lastAmount), confirmed: true }));
          } else {
            if (taken.has(key) || !isPayer(h, todayISO)) continue;
            const q = P.payoutInMonth(h, y, m); if (q) list.push({ date: q.date, exDate: null, amount: q.amount, confirmed: false });
          }
          list.forEach((p) => {
            if (p.date < fromISO || p.date > toISO_) return;
            // Passé sans versement enregistré : on ne signale que les 13 derniers mois et jamais avant l'ajout de l'actif.
            if (p.date < todayISO && !p.confirmed && (p.date < oldestUnrecorded || (h.addedAt && p.date < h.addedAt))) return;
            const confirmed = p.confirmed, dk = confirmed ? 'pay' : ((h.dividend || {}).dateKind || 'pay');
            const ex = p.exDate || (dk === 'ex' ? p.date : addDaysISO(p.date, -lag));       // détachement estimé : date de paiement − délai appris
            const due = dueAt(state, h, ex, p.amount, qtyBefore);
            if (due.qty <= 0) return;
            const gross = due.gross;
            events.push(makeEvent(base, {
              id: 'f-' + h.id + '-' + p.date, date: p.date, currency: divCur(h), exDate: ex, exEstimated: !p.exDate && dk !== 'ex',
              dateKind: dk,
              status: p.date < todayISO ? 'unrecorded' : (confirmed ? 'confirmed' : 'forecast'),
              perShare: p.amount, qty: due.qty, bonus: due.bonus || 0, gross,
              tax: rate === null ? null : gross * rate / 100, net: rate === null ? null : gross * (1 - rate / 100), taxEstimated: rate !== null
            }));
          });
        }
      }
    });
    events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.ticker < b.ticker ? -1 : 1));
    return events;
  }

  /* ---------- agrégation ---------- */
  /* amount(e, mode) : brut ou net. Le net est "estimé" quand il est inconnu :
     on retombe alors sur le brut et on le signale (netFallback). */
  function amount(e, mode) {
    if (mode === 'net') { const n = eventNet(e); return n === null ? { v: e.gross, fallback: true } : { v: n, fallback: false }; }
    return { v: e.gross, fallback: false };
  }

  /* Somme d'événements, convertie dans la devise de base. convert(a, cur) → nombre ou null. */
  function sumEvents(events, mode, convert) {
    let total = 0, fallbacks = 0; const missing = new Set(); const byCur = {};
    events.forEach((e) => {
      const a = amount(e, mode);
      if (a.fallback) fallbacks++;
      byCur[e.currency] = (byCur[e.currency] || 0) + a.v;
      const c = convert(a.v, e.currency);
      if (c === null) missing.add(e.currency); else total += c;
    });
    return { total, byCur, missing: Array.from(missing), fallbacks, count: events.length };
  }

  function runRate(state, mode, convert, filterIds) {
    let total = 0, fallbacks = 0; const missing = new Set(); const per = [];
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id)) return;
      const g = annualPerShare(h) * num(h.quantity);
      if (!g) return;
      const rate = taxRate(h);
      let v = g;
      if (mode === 'net') { if (rate === null) fallbacks++; else v = g * (1 - rate / 100); }
      const c = convert(v, divCur(h));
      if (c === null) { missing.add(h.currency); return; }
      total += c; per.push({ holdingId: h.id, ticker: h.displayTicker || h.ticker, name: h.name, value: c, currency: h.currency });
    });
    return { total, fallbacks, missing: Array.from(missing), per };
  }

  /* Rendement sur coût : revenu annuel brut des actifs dont le prix de revient est connu / montant investi. */
  function yieldOnCost(state, convert, filterIds) {
    let income = 0, cost = 0, withCost = 0, payers = 0;
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id)) return;
      if (!isPayer(h)) return;
      payers++;
      const inv = invested(h);
      if (inv === null) return;
      const ci = convert(annualPerShare(h) * num(h.quantity), divCur(h));
      const cc = convert(inv, costCur(h));
      if (ci === null || cc === null) return;
      income += ci; cost += cc; withCost++;
    });
    return { rate: cost > 0 ? income / cost : null, withCost, payers, income, cost };
  }

  function investedTotal(state, convert, filterIds) {
    let cost = 0, n = 0; const missing = new Set();
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id)) return;
      const inv = invested(h); if (inv === null) return;
      const c = convert(inv, costCur(h));
      if (c === null) { missing.add(costCur(h)); return; }
      cost += c; n++;
    });
    return { cost, count: n, missing: Array.from(missing) };
  }

  /* Valeur de marché du portefeuille (actifs ayant un cours). */
  function portfolioValue(state, convert, filterIds) {
    let total = 0, n = 0, all = 0; const missing = new Set(); let latest = null;
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id)) return;
      all++;
      const v = value(h); if (v === null) return;
      const c = convert(v, h.currency || 'EUR');
      if (c === null) { missing.add(h.currency); return; }
      total += c; n++;
      if (h.priceAt && (!latest || h.priceAt > latest)) latest = h.priceAt;
    });
    return { total, count: n, of: all, missing: Array.from(missing), latest };
  }

  /* Plus ou moins-value latente : uniquement sur les actifs ayant à la fois un cours ET un prix de revient. */
  function unrealized(state, convert, filterIds) {
    let gain = 0, cost = 0, n = 0;
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id)) return;
      const v = value(h), inv = invested(h); if (v === null || inv === null) return;
      const cv = convert(v, h.currency || 'EUR'), ci = convert(inv, costCur(h)); if (cv === null || ci === null) return;
      gain += cv - ci; cost += ci; n++;
    });
    return { gain, cost, pct: cost > 0 ? gain / cost : null, count: n };
  }

  /* Rendement sur cours : dividendes annuels estimés ÷ valeur actuelle, sur les actifs payeurs ayant un cours. */
  function yieldOnPrice(state, convert, filterIds) {
    let income = 0, val = 0, n = 0;
    (state.holdings || []).forEach((h) => {
      if (filterIds && !filterIds.has(h.id) || !isPayer(h)) return;
      const v = value(h); if (v === null) return;
      const ci = convert(annualPerShare(h) * num(h.quantity), divCur(h)), cv = convert(v, h.currency || 'EUR'); if (ci === null || cv === null) return;
      income += ci; val += cv; n++;
    });
    return { rate: val > 0 ? income / val : null, count: n };
  }

  function receivedBetween(state, fromISO, toISOd, mode, convert, filterIds) {
    const sm = D.summary(state, { from: fromISO, to: toISOd, ids: filterIds || null, convert }), total = mode === 'net' ? sm.net : sm.gross;
    // net : somme des nets CONNUS ; les versements sans net connu sont comptés à part (netUnknown), jamais remplacés par le brut
    const part = { total, count: sm.count, missing: [], fallbacks: 0 };
    return Object.assign({}, part, { verified: part, unverified: 0, unverifiedSum: { total: 0, count: 0, missing: [], fallbacks: 0 }, gross: sm.gross, tax: sm.tax, net: sm.net, netUnknown: sm.netUnknown, taxUnknown: sm.taxUnknown, unconverted: sm.unconverted, summary: sm });
  }

  /* Évolution vs année précédente (même période de l'année : du 1er janvier à aujourd'hui). */
  function yoy(state, today, mode, convert, filterIds) {
    const y = today.getFullYear();
    const md = pad2(today.getMonth() + 1) + '-' + pad2(today.getDate());
    const cur = receivedBetween(state, y + '-01-01', y + '-' + md, mode, convert, filterIds);
    const prev = receivedBetween(state, (y - 1) + '-01-01', (y - 1) + '-' + md, mode, convert, filterIds);
    if (!prev.count || prev.total <= 0) return { pct: null, cur: cur.total, prev: prev.total, hasPrev: false };
    return { pct: (cur.total - prev.total) / prev.total, cur: cur.total, prev: prev.total, hasPrev: true };
  }

  /* Série mensuelle d'une année : reçu (réel) + à venir (confirmé/prévu), en devise de base. */
  function monthlySeries(state, year, mode, convert, today, filterIds) {
    const evs = buildEvents(state, new Date(year, 0, 1), new Date(year, 11, 31), today, filterIds);
    const received = Array(12).fill(0), unverified = Array(12).fill(0), upcoming = Array(12).fill(0), unrecorded = Array(12).fill(0);
    evs.forEach((e) => {
      const c = convert(amount(e, mode).v, e.currency); if (c === null) return;
      const m = Number(e.date.slice(5, 7)) - 1;
      if (e.status === 'received') { if (e.verified === false) unverified[m] += c; else received[m] += c; }
      else if (e.status === 'unrecorded') unrecorded[m] += c;
      else upcoming[m] += c;
    });
    return { received, unverified, upcoming, unrecorded };
  }

  function yearlySeries(state, mode, convert, filterIds) {
    const sm = D.summary(state, { ids: filterIds || null, convert }), years = {};
    sm.items.forEach((it) => { const y = it.date.slice(0, 4), v = mode === 'net' ? it.netC : it.grossC; if (v === null) return; years[y] = (years[y] || 0) + v; });
    return Object.keys(years).sort().map((y) => ({ year: Number(y), total: years[y], unverified: 0, verified: years[y] }));
  }

  /* Prévision des 12 prochains mois (à partir du mois courant). */
  function forecast12(state, mode, convert, today, filterIds) {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    const end = new Date(today.getFullYear(), today.getMonth() + 12, 0);
    const evs = buildEvents(state, start, end, today, filterIds).filter((e) => e.status === 'forecast' || e.status === 'confirmed' || e.status === 'received');
    const out = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(today.getFullYear(), today.getMonth() + i, 1);
      out.push({ year: d.getFullYear(), month: d.getMonth(), value: 0, confirmed: 0 });
    }
    evs.forEach((e) => {
      const c = convert(amount(e, mode).v, e.currency); if (c === null) return;
      const idx = (Number(e.date.slice(0, 4)) - today.getFullYear()) * 12 + Number(e.date.slice(5, 7)) - 1 - today.getMonth();
      if (idx >= 0 && idx < 12) { out[idx].value += c; if (e.status !== 'forecast') out[idx].confirmed += c; }
    });
    return out;
  }

  function nextEvents(state, today, horizonDays, filterIds) {
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + horizonDays);
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return buildEvents(state, start, end, today, filterIds).filter((e) => e.status === 'forecast' || e.status === 'confirmed' || (e.status === 'received' && e.date >= toISO(today)));
  }

  /* Répartition du revenu annuel par actif (top N + autres). */
  function distribution(state, mode, convert, filterIds, topN) {
    const r = runRate(state, mode, convert, filterIds);
    const per = r.per.slice().sort((a, b) => b.value - a.value);
    const top = per.slice(0, topN || 8);
    const rest = per.slice(topN || 8).reduce((s, x) => s + x.value, 0);
    return { items: top.concat(rest > 0 ? [{ ticker: 'Autres', name: 'Autres', value: rest }] : []), total: r.total };
  }

  /* ---------- évolution de la valeur dans le temps ---------- */
  const ymOf = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1);
  const addYM = (y, n) => { const a = y.split('-').map(Number), t = a[0] * 12 + a[1] - 1 + n; return Math.floor(t / 12) + '-' + pad2((t % 12) + 1); };
  const lastDayOf = (y) => { const a = y.split('-').map(Number); return iso(a[0], a[1], new Date(a[0], a[1], 0).getDate()); };
  function closeAt(h, ym) {
    const hs = h.hist; if (!hs || !hs.c || !hs.c.length) return null;
    const i = (Number(ym.slice(0, 4)) - Number(hs.from.slice(0, 4))) * 12 + Number(ym.slice(5)) - Number(hs.from.slice(5));
    if (i < 0) { for (let k = 0; k < hs.c.length; k++) if (hs.c[k] > 0) return hs.c[k]; return null; }    // avant le début de l'historique : premier cours connu
    for (let k = Math.min(i, hs.c.length - 1); k >= 0; k--) if (hs.c[k] > 0) return hs.c[k];                // mois manquant : dernier cours connu
    return null;
  }
  /* Valeur du portefeuille mois par mois. Sans opérations, les quantités ACTUELLES sont appliquées à tout l'historique
     (« positions actuelles, rétrospectif ») ; avec des opérations cohérentes, les quantités réellement détenues. */
  function valueSeries(state, convertAt, o) {
    o = o || {}; const today = o.today || new Date(), ids = o.ids || null, months = o.months || 12;
    const endYM = ymOf(today);
    const hs = (state.holdings || []).filter((h) => (!ids || ids.has(h.id)) && num(h.quantity) > 0);
    const withHist = hs.filter((h) => h.hist && h.hist.c && h.hist.c.length), missing = hs.filter((h) => !(h.hist && h.hist.c && h.hist.c.length)).map((h) => h.displayTicker || h.ticker);
    if (!withHist.length) return { points: [], coverage: { have: 0, total: hs.length, missing }, retro: true };
    const minFrom = withHist.reduce((m, h) => (h.hist.from < m ? h.hist.from : m), '9999-99');
    const startYM = addYM(endYM, -(months - 1)) > minFrom ? addYM(endYM, -(months - 1)) : minFrom;
    const retro = !withHist.some((h) => (state.transactions || []).some((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell')));
    const points = [];
    for (let ym = startYM; ym <= endYM; ym = addYM(ym, 1)) {
      let v = 0, n = 0;
      withHist.forEach((h) => {
        const q = retro ? num(h.quantity) : quantityAt(state, h, ym === endYM ? toISO(today) : lastDayOf(ym));
        if (q <= 0) return;
        const close = ym === endYM && known0(h.price) ? Number(h.price) : closeAt(h, ym); if (close == null || !(close >= 0)) return;
        const c = convertAt(q * close, h.currency || 'EUR', ym); if (c === null) return;
        v += c; n++;
      });
      points.push({ ym, value: v, n });
    }
    return { points, coverage: { have: withHist.length, total: hs.length, missing }, retro };
  }


  /* ---------- historique reconstitué du portefeuille (opérations × cours historiques) ----------
     Pour chaque date : quantités détenues (opérations appliquées dans l'ordre, ramenées à la base actuelle des
     fractionnements) × cours de clôture à cette date × taux de change du mois. Jamais de cours inventé :
     un actif sans cours à une date est listé comme manquant et le point est marqué « partiel ».
     Actifs sans opérations cohérentes : quantité ACTUELLE appliquée au passé (rétrospectif, signalé).
     Performance : méthode pondérée dans le temps (Dietz modifié par intervalle) ; achats = apports, ventes = retraits. */
  const dayNum = (iso_) => { const a = iso_.split('-').map(Number); return Date.UTC(a[0], a[1] - 1, a[2]) / 86400000; };
  const isoOfNum = (n) => iso(Math.floor(n / 10000), Math.floor(n / 100) % 100, n % 100);
  const numOfIso = (s) => Number(s.slice(0, 4)) * 10000 + Number(s.slice(5, 7)) * 100 + Number(s.slice(8, 10));
  const dateAddMonths = (d, n) => { const t = new Date(d.getFullYear(), d.getMonth() + n, 1); const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate(); return new Date(t.getFullYear(), t.getMonth(), Math.min(d.getDate(), last)); };

  function priceLookup(inst) {
    const hs = inst.hist, d = hs && hs.d && hs.d.t && hs.d.t.length ? hs.d : null, mo = hs && hs.c && hs.c.length && hs.from ? hs : null;
    const d0 = d ? d.t[0] : null;
    return function (dateISO, live) {
      if (live && known0(inst.price)) return Number(inst.price);
      if (d && numOfIso(dateISO) >= d0) {
        const key = numOfIso(dateISO); let lo = 0, hi = d.t.length - 1, best = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (d.t[mid] <= key) { best = mid; lo = mid + 1; } else hi = mid - 1; }
        return best >= 0 && d.c[best] > 0 ? d.c[best] : null;
      }
      if (mo) {
        const y = dateISO.slice(0, 7), i = (Number(y.slice(0, 4)) - Number(mo.from.slice(0, 4))) * 12 + Number(y.slice(5)) - Number(mo.from.slice(5));
        if (i < 0) return null;                                   // avant le début des données : aucun cours (rien n'est inventé)
        for (let k = Math.min(i, mo.c.length - 1); k >= Math.max(0, i - 2); k--) if (mo.c[k] > 0) return mo.c[k];
      }
      return null;
    };
  }

  /* Montant d'un flux de performance : achat = montant payé ; vente = produit PLAFONNÉ aux titres réellement connus (Ledger.run : flowAmt), exactement comme le résultat réalisé.
     Un produit de vente de 8 titres alors que 5 seulement sont connus (split manquant) ne doit pas gonfler le gain du portefeuille. */
  const flowAmt = (r) => (r.type === 'sell' && r.flowAmt != null ? r.flowAmt : r.amt);
  /* Pondération des flux d'un intervalle (Dietz modifié). Valeur de départ nulle : l'intervalle effectif commence au PREMIER flux (poids 1 pour lui),
     pas à la date d'échantillonnage précédente (sinon un achat à mi-période est pondéré à moitié et +10 % devient ≈ +20 %). */
  function flowWeights(V0, fl, d0, d1) {
    let F = 0, W = 0; if (!fl.length) return { F, W };
    const t0 = V0 > 1e-9 ? d0 : fl.reduce((m, f) => (f.date < m ? f.date : m), fl[0].date), span = dayNum(d1) - dayNum(t0), w = (f) => (V0 > 1e-9 ? (dayNum(d1) - dayNum(f.date)) / Math.max(1, dayNum(d1) - dayNum(d0)) : (span > 0 ? (dayNum(d1) - dayNum(f.date)) / span : 1));
    fl.forEach((f) => { F += f.f; W += f.f * w(f); });
    return { F, W };
  }
  const splitAfter = (sp, d) => { let f = 1; (sp || []).forEach((s) => { if (s.date > d) f *= s.ratio; }); return f; };
  function portfolioHistory(state, convertAt, o) {
    o = o || {};
    const today = o.today || new Date(), todayS = toISO(today), ids = o.ids || null, months = o.months === undefined ? 12 : o.months;
    const insts = (state.holdings || []).filter((h) => !ids || ids.has(h.id)).map((h) => ({ kind: 'holding', h }))
      .concat((state.archive || []).filter((a) => !ids || ids.has(a.id)).map((a) => ({ kind: 'archive', h: a })));
    const txAll = (state.transactions || []).filter((t) => (t.type === 'buy' || t.type === 'sell') && t.date && !t.splitPair);      // une paire « split » validée est représentée par l'opération sur titres (state.corp)
    const byInst = {}; txAll.forEach((t) => { (byInst[t.holdingId] = byInst[t.holdingId] || []).push(t); });
    const sortTx = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time || '') < (b.time || '') ? -1 : (a.time || '') > (b.time || '') ? 1 : 0);

    const list = []; const coverage = { total: 0, missing: [], estimated: [], retro: [], unknownCost: [], capped: [], noDaily: false };
    insts.forEach((it) => {
      const h = it.h, txs = (byInst[h.id] || []).slice().sort(sortTx), isin = Ledger ? Ledger.holdingIsin(h) : '';
      const sign = (t) => (t.type === 'buy' ? 1 : -1);
      // opérations sur titres VALIDÉES (state.corp) + fractionnements du marché non encore validés : le nombre de titres réellement détenus à chaque date.
      // Les cours Yahoo sont ajustés des splits du MARCHÉ : on ramène donc la quantité à la base actuelle avec ces seuls splits (h.splits).
      const corp = (state.corp || []).filter((c) => c.validated !== false && isin && c.isin === isin), mkt = (h.splits || []).filter((s) => s && s.date && s.ratio > 0);
      const corpSplits = corp.filter((c) => c.kind === 'split'), near = (d1, d2) => Math.abs(Date.parse(d1) - Date.parse(d2)) < 5 * 86400000;
      const mktOnly = mkt.filter((s) => !corpSplits.some((c) => near(c.date, s.date)));
      const toEntries = (withMkt) => txs.map((t) => {
        const cur = t.acctCur || t.currency || 'EUR', raw = t.amountAcct != null ? num(t.amountAcct) : (t.price == null || t.price === '' ? null : (t.type === 'buy' ? num(t.qty) * num(t.price) + num(t.fees) : num(t.qty) * num(t.price) - num(t.fees)));
        const c = raw === null ? null : convertAt(raw, cur, t.date.slice(0, 7));
        return { date: t.date, time: t.time || '', type: t.corp ? (t.type === 'buy' ? 'grant' : 'retire') : t.type, qty: num(t.qty), amt: t.corp ? 0 : (c === null ? null : c), fees: num(t.fees) };
      }).concat(corp.map((c) => ({ date: c.date, time: '', type: c.kind, qty: 0, ratio: c.ratio, amt: null })), withMkt ? mktOnly.map((s) => ({ date: s.date, time: '', type: 'split', qty: 0, ratio: s.ratio, amt: null })) : []);
      const cq = it.kind === 'holding' ? num(h.quantity) : 0, tol = 1e-6 * Math.max(1, cq);
      let ledgerRows = null, txMode = false, unknownCost = false;
      if (txs.length && Ledger) {
        const withM = Ledger.run(toEntries(true)), noM = Ledger.run(toEntries(false));
        txMode = it.kind === 'archive' || Math.abs(withM.qty - cq) <= tol || Math.abs(noM.qty - cq) <= tol;
        if (txMode) ledgerRows = Math.abs(withM.qty - cq) <= tol || it.kind === 'archive' ? withM.rows : noM.rows;
        // un achat ou une vente sans montant connu (prix non saisi, taux indisponible) fausserait les apports : le titre est alors valorisé « rétrospectivement » (quantités actuelles), jamais avec un coût inventé
        if (txMode && it.kind === 'holding' && ledgerRows.some((r) => (r.type === 'buy' || r.type === 'sell') && r.amt == null)) { txMode = false; ledgerRows = null; unknownCost = true; }
      }
      if (!txMode && !(it.kind === 'holding' && cq > 0)) return;               // ni opérations exploitables ni position actuelle
      const name = h.name || h.displayTicker || h.ticker || '—';
      const cumul = ledgerRows ? ledgerRows.map((r) => ({ date: r.date, q: r.qtyAfter })) : [];
      coverage.total++;
      if (!txMode) { coverage.retro.push(name); if (unknownCost) coverage.unknownCost.push(name); }
      else if (ledgerRows) ledgerRows.forEach((r) => { if (r.type === 'sell' && r.heldBefore != null) coverage.capped.push({ name, date: r.date, sold: num(r.qty), held: r.heldBefore }); });      // vente > titres connus : produit plafonné, signalé
      list.push({ id: h.id, name, cur: h.currency || 'EUR', kind: it.kind, txMode, cumul, ledgerRows, price: priceLookup(h), live: it.kind === 'holding', hasHist: !!(h.hist && ((h.hist.c && h.hist.c.length) || (h.hist.d && h.hist.d.t.length))), hasDaily: !!(h.hist && h.hist.d && h.hist.d.t && h.hist.d.t.length),
        dailyStart: h.hist && h.hist.d && h.hist.d.t && h.hist.d.t.length ? h.hist.d.t[0] : null, q0: cq, firstTx: txs.length ? txs[0].date : null, histFrom: h.hist && h.hist.from ? h.hist.from + '-01' : null,
        rowsAt: ledgerRows, adjSplits: mkt });
    });
    if (!list.length) return { points: [], coverage, perf: { points: [], from: null }, summary: null, retro: true, empty: true };

    // fenêtre
    const firstTxAll = list.reduce((m, x) => (x.firstTx && x.firstTx < m ? x.firstTx : m), '9999-99-99');
    const histMin = list.reduce((m, x) => (x.histFrom && x.histFrom < m ? x.histFrom : m), '9999-99-99');
    // « Tout l'historique » : on part de la fin du mois précédant la première opération (valeur nulle), pour que les apports initiaux comptent comme flux
    let startD = months > 0 ? toISO(dateAddMonths(today, -months)) : (firstTxAll !== '9999-99-99' ? lastDayOf(addYM(firstTxAll.slice(0, 7), -1)) : histMin);
    if (startD === '9999-99-99') startD = toISO(dateAddMonths(today, -12));
    // dates d'échantillonnage : fins de mois, puis séances quotidiennes si TOUS les actifs utiles ont des cours quotidiens
    const useful = list.filter((x) => x.hasHist), allDaily = useful.length > 0 && useful.every((x) => x.hasDaily);
    coverage.noDaily = !allDaily && useful.length > 0;
    const dailyStart = allDaily ? Math.max.apply(null, useful.map((x) => x.dailyStart)) : null;
    const dates = {};
    const startYM = startD.slice(0, 7), endYM = ymOf(today);
    for (let y = startYM; y < endYM; y = addYM(y, 1)) { const e = lastDayOf(y); if (e >= startD && (!allDaily || numOfIso(e) < dailyStart)) dates[e] = 1; }
    if (allDaily) {
      const set = {};
      // séances : union des dates quotidiennes (≥ début de la fenêtre)
      insts.forEach((it) => { const d = it.h.hist && it.h.hist.d; if (d) d.t.forEach((t) => { if (t >= dailyStart) set[isoOfNum(t)] = 1; }); });
      Object.keys(set).forEach((k) => { if (k >= startD && k <= todayS) dates[k] = 1; });
    }
    dates[todayS] = 1;
    const sample = Object.keys(dates).sort();
    // quantité à une date (pointeurs croissants)
    const ptr = list.map(() => 0);
    const qtyAt = (x, i, d) => { if (!x.txMode) return x.q0; while (ptr[i] < x.cumul.length && x.cumul[ptr[i]].date <= d) ptr[i]++; return ptr[i] ? Math.max(0, x.cumul[ptr[i] - 1].q) : 0; };
    const costAt = (x, d) => { if (!x.txMode || !x.rowsAt) return null; let c = 0; for (let k = 0; k < x.rowsAt.length; k++) { if (x.rowsAt[k].date <= d) c = x.rowsAt[k].costAfter; else break; } return c; };
    // Actif sans cours de marché à cette date (société radiée, symbole introuvable, historique trop court) : on le valorise au DERNIER PRIX D'OPÉRATION connu
    // (achat ou vente importé, converti au taux du jour de l'opération, ramené aux fractionnements survenus depuis) plutôt que de l'omettre.
    // C'est une estimation, signalée (point.estimated + coverage.estimated), jamais un cours inventé. Sans prix d'opération exploitable : point « partiel » comme avant.
    const tradeValue = (x, d) => {
      if (!x.txMode || !x.rowsAt) return null;
      let unit = null, fac = 1, qty = 0;
      for (let k = 0; k < x.rowsAt.length; k++) {
        const r = x.rowsAt[k]; if (r.date > d) break;
        qty = r.qtyAfter;
        if (r.type === 'split' && r.ratio > 0) fac *= r.ratio;
        else if ((r.type === 'buy' || r.type === 'sell') && r.amt != null && r.qty > 0) { unit = r.amt / r.qty; fac = 1; }
      }
      return unit !== null && qty > 1e-9 ? qty * unit / fac : null;
    };
    const missingEver = {}, lastVals = {}, estimatedEver = {};
    const points = sample.map((d) => {
      const live = d === todayS, ymm = d.slice(0, 7);
      let value = 0, cost = 0, costKnown = true, partial = false; const miss = [], parts = [], est = [];
      list.forEach((x, i) => {
        const q0 = qtyAt(x, i, d); if (!(q0 > 1e-9)) return;
        const q = q0 * (x.txMode ? splitAfter(x.adjSplits, d) : 1);                // base actuelle des fractionnements du marché (cours ajustés)
        const p = x.price(d, live && x.live), cv = p > 0 ? convertAt(q * p, x.cur, ymm) : null;
        if (d === todayS) lastVals[x.id] = cv;
        if (cv === null && !(p > 0) && !(d === todayS && x.live)) {
          const tv = tradeValue(x, d);
          if (tv !== null) {
            value += tv; parts.push([x.name, tv]); est.push(x.name);
            estimatedEver[x.name] = estimatedEver[x.name] || { name: x.name, first: d, reason: x.hasHist ? 'cours indisponible à cette date' : 'aucun cours historique' };
            const c2 = costAt(x, d); if (c2 === null) costKnown = false; else cost += c2;
            return;
          }
        }
        if (cv === null) { partial = true; miss.push(x.name); missingEver[x.name] = missingEver[x.name] || { name: x.name, first: d, reason: p > 0 ? 'taux de change indisponible' : (x.hasHist ? 'cours indisponible à cette date' : 'aucun cours historique') }; return; }
        value += cv; parts.push([x.name, cv]);
        const c = costAt(x, d); if (c === null) costKnown = false; else cost += c;
      });
      parts.sort((a, b) => b[1] - a[1]);
      return { date: d, ym: ymm, value, cost: costKnown ? cost : null, partial, estimated: est.length > 0, estNames: est.slice(0, 6), nEstimated: est.length, missing: miss.slice(0, 6), nMissing: miss.length, parts: parts.slice(0, 4), rest: parts.slice(4).reduce((s, x) => s + x[1], 0) };
    });
    coverage.missing = Object.keys(missingEver).map((k) => missingEver[k]);
    coverage.estimated = Object.keys(estimatedEver).map((k) => estimatedEver[k]);

    // flux (achats = apports, ventes = retraits), en devise de base au taux du mois d'exécution
    const flows = [];
    list.forEach((x) => { if (!x.txMode || !x.rowsAt) return; x.rowsAt.forEach((r) => { const a = flowAmt(r); if (a != null) flows.push({ date: r.date, f: (r.type === 'buy' ? 1 : -1) * a }); }); });
    flows.sort((a, b) => (a.date < b.date ? -1 : 1));
    // sous-ensemble pour le rendement annuel (TRI) quand tout n'est pas exploitable : positions avec historique d'opérations cohérent ET valorisées aujourd'hui
    // (+ positions soldées) ; les autres sont exclues des flux ET de la valeur terminale, et comptées à part.
    const xs = { flows: [], endValue: 0, held: 0, total: list.filter((x) => x.live).length, excluded: [] };
    list.forEach((x) => {
      if (!x.live) { if (x.txMode && x.rowsAt) x.rowsAt.forEach((r) => { const a = flowAmt(r); if (a != null) xs.flows.push({ date: r.date, f: (r.type === 'buy' ? 1 : -1) * a }); }); return; }
      const v = lastVals[x.id];
      if (!x.txMode || !x.rowsAt) { xs.excluded.push(x.name); return; }
      if (v === undefined) { /* position à zéro aujourd'hui : ses flux comptent, valeur terminale nulle */ } else if (v === null) { xs.excluded.push(x.name); return; } else { xs.endValue += v; xs.held++; }
      x.rowsAt.forEach((r) => { const a = flowAmt(r); if (a != null) xs.flows.push({ date: r.date, f: (r.type === 'buy' ? 1 : -1) * a }); });
    });
    xs.flows.sort((a, b) => (a.date < b.date ? -1 : 1));
    // performance pondérée dans le temps
    const perf = { points: [], from: null, pct: null };
    let lastPartial = -1; points.forEach((p, i) => { if (p.partial) lastPartial = i; });
    const s0 = lastPartial + 1;
    if (s0 < points.length - 1) {
      let idx = 1; perf.from = points[s0].date; perf.points.push({ date: points[s0].date, pct: 0 });
      for (let k = s0 + 1; k < points.length; k++) {
        const d0 = points[k - 1].date, d1 = points[k].date;
        const V0 = points[k - 1].value, V1 = points[k].value, fw = flowWeights(V0, flows.filter((f) => f.date > d0 && f.date <= d1), d0, d1), F = fw.F, W = fw.W, den = V0 + W;
        if (den > 1e-9) idx *= 1 + (V1 - V0 - F) / den;
        perf.points.push({ date: d1, pct: idx - 1 });
      }
      perf.pct = perf.points[perf.points.length - 1].pct;
    }
    const first = points[0], last = points[points.length - 1];
    const netFlows = flows.filter((f) => f.date > first.date && f.date <= last.date).reduce((s, f) => s + f.f, 0);
    const summary = { startDate: first.date, endDate: last.date, startValue: first.value, endValue: last.value, netFlows, marketGain: last.value - first.value - netFlows, perfPct: perf.pct, partialStart: first.partial, partialEnd: last.partial,
      investedEnd: last.cost, firstTx: firstTxAll === '9999-99-99' ? null : firstTxAll };
    const retro = list.some((x) => !x.txMode);
    return { points, coverage, perf, summary, retro, empty: false, allTx: list.every((x) => x.txMode), flows, xirrSet: xs };
  }


  /* ---------- catégorie d'un actif : ETF / action / à classer (jamais « action » par défaut sans indice) ---------- */
  const ETF_NAME = /\b(etf|ucits|ishares|lyxor|xtrackers|spdr|wisdomtree|vaneck|etn|amundi (msci|s&p|stoxx|ftse|euro|index|pea|prime)|vanguard (s&p|ftse|msci|total|all-world|funds|global|ftse))\b/i;
  function category(h) {
    if (h.typeLocked || h.typeSource === 'user') return h.type === 'etf_dist' || h.type === 'etf_acc' ? 'etf' : 'stock';
    if (h.type === 'etf_dist' || h.type === 'etf_acc') return 'etf';
    const it = String(h.instrumentType || '').toUpperCase();
    if (it === 'ETF' || it === 'MUTUALFUND') return 'etf';
    if (it === 'EQUITY') return 'stock';
    if (ETF_NAME.test(h.name || '')) return 'etf';
    return 'unknown';
  }

  /* ---------- liquidités (cash) par portefeuille ----------
     compte.cash = { amount (liquidités, devise de base), monthly (versement automatique mensuel), include (compter dans la valeur du portefeuille), asOf (date de saisie) }.
     Les liquidités ne comptent JAMAIS dans la plus-value ni dans la performance (ce n'est pas un gain) ; seulement, si la case est cochée, dans la valeur affichée. */
  /* SOLDE d'un portefeuille — toujours DÉDUIT des données (jamais un compteur modifié en place : pas de double versement entre deux appareils, suppression d'un achat = liquidités rendues) :
       solde = liquidités saisies (à la date asOf)  +  versements mensuels échus depuis  −  achats saisis dans l'application depuis (prix × quantité + frais)  +  produit net des ventes saisies depuis (prix × quantité − frais)  +  dividendes reçus saisis depuis (net, à leur date de paiement), en devise de base : cashBase.
     Versement : le jour choisi de chaque mois (monthlyDay, 1 par défaut ; mois courts : dernier jour), à partir de monthlyFrom (date de saisie du versement : jamais de rattrapage inventé).
     Un achat compte s'il a été enregistré (tx.cashAt) après la saisie des liquidités ; les achats antérieurs sont déjà dans le montant saisi. Le solde ne descend jamais sous 0 (short = manque). */
  const isoYMD = (y, m, d) => y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  function cashBalance(state, acc, today) {
    const c = (acc && acc.cash) || {}, base = num(c.amount), mo = num(c.monthly);
    today = today || new Date().toISOString().slice(0, 10);
    const asOf = /^\d{4}-\d{2}-\d{2}/.test(String(c.asOf || '')) ? String(c.asOf).slice(0, 10) : '', asAt = c.asOfAt || (asOf ? asOf + 'T23:59:59.999Z' : '');
    let deposits = 0, n = 0, next = null, day = null;
    if (mo > 0) {
      day = Math.min(31, Math.max(1, Math.round(num(c.monthlyDay)) || 1));
      const from = [c.monthlyFrom, asOf].filter(Boolean).sort().pop() || today;
      let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)) - 1;
      for (let k = 0; k < 1200; k++) {
        const len = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), d = isoYMD(y, m, Math.min(day, len));
        if (d > from) { if (d <= today) n++; else { next = d; break; } }
        m++; if (m > 11) { m = 0; y++; }
      }
      deposits = n * mo;
    }
    const mine = new Set((state.holdings || []).concat(state.archive || []).filter((h) => h.account === acc.id).map((h) => h.id));
    const flowTx = (type) => (state.transactions || []).filter((t) => t.type === type && num(t.cashBase) > 0 && mine.has(t.holdingId) && (!asAt || String(t.cashAt || '') > asAt));
    const spentTx = flowTx('buy'), soldTx = flowTx('sell');
    const divTx = (state.payments || []).filter((p) => num(p.cashBase) > 0 && mine.has(p.holdingId) && (!asAt || String(p.cashAt || '') > asAt) && (p.payDate || p.exDate || '9999') <= today);       // dividende saisi : compté à sa date de paiement
    const spent = spentTx.reduce((x, t) => x + num(t.cashBase), 0), received = soldTx.reduce((x, t) => x + num(t.cashBase), 0), divs = divTx.reduce((x, p) => x + num(p.cashBase), 0), raw = base + deposits + received + divs - spent;
    return { base, deposits, depositsN: n, spent, spentN: spentTx.length, received, receivedN: soldTx.length, divs, divsN: divTx.length, raw: Math.round(raw * 100) / 100, amount: Math.max(0, Math.round(raw * 100) / 100), short: raw < -0.005 ? Math.round(-raw * 100) / 100 : 0, next, day, monthly: mo };
  }
  function cashTotals(state, accountId, today) {
    const accs = (state.accounts || []).filter((a) => !accountId || accountId === 'all' || a.id === accountId);
    let amount = 0, included = 0, monthly = 0, n = 0;
    accs.forEach((a) => { const c = a.cash || {}, mo = num(c.monthly), v = cashBalance(state, a, today).amount; if (!(v > 0) && !(mo > 0)) return; n++; amount += v; monthly += mo; if (c.include === true) included += v; });
    return { amount, included, monthly, count: n };
  }

  /* ---------- variation journalière : mouvement de marché de la dernière séance sur les quantités détenues à la clôture précédente
     (un achat ou une vente du jour, un dépôt ou un retrait n'y comptent pas) ---------- */
  function dailyChange(state, convert, ids, todayISO, opts) {
    /* opts (facultatif) : { rate(cur), ratePrev(cur) } = taux du jour et de la veille (unités de devise pour 1 €) : l'effet de change du jour est alors inclus
       (comme chez un courtier : valeur en euros d'aujourd'hui − valeur en euros de la veille). Sans taux de la veille, repli sur le taux actuel. */
    const o = opts || {}, fxOn = typeof o.rate === 'function' && typeof o.ratePrev === 'function', baseCode = o.base || 'EUR';
    let amount = 0, base = 0, cnt = 0, total = 0, asOf = null; const missing = [], rows = [], noPru = [];
    (state.holdings || []).forEach((h) => {
      if (ids && !ids.has(h.id)) return;
      if (!(num(h.quantity) > 0) || !(h.price > 0)) return;
      total++; const name = h.name || h.displayTicker || h.ticker, cur = h.currency || 'EUR';
      if (invested(h) === null) { noPru.push(name); rows.push({ id: h.id, name, cur, qty: num(h.quantity), price: h.price, prevClose: h.prevClose || null, delta: null, why: 'PRU absent : non comptée dans la plus-value (sa valeur reste dans le portefeuille)' }); return; }
      if (!(h.prevClose > 0) || !h.prevCloseAt) { missing.push(name); rows.push({ id: h.id, name, cur, qty: num(h.quantity), price: h.price, prevClose: null, delta: null, why: 'clôture précédente absente' }); return; }
      const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell')), consistent = txs.length && Math.abs(txs.reduce((s, t) => s + (t.type === 'buy' ? 1 : -1) * num(t.qty), 0) - num(h.quantity)) <= 1e-6;
      const q = quantityAt(state, h, h.prevCloseAt);
      let nowB = null, prevB = null, fxUsed = false;
      if (fxOn) {
        const rc = cur === 'EUR' ? 1 : o.rate(cur), rcp = cur === 'EUR' ? 1 : o.ratePrev(cur), rb = baseCode === 'EUR' ? 1 : o.rate(baseCode), rbp = baseCode === 'EUR' ? 1 : o.ratePrev(baseCode);
        if (rc && rcp && rb && rbp) { nowB = q * h.price / rc * rb; prevB = q * h.prevClose / rcp * rbp; fxUsed = cur !== baseCode; }
      }
      if (nowB === null) { nowB = convert(q * h.price, cur); prevB = convert(q * h.prevClose, cur); }
      if (nowB === null || prevB === null) { missing.push(name); rows.push({ id: h.id, name, cur, qty: q, price: h.price, prevClose: h.prevClose, delta: null, why: 'taux de change indisponible' }); return; }
      let a = nowB - prevB, bought = 0, boughtTx = null, boughtSkip = null;
      if (consistent) {            // achats faits depuis la clôture précédente : gain depuis leur prix d'achat (prix connu, même devise)
        /* Seuls de VRAIS achats nets de la journée comptent : ni opération d'ouverture / approximative, ni livraison gratuite, ni achat compensé par une vente depuis la clôture
           précédente (la quantité détenue n'a alors pas augmenté), ni prix d'achat sans rapport avec le cours (devise différente, erreur de saisie : écart de plus de 40 %).
           Sinon l'achat n'est pas compté et la raison est affichée : jamais un gain inventé. */
        const after = txs.filter((t) => t.date > h.prevCloseAt), buys = after.filter((t) => t.type === 'buy'), sells = after.filter((t) => t.type === 'sell');
        if (buys.length) {
          const real = buys.filter((t) => !t.opening && !t.approx && !t.corp && num(t.price) > 0 && (t.currency || cur) === cur), sumB = buys.reduce((s, t) => s + num(t.qty), 0), sumS = sells.reduce((s, t) => s + num(t.qty), 0), net = num(h.quantity) - q;
          const plausible = real.every((t) => { const r = h.price / num(t.price); return r > 0.6 && r < 1.67; });
          if (real.length !== buys.length || sumS > 1e-9 || !(net > 1e-9) || Math.abs(sumB - net) > 1e-6 * Math.max(1, net) || !plausible) {
            boughtSkip = { reason: real.length !== buys.length ? 'opération d\'ouverture, livraison gratuite ou prix / devise d\'achat inexploitable' : sumS > 1e-9 || !(net > 1e-9) ? 'achat compensé par une vente depuis la clôture précédente' : !plausible ? 'prix d\'achat sans rapport avec le cours (devise ?)' : 'quantités incohérentes', txs: buys.map((t) => ({ date: t.date, qty: num(t.qty), price: num(t.price) || null, cur: t.currency || cur })) };
          } else {
            const gain = real.reduce((s, t) => s + num(t.qty) * (h.price - num(t.price)), 0);
            const g = gain ? convert(gain, cur) : 0; if (g !== null && g) { a += g; bought = g; boughtTx = real.map((t) => ({ date: t.date, qty: num(t.qty), price: num(t.price), cur })); }
          }
        }
      }
      amount += a; base += prevB; cnt++; if (!asOf || h.prevCloseAt > asOf) asOf = h.prevCloseAt;
      rows.push({ id: h.id, name, cur, qty: q, price: h.price, prevClose: h.prevClose, prevCloseAt: h.prevCloseAt, priceAt: h.priceAt || null, delta: a, pct: prevB > 0 ? a / prevB : null, fx: fxUsed, bought, boughtTx, boughtSkip });
    });
    return { amount, pct: base > 0 ? amount / base : null, count: cnt, total, missing, noPru, prevDate: asOf, rows };
  }

  /* ---------- rendement annualisé pondéré par les flux (TRI / XIRR) ----------
     Flux : chaque achat (−) et chaque vente (+) daté, en devise de base au taux du mois ; valeur terminale = valeur actuelle des positions détenues.
     Dividendes exclus. Calculé seulement si TOUTES les positions détenues ont un historique d'opérations cohérent, sont valorisées, et si l'historique couvre ≥ 1 an. */
  function xirr(hist, today) {
    const fail = (reason) => ({ rate: null, reason });
    if (!hist || hist.empty || !hist.flows || !hist.flows.length) return fail('aucune opération');
    const last = hist.points[hist.points.length - 1];
    const strict = hist.allTx && last && !last.partial;
    let flows0 = hist.flows, endV = last ? last.value : 0, scope = null;
    if (!strict) {                                               // repli : seulement les positions exploitables (historique d'opérations cohérent et cours disponible)
      const xs = hist.xirrSet;
      if (!xs || !xs.flows.length || !xs.held) return fail(!hist.allTx ? 'historique d\'opérations incomplet pour ' + hist.coverage.retro.length + ' position(s)' : 'cours manquants');
      flows0 = xs.flows; endV = xs.endValue; scope = { held: xs.held, total: xs.total, excluded: xs.excluded };
    }
    const flows = flows0.slice().sort((a, b) => (a.date < b.date ? -1 : 1)), t0 = flows[0].date, tN = toISO(today || new Date());
    const day = (d) => { const a = d.split('-').map(Number); return Date.UTC(a[0], a[1] - 1, a[2]) / 86400000; };
    const span = day(tN) - day(t0); if (span < 365) return fail('moins d\'un an d\'historique');
    const cfs = flows.map((f) => ({ t: (day(f.date) - day(t0)) / 365, v: -f.f })).concat([{ t: span / 365, v: endV }]);
    const f = (r) => cfs.reduce((s, c) => s + c.v / Math.pow(1 + r, c.t), 0);
    let lo = -0.95, hi = 10, flo = f(lo), fhi = f(hi);
    if (!isFinite(flo) || !isFinite(fhi) || flo * fhi > 0) return fail('calcul impossible');
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, fm = f(mid); if (Math.abs(fm) < 1e-9) { lo = hi = mid; break; } if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } }
    return { rate: (lo + hi) / 2, from: t0, years: span / 365, flows: flows.length, scope };
  }

  /* ---------- RENTABILITÉ RÉELLE d'une période (portefeuille sélectionné × période choisie) ----------
     hist : Engine.portfolioHistory (points = valeur des positions, flows = achats (+) / ventes (−) en devise de base) ; dividends : [{ date, v }] versements perçus (devise de base).
     Gain total = (valeur finale − valeur initiale − apports nets) + dividendes : un achat n'est JAMAIS un gain, une vente n'est JAMAIS une perte.
     % = performance pondérée dans le temps (TWR) : chaînage des sous-périodes entre deux dates de la courbe, en neutralisant l'effet de chaque apport / retrait ;
     un dividende perçu compte comme rendement de la sous-période où il tombe. Annualisé = TRI (XIRR) sur les flux réels, si la période dépasse un an.
     Début effectif : le calcul démarre à la première date de la période où toutes les positions détenues sont valorisées et où le portefeuille est investi (jamais de cours inventé). */
  function periodReturn(hist, dividends, today, req) {
    const fail = (reason) => ({ ok: false, reason });
    if (!hist || hist.empty || !hist.points || hist.points.length < 2) return fail('aucune donnée');
    const pts = hist.points, flows = hist.flows || [], divs = (dividends || []).filter((d) => d && d.date && isFinite(d.v));
    let e = pts.length - 1; while (e > 0 && pts[e].partial) e--;
    if (e < 1) return fail('cours manquants à la date de fin');
    let lastPartial = -1; for (let i = 0; i <= e; i++) if (pts[i].partial) lastPartial = i;
    let s = lastPartial + 1; if (s >= e) return fail('cours manquants sur la période');
    const flowIn = (a, b) => flows.filter((f) => f.date > a && f.date <= b), divIn = (a, b) => divs.filter((d) => d.date > a && d.date <= b);
    while (s < e && !(pts[s].value > 1e-9) && !flowIn(pts[s].date, pts[s + 1].date).length) s++;       // avant le premier investissement : rien à mesurer
    if (s >= e) return fail('aucun investissement sur la période');
    const d0 = pts[s].date, d1 = pts[e].date;
    const V0 = pts[s].value, V1 = pts[e].value;
    const fl = flowIn(d0, d1), buys = fl.filter((f) => f.f > 0).reduce((a, f) => a + f.f, 0), sells = Math.abs(fl.filter((f) => f.f < 0).reduce((a, f) => a + f.f, 0)), F = buys - sells;
    const dv = divIn(d0, d1), D = dv.reduce((a, d) => a + d.v, 0);
    // pondération dans le temps
    let idx = 1, wsum = 0;
    wsum = flowWeights(V0, fl, d0, d1).W;
    for (let k = s + 1; k <= e; k++) {
      const a = pts[k - 1].date, b = pts[k].date;
      const fwk = flowWeights(pts[k - 1].value, flowIn(a, b), a, b), Fk = fwk.F, Wk = fwk.W;
      const Dk = divIn(a, b).reduce((x, d) => x + d.v, 0), den = pts[k - 1].value + Wk;
      if (den > 1e-9) idx *= 1 + (pts[k].value - pts[k - 1].value - Fk + Dk) / den;
    }
    const marketGain = V1 - V0 - F, totalGain = marketGain + D, base = V0 + wsum;
    // TRI annualisé (période > 1 an) : −valeur initiale, −achats / +ventes, +dividendes, +valeur finale
    let annualized = null; const days = dayNum(d1) - dayNum(d0);
    if (days >= 365) {
      const cfs = [{ t: 0, v: -V0 }].concat(fl.map((f) => ({ t: (dayNum(f.date) - dayNum(d0)) / 365, v: -f.f })), dv.map((d) => ({ t: (dayNum(d.date) - dayNum(d0)) / 365, v: d.v })), [{ t: days / 365, v: V1 }]);
      const f = (r) => cfs.reduce((x, c) => x + c.v / Math.pow(1 + r, c.t), 0);
      let lo = -0.95, hi = 10, flo = f(lo), fhi = f(hi);
      if (isFinite(flo) && isFinite(fhi) && flo * fhi <= 0) { for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2, fm = f(mid); if (Math.abs(fm) < 1e-9) { lo = hi = mid; break; } if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; } } annualized = (lo + hi) / 2; }
    }
    const reqFrom = req && req.from ? req.from : null;
    return { ok: true, from: d0, to: d1, days, V0, V1, buys, sells, netFlows: F, marketGain, dividends: D, dividendCount: dv.length, totalGain, pct: idx - 1, pctOnCapital: base > 1e-9 ? totalGain / base : null, annualized,
      truncated: !!(reqFrom && dayNum(d0) - dayNum(reqFrom) > 35), reqFrom, endPartial: e < pts.length - 1, retro: !!hist.retro, retroNames: (hist.coverage && hist.coverage.retro) || [] };
  }

  /* ---------- performance par actif et globale (PRU) ---------- */
  function performance(state, convert, ids) {
    const rows = []; let value = 0, cost = 0, gain = 0, valAll = 0;
    (state.holdings || []).forEach((h) => {
      if (ids && !ids.has(h.id)) return;
      const v = value_(h), inv = invested(h);
      const cv = v === null ? null : convert(v, h.currency || 'EUR'), ci = inv === null ? null : convert(inv, costCur(h));
      if (cv !== null) valAll += cv;
      const g = cv !== null && ci !== null ? cv - ci : null;
      if (g !== null) { value += cv; cost += ci; gain += g; }
      rows.push({ id: h.id, ticker: h.displayTicker || h.ticker, name: h.name || '', value: cv, cost: ci, gain: g, pct: g !== null && ci > 0 ? g / ci : null });
    });
    rows.forEach((r) => { r.weight = r.value !== null && valAll > 0 ? r.value / valAll : null; });
    const ranked = rows.filter((r) => r.pct !== null).sort((a, b) => b.pct - a.pct);
    return { rows, value, cost, gain, pct: cost > 0 ? gain / cost : null, count: ranked.length, valueAll: valAll, best: ranked.slice(0, 3), worst: ranked.slice(-3).reverse().filter((r) => r.pct < 0 || ranked.length > 3) };
  }
  const value_ = (h) => value(h);

  /* ---------- répartition (secteur, pays, devise, type, compte…) ---------- */
  function allocation(state, keyFn, basis, convert, ids, topN) {
    const sums = {}, counts = {}; let total = 0, excluded = 0, fallback = 0;
    (state.holdings || []).forEach((h) => {
      if (ids && !ids.has(h.id)) return;
      let w = null;
      if (basis === 'dividend') { const g = annualPerShare(h) * num(h.quantity); w = g > 0 ? convert(g, divCur(h)) : null; }
      else if (basis === 'cost') { const i = invested(h); w = i === null ? null : convert(i, costCur(h)); }
      else {                                       // valeur de marché ; à défaut, montant investi (compté à part)
        const v = value_(h); w = v === null ? null : convert(v, h.currency || 'EUR');
        if (w === null) { const i = invested(h); const ci = i === null ? null : convert(i, costCur(h)); if (ci !== null) { w = ci; fallback++; } }
      }
      if (w === null || !(w > 0)) { excluded++; return; }
      const k = keyFn(h) || 'Non renseigné'; sums[k] = (sums[k] || 0) + w; counts[k] = (counts[k] || 0) + 1; total += w;
    });
    const items = Object.keys(sums).map((k) => ({ key: k, value: sums[k], count: counts[k], pct: total > 0 ? sums[k] / total : 0 })).sort((a, b) => b.value - a.value);
    const top = items.slice(0, topN || 8), rest = items.slice(topN || 8);
    if (rest.length) top.push({ key: 'Autres', value: rest.reduce((s, x) => s + x.value, 0), count: rest.reduce((s, x) => s + x.count, 0), pct: rest.reduce((s, x) => s + x.pct, 0), rest: rest.map((x) => x.key) });
    return { items: top, all: items, total, excluded, fallback };
  }

  /* Anti-doublon à l'import / à la saisie : un même versement = même actif + même date + même montant. */
  function paymentKey(p) {
    return [p.holdingId || p.ticker, p.payDate || p.exDate || '', Math.round(num(p.gross) * 100)].join('|');
  }

  /* ---------- HISTORIQUE DES DIVIDENDES REÇUS (reconstitué) ----------
     Quantité éligible à une date de détachement = titres détenus à la CLÔTURE DE LA VEILLE (un achat le jour du détachement n'ouvre pas droit au dividende ;
     une vente ce jour-là le conserve), d'après le grand livre des opérations (achats, ventes, livraisons, splits validés), ramenée à la base actuelle des
     fractionnements du marché (les montants Yahoo sont ajustés des splits). Sans historique d'opérations cohérent avec la quantité actuelle, la date
     d'acquisition est INCONNUE : le titre est signalé, jamais supposé détenu depuis toujours. */
  function heldQtyFn(state, h) {
    const cq = num(h.quantity), tol = 1e-6 * Math.max(1, cq);
    if (!Ledger) return { ok: false, reason: 'module de calcul indisponible' };
    const { entries, txs } = Ledger.entriesFor(state, h);
    if (!txs.length) return { ok: false, reason: 'aucune opération importée : date d\'acquisition inconnue' };
    const mkt = (h.splits || []).filter((x) => x && x.date && x.ratio > 0);
    const corpSplits = entries.filter((e) => e.type === 'split'), near = (d1, d2) => Math.abs(Date.parse(d1) - Date.parse(d2)) < 5 * 86400000;
    const mktOnly = mkt.filter((x) => !corpSplits.some((c) => near(c.date, x.date)));
    const withM = Ledger.run(entries.concat(mktOnly.map((x) => ({ date: x.date, time: '', type: 'split', qty: 0, ratio: x.ratio, amt: null })))), noM = Ledger.run(entries);
    const useM = Math.abs(withM.qty - cq) <= tol, useN = Math.abs(noM.qty - cq) <= tol;
    if (!useM && !useN) return { ok: false, reason: 'historique d\'opérations incohérent avec la quantité actuelle (' + fmtQ_(noM.qty) + ' calculée, ' + fmtQ_(cq) + ' enregistrée)' };
    const rows = (useM ? withM : noM).rows, first = rows.length ? rows[0].date : null;
    return { ok: true, first, qtyBefore: (dateISO) => { let q = 0; for (let i = 0; i < rows.length; i++) { if (rows[i].date < dateISO) q = rows[i].qtyAfter; else break; } return Math.max(0, q) * splitAfter(mkt, dateISO); } };
  }
  const fmtQ_ = (x) => String(Math.round(x * 1e4) / 1e4);

  /* Propositions de dividendes historiques pour les positions détenues. h.divHist = { at, items: [[exDate, montant par titre (devise de cotation)]] } (relais Yahoo).
     Ne modifie rien ; renvoie les versements à valider, les doublons évités et les titres non calculables avec la raison. */
  function dividendProposals(state, today, uid, opt) {
    opt = opt || {}; const todayS = toISO(today || new Date()), dN = (d) => Date.parse(d) / 86400000;
    const out = { proposals: [], already: [], notEligible: 0, unverifiable: [], noData: [], accumulating: [], notFetched: [], pending: 0, atypical: 0 };
    const pays = (state.payments || []).filter(D.isDividend);        // le « dû » se compare aux versements RÉELS de dividende uniquement (pas aux indemnités de rompus)
    const ymOf_ = (d) => d.slice(0, 7), nextYm = (d) => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); return m === 12 ? (y + 1) + '-01' : y + '-' + pad2(m + 1); };
    const insts = (state.holdings || []).map((h) => ({ h, closed: false })).concat(opt.noArchive ? [] : (state.archive || []).map((h) => ({ h, closed: true }))).filter((x) => !opt.ids || opt.ids.has(x.h.id));
    insts.forEach(({ h, closed }) => {
      const name = h.name || h.displayTicker || h.ticker;
      if (isAccumulating(h)) { out.accumulating.push(name); return; }
      if (!h.divHist || !Array.isArray(h.divHist.items)) { if (!closed) out.notFetched.push(name); return; }
      if (!h.divHist.items.length) { if (!closed) out.noData.push(name); return; }
      const f = heldQtyFn(state, h); if (!f.ok) { if (!closed || f.reason.indexOf('incohérent') >= 0) out.unverifiable.push({ id: h.id, name, reason: f.reason, closed }); return; }
      const mineAll = pays.filter((p) => p.holdingId === h.id);
      const mine = mineAll;
      const rate = taxRate(h), cur = h.divHist.currency || h.currency || 'EUR';
      const priceAt = (ex) => { const hh = h.hist; if (!hh || !hh.from || !hh.c) return null; const m = (Number(ex.slice(0, 4)) - Number(hh.from.slice(0, 4))) * 12 + Number(ex.slice(5, 7)) - Number(hh.from.slice(5, 7)); const v = hh.c[m]; return v > 0 ? v : null; };
      const uni = D.exUniverse(state, h.id, h.divHist.items.map((x) => x[0]));
      h.divHist.items.forEach((it) => {
        const ex = it[0], amt = num(it[1]); if (!ex || !(amt > 0) || ex > todayS) return;
        const qty = f.qtyBefore(ex);
        if (!(qty > 1e-9)) { out.notEligible++; return; }                    // pas détenu la veille du détachement (acheté après, ou déjà vendu)
        const due = dueAt(state, h, ex, amt, f.qtyBefore);
        const gross = Math.round(due.gross * 100) / 100, age = Math.round(dN(todayS) - dN(ex)), px = priceAt(ex);
        const dup = mine.some((p) => D.covers(state, p, { holdingId: h.id, exDate: ex, perShare: amt, gross }, uni));
        const pending = age < 45, atypical = !!(px && amt / px > 0.4);        // < 45 j depuis le détachement : paiement peut-être pas encore reçu ; montant > 40 % du cours : donnée suspecte
        const row = { id: uid ? uid() : null, holdingId: h.id, ticker: h.displayTicker || h.ticker, name, closed, exDate: ex, payDate: null, qty: Math.round(qty * 1e6) / 1e6, perShare: amt, gross, bonus: due.bonus > 0 ? Math.round(due.bonus * 100) / 100 : 0, bonusQty: due.bonusQty,
          tax: rate === null ? null : Math.round(gross * rate) / 100, net: rate === null ? null : Math.round(gross * (100 - rate)) / 100, taxEstimated: rate !== null, fees: null, currency: cur,
          source: 'market-history', estimated: true, ageDays: age, pending, atypical };
        if (dup) out.already.push(row); else { out.proposals.push(row); if (pending) out.pending++; if (atypical) out.atypical++; }
      });
    });
    out.proposals.sort((a, b) => (a.exDate < b.exDate ? 1 : -1));
    return out;
  }

  /* RAPPEL DU PLAN D'ÉPARGNE (réglages : state.settings.dca = { on, days: [2, 16] }). La dernière date du plan STRICTEMENT passée (E) : si aucun import de transactions n'a eu lieu après E
     et qu'aucun achat importé n'est daté du jour E ou après, les exécutions de cette date ne sont pas encore dans l'application. Aucun achat n'est jamais créé : seulement un rappel. */
  function dcaDue(state, todayISO) {
    const d = (state.settings && state.settings.dca) || {}; if (!d.on) return null;
    const days = (d.days || []).map(Number).filter((x) => x >= 1 && x <= 28).sort((a, b) => a - b); if (!days.length) return null;
    const p = String(todayISO).split('-').map(Number), cands = [];
    for (let k = 0; k >= -1; k--) { const t = new Date(p[0], p[1] - 1 + k, 1); days.forEach((dd) => cands.push(iso(t.getFullYear(), t.getMonth() + 1, dd))); }
    const due = cands.filter((c) => c < todayISO).sort().pop(); if (!due) return null;
    const imps = (state.dividendImports || []).filter((x) => x.kind === 'transactions' && x.at).map((x) => String(x.at).slice(0, 10)).sort(), lastImport = imps[imps.length - 1] || null;
    const txd = (state.transactions || []).filter((t) => t.source === 'csv' && t.date).map((t) => t.date).sort(), lastTx = txd[txd.length - 1] || null;
    if ((lastImport && lastImport > due) || (lastTx && lastTx >= due)) return null;
    return { due, lastImport, lastTx };
  }

  root.Engine = {
    dueAt, cashBalance, valueSeries, portfolioHistory, periodReturn, category, dailyChange, xirr, performance, allocation, ymOf, addYM, closeAt, TYPES, dcaDue, dividendStopped, positionFor, positionFromEntries, isAccumulating, isPayer, dividendStatus, cashTotals, annualPerShare, divCur, annualInPos, taxRate, invested, costCur, value, portfolioValue, unrealized, yieldOnPrice, quantityAt, positionFromTransactions,
    buildEvents, amount, sumEvents, runRate, yieldOnCost, investedTotal, receivedBetween, yoy, monthlySeries, yearlySeries,
    forecast12, nextEvents, distribution, paymentKey, heldQtyFn, dividendProposals, toISO, parse, iso
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Engine;
})(typeof self !== 'undefined' ? self : this);
