/* ==================================================================
   fxperf.js — PERFORMANCE DU CHANGE (Forex) : sépare, pour chaque position, chaque vente et chaque dividende en devise étrangère,
   la performance de l'ACTIF (cours, dans sa devise) de la performance du CHANGE (variation de la devise face à l'euro).
   Module PUR (testable sous Node) ; ne modifie jamais l'état : ni PRU, ni transactions, ni dividendes.

   Conventions : un taux est exprimé « unités de devise pour 1 € » (1 € = 1,10 USD). Devise de base : l'euro (la fonction est inactive sinon).
   Taux de RÉFÉRENCE d'une position = taux moyen pondéré auquel ses achats ont réellement été convertis (coût local / coût en euros hors frais).
   Taux d'une opération, par ordre de fiabilité :
     1. « courtier » : taux appliqué par le courtier (colonne « Taux de change » de DEGIRO, ou montant réel en euros débité / crédité) ;
     2. « estimé » : taux historique de la date de l'opération (BCE) — toujours signalé comme estimation ;
     3. aucun : rien n'est calculé (jamais de valeur inventée).
   Décomposition (devise locale L, taux r = L par €) :
     gain d'actif en € (au taux de référence) = (valeur locale − coût local) / r_réf
     gain de change en €                       = valeur locale × (1/r_actuel − 1/r_réf)
     total                                     = valeur en € − coût en € (hors frais)
   Exemple (dividende) : 100 USD, taux de paiement 1,10 → 90,91 € ; au taux de référence 1,05 → 95,24 € ; change = −4,33 €.
   ================================================================== */
(function (root) {
  'use strict';
  const Ledger = (typeof require === 'function' && typeof module !== 'undefined' && !root.Ledger) ? require('./ledger.js') : root.Ledger;
  const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
  const r2 = (x) => Math.round(x * 100) / 100;
  const EPS = 1e-9;
  const costCurOf = (h) => h.costCurrency || h.currency || 'EUR';

  /* Taux d'une opération : { rate (unités de devise pour 1 €), source: 'courtier' | 'estimé' } ou null. */
  function opRate(t, cur, ctx) {
    const q = num(t.qty), p = num(t.price);
    if (num(t.fxRate) > 0 && (t.currency || cur) === cur) return { rate: num(t.fxRate), source: 'courtier' };
    if (q > 0 && p > 0 && t.amountAcct != null && (t.acctCur || 'EUR') === 'EUR' && (t.currency || cur) === cur) {
      const fees = num(t.fees), ex = t.type === 'buy' ? num(t.amountAcct) - fees : num(t.amountAcct) + fees;      // montant réel en euros hors frais (frais supposés en euros)
      if (ex > 0) return { rate: q * p / ex, source: 'courtier' };
    }
    const h = ctx.on ? ctx.on(cur, t.date) : null;
    return h > 0 ? { rate: h, source: 'estimé' } : null;
  }

  /* Rejoue les opérations d'une position (moyenne pondérée, comme le grand livre) en suivant le coût en devise locale ET en euros. */
  function replay(state, h, ctx, opt) {
    opt = opt || {};
    const cur = h.currency || 'EUR', out = { cur, qty: 0, costLocal: 0, costBase: 0, costBaseFees: 0, sells: [], n: 0, nBroker: 0, nEst: 0, nMissing: 0, foreignTx: 0, noPrice: 0, asOf: opt.asOf || null };
    const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell') && t.date && !t.splitPair && (!opt.asOf || t.date <= opt.asOf))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time || '') < (b.time || '') ? -1 : (a.time || '') > (b.time || '') ? 1 : 0));
    const corp = (state.corp || []).filter((c) => c.validated !== false && c.kind === 'split' && Ledger && Ledger.holdingIsin && c.isin === Ledger.holdingIsin(h) && (!opt.asOf || c.date <= opt.asOf));
    const events = txs.map((t) => ({ d: t.date, k: 'tx', t })).concat(corp.map((c) => ({ d: c.date, k: 'split', c }))).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
    events.forEach((ev) => {
      if (ev.k === 'split') { const r = num(ev.c.ratio); if (r > 0) out.qty *= r; return; }
      const t = ev.t, q = num(t.qty); out.n++;
      if (t.corp) { if (t.type === 'buy') out.qty += q; else { const p = out.qty > EPS ? Math.min(1, q / out.qty) : 0; out.costLocal -= out.costLocal * p; out.costBase -= out.costBase * p; out.costBaseFees -= out.costBaseFees * p; out.qty = Math.max(0, out.qty - q); } return; }     // livraison gratuite / retrait : sans montant
      const tcur = t.currency || cur;
      if (tcur !== cur || !(num(t.price) > 0)) { if (tcur !== cur) out.foreignTx++; else out.noPrice++; out.nMissing++; if (t.type === 'buy') out.qty += q; else out.qty = Math.max(0, out.qty - q); return; }
      const rt = opRate(t, cur, ctx);
      if (!rt) { out.nMissing++; if (t.type === 'buy') out.qty += q; else out.qty = Math.max(0, out.qty - q); return; }
      if (rt.source === 'courtier') out.nBroker++; else out.nEst++;
      const local = q * num(t.price), baseEx = local / rt.rate;
      if (t.type === 'buy') { out.qty += q; out.costLocal += local; out.costBase += baseEx; out.costBaseFees += (t.amountAcct != null && (t.acctCur || 'EUR') === 'EUR') ? num(t.amountAcct) : baseEx + num(t.fees); return; }
      const p = out.qty > EPS ? Math.min(1, q / out.qty) : 0, cL = out.costLocal * p, cB = out.costBase * p, cBF = out.costBaseFees * p, refRate = cB > EPS ? cL / cB : null;
      const proceedsBaseActual = t.amountAcct != null && (t.acctCur || 'EUR') === 'EUR' ? num(t.amountAcct) : baseEx - num(t.fees);
      const s = { date: t.date, qty: q, proceedsLocal: local, costLocal: cL, refRate, saleRate: rt.rate, saleSource: rt.source, proceedsBase: proceedsBaseActual, costBase: cBF, fees: num(t.fees),
        assetGain: refRate ? (local - cL) / refRate : null, fxImpact: refRate ? local * (1 / rt.rate - 1 / refRate) : null, realBase: proceedsBaseActual - cBF };
      s.fxPct = refRate && cB > EPS ? s.fxImpact / cB : null; s.assetPct = refRate && cB > EPS ? s.assetGain / cB : null; s.estimated = rt.source === 'estimé';
      out.sells.push(s); out.costLocal -= cL; out.costBase -= cB; out.costBaseFees -= cBF; out.qty = Math.max(0, out.qty - q);
    });
    out.refRate = out.costBase > EPS && out.costLocal > EPS ? out.costLocal / out.costBase : null;
    return out;
  }

  /* Position détenue : latent. */
  function positionFx(state, h, ctx) {
    if (!ctx || (ctx.base || 'EUR') !== 'EUR') return { available: false, why: 'disponible quand la devise de base est l\'euro' };
    const cur = h.currency || 'EUR'; if (cur === 'EUR') return { available: false, domestic: true };
    const rp = replay(state, h, ctx), now = ctx.now ? ctx.now(cur) : null, price = num(h.price), qh = num(h.quantity);
    const base = { available: true, cur, ref: rp, nowRate: now || null, refRate: rp.refRate, estimated: rp.nEst > 0, brokerOps: rp.nBroker, estOps: rp.nEst, missingOps: rp.nMissing, sells: rp.sells };
    if (!(qh > EPS)) return Object.assign(base, { held: false });
    if (!rp.refRate || !(price > 0) || !now) return Object.assign(base, { held: true, ok: false, why: !rp.refRate ? 'taux d\'achat inconnu (opérations sans prix ou sans taux)' : !(price > 0) ? 'cours indisponible' : 'taux actuel indisponible' });
    const consistent = Math.abs(rp.qty - qh) <= 1e-6 * Math.max(1, qh) && rp.nMissing === 0;
    const valueLocal = qh * price, valueBase = valueLocal / now, costLocal = rp.costLocal, costBase = rp.costBase;
    const fxGain = valueLocal * (1 / now - 1 / rp.refRate), assetGain = (valueLocal - costLocal) / rp.refRate;
    return Object.assign(base, { held: true, ok: true, consistent, valueLocal, valueBase, costLocal, costBase, assetGain, fxGain, totalGain: valueBase - costBase,
      fxPct: costBase > EPS ? fxGain / costBase : null, assetPct: costBase > EPS ? assetGain / costBase : null, assetPctLocal: costLocal > EPS ? (valueLocal - costLocal) / costLocal : null, fxRatePct: 1 / now / (1 / rp.refRate) - 1 });
  }

  /* Dividende en devise étrangère : montant reçu converti au taux du paiement vs au taux de référence de la position à cette date. */
  function dividendFx(state, p, ctx) {
    if (!ctx || (ctx.base || 'EUR') !== 'EUR') return null;
    const cur = p.currency || 'EUR'; if (cur === 'EUR') return null;
    const date = p.payDate || p.exDate; if (!date) return null;
    const h = (state.holdings || []).concat(state.archive || []).find((x) => x.id === p.holdingId); if (!h) return null;
    const useNet = p.net != null && isFinite(Number(p.net)), amount = useNet ? num(p.net) : num(p.gross); if (!(amount > 0)) return null;
    const payRate = num(p.fxRate) > 0 ? { rate: num(p.fxRate), source: 'courtier' } : (ctx.on && ctx.on(cur, date) > 0 ? { rate: ctx.on(cur, date), source: 'estimé' } : null);
    const rp = replay(state, h, ctx, { asOf: date });
    if (!payRate) return { ok: false, cur, date, amountLocal: amount, why: 'taux du jour de paiement indisponible' };
    if (!rp.refRate) return { ok: false, cur, date, amountLocal: amount, payRate: payRate.rate, paySource: payRate.source, amountBase: amount / payRate.rate, why: 'taux d\'achat de la position inconnu' };
    const amountBase = amount / payRate.rate, theory = amount / rp.refRate, impact = amountBase - theory;
    return { ok: true, cur, date, amountLocal: amount, basis: useNet ? 'net' : 'brut', payRate: payRate.rate, paySource: payRate.source, refRate: rp.refRate, amountBase, theory, impact, pct: theory > EPS ? impact / theory : null, estimated: payRate.source === 'estimé' || rp.nEst > 0 };
  }

  /* Synthèse par devise : exposition, impact latent, impact réalisé (ventes), impact des dividendes. Les devises n'apparaissent que si elles sont présentes. */
  function summary(state, ctx) {
    const rows = {}; const row = (c) => rows[c] || (rows[c] = { cur: c, nowRate: ctx.now ? ctx.now(c) : null, exposure: 0, positions: [], fxUnrealized: 0, fxRealized: 0, fxDividends: 0, estimated: false, incomplete: 0, sells: [], divs: [], ops: { broker: 0, est: 0, missing: 0 }, divCount: { est: 0, broker: 0, missing: 0 } });
    if (!ctx || (ctx.base || 'EUR') !== 'EUR') return { available: false, rows: [], totals: { fxUnrealized: 0, fxRealized: 0, fxDividends: 0, fxTotal: 0, assetUnrealized: 0 } };
    const insts = (state.holdings || []).concat(state.archive || []);
    insts.forEach((h) => {
      const cur = h.currency || 'EUR'; if (cur === 'EUR') return;
      const held = (state.holdings || []).includes(h), pf = positionFx(state, h, ctx), r = row(cur);
      if (pf.available) { r.ops.broker += pf.brokerOps || 0; r.ops.est += pf.estOps || 0; r.ops.missing += pf.missingOps || 0; }
      if (held && num(h.quantity) > 0 && num(h.price) > 0 && r.nowRate) r.exposure += num(h.quantity) * num(h.price) / r.nowRate;
      if (held && pf.ok) { r.fxUnrealized += pf.fxGain; r.positions.push({ id: h.id, name: h.name || h.displayTicker || h.ticker, fxGain: pf.fxGain, assetGain: pf.assetGain, fxPct: pf.fxPct, estimated: pf.estimated, consistent: pf.consistent }); if (pf.estimated) r.estimated = true; if (!pf.consistent) r.incomplete++; }
      else if (held && num(h.quantity) > 0) { r.incomplete++; r.positions.push({ id: h.id, name: h.name || h.displayTicker || h.ticker, fxGain: null, why: pf.why || 'non calculable' }); }
      (pf.sells || []).forEach((s) => { if (s.fxImpact != null) { r.fxRealized += s.fxImpact; if (s.estimated) r.estimated = true; r.sells.push(Object.assign({ id: h.id, name: h.name || h.displayTicker || h.ticker }, s)); } });
    });
    (state.payments || []).filter((p) => p && p.verified !== false && !p.estimated && p.source !== 'auto' && p.source !== 'market-history').forEach((p) => {
      if (p.kind === 'rompu') return; const cur = p.currency || 'EUR'; if (cur === 'EUR') return;
      const d = dividendFx(state, p, ctx); const r = row(cur); if (!d) return; if (d.ok) { r.fxDividends += d.impact; r.divCount[d.paySource === 'courtier' ? 'broker' : 'est']++; if (d.estimated) r.estimated = true; r.divs.push(Object.assign({ id: p.id, name: p.name || p.ticker }, d)); } else { r.incomplete++; r.divCount.missing++; }
    });
    const list = Object.keys(rows).map((k) => { const r = rows[k]; r.total = r.fxUnrealized + r.fxRealized + r.fxDividends; return r; }).sort((a, b) => b.exposure - a.exposure);
    const totals = list.reduce((s, r) => ({ fxUnrealized: s.fxUnrealized + r.fxUnrealized, fxRealized: s.fxRealized + r.fxRealized, fxDividends: s.fxDividends + r.fxDividends }), { fxUnrealized: 0, fxRealized: 0, fxDividends: 0 });
    totals.fxTotal = totals.fxUnrealized + totals.fxRealized + totals.fxDividends;
    return { available: true, rows: list, totals };
  }

  /* Lisibilité : « gris » = impact négligeable (moins de 0,1 % du coût ou moins de 1 €). */
  function tone(impact, ref) { if (impact == null || !isFinite(impact)) return 'none'; const small = Math.abs(impact) < 1 || (ref > 0 && Math.abs(impact) / ref < 0.001); return small ? 'flat' : impact > 0 ? 'pos' : 'neg'; }

  const api = { opRate, replay, positionFx, dividendFx, summary, tone, r2 };
  root.Fxp = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
