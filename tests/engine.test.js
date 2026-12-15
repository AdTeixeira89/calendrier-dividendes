const assert = require('assert');
const E = require('../engine.js');
const today = new Date(2026, 9, 12); // 12 oct 2026
const conv = (a, c) => c === 'EUR' ? a : c === 'USD' ? a / 1.2 : null;
let n = 0; const t = (name, fn) => { try { fn(); n++; console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message); process.exitCode = 1; } };

const mk = (o) => Object.assign({ id: 'h', ticker: 'T', displayTicker: 'T', name: 'T', type: 'stock', currency: 'EUR', quantity: 10, avgCost: 50,
  account: 'a', dividend: { lastAmount: 1, anchorMonth: 2, frequency: 'quarterly', dateKind: 'ex' } }, o);
const st = (holdings, payments, transactions) => ({ holdings, payments: payments || [], transactions: transactions || [] });

t('annual per share = last amount × 12/step', () => assert.strictEqual(E.annualPerShare(mk({})), 4));
t('accumulating ETF never forecast', () => { const h = mk({ type: 'etf_acc' }); assert.strictEqual(E.isPayer(h), false); assert.strictEqual(E.buildEvents(st([h]), new Date(2026,0,1), new Date(2026,11,31), today).length, 0); });
t('"none" asset never forecast', () => { const h = mk({ dividend: { none: true, lastAmount: 2, anchorMonth: 1, frequency: 'annual' } }); assert.strictEqual(E.isPayer(h), false); });
t('quarterly pattern yields 4 events/year, future ones are forecast', () => {
  const ev = E.buildEvents(st([mk({})]), new Date(2026,0,1), new Date(2026,11,31), today);
  assert.strictEqual(ev.length, 4);
  assert.deepStrictEqual(ev.map(e => e.status), ['unrecorded','unrecorded','unrecorded','forecast'].map((s,i)=> ev[i].date < '2026-10-12' ? 'unrecorded' : 'forecast'));
  const nov = ev.find(e => e.date.startsWith('2026-11')); assert.strictEqual(nov.status, 'forecast'); assert.strictEqual(nov.gross, 10); assert.strictEqual(nov.dateKind, 'ex');
});
t('received payment replaces forecast of same month (no double count)', () => {
  const p = { id: 'p1', holdingId: 'h', ticker: 'T', exDate: '2026-10-28', payDate: '2026-11-04', qty: 10, perShare: 1, gross: 10, tax: 3, net: 7, currency: 'EUR', source: 'manual' };
  const ev = E.buildEvents(st([mk({})], [p]), new Date(2026,10,1), new Date(2026,10,30), today);
  assert.strictEqual(ev.length, 1); assert.strictEqual(ev[0].status, 'received'); assert.strictEqual(ev[0].net, 7);
  // forecast anchored on ex-month (Feb/May/Aug/Nov) AND payment's exDate month (Oct): both suppressed
  const ev2 = E.buildEvents(st([mk({ dividend: { lastAmount: 1, anchorMonth: 10, frequency: 'quarterly', dateKind: 'ex' } })], [p]), new Date(2026,9,1), new Date(2026,10,30), today);
  assert.strictEqual(ev2.filter(e => e.status !== 'received').length, 0);
});
t('unrecorded limited to last 13 months and after addedAt', () => {
  const h = mk({ addedAt: '2026-06-01', dividend: { lastAmount: 1, anchorMonth: 1, frequency: 'monthly', dateKind: 'pay' } });
  const ev = E.buildEvents(st([h]), new Date(2025,0,1), new Date(2026,9,31), today);
  assert.ok(ev.every(e => e.date >= '2026-06-01'), 'nothing before addedAt');
});
t('run rate and yield on cost use quantity and cost', () => {
  const s = st([mk({}), mk({ id: 'h2', ticker: 'B', displayTicker: 'B', avgCost: null, quantity: 5 })]);
  assert.strictEqual(E.runRate(s, 'gross', conv).total, 40 + 20);
  const y = E.yieldOnCost(s, conv); assert.strictEqual(y.withCost, 1); assert.strictEqual(y.payers, 2); assert.ok(Math.abs(y.rate - 40/500) < 1e-9);
});
t('currency conversion + missing currency reported', () => {
  const s = st([mk({ currency: 'USD' }), mk({ id: 'x', currency: 'CHF' })]);
  const r = E.runRate(s, 'gross', conv); assert.ok(Math.abs(r.total - 40/1.2) < 1e-9); assert.deepStrictEqual(r.missing, ['CHF']);
});
t('net mode uses tax rate, falls back to gross and says so', () => {
  const s = st([mk({ dividend: { lastAmount: 1, anchorMonth: 2, frequency: 'quarterly', taxRate: 30 } }), mk({ id: 'h2' })]);
  const r = E.runRate(s, 'net', conv); assert.ok(Math.abs(r.total - (28 + 40)) < 1e-9); assert.strictEqual(r.fallbacks, 1);
});
t('received sum, year-to-date and yoy', () => {
  const pay = (id, d, g) => ({ id, holdingId: 'h', ticker: 'T', payDate: d, qty: 10, gross: g, net: g * 0.7, currency: 'EUR' });
  const s = st([mk({})], [pay('a', '2026-03-10', 100), pay('b', '2026-09-10', 50), pay('c', '2025-03-10', 100), pay('d', '2025-12-10', 999)]);
  const y = E.yoy(s, today, 'gross', conv); assert.strictEqual(y.cur, 150); assert.strictEqual(y.prev, 100); assert.ok(Math.abs(y.pct - 0.5) < 1e-9);
  assert.strictEqual(E.yoy(st([mk({})], [pay('a','2026-03-10',100)]), today, 'gross', conv).hasPrev, false);
});
t('quantityAt uses transactions only when consistent', () => {
  const h = mk({ quantity: 15 });
  const tx = [{ holdingId: 'h', type: 'buy', qty: 10, date: '2025-01-01' }, { holdingId: 'h', type: 'buy', qty: 5, date: '2026-05-01' }];
  assert.strictEqual(E.quantityAt(st([h], [], tx), h, '2025-06-01'), 10);
  assert.strictEqual(E.quantityAt(st([h], [], tx.slice(0,1)), h, '2025-06-01'), 15); // incohérent → quantité actuelle
});
t('position & weighted average cost from transactions', () => {
  const r = E.positionFromTransactions([{ type: 'buy', qty: 10, price: 10, fees: 0, date: '2025-01-01' }, { type: 'buy', qty: 10, price: 20, fees: 0, date: '2025-02-01' }, { type: 'sell', qty: 5, price: 30, date: '2025-03-01' }]);
  assert.strictEqual(r.quantity, 15); assert.strictEqual(r.avgCost, 15);
});
/* ---- PHASE 1 : un seul moteur de coût moyen (Ledger.run). L'ancien calcul est conservé ici UNIQUEMENT pour comparer. ---- */
const legacyPosition = (txs) => {                       // ancien Engine.positionFromTransactions (tri par date seule, montant inconnu = 0, vente excédentaire plafonnée sans signal)
  const sorted = txs.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); let qty = 0, cost = 0;
  sorted.forEach((x) => { const q = Number(x.qty) || 0; if (x.type === 'buy') { cost += q * (Number(x.price) || 0) + (Number(x.fees) || 0); qty += q; } else { const avg = qty > 0 ? cost / qty : 0, sold = Math.min(q, qty); cost -= avg * sold; qty -= sold; } });
  qty = Math.round(qty * 1e8) / 1e8; return { quantity: qty, avgCost: qty > 0 ? cost / qty : null };
};
t('phase 1 : parité avec l\'ancien calcul sur des historiques simples (dates distinctes, prix connus) — 300 séries pseudo-aléatoires', () => {
  let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let k = 0; k < 300; k++) {
    const n = 1 + Math.floor(rnd() * 12), txs = []; let held = 0;
    for (let i = 0; i < n; i++) {
      const date = '2024-' + String(1 + (i % 12)).padStart(2, '0') + '-' + String(1 + i).padStart(2, '0') + '', sell = held > 0.5 && rnd() < 0.35, q = sell ? Math.round(rnd() * held * 1e4) / 1e4 || 0.0001 : Math.round((0.1 + rnd() * 20) * 1e4) / 1e4;
      txs.push({ type: sell ? 'sell' : 'buy', qty: q, price: Math.round((5 + rnd() * 300) * 1e3) / 1e3, fees: rnd() < 0.5 ? 0 : Math.round(rnd() * 500) / 100, date, currency: 'EUR' }); held += sell ? -q : q;
    }
    const a = E.positionFromTransactions(txs), b = legacyPosition(txs);
    assert.ok(Math.abs(a.quantity - b.quantity) < 1e-7, 'quantité série ' + k + ' : ' + a.quantity + ' ≠ ' + b.quantity);
    if (b.avgCost === null) assert.strictEqual(a.avgCost, null); else assert.ok(Math.abs(a.avgCost - b.avgCost) < 1e-6 * Math.max(1, b.avgCost), 'PRU série ' + k + ' : ' + a.avgCost + ' ≠ ' + b.avgCost);
  }
});
t('phase 1 : différences voulues — ordre indépendant de la saisie un même jour, split, montant inconnu, vente excédentaire, livraison gratuite', () => {
  // même jour : achat avant vente, quel que soit l'ordre des lignes (l'ancien calcul dépendait de l'ordre d'arrivée)
  const buy = { type: 'buy', qty: 15, price: 35.468, fees: 0, date: '2021-04-27', currency: 'EUR' }, sell = { type: 'sell', qty: 3, price: 177.34, fees: 0, date: '2021-04-27', currency: 'EUR' }, first = { type: 'buy', qty: 3, price: 165, fees: 4.2, date: '2020-12-07', currency: 'EUR' };
  const x = E.positionFromTransactions([first, buy, sell]), y = E.positionFromTransactions([first, sell, buy]);
  assert.deepStrictEqual([x.quantity, x.avgCost], [y.quantity, y.avgCost], 'même résultat quel que soit l\'ordre des lignes'); assert.strictEqual(x.quantity, 15);
  const lo = legacyPosition([first, sell, buy]), lo2 = legacyPosition([first, buy, sell]); assert.notStrictEqual(lo.avgCost, lo2.avgCost, 'l\'ancien calcul dépendait de l\'ordre des lignes');
  // montant inconnu : PRU inconnu (l'ancien calcul comptait 0)
  const u = E.positionFromTransactions([{ type: 'buy', qty: 10, price: 10, fees: 0, date: '2025-01-01' }, { type: 'buy', qty: 5, price: null, fees: 0, date: '2025-02-01' }]); assert.strictEqual(u.quantity, 15); assert.strictEqual(u.avgCost, null); assert.strictEqual(u.costUnknown, 1);
  // vente supérieure à la détention : signalée
  const n = E.positionFromTransactions([{ type: 'buy', qty: 5, price: 100, fees: 0, date: '2025-01-01' }, { type: 'sell', qty: 8, price: 120, fees: 0, date: '2025-02-01' }]); assert.strictEqual(n.negative, true); assert.strictEqual(n.quantity, 0);
  // livraison gratuite (mouvement sans montant) : quantité +, coût inchangé
  const g = E.positionFromTransactions([{ type: 'buy', qty: 15, price: 100, fees: 0, date: '2025-01-01' }, { type: 'buy', qty: 1, price: 0, fees: 0, date: '2025-06-08', corp: true }]); assert.strictEqual(g.quantity, 16); assert.ok(Math.abs(g.avgCost - 1500 / 16) < 1e-9);
});
t('phase 1 : positionFor tient compte des splits VALIDÉS (state.corp) et donne la devise du PRU', () => {
  const h = { id: 'n', isin: 'US0000000001', currency: 'USD', account: 'tr' };
  const tx = [{ id: 'a', holdingId: 'n', date: '2023-03-16', type: 'buy', qty: 1, price: 400, fees: 0, currency: 'EUR' }, { id: 'b', holdingId: 'n', date: '2025-01-10', type: 'buy', qty: 2, price: 100, fees: 0, currency: 'EUR' }];
  const sans = E.positionFor({ transactions: tx, corp: [] }, h), avec = E.positionFor({ transactions: tx, corp: [{ id: 'c', isin: 'US0000000001', date: '2024-06-10', kind: 'split', ratio: 10, validated: true }] }, h);
  assert.strictEqual(sans.quantity, 3); assert.strictEqual(avec.quantity, 12); assert.ok(Math.abs(avec.avgCost - 50) < 1e-9, 'PRU = 600 / 12'); assert.strictEqual(avec.costCurrency, 'EUR', 'devise des montants du relevé, pas celle de la cotation (USD)');
  assert.strictEqual(E.positionFor({ transactions: [], corp: [] }, h).avgCost, null);
});
t('historique de valeur : une paire achat / vente validée comme split n\'est pas comptée deux fois (quantité 25, pas 75)', () => {
  const months = []; for (let y = 2020, m = 12; y < 2026 || m <= 10; ) { months.push(1); m++; if (m > 12) { m = 1; y++; } if (y === 2026 && m > 10) break; }
  const hist = { from: '2020-12', c: months.map(() => 40) };
  const T = (id, d, type, q, p, amt) => ({ id, holdingId: 'v', date: d, type, qty: q, price: p, fees: 0, currency: 'EUR', amountAcct: amt, acctCur: 'EUR', source: 'degiro' });
  const st = { holdings: [{ id: 'v', isin: 'DK0061539921', ticker: 'VWS', displayTicker: 'VWS', name: 'Vestas', type: 'stock', currency: 'EUR', quantity: 25, avgCost: 29.3, price: 40, account: 'a', hist, dividend: {} }], archive: [], payments: [], corp: [],
    transactions: [T('1', '2020-12-07', 'buy', 3, 165, 499.2), T('2', '2021-04-27', 'buy', 15, 35.468, 532.02), T('3', '2021-04-27', 'sell', 3, 177.34, 532.02), T('4', '2023-09-14', 'buy', 5, 20.904, 109.42), T('5', '2023-11-02', 'buy', 3, 20.795, 67.28), T('6', '2024-01-23', 'buy', 2, 26.05, 57)] };
  const Ld = require('../ledger.js'); Ld.applySplitPair(st, Ld.findSplitPairs(st)[0], { uid: () => 'c1', today: '2026-11-18' });
  const h = E.portfolioHistory(st, (v) => v, { months: 0, today: new Date(2026, 9, 14) }), last = h.points[h.points.length - 1];
  assert.strictEqual(last.value, 25 * 40, 'valeur finale = 25 titres × 40 (pas 75 × 40)'); assert.ok(h.points.filter((p) => p.date >= '2021-05-31' && p.date < '2023-09-01').every((p) => p.value === 15 * 40), '15 titres entre le split et l\'achat de septembre 2023');
});
t('rappel du plan d\'épargne : dernière date du plan passée sans import ni achat daté de cette date ; jamais d\'achat créé ; réglage désactivé = aucun rappel', () => {
  const st = (o) => Object.assign({ settings: { dca: { on: true, days: [2, 16] } }, transactions: [], dividendImports: [] }, o);
  assert.deepStrictEqual(E.dcaDue(st({ transactions: [{ source: 'csv', date: '2026-10-16' }] }), '2026-11-18'), { due: '2026-11-16', lastImport: null, lastTx: '2026-10-16' }, 'plan du 16/11 non importé');
  assert.strictEqual(E.dcaDue(st({ transactions: [{ source: 'csv', date: '2026-11-16' }] }), '2026-11-18'), null, 'achat daté du 16/11 présent : rien à rappeler');
  assert.strictEqual(E.dcaDue(st({ dividendImports: [{ kind: 'transactions', at: '2026-11-17T10:00:00Z' }], transactions: [{ source: 'csv', date: '2026-10-16' }] }), '2026-11-18'), null, 'import fait après la date du plan');
  assert.strictEqual(E.dcaDue(st({ dividendImports: [{ kind: 'transactions', at: '2026-11-16T07:00:00Z' }], transactions: [{ source: 'csv', date: '2026-10-16' }] }), '2026-11-18').due, '2026-11-16', 'import fait le jour même du plan, avant l\'exécution : rappel');
  assert.strictEqual(E.dcaDue(st({ transactions: [{ source: 'csv', date: '2026-10-16' }] }), '2026-11-16').due, '2026-11-02', 'le jour du plan : la date strictement passée précédente');
  assert.strictEqual(E.dcaDue(st({}), '2027-01-01').due, '2026-12-16', 'changement d\'année'); assert.strictEqual(E.dcaDue({ settings: {}, transactions: [] }, '2026-11-18'), null, 'désactivé par défaut');
  assert.strictEqual(E.dcaDue(st({ settings: { dca: { on: true, days: [] } } }), '2026-11-18'), null, 'aucun jour');
});
t('dividende arrêté (Intel : dernier détachement août 2024) : plus de versement prévu, même si le réglage de l\'actif est resté « verse un dividende » ; jamais si annoncé ; sans historique de marché : aucun jugement', () => {
  const base = mk, mkI = (dv) => base({ id: 'i', ticker: 'INTC', displayTicker: 'INTC', name: 'INTEL', currency: 'USD', quantity: 70, avgCost: 30, price: 55, dividend: Object.assign({ lastAmount: 0.125, frequency: 'quarterly', anchorMonth: 2, dateKind: 'pay', none: false }, dv) });
  const hist = (...d) => d.map((x) => ({ exDate: x, amount: 0.125 })), today = new Date(2026, 10, 18);
  const intel = mkI({ history: hist('2024-02-06', '2024-05-06', '2024-08-07') });
  assert.strictEqual(E.dividendStopped(intel, '2026-11-18'), true); assert.strictEqual(E.isPayer(intel, '2026-11-18'), false); assert.strictEqual(E.dividendStatus(intel), 'none');
  const ev = E.buildEvents({ holdings: [intel], payments: [], transactions: [] }, new Date(2026, 10, 1), new Date(2027, 11, 31), today, null); assert.strictEqual(ev.length, 0, 'aucun versement prévu');
  const live = mkI({ history: hist('2025-12-04', '2026-03-05', '2026-06-04', '2026-09-03') }); assert.strictEqual(E.isPayer(live, '2026-11-18'), true, 'dernier détachement récent : verse');
  assert.strictEqual(E.isPayer(mkI({ history: hist('2024-08-07'), confirmed: [{ payDate: '2027-02-01', amount: 0.15 }] }), '2026-11-18'), true, 'versement annoncé par la société : jamais écarté');
  assert.strictEqual(E.isPayer(mkI({}), '2026-11-18'), true, 'sans historique de marché : aucun jugement');
  assert.strictEqual(E.dividendStopped(mkI({ history: hist('2025-05-20') }), '2026-11-18'), false, 'exactement dans les 18 mois');
});
t('monthly series splits received / upcoming / unrecorded', () => {
  const p = { id: 'p', holdingId: 'h', ticker: 'T', payDate: '2026-02-15', qty: 10, gross: 10, net: 10, currency: 'EUR' };
  const m = E.monthlySeries(st([mk({})], [p]), 2026, 'gross', conv, today);
  assert.strictEqual(m.received[1], 10); assert.strictEqual(m.upcoming[10], 10); assert.strictEqual(m.unrecorded[4], 10); assert.strictEqual(m.upcoming[1], 0);
});
t('forecast12 spans 12 months from current month', () => {
  const f = E.forecast12(st([mk({})]), 'gross', conv, today);
  assert.strictEqual(f.length, 12); assert.strictEqual(f[0].month, 9); assert.strictEqual(f.reduce((s, x) => s + x.value, 0), 40);
});
t('distribution groups the tail into "Autres"', () => {
  const hs = Array.from({ length: 12 }, (_, i) => mk({ id: 'h' + i, ticker: 'T' + i, displayTicker: 'T' + i, quantity: i + 1 }));
  const d = E.distribution(st(hs), 'gross', conv, null, 8); assert.strictEqual(d.items.length, 9); assert.strictEqual(d.items[8].ticker, 'Autres');
});
console.log(n + ' tests passed');
// ---- cours, valeur, plus-value ----
(() => {
  const t2 = (name, fn) => { try { fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message); process.exitCode = 1; } };
  const cv = (a, c) => c === 'EUR' ? a : c === 'USD' ? a / 1.2 : null;
  const mk2 = (o) => Object.assign({ id: 'h', ticker: 'T', type: 'stock', currency: 'EUR', quantity: 10, avgCost: 50, price: 60, dividend: { lastAmount: 1, anchorMonth: 2, frequency: 'quarterly' } }, o);
  t2('valeur, plus-value et rendement sur cours', () => {
    const s = { holdings: [mk2({}), mk2({ id: 'b', price: null }), mk2({ id: 'c', avgCost: null, price: 100 })] };
    assert.strictEqual(E.value(s.holdings[0]), 600);
    const pv = E.portfolioValue(s, cv, null); assert.strictEqual(pv.total, 1600); assert.strictEqual(pv.count, 2); assert.strictEqual(pv.of, 3);
    const u = E.unrealized(s, cv, null); assert.strictEqual(u.gain, 100); assert.strictEqual(u.count, 1); assert.ok(Math.abs(u.pct - 0.2) < 1e-9);   // c exclu : pas de PRU
    const y = E.yieldOnPrice(s, cv, null); assert.ok(Math.abs(y.rate - (40 + 40) / 1600) < 1e-9); assert.strictEqual(y.count, 2);
  });
  t2('PRU dans une autre devise que l\'actif (action USD, PRU en EUR)', () => {
    const h = mk2({ currency: 'USD', costCurrency: 'EUR', price: 120, avgCost: 90, quantity: 10 });   // valeur 1200 USD = 1000 EUR ; coût 900 EUR
    const u = E.unrealized({ holdings: [h] }, cv, null); assert.ok(Math.abs(u.gain - 100) < 1e-9, 'gain = ' + u.gain);
    assert.strictEqual(E.investedTotal({ holdings: [h] }, cv, null).cost, 900);
  });
})();
// ---- créneaux (acompte + solde), versements vérifiés / à vérifier ----
(() => {
  const t3 = (name, fn) => { try { fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message); process.exitCode = 1; } };
  const cv3 = (a, c) => (c === 'EUR' ? a : null);
  const nov = { id: 'n', ticker: 'NOVO-B.CO', type: 'stock', currency: 'EUR', quantity: 10, dividend: { lastAmount: 3.75, anchorMonth: 8, frequency: 'semiannual', dateKind: 'ex', slots: [{ month: 3, amount: 7.95 }, { month: 8, amount: 3.75 }] } };
  t3('créneaux : l\'estimation annuelle additionne acompte + solde (11,70 et non 2 × 3,75)', () => {
    assert.ok(Math.abs(E.annualPerShare(nov) - 11.7) < 1e-9);
    assert.ok(Math.abs(E.runRate({ holdings: [nov] }, 'gross', cv3, null).total - 117) < 1e-9);
    const evs = E.buildEvents({ holdings: [nov], payments: [] }, new Date(2027, 0, 1), new Date(2027, 11, 31), new Date(2026, 9, 14));
    assert.deepStrictEqual(evs.map((e) => [e.date.slice(5, 7), e.gross]), [['03', 79.5], ['08', 37.5]]);
  });
  t3('sans créneaux : comportement inchangé (dernier montant × fréquence)', () => {
    const h = Object.assign({}, nov, { dividend: { lastAmount: 3.75, anchorMonth: 8, frequency: 'semiannual' } });
    assert.ok(Math.abs(E.annualPerShare(h) - 7.5) < 1e-9);
  });
  const pays = [
    { id: 'a', holdingId: 'n', payDate: '2026-03-10', qty: 10, gross: 100, net: null, currency: 'EUR', verified: true },
    { id: 'b', holdingId: 'n', payDate: '2026-05-10', qty: 10, gross: 40, net: null, currency: 'EUR', verified: false },
    { id: 'c', holdingId: 'n', payDate: '2026-06-10', qty: 10, gross: 10, net: null, currency: 'EUR', verified: false }];
  t3('« reçus » : seuls les versements réels comptent ; brouillons et estimations (« à vérifier ») en sont exclus', () => {
    const r = E.receivedBetween({ holdings: [nov], payments: pays }, '2026-01-01', '2026-10-14', 'gross', cv3, null);
    assert.strictEqual(r.total, 100, 'seul le versement réel est perçu'); assert.strictEqual(r.verified.total, 100); assert.strictEqual(r.unverifiedSum.total, 0); assert.strictEqual(r.unverified, 0);
    const m = E.monthlySeries({ holdings: [nov], payments: pays }, 2026, 'gross', cv3, new Date(2026, 9, 14), null);
    assert.strictEqual(m.received[2], 100); assert.strictEqual(m.received[4], 0, 'un brouillon « à vérifier » n\'est jamais compté'); assert.strictEqual(m.received[5], 0);
    const y = E.yearlySeries({ holdings: [nov], payments: pays }, 'gross', cv3, null); assert.deepStrictEqual([y[0].verified, y[0].unverified], [100, 0]);
  });
})();
// ---- valeur dans le temps, performance, répartition ----
(() => {
  const t4 = (name, fn) => { try { fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message); process.exitCode = 1; } };
  const today = new Date(2026, 9, 14);
  const cvA = (a, c) => (c === 'EUR' ? a : c === 'USD' ? a / 1.2 : null);
  const cvAt = (a, c, ym) => (c === 'EUR' ? a : c === 'USD' ? a / (ym < '2026-06' ? 1.0 : 1.2) : null);
  const hh = (id, o) => Object.assign({ id, ticker: id, type: 'stock', currency: 'EUR', quantity: 10, avgCost: 50, price: 60, hist: { from: '2026-05', c: [40, 45, 50, 55, 58, 60] }, account: 'a', dividend: { lastAmount: 1, anchorMonth: 2, frequency: 'quarterly' } }, o || {});
  t4('valeur mensuelle : quantités actuelles (rétrospectif), dernier point = cours actuel, devise historique', () => {
    const s = { holdings: [hh('a'), hh('b', { currency: 'USD', hist: { from: '2026-05', c: [100, 100, 100, 100, 100, 100] }, price: 120, quantity: 1 })], transactions: [] };
    const v = E.valueSeries(s, cvAt, { months: 12, today });
    assert.strictEqual(v.retro, true); assert.strictEqual(v.points.length, 6); assert.strictEqual(v.points[0].ym, '2026-05');
    assert.ok(Math.abs(v.points[0].value - (400 + 100 / 1.0)) < 1e-9, 'mai : 400 + 100 USD au taux de mai : ' + v.points[0].value);
    assert.ok(Math.abs(v.points[5].value - (600 + 120 / 1.2)) < 1e-9, 'octobre = cours actuel : ' + v.points[5].value);
    assert.deepStrictEqual(v.coverage, { have: 2, total: 2, missing: [] });
  });
  t4('valeur mensuelle : les actifs sans historique sont signalés, jamais inventés ; les opérations pilotent les quantités', () => {
    const s = { holdings: [hh('a'), hh('b', { hist: null })], transactions: [] };
    const v = E.valueSeries(s, cvAt, { months: 3, today }); assert.deepStrictEqual(v.coverage.missing, ['b']); assert.strictEqual(v.points.length, 3);
    const s2 = { holdings: [hh('a', { quantity: 15 })], transactions: [{ holdingId: 'a', type: 'buy', qty: 10, date: '2026-04-01' }, { holdingId: 'a', type: 'buy', qty: 5, date: '2026-09-10' }] };
    const v2 = E.valueSeries(s2, cvAt, { months: 12, today }); assert.strictEqual(v2.retro, false);
    assert.strictEqual(v2.points[0].value, 10 * 40); assert.strictEqual(v2.points[4].value, 15 * 58);   // septembre : 15 titres au cours de septembre
  });
  t4('performance : gain et % par actif et global (PRU), classement', () => {
    const s = { holdings: [hh('a'), hh('b', { price: 40 }), hh('c', { avgCost: null })] };
    const p = E.performance(s, cvA, null);
    assert.strictEqual(p.gain, 100 - 100); assert.strictEqual(p.cost, 1000); assert.strictEqual(p.count, 2);
    assert.strictEqual(p.rows.find((r) => r.id === 'a').pct, 0.2); assert.strictEqual(p.rows.find((r) => r.id === 'c').pct, null, 'sans PRU : pas de performance');
    assert.strictEqual(p.best[0].id, 'a'); assert.strictEqual(p.worst[0].id, 'b'); assert.ok(Math.abs(p.rows.find((r) => r.id === 'a').weight - 600 / 1600) < 1e-9);
  });
  t4('répartition : somme à 100 %, « Autres » regroupe la queue, valeur à défaut investi (compté à part), exclusions signalées', () => {
    const hs = Array.from({ length: 12 }, (_, i) => hh('h' + i, { sector: 'S' + (i % 10), quantity: i + 1 }));
    hs.push(hh('np', { price: null, hist: null, sector: 'S1' }));      // sans cours : investi
    hs.push(hh('nz', { price: null, avgCost: null, hist: null }));      // sans rien : exclu
    const a = E.allocation({ holdings: hs }, (h) => h.sector, 'value', cvA, null, 5);
    assert.strictEqual(a.items.length, 6); assert.strictEqual(a.items[5].key, 'Autres'); assert.ok(Math.abs(a.items.reduce((s, x) => s + x.pct, 0) - 1) < 1e-9);
    assert.strictEqual(a.fallback, 1); assert.strictEqual(a.excluded, 1);
    assert.strictEqual(E.allocation({ holdings: hs }, (h) => h.sector || 'Non renseigné', 'dividend', cvA, null, 5).excluded, 0 + 2 - 2 + (hs.filter((h) => !E.isPayer(h)).length));
  });
})();

/* ---------- historique reconstitué : opérations × cours historiques ---------- */
(function () {
  const cvAt = (a, c) => (c === 'EUR' ? a : c === 'USD' ? a / 1.25 : null);       // 1 EUR = 1,25 USD
  const td = new Date(2026, 9, 14);                                                // 14 oct 2026
  const monthly = (from, c) => ({ from, c });
  const daily = (days, start) => { const t = [], c = []; const d0 = new Date(2026, 6, 1); for (let i = 0; i < days; i++) { const d = new Date(d0.getTime() + i * 86400000); if (d.getDay() === 0 || d.getDay() === 6) continue; t.push(d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate()); c.push(start + t.length); } return { t, c }; };
  const hh = (id, o) => Object.assign({ id, ticker: id, displayTicker: id, name: id.toUpperCase(), type: 'stock', currency: 'EUR', quantity: 0, avgCost: null, account: 'a', dividend: {} }, o);
  const tx = (id, h, date, type, qty, price, amt) => ({ id, holdingId: h, date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: amt === undefined ? qty * price : amt, acctCur: 'EUR', source: 'degiro' });
  // A : achetée en janvier 2026, 10 × 100 ; B : achetée puis soldée (archive) ; cours mensuels 2025-12 → 2026-10
  const mA = monthly('2025-12', [100, 100, 110, 120, 130, 120, 140, 150, 160, 170]);
  const A = hh('a', { quantity: 10, avgCost: 100, price: 175, hist: Object.assign(monthly('2025-12', mA.c), {}) });
  const B = hh('b', { hist: monthly('2025-12', [50, 50, 55, 60, 65, 60, 70, 75, 80, 85]) });
  const s = { holdings: [A], archive: [B], payments: [], transactions: [tx('1', 'a', '2026-01-15', 'buy', 10, 100), tx('2', 'b', '2026-01-20', 'buy', 20, 50), tx('3', 'b', '2026-05-10', 'sell', 20, 65, 1300)] };
  t('historique : quantités par date issues des opérations, positions soldées incluses, valeur réelle (pas la somme des achats)', () => {
    const h = E.portfolioHistory(s, cvAt, { months: 0, today: td });
    const at = (d) => h.points.find((p) => p.date === d);
    assert.strictEqual(h.empty, false); assert.strictEqual(h.points[0].value, 0, 'part de zéro avant la première opération');
    assert.strictEqual(at('2026-01-31').value, 10 * 100 + 20 * 50);          // A + B au cours de fin janvier (A = 100, B = 50)
    assert.strictEqual(at('2026-04-30').value, 10 * 130 + 20 * 65);            // B encore détenue
    assert.strictEqual(at('2026-05-31').value, 10 * 120, 'B vendue le 10/05 : plus comptée'); assert.strictEqual(at('2026-10-14').value, 10 * 175, 'aujourd\'hui : dernier cours de l\'actif');
    assert.ok(h.points.every((p) => !p.partial), 'tous les cours connus'); assert.strictEqual(h.retro, false);
  });
  t('historique : coût de revient restant et flux nets (achats = apports, ventes = retraits)', () => {
    const h = E.portfolioHistory(s, cvAt, { months: 0, today: td }), at = (d) => h.points.find((p) => p.date === d);
    assert.strictEqual(at('2026-01-31').cost, 1000 + 1000); assert.strictEqual(at('2026-06-30').cost, 1000, 'B vendue : son coût sort du capital investi');
    assert.strictEqual(h.summary.netFlows, 1000 + 1000 - 1300, 'apports nets = achats − ventes'); assert.strictEqual(h.summary.startValue, 0);
  });
  t('historique : performance pondérée dans le temps neutralise les apports (un achat ne crée pas de performance)', () => {
    // un actif à cours constant 100 ; achat de 10 puis de 10 de plus : performance nulle
    const C = hh('c', { quantity: 20, price: 100, hist: monthly('2026-01', [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]) });
    const s2 = { holdings: [C], archive: [], payments: [], transactions: [tx('1', 'c', '2026-01-10', 'buy', 10, 100), tx('2', 'c', '2026-06-10', 'buy', 10, 100)] };
    const h = E.portfolioHistory(s2, cvAt, { months: 0, today: td });
    assert.ok(Math.abs(h.perf.pct) < 1e-9, 'performance nulle malgré le doublement du capital : ' + h.perf.pct); assert.ok(h.points[h.points.length - 1].value === 2000);
    // cours +10 % sur la période avec un apport au milieu : la performance reflète le marché, pas l'apport
    const D = hh('d', { quantity: 20, price: 110, hist: monthly('2026-01', [100, 100, 100, 100, 100, 100, 100, 105, 108, 110]) });
    const s3 = { holdings: [D], archive: [], payments: [], transactions: [tx('1', 'd', '2026-01-10', 'buy', 10, 100), tx('2', 'd', '2026-06-10', 'buy', 10, 100)] };
    const h3 = E.portfolioHistory(s3, cvAt, { months: 0, today: td }); assert.ok(h3.perf.pct > 0.09 && h3.perf.pct < 0.111, 'environ +10 % : ' + h3.perf.pct);
  });
  t('performance : premier investissement à mi-période = +10 % réels (le premier intervalle commence à la date du premier flux, pas avant)', () => {
    // 10 titres achetés 100 € le 15/03, valeur finale 1 100 € (cours 110 en fin de mars, constant ensuite)
    const P = hh('p', { quantity: 10, price: 110, hist: monthly('2026-01', [100, 100, 110, 110, 110, 110, 110, 110, 110, 110]) });
    const sp = { holdings: [P], archive: [], payments: [], transactions: [tx('1', 'p', '2026-03-15', 'buy', 10, 100)] };
    const h = E.portfolioHistory(sp, cvAt, { months: 0, today: td });
    assert.ok(Math.abs(h.perf.pct - 0.10) < 1e-9, 'performance = +10 % (et non ≈ +19 % / +20 %) : ' + h.perf.pct);
    const r = E.periodReturn(h, [], td, {}); assert.ok(r.ok && Math.abs(r.pct - 0.10) < 1e-9, 'rentabilité de période = +10 % : ' + r.pct);
    assert.ok(Math.abs(r.marketGain - 100) < 1e-9, 'gain de marché = 100 €');
    // cours constant après un versement : 0 € de performance, toujours
    const Q = hh('q', { quantity: 10, price: 100, hist: monthly('2026-01', [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]) });
    const sq = { holdings: [Q], archive: [], payments: [], transactions: [tx('1', 'q', '2026-03-15', 'buy', 10, 100)] };
    const hq = E.portfolioHistory(sq, cvAt, { months: 0, today: td }); assert.ok(Math.abs(hq.perf.pct) < 1e-12, 'cours constant : 0 % : ' + hq.perf.pct);
    const rq = E.periodReturn(hq, [], td, {}); assert.ok(Math.abs(rq.pct) < 1e-12 && Math.abs(rq.marketGain) < 1e-9, 'période : 0 % et 0 €');
    // achat le dernier jour d'un intervalle : pas de division par zéro, 0 %
    const sq2 = { holdings: [Q], archive: [], payments: [], transactions: [tx('1', 'q', '2026-03-31', 'buy', 10, 100)] };
    assert.ok(Math.abs(E.portfolioHistory(sq2, cvAt, { months: 0, today: td }).perf.pct) < 1e-12, 'achat en fin de mois : 0 %');
  });
  t('performance : vente supérieure à la quantité connue (split manquant) — le flux de performance est plafonné comme le résultat réalisé, et l\'anomalie est signalée', () => {
    // 5 titres achetés 100 €, vente de 8 titres pour 1 600 € : seuls 5 titres sont connus → produit retenu 1 600 × 5/8 = 1 000 €, réalisé 500 €
    const Z = hh('z', { hist: monthly('2026-01', [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]) });
    const sz = { holdings: [], archive: [Z], payments: [], transactions: [tx('1', 'z', '2026-01-15', 'buy', 5, 100), tx('2', 'z', '2026-03-10', 'sell', 8, 200, 1600)] };
    const h = E.portfolioHistory(sz, cvAt, { months: 0, today: td });
    assert.strictEqual(h.summary.netFlows, 500 - 1000, 'flux net = achat 500 − produit plafonné 1 000 (et non − 1 600)');
    assert.ok(Math.abs(h.summary.marketGain - 500) < 1e-9, 'gain = réalisé plafonné (500 €), et non 1 100 € : ' + h.summary.marketGain);
    assert.strictEqual(h.coverage.capped.length, 1, 'anomalie signalée'); assert.deepStrictEqual([h.coverage.capped[0].date, h.coverage.capped[0].sold, h.coverage.capped[0].held], ['2026-03-10', 8, 5]);
    const r = E.periodReturn(h, [], td, {}); assert.ok(r.ok && Math.abs(r.totalGain - 500) < 1e-9, 'rentabilité de période : 500 € : ' + r.totalGain);
    // vente exacte : aucun plafonnement, aucune anomalie
    const sz2 = { holdings: [], archive: [Z], payments: [], transactions: [tx('1', 'z', '2026-01-15', 'buy', 5, 100), tx('2', 'z', '2026-03-10', 'sell', 5, 120, 600)] };
    const h2 = E.portfolioHistory(sz2, cvAt, { months: 0, today: td }); assert.strictEqual(h2.coverage.capped.length, 0); assert.strictEqual(h2.summary.netFlows, 500 - 600);
  });
  t('historique : sans cours de marché, valorisation au dernier prix d\'opération, signalée comme estimation (jamais silencieuse)', () => {
    const X = hh('x', { quantity: 5, price: 20, hist: monthly('2026-06', [10, 11, 12, 13, 14]) });        // cours seulement depuis juin 2026
    const s2 = { holdings: [X], archive: [], payments: [], transactions: [tx('1', 'x', '2026-02-01', 'buy', 5, 9)] };
    const h = E.portfolioHistory(s2, cvAt, { months: 0, today: td }), p = h.points.find((q) => q.date === '2026-03-31');
    assert.strictEqual(p.partial, false, 'plus de pointillé'); assert.strictEqual(p.estimated, true); assert.strictEqual(p.value, 45, '5 titres au prix de l\'achat (9)'); assert.deepStrictEqual(p.estNames, ['X']);
    assert.strictEqual(h.coverage.estimated[0].name, 'X'); assert.strictEqual(h.coverage.missing.length, 0);
    assert.strictEqual(h.points.find((q) => q.date === '2026-07-31').estimated, false, 'dès qu\'un cours existe, il est utilisé'); assert.strictEqual(h.points.find((q) => q.date === '2026-07-31').partial, false);
    assert.ok(h.perf.from <= '2026-02-28', 'performance calculée dès le début');
    // position soldée sans aucun cours (société radiée) : achat à 10, vente à 15 → valeur au dernier prix d'opération connu
    const D = hh('d', { hist: null }); const s3 = { holdings: [], archive: [D], payments: [], transactions: [tx('1', 'd', '2026-01-10', 'buy', 10, 10), tx('2', 'd', '2026-03-10', 'sell', 4, 15), tx('3', 'd', '2026-05-10', 'sell', 6, 20)] };
    const h3 = E.portfolioHistory(s3, cvAt, { months: 0, today: td }), at = (d) => h3.points.find((q) => q.date === d);
    assert.strictEqual(at('2026-02-28').value, 100); assert.strictEqual(at('2026-04-30').value, 6 * 15, 'après la 1re vente : 6 titres au dernier prix (15)'); assert.strictEqual(at('2026-05-31').value, 0);
    assert.ok(h3.points.every((q) => !q.partial)); assert.strictEqual(h3.coverage.estimated[0].reason, 'aucun cours historique');
    // fractionnement depuis le dernier prix : 2 pour 1 → quantité doublée, prix divisé par 2
    const SP = hh('sp', { quantity: 20, price: 5, hist: null, splits: [{ date: '2026-04-15', ratio: 2 }] });
    const s4 = { holdings: [SP], archive: [], payments: [], transactions: [tx('1', 'sp', '2026-01-10', 'buy', 10, 10)] };
    const h4 = E.portfolioHistory(s4, cvAt, { months: 0, today: td }), at4 = (d) => h4.points.find((q) => q.date === d);
    assert.strictEqual(at4('2026-03-31').value, 100); assert.strictEqual(at4('2026-05-31').value, 100, 'split 2:1 : 20 titres × 5 = 100 (pas 200)');
    // aujourd\'hui, une position détenue sans cours reste « partielle » (le total actuel ne l\'inclut pas non plus)
    const noHist = hh('n', { quantity: 5, price: 0, hist: null }); const h2 = E.portfolioHistory({ holdings: [noHist], archive: [], payments: [], transactions: [] }, cvAt, { months: 12, today: td });
    assert.ok(h2.points.every((q) => q.partial)); assert.ok(h2.coverage.missing.length === 1);
    // taux de change introuvable : reste partiel (rien n'est inventé)
    const J = hh('j', { currency: 'JPY', quantity: 5, price: 20, hist: monthly('2026-01', [10, 10, 10, 10, 10, 10, 10, 10, 10, 10]) });
    const h5 = E.portfolioHistory({ holdings: [J], archive: [], payments: [], transactions: [tx('1', 'j', '2026-01-10', 'buy', 5, 10)] }, cvAt, { months: 0, today: td });
    assert.ok(h5.points.some((q) => q.partial)); assert.strictEqual(h5.coverage.missing[0].reason, 'taux de change indisponible');
  });
  t('historique : devises converties au taux de la date (jamais au taux du jour pour le passé)', () => {
    const U = hh('u', { currency: 'USD', quantity: 10, price: 125, hist: monthly('2026-01', [100, 100, 100, 100, 100, 100, 100, 100, 100, 125]) });
    const cvHist = (a, c, ymm) => (c === 'EUR' ? a : c === 'USD' ? a / (ymm < '2026-06' ? 1 : 1.25) : null);        // EUR/USD 1,00 jusqu'en mai puis 1,25
    const s2 = { holdings: [U], archive: [], payments: [], transactions: [tx('1', 'u', '2026-01-10', 'buy', 10, 100, 1000)] };
    const h = E.portfolioHistory(s2, cvHist, { months: 0, today: td }), at = (d) => h.points.find((p) => p.date === d);
    assert.strictEqual(at('2026-03-31').value, 1000); assert.strictEqual(at('2026-07-31').value, 800);
  });
  t('historique : actif sans opérations cohérentes = quantité actuelle appliquée au passé (rétrospectif signalé)', () => {
    const R = hh('r', { quantity: 10, price: 50, hist: monthly('2026-01', [40, 40, 40, 40, 40, 40, 40, 40, 40, 50]) });
    const h = E.portfolioHistory({ holdings: [R], archive: [], payments: [], transactions: [] }, cvAt, { months: 6, today: td });
    assert.strictEqual(h.retro, true); assert.deepStrictEqual(h.coverage.retro, ['R']); assert.strictEqual(h.points[0].value, 400); assert.strictEqual(h.points[0].cost, null);
  });
  t('historique : séances quotidiennes sur les derniers mois, fins de mois avant', () => {
    const Dd = hh('dd', { quantity: 10, price: 200, hist: Object.assign(monthly('2026-01', [100, 110, 120, 130, 140, 150, 160, 170, 180, 190]), { d: daily(90, 150) }) });
    const h1 = E.portfolioHistory({ holdings: [Dd], archive: [], payments: [], transactions: [] }, cvAt, { months: 1, today: td });
    assert.ok(h1.points.length >= 10, 'au moins ~10 séances sur 1 mois : ' + h1.points.length); assert.strictEqual(h1.coverage.noDaily, false);
    const hAll = E.portfolioHistory({ holdings: [Dd], archive: [], payments: [], transactions: [] }, cvAt, { months: 12, today: td }); assert.ok(hAll.points.length > h1.points.length);
    const noD = hh('nd', { quantity: 10, price: 200, hist: monthly('2026-01', [100, 110, 120, 130, 140, 150, 160, 170, 180, 190]) });
    const h2 = E.portfolioHistory({ holdings: [noD], archive: [], payments: [], transactions: [] }, cvAt, { months: 3, today: td }); assert.strictEqual(h2.coverage.noDaily, true);
  });
  t('historique : fractionnement (10 pour 1) — les anciennes quantités sont ramenées à la base actuelle', () => {
    const S = hh('s', { quantity: 50, price: 100, splits: [{ date: '2026-06-10', ratio: 10 }], hist: monthly('2026-01', [40, 40, 40, 40, 40, 100, 100, 100, 100, 100]) });  // cours déjà ajustés (÷10 avant le split)
    const s2 = { holdings: [S], archive: [], payments: [], transactions: [tx('1', 's', '2026-02-01', 'buy', 5, 400)] };
    const h = E.portfolioHistory(s2, cvAt, { months: 0, today: td }), at = (d) => h.points.find((p) => p.date === d);
    assert.strictEqual(h.retro, false, '5 × 10 = 50 : opérations cohérentes avec la position actuelle'); assert.strictEqual(at('2026-03-31').value, 50 * 40, 'valeur avant split = 2 000 (5 titres × 400), pas 200');
  });
})();

/* ---------- catégorie, variation journalière, TRI ---------- */
(function () {
  const hh = (o) => Object.assign({ id: 'h', ticker: 'T', name: 'T', type: 'stock', currency: 'EUR', quantity: 10, avgCost: 50, dividend: {} }, o);
  t('catégorie : ETF / action / à classer — jamais « action » par défaut sans indice ; choix manuel prioritaire', () => {
    assert.strictEqual(E.category(hh({})), 'unknown'); assert.strictEqual(E.category(hh({ instrumentType: 'EQUITY' })), 'stock'); assert.strictEqual(E.category(hh({ instrumentType: 'ETF' })), 'etf');
    assert.strictEqual(E.category(hh({ name: 'iShares Core MSCI World UCITS ETF' })), 'etf'); assert.strictEqual(E.category(hh({ name: 'MSCI Inc' })), 'unknown', 'une société nommée MSCI n\'est pas un ETF');
    assert.strictEqual(E.category(hh({ type: 'etf_acc' })), 'etf'); assert.strictEqual(E.category(hh({ instrumentType: 'ETF', type: 'stock', typeLocked: true })), 'stock', 'choix manuel prioritaire');
    assert.strictEqual(E.category(hh({ typeSource: 'user', type: 'etf_dist', instrumentType: 'EQUITY' })), 'etf');
  });
  t('variation journalière : quantités détenues à la clôture précédente ; l\'achat du jour et les actifs sans clôture ne comptent pas', () => {
    const a = hh({ id: 'a', quantity: 10, price: 120, prevClose: 118, prevCloseAt: '2026-10-13' }), b = hh({ id: 'b', quantity: 5, price: 50, prevClose: 40, prevCloseAt: '2026-10-13' }), c = hh({ id: 'c', price: 10, prevClose: null });
    const tx = [{ id: '1', holdingId: 'b', date: '2026-10-14', type: 'buy', qty: 5, price: 50, fees: 0, currency: 'EUR' }, { id: '2', holdingId: 'a', date: '2020-01-01', type: 'buy', qty: 10, price: 100, fees: 0, currency: 'EUR' }];
    const d = E.dailyChange({ holdings: [a, b, c], transactions: tx }, (x) => x, null, '2026-10-14');
    assert.strictEqual(d.amount, 20); assert.strictEqual(d.count, 2); assert.deepStrictEqual(d.missing, ['T']); assert.ok(Math.abs(d.pct - 20 / 1180) < 1e-12, 'achat du jour de b : quantité à la clôture précédente = 0');
  });
  t('variation journalière : effet de change du jour inclus (taux de la veille), gain des achats du jour depuis leur prix d\'achat, détail par position', () => {
    const usd = hh({ id: 'u', currency: 'USD', quantity: 10, price: 110, prevClose: 100, prevCloseAt: '2026-10-13' });
    const opts = { rate: (c) => (c === 'USD' ? 1.10 : 1), ratePrev: (c) => (c === 'USD' ? 1.0 : 1), base: 'EUR' };
    const d = E.dailyChange({ holdings: [usd], transactions: [] }, (x, c) => (c === 'USD' ? x / 1.10 : x), null, '2026-10-14', opts);
    assert.ok(Math.abs(d.amount) < 1e-9, 'hausse de 10 % en dollars, dollar −10 % : 0 € en euros (' + d.amount + ')'); assert.strictEqual(d.rows[0].fx, true);
    const d2 = E.dailyChange({ holdings: [usd], transactions: [] }, (x, c) => (c === 'USD' ? x / 1.10 : x), null, '2026-10-14');
    assert.ok(Math.abs(d2.amount - 100 / 1.10) < 1e-9, 'sans taux de la veille : repli sur le taux actuel');
    const h = hh({ id: 'b', quantity: 10, price: 110, prevClose: 100, prevCloseAt: '2026-10-13' });
    const tx = [{ id: '1', holdingId: 'b', date: '2020-01-01', type: 'buy', qty: 5, price: 50, currency: 'EUR' }, { id: '2', holdingId: 'b', date: '2026-10-14', type: 'buy', qty: 5, price: 105, currency: 'EUR' }];
    const d3 = E.dailyChange({ holdings: [h], transactions: tx }, (x) => x, null, '2026-10-14');
    assert.strictEqual(d3.amount, 5 * 10 + 5 * 5, 'quantité de la veille × écart + achat du jour × (cours − prix d\'achat)'); assert.strictEqual(d3.rows[0].bought, 25);
    const d4 = E.dailyChange({ holdings: [hh({ id: 'z', price: 10, prevClose: null })], transactions: [] }, (x) => x, null, '2026-10-14'); assert.deepStrictEqual([d4.count, d4.rows[0].why], [0, 'clôture précédente absente']);
  });
  t('variation journalière : une position sans PRU n\'est pas comptée dans la plus-value (sa valeur reste dans le portefeuille)', () => {
    const a = hh({ id: 'a', quantity: 10, price: 120, prevClose: 118, prevCloseAt: '2026-10-13' }), nopru = hh({ id: 'n', avgCost: null, quantity: 10, price: 50, prevClose: 40, prevCloseAt: '2026-10-13' });
    const d = E.dailyChange({ holdings: [a, nopru], transactions: [] }, (x) => x, null, '2026-10-14');
    assert.deepStrictEqual([d.amount, d.count, d.total, d.noPru], [20, 1, 2, ['T']]); assert.ok(/PRU absent/.test(d.rows.find((r) => r.id === 'n').why));
    assert.strictEqual(E.portfolioValue({ holdings: [a, nopru] }, (x) => x, null).total, 10 * 120 + 10 * 50, 'valeur du portefeuille : les deux positions comptent');
  });
  t('exemple utilisateur : 1 action achetée 20 € ; jour 1 clôture 25 € → jour 5 € et total 5 € ; jour 2 clôture 30 € → jour 5 € et total 10 €', () => {
    const tx = [{ id: 't', holdingId: 'h', date: '2026-11-12', type: 'buy', qty: 1, price: 20, fees: 0, currency: 'EUR' }];
    const day1 = hh({ id: 'h', quantity: 1, avgCost: 20, price: 25, prevClose: 19, prevCloseAt: '2026-11-11' }), d1 = E.dailyChange({ holdings: [day1], transactions: tx }, (x) => x, null, '2026-11-12'), u1 = E.unrealized({ holdings: [day1] }, (x) => x, null);
    assert.deepStrictEqual([d1.amount, u1.gain], [5, 5], 'jour 1 : l\'achat du jour compte depuis son prix d\'achat');
    const day2 = hh({ id: 'h', quantity: 1, avgCost: 20, price: 30, prevClose: 25, prevCloseAt: '2026-11-12' }), d2 = E.dailyChange({ holdings: [day2], transactions: tx }, (x) => x, null, '2026-11-13'), u2 = E.unrealized({ holdings: [day2] }, (x) => x, null);
    assert.deepStrictEqual([d2.amount, u2.gain], [5, 10], 'jour 2 : +5 sur la journée, +10 au total');
  });
  t('plus-value journalière : seuls les VRAIS achats nets du jour sont comptés (pas d\'ouverture, d\'achat compensé par une vente, de prix sans rapport avec le cours) ; la raison est affichée', () => {
    const base = { id: 'h', quantity: 60, avgCost: 300, price: 378, prevClose: 369.8, prevCloseAt: '2026-11-09' };
    const T = (id, d, type, qty, price, extra) => Object.assign({ id, holdingId: 'h', date: d, type, qty, price, fees: 0, currency: 'EUR' }, extra || {});
    const run = (txs) => E.dailyChange({ holdings: [hh(base)], transactions: txs }, (x) => x, null, '2026-11-10').rows[0];
    const old = [T('a', '2025-01-10', 'buy', 60, 300)];
    // référence : aucun achat récent → 60 × (378 − 369,8)
    let r = run(old); assert.ok(Math.abs(r.delta - 60 * 8.2) < 1e-9 && !r.bought && !r.boughtSkip, 'sans achat récent : variation de cours seule');
    // vrai achat net du jour : +10 titres à 370 (quantité détenue 70, cours 378)
    const buy10 = [T('a', '2025-01-10', 'buy', 60, 300), T('b', '2026-11-10', 'buy', 10, 370)]; const h70 = hh(Object.assign({}, base, { quantity: 70 })); r = E.dailyChange({ holdings: [h70], transactions: buy10 }, (x) => x, null, '2026-11-10').rows[0];
    assert.ok(Math.abs(r.bought - 80) < 1e-9 && r.boughtTx.length === 1 && r.boughtTx[0].price === 370 && Math.abs(r.delta - (60 * 8.2 + 80)) < 1e-9, 'vrai achat : 10 × (378 − 370) = 80, détail fourni');
    // achat et vente après la clôture précédente (quantité détenue inchangée) : l\'achat n\'est PAS compté comme gain
    r = run([T('a', '2025-01-10', 'buy', 60, 300), T('b', '2026-11-10', 'buy', 60, 321.2), T('c', '2026-11-10', 'sell', 60, 330)]); assert.ok(!r.bought && r.boughtSkip && /compensé par une vente/.test(r.boughtSkip.reason) && Math.abs(r.delta - 60 * 8.2) < 1e-9, 'achat compensé par une vente : non compté (' + JSON.stringify(r.boughtSkip) + ')');
    // opération d\'ouverture (position saisie après la clôture précédente) : pas un achat du jour
    r = run([T('b', '2026-11-10', 'buy', 60, 300, { opening: true })]); assert.ok(!r.bought && r.boughtSkip && /ouverture/.test(r.boughtSkip.reason), 'ouverture : non comptée');
    // prix d\'achat sans rapport avec le cours (autre devise) : non compté
    const h70b = hh(Object.assign({}, base, { quantity: 70 })); r = E.dailyChange({ holdings: [h70b], transactions: [T('a', '2025-01-10', 'buy', 60, 300), T('b', '2026-11-10', 'buy', 10, 64.46)] }, (x) => x, null, '2026-11-10').rows[0];
    assert.ok(!r.bought && r.boughtSkip && /sans rapport/.test(r.boughtSkip.reason), 'prix 64,46 pour un cours de 378 : non compté, raison affichée');
  });
  t('devise du dividende distincte de la cotation (ex. cotée en EUR, dividende en HKD) : prévisions et rendements convertis depuis la devise du dividende', () => {
    const h = hh({ id: 'c', currency: 'EUR', quantity: 10, avgCost: 50, price: 100, dividend: { lastAmount: 8, frequency: 'annual', anchorMonth: 7, dateKind: 'pay', currency: 'HKD' } });
    const conv = (v, c) => (c === 'HKD' ? v / 9 : v);          // 9 HKD = 1 EUR
    assert.strictEqual(E.divCur(h), 'HKD'); assert.strictEqual(E.annualPerShare(h), 8); assert.ok(Math.abs(E.annualInPos(h, conv) - 8 / 9) < 1e-12);
    const rr = E.runRate({ holdings: [h] }, 'gross', conv, null); assert.ok(Math.abs(rr.total - 80 / 9) < 1e-9, 'revenu annuel estimé converti depuis la devise du dividende : ' + rr.total);
    const ev = E.buildEvents({ holdings: [h], payments: [], transactions: [] }, new Date(2026, 5, 1), new Date(2026, 11, 31), new Date(2026, 10, 1), null).filter((x) => !x.detached);
    assert.ok(ev.length && ev.every((x) => x.currency === 'HKD'), 'événements prévus dans la devise du dividende');
    assert.strictEqual(E.divCur(hh({ currency: 'EUR' })), 'EUR', 'sans devise choisie : celle de la cotation');
  });
  t('liquidités : par portefeuille, comptées dans la valeur seulement si la case est cochée ; versement mensuel cumulé ; jamais dans la plus-value', () => {
    const st = { holdings: [hh({ id: 'a', quantity: 10, price: 100, avgCost: 80 })], accounts: [{ id: 'p1', name: 'PEA', cash: { amount: 1500, monthly: 200, include: true } }, { id: 'p2', name: 'CTO', cash: { amount: 500, monthly: 0, include: false } }, { id: 'p3', name: 'Vide' }] };
    const all = E.cashTotals(st, 'all'); assert.deepStrictEqual([all.amount, all.included, all.monthly, all.count], [2000, 1500, 200, 2]);
    assert.deepStrictEqual([E.cashTotals(st, 'p2').amount, E.cashTotals(st, 'p2').included], [500, 0], 'case non cochée : hors valeur'); assert.deepStrictEqual(E.cashTotals(st, 'p3'), { amount: 0, included: 0, monthly: 0, count: 0 });
    assert.strictEqual(E.unrealized(st, (x) => x, null).gain, 200, 'plus-value inchangée : les liquidités n\'y comptent jamais');
  });
  t('liquidités : versement mensuel ajouté chaque mois au jour choisi (sans rattrapage), achats saisis déduits, jamais sous 0, suppression d\'un achat = liquidités rendues', () => {
    const mkSt = (cash, txs) => ({ holdings: [hh({ id: 'g1', account: 'giro' })], archive: [], transactions: txs || [], accounts: [{ id: 'giro', name: 'Giro', cash }] });
    const bal = (st, today) => E.cashBalance(st, st.accounts[0], today);
    // saisi le 10/09 : 1 000 €, 500 €/mois le 4 : versements les 4/10, 4/11, 4/12 (pas le 4/09, antérieur)
    const st = mkSt({ amount: 1000, asOf: '2026-09-10', asOfAt: '2026-09-10T08:00:00.000Z', monthly: 500, monthlyDay: 4, monthlyFrom: '2026-09-10' });
    let b = bal(st, '2026-12-14'); assert.deepStrictEqual([b.base, b.depositsN, b.deposits, b.amount, b.next], [1000, 3, 1500, 2500, '2027-01-04']);
    assert.strictEqual(bal(st, '2026-12-03').depositsN, 2, 'le 3 décembre : pas encore le versement du 4'); assert.strictEqual(bal(st, '2026-12-04').depositsN, 3, 'le jour même : versé');
    // versement saisi après le montant : compté seulement à partir de monthlyFrom (jamais rétroactif)
    const st2 = mkSt({ amount: 1000, asOf: '2026-09-10', asOfAt: '2026-09-10T08:00:00.000Z', monthly: 500, monthlyDay: 4, monthlyFrom: '2026-12-14' }); assert.strictEqual(bal(st2, '2026-12-14').depositsN, 0); assert.strictEqual(bal(st2, '2027-01-04').depositsN, 1);
    // jour 31 : dernier jour des mois courts
    const st3 = mkSt({ monthly: 100, monthlyDay: 31, monthlyFrom: '2026-02-01' }); assert.strictEqual(bal(st3, '2026-02-27').depositsN, 0); assert.strictEqual(bal(st3, '2026-02-28').depositsN, 1, '28 février = fin de mois'); assert.strictEqual(bal(st3, '2026-04-30').depositsN, 3);
    // achat saisi après la saisie des liquidités : déduit (prix × quantité + frais, en devise de base) ; antérieur à la saisie : ignoré
    const tx = (id, cashBase, cashAt) => ({ id, holdingId: 'g1', type: 'buy', date: '2026-11-20', qty: 1, price: 1, cashBase, cashAt });
    const st4 = mkSt(st.accounts[0].cash, [tx('a', 301.5, '2026-11-20T10:00:00.000Z'), tx('b', 999, '2026-09-01T10:00:00.000Z')]);
    b = bal(st4, '2026-12-14'); assert.deepStrictEqual([b.spent, b.spentN, b.amount], [301.5, 1, 2198.5], 'seul l\'achat enregistré après la saisie est déduit');
    st4.transactions = st4.transactions.filter((x) => x.id !== 'a'); assert.strictEqual(bal(st4, '2026-12-14').amount, 2500, 'achat supprimé : liquidités rendues');
    // solde insuffisant : ramené à 0, manque signalé
    const st5 = mkSt({ amount: 100, asOf: '2026-09-10', asOfAt: '2026-09-10T08:00:00.000Z' }, [tx('c', 250, '2026-11-20T10:00:00.000Z')]); b = bal(st5, '2026-12-14'); assert.deepStrictEqual([b.amount, b.short], [0, 150]);
    // achat d'une autre position (autre portefeuille) : sans effet
    const st6 = mkSt({ amount: 1000, asOf: '2026-09-10', asOfAt: '2026-09-10T08:00:00.000Z' }, [Object.assign(tx('d', 400, '2026-11-20T10:00:00.000Z'), { holdingId: 'autre' })]); assert.strictEqual(bal(st6, '2026-12-14').amount, 1000);
    // vente saisie après la saisie des liquidités : produit net ajouté ; vente d'une position clôturée (archive) comprise ; supprimée = retirée
    const sale = { id: 's1', holdingId: 'arch', type: 'sell', date: '2026-12-01', qty: 1, price: 1, cashBase: 480.25, cashAt: '2026-12-01T10:00:00.000Z' };
    const st7 = mkSt(st.accounts[0].cash, [sale, tx('e', 100, '2026-11-20T10:00:00.000Z')]); st7.archive = [{ id: 'arch', account: 'giro' }];
    b = bal(st7, '2026-12-14'); assert.deepStrictEqual([b.received, b.receivedN, b.spent, b.amount], [480.25, 1, 100, 2500 + 480.25 - 100], 'produit de la vente ajouté, achat déduit');
    assert.strictEqual(bal(mkSt(st.accounts[0].cash, [Object.assign({}, sale, { cashAt: '2026-09-01T10:00:00.000Z' })]), '2026-12-14').received, 0, 'vente antérieure à la saisie des liquidités : ignorée');
    // dividende reçu saisi : net ajouté À SA DATE DE PAIEMENT (un versement futur n'est pas encore compté) ; antérieur à la saisie des liquidités : ignoré
    const dv = (id, cashBase, payDate, cashAt) => ({ id, holdingId: 'g1', payDate, gross: 10, cashBase, cashAt: cashAt || '2026-11-25T10:00:00.000Z' });
    const st8 = mkSt(st.accounts[0].cash); st8.payments = [dv('p1', 85.5, '2026-12-10'), dv('p2', 40, '2026-12-20'), dv('p3', 70, '2026-12-01', '2026-09-01T10:00:00.000Z')];
    b = bal(st8, '2026-12-14'); assert.deepStrictEqual([b.divs, b.divsN, b.amount], [85.5, 1, 2585.5], 'seul le dividende déjà payé et enregistré après la saisie compte');
    assert.strictEqual(bal(st8, '2026-12-20').divs, 125.5, 'le 20 décembre : le second dividende arrive');
    assert.strictEqual(E.cashTotals(st, 'all', '2026-12-14').amount, 2500, 'les totaux utilisent le solde calculé');
  });
  t('TRI (XIRR) : rendement annualisé pondéré par les flux ; « données insuffisantes » sans historique d\'un an, avec positions rétrospectives ou cours manquants', () => {
    const mkHist = (flows, last, partial, allTx) => ({ empty: false, allTx: allTx !== false, flows, points: [{ date: '2024-01-01', value: 0, partial: false }, { date: '2026-01-01', value: last, partial: !!partial }], coverage: { retro: [] } });
    const ref = new Date(2026, 0, 1);
    const r = E.xirr(mkHist([{ date: '2024-01-01', f: 1000 }], 1210), ref); assert.ok(Math.abs(r.rate - 0.1) < 2e-3, '1 000 € → 1 210 € en 2 ans = 10 %/an (pas 21 %/2) : ' + r.rate);
    const r2 = E.xirr(mkHist([{ date: '2024-01-01', f: 1000 }, { date: '2025-01-01', f: 1000 }], 2310), ref); assert.ok(Math.abs(r2.rate - 0.1) < 3e-3, 'apport en cours de route : ' + r2.rate);
    const r3 = E.xirr(mkHist([{ date: '2024-01-01', f: 1000 }, { date: '2025-01-01', f: -500 }], 600), ref); assert.ok(r3.rate !== null && r3.rate > 0 && r3.rate < 0.2, 'retrait : ' + r3.rate);
    assert.strictEqual(E.xirr(mkHist([{ date: '2025-09-01', f: 1000 }], 1100), ref).rate, null); assert.ok(/un an/.test(E.xirr(mkHist([{ date: '2025-09-01', f: 1000 }], 1100), ref).reason));
    assert.strictEqual(E.xirr(mkHist([{ date: '2024-01-01', f: 1000 }], 1100, true), ref).rate, null); assert.strictEqual(E.xirr(mkHist([{ date: '2024-01-01', f: 1000 }], 1100, false, false), ref).rate, null);
  });
  t('TRI (XIRR) sur les seules positions exploitables : positions rétrospectives ou sans cours exclues et comptées à part, jamais inventées', () => {
    const cvAt = (a, c) => a; const td2 = new Date(2026, 9, 14);
    const hh2 = (id, o) => Object.assign({ id, ticker: id, displayTicker: id, name: id.toUpperCase(), type: 'stock', currency: 'EUR', quantity: 0, avgCost: null, account: 'a', dividend: {} }, o);
    const mk = (id, date, type, qty, price) => ({ id: id + date, holdingId: id, date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'degiro' });
    // A : achetée il y a plus de 2 ans, cours ×1,21 ; B : sans opérations (rétrospective) ; C : avec opérations mais sans cours aujourd'hui
    const A = hh2('a', { quantity: 10, price: 121, hist: { from: '2024-09', c: [100, 110, 115, 121] } }), B = hh2('b', { quantity: 5, price: 50, hist: { from: '2026-01', c: [50, 50] } }), Cc = hh2('c', { quantity: 3, price: 0 });
    const s = { holdings: [A, B, Cc], archive: [], payments: [], transactions: [mk('a', '2024-09-10', 'buy', 10, 100), mk('c', '2025-01-10', 'buy', 3, 10)] };
    const h = E.portfolioHistory(s, cvAt, { months: 0, today: td2 }), x = E.xirr(h, td2);
    assert.ok(x.rate !== null && x.scope, 'calculé sur le sous-ensemble : ' + JSON.stringify(x)); assert.deepStrictEqual([x.scope.held, x.scope.total], [1, 3]); assert.ok(x.scope.excluded.includes('B') && x.scope.excluded.includes('C'), 'exclues : ' + x.scope.excluded);
    assert.ok(x.rate > 0.05 && x.rate < 0.15, '1 000 € → 1 210 € en ~2 ans ≈ 10 %/an : ' + x.rate);
    const s2 = { holdings: [B], archive: [], payments: [], transactions: [] }; assert.strictEqual(E.xirr(E.portfolioHistory(s2, cvAt, { months: 0, today: td2 }), td2).rate, null, 'aucune opération : données insuffisantes');
  });
  t('RENTABILITÉ DE PÉRIODE : gain = marché + dividendes, apports neutralisés (TWR), périodes tronquées à l\'historique, jamais d\'achat compté comme gain', () => {
    const cvAt = (a) => a, td2 = new Date(2026, 9, 14);
    const c = Array(12).fill(100).concat(Array(12).fill(120), Array(10).fill(132));              // 2024-01 … 2026-10
    const A = { id: 'a', ticker: 'A', displayTicker: 'A', name: 'A', type: 'stock', currency: 'EUR', quantity: 20, price: 132, avgCost: 110, account: 'a', dividend: {}, hist: { from: '2024-01', c } };
    const mk = (date, qty, price) => ({ id: 't' + date, holdingId: 'a', date, type: 'buy', qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'degiro' });
    const s = { holdings: [A], archive: [], payments: [], transactions: [mk('2024-01-10', 10, 100), mk('2025-06-10', 10, 120)] };
    const all = E.periodReturn(E.portfolioHistory(s, cvAt, { months: 0, today: td2 }), [], td2);
    assert.ok(all.ok); assert.strictEqual(all.V1, 2640); assert.strictEqual(all.netFlows, 2200, 'apports = achats'); assert.ok(Math.abs(all.totalGain - 440) < 1e-6, 'gain = 2 640 − 2 200 : ' + all.totalGain);
    assert.ok(Math.abs(all.pct - 0.32) < 1e-6, '+20 % puis +10 % = +32 % malgré l\'apport de juin 2025 : ' + all.pct); assert.ok(all.annualized !== null && all.annualized > 0.08 && all.annualized < 0.12, 'TRI : ' + all.annualized);
    const y1 = E.periodReturn(E.portfolioHistory(s, cvAt, { months: 12, today: td2 }), [], td2);
    assert.ok(y1.ok && y1.netFlows === 0 && Math.abs(y1.totalGain - 240) < 1e-6 && Math.abs(y1.pct - 0.10) < 1e-6, '12 mois : 2 400 → 2 640 = +10 % : ' + JSON.stringify([y1.from, y1.V0, y1.totalGain, y1.pct]));
    const y5 = E.periodReturn(E.portfolioHistory(s, cvAt, { months: 60, today: td2 }), [], td2, { from: '2021-10-14' });
    assert.ok(y5.ok && Math.abs(y5.pct - 0.32) < 1e-6 && y5.truncated && y5.from < '2024-02-01', '5 ans demandés, historique depuis 2024 : calcul depuis le début effectif, signalé : ' + y5.from);
    const withDiv = E.periodReturn(E.portfolioHistory(s, cvAt, { months: 12, today: td2 }), [{ date: '2026-03-01', v: 50 }, { date: '2020-01-01', v: 999 }], td2);
    assert.ok(Math.abs(withDiv.totalGain - 290) < 1e-6 && withDiv.dividends === 50, 'dividende dans la période seulement : ' + withDiv.totalGain); assert.ok(withDiv.pct > 0.118 && withDiv.pct < 0.123, 'dividende = rendement : ' + withDiv.pct);
    // un apport pur ne crée AUCUNE performance ; une vente n'est pas une perte
    const flat = { holdings: [Object.assign({}, A, { quantity: 20, price: 100, hist: { from: '2024-01', c: Array(34).fill(100) } })], archive: [], payments: [], transactions: [mk('2024-01-10', 10, 100), mk('2025-06-10', 10, 100)] };
    const fr = E.periodReturn(E.portfolioHistory(flat, cvAt, { months: 0, today: td2 }), [], td2); assert.ok(Math.abs(fr.pct) < 1e-9 && Math.abs(fr.totalGain) < 1e-6, 'cours constant : performance nulle malgré 2 000 € versés : ' + fr.pct);
    const sold = { holdings: [Object.assign({}, A, { quantity: 10 })], archive: [], payments: [], transactions: [mk('2024-01-10', 20, 100), Object.assign(mk('2025-06-10', 10, 120), { type: 'sell', amountAcct: 1200 })] };
    const sr = E.periodReturn(E.portfolioHistory(sold, cvAt, { months: 0, today: td2 }), [], td2); assert.ok(sr.sells === 1200 && sr.buys === 2000 && Math.abs(sr.totalGain - (1320 + 1200 - 2000)) < 1e-6, 'gain = valeur 1 320 + vente 1 200 − achats 2 000 = 520 : ' + sr.totalGain);
    assert.strictEqual(E.periodReturn(E.portfolioHistory({ holdings: [], archive: [], payments: [], transactions: [] }, cvAt, { months: 12, today: td2 }), [], td2).ok, false, 'rien à mesurer');
  });
  t('DIVIDENDES PASSÉS : éligibilité d\'après les opérations (veille du détachement), doublons évités, titres sans historique non supposés détenus, ETF capitalisants exclus, net jamais inventé', () => {
    const td2 = new Date(2026, 9, 14), uid = (() => { let n = 0; return () => 'n' + (++n); })();
    const H = (id, o) => Object.assign({ id, ticker: id.toUpperCase(), displayTicker: id.toUpperCase(), name: id.toUpperCase(), type: 'stock', currency: 'EUR', quantity: 0, account: 'a', dividend: {} }, o);
    const T = (id, h, date, type, qty) => ({ id: id, holdingId: h, date, type, qty, price: 10, fees: 0, currency: 'EUR', amountAcct: qty * 10, acctCur: 'EUR', source: 'degiro' });
    const A = H('a', { quantity: 12, dividend: { taxRate: 30 }, divHist: { at: '2026-10-01', items: [['2024-11-01', 0.5], ['2025-03-01', 0.5], ['2025-06-10', 0.5], ['2025-09-01', 0.5], ['2026-02-01', 0.5]] } });
    const B = H('b', { quantity: 5, divHist: { at: '2026-10-01', items: [['2025-03-01', 1]] } });                       // aucune opération importée
    const C = H('c', { type: 'etf_acc', quantity: 3, divHist: { at: '2026-10-01', items: [['2025-03-01', 1]] } });
    const D = H('d', { quantity: 99, divHist: { at: '2026-10-01', items: [['2025-03-01', 1]] } });                      // opérations incohérentes avec 99
    const E_ = H('e', { quantity: 4 });                                                                                  // dividendes non récupérés
    const s = { holdings: [A, B, C, D, E_], archive: [], transactions: [T('1', 'a', '2025-01-10', 'buy', 10), T('2', 'a', '2025-06-10', 'buy', 5), T('3', 'a', '2025-12-01', 'sell', 3), T('4', 'd', '2025-01-10', 'buy', 5)],
      payments: [{ id: 'p', holdingId: 'a', exDate: null, payDate: '2025-03-20', qty: 10, perShare: 0.5, gross: 5, currency: 'EUR', verified: true }] };
    const snap = JSON.stringify(s), r = E.dividendProposals(s, td2, uid);
    assert.strictEqual(JSON.stringify(s), snap, 'aucune modification de l\'état');
    assert.deepStrictEqual(r.proposals.map((x) => [x.exDate, x.qty, x.gross]).sort(), [['2025-06-10', 10, 5], ['2025-09-01', 15, 7.5], ['2026-02-01', 12, 6]].sort(), 'quantité à la veille du détachement : l\'achat du jour du détachement (2025-06-10) ne compte pas, la vente de décembre oui');
    assert.deepStrictEqual(r.already.map((x) => x.exDate), ['2025-03-01'], 'versement déjà enregistré (paiement le 20 mars) : ignoré'); assert.strictEqual(r.notEligible, 1, 'dividende de 2024 antérieur à l\'achat : non éligible');
    assert.ok(r.proposals.every((x) => x.net === Math.round(x.gross * 70) / 100 && x.estimated && x.source === 'market-history' && x.payDate === null), 'net seulement si une retenue est renseignée ; date de paiement non inventée');
    assert.deepStrictEqual(r.unverifiable.map((x) => x.name).sort(), ['B', 'D'], 'sans historique d\'opérations ou incohérent : non calculé'); assert.ok(/inconnue/.test(r.unverifiable.find((x) => x.name === 'B').reason) && /incohérent/.test(r.unverifiable.find((x) => x.name === 'D').reason));
    assert.deepStrictEqual(r.accumulating, ['C']); assert.deepStrictEqual(r.notFetched, ['E']);
    s.holdings[0].dividend = {}; assert.ok(E.dividendProposals(s, td2, uid).proposals.every((x) => x.net === null && x.tax === null), 'sans retenue renseignée : net inconnu, jamais inventé');
  });
  t('ACHATS MANUELS : dividendes éligibles selon chaque date d\'achat ; prix manquant = performance rétrospective signalée (jamais de coût inventé)', () => {
    const td2 = new Date(2026, 9, 14), uid = () => 'p';
    const A = { id: 'a', ticker: 'A', displayTicker: 'A', name: 'A', type: 'stock', currency: 'EUR', quantity: 10, avgCost: 100, price: 120, account: 'a', dividend: {}, hist: { from: '2025-01', c: Array(22).fill(100) }, divHist: { at: '2026-10-01', items: [['2025-02-01', 1], ['2025-08-01', 1], ['2026-02-01', 1]] } };
    const mk = (id, date, qty, price) => ({ id, holdingId: 'a', date, type: 'buy', qty, price, fees: 0, currency: 'EUR', amountAcct: price == null ? null : qty * price, acctCur: 'EUR', source: 'manual' });
    const s = { holdings: [A], archive: [], payments: [], transactions: [mk('b1', '2025-01-15', 4, 90), mk('b2', '2025-07-15', 6, null)] };
    const r = E.dividendProposals(s, td2, uid); assert.deepStrictEqual(r.proposals.map((x) => [x.exDate, x.qty]).sort(), [['2025-02-01', 4], ['2025-08-01', 10], ['2026-02-01', 10]].sort(), 'quantité éligible à chaque détachement selon les achats saisis');
    const h = E.portfolioHistory(s, (a) => a, { months: 0, today: td2 }); assert.ok(h.coverage.unknownCost.includes('A') && h.coverage.retro.includes('A'), 'prix d\'un achat inconnu : titre en mode rétrospectif');
    const s2 = { holdings: [A], archive: [], payments: [], transactions: [mk('b1', '2025-01-15', 4, 90), mk('b2', '2025-07-15', 6, 110)] }; const h2 = E.portfolioHistory(s2, (a) => a, { months: 0, today: td2 }); assert.ok(h2.allTx && h2.flows.length === 2, 'tous les prix connus : calcul sur les opérations');
  });
  t('DIVIDENDES PASSÉS (suite) : positions clôturées incluses, devise du dividende, brouillons ignorés (jamais perçus), détachements récents ou atypiques signalés', () => {
    const td2 = new Date(2026, 9, 27), uid = () => 'u', iso = (d) => d.toISOString().slice(0, 10);
    const ago = (n) => iso(new Date(td2.getTime() - n * 86400000));
    const T = (id, h, date, type, qty) => ({ id, holdingId: h, date, type, qty, price: 10, fees: 0, currency: 'EUR', amountAcct: qty * 10, acctCur: 'EUR', source: 'degiro' });
    const A = { id: 'a', ticker: 'A', displayTicker: 'A', name: 'A', type: 'stock', currency: 'EUR', quantity: 10, account: 'x', dividend: {}, hist: { from: '2025-01', c: Array(22).fill(100) },
      divHist: { at: '2026-10-01', currency: 'USD', items: [['2025-05-01', 1], [ago(10), 1], ['2025-09-01', 60], ['2026-03-01', 2]] } };
    const C = { id: 'c', ticker: 'C', displayTicker: 'C', name: 'Clôturée', currency: 'EUR', account: 'x', closedAt: '2025-06-01', divHist: { at: '2026-10-01', currency: 'EUR', items: [['2024-05-14', 3], ['2025-05-12', 3], ['2026-05-11', 3]] } };
    const s = { holdings: [A], archive: [C], transactions: [T('1', 'a', '2025-01-10', 'buy', 10), T('2', 'c', '2024-01-10', 'buy', 5), T('3', 'c', '2025-06-01', 'sell', 5)],
      payments: [{ id: 'draft', holdingId: 'a', exDate: '2026-03-01', source: 'auto', verified: false, qty: 10, perShare: 2, gross: 20, currency: 'EUR' }, { id: 'real', holdingId: 'a', payDate: '2025-05-20', exDate: null, qty: 10, perShare: 1, gross: 10, currency: 'USD', verified: true, source: 'manual' }] };
    const r = E.dividendProposals(s, td2, uid), by = (n, ex) => r.proposals.find((x) => x.name === n && x.exDate === ex);
    assert.ok(r.already.some((x) => x.exDate === '2025-05-01'), 'versement réel déjà enregistré : ignoré'); assert.ok(!by('A', '2025-05-01'));
    assert.ok(by('A', '2026-03-01'), 'un brouillon n\'est pas un versement réel : le dû reste à confirmer'); assert.strictEqual(by('A', '2026-03-01').currency, 'USD', 'devise du dividende (données de marché), pas celle de la position');
    assert.strictEqual(by('A', ago(10)).pending, true, 'détaché depuis moins de 45 jours : paiement peut-être pas encore reçu'); assert.strictEqual(by('A', '2026-03-01').pending, false);
    assert.strictEqual(by('A', '2025-09-01').atypical, true, '60 par titre pour un cours de 100 : atypique');
    assert.deepStrictEqual(r.proposals.filter((x) => x.closed).map((x) => [x.exDate, x.qty]).sort(), [['2024-05-14', 5], ['2025-05-12', 5]], 'position clôturée : dividendes perçus tant qu\'elle était détenue (pas après la vente)');
    assert.strictEqual(E.dividendProposals(s, td2, uid, { noArchive: true }).proposals.some((x) => x.closed), false);
  });
})();

/* ---------- PROMPT 4 : prévisions sur la quantité au détachement, prime de fidélité incluse ---------- */
(function () {
  const td = new Date(2026, 9, 12), uid = () => 'p';
  const T = (id, date, type, qty) => ({ id, holdingId: 'h', date, type, qty, price: 10, fees: 0, currency: 'EUR', amountAcct: qty * 10, acctCur: 'EUR', source: 'degiro' });
  const H = (o) => Object.assign({ id: 'h', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', isin: 'FR0000120073', type: 'stock', currency: 'EUR', quantity: 30, avgCost: 100, account: 'a', dividend: {} }, o);

  t('P4. Prévision : quantité détenue la veille du détachement (et non la quantité actuelle)', () => {
    // 10 titres depuis 2025 + 20 achetés le 10 août 2026 ; dividende annuel payé le 15 août (détachement estimé 10 jours avant, le 5 août) → 10 titres éligibles
    const h = H({ quantity: 30, dividend: { lastAmount: 1, anchorMonth: 8, frequency: 'annual', dateKind: 'pay', payDay: 15, payLagDays: 10 } });
    const s = { holdings: [h], payments: [], transactions: [T('b1', '2025-01-10', 'buy', 10), T('b2', '2026-08-10', 'buy', 20)] };
    const ev = E.buildEvents(s, new Date(2026, 7, 1), new Date(2026, 7, 31), td).filter((x) => !x.detached);
    assert.deepStrictEqual(ev.map((x) => [x.date, x.qty, x.gross]), [['2026-08-15', 10, 10]], '10 titres au détachement, pas 30');
  });

  t('P4. Deux versements confirmés le même mois : les deux sont conservés ; un versement réel n\'en remplace qu\'UN', () => {
    const h = H({ quantity: 10, dividend: { lastAmount: 1, anchorMonth: 12, frequency: 'annual', dateKind: 'pay', confirmed: [{ payDate: '2026-12-10', amount: 1 }, { payDate: '2026-12-22', amount: 0.5 }] } });
    const s = { holdings: [h], payments: [], transactions: [T('b1', '2025-01-10', 'buy', 10)] };
    const ev = E.buildEvents(s, new Date(2026, 11, 1), new Date(2026, 11, 31), td);
    assert.deepStrictEqual(ev.map((x) => [x.date, x.status, x.gross]), [['2026-12-10', 'confirmed', 10], ['2026-12-22', 'confirmed', 5]], 'les deux confirmés');
    s.payments = [{ id: 'p1', holdingId: 'h', payDate: '2026-12-10', exDate: null, qty: 10, perShare: 1, gross: 10, currency: 'EUR', source: 'manual', verified: true }];
    const ev2 = E.buildEvents(s, new Date(2026, 11, 1), new Date(2026, 11, 31), td);
    assert.deepStrictEqual(ev2.map((x) => [x.date, x.status, x.gross]), [['2026-12-10', 'received', 10], ['2026-12-22', 'confirmed', 5]], 'le reçu prend la place d\'un seul confirmé');
  });

  t('P4. Prime de fidélité (+10 % pour les titres détenus 2 ans) : 30 titres × 3,70 = 111 € → 122,10 € ; seulement les titres éligibles', () => {
    const items = [['2026-05-18', 3.7]], loyalty = { pct: 10, years: 2 };
    const mk = (tx, dv) => ({ holdings: [H({ dividend: dv || { loyalty }, divHist: { at: '2026-10-01', currency: 'EUR', items } })], archive: [], payments: [], transactions: tx });
    const all = mk([T('b1', '2023-01-10', 'buy', 30)]);
    let r = E.dividendProposals(all, td, uid).proposals; assert.deepStrictEqual([r[0].qty, r[0].gross, r[0].bonus], [30, 122.1, 11.1], '122,10 € (111 + prime 11,10)');
    const part = mk([T('b1', '2023-01-10', 'buy', 15), T('b2', '2026-01-10', 'buy', 15)]);       // 15 titres seulement ont 2 ans au détachement
    r = E.dividendProposals(part, td, uid).proposals; assert.deepStrictEqual([r[0].qty, r[0].gross], [30, 116.55], '111 + 10 % sur 15 titres éligibles');
    const none = mk([T('b1', '2023-01-10', 'buy', 30)], {});
    r = E.dividendProposals(none, td, uid).proposals; assert.deepStrictEqual([r[0].gross, r[0].bonus || 0], [111, 0], 'sans prime configurée : jamais inventée');
    const sold = mk([T('b1', '2023-01-10', 'buy', 40), T('b2', '2026-01-10', 'sell', 10)]); r = E.dividendProposals(sold, td, uid).proposals; assert.strictEqual(r[0].gross, 122.1, 'titres vendus avant : seuls les 30 restants comptent');
    // même moteur pour la prévision du calendrier
    const h = H({ quantity: 30, dividend: { lastAmount: 3.7, anchorMonth: 5, frequency: 'annual', dateKind: 'pay', payDay: 28, payLagDays: 10, loyalty } });
    const ev = E.buildEvents({ holdings: [h], payments: [], transactions: [T('b1', '2023-01-10', 'buy', 30)] }, new Date(2027, 4, 1), new Date(2027, 4, 31), td);
    assert.strictEqual(ev[0].gross, 122.1, 'prévision du calendrier = même calcul');
  });

  t('P4. Retenue estimée : signalée comme estimée (jamais présentée comme réelle) ; inconnue = null', () => {
    const items = [['2026-05-18', 3.7]];
    const s = { holdings: [H({ dividend: { taxRate: 30 }, divHist: { at: '2026-10-01', currency: 'EUR', items } })], archive: [], payments: [], transactions: [T('b1', '2023-01-10', 'buy', 30)] };
    let r = E.dividendProposals(s, td, uid).proposals[0]; assert.deepStrictEqual([r.tax, r.net, r.taxEstimated], [33.3, 77.7, true]);
    s.holdings[0].dividend = {}; r = E.dividendProposals(s, td, uid).proposals[0]; assert.deepStrictEqual([r.tax, r.net, !!r.taxEstimated], [null, null, false]);
    const h = H({ quantity: 10, dividend: { lastAmount: 1, anchorMonth: 12, frequency: 'annual', dateKind: 'pay', taxRate: 30, confirmed: [{ payDate: '2026-12-10', amount: 1 }] } });
    const ev = E.buildEvents({ holdings: [h], payments: [], transactions: [T('b1', '2025-01-10', 'buy', 10)] }, new Date(2026, 11, 1), new Date(2026, 11, 31), td);
    assert.deepStrictEqual([ev[0].tax, !!ev[0].taxEstimated], [3, true], 'prévision : retenue estimée signalée');
    const real = E.buildEvents({ holdings: [h], payments: [{ id: 'p', holdingId: 'h', payDate: '2026-12-10', qty: 10, gross: 10, tax: 2.5, net: 7.5, currency: 'EUR', source: 'manual', verified: true }], transactions: [T('b1', '2025-01-10', 'buy', 10)] }, new Date(2026, 11, 1), new Date(2026, 11, 31), td);
    assert.deepStrictEqual([real[0].status, real[0].tax, !!real[0].taxEstimated], ['received', 2.5, false], 'versement réel : retenue réelle');
  });

  t('P4. Devise du dividende (8 HKD) : conservée à l\'actualisation et dans les événements, jamais relue en euros', () => {
    const M = require('../market.js');
    const h = H({ currency: 'EUR', price: 30, dividend: { currency: 'HKD', lastAmount: 8, anchorMonth: 5, frequency: 'annual', dateKind: 'pay', payDay: 20 } });
    for (let i = 0; i < 3; i++) M.applyToHolding(h, { currency: 'EUR', price: 30 + i, dividends: [{ exDate: '2026-05-10', amount: 0.9 }] }, '2026-10-12');
    assert.deepStrictEqual([h.dividend.currency, h.dividend.lastAmount], ['HKD', 8], 'devise et montant saisis conservés après 3 actualisations');
    M.applyToHolding(h, { price: 31, dividends: [{ exDate: '2026-05-10', amount: 0.9 }] }, '2026-10-12'); assert.deepStrictEqual([h.currency, h.dividend.currency, h.dividend.lastAmount], ['EUR', 'HKD', 8], 'sans cotation (devise absente) : rien n\'est réinterprété');
    const ev = E.buildEvents({ holdings: [h], payments: [], transactions: [] }, new Date(2027, 4, 1), new Date(2027, 4, 31), td);
    assert.deepStrictEqual([ev[0].currency, ev[0].perShare], ['HKD', 8], 'événement prévu en HKD');
    // versement enregistré en HKD : sa devise ne change jamais
    const s = { holdings: [h], payments: [{ id: 'p', holdingId: 'h', payDate: '2026-05-20', qty: 10, gross: 80, currency: 'HKD', source: 'manual', verified: true }], transactions: [] };
    M.applyToHolding(h, { currency: 'EUR', price: 30, dividends: [{ exDate: '2026-05-10', amount: 0.9 }] }, '2026-10-12');
    const ev2 = E.buildEvents(s, new Date(2026, 4, 1), new Date(2026, 4, 31), td); assert.deepStrictEqual([ev2[0].currency, ev2[0].gross], ['HKD', 80]);
  });
})();

/* ---------- PROMPT 5 : valeurs à zéro (null ≠ 0) ---------- */
(function () {
  const cv = (a) => a;
  const h = (o) => Object.assign({ id: 'h', ticker: 'T', name: 'T', type: 'stock', currency: 'EUR', quantity: 10, account: 'a', dividend: {} }, o);
  t('P5. Cours à 0 (titre sans valeur) : perte de −100 € affichée ; cours absent (null) : exclu, jamais compté comme 0', () => {
    const z = h({ avgCost: 10, price: 0 }); assert.deepStrictEqual([E.value(z), E.invested(z)], [0, 100]);
    const u = E.unrealized({ holdings: [z] }, cv); assert.deepStrictEqual([u.gain, u.cost, u.count, u.pct], [-100, 100, 1, -1], 'perte de 100 €, −100 %');
    const n1 = h({ avgCost: 10, price: null }); assert.strictEqual(E.value(n1), null); assert.strictEqual(E.unrealized({ holdings: [n1] }, cv).count, 0, 'cours inconnu : exclu');
    assert.strictEqual(E.value(h({ avgCost: 10 })), null, 'cours non renseigné : inconnu');
    assert.strictEqual(E.portfolioValue({ holdings: [z] }, cv).total, 0);
  });
  t('P5. PRU à 0 (actions gratuites) : gain = valeur entière ; PRU absent (null) : exclu, jamais compté comme 0', () => {
    const f = h({ avgCost: 0, price: 5 }); assert.deepStrictEqual([E.invested(f), E.value(f)], [0, 50]);
    const u = E.unrealized({ holdings: [f] }, cv); assert.deepStrictEqual([u.gain, u.cost, u.count, u.pct], [50, 0, 1, null], '+50 € ; pourcentage non défini (coût nul), pas d\'infini');
    const n2 = h({ avgCost: null, price: 5 }); assert.strictEqual(E.invested(n2), null); assert.strictEqual(E.unrealized({ holdings: [n2] }, cv).count, 0);
    assert.strictEqual(E.invested(h({ avgCost: '', price: 5 })), null, 'chaîne vide = absent');
    assert.strictEqual(E.investedTotal({ holdings: [f] }, cv).count, 1, 'PRU nul compté dans le coût investi (0 €)');
  });
})();
