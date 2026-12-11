/* Tests du Scanner d'actions (scanner.js) : ratios, seuils, note, devises, banques, données manquantes. Lancer : node tests/scanner.test.js */
const assert = require('assert'), S = require('../scanner.js');
const Y = (d, v) => ({ d: d + '-12-31', v });
const yrs = (vals) => vals.map((v, i) => Y(String(2022 + i), v));
const base = () => ({
  currency: 'EUR',
  annual: {
    OrdinarySharesNumber: yrs([100e6, 100e6, 100e6, 100e6]), NetIncome: yrs([0.8e9, 0.9e9, 1.0e9, 1.1e9]), TotalRevenue: yrs([8e9, 9e9, 10e9, 11e9]),
    NormalizedEBITDA: yrs([1.6e9, 1.8e9, 2.0e9, 2.2e9]), EBIT: yrs([1.2e9, 1.35e9, 1.5e9, 1.65e9]), InterestExpense: yrs([0.15e9, 0.15e9, 0.15e9, 0.15e9]), NetDebt: yrs([1e9, 1e9, 1e9, 1e9]),
    StockholdersEquity: yrs([9e9, 10e9, 10e9, 11e9]), InvestedCapital: yrs([15e9, 15e9, 15e9, 15e9]), TaxRateForCalcs: yrs([0.25, 0.25, 0.25, 0.25]), CurrentAssets: yrs([5e9, 5e9, 5e9, 5e9]), CurrentLiabilities: yrs([3e9, 3e9, 3e9, 3e9]),
    FreeCashFlow: yrs([0.5e9, 0.6e9, 0.7e9, 0.8e9]), CashDividendsPaid: yrs([-0.3e9, -0.35e9, -0.4e9, -0.4e9])
  }, ttm: {}
});
const Q = (o) => Object.assign({ price: 100, priceCur: 'EUR', today: '2026-06-30', divs: [{ exDate: '2026-03-01', amount: 1.5 }, { exDate: '2025-09-01', amount: 1.5 }, { exDate: '2024-03-01', amount: 9 }], fxRate: () => null }, o || {});
const byKey = (a) => { const m = {}; a.groups.forEach((g) => g.ratios.forEach((r) => (m[r.key] = r))); return m; };
const near = (x, y, e, msg) => assert.ok(Math.abs(x - y) <= (e || 1e-6), (msg || '') + ' : ' + x + ' ≠ ' + y);

{ // cas nominal : 15 ratios, valeurs et couleurs attendues
  const a = S.analyze(base(), Q()), r = byKey(a);
  assert.strictEqual(a.total, 15); assert.strictEqual(a.available, 15);
  near(r.per.v, 10e9 / 1.1e9, 1e-6, 'PER'); assert.strictEqual(r.per.s, 'g');
  near(r.evebitda.v, 11 / 2.2, 1e-6, 'EV/EBITDA'); assert.strictEqual(r.evebitda.s, 'g');
  near(r.evfcf.v, 11 / 0.8, 1e-6, 'EV/FCF'); assert.strictEqual(r.evfcf.s, 'g'); assert.strictEqual(r.evfcf.name, 'EV / FCF');
  near(r.roe.v, 1.1 / 10.5, 1e-6, 'ROE moyen sur 2 exercices'); assert.strictEqual(r.roe.s, 'r');
  near(r.roic.v, 1.65 * 0.75 / 15, 1e-6, 'ROIC'); assert.strictEqual(r.roic.s, 'r');
  near(r.marge.v, 0.1, 1e-6); assert.strictEqual(r.marge.s, 'a', 'marge exactement 10 % : jaune (12 / 10–20 / 20)');
  near(r.ca.v, Math.pow(11 / 8, 1 / 3) - 1, 1e-6, 'CA'); assert.strictEqual(r.ca.s, 'g');
  assert.strictEqual(r.fcf.s, 'g');
  near(r.dette.v, 1 / 2.2, 1e-6); assert.strictEqual(r.dette.s, 'g');
  near(r.conv.v, 2.1 / 3.0, 1e-6, 'conversion : FCF cumulé 3 ans ÷ résultat net cumulé 3 ans'); assert.strictEqual(r.conv.s, 'a', '70 % : entre 60 et 90');
  near(r.couv.v, 11, 1e-6); assert.strictEqual(r.couv.s, 'g');
  near(r.rend.v, 0.03, 1e-6, 'rendement : seuls les dividendes des 12 derniers mois comptent'); assert.strictEqual(r.rend.s, 'g');
  near(r.payout.v, 0.4 / 0.8, 1e-6, 'distribution sur le cash libre'); assert.strictEqual(r.payout.s, 'g'); assert.strictEqual(r.payout.name, 'Distribution / FCF');
  near(r.fcfy.v, 0.08, 1e-6); assert.strictEqual(r.fcfy.s, 'g');
  assert.ok(a.score > 0 && a.score <= 10 && a.verdict); assert.strictEqual(a.counts.g + a.counts.a + a.counts.r, 15);
}
{ // note = somme pondérée des groupes (vert 2 pts, jaune 1, rouge 0), pondérations 40/20/15/15/10
  const a = S.analyze(base(), Q()), pts = { g: 2, a: 1, r: 0 };
  let tot = 0; a.groups.forEach((g) => { const p = g.ratios.reduce((s, r) => s + pts[r.s], 0); tot += p / (g.ratios.length * 2) * g.weight; });
  near(a.score, Math.round(tot / 100 * 10 * 10) / 10, 1e-9, 'note sur 10');
  assert.deepStrictEqual(a.groups.map((g) => g.weight), [40, 20, 15, 15, 10]);
}
{ // seuils : PER 25 = jaune, 25,1 = rouge ; ROE
  const f = base(); f.annual.NetIncome = yrs([0.8e9, 0.9e9, 1.0e9, 0.4e9]); // PER = 10e9/0.4e9 = 25
  assert.strictEqual(byKey(S.analyze(f, Q())).per.s, 'a');
  f.annual.NetIncome = yrs([0.8e9, 0.9e9, 1.0e9, 0.3996e9]); assert.strictEqual(byKey(S.analyze(f, Q())).per.s, 'r');
}
{ // perte : PER rouge « perte », croissance du BPA non significative, jamais de faux chiffre ; la distribution se mesure sur le cash libre
  const f = base(); f.annual.NetIncome = yrs([0.8e9, 0.9e9, 0.2e9, -0.3e9]); const r = byKey(S.analyze(f, Q()));
  assert.strictEqual(r.per.text, 'perte'); assert.strictEqual(r.per.s, 'r'); assert.strictEqual(r.bpa.s, null); assert.strictEqual(r.marge.s, 'r'); assert.strictEqual(r.payout.s, 'g'); const g3 = base(); g3.annual.NetIncome = yrs([0.8e9, -0.5e9, -0.6e9, -0.7e9]); assert.strictEqual(byKey(S.analyze(g3, Q())).conv.s, null, 'résultat net cumulé négatif : conversion non significative');
  const g2 = base(); g2.annual.FreeCashFlow = yrs([0.5e9, 0.4e9, -0.1e9, -0.2e9]); const r2 = byKey(S.analyze(g2, Q()));
  assert.strictEqual(r2.evfcf.text, 'FCF négatif'); assert.strictEqual(r2.evfcf.s, 'r'); assert.strictEqual(r2.payout.text, 'FCF négatif'); assert.strictEqual(r2.payout.s, 'r', 'dividende versé alors que le cash libre est négatif');
}
{ // 12 mois glissants plus récents : utilisés pour PER / FCF yield / payout (même base), exercice pour les autres
  const f = base(); f.ttm = { NetIncome: [{ d: '2026-03-31', v: 2e9 }], FreeCashFlow: [{ d: '2026-03-31', v: 1.2e9 }], CashDividendsPaid: [{ d: '2026-03-31', v: -0.6e9 }], NormalizedEBITDA: [{ d: '2026-03-31', v: 2.5e9 }] };
  const r = byKey(S.analyze(f, Q()));
  near(r.per.v, 5, 1e-6); assert.ok(/12 mois à fin mars 2026/.test(r.per.basis));
  near(r.fcfy.v, 0.12, 1e-6); near(r.payout.v, 0.5, 1e-6); near(r.evebitda.v, 11 / 2.5, 1e-6);
  near(r.roe.v, 1.1 / 10.5, 1e-6, 'ROE reste sur l\'exercice');
  const g = base(); g.ttm = { NetIncome: [{ d: '2025-03-31', v: 9e9 }] }; near(byKey(S.analyze(g, Q())).per.v, 10e9 / 1.1e9, 1e-6, 'un TTM plus ancien que l\'exercice est ignoré');
}
{ // devises : cours en CHF, comptes en USD (cas ABB) ; sans taux → « n/d », jamais un faux ratio
  const f = base(); f.currency = 'USD';
  let a = S.analyze(f, Q({ price: 90, priceCur: 'CHF', fxRate: (x, y) => (x === 'CHF' && y === 'USD' ? 1.2 : null) })), r = byKey(a);
  near(r.per.v, 90 * 1.2 * 100e6 / 1.1e9, 1e-6, 'PER converti'); assert.ok(a.notes.some((n) => /conversion/.test(n)));
  a = S.analyze(f, Q({ price: 90, priceCur: 'CHF' })); r = byKey(a);
  assert.strictEqual(r.per.s, null); assert.strictEqual(r.evebitda.s, null); assert.strictEqual(r.fcfy.s, null); assert.ok(a.notes.some((n) => /indisponible/.test(n)));
  assert.ok(r.marge.s && r.roe.s, 'les ratios indépendants du cours restent calculés');
  near(r.rend.v, 3 / 90, 1e-6, 'le rendement reste dans la devise du cours');
}
{ // banque : ni EBITDA ni actifs courants → ratios non significatifs écartés, note recalculée sur les ratios disponibles
  const f = base(); ['NormalizedEBITDA', 'CurrentAssets', 'CurrentLiabilities', 'InvestedCapital', 'InterestExpense', 'NetDebt'].forEach((k) => delete f.annual[k]);
  const a = S.analyze(f, Q()), r = byKey(a);
  ['evebitda', 'roic', 'dette', 'conv', 'couv', 'fcf', 'fcfy'].forEach((k) => assert.strictEqual(r[k].s, null, k + ' doit être n/d'));
  assert.ok(a.notes.some((n) => /Établissement financier/.test(n))); assert.ok(a.available >= 7 && a.available < 15); assert.ok(a.score !== null);
  assert.ok(r.dette.why && /EBITDA/.test(r.dette.why), 'raison affichée');
  near(r.evfcf.v, 10 / 11, 1e-6, 'banque : cours / valeur comptable à la place de EV/FCF'); assert.strictEqual(r.evfcf.s, 'g'); assert.strictEqual(r.evfcf.name, 'Cours / valeur comptable');
  near(r.payout.v, 0.4 / 1.1, 1e-6, 'banque : distribution sur le résultat net (pas de cash libre significatif)'); assert.strictEqual(r.payout.name, 'Distribution / résultat net');
}
{ // données insuffisantes : aucune note
  const a = S.analyze({ currency: 'EUR', annual: { NetIncome: yrs([1e9, 1e9, 1e9, 1e9]), OrdinarySharesNumber: yrs([1e8, 1e8, 1e8, 1e8]) }, ttm: {} }, Q());
  assert.strictEqual(a.score, null); assert.strictEqual(a.verdict, null); assert.ok(a.notes.some((n) => /Note non calculée/.test(n)));
  assert.strictEqual(S.analyze(null, Q()).score, null, 'aucune donnée : pas de plantage, pas de note');
}
{ // verdicts
  [[9.5, 'tres-bon-marche'], [9, 'tres-bon-marche'], [8.9, 'bon-marche'], [7, 'bon-marche'], [6.9, 'juste'], [5, 'juste'], [4.9, 'cher'], [3, 'cher'], [2.9, 'tres-cher'], [0, 'tres-cher']].forEach(([s, k]) => assert.strictEqual(S.verdictFor(s).key, k, s + ' → ' + k));
}
{ // lecture de la réponse Yahoo : valeurs absentes ignorées, devise majoritaire, tri par date
  const ts = (type, pts, cur) => ({ meta: { type: [type] }, [type]: pts.map(([d, v]) => (v === null ? null : { asOfDate: d, reportedValue: { raw: v }, currencyCode: cur || 'USD' })) });
  const f = S.parseFundamentals({ timeseries: { result: [ts('annualNetIncome', [['2025-12-31', 5], ['2024-12-31', 4], ['2023-12-31', null]]), ts('trailingFreeCashFlow', [['2026-03-31', 7]]), { meta: { type: ['annualEBITDA'] } }] } });
  assert.deepStrictEqual(f.annual.NetIncome, [{ d: '2024-12-31', v: 4 }, { d: '2025-12-31', v: 5 }]); assert.deepStrictEqual(f.ttm.FreeCashFlow, [{ d: '2026-03-31', v: 7 }]); assert.strictEqual(f.currency, 'USD'); assert.ok(!f.annual.EBITDA);
  assert.strictEqual(S.parseFundamentals({ timeseries: { result: [] } }), null); assert.strictEqual(S.parseFundamentals({}), null);
}
{ // synthèse du portefeuille : pondérée par la valeur, simple, répartition, actifs exclus signalés
  const st = S.portfolioStats([{ name: 'A', score: 8, value: 1000 }, { name: 'B', score: 4, value: 3000 }, { name: 'C', score: 6, value: 1000 }, { name: 'D', score: null, value: 5000 }, { name: 'E', score: 9, value: null }]);
  assert.strictEqual(st.total, 5); assert.strictEqual(st.rated, 4);
  near(st.weighted, Math.round((8 * 1000 + 4 * 3000 + 6 * 1000) / 5000 * 10) / 10, 1e-9, 'pondérée = Σ(note × valeur) ÷ Σ valeurs des actifs notés et valorisés'); assert.strictEqual(st.weightedN, 3);
  near(st.simple, Math.round((8 + 4 + 6 + 9) / 4 * 10) / 10, 1e-9, 'simple'); assert.deepStrictEqual(st.counts, { g: 2, a: 1, r: 1 }); assert.deepStrictEqual(st.unrated, ['D']); assert.deepStrictEqual(st.unweighted, ['E']);
  const none = S.portfolioStats([{ name: 'X', score: null, value: 10 }]); assert.strictEqual(none.weighted, null); assert.strictEqual(none.simple, null); assert.strictEqual(S.portfolioStats([]).total, 0);
  [[7, 'g'], [6.9, 'a'], [5, 'a'], [4.9, 'r'], [0, 'r'], [10, 'g']].forEach(([x, t]) => assert.strictEqual(S.tone(x), t, x + ' → ' + t)); assert.strictEqual(S.tone(null), null);
}
{ // deux notes (Prix / Qualité) et plafonds de risque
  const a = S.analyze(base(), Q());
  assert.strictEqual(a.priceScore, 10, 'prix : 4 ratios verts'); near(a.quality, 6.4, 1e-9, 'qualité : moyenne pondérée 20/15/15/10 des groupes hors valorisation'); assert.strictEqual(a.caps.length, 0); assert.strictEqual(a.capped, false);
  const cap = (mut) => { const f = base(); mut(f); return S.analyze(f, Q()); };
  let c = cap((f) => { f.annual.NetDebt = yrs([12e9, 12e9, 12e9, 12e9]); });
  assert.ok(c.caps.some((x) => x.key === 'dette'), 'dette nette / EBITDA > 4 : plafond'); assert.ok(c.score <= 5, 'note plafonnée à 5'); assert.strictEqual(c.capped, c.rawScore > 5);
  c = cap((f) => { f.annual.InterestExpense = yrs([1e9, 1e9, 1e9, 1e9]); }); assert.ok(c.caps.some((x) => x.key === 'couv'), 'couverture < 2 : plafond'); assert.ok(c.rawScore > 5); assert.strictEqual(c.score, 5); assert.ok(c.capped); assert.ok(c.notes.some((n) => /plafonnée à 5\/10 \(calculée : 7,3\)/.test(n)));
  c = cap((f) => { f.annual.FreeCashFlow = yrs([0.5e9, -0.4e9, -0.5e9, -0.6e9]); }); assert.ok(c.caps.some((x) => x.key === 'fcf'), 'cash libre cumulé négatif : plafond'); assert.ok(c.score <= 5 && c.quality <= 5);
  // une très bonne note est bien ramenée à 5 (jamais compensée par le reste)
  const g = base(); g.annual.NetDebt = yrs([12e9, 12e9, 12e9, 12e9]); g.annual.NormalizedEBITDA = yrs([2.0e9, 2.2e9, 2.4e9, 2.6e9]); const hi = S.analyze(g, Q({ price: 20 }));
  assert.ok(hi.rawScore > 5 ? hi.score === 5 && hi.capped : true, 'plafond appliqué quand la note calculée dépasse 5');
  // banque : pas de plafond fondé sur le cash libre
  const b = base(); ['NormalizedEBITDA', 'CurrentAssets', 'CurrentLiabilities', 'InvestedCapital', 'InterestExpense', 'NetDebt'].forEach((k) => delete b.annual[k]); b.annual.FreeCashFlow = yrs([-1e9, -1e9, -1e9, -1e9]);
  assert.strictEqual(S.analyze(b, Q()).caps.length, 0, 'banque : le cash libre négatif n\'est pas un signal');
}

console.log('ok   scanner : 15 ratios et seuils, note pondérée, TTM, devises (CHF/USD), banques, données manquantes (n/d), verdicts, lecture Yahoo');
