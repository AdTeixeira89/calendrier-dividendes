/* Tests de la réconciliation des positions (prompt 10) : statuts, motifs datés, opérations de rectification journalisées et réversibles,
   devises mélangées au taux historique, PRU estimé, écarts de PRU expliqués. Lancer : node tests/recon.test.js */
const assert = require('assert');
const L = require('../ledger.js');
const A = require('../audit.js');
let failed = 0;
const t = (name, fn) => { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n   ' + (e && e.stack || e).split('\n').slice(0, 3).join('\n   ')); } };
const deepFreeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
let seq = 0; const deps = () => ({ uid: () => 'u' + (++seq), today: '2026-12-15', now: '2026-12-15T10:00:00.000Z' });
const tx = (id, hid, date, type, qty, price, fees, extra) => Object.assign({ id, holdingId: hid, date, type, qty, price, fees: fees || 0, currency: 'EUR',
  amountAcct: price == null ? null : type === 'buy' ? qty * price + (fees || 0) : qty * price - (fees || 0), acctCur: 'EUR', source: 'degiro' }, extra || {});
const H = (id, o) => Object.assign({ id, name: 'Titre ' + id, isin: 'FR000000000' + id.slice(-1), currency: 'EUR', costCurrency: 'EUR', account: 'a', quantity: 0, avgCost: null }, o || {});
const base = (holdings, transactions, extra) => Object.assign({ accounts: [{ id: 'a', name: 'DEGIRO' }], holdings, archive: [], transactions, payments: [], corp: [], settings: {} }, extra || {});
const pos = (st, id, o) => A.positions(st, o).holdings.find((p) => p.id === id);
const snap = (h) => JSON.stringify([h.quantity, h.avgCost, h.costCurrency]);

/* Cas 1 : stocké 30, grand livre 50 (un achat sans montant) */
const case1 = () => base([H('h1', { quantity: 30, avgCost: 100 })], [tx('b1', 'h1', '2024-01-10', 'buy', 30, 100, 0), tx('b2', 'h1', '2024-02-10', 'buy', 20, null, 0)]);

t('cas 1 : « À réconcilier » avec les actions précises demandées (écart de quantité, achat sans montant)', () => {
  const p = pos(case1(), 'h1');
  assert.strictEqual(p.status, 'reconcile'); assert.strictEqual(p.qtyDiff, -20);
  const codes = p.needs.map((n) => n.code); assert.ok(codes.includes('qty_gap') && codes.includes('no_amount'), codes.join());
  assert.deepStrictEqual(p.needs.find((n) => n.code === 'no_amount').txIds, ['b2']);
  assert.ok(/20/.test(p.todo) && /b2|achat/i.test(p.todo), p.todo);
});

t('cas 1 : accepter exige un motif ; avec motif la position est « Acceptée » (date du jour), sans toucher quantité ni PRU, sans retomber en erreur', () => {
  const st = case1(), h = st.holdings[0], before = snap(h);
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'accept', how: 'history_incomplete', reason: '   ' }, deps()).ok, false);
  assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  const r = L.reconApply(st, 'h1', { kind: 'accept', how: 'history_incomplete', reason: 'Le relevé du courtier confirme 30 titres' }, deps()); assert.ok(r.ok, r.error);
  const p = pos(st, 'h1'); assert.strictEqual(p.status, 'accepted'); assert.strictEqual(p.accepted.date, '2026-12-15'); assert.strictEqual(p.accepted.reason, 'Le relevé du courtier confirme 30 titres');
  assert.strictEqual(snap(h), before, 'aucune correction silencieuse');
  assert.strictEqual(pos(st, 'h1').status, 'accepted', 'aux audits suivants : toujours acceptée');
  assert.strictEqual(A.positions(st).status.accepted.length, 1);
});

t('cas 1 : tout changement rouvre le dossier (opération ajoutée, quantité ou PRU modifiés)', () => {
  const mk = () => { const st = case1(); L.reconApply(st, 'h1', { kind: 'accept', how: 'history_incomplete', reason: 'ok' }, deps()); return st; };
  let st = mk(); st.transactions.push(tx('b3', 'h1', '2024-03-01', 'buy', 1, 100, 0)); let p = pos(st, 'h1'); assert.strictEqual(p.status, 'reconcile'); assert.strictEqual(p.reopened, true);
  st = mk(); st.holdings[0].quantity = 31; assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  st = mk(); st.holdings[0].avgCost = 101; assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  st = mk(); st.transactions[1].amountAcct = 2000; assert.notStrictEqual(pos(st, 'h1').status, 'accepted');
});

t('vente manquante : opération créée (journalisée, motif), la position stockée n\'est pas modifiée ; l\'écart de quantité disparaît', () => {
  const st = case1(), h = st.holdings[0], before = snap(h);
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'missing_sale', date: '2024-06-01', qty: 20, reason: '' }, deps()).ok, false, 'motif obligatoire');
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'missing_sale', date: '2027-01-01', qty: 20, reason: 'x' }, deps()).ok, false, 'date future refusée');
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'missing_sale', date: '2024-06-01', qty: 0, reason: 'x' }, deps()).ok, false, 'quantité nulle refusée');
  const r = L.reconApply(st, 'h1', { kind: 'missing_sale', date: '2024-06-01', qty: 20, reason: 'Vente non importée (relevé de juin)' }, deps()); assert.ok(r.ok, r.error);
  const sale = st.transactions.find((x) => x.id === r.txIds[0]); assert.ok(sale && sale.type === 'sell' && sale.qty === 20 && sale.recon === r.entryId && sale.source === 'reconciliation' && /juin/.test(sale.note));
  assert.strictEqual(snap(h), before);
  const p = pos(st, 'h1'); assert.strictEqual(p.ledgerQty, 30); assert.ok(!p.needs.some((n) => n.code === 'qty_gap')); assert.ok(p.needs.some((n) => n.code === 'no_amount'));
  assert.strictEqual(h.recon.history.length, 1); assert.strictEqual(h.recon.history[0].reason, 'Vente non importée (relevé de juin)');
});

t('achat sans prix : le prix ou le montant saisi une fois est mémorisé et le PRU recalculé ; annulable', () => {
  const st = case1(); L.reconApply(st, 'h1', { kind: 'missing_sale', date: '2024-06-01', qty: 20, reason: 'vente' }, deps());
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'fill_amount', txId: 'b2', reason: 'relevé' }, deps()).ok, false, 'prix ou montant requis');
  const r = L.reconApply(st, 'h1', { kind: 'fill_amount', txId: 'b2', amount: 2000, reason: 'Montant lu sur l\'avis d\'opéré' }, deps()); assert.ok(r.ok, r.error);
  const b2 = st.transactions.find((x) => x.id === 'b2'); assert.strictEqual(b2.amountAcct, 2000); assert.strictEqual(b2.manualFix, true);
  const p = pos(st, 'h1'); assert.strictEqual(p.status, 'coherent'); assert.ok(Math.abs(p.ledgerPru - 100) < 1e-9);
  assert.ok(L.reconUndo(st, 'h1', r.entryId, deps()).ok); assert.strictEqual(st.transactions.find((x) => x.id === 'b2').amountAcct, null); assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  const r2 = L.reconApply(st, 'h1', { kind: 'fill_amount', txId: 'b2', price: 100, reason: 'prix connu' }, deps()); assert.ok(r2.ok); assert.strictEqual(st.transactions.find((x) => x.id === 'b2').amountAcct, 2000, 'quantité × prix');
});

t('transfert sortant : retrait sans résultat réalisé ; transfert entrant : achat porteur de son coût ; livraison gratuite : quantité +, coût inchangé', () => {
  const st = base([H('h1', { quantity: 10, avgCost: 100 })], [tx('b1', 'h1', '2024-01-10', 'buy', 15, 100, 0)]);
  const r = L.reconApply(st, 'h1', { kind: 'transfer_out', date: '2024-05-01', qty: 5, reason: 'Transfert vers un autre courtier' }, deps()); assert.ok(r.ok, r.error);
  let p = pos(st, 'h1'); assert.strictEqual(p.ledgerQty, 10); assert.ok(Math.abs(p.ledgerPru - 100) < 1e-9); assert.strictEqual(p.status, 'coherent');
  const led = L.run(L.entriesFor(st, st.holdings[0]).entries); assert.strictEqual(led.realized, 0); assert.strictEqual(led.rows.find((x) => x.type === 'retire').realized, null);
  const g = L.reconApply(st, 'h1', { kind: 'grant', date: '2024-06-01', qty: 5, reason: 'Actions gratuites', loyalty: true }, deps()); assert.ok(g.ok);
  const tg = st.transactions.find((x) => x.id === g.txIds[0]); assert.ok(tg.freeShares && tg.corp && tg.loyalty === true && tg.amountAcct === 0);
  p = pos(st, 'h1'); assert.strictEqual(p.ledgerQty, 15); assert.ok(Math.abs(p.ledgerPru - 1000 / 15 * 1.5) < 1e-6 || p.ledgerCost === 1000, 'coût inchangé');
  const st2 = base([H('h1', { quantity: 10, avgCost: 100 })], []);
  const i = L.reconApply(st2, 'h1', { kind: 'transfer_in', date: '2024-05-01', qty: 10, price: 100, reason: 'Transfert reçu' }, deps()); assert.ok(i.ok);
  p = pos(st2, 'h1'); assert.strictEqual(p.ledgerQty, 10); assert.strictEqual(p.ledgerPru, 100); assert.strictEqual(p.status, 'coherent');
});

t('opération à exclure : ignorée par le grand livre avec motif ; annulable', () => {
  const st = base([H('h1', { quantity: 10, avgCost: 100 })], [tx('b1', 'h1', '2024-01-10', 'buy', 10, 100, 0), tx('b2', 'h1', '2024-02-10', 'buy', 7, 90, 0)]);
  assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  assert.strictEqual(L.reconApply(st, 'h1', { kind: 'exclude', txId: 'b2', reason: '' }, deps()).ok, false);
  const r = L.reconApply(st, 'h1', { kind: 'exclude', txId: 'b2', reason: 'Doublon d\'un autre fichier' }, deps()); assert.ok(r.ok);
  assert.ok(st.transactions.find((x) => x.id === 'b2').excluded.reason); const p = pos(st, 'h1'); assert.strictEqual(p.status, 'coherent'); assert.strictEqual(p.ledgerQty, 10);
  assert.ok(L.reconUndo(st, 'h1', r.entryId, deps()).ok); assert.ok(!st.transactions.find((x) => x.id === 'b2').excluded); assert.strictEqual(pos(st, 'h1').status, 'reconcile');
  assert.strictEqual(L.reconUndo(st, 'h1', r.entryId, deps()).ok, false, 'déjà annulée');
});

/* Cas 2 : devises mélangées */
const case2 = () => base([H('h2', { quantity: 200, avgCost: 10, currency: 'EUR', costCurrency: 'EUR' })], [
  tx('x1', 'h2', '2024-03-01', 'buy', 100, 80, 0, { currency: 'HKD', acctCur: 'HKD' }), tx('x2', 'h2', '2024-04-01', 'buy', 100, 10, 0)]);
const HKD = (c, d) => (c === 'EUR' ? 1 : c === 'HKD' ? 8 : null);

t('cas 2 : sans taux, une opération en autre devise rend le PRU non vérifiable (action : taux ou montant) ; aucune opération n\'est ignorée en silence', () => {
  const p = pos(case2(), 'h2'); assert.strictEqual(p.status, 'reconcile'); const n = p.needs.find((x) => x.code === 'foreign'); assert.ok(n, p.needs.map((x) => x.code).join());
});

t('cas 2 : avec les taux historiques, chaque opération est convertie à SON taux et le PRU devient vérifiable (estimé, signalé)', () => {
  const st = case2(); const p = pos(st, 'h2', { rate: HKD });
  assert.strictEqual(p.ledgerCur, 'EUR'); assert.strictEqual(p.ledgerQty, 200); assert.ok(Math.abs(p.ledgerPru - 10) < 1e-9, String(p.ledgerPru)); assert.strictEqual(p.status, 'coherent'); assert.strictEqual(p.pruFx, 'bce');
  const rate2 = (c, d) => (c === 'HKD' ? (d < '2024-03-15' ? 8 : 10) : 1); const q = pos(st, 'h2', { rate: rate2 });      // taux du jour de l'opération : 8 000 HKD / 8 = 1 000 €
  assert.ok(Math.abs(q.ledgerPru - 10) < 1e-9, 'le taux de la date de l\'opération, pas celui d\'un autre jour');
  const rate3 = (c, d) => (c === 'HKD' ? (d < '2024-03-15' ? 10 : 8) : 1); assert.ok(Math.abs(pos(st, 'h2', { rate: rate3 }).ledgerPru - 9) < 1e-9, 'à 10 HKD/€ : 800 € + 1 000 € = 1 800 € / 200');
  assert.ok(st.transactions[0].amountAcct === 8000 && st.transactions[0].acctCur === 'HKD', 'l\'opération reste dans sa devise d\'origine');
});

t('cas 2 : taux saisi sur l\'opération (prioritaire sur l\'estimation) ; devise du taux indisponible = opération signalée, pas ignorée', () => {
  const st = case2();
  assert.strictEqual(L.reconApply(st, 'h2', { kind: 'set_fx', txId: 'x1', rate: 0, reason: 'x' }, deps()).ok, false);
  assert.strictEqual(L.reconApply(st, 'h2', { kind: 'set_fx', txId: 'x1', rate: 8, reason: '' }, deps()).ok, false, 'motif obligatoire');
  const r = L.reconApply(st, 'h2', { kind: 'set_fx', txId: 'x1', rate: 8, reason: 'Taux du relevé' }, deps()); assert.ok(r.ok, r.error); assert.strictEqual(st.transactions[0].fxEUR, 8);
  const p = pos(st, 'h2', { rate: () => null }); assert.ok(Math.abs(p.ledgerPru - 10) < 1e-9); assert.strictEqual(p.pruFx, 'saisi'); assert.strictEqual(p.status, 'coherent');
  const st2 = case2(); const q = pos(st2, 'h2', { rate: (c) => (c === 'HKD' ? null : 1) }); assert.ok(q.needs.some((n) => n.code === 'foreign' && n.txIds.includes('x1')));
  assert.ok(L.reconUndo(st, 'h2', r.entryId, deps()).ok); assert.strictEqual(st.transactions[0].fxEUR, undefined);
});

t('Ledger.entriesFor sans options : comportement historique inchangé (opération en autre devise = montant ignoré)', () => {
  const st = case2(); const e = L.entriesFor(st, st.holdings[0]); assert.strictEqual(e.cur, 'HKD'); assert.strictEqual(e.entries.find((x) => x.id === 'x2').amt, null);
});

t('PRU estimé : méthode choisie (PRU déclaré) au lieu d\'une erreur permanente, affiché comme estimé', () => {
  const st = base([H('h3', { quantity: 10, avgCost: 50 })], [tx('g1', 'h3', '2024-01-10', 'buy', 10, null, 0)]);
  let p = pos(st, 'h3'); assert.strictEqual(p.status, 'reconcile'); assert.ok(p.needs.some((n) => n.code === 'no_amount'));
  assert.strictEqual(L.reconApply(st, 'h3', { kind: 'accept', how: 'pru_estimated', method: '', reason: 'PRU repris du courtier' }, deps()).ok, false, 'méthode obligatoire');
  const r = L.reconApply(st, 'h3', { kind: 'accept', how: 'pru_estimated', method: 'PRU déclaré par le courtier', reason: 'Prix d\'achat introuvable' }, deps()); assert.ok(r.ok, r.error);
  p = pos(st, 'h3'); assert.strictEqual(p.status, 'accepted'); assert.strictEqual(p.pruEstimated, true); assert.strictEqual(p.accepted.method, 'PRU déclaré par le courtier'); assert.strictEqual(st.holdings[0].avgCost, 50);
});

/* Cas 3 : position sans opérations */
const case3 = () => base([H('h4', { quantity: 20, avgCost: 50 })], []);
t('cas 3 : sans opérations → à réconcilier (ouverture à saisir ou « importée sans historique »)', () => {
  const p = pos(case3(), 'h4'); assert.strictEqual(p.status, 'reconcile'); assert.ok(p.needs.some((n) => n.code === 'no_ops')); assert.ok(/ouverture|historique/i.test(p.todo));
});
t('cas 3 : opération d\'ouverture « saisie manuelle d\'ouverture » (date, quantité, prix, frais) ; la position n\'est pas modifiée', () => {
  const st = case3(), h = st.holdings[0], before = snap(h);
  assert.strictEqual(L.reconApply(st, 'h4', { kind: 'opening', date: '2024-01-02', qty: 20, reason: '' }, deps()).ok, false, 'prix ou montant requis');
  const r = L.reconApply(st, 'h4', { kind: 'opening', date: '2024-01-02', qty: 20, price: 50, fees: 0 }, deps()); assert.ok(r.ok, r.error);
  const o = st.transactions.find((x) => x.id === r.txIds[0]); assert.ok(o.opening === true && o.manualOpening === true && /saisie manuelle d'ouverture/.test(o.note) && o.type === 'buy' && o.amountAcct === 1000);
  assert.strictEqual(snap(h), before); const p = pos(st, 'h4'); assert.strictEqual(p.status, 'coherent'); assert.strictEqual(p.ledgerQty, 20); assert.strictEqual(p.ledgerPru, 50);
  const o2 = L.reconApply(base([H('h4', { quantity: 20, avgCost: 50 })], []), 'h4', { kind: 'opening', date: '2024-01-02', qty: 20, amount: 1010, fees: 10 }, deps()); assert.ok(o2.ok);
});
t('cas 3 : « importée sans historique, PRU déclaré » : acceptée une fois pour toutes, exclue des erreurs, repérable par un filtre ; tout changement la rouvre', () => {
  const st = case3(); const r = L.reconApply(st, 'h4', { kind: 'accept', how: 'declared', reason: 'Importée sans historique, PRU déclaré' }, deps()); assert.ok(r.ok);
  const p = pos(st, 'h4'); assert.strictEqual(p.status, 'accepted'); assert.strictEqual(L.reconKind(st, st.holdings[0]), 'declared'); assert.strictEqual(A.positions(st).totals.status.reconcile, 0);
  st.holdings[0].quantity = 25; assert.strictEqual(pos(st, 'h4').status, 'reconcile'); assert.strictEqual(L.reconKind(st, st.holdings[0]), 'reopened');
});

/* Écarts de PRU mineurs */
const mkPru = (stored, buys, extra) => base([H('h5', { quantity: 10, avgCost: stored })], buys, extra);
t('écart de PRU mineur expliqué : frais non inclus → « cohérente, écart expliqué » (pas une erreur)', () => {
  const p = pos(mkPru(100, [tx('b1', 'h5', '2024-01-10', 'buy', 10, 100, 20)]), 'h5');
  assert.strictEqual(p.status, 'coherent'); assert.strictEqual(p.explained, true); assert.strictEqual(p.pruNote.cause, 'fees'); assert.ok(/frais/i.test(p.pruNote.text)); assert.ok(Math.abs(p.pruNote.pct - (-2 / 102)) < 1e-9);
});
t('écart de PRU mineur : arrondi d\'import ; livraison gratuite', () => {
  const r = pos(mkPru(100.2, [tx('b1', 'h5', '2024-01-10', 'buy', 10, 100, 0)]), 'h5'); assert.strictEqual(r.status, 'coherent'); assert.strictEqual(r.pruNote.cause, 'rounding');
  const g = pos(mkPru(80, [tx('b1', 'h5', '2024-01-10', 'buy', 8, 100, 0), tx('g1', 'h5', '2024-02-10', 'buy', 2, null, 0, { corp: true, freeShares: true, amountAcct: 0 })]), 'h5');
  assert.strictEqual(g.status, 'coherent'); assert.strictEqual(g.explained, false, 'pas d\'écart : PRU identique');
  const g2 = pos(mkPru(81, [tx('b1', 'h5', '2024-01-10', 'buy', 8, 100, 0), tx('g1', 'h5', '2024-02-10', 'buy', 2, null, 0, { corp: true, freeShares: true, amountAcct: 0 })]), 'h5');
  assert.strictEqual(g2.status, 'coherent'); assert.strictEqual(g2.pruNote.cause, 'free');
});
t('seuil de tolérance réglable : sous le seuil « cohérente, écart expliqué » ; au-dessus « à réconcilier » avec la cause probable', () => {
  const buys = [tx('b1', 'h5', '2024-01-10', 'buy', 10, 100, 40)];            // PRU grand livre 104, stocké 100 : −3,8 %
  assert.strictEqual(pos(mkPru(100, buys), 'h5').status, 'coherent');
  const p = pos(mkPru(100, buys, { settings: { margin: { pru: 0.02 } } }), 'h5'); assert.strictEqual(p.status, 'reconcile'); const n = p.needs.find((x) => x.code === 'pru_gap'); assert.ok(n && /frais/i.test(n.text), p.needs.map((x) => x.text).join('|'));
  assert.strictEqual(L.reconApply(mkPru(100, buys, { settings: { margin: { pru: 0.02 } } }), 'h5', { kind: 'accept', how: 'pru_gap', reason: 'Frais de courtage' }, deps()).ok, true);
});

/* Règles générales */
t('trois statuts seulement ; totaux cohérents avec les anciennes catégories (inchangées)', () => {
  const st = base([H('h1', { quantity: 30, avgCost: 100 }), H('h4', { quantity: 20, avgCost: 50 }), H('h6', { quantity: 10, avgCost: 100 })],
    [tx('b1', 'h1', '2024-01-10', 'buy', 30, 100, 0), tx('b2', 'h1', '2024-02-10', 'buy', 20, null, 0), tx('c1', 'h6', '2024-01-10', 'buy', 10, 100, 0)]);
  L.reconApply(st, 'h4', { kind: 'accept', how: 'declared', reason: 'Sans historique' }, deps());
  const r = A.positions(st); assert.deepStrictEqual([r.status.coherent.length, r.status.reconcile.length, r.status.accepted.length], [1, 1, 1]);
  assert.deepStrictEqual(Object.keys(r.status).sort(), ['accepted', 'coherent', 'reconcile']); assert.strictEqual(r.totals.status.reconcile, 1);
  r.holdings.forEach((p) => assert.ok(['coherent', 'reconcile', 'accepted'].includes(p.status)));
  assert.strictEqual(r.totals.positions, 3); assert.strictEqual(r.totals.divergent, 1); assert.strictEqual(r.totals.noOps, 1);
});
t('toute rectification est journalisée (date, motif, opérations créées) et réversible ; aucune ne touche quantité ni PRU stockés', () => {
  const st = case1(), h = st.holdings[0], before = snap(h), kinds = [];
  const acts = [{ kind: 'missing_sale', date: '2024-06-01', qty: 5, reason: 'a' }, { kind: 'transfer_out', date: '2024-06-02', qty: 5, reason: 'b' }, { kind: 'grant', date: '2024-06-03', qty: 1, reason: 'c' }, { kind: 'transfer_in', date: '2024-06-04', qty: 1, price: 10, reason: 'd' },
    { kind: 'exclude', txId: 'b2', reason: 'e' }, { kind: 'set_fx', txId: 'b1', rate: 1, reason: 'f' }, { kind: 'accept', how: 'declared', reason: 'g' }];
  acts.forEach((a) => { const r = L.reconApply(st, 'h1', a, deps()); assert.ok(r.ok, a.kind + ' : ' + r.error); kinds.push(r.entryId); });
  assert.strictEqual(snap(h), before); assert.strictEqual(h.recon.history.length, acts.length);
  h.recon.history.forEach((e, i) => { assert.ok(e.id && e.at && e.date === '2026-12-15' && e.reason === acts[i].reason && e.kind === acts[i].kind, JSON.stringify(e)); });
  kinds.slice().reverse().forEach((id) => assert.ok(L.reconUndo(st, 'h1', id, deps()).ok));
  assert.strictEqual(st.transactions.length, 2); assert.ok(!st.transactions.some((x) => x.excluded || x.fxEUR !== undefined)); assert.strictEqual(h.recon.accepted, null); assert.strictEqual(h.recon.history.every((e) => e.undone), true);
  assert.strictEqual(pos(st, 'h1').status, 'reconcile');
});
t('LECTURE SEULE de l\'audit : état gelé, taux fourni, aucune écriture', () => {
  const st = case2(); L.reconApply(st, 'h2', { kind: 'accept', how: 'declared', reason: 'z' }, deps()); const f = deepFreeze(JSON.parse(JSON.stringify(st)));
  const r = A.positions(f, { rate: HKD }); assert.ok(r.holdings.length === 1); assert.strictEqual(JSON.stringify(f), JSON.stringify(st));
});
t('signature : stable si rien ne change, différente dès qu\'une opération ou la position change', () => {
  const st = case1(), h = st.holdings[0], s0 = L.reconSig(st, h); assert.strictEqual(L.reconSig(st, h), s0);
  h.quantity = 31; assert.notStrictEqual(L.reconSig(st, h), s0); h.quantity = 30; assert.strictEqual(L.reconSig(st, h), s0);
  st.transactions[0].qty = 31; assert.notStrictEqual(L.reconSig(st, h), s0);
});
t('actions refusées proprement : position ou opération introuvable, action inconnue', () => {
  const st = case1(); assert.strictEqual(L.reconApply(st, 'nope', { kind: 'accept', reason: 'x' }, deps()).ok, false); assert.strictEqual(L.reconApply(st, 'h1', { kind: 'exclude', txId: 'zz', reason: 'x' }, deps()).ok, false); assert.strictEqual(L.reconApply(st, 'h1', { kind: 'bidon', reason: 'x' }, deps()).ok, false);
});

console.log(failed ? '\n' + failed + ' échec(s)' : '\nrecon : tous les tests passent'); process.exit(failed ? 1 : 0);
