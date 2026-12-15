/* ==================================================================
   dashboard.js — Accueil (tableau de bord), Répartition, Dividendes (onglets).
   ================================================================== */

const HOME_PERIODS = [[1, '1 M'], [3, '3 M'], [6, '6 M'], [12, '1 an'], [60, '5 ans'], [0, 'Tout']];
const sens = (h) => '<span class="sens">' + h + '</span>';

/* Groupes de répartition : une fonction de clé par axe d'analyse. */
const ALLOC_AXES = {
  sector: { label: 'Secteur', key: (h) => sectorFr(h.sector) || (h.type !== 'stock' ? 'ETF / Fonds' : 'Non classé') },
  country: { label: 'Pays', key: (h) => h.country || 'Non renseigné' },
  currency: { label: 'Devise', key: (h) => h.currency || '—' },
  type: { label: 'Type d\'actif', key: (h) => Engine.TYPES[h.type] || 'Action' },
  account: { label: 'Compte', key: (h) => accountName(h.account) }
};
function allocDonutCard(title, a, mask, extra) {
  if (a.items.length === 1) return '<section class="card card-pad"><h3>' + esc(title) + '</h3><div class="single-cat">Une seule catégorie : <b>' + esc(a.items[0].key) + '</b> (100 %)</div></section>';
  const items = a.items.map((x) => ({ ticker: x.key, value: x.value, count: x.count }));
  const body = a.total > 0 ? donut(items, baseCur(), mask) : '<div class="muted" style="padding:18px 0">Aucune donnée : actualisez les données de marché.</div>';
  return '<section class="card card-pad"><h3>' + esc(title) + '</h3>' + body + (extra || '') + '</section>';
}
function dataGaps(hs) {
  const noPrice = hs.filter((h) => !(h.price != null && h.price !== '' && Number(h.price) >= 0)).length, noHist = hs.filter((h) => !(h.hist && h.hist.c && h.hist.c.length)).length;
  const noSector = hs.filter((h) => !h.sector && h.type === 'stock').length, noDiv = hs.filter((h) => Engine.dividendStatus(h) === 'missing').length;
  return { noPrice, noHist, noSector, noDiv, any: noPrice + noHist + noSector + noDiv > 0 };
}


/* Bande « Performance » d'une période pour un ensemble de positions (ids = null : tout). Gain = plus-value de marché + dividendes perçus ; apports nets séparés.
   showPct : affiche aussi le pourcentage (pondéré dans le temps) UNIQUEMENT si le calcul est fiable (toutes les positions avec historique d'opérations et prix d'achat connus). */
function cvAtFor(today) { const nowYM = Engine.ymOf(today); return (a_, c_, y_) => (y_ === nowYM ? convert(a_, c_) : convertAt(a_, c_, y_)); }
function perfStripHtml(o) {
  const today = o.today, ids = o.ids, per = o.per, cvAt = cvAtFor(today), perLbl = (HOME_PERIODS.find((q) => q[0] === per) || [0, 'Tout'])[1];
  const reqFrom = per > 0 ? Engine.toISO(new Date(today.getFullYear(), today.getMonth() - per, today.getDate())) : null;
  const divAll = Dividends.realPayments(state).filter((p_) => p_.kind !== 'rompu' && (!ids || ids.has(p_.holdingId)) && (p_.payDate || p_.exDate)).map((p_) => {
    const d_ = p_.payDate || p_.exDate, a_ = Engine.amount({ gross: Number(p_.gross) || 0, net: p_.net == null ? null : Number(p_.net) }, 'net');
    return { date: d_, v: cvAt(a_.v, p_.currency || 'EUR', d_.slice(0, 7)), unverified: false, estimated: false };
  }).filter((d_) => d_.v !== null);
  const pr = Engine.periodReturn(o.hist, divAll.filter((d_) => !d_.unverified), today, { from: reqFrom });
  const WHY = { 'aucune donnée': 'pas encore d\'historique de cours (actualisez les données)', 'cours manquants à la date de fin': 'cours du jour indisponibles', 'cours manquants sur la période': 'cours historiques manquants sur la période', 'aucun investissement sur la période': 'aucun investissement sur cette période' };
  const sgn = (v_) => (Math.round(Math.abs(v_)) === 0 ? '' : v_ > 0 ? '+' : '−') + money(Math.abs(v_), 0), cl = (v_) => (Math.round(Math.abs(v_)) === 0 ? '' : v_ > 0 ? 'pos' : 'neg');
  const psrc = o.src || 'perf';
  if (!pr.ok) { Notify.set(psrc, [{ id: psrc + ':off', level: 'info', title: 'Performance non calculable', body: esc(WHY[pr.reason] || pr.reason) + '.', edit: { label: 'Actualiser les données', run: () => runFullRefresh('button') } }]); }
  if (!pr.ok) return { pr, html: '<div class="perf-strip off"><div class="ind"><span>Performance · ' + esc(perLbl) + '</span><b class="muted">—</b><small>Non calculable : ' + esc(WHY[pr.reason] || pr.reason) + '</small></div></div>' };
  const nt = [];
  nt.push('Du ' + esc(fmtDate(pr.from)) + ' au ' + esc(fmtDate(pr.to)) + ' · ' + esc(o.scope) + ' · valeur ' + sens(money(pr.V0, 0) + ' → ' + money(pr.V1, 0)));
  const pn = [];       // défauts et réserves : dans la cloche, pas dans la page
  if (pr.truncated) pn.push({ id: psrc + ':truncated', level: 'warn', title: 'Période raccourcie', body: 'Historique disponible seulement depuis le ' + esc(fmtDate(pr.from)) + ' : la période « ' + esc(perLbl) + ' » est raccourcie.', edit: { label: 'Afficher « Tout »', run: () => { view.home.period = 0; renderPage(); } } });
  if (pr.endPartial) pn.push({ id: psrc + ':endPartial', level: 'warn', title: 'Période arrêtée avant aujourd\'hui', body: 'Arrêtée au ' + esc(fmtDate(pr.to)) + ' (cours plus récents indisponibles).', edit: { label: 'Actualiser les cours', run: () => runFullRefresh('button') } });
  if (pr.retro) pn.push({ id: psrc + ':retro', level: 'warn', title: 'Historique d\'opérations incomplet', body: pr.retroNames.length + ' position(s) sans historique d\'opérations complet ou sans prix d\'achat (' + esc(pr.retroNames.slice(0, 3).join(', ')) + (pr.retroNames.length > 3 ? '…' : '') + ') : quantité actuelle supposée constante, apports inconnus.', edit: { label: 'Contrôler l\'historique', run: () => openDiagnostic() } });
  Notify.set(psrc, pn);
  const reliable = !pr.retro && !pr.truncated && !pr.endPartial && pr.pct !== null;
  const sub = o.showPct ? (reliable ? sens('<b class="' + cl(pr.pct) + '">' + fmtPct(pr.pct, 1, true) + '</b>') + ' pondéré dans le temps' : 'pourcentage non affiché (historique incomplet)') : 'gain de marché + dividendes';
  const tipMain = 'Performance de la période = plus-value de marché + dividendes perçus. Les achats et ventes (apports / retraits) ne sont jamais comptés comme gain ou perte' + (o.showPct ? ' ; le pourcentage est pondéré dans le temps (l\'effet de chaque versement est neutralisé) et n\'est affiché que si l\'historique d\'achats de toutes les positions est complet.' : '.');
  const full = '<div class="perf-strip" aria-label="Rentabilité de la période">' +
    '<div class="ind" tabindex="0" data-tip="' + esc(tipMain) + '"><span>Performance · ' + esc(perLbl) + '</span>' + sens('<b class="' + cl(pr.totalGain) + '">' + sgn(pr.totalGain) + '</b>') + '<small>' + sub + '</small></div>' +
    '<div class="ind"><span>Plus-value de marché</span>' + sens('<b class="' + cl(pr.marketGain) + '">' + sgn(pr.marketGain) + '</b>') + '<small>variation des cours</small></div>' +
    '<div class="ind"><span>Dividendes perçus</span>' + sens('<b class="' + (pr.dividends > 0 ? 'pos' : '') + '">' + (pr.dividends > 0 ? '+' : '') + money(pr.dividends, 0) + '</b>') + '<small>' + pr.dividendCount + ' versement(s) validé(s)</small></div>' +
    '<div class="ind" tabindex="0" data-tip="Argent ajouté (achats) moins argent retiré (ventes) sur la période : ce n\'est ni un gain ni une perte."><span>Apports nets</span>' + sens('<b>' + sgn(pr.netFlows) + '</b>') + '<small>' + sens(money(pr.buys, 0) + ' versés · ' + money(pr.sells, 0) + ' retirés') + '</small></div></div>' +
    '<div class="perf-line muted">' + nt.join('<br>') + '</div>';
  if (!o.compact) return { pr, html: full };
  // accueil : le graphique d'abord ; deux chiffres (gain de la période, dividendes), détails repliés
  const tipP = 'Gain de marché + dividendes sur la période (' + perLbl + '), du ' + fmtDate(pr.from) + ' au ' + fmtDate(pr.to) + '. Les achats et ventes ne sont jamais comptés comme gain ou perte.';
  const row = '<div class="perf-mini">' +
    '<div class="ind" tabindex="0" data-tip="' + esc(tipP) + '"><span>Performance · ' + esc(perLbl) + '</span>' + sens('<b class="' + cl(pr.totalGain) + '">' + sgn(pr.totalGain) + '</b>') + '</div>' +
    '<div class="ind" tabindex="0" data-tip="' + esc(pr.dividendCount + ' versement(s) validé(s) sur la période') + '"><span>Dividendes perçus</span>' + sens('<b class="' + (pr.dividends > 0 ? 'pos' : '') + '">' + (pr.dividends > 0 ? '+' : '') + money(pr.dividends, 0) + '</b>') + '</div></div>';
  return { pr, html: row, details: full };
}

/* ===============================================================
   ACCUEIL
   =============================================================== */
function renderHome(host) {
  if (!state.holdings.length && !state.transactions.length) { host.innerHTML = pageHead('Accueil', 'Votre portefeuille en un coup d\'œil') + emptyPortfolio(); wireDo(host); return; }
  const today = new Date(), mode = incomeMode(), ids = visibleIds(), y = today.getFullYear(), mask = !!state.settings.hideNumbers, todayS = todayISO();
  const nowYM = Engine.ymOf(today), cvAt = (a_, c_, y_) => (y_ === nowYM ? convert(a_, c_) : convertAt(a_, c_, y_));      // mois en cours : taux du jour (comme la valeur affichée en haut)
  const cache = {}, histFor = (m_) => cache[m_] || (cache[m_] = Engine.portfolioHistory(state, cvAt, { months: m_, today, ids }));
  const pv = Engine.portfolioValue(state, convert, ids), un = Engine.unrealized(state, convert, ids), daily = Engine.dailyChange(state, convert, ids, todayS, dailyFxOpts());
  const hist = histFor(view.home.period), hs = visibleHoldings(), cash = Engine.cashTotals(state, view.account), totalShown = pv.total + cash.included;
  const lbl = (dt, per) => fmtDate(dt, { day: 'numeric', month: 'short', year: per === 0 || per >= 12 ? '2-digit' : undefined });
  const dn = (iso_) => Math.round(Date.UTC(+iso_.slice(0, 4), +iso_.slice(5, 7) - 1, +iso_.slice(8, 10)) / 86400000), tLabel = (per) => (n_) => lbl(new Date(n_ * 86400000).toISOString().slice(0, 10), per);
  const signed = (v, d_) => (v >= 0 ? '+' : '') + money(v, d_ === undefined ? 0 : d_);

  /* --- 1. « Valeur du portefeuille » : valeur actuelle des positions détenues + 4 indicateurs --- */
  const lastPtDate = hist.points.length ? hist.points[hist.points.length - 1].date : null;
  const tipOf = (p) => {
    if (mask) return fmtDate(p.date, { day: 'numeric', month: 'long', year: 'numeric' }) + '\nMontants masqués';
    let s = fmtDate(p.date, { day: 'numeric', month: 'long', year: 'numeric' }) + '\nValeur : ' + fmtMoney(p.value, baseCur(), { d: 0 });
    if (p.cost != null && p.cost > 0) s += '\nCapital investi : ' + fmtMoney(p.cost, baseCur(), { d: 0 });
    p.parts.forEach((x) => { s += '\n· ' + String(x[0]).slice(0, 22) + ' ' + fmtMoney(x[1], baseCur(), { d: 0 }); });
    if (p.rest > 0.5) s += '\n· autres ' + fmtMoney(p.rest, baseCur(), { d: 0 });
    if (p.estimated) s += '\n≈ Estimé au dernier prix d\'opération : ' + p.estNames.slice(0, 3).join(', ') + (p.nEstimated > 3 ? '…' : '');
    if (p.partial) s += '\n⚠ Valeur partielle : cours manquants (' + p.missing.slice(0, 3).join(', ') + (p.nMissing > 3 ? '…' : '') + ')';
    if (cash.amount > 0 && p.date === lastPtDate) s += '\nLiquidités actuelles : ' + fmtMoney(cash.amount, baseCur(), { d: 0 }) + ' (' + cashScopeLabel(cash) + ')';
    return s;
  };
  const chartW = Math.max(300, Math.round((($('#page') || {}).clientWidth || 640) - 80)), chartH = chartW >= 900 ? 400 : chartW >= 600 ? 360 : 300;      // le graphique s'étend sur toute la largeur de la carte (texte lisible, sans étirement)
  const hasValue = hist.points.length > 1 && hist.points.some((p) => !p.partial && p.value > 0);
  const pts = hist.points.map((p) => ({ label: lbl(p.date, view.home.period), t: dn(p.date), value: p.value, cost: p.cost, partial: p.partial, tip: tipOf(p) }));
  const costLine = pts.length > 1 && pts.every((p) => p.cost != null && !p.partial) && hist.allTx;
  const chart = hasValue
    ? lineChart({ points: pts, cur: baseCur(), mask, title: 'Évolution de la valeur du portefeuille', costLine, tLabel: tLabel(view.home.period), w: chartW, h: chartH })
    : '<div class="empty" style="padding:28px 8px"><h3>Pas encore d\'historique de cours</h3><p>Actualisez les données de marché pour tracer l\'évolution de la valeur' + (state.transactions.length ? ' à partir de vos opérations importées' : '') + '.</p><button class="btn primary" type="button" data-do="refresh">' + icon('refresh') + 'Actualiser les données</button></div>';
  const notes = [], hn = [];
  if (hasValue) {
    if (hist.allTx && state.transactions.length) notes.push('Valeur reconstituée : <b>opérations importées × cours historiques</b>' + (costLine ? ' · pointillés ocre : capital investi' : ''));
    else if (hist.retro) hn.push({ id: 'home:retro', level: 'info', title: 'Valeur passée estimée', body: 'Cours passés × quantités <b>actuelles</b> pour ' + (hist.coverage.retro.length > 3 ? hist.coverage.retro.length + ' actifs' : esc(hist.coverage.retro.join(', '))) + ' (pas d\'historique d\'opérations complet : rétrospectif).', edit: { label: 'Contrôler l\'historique', run: () => openDiagnostic() } });
    const capd = hist.coverage.capped || [];
    if (capd.length) hn.push({ id: 'home:capped', level: 'warn', title: 'Vente supérieure aux titres connus', body: capd.slice(0, 3).map((c) => '<b>' + esc(c.name) + '</b> : vente de ' + fmtNum(c.sold) + ' titre(s) le ' + esc(fmtDate(c.date)) + ' alors que ' + fmtNum(c.held) + ' seulement sont connus').join(' · ') + (capd.length > 3 ? ' et ' + (capd.length - 3) + ' autre(s)' : '') + ' (split ou achat manquant ?). Le produit pris en compte dans la performance est <b>plafonné aux titres connus</b>, comme le résultat réalisé : le gain n\'est pas gonflé.', edit: { label: 'Contrôler l\'historique', run: () => openDiagnostic() } });
    const estd = hist.coverage.estimated || [];
    if (estd.length) notes.push('Sans cours de marché : <b>' + estd.slice(0, 4).map((x) => esc(x.name)).join(', ') + (estd.length > 4 ? ' et ' + (estd.length - 4) + ' autre(s)' : '') + '</b> valorisé(s) au <b>dernier prix de vos opérations</b> (estimation)');
    const miss = hist.coverage.missing.filter((x) => { const hh = holdingByNameAny(x.name); return !(hh && (hh.listing === 'delisted' || hh.marketOff)); });      // sociétés plus cotées : pas de cours à attendre
    if (miss.length) hn.push({ id: 'home:missHist', level: 'warn', title: 'Cours historiques indisponibles', body: 'Pour ' + miss.slice(0, 3).map((m) => esc(m.name)).join(', ') + (miss.length > 3 ? ' et ' + (miss.length - 3) + ' autre(s)' : '') + ' (' + esc(miss[0].reason) + ' dès le ' + esc(fmtDate(miss[0].first)) + ') : les portions en <b>pointillés</b> sont partielles, ces actifs n\'y sont pas valorisés. Si l\'actualisation ne suffit pas, corrigez le symbole de l\'actif.', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false }, edit: { label: 'Corriger les actifs…', run: () => openFailingHoldings(miss.map((m) => holdingByNameAny(m.name)).filter(Boolean)) } });
    const curs = new Set(state.holdings.concat(state.archive || []).map((x) => x.currency || 'EUR').concat(state.transactions.map((t) => t.acctCur || 'EUR'))); curs.delete(baseCur());
    if (curs.size && !(typeof fxHist !== 'undefined' && fxHist && Object.keys(fxHist).length)) hn.push({ id: 'home:fxHist', level: 'warn', title: 'Taux de change historiques indisponibles', body: 'Le taux actuel est utilisé pour valoriser le passé (devises : ' + esc(Array.from(curs).join(', ')) + ').', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false }, edit: { label: 'Saisir un taux…', run: () => openManualFx() } });
    if (hist.coverage.noDaily && view.home.period > 0 && view.home.period <= 6) hn.push({ id: 'home:noDaily', level: 'info', title: 'Cours quotidiens indisponibles', body: 'Mettre à jour le relais Cloudflare : le graphique affiche des points mensuels.', edit: { label: 'Paramètres', run: () => go('settings') } });
  }
  Notify.set('home', hn);
  const unitNote = un.count < pv.count ? un.count + ' / ' + pv.count + ' positions avec PRU' : un.count + ' position(s) avec PRU';
  const indCash = cash.amount > 0 ? '<div class="ind" tabindex="0" data-tip="' + esc('Liquidités : ' + cashScopeLabel(cash) + ' · ' + cashCountedLabel(cash)) + '"><span>Liquidités</span>' + sens('<b style="color:var(--chart-3)">' + money(cash.amount, 0) + '</b>') + '</div>' : '';
  const indGain = '<div class="ind" tabindex="0" data-tip="' + esc(un.count ? fmtPct(un.pct, 1, true) + ' sur ' + money(un.cost, 0) + ' investis · ' + unitNote : 'Nécessite un PRU fiable et le cours') + '"><span>Plus-value</span>' + (un.count ? sens('<b class="' + (un.gain >= 0 ? 'pos' : 'neg') + '">' + signed(un.gain) + '</b>') + '<small>' + sens(fmtPct(un.pct, 1, true)) + '</small>' : '<b>—</b>') + '</div>';
  const dayTip = daily.count ? (daily.pct === null ? '' : fmtPct(daily.pct, 2, true) + ' · ') + 'séance du ' + fmtDate(daily.prevDate ? daily.prevDate : todayS, { day: 'numeric', month: 'short' }) + ' vs clôture précédente · effet de change ' + (daily.rows.some((r) => r.fx) ? 'inclus' : 'non inclus') + (daily.missing.length ? ' · ' + daily.missing.length + ' sans clôture' : '') + (daily.noPru.length ? ' · ' + daily.noPru.length + ' sans PRU (non comptée' + (daily.noPru.length > 1 ? 's' : '') + ')' : '') + ' · toucher le titre pour le détail' : 'Données insuffisantes (clôture précédente indisponible : actualisez avec le relais à jour)';
  const indDay = '<div class="ind" data-do="daily-detail" role="button" tabindex="0" data-tip="' + esc(dayTip) + '" style="cursor:pointer"><span>Aujourd\'hui ›</span>' + (daily.count ? sens('<b class="' + (daily.amount >= 0 ? 'pos' : 'neg') + '">' + signed(daily.amount) + '</b>') + '<small>' + sens(daily.pct === null ? '' : fmtPct(daily.pct, 2, true)) + '</small>' : '<b>—</b>') + '</div>';
  /* --- Rentabilité réelle de la période choisie pour le portefeuille affiché : gain = marché + dividendes, apports neutralisés --- */
  const per = view.home.period, acctLbl = view.account === 'all' ? 'Tous les portefeuilles' : accountName(view.account);
  const perfR = perfStripHtml({ ids, per, scope: acctLbl, hist, today, showPct: false, src: 'perfHome', compact: true }), perfStrip = perfR.html + (perfR.details ? '<details class="hero-more"><summary>Détails de la période</summary>' + perfR.details + (notes.length ? '<div class="chart-note">' + notes.join('<br>') + '</div>' : '') + '</details>' : (notes.length ? '<div class="chart-note">' + notes.join('<br>') + '</div>' : ''));
  const availFrom = (() => { const ha = histFor(0); return ha && !ha.empty ? (ha.summary && ha.summary.firstTx) || (ha.points[0] && ha.points[0].date) : null; })();
  const perBtn = (q) => { const rf = q[0] > 0 ? Engine.toISO(new Date(today.getFullYear(), today.getMonth() - q[0], today.getDate())) : null; const short = !!(rf && availFrom && Date.parse(availFrom) - Date.parse(rf) > 35 * 86400000);
    return '<button type="button" data-per="' + q[0] + '" class="' + (per === q[0] ? 'on' : '') + (short ? ' dim' : '') + '"' + (short ? ' title="Historique disponible depuis le ' + esc(fmtDate(availFrom)) + ' seulement : la période est raccourcie"' : '') + '>' + q[1] + '</button>'; };

  const incompl = pv.count && pv.count < hs.length ? '<div class="hero-sub muted">' + pv.count + ' / ' + hs.length + ' position(s) valorisée(s)</div>' : (!pv.count ? '<div class="hero-sub muted">Cours non disponibles</div>' : '');
  const hero = '<section class="card card-pad hero hero-lean"><div class="hero-top"><div class="hero-main"><div class="lbl">Valeur du portefeuille</div><div class="hero-val"' + (pv.latest ? ' data-tip="' + esc('Cours du ' + fmtDate(pv.latest.slice(0, 10))) + '" tabindex="0"' : '') + '>' + sens(pv.count || cash.included > 0 ? money(totalShown, 0) : '—') + '</div>' + incompl + '</div></div>' +
    '<div class="hero-ind">' + indGain + indCash + indDay + '</div>' + cashBarHtml(pv.total, cash, true) +
    '<div class="hero-ctrl"><div class="seg" id="perSeg" role="group" aria-label="Période">' + HOME_PERIODS.map(perBtn).join('') + '</div></div>' +
    '<div class="chart-wrap">' + chart + '</div>' + perfStrip + '</section>';

  /* --- 2. « Dividendes » (raccourci) --- */
  const next = Engine.nextEvents(state, today, 120, ids), first = next[0];
  const rec = Engine.receivedBetween(state, y + '-01-01', Engine.toISO(today), mode, convert, ids);
  const yEvs = Engine.buildEvents(state, new Date(y, 0, 1), new Date(y, 11, 31), today, ids);
  const yUp = Engine.sumEvents(yEvs.filter((e) => e.status === 'forecast' || e.status === 'confirmed'), mode, convert);
  const series = Engine.monthlySeries(state, y, mode, convert, today, ids);
  const divBars = (h_, w_) => stackedBars({ w: w_, tipLabels: w_ ? MOIS_C : null, labels: w_ ? MOIS_C.map((m_) => m_.charAt(0).toUpperCase()) : MOIS_C, cur: baseCur(), title: 'Dividendes perçus et à venir', mask, h: h_, layers: [{ name: 'Perçus', color: 'var(--chart-1)', values: series.received }, { name: 'À venir', color: 'var(--chart-1)', faded: true, values: series.upcoming }, { name: 'Non enregistrés', color: 'var(--warn)', dashed: true, values: series.unrecorded }] });
  const divCard = '<section class="card card-pad" id="divCardEl"><div class="card-head"><h3>Dividendes ' + y + '</h3><button class="link-btn" type="button" data-goto="calendar">Calendrier →</button></div>' +
    '<div class="mini-kv"><div><span>Perçus</span>' + sens('<b class="pos">' + (rec.count ? money(rec.verified.total, 0) : '—') + '</b>') + (rec.netUnknown ? '<small class="sens" title="Certains versements n\'ont ni retenue ni net connus : non estimés">net partiel (' + rec.netUnknown + ' sans net connu)</small>' : '') + '</div>' +
    '<div><span>À venir</span>' + sens('<b>' + money(yUp.total, 0) + '</b>') + '</div><div><span>Prochain</span><b>' + (first ? esc(first.ticker) + '</b><small>' + esc(fmtDate(first.date, { day: 'numeric', month: 'short' })) + '</small>' : '—</b>') + '</div></div>' +
    '<div id="divChart">' + divBars(150) + '</div></section>';

  /* --- 3. « PERFORMANCES » : les 5 positions les plus rentables et les 5 plus négatives (plus-value latente / montant investi) --- */
  const perfAll = Engine.performance(state, convert, ids), ranked = perfAll.rows.filter((r) => r.pct !== null).sort((x, y2) => y2.pct - x.pct);
  const best = ranked.filter((r) => r.pct >= 0).slice(0, 5), worst = ranked.filter((r) => r.pct < 0).slice(-5).reverse();
  const prow = (r) => { const h = holdingById(r.id) || {}; return '<div class="perf-row">' + avatar(r.ticker, h.logo, 'xs', h.isin) + '<span class="nm" title="' + esc(r.name || r.ticker) + '">' + esc(r.name || r.ticker) + '</span><span class="perf-gain sens">' + (r.gain >= 0 ? '+' : '') + money(r.gain, 0) + '</span>' + sens('<b class="' + (r.pct >= 0 ? 'pos' : 'neg') + '">' + fmtPct(r.pct, 1, true) + '</b>') + '</div>'; };
  const perfCard = '<section class="card card-pad section-gap"><div class="card-head"><h3>PERFORMANCES</h3><span class="muted" style="font-size:12px">' + perfAll.count + ' position(s) avec PRU et cours</span></div>' + (perfAll.count
    ? '<div class="perf-cols"><div><h4>Les plus rentables</h4>' + (best.length ? best.map(prow).join('') : '<div class="muted" style="font-size:13px;padding:6px 0">Aucune position en plus-value.</div>') + '</div><div><h4>Les plus négatives</h4>' + (worst.length ? worst.map(prow).join('') : '<div class="muted" style="font-size:13px;padding:6px 0">Aucune position en moins-value.</div>') + '</div></div>'
    : '<div class="empty" style="padding:18px 8px"><h3>Données insuffisantes</h3><p>Renseignez le prix de revient de vos positions et actualisez les cours pour voir leurs performances.</p></div>') + '</section>';

  host.innerHTML = pageHead('Accueil', esc(marketLine()) + ' · montants en ' + esc(baseCur()), '<button class="btn icon" type="button" id="eyeBtn" aria-pressed="' + mask + '" title="' + (mask ? 'Afficher les chiffres' : 'Masquer les chiffres') + '" aria-label="' + (mask ? 'Afficher les chiffres' : 'Masquer les chiffres') + '">' + icon(mask ? 'eyeoff' : 'eye') + '</button>') +
    '<section class="ticker compact" aria-label="Prochains dividendes"><span class="tk-lbl">Prochains<br>dividendes</span>' + (next.length ? tickerHtml(next, mask) : '<span class="muted" style="font-size:13px">Aucun versement attendu dans les 4 prochains mois.</span>') + '</section>' +
    '<div class="home-body' + (mask ? ' hide-nums' : '') + '"><div class="home-top2"><div class="home-left">' + hero + '</div>' +
    '<div class="home-right"><div class="home-right-in">' + divCard + (newsOn() ? '<aside class="home-news" id="newsBox" aria-label="Actualités de vos actifs"></aside>' : '') + '</div></div></div>' + perfCard + '</div>';
  if (newsOn()) drawNews($('#newsBox', host));

  // colonne de droite (Dividendes + Actualités, l'une sous l'autre) : même hauteur que la carte « Valeur du portefeuille ». Les actualités défilent dans leur carte ;
  // sans actualités, le graphique des dividendes s'agrandit pour remplir la hauteur.
  const fitDiv = () => {
    const card_ = $('#divCardEl', host), box_ = $('#divChart', host), right_ = $('.home-right', host); if (!card_ || !box_ || !right_) return;
    const cw = Math.round(box_.clientWidth); if (cw < 120) { box_.innerHTML = divBars(150); return; }
    box_.innerHTML = divBars(120, cw);
    if (newsOn() || !window.matchMedia('(min-width:900px)').matches) return;
    let h_ = 120; for (let i = 0; i < 4; i++) { const extra = right_.clientHeight - card_.offsetHeight; if (Math.abs(extra) <= 2) break; h_ = Math.max(120, Math.min(900, h_ + extra)); box_.innerHTML = divBars(h_, cw); }
  };
  fitDiv(); if (host._fitDiv) window.removeEventListener('resize', host._fitDiv);
  let ft; host._fitDiv = () => { if (!document.body.contains(host) || !$('#divCardEl', host)) { window.removeEventListener('resize', host._fitDiv); return; } clearTimeout(ft); ft = setTimeout(fitDiv, 120); }; window.addEventListener('resize', host._fitDiv);
  const trk = $('#tickerTrack', host); if (trk) startTickerScroll(trk);
  $$('.tk-chip', host).forEach((c) => c.addEventListener('click', () => { view.divTab = 'calendar'; go('dividends'); }));
  wireDo(host);
  $('#eyeBtn', host).onclick = () => { state.settings.hideNumbers = !state.settings.hideNumbers; saveState(); renderHome(host); };
  $$('#perSeg [data-per]', host).forEach((b) => b.onclick = () => { view.home.period = Number(b.dataset.per); renderHome(host); });
  $$('[data-goto]', host).forEach((b) => b.onclick = () => { if (b.dataset.goto === 'history-fill') { view.divTab = 'history'; go('dividends'); setTimeout(runDividendHistory, 400); return; } view.divTab = b.dataset.goto; go('dividends'); });
}

/* ===============================================================
   ACTUALITÉS de VOS actifs (Yahoo Finance via le relais, gratuit) — panneau latéral de l'accueil
   Seuls les articles qui concernent réellement un titre détenu sont gardés ; cache 1 h ; rien n'est résumé ni inventé.
   =============================================================== */
const newsOn = () => state.settings.news !== false && !!state.settings.relayUrl && state.holdings.length > 0;
const newsMem = { at: 0, key: '', data: null };
function newsSymbols() {                    // les 12 positions les plus importantes (valeur, à défaut montant investi)
  return visibleHoldings().filter((h) => h.ticker && !Market.isISIN(h.ticker)).map((h) => ({ h, w: Engine.value(h) || 0 })).sort((a, b) => b.w - a.w).slice(0, 12).map((x) => x.h);
}
function newsLoad(hs) {                     // un seul chargement à la fois par jeu de titres (les rendus répétés de l'accueil partagent la même requête)
  const key = hs.map((h) => h.ticker).join(',');
  if (newsMem.pending && newsMem.pendingKey === key) return newsMem.pending;
  newsMem.pendingKey = key; newsMem.pending = newsFetch(hs, key).finally(() => { newsMem.pending = null; });
  return newsMem.pending;
}
async function newsFetch(hs, key) {
  const now = Date.now();
  if (newsMem.data && newsMem.key === key && now - newsMem.at < 3600e3) return newsMem.data;
  try { const c = JSON.parse(localStorage.getItem('dca_news') || 'null'); if (c && c.key === key && now - c.at < 3600e3) { Object.assign(newsMem, c); return c.data; } } catch (e) { /* ignoré */ }
  let items = [], none = [], err = null;
  for (const h of hs) {
    try { const r = await market.fetchNews(h.ticker); if (r.items.length) items = items.concat(r.items.map((n) => Object.assign(n, { name: h.name || h.displayTicker || h.ticker, hid: h.id }))); else none.push(h.displayTicker || h.ticker); }
    catch (e) { err = e; if (e.rate || e.fatal) break; }
  }
  if (!items.length && err) throw err;
  const seen = new Set(); items = items.sort((a, b) => (a.at < b.at ? 1 : -1)).filter((n) => !seen.has(n.link) && seen.add(n.link)).slice(0, 40);
  const data = { items, none, at: new Date().toISOString() };
  Object.assign(newsMem, { at: now, key, data }); try { localStorage.setItem('dca_news', JSON.stringify({ at: now, key, data })); } catch (e) { /* ignoré */ }
  return data;
}
/* Traductions déjà obtenues (mémoire locale : un titre n'est traduit qu'une fois). */
const trMemo = () => { try { return JSON.parse(localStorage.getItem('dca_tr') || '{}') || {}; } catch (e) { return {}; } };
async function newsTranslate(d) {
  d.trStatus = 'ok';
  if (state.settings.newsFr === false) { d.trStatus = 'off'; return; }
  const top = d.items.slice(0, 8), memo = trMemo();
  top.forEach((n) => { if (n.fr == null && memo[n.title]) n.fr = memo[n.title]; });
  let todo = top.filter((n) => !n.fr); if (!todo.length) return;
  let tr = null, relayErr = null;
  try { tr = await market.translate(todo.map((n) => n.title)); } catch (e) { relayErr = e; }          // 1. relais (Google, puis MyMemory)
  if (!tr || !tr.some(Boolean)) {                                                                        // 2. secours : MyMemory directement depuis le navigateur
    try { tr = await market.translateDirect(todo.map((n) => n.title)); } catch (e) { tr = null; }
  }
  todo.forEach((n, i) => { if (tr && tr[i]) { n.fr = tr[i]; memo[n.title] = tr[i]; } });
  if (!todo.some((n) => n.fr)) { d.trStatus = relayErr && /404|invalide/i.test(relayErr.message) ? 'oldrelay' : 'unavailable'; return; }   // rien n'est mémorisé : réessayé au prochain affichage
  try { const keys = Object.keys(memo); if (keys.length > 300) keys.slice(0, keys.length - 300).forEach((k) => { delete memo[k]; }); localStorage.setItem('dca_tr', JSON.stringify(memo)); localStorage.setItem('dca_news', JSON.stringify({ at: newsMem.at, key: newsMem.key, data: d })); } catch (e) { /* ignoré */ }
}
function newsCard(inner) { return '<section class="card card-pad news-card"><div class="card-head"><h3>Actualités</h3><span class="muted" style="font-size:12px">vos actifs · Yahoo Finance</span></div><div class="news-scroll">' + inner + '</div></section>'; }
async function drawNews(box) {
  if (!box) return;
  const hs = newsSymbols(); if (!hs.length) { box.innerHTML = newsCard('<p class="muted" style="font-size:13px">Aucun actif avec un ticker.</p>'); return; }
  box.innerHTML = newsCard('<p class="muted" style="font-size:13px">Chargement…</p>');
  try {
    const d = await newsLoad(hs); if (!document.body.contains(box)) return;
    await newsTranslate(d);                 // titres en français (facultatif ; l'original reste visible en infobulle)
    if (!document.body.contains(box)) return;
    const ago = (iso) => { const h = Math.max(0, (Date.now() - Date.parse(iso)) / 3600e3); return h < 1 ? 'il y a moins d\'1 h' : h < 24 ? 'il y a ' + Math.round(h) + ' h' : fmtDate(iso.slice(0, 10), { day: 'numeric', month: 'short' }); };
    const rows = d.items.slice(0, 8).map((n) => '<a class="news-row" href="' + esc(n.link) + '" target="_blank" rel="noopener noreferrer"><span class="news-h"><b>' + esc(n.symbol) + '</b><small class="muted">' + esc(n.publisher) + ' · ' + esc(ago(n.at)) + '</small></span><span class="news-t"' + (n.fr ? ' title="' + esc('Original : ' + n.title) + '"' : '') + '>' + esc(n.fr || n.title) + '</span></a>').join('');
    Notify.set('news', d.trStatus === 'oldrelay' ? [{ id: 'news:tr', level: 'warn', title: 'Traduction des actualités impossible', body: 'Le relais n\'est pas à jour (route /translate absente) et le service de secours ne répond pas. Titres affichés en anglais.', edit: { label: 'Paramètres', run: () => go('settings') } }]
      : d.trStatus === 'unavailable' ? [{ id: 'news:tr', level: 'info', title: 'Traduction indisponible', body: 'Service de traduction indisponible pour le moment : titres affichés en anglais.' }] : []);
    const trNote = '';
    box.innerHTML = newsCard(trNote + (rows || '<div class="muted" style="font-size:13px;padding:6px 0">Aucune actualité trouvée pour vos actifs.</div>') +
      '<p class="hint" style="margin:8px 0 0">Articles Yahoo Finance qui citent vos titres' + (state.settings.newsFr === false ? ' (titres d\'origine, souvent en anglais)' : ', titres traduits automatiquement en français (original en infobulle)') + '. Couverture surtout américaine' + (d.none.length ? ' : rien pour ' + d.none.slice(0, 6).map(esc).join(', ') + (d.none.length > 6 ? '…' : '') : '') + '. Informatif, pas un conseil.</p>');
  } catch (e) {
    if (!document.body.contains(box)) return;
    Notify.set('news', [{ id: 'news:err', level: 'warn', title: 'Actualités indisponibles', body: esc(/404|invalide/i.test(e.message) ? 'Mettez à jour le relais Cloudflare (route /news absente).' : e.message), edit: { label: 'Paramètres', run: () => go('settings') }, accept: { label: 'Réessayer', run: () => renderPage(), ack: false } }]);
    box.innerHTML = newsCard('<div class="muted" style="font-size:13px;padding:6px 0">Actualités indisponibles (voir la cloche).</div>');
  }
}

/* ===============================================================
   RÉPARTITION (diversification)
   =============================================================== */
function renderAllocation(host) {
  if (!state.holdings.length) { host.innerHTML = pageHead('Répartition', 'Diversification de votre portefeuille') + emptyPortfolio(); wireDo(host); return; }
  const ids = visibleIds(), basis = view.alloc.basis, hs = visibleHoldings();
  const BASIS = [['value', 'Valeur'], ['cost', 'Investi'], ['dividend', 'Dividendes']];
  const aSec = Engine.allocation(state, ALLOC_AXES.sector.key, basis, convert, ids, 8), aCty = Engine.allocation(state, ALLOC_AXES.country.key, basis, convert, ids, 8);
  const aCur = Engine.allocation(state, ALLOC_AXES.currency.key, basis, convert, ids, 8), aTyp = Engine.allocation(state, ALLOC_AXES.type.key, basis, convert, ids, 8);
  const aAcc = Engine.allocation(state, ALLOC_AXES.account.key, basis, convert, ids, 8), aPos = Engine.allocation(state, (h) => h.name || h.displayTicker || h.ticker, basis, convert, ids, 10);
  const top5 = aPos.all.slice(0, 5).reduce((s, x) => s + x.pct, 0), nSec = aSec.all.filter((x) => x.key !== 'Non classé').length, nCty = aCty.all.filter((x) => x.key !== 'Non renseigné' && x.key !== 'ETF multi-pays').length;
  const bars = aPos.all.slice(0, 10).map((x) => '<div class="bar-row"><span class="nm">' + esc(x.key) + '</span><span class="bar"><i style="width:' + Math.max(2, x.pct * 100).toFixed(1) + '%"></i></span><b>' + fmtPct(x.pct, 1) + '</b></div>').join('');
  let topSec; const gaps = dataGaps(hs), unsorted = hs.filter((h) => h.type === 'stock' && (!h.sector || !h.country)).length;
  const notes = [];
  if (basis === 'value' && aSec.fallback) notes.push(aSec.fallback + ' actif(s) sans cours, pondérés par leur montant investi');
  if (aSec.excluded) notes.push(aSec.excluded + ' actif(s) sans valeur, exclus');
  Notify.set('alloc', [].concat(notes.length ? [{ id: 'alloc:notes', level: 'info', title: 'Répartition : actifs particuliers', body: notes.map(esc).join(' · ') + '.' }] : [],
    (unsorted || gaps.noHist) && state.settings.relayUrl ? [{ id: 'alloc:gaps', level: 'info', title: 'Données de répartition incomplètes', body: (unsorted ? '<b>' + unsorted + '</b> action(s) sans secteur ou sans pays. ' : '') + 'Actualisez les données ou renseignez-les dans la fiche de l\'actif (secteur et pays modifiables).', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false } }] : []));
  host.innerHTML = pageHead('Répartition', 'Diversification de votre portefeuille · montants en ' + esc(baseCur()), '<div class="seg" id="basisSeg" role="group" aria-label="Pondération">' + BASIS.map((b) => '<button type="button" data-basis="' + b[0] + '" class="' + (basis === b[0] ? 'on' : '') + '">' + b[1] + '</button>').join('') + '</div><button class="btn icon" type="button" id="eyeBtn" aria-pressed="' + !!state.settings.hideNumbers + '" aria-label="Masquer les chiffres">' + icon(state.settings.hideNumbers ? 'eyeoff' : 'eye') + '</button>') +
    '<div class="' + (state.settings.hideNumbers ? 'hide-nums' : '') + '"><div class="chips-row">' +
    '<div class="card stat-chip"><span>Secteurs</span><b>' + nSec + '</b></div><div class="card stat-chip"><span>Pays</span><b>' + nCty + '</b></div><div class="card stat-chip"><span>5 premières positions</span><b>' + fmtPct(top5, 0) + '</b></div><div class="card stat-chip"><span>Plus gros secteur</span><b>' + ((topSec = aSec.all.find((x) => x.key !== 'Non classé' && x.key !== 'Autres')) ? esc(topSec.key) + ' · ' + fmtPct(topSec.pct, 0) : '—') + '</b></div></div>' +
    '<div class="grid two even">' + allocDonutCard('Par secteur', aSec, state.settings.hideNumbers) + allocDonutCard('Par pays', aCty, state.settings.hideNumbers) + '</div>' +
    '<div class="grid three section-gap">' + allocDonutCard('Par devise', aCur, state.settings.hideNumbers) + allocDonutCard('Par type d\'actif', aTyp, state.settings.hideNumbers) + allocDonutCard('Par compte', aAcc, state.settings.hideNumbers) + '</div>' +
    fxSectionHtml() +
    '<section class="card card-pad section-gap"><h3>Principales positions</h3>' + (bars || '<div class="muted">Aucune donnée.</div>') + '</section>' +
    '</div>' + scanBandHtml();
  wireDo(host);
  $$('#basisSeg [data-basis]', host).forEach((b) => b.onclick = () => { view.alloc.basis = b.dataset.basis; renderAllocation(host); }); wireFxSection(host);
  $('#eyeBtn', host).onclick = () => { state.settings.hideNumbers = !state.settings.hideNumbers; saveState(); renderAllocation(host); };
}

/* ===============================================================
   DIVIDENDES (onglets : calendrier, historique, statistiques)
   =============================================================== */
function renderDividends(host) {
  const tabs = [['calendar', 'Calendrier'], ['history', 'Historique'], ['stats', 'Statistiques']];
  if (!tabs.some((t) => t[0] === view.divTab)) view.divTab = 'calendar';
  host.innerHTML = '<div class="page-head" style="margin-bottom:12px"><div><h1>Dividendes</h1></div><div class="seg" id="dvTabs" role="tablist">' + tabs.map((t) => '<button type="button" role="tab" data-t="' + t[0] + '" class="' + (view.divTab === t[0] ? 'on' : '') + '" aria-selected="' + (view.divTab === t[0]) + '">' + t[1] + '</button>').join('') + '</div></div><div id="dvBody"></div>';
  $$('#dvTabs [data-t]', host).forEach((b) => b.onclick = () => { view.divTab = b.dataset.t; history.replaceState(null, '', '#/' + SLUG.dividends + '/' + DIV_SLUG[view.divTab]); renderDividends(host); });
  const body = $('#dvBody', host);
  ({ calendar: renderCalendar, history: renderHistory, stats: renderStats }[view.divTab])(body);
}
