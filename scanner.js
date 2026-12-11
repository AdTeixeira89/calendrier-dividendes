/* ==================================================================
   scanner.js — SCANNER D'ACTIONS : 15 ratios calculés à partir des comptes publiés (Yahoo Finance, via le relais),
   notés en vert / jaune / rouge, puis une note de prix sur 10 (0 = prix exagéré, 10 = très bon marché).
   Module PUR (testable sous Node) : ne touche ni à l'état ni au réseau.

   Règles de fiabilité :
     - aucun chiffre inventé : un ratio dont les données manquent (ex. EBITDA ou cash libre d'une banque) est « n/d »
       et n'entre pas dans la note ; la note est recalculée sur les ratios disponibles et n'est donnée que si la couverture suffit ;
     - cours et comptes peuvent être dans deux devises (ex. ABB : cours en CHF, comptes en USD) : la conversion utilise le taux fourni
       (BCE) ; sans taux, les ratios concernés sont « n/d » ;
     - valorisation sur 12 mois glissants (TTM) quand Yahoo les fournit, sinon sur le dernier exercice ; la base est indiquée pour chaque ratio ;
     - capitalisation = cours × nombre d'actions du dernier bilan (approximation signalée) ; BPA = résultat net / nombre d'actions.
   Seuils : ceux par défaut de la maquette (non ajustés par secteur). Vert = 2 points, jaune = 1, rouge = 0 ; pondération par groupe.
   ================================================================== */
(function (root) {
  'use strict';

  const WEIGHTS = { val: 40, rent: 20, crois: 15, sol: 15, div: 10 };
  const GROUPS = [
    { key: 'val', name: 'Valorisation' }, { key: 'rent', name: 'Rentabilité' }, { key: 'crois', name: 'Croissance · 3 ans' },
    { key: 'sol', name: 'Solidité' }, { key: 'div', name: 'Dividende & cash' }
  ];
  const MIN_RATIOS = 7;          // en dessous, aucune note (couverture insuffisante)

  const num = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
  const r1 = (x) => Math.round(x * 10) / 10;
  const frN = (x, d) => (Math.abs(x) < 1e-9 ? 0 : x).toFixed(d == null ? 1 : d).replace('.', ',');
  const sgn = (x, d) => (x > 0 ? '+' : x < 0 ? '−' : '') + frN(Math.abs(x), d);
  const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const frDay = (iso) => (iso ? MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4) : '');

  /* ---------- lecture des séries ---------- */
  const lastOf = (a) => (a && a.length ? a[a.length - 1] : null);
  function ser(f, kind, ...types) {            // première série non vide parmi les types demandés
    const src = (f && f[kind]) || {};
    for (const t of types) if (src[t] && src[t].length) return src[t];
    return [];
  }
  /* Valeur la plus récente : 12 mois glissants si plus récents que le dernier exercice, sinon dernier exercice. */
  function latest(f, types, opts) {
    const a = lastOf(ser(f, 'annual', ...types)), t = lastOf(ser(f, 'ttm', ...types));
    if (t && (!a || t.d > a.d) && !(opts && opts.annualOnly)) return { v: t.v, d: t.d, ttm: true };
    return a ? { v: a.v, d: a.d, ttm: false } : null;
  }
  const basisOf = (x) => (x ? (x.ttm ? '12 mois à fin ' + frDay(x.d) : 'exercice ' + x.d.slice(0, 4)) : '');

  function cagr(points) {                       // taux de croissance annuel moyen sur les derniers exercices (jusqu'à 3 ans)
    const p = (points || []).filter((x) => x && num(x.v) !== null).slice(-4);
    if (p.length < 3) return null;
    const a = p[0].v, b = p[p.length - 1].v, years = p.length - 1;
    if (!(a > 0) || !(b > 0)) return { years, v: null, reason: a <= 0 ? 'base négative ou nulle' : 'résultat négatif' };
    return { years, v: Math.pow(b / a, 1 / years) - 1 };
  }

  /* ---------- notation d'un ratio ---------- */
  const band = (v, g, a, higher) => (higher ? (v > g ? 'g' : v >= a ? 'a' : 'r') : (v < g ? 'g' : v <= a ? 'a' : 'r'));
  const pointsOf = { g: 2, a: 1, r: 0 };

  const mk = (key, group, name, thr, v, text, s, basis) => ({ key, group, name, thr, v, text: text == null ? 'n/d' : text, s: s || null, basis: basis || '' });
  const nd = (key, group, name, thr, why) => Object.assign(mk(key, group, name, thr, null, 'n/d', null, ''), { why: why || 'donnée indisponible' });

  const THR = {
    per: 'Vert < 15 · 15–25 · > 25 rouge', evfcf: 'Vert < 15 · 15–25 · > 25 rouge', pb: 'Vert < 1 · 1–1,8 · > 1,8 rouge', evebitda: 'Vert < 10 · 10–15 · > 15 rouge',
    roe: 'Vert > 20 % · 12–20 % · < 12 % rouge', roic: 'Vert > 15 % · 10–15 % · < 10 % rouge', marge: 'Vert > 20 % · 10–20 % · < 10 % rouge',
    ca: 'Vert > 10 % · 3–10 % · < 3 % rouge', bpa: 'Vert > 12 % · 5–12 % · < 5 % rouge', fcf: 'Vert > 10 % · 0–10 % · < 0 % rouge',
    dette: 'Vert < 1 · 1–3 · > 3 rouge', conv: 'Vert > 90 % · 60–90 % · < 60 % rouge', couv: 'Vert > 8× · 3–8× · < 3× rouge',
    rend: 'Vert 2–5 % · 1–2 % ou 5–7 % · < 1 % ou > 7 % rouge', payout: 'Vert 30–60 % · 60–80 % (ou < 30 %) · > 80 % rouge (sur le cash libre)', fcfy: 'Vert > 6 % · 3–6 % · < 3 % rouge'
  };

  /* ---------- analyse complète ----------
     f : { currency, annual: { Type: [{d, v}] }, ttm: { Type: [{d, v}] } }   (séries triées par date croissante, dans la devise des comptes)
     q : { price, priceCur, divs: [{ exDate, amount }] (dans la devise du cours), fxRate(from, to) → unités de `to` pour 1 `from` (ou null), today }          */
  function analyze(f, q) {
    f = f || {}; q = q || {};
    const notes = [], price = num(q.price), pc = q.priceCur || null, fc = f.currency || pc;
    const today = q.today || new Date().toISOString().slice(0, 10);

    let rate = null;                            // 1 unité de devise du cours = rate unités de devise des comptes
    if (pc && fc && pc !== fc) { rate = typeof q.fxRate === 'function' ? num(q.fxRate(pc, fc)) : null; if (rate === null) notes.push('Taux de change ' + pc + '/' + fc + ' indisponible : les ratios qui comparent le cours aux comptes sont « n/d ».'); else notes.push('Cours en ' + pc + ', comptes en ' + fc + ' : conversion au taux du jour (BCE).'); }
    else if (pc && fc) rate = 1;

    const shares = latest(f, ['OrdinarySharesNumber'], { annualOnly: true });
    const mcFin = price !== null && shares && rate !== null ? price * rate * shares.v : null;     // capitalisation dans la devise des comptes
    if (mcFin !== null) notes.push('Capitalisation estimée = cours × ' + frN(shares.v / 1e6, 0) + ' M d\'actions (bilan ' + shares.d.slice(0, 4) + ').');

    const ni = latest(f, ['NetIncomeCommonStockholders', 'NetIncome']);
    const niA = lastOf(ser(f, 'annual', 'NetIncomeCommonStockholders', 'NetIncome'));
    const rev = lastOf(ser(f, 'annual', 'TotalRevenue', 'OperatingRevenue'));
    const ebitda = latest(f, ['NormalizedEBITDA', 'EBITDA']);
    const ebitdaA = lastOf(ser(f, 'annual', 'NormalizedEBITDA', 'EBITDA'));
    const ebit = lastOf(ser(f, 'annual', 'EBIT', 'OperatingIncome'));
    const fcf = latest(f, ['FreeCashFlow']);
    const out = [];
    /* Banque / assurance probable : ni EBITDA ni actifs courants publiés. Leurs flux de trésorerie (dépôts, prêts) ne mesurent pas un « cash libre » : les ratios FCF sont écartés. */
    const financial = !ebitdaA && !ser(f, 'annual', 'CurrentAssets').length;
    if (financial) notes.push('Établissement financier probable (ni EBITDA ni actifs courants publiés) : les ratios fondés sur le flux de trésorerie libre sont écartés, car non significatifs pour une banque ou une assurance.');

    /* ----- Valorisation ----- */
    let per = null;
    if (mcFin !== null && ni) {
      if (ni.v > 0) { per = mcFin / ni.v; out.push(mk('per', 'val', 'PER', THR.per, per, frN(per, 1) + '×', band(per, 15, 25, false), basisOf(ni))); }
      else out.push(mk('per', 'val', 'PER', THR.per, null, 'perte', 'r', basisOf(ni)));
    } else out.push(nd('per', 'val', 'PER', THR.per, mcFin === null ? 'capitalisation indisponible' : 'résultat net indisponible'));

    const epsPts = ser(f, 'annual', 'NetIncomeCommonStockholders', 'NetIncome').map((n) => {
      const s = ser(f, 'annual', 'OrdinarySharesNumber').find((x) => x.d === n.d); return s && s.v > 0 ? { d: n.d, v: n.v / s.v } : null; }).filter(Boolean);
    const gEps = cagr(epsPts);
    /* 3e ratio de valorisation : EV / FCF (le prix payé pour le cash réellement dégagé, moins manipulable que le PEG qui dépend d'une croissance estimée).
       Banque / assurance : le cash libre n'a pas de sens → cours / valeur comptable (comparé ici à 1 : on paie moins que les fonds propres, ou nettement plus). */
    const netDebt = (() => { const nd0 = lastOf(ser(f, 'annual', 'NetDebt')); if (nd0) return { v: nd0.v, d: nd0.d };
      const d = lastOf(ser(f, 'annual', 'TotalDebt')), c = lastOf(ser(f, 'annual', 'CashCashEquivalentsAndShortTermInvestments', 'CashAndCashEquivalents')); return d && c ? { v: d.v - c.v, d: d.d } : null; })();
    if (mcFin !== null && netDebt && ebitda) {
      if (ebitda.v > 0) { const ev = (mcFin + netDebt.v) / ebitda.v; out.push(mk('evebitda', 'val', 'EV / EBITDA', THR.evebitda, ev, frN(ev, 1) + '×', band(ev, 10, 15, false), 'EBITDA : ' + basisOf(ebitda))); }
      else out.push(mk('evebitda', 'val', 'EV / EBITDA', THR.evebitda, null, 'EBITDA négatif', 'r', basisOf(ebitda)));
    } else out.push(nd('evebitda', 'val', 'EV / EBITDA', THR.evebitda, !ebitda ? 'EBITDA non publié (fréquent pour les banques et assurances)' : 'dette nette ou capitalisation indisponible'));

    if (financial) {
      const bv = lastOf(ser(f, 'annual', 'StockholdersEquity', 'CommonStockEquity'));
      if (mcFin !== null && bv && bv.v > 0) { const pb = mcFin / bv.v; out.push(mk('evfcf', 'val', 'Cours / valeur comptable', THR.pb, pb, frN(pb, 2) + '×', band(pb, 1, 1.8, false), 'capitaux propres ' + bv.d.slice(0, 4))); }
      else out.push(nd('evfcf', 'val', 'Cours / valeur comptable', THR.pb, bv && bv.v <= 0 ? 'capitaux propres négatifs' : 'capitalisation ou capitaux propres indisponibles'));
    } else if (mcFin !== null && netDebt && fcf) {
      if (fcf.v > 0) { const r = (mcFin + netDebt.v) / fcf.v; out.push(mk('evfcf', 'val', 'EV / FCF', THR.evfcf, r, frN(r, 1) + '×', band(r, 15, 25, false), 'FCF : ' + basisOf(fcf))); }
      else out.push(mk('evfcf', 'val', 'EV / FCF', THR.evfcf, null, 'FCF négatif', 'r', basisOf(fcf)));
    } else out.push(nd('evfcf', 'val', 'EV / FCF', THR.evfcf, !fcf ? 'flux de trésorerie libre indisponible' : 'dette nette ou capitalisation indisponible'));

    /* ----- Rentabilité ----- */
    const eq = ser(f, 'annual', 'StockholdersEquity', 'CommonStockEquity');
    if (niA && eq.length) {
      const e = eq.slice(-2), avg = e.reduce((s, x) => s + x.v, 0) / e.length;
      if (avg > 0) { const roe = niA.v / avg; out.push(mk('roe', 'rent', 'ROE', THR.roe, roe, frN(roe * 100, 1) + ' %', band(roe * 100, 20, 12, true), 'exercice ' + niA.d.slice(0, 4) + ', capitaux propres moyens')); }
      else out.push(mk('roe', 'rent', 'ROE', THR.roe, null, 'capitaux propres négatifs', null, ''));
    } else out.push(nd('roe', 'rent', 'ROE', THR.roe));

    const ic = lastOf(ser(f, 'annual', 'InvestedCapital')), tax = lastOf(ser(f, 'annual', 'TaxRateForCalcs'));
    if (ebit && ic && ic.v > 0) {
      const t = tax && tax.v >= 0 && tax.v < 0.6 ? tax.v : 0.25, roic = ebit.v * (1 - t) / ic.v;
      out.push(mk('roic', 'rent', 'ROIC', THR.roic, roic, frN(roic * 100, 1) + ' %', band(roic * 100, 15, 10, true), 'exercice ' + ebit.d.slice(0, 4) + ', EBIT après impôt (' + frN(t * 100, 0) + ' %) ÷ capital investi'));
    } else out.push(nd('roic', 'rent', 'ROIC', THR.roic, 'capital investi non publié'));

    if (niA && rev && rev.v > 0) { const m = niA.v / rev.v; out.push(mk('marge', 'rent', 'Marge nette', THR.marge, m, frN(m * 100, 1) + ' %', band(m * 100, 20, 10, true), 'exercice ' + niA.d.slice(0, 4))); }
    else out.push(nd('marge', 'rent', 'Marge nette', THR.marge, 'chiffre d\'affaires indisponible'));

    /* ----- Croissance (3 ans) ----- */
    const growth = (key, name, pts, g0, g1, thr, base) => {
      const g = cagr(pts);
      if (!g) { out.push(nd(key, 'crois', name, thr, 'moins de 3 exercices publiés')); return; }
      if (g.v === null) { out.push(Object.assign(mk(key, 'crois', name, thr, null, 'n/s', null, ''), { why: g.reason })); return; }
      const pc2 = g.v * 100; out.push(mk(key, 'crois', name, thr, g.v, sgn(pc2, 1) + ' % / an', band(pc2, g0, g1, true), g.years + ' ans (' + base + ')'));
    };
    growth('ca', 'Croissance du CA', ser(f, 'annual', 'TotalRevenue', 'OperatingRevenue'), 10, 3, THR.ca, 'moyenne annuelle composée');
    growth('bpa', 'Croissance du BPA', epsPts, 12, 5, THR.bpa, 'résultat net ÷ nombre d\'actions');
    if (financial) out.push(nd('fcf', 'crois', 'Croissance du FCF', THR.fcf, 'flux de trésorerie non significatif pour une banque ou une assurance'));
    else growth('fcf', 'Croissance du FCF', ser(f, 'annual', 'FreeCashFlow'), 10, 0, THR.fcf, 'moyenne annuelle composée');

    /* ----- Solidité ----- */
    if (netDebt && ebitdaA) {
      if (ebitdaA.v > 0) { const r = netDebt.v / ebitdaA.v; out.push(mk('dette', 'sol', 'Dette nette / EBITDA', THR.dette, r, frN(r, 1) + '×', r < 1 ? 'g' : r <= 3 ? 'a' : 'r', 'exercice ' + netDebt.d.slice(0, 4) + (netDebt.v < 0 ? ' (trésorerie nette)' : ''))); }
      else out.push(mk('dette', 'sol', 'Dette nette / EBITDA', THR.dette, null, 'EBITDA négatif', 'r', ''));
    } else out.push(nd('dette', 'sol', 'Dette nette / EBITDA', THR.dette, !ebitdaA ? 'EBITDA non publié (fréquent pour les banques et assurances)' : 'dette nette indisponible'));

    /* Qualité des bénéfices : cash libre cumulé ÷ résultat net cumulé sur les derniers exercices communs (jusqu'à 3). Un bénéfice qui ne se transforme pas en cash est suspect. */
    if (financial) out.push(nd('conv', 'sol', 'Conversion FCF / résultat net', THR.conv, 'flux de trésorerie non significatif pour une banque ou une assurance'));
    else {
      const fa = ser(f, 'annual', 'FreeCashFlow'), na = ser(f, 'annual', 'NetIncomeCommonStockholders', 'NetIncome');
      const both = fa.filter((x) => na.some((y) => y.d === x.d)).slice(-3).map((x) => ({ d: x.d, fcf: x.v, ni: na.find((y) => y.d === x.d).v }));
      const sf = both.reduce((t, x) => t + x.fcf, 0), sn = both.reduce((t, x) => t + x.ni, 0);
      if (both.length && sn > 0) { const r = sf / sn * 100; out.push(mk('conv', 'sol', 'Conversion FCF / résultat net', THR.conv, r / 100, frN(r, 0) + ' %', band(r, 90, 60, true), both.length + ' exercice(s) cumulé(s) jusqu\'en ' + both[both.length - 1].d.slice(0, 4))); }
      else out.push(nd('conv', 'sol', 'Conversion FCF / résultat net', THR.conv, both.length ? 'résultat net cumulé nul ou négatif' : 'flux de trésorerie libre ou résultat net indisponibles'));
    }

    const ie = lastOf(ser(f, 'annual', 'InterestExpense'));
    if (ebit && ie && ie.v > 0) { const r = ebit.v / ie.v; out.push(mk('couv', 'sol', 'Couverture des intérêts', THR.couv, r, frN(r, 1) + '×', band(r, 8, 3, true), 'exercice ' + ebit.d.slice(0, 4) + ', EBIT ÷ charges d\'intérêts')); }
    else out.push(nd('couv', 'sol', 'Couverture des intérêts', THR.couv, 'charges d\'intérêts indisponibles'));

    /* ----- Dividende & cash ----- */
    if (price !== null && price > 0 && Array.isArray(q.divs)) {
      const from = new Date(Date.parse(today) - 365 * 86400000).toISOString().slice(0, 10);
      const sum = q.divs.filter((d) => d && d.exDate > from && d.exDate <= today && d.amount > 0).reduce((s, d) => s + d.amount, 0), y = sum / price * 100;
      out.push(mk('rend', 'div', 'Rendement du dividende', THR.rend, y / 100, frN(y, 1) + ' %', y >= 2 && y <= 5 ? 'g' : (y >= 1 && y < 2) || (y > 5 && y <= 7) ? 'a' : 'r', sum > 0 ? 'dividendes détachés sur 12 mois ÷ cours' : 'aucun dividende détaché sur 12 mois'));
    } else out.push(nd('rend', 'div', 'Rendement du dividende', THR.rend, 'cours ou historique de dividendes indisponible'));

    /* Distribution : dividendes versés ÷ cash libre (c'est le cash qui paie le dividende). Banque / assurance, ou FCF indisponible : repli sur le résultat net. */
    const dp = latest(f, ['CashDividendsPaid']), dpA = lastOf(ser(f, 'annual', 'CashDividendsPaid'));
    const bandP = (p) => (p >= 30 && p <= 60 ? 'g' : p < 30 || p <= 80 ? 'a' : 'r');
    const fcfT = (x) => { if (!x || !fcf) return null; if (x.ttm === fcf.ttm && x.d === fcf.d) return fcf; const a = ser(f, 'annual', 'FreeCashFlow').find((y) => y.d === x.d); return a ? { v: a.v, d: a.d, ttm: false } : null; };
    const dpUse = dp && dp.ttm && fcf && fcf.ttm && fcf.d === dp.d ? dp : (dpA ? { v: dpA.v, d: dpA.d, ttm: false } : dp);
    const fcfUse = !financial && dpUse ? fcfT(dpUse) : null;
    if (dpUse && fcfUse) {
      if (fcfUse.v > 0) { const p = Math.abs(dpUse.v) / fcfUse.v * 100; out.push(mk('payout', 'div', 'Distribution / FCF', THR.payout, p / 100, frN(p, 0) + ' %', bandP(p), 'dividendes versés ÷ flux de trésorerie libre, ' + basisOf(dpUse))); }
      else out.push(mk('payout', 'div', 'Distribution / FCF', THR.payout, null, Math.abs(dpUse.v) > 0 ? 'FCF négatif' : 'FCF négatif, pas de dividende', Math.abs(dpUse.v) > 0 ? 'r' : null, basisOf(dpUse)));
    } else {
      const niP = (() => { if (dp && dp.ttm) { const t = ser(f, 'ttm', 'NetIncomeCommonStockholders', 'NetIncome').find((x) => x.d === dp.d); if (t) return { v: t.v, d: t.d, ttm: true }; } return niA ? { v: niA.v, d: niA.d, ttm: false } : null; })();
      const dpB = dp && dp.ttm && niP && niP.ttm ? dp : (dpA ? { v: dpA.v, d: dpA.d, ttm: false } : null), niUse = dpB && !dpB.ttm && niA ? { v: niA.v, d: niA.d, ttm: false } : niP;
      if (dpB && niUse && niUse.v > 0) { const p = Math.abs(dpB.v) / niUse.v * 100; out.push(mk('payout', 'div', 'Distribution / résultat net', THR.payout.replace(' (sur le cash libre)', ''), p / 100, frN(p, 0) + ' %', bandP(p), 'dividendes versés ÷ résultat net, ' + basisOf(dpB))); }
      else out.push(nd('payout', 'div', 'Distribution / résultat net', THR.payout.replace(' (sur le cash libre)', ''), niUse && niUse.v <= 0 ? 'résultat net négatif' : 'dividendes versés indisponibles'));
    }

    if (financial) out.push(nd('fcfy', 'div', 'FCF yield', THR.fcfy, 'flux de trésorerie non significatif pour une banque ou une assurance'));
    else if (fcf && mcFin !== null && mcFin > 0) { const y = fcf.v / mcFin * 100; out.push(mk('fcfy', 'div', 'FCF yield', THR.fcfy, y / 100, frN(y, 1) + ' %', band(y, 6, 3, true), 'flux de trésorerie libre : ' + basisOf(fcf) + ' ÷ capitalisation')); }
    else out.push(nd('fcfy', 'div', 'FCF yield', THR.fcfy, 'flux de trésorerie libre ou capitalisation indisponible'));

    /* ----- note ----- */
    let total = 0, wsum = 0, avail = 0;
    const groups = GROUPS.map((g) => {
      const rs = out.filter((r) => r.group === g.key), ok = rs.filter((r) => r.s);
      const pts = ok.reduce((s, r) => s + pointsOf[r.s], 0), score = ok.length ? pts / (ok.length * 2) : null;
      if (score !== null) { total += score * WEIGHTS[g.key]; wsum += WEIGHTS[g.key]; avail += ok.length; }
      return { key: g.key, name: g.name, weight: WEIGHTS[g.key], ratios: rs, score, available: ok.length };
    });
    const valOk = groups[0].available > 0;
    let score = avail >= MIN_RATIOS && valOk && wsum > 0 ? Math.round(total / wsum * 10 * 10) / 10 : null;
    if (score === null) notes.push('Note non calculée : ' + avail + ' ratio(s) disponible(s) sur 15 (minimum ' + MIN_RATIOS + ', dont au moins un de valorisation).');
    else if (avail < 15) notes.push('Note calculée sur ' + avail + ' ratios disponibles sur 15 (les « n/d » sont exclus ; les poids des groupes restants sont rééquilibrés).');

    /* ----- deux notes : PRIX (est-ce cher ?) et QUALITÉ (est-ce une bonne entreprise, solide ?) -----
       Prix = valorisation + rendement du cash libre ; Qualité = rentabilité, croissance, solidité, dividende (poids relatifs 20/15/15/10 des groupes). Notes /10, jamais devinées : « n/d » sous 2 ou 4 ratios. */
    const pts = (rs) => rs.filter((r) => r.s).map((r) => pointsOf[r.s]);
    const priceRs = out.filter((r) => r.group === 'val' || r.key === 'fcfy'), pp = pts(priceRs);
    const priceScore = pp.length >= 2 ? Math.round(pp.reduce((x, y) => x + y, 0) / (pp.length * 2) * 100) / 10 : null;
    let qt = 0, qw = 0, qn = 0;
    ['rent', 'crois', 'sol', 'div'].forEach((k) => { const q2 = pts(out.filter((r) => r.group === k && r.key !== 'fcfy')); if (q2.length) { qt += q2.reduce((x, y) => x + y, 0) / (q2.length * 2) * WEIGHTS[k]; qw += WEIGHTS[k]; qn += q2.length; } });
    const quality = qn >= 4 && qw > 0 ? Math.round(qt / qw * 100) / 10 : null;

    /* ----- plafonds de risque : un point faible grave ne doit pas être « compensé » par la moyenne ----- */
    const caps = [], byK = {}; out.forEach((r) => { byK[r.key] = r; });
    if (byK.dette && byK.dette.v !== null && byK.dette.v > 4) caps.push({ key: 'dette', msg: 'Endettement élevé : dette nette / EBITDA de ' + frN(byK.dette.v, 1) + '× (plafond au-delà de 4×).' });
    if (byK.dette && byK.dette.v === null && byK.dette.text === 'EBITDA négatif') caps.push({ key: 'dette', msg: 'EBITDA négatif : l\'activité ne couvre pas ses charges d\'exploitation.' });
    if (byK.couv && byK.couv.v !== null && byK.couv.v < 2) caps.push({ key: 'couv', msg: 'Intérêts mal couverts : l\'EBIT ne couvre que ' + frN(byK.couv.v, 1) + '× les charges d\'intérêts (plafond sous 2×).' });
    if (!financial) { const fa = ser(f, 'annual', 'FreeCashFlow').slice(-3); if (fa.length >= 2 && fa.reduce((x, y) => x + y.v, 0) <= 0) caps.push({ key: 'fcf', msg: 'Cash libre cumulé négatif sur les ' + fa.length + ' derniers exercices : l\'entreprise consomme du cash.' }); }
    const CAP = 5;
    const rawScore = score;
    if (score !== null && caps.length && score > CAP) { score = CAP; notes.push('Note plafonnée à ' + CAP + '/10 (calculée : ' + frN(rawScore, 1) + ') : ' + caps.map((c) => c.msg).join(' ')); }
    const capQ = quality !== null && caps.length && quality > CAP ? CAP : quality;
    const counts = { g: 0, a: 0, r: 0 }; out.forEach((r) => { if (r.s) counts[r.s]++; });
    return { score, rawScore, priceScore, quality: capQ, caps, capped: score !== rawScore, verdict: score === null ? null : verdictFor(score), groups, counts, available: avail, total: out.length, notes, currencies: { price: pc, accounts: fc }, mcFin, per };
  }

  function verdictFor(s) {
    if (s >= 9) return { key: 'tres-bon-marche', t: 'Très bon marché', d: 'Le prix est nettement sous ce que les comptes justifient. Décote forte sur la plupart des ratios de valorisation.', tone: 'g' };
    if (s >= 7) return { key: 'bon-marche', t: 'Bon marché', d: 'Prix attractif par rapport aux fondamentaux : la valorisation laisse une marge, sans signal d\'alerte majeur.', tone: 'g' };
    if (s >= 5) return { key: 'juste', t: 'Prix juste', d: 'Ni décote ni prime excessive. Le prix reflète à peu près les comptes — l\'entreprise peut être bonne, elle n\'est simplement pas en solde.', tone: 'y' };
    if (s >= 3) return { key: 'cher', t: 'Cher', d: 'Le prix intègre déjà beaucoup d\'attentes. Les ratios de valorisation sont tendus par rapport aux résultats actuels.', tone: 'a' };
    return { key: 'tres-cher', t: 'Très cher — prix exagéré', d: 'Prix déconnecté des comptes actuels : valorisation en rouge sur presque toute la ligne, malgré la qualité éventuelle de l\'entreprise.', tone: 'r' };
  }

  /* Réponse brute Yahoo (fundamentals-timeseries) → { currency, annual, ttm }. Ignore les valeurs absentes ; jamais de valeur inventée. */
  function parseFundamentals(data) {
    const res = data && data.timeseries && data.timeseries.result;
    if (!Array.isArray(res)) return null;
    const out = { currency: null, annual: {}, ttm: {} };
    const cur = {};
    res.forEach((it) => {
      const type = it && it.meta && Array.isArray(it.meta.type) ? it.meta.type[0] : null;
      if (!type || !Array.isArray(it[type])) return;
      const m = /^(annual|trailing)(.+)$/.exec(type); if (!m) return;
      const pts = it[type].map((x) => (x && x.asOfDate && x.reportedValue && num(x.reportedValue.raw) !== null ? { d: x.asOfDate, v: x.reportedValue.raw, c: x.currencyCode || null } : null)).filter(Boolean).sort((a, b) => (a.d < b.d ? -1 : 1));
      if (!pts.length) return;
      (m[1] === 'annual' ? out.annual : out.ttm)[m[2]] = pts.map((p) => ({ d: p.d, v: p.v }));
      const c = lastOf(pts).c; if (c) cur[c] = (cur[c] || 0) + 1;
    });
    const cs = Object.keys(cur).sort((a, b) => cur[b] - cur[a]);
    out.currency = cs[0] || null;
    return Object.keys(out.annual).length || Object.keys(out.ttm).length ? out : null;
  }

  /* Couleur de la pastille d'une note dans le portefeuille : vert à partir de 7, jaune de 5 à 6,9, rouge en dessous de 5. */
  const tone = (score) => (score === null || score === undefined ? null : score >= 7 ? 'g' : score >= 5 ? 'a' : 'r');

  /* Synthèse d'un ensemble de positions. rows : [{ name, score (ou null si non noté), value (valeur de la position dans la devise de base, ou null) }].
     - note moyenne pondérée = Σ(note × valeur) ÷ Σ(valeurs) des positions NOTÉES et valorisées ; les autres sont exclues et listées ;
     - note moyenne simple = moyenne des notes, sans pondération ;
     - répartition selon `tone` (vert ≥ 7, jaune 5 à 6,9, rouge < 5). */
  function portfolioStats(rows) {
    rows = (rows || []).filter(Boolean);
    const rated = rows.filter((r) => num(r.score) !== null), weighted = rated.filter((r) => num(r.value) !== null && r.value > 0);
    const wsum = weighted.reduce((s, r) => s + r.value, 0);
    const counts = { g: 0, a: 0, r: 0 }; rated.forEach((r) => { counts[tone(r.score)]++; });
    return {
      total: rows.length, rated: rated.length,
      simple: rated.length ? r1(rated.reduce((s, r) => s + r.score, 0) / rated.length) : null,
      weighted: wsum > 0 ? r1(weighted.reduce((s, r) => s + r.score * r.value, 0) / wsum) : null, weightedN: weighted.length,
      counts, unrated: rows.filter((r) => num(r.score) === null).map((r) => r.name), unweighted: rated.filter((r) => !(num(r.value) !== null && r.value > 0)).map((r) => r.name)
    };
  }

  const api = { analyze, verdictFor, parseFundamentals, cagr, tone, portfolioStats, WEIGHTS, GROUPS, MIN_RATIOS };
  root.Scanner = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
