/* Tests de fxperf.js : performance du change (actif / devise), ventes, dividendes, synthèse par devise.
   Valeurs attendues calculées à la main (exemple du cahier des charges : 100 USD, taux de paiement 1,10, taux de référence 1,05 → −4,33 €). */
const assert = require('assert');
const F = require('../fxperf.js');
let n = 0, failed = 0; const t = (name, fn) => { try { fn(); n++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, '\n   ', e.stack.split('\n').slice(0, 3).join(' | ')); process.exitCode = 1; } };
const near = (a, b, m, e) => assert.ok(Math.abs(a - b) <= (e || 0.005), (m || '') + ' : ' + a + ' ≠ ' + b);
const ctx = (now, hist) => ({ base: 'EUR', now: (c) => (now || {})[c] || null, on: (c, d) => { const m = (hist || {})[c]; if (!m) return null; let best = null; Object.keys(m).sort().forEach((k) => { if (k <= d) best = m[k]; }); return best; } });
const H = (o) => Object.assign({ id: 'h', ticker: 'AAPL', name: 'Apple', currency: 'USD', costCurrency: 'EUR', account: 'a', quantity: 10, avgCost: 90.5, price: 120 }, o || {});
const T = (id, date, type, qty, price, o) => Object.assign({ id, holdingId: 'h', date, type, qty, price, fees: 0, currency: 'USD', amountAcct: null, acctCur: 'EUR', source: 'degiro' }, o || {});

t('exemple dividende : 100 USD à 1,10 → 90,91 € ; référence 1,05 → 95,24 € ; change −4,33 €', () => {
  const st = { holdings: [H()], archive: [], payments: [{ id: 'p', holdingId: 'h', payDate: '2026-03-10', currency: 'USD', gross: 100, net: 100, source: 'degiro', verified: true }], transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05, amountAcct: 952.38 })] };
  const d = F.dividendFx(st, st.payments[0], ctx({ USD: 1.2 }, { USD: { '2026-03-09': 1.10 } }));
  assert.ok(d.ok); near(d.amountBase, 90.91, 'montant en euros'); near(d.theory, 95.24, 'valeur au taux de référence'); near(d.impact, -4.33, 'impact du change'); assert.strictEqual(d.paySource, 'estimé'); assert.strictEqual(d.estimated, true, 'taux du jour de paiement estimé (BCE) : signalé');
  st.payments[0].fxRate = 1.10; const d2 = F.dividendFx(st, st.payments[0], ctx({ USD: 1.2 })); assert.strictEqual(d2.paySource, 'courtier'); near(d2.impact, -4.33);
  assert.strictEqual(F.dividendFx(st, Object.assign({}, st.payments[0], { currency: 'EUR' }), ctx({})), null, 'dividende en euros : aucun impact de change');
});
t('position détenue : actif et change séparés, somme = résultat total en euros ; taux du courtier prioritaire', () => {
  const st = { holdings: [H()], archive: [], payments: [], transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05, amountAcct: 952.38 })] };
  const r = F.positionFx(st, st.holdings[0], ctx({ USD: 1.10 }));
  assert.ok(r.ok && r.consistent); near(r.refRate, 1.05, 'taux de référence'); near(r.valueBase, 1090.91); near(r.costBase, 952.38);
  near(r.assetGain, 190.48, 'gain de l\'actif (200 USD au taux d\'achat)'); near(r.fxGain, -51.95, 'perte de change (USD en baisse face à l\'euro)'); near(r.assetGain + r.fxGain, r.totalGain, 'actif + change = total en euros'); near(r.totalGain, 138.53);
  assert.strictEqual(r.estimated, false, 'taux réel du courtier');
});
t('taux d\'achat déduit du montant réel en euros (sans colonne de taux) ; sinon taux historique estimé et signalé ; sinon rien', () => {
  const buy = T('b', '2025-01-10', 'buy', 10, 100, { amountAcct: 1000, fees: 1 });                     // 1000 USD pour 999 € hors frais → taux ≈ 1,001
  const st = { holdings: [H()], archive: [], payments: [], transactions: [buy] }; let r = F.positionFx(st, st.holdings[0], ctx({ USD: 1.10 })); near(r.refRate, 1000 / 999, 'taux déduit', 1e-6); assert.strictEqual(r.estimated, false);
  const st2 = { holdings: [H()], archive: [], payments: [], transactions: [T('b', '2025-01-10', 'buy', 10, 100)] }; r = F.positionFx(st2, st2.holdings[0], ctx({ USD: 1.10 }, { USD: { '2025-01-09': 1.04 } })); near(r.refRate, 1.04); assert.strictEqual(r.estimated, true, 'estimation signalée');
  r = F.positionFx(st2, st2.holdings[0], ctx({ USD: 1.10 })); assert.strictEqual(r.ok, false, 'aucun taux : non calculable, jamais inventé'); assert.ok(/taux d.achat inconnu/.test(r.why));
});
t('vente : performance de l\'actif (devise locale) et du change, résultat réel en euros avec frais', () => {
  const st = { holdings: [], archive: [H({ id: 'h', quantity: 0 })], payments: [], transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05, amountAcct: 953.38, fees: 1 }), T('s', '2026-02-10', 'sell', 5, 130, { fxRate: 1.08, amountAcct: 599.5, fees: 1 })] };
  const r = F.positionFx(st, st.archive[0], ctx({ USD: 1.10 })); assert.strictEqual(r.sells.length, 1); const s = r.sells[0];
  near(s.proceedsLocal, 650); near(s.costLocal, 500); near(s.refRate, 1.05); near(s.saleRate, 1.08); near(s.assetGain, 150 / 1.05, 'gain d\'actif en euros au taux d\'achat'); near(s.fxImpact, 650 * (1 / 1.08 - 1 / 1.05), 'impact du change'); near(s.fxImpact, -17.20, 'impact du change (valeur)');
  near(s.assetGain + s.fxImpact, 650 / 1.08 - 500 / 1.05, 'actif + change = résultat en euros hors frais'); near(s.realBase, 599.5 - 953.38 / 2, 'résultat réel en euros, frais compris (montant crédité − coût d\'achat avec frais)');
});
t('synthèse par devise : exposition, latent, vendu, dividendes ; seules les devises présentes ; les devises sans taux sont signalées', () => {
  const st = { holdings: [H(), H({ id: 'k', ticker: 'NOVO', name: 'Novo', currency: 'DKK', quantity: 5, price: 300 }), H({ id: 'e', ticker: 'AI', name: 'Air', currency: 'EUR', quantity: 3, price: 150 })], archive: [], corp: [],
    payments: [{ id: 'p', holdingId: 'h', payDate: '2026-03-10', currency: 'USD', gross: 100, net: 100, source: 'degiro', verified: true }, { id: 'r', holdingId: 'h', payDate: '2026-03-11', currency: 'USD', gross: 5, net: 5, kind: 'rompu', source: 'manual', verified: true }],
    transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05, amountAcct: 952.38 }), T('k1', '2025-02-10', 'buy', 5, 400, { holdingId: 'k', currency: 'DKK', fxRate: 7.46, amountAcct: 268.1 })] };
  const sm = F.summary(st, ctx({ USD: 1.10, DKK: 7.46 }, { USD: { '2026-03-09': 1.10 } })); assert.deepStrictEqual(sm.rows.map((r) => r.cur).sort(), ['DKK', 'USD'], 'EUR absent : seules les devises étrangères présentes');
  const u = sm.rows.find((r) => r.cur === 'USD'); near(u.fxUnrealized, -51.95); near(u.fxDividends, -4.33); near(u.total, -56.28, 'cumulé USD'); assert.strictEqual(u.divs.length, 1, 'l\'indemnité de rompus n\'est pas un dividende'); near(sm.rows.find((r) => r.cur === 'DKK').fxUnrealized, 0, 'DKK au taux d\'achat : impact nul');
  near(sm.totals.fxTotal, -56.28); assert.strictEqual(F.tone(-51.95, 952), 'neg'); assert.strictEqual(F.tone(0.4, 952), 'flat'); assert.strictEqual(F.tone(30, 952), 'pos');
});
t('devise de base autre que l\'euro : fonction inactive ; opérations sans prix ou dans une autre devise : non comptées', () => {
  const st = { holdings: [H()], archive: [], payments: [], transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05 })] }; assert.strictEqual(F.positionFx(st, st.holdings[0], { base: 'USD' }).available, false);
  const st2 = { holdings: [H()], archive: [], payments: [], transactions: [T('b', '2025-01-10', 'buy', 10, 100, { fxRate: 1.05 }), T('c', '2025-02-10', 'buy', 5, null, { price: null })] }; const r = F.positionFx(st2, st2.holdings[0], ctx({ USD: 1.1 })); assert.ok(r.missingOps >= 1 && r.consistent === false, 'opération sans prix : position incomplète, signalée');
});

console.log('\n' + n + ' tests réussis' + (failed ? ', ' + failed + ' échec(s)' : ''));
