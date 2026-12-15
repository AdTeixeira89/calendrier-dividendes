/* ==================================================================
   pages.js — Accueil, Mon portefeuille, Calendrier, Historique, Statistiques.
   ================================================================== */

const FREQ_LABEL = { monthly: 'Mensuelle', quarterly: 'Trimestrielle', semiannual: 'Semestrielle', annual: 'Annuelle', irregular: 'Irrégulière', none: 'Aucune' };
const freqLabel = (f) => FREQ_LABEL[f] || '—';

function pageHead(title, sub, actions) {
  if (view.page === 'dividends') return '<div class="page-head page-head-sub"><div>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '</div><div class="btn-row">' + (actions || '') + '</div></div>';   // dans les onglets Dividendes, l'onglet fait office de titre
  return '<div class="page-head"><div><h1>' + esc(title) + '</h1>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '</div><div class="btn-row">' + (actions || '') + '</div></div>';
}
function modeSeg() {
  const m = incomeMode();
  return '<div class="seg" role="group" aria-label="Revenus bruts ou nets"><button type="button" data-mode="gross" class="' + (m === 'gross' ? 'on' : '') + '">Bruts</button><button type="button" data-mode="net" class="' + (m === 'net' ? 'on' : '') + '">Nets</button></div>';
}
function wireMode(host) {
  $$('[data-mode]', host).forEach((b) => b.onclick = () => { state.settings.incomeMode = b.dataset.mode; saveState(); renderPage(); });
}
const money = (v, d) => fmtMoney(v, baseCur(), d === undefined ? {} : { d });
/* Notifications des dividendes (cloche) : net partiel, versements non convertis. */
function dividendNotices(all) {
  return [].concat(all.netUnknown ? [{ id: 'div:netPartial', level: 'info', title: 'Net partiel', body: all.netUnknown + ' versement(s) sans retenue ni net connus (brut ' + money(all.netUnknownGross) + ') : le net ne les inclut pas (jamais remplacé par le brut). Complétez la retenue dans le versement pour l\'inclure.', edit: { label: 'Saisir les retenues…', run: () => openNetPartialList() }, more: [{ label: 'Ouvrir l\'historique', run: () => { view.divTab = 'history'; go('dividends'); } }] }] : [],
    all.unconverted ? [{ id: 'div:unconverted', level: 'warn', title: 'Versements non convertis', body: all.unconverted + ' versement(s) en devise sans taux de change : non comptés dans les totaux. Actualiser ne suffit pas toujours : vous pouvez saisir le taux vous-même.', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false }, edit: { label: 'Saisir le taux…', run: () => openManualFx() } }] : []);
}
function migrationNotices(mig) {
  return mig && !mig.empty ? [{ id: 'div:migration', level: 'warn', title: 'Mise à jour des dividendes disponible', body: (mig.estimates.length ? mig.estimates.length + ' estimation(s) sont encore mélangées aux versements (elles ne sont déjà plus comptées dans le « perçu »)' : '') + (mig.items.length ? (mig.estimates.length ? ' et ' : '') + mig.items.length + ' correction(s) de rattachement / de brut sont proposées' : '') + '. Rien n\'est supprimé ; annulable.', accept: { label: 'Voir et appliquer', run: () => openDividendMigration(), ack: false } }] : [];
}
/* Notifications calculées hors du rendu d'une page (au démarrage et après chaque affichage) : la cloche est complète dès l'ouverture. */
function collectGlobalNotices() {
  try {
    const lm = state.meta.lastMarketUpdate, age = lm ? (Date.now() - lm) / 3600e3 : null;
    Notify.set('stale', state.settings.relayUrl && state.holdings.length && (age === null || age > 36) ? [{ id: 'market:stale', level: 'warn', title: 'Données de marché anciennes', body: (age === null ? 'Aucune actualisation enregistrée.' : 'Dernière actualisation il y a ' + Math.round(age / 24 * 10) / 10 + ' jour(s).') + ' Les dividendes détachés récemment n\'apparaissent qu\'après une actualisation.', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false } }] : []);
    updateMarketNotices();
    Notify.set('poscomplete', positionNotices());
    Notify.set('dca', dcaNotices()); Notify.set('attrib', attribNotices()); Notify.set('pxsus', priceSuspectNotices()); Notify.set('reapp', reappearedNotices());
    Notify.set('divcont', continuityNotices());
    Notify.set('divmig', migrationNotices(Dividends.planMigration(state)));
    Notify.set('divkpi2', dividendNotices(Dividends.summary(state, { to: Engine.toISO(new Date()), ids: visibleIds(), convert })));
    diagBannerHtml();
  } catch (e) { console.error(e); }
}
/* Taux de change manquant : signalé dans la cloche (une notification par source), plus de bandeau dans la page. */
function missingNote(arr, src) {
  const id = 'fx:' + (src || 'x');
  Notify.set(id, arr && arr.length ? [{ id, level: 'warn', title: 'Taux de change indisponible', body: 'Pour ' + arr.map(esc).join(', ') + ' : ces montants ne sont pas inclus dans les totaux convertis.', accept: { label: 'Actualiser', run: () => runFullRefresh('button'), ack: false }, edit: { label: 'Saisir le taux…', run: () => openManualFx(arr.slice()) } }] : []);
  return '';
}
function emptyPortfolio() {
  return '<div class="card empty"><h3>Bienvenue — commencez par ajouter vos actifs</h3><p>Importez un relevé de votre courtier (CSV / Excel) ou ajoutez un actif à la main.<br>Les prévisions de dividendes se calculent automatiquement.</p>' +
    '<div class="btn-row" style="justify-content:center"><button class="btn primary" type="button" data-do="add">' + icon('plus') + 'Ajouter un actif</button><button class="btn" type="button" data-do="import">' + icon('upload') + 'Importer un relevé</button></div></div>';
}
function wireDo(host) {
  $$('[data-do]', host).forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.do;
    if (a === 'add') openHoldingModal(null);
    else if (a === 'import' || a === 'import-tx' || a === 'import-degiro') openImport();
    else if (a === 'new-account') openNewAccountModal();
    else if (a === 'check-history') openDiagnostic();
    else if (a === 'export-csv') openCsvExport();
    else if (a === 'refresh') refreshMarket(visibleHoldings());
    else if (a === 'daily-detail') openDailyDetail();
    else if (a === 'add-payment') openPaymentModal(null);
    else if (a === 'add-rompu') openRompuModal(null);
    else if (a === 'settings') go('settings');
    else if (a === 'div-history') runDividendHistory();
    else if (a === 'div-analyze') runDividendAnalysis({ ids: visibleIds() });
    else if (a === 'div-migrate') openDividendMigration();
  }));
}
function holdingById(id) { return state.holdings.find((h) => h.id === id); }
function marketLine() {
  const t = state.meta.lastMarketUpdate;
  return t ? 'Données de marché mises à jour le ' + fmtDateTime(t) : 'Données de marché : jamais actualisées';
}

/* ===============================================================
   ACCUEIL
   =============================================================== */
let tickerRaf = null;
/* Défilement continu en boucle (le contenu est dupliqué) ; la main reprend à tout moment : toucher, molette,
   survol ou clavier mettent l'animation en pause quelques secondes. Respecte « réduire les animations ». */
function startTickerScroll(track) {
  cancelAnimationFrame(tickerRaf);
  if (!track || !track.children.length) return;
  const kids = Array.from(track.children);
  if (track.scrollWidth > track.clientWidth + 10) {
    kids.forEach((k) => { const c = k.cloneNode(true); c.setAttribute('aria-hidden', 'true'); c.tabIndex = -1; track.appendChild(c); });
    track.dataset.loop = '1';
  }
  if (track.dataset.loop !== '1') return;
  const loopW = track.children[kids.length].offsetLeft - track.children[0].offsetLeft;
  track.addEventListener('scroll', () => { if (track.scrollLeft < 1) track.scrollLeft += loopW; else if (track.scrollLeft >= loopW + 1) track.scrollLeft -= loopW; }, { passive: true });
  if (!state.settings.tickerAuto || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  let pausedUntil = 0, pos = track.scrollLeft;
  const pause = () => { pausedUntil = Date.now() + 4000; };
  ['pointerdown', 'touchstart', 'wheel', 'mouseenter', 'focusin'].forEach((e) => track.addEventListener(e, pause, { passive: true }));
  const step = () => {
    if (!track.isConnected) return;
    if (Date.now() < pausedUntil) pos = track.scrollLeft;
    else { pos += 0.55; if (pos >= loopW) pos -= loopW; track.scrollLeft = pos; }
    tickerRaf = requestAnimationFrame(step);
  };
  tickerRaf = requestAnimationFrame(step);
}

/* Pastilles d'une ligne : logo, ticker, total estimé, date (≈ = estimé). Détail au survol (souris) ou au toucher. */
function tickerHtml(next, mask) {
  const mode = incomeMode();
  if (!next.length) return '<div class="card card-pad muted">Aucun versement attendu dans les 4 prochains mois. Vérifiez que vos actifs ont des données de dividende.</div>';
  return '<div class="ticker-track" id="tickerTrack" role="list" aria-label="Prochains versements, défilement horizontal">' + next.slice(0, 30).map((e, i) => {
    const a = Engine.amount(e, mode);
    const tip = [e.name || e.ticker, mask ? 'Montants masqués' : fmtNum(e.qty) + ' titre(s) × ' + fmtMoney(e.perShare, e.currency, { d: 3 }) + ' = ' + fmtMoney(a.v, e.currency) + (a.fallback ? ' (brut)' : ''), fmtDate(e.date) + ' · ' + kindLabel(e.dateKind, e.status), STATUS_LABEL[e.status]].join('\n');
    return '<button type="button" role="listitem" class="tk-chip ' + e.status + '" data-i="' + i + '" data-tip="' + esc(tip) + '" data-tip-hover>' + avatar(e.ticker, e.logo, 'xs', e.isin) + '<b>' + esc(e.ticker) + '</b><span class="tk-amt">' + fmtMoney(a.v, e.currency) + (e.status === 'forecast' ? ' ≈' : '') + '</span><span class="tk-d">' + esc(fmtDate(e.date, { day: 'numeric', month: 'short' })) + '</span></button>';
  }).join('') + '</div>';
}

const kpiCard = (label, val, sub, cls) => '<div class="card kpi"><div class="lbl">' + label + '</div><div class="val ' + (cls || '') + '">' + val + '</div><div class="sub">' + (sub || '') + '</div></div>';

/* Indicateurs de dividendes (onglet Dividendes → Statistiques) */
function dividendKpisHtml() {
  const today = new Date(), mode = incomeMode(), ids = visibleIds(), y = today.getFullYear();
  const next = Engine.nextEvents(state, today, 120, ids);
  const run = Engine.runRate(state, mode, convert, ids);
  const rec = Engine.receivedBetween(state, y + '-01-01', Engine.toISO(today), mode, convert, ids);
  const mEvs = Engine.buildEvents(state, new Date(y, today.getMonth(), 1), new Date(y, today.getMonth() + 1, 0), today, ids).filter((e) => e.status !== 'unrecorded');
  const mSum = Engine.sumEvents(mEvs, mode, convert);
  const mReceived = mEvs.filter((e) => e.status === 'received').length;
  const yoc = Engine.yieldOnCost(state, convert, ids);
  const yo = Engine.yoy(state, today, mode, convert, ids);
  // Réconciliation : le « annuel estimé » est un rythme sur 12 mois ; ici, le total de l'année civile en cours.
  const yEvs = Engine.buildEvents(state, new Date(y, 0, 1), new Date(y, 11, 31), today, ids);
  const yRec = Engine.sumEvents(yEvs.filter((e) => e.status === 'received'), mode, convert);
  const yUp = Engine.sumEvents(yEvs.filter((e) => e.status === 'forecast' || e.status === 'confirmed'), mode, convert);
  const sm = rec.summary, all = Dividends.summary(state, { to: Engine.toISO(today), ids, convert }), firstPay = all.items.length ? all.items[all.items.length - 1].date : null;     // perçu = versements réels uniquement
  const partial = () => '';       // net partiel, versements non convertis : signalés dans la cloche
  Notify.set('divkpi2', dividendNotices(all));
  const hs = visibleHoldings();
  const payers = hs.filter((h) => Engine.isPayer(h)).length;
  const missing = hs.filter((h) => Engine.dividendStatus(h) === 'missing');
  const first = next[0];
  const fa = first ? Engine.amount(first, mode) : null;
  const allMissing = Array.from(new Set([].concat(run.missing, mSum.missing)));
  const netNote = mode === 'net' && (run.fallbacks || mSum.fallbacks) ? 'Net inconnu pour ' + (run.fallbacks) + ' actif(s) : brut utilisé' : '';

  const kpi = kpiCard;
  const kpis = [
    kpi('Prévision : dividendes annuels', money(run.total), 'Rythme sur 12 mois à dividendes actuels (<b>prévision</b>, jamais ajoutée au perçu)<br>Année ' + y + ' : ' + money(yRec.total) + ' perçus + ' + money(yUp.total) + ' à venir' + (netNote ? '<br>' + netNote : ''), 'income'),
    kpi('Dividendes nets perçus depuis le 1er janvier', sm.count ? money(sm.net) : '—', sm.count ? 'Brut ' + money(sm.gross) + ' · retenues ' + money(sm.tax) + (sm.taxUnknown ? '*' : '') + '<br>' + sm.count + ' versement(s) réel(s) (relevés, CSV, saisie)' + partial(sm) + '' : 'Aucun versement réel enregistré (importez un relevé)', sm.count ? 'income' : ''),
    kpi('Dividendes bruts perçus', sm.count ? money(sm.gross) : '—', 'Avant retenues, depuis le 1er janvier', sm.count ? 'income' : ''),
    kpi('Retenues fiscales', sm.count ? money(sm.tax) : '—', sm.count ? 'Retenues connues depuis le 1er janvier' + (sm.taxUnknown ? ' (' + sm.taxUnknown + ' sans retenue connue)' : '') : 'Aucune donnée'),
    kpi('Total net perçu depuis le début', all.count ? money(all.net) : '—', all.count ? 'Brut ' + money(all.gross) + ' · retenues ' + money(all.tax) + '<br>' + all.count + ' versement(s)' + (firstPay ? ' depuis le ' + esc(fmtDate(firstPay, { day: 'numeric', month: 'short', year: 'numeric' })) : '') + partial(all) : 'Aucun versement réel enregistré', all.count ? 'income' : ''),
    (all.rompu && all.rompu.count ? kpi('Indemnisation des rompus', '+' + money(all.rompu.gross), 'Revenu lié aux opérations sur titres, <b>hors dividendes</b> et hors actions gratuites · ' + all.rompu.count + ' versement(s) depuis le début') : '') +
    kpi('Prévision pour ' + MOIS[today.getMonth()].toLowerCase(), money(mSum.total), mEvs.length ? mReceived + ' reçu(s) sur ' + mEvs.length + ' versement(s)' : 'Aucun versement attendu ce mois-ci', 'income'),
    kpi('Prochain dividende', first ? (convert(fa.v, first.currency) === null ? fmtMoney(fa.v, first.currency) : money(convert(fa.v, first.currency))) : '—', first ? esc(first.name || first.ticker) + ' · ' + esc(fmtDate(first.date, { day: 'numeric', month: 'short' })) + '<br>' + esc(kindLabel(first.dateKind, first.status, first)) : 'Aucun dans les 4 mois', first ? 'income' : ''),
    kpi('Rendement sur coût', yoc.rate === null ? '—' : fmtPct(yoc.rate, 2), yoc.rate === null ? 'Renseignez le prix de revient de vos actifs' : 'Calculé sur ' + yoc.withCost + ' / ' + yoc.payers + ' actif(s) avec prix de revient'),
    kpi('Actifs détenus', String(hs.length), payers + ' versent un dividende' + (missing.length ? ' · ' + missing.length + ' sans données' : '')),
    kpi('Évolution vs année précédente', yo.hasPrev ? fmtPct(yo.pct, 1, true) : '—', yo.hasPrev ? 'Revenus reçus depuis le 1er janvier, comparés à la même période de ' + (y - 1) + '' : 'Données insuffisantes (historique ' + (y - 1) + ' absent)', yo.hasPrev && yo.pct >= 0 ? 'income' : '')
  ].join('');

  return '<div class="grid kpis">' + kpis + '</div>' + missingNote(allMissing, 'divkpi');
}

/* ===============================================================
   MON PORTEFEUILLE
   =============================================================== */
function nextByHolding() {
  const m = {}, today = new Date();
  Engine.nextEvents(state, today, 400, null).forEach((e) => { if (!m[e.holdingId]) m[e.holdingId] = e; });
  return m;
}
/* +/- value d'une ligne (devise de base) ; null si le cours ou le prix de revient manque. */
function gainOf(h) {
  const v = Engine.value(h), i = Engine.invested(h); if (v === null || i === null) return null;
  const cv = convert(v, h.currency), ci = convert(i, Engine.costCur(h)); return cv === null || ci === null ? null : cv - ci;
}
function gainPct(h) {
  const v = Engine.value(h), i = Engine.invested(h); if (v === null || i === null) return null;
  const cv = convert(v, h.currency), ci = convert(i, Engine.costCur(h)); return cv === null || !ci ? null : (cv - ci) / ci;
}
function portfolioColumns(nextMap, wMap, names) {
  const cur = (h, v, d) => v === null || v === undefined ? '—' : fmtMoney(v, h.currency, d === undefined ? {} : { d });
  return [
    { key: 'asset', label: 'Actif', essential: true, sort: (h) => (h.name || h.displayTicker || h.ticker || '').toLowerCase(),
      // logo / initiales seuls (plus de place pour les chiffres) ; le nom reste en infobulle et pour les lecteurs d'écran. Section « À classer » : nom visible.
      html: (h) => { const nm = h.name || h.displayTicker || h.ticker, tk = h.displayTicker || h.ticker; return '<button class="asset' + (names ? '' : ' asset-only') + '" type="button" data-open="' + esc(h.id) + '" title="' + esc(nm + (tk && tk !== nm ? ' · ' + tk : '')) + '">' + avatar(tk, h.logo, '', h.isin) +
        (names ? '<span><span class="nm">' + esc(nm) + '</span><span class="tkr">' + esc(tk) + '</span></span>' : '<span class="sr">' + esc(nm) + '</span>') + '</button>'; } },
    { key: 'account', label: 'Compte', sort: (h) => accountName(h.account), html: (h) => esc(accountName(h.account)) },
    { key: 'type', label: 'Type', sort: (h) => h.type, html: (h) => esc(Engine.TYPES[h.type] || 'Action') },
    { key: 'qty', label: 'Quantité', essential: true, align: 'r', sort: (h) => h.quantity, html: (h) => fmtNum(h.quantity) },
    { key: 'cost', label: 'Prix de revient', align: 'r', sort: (h) => h.avgCost, html: (h) => h.avgCost == null ? '—' : fmtMoney(h.avgCost, Engine.costCur(h)) },
    { key: 'invested', label: 'Investi', essential: true, align: 'r', sort: (h) => Engine.invested(h), html: (h) => Engine.invested(h) == null ? '—' : fmtMoney(Engine.invested(h), Engine.costCur(h)) },
    { key: 'price', label: 'Cours', align: 'r', sort: (h) => h.price, html: (h) => h.price != null && h.price !== '' && Number(h.price) >= 0 ? '<span title="' + esc(h.priceAt ? 'Cours du ' + fmtDate(h.priceAt.slice(0, 10)) : '') + '">' + fmtMoney(h.price, h.currency) + '</span>' : '—' },
    { key: 'value', label: 'Valeur', essential: true, align: 'r', sort: (h) => { const v = Engine.value(h); return v === null ? null : convert(v, h.currency); }, html: (h) => cur(h, Engine.value(h)) },
    // Note de prix /10 du Scanner (scannerui.js) : pastille verte ≥ 7, jaune 5 à 6,9, rouge < 5 ; « — » + bouton Analyser si l'actif n'a pas encore été analysé
    { key: 'score', label: 'Note /10', essential: true, align: 'r', sort: (h) => { const r = scanHoldingScore(h); return r ? r.score : null; }, html: (h) => scanCellHtml(h) },
    { key: 'weight', label: 'Poids', align: 'r', sort: (h) => (wMap[h.id] === undefined ? null : wMap[h.id]), html: (h) => wMap[h.id] > 0 ? fmtPct(wMap[h.id], 1) : '—' },
    { key: 'gain', label: '+/- value', align: 'r', sort: (h) => gainOf(h), html: (h) => { const g = gainOf(h); return g === null ? '—' : '<span class="' + (g >= 0 ? 'pos' : 'neg') + '">' + (g >= 0 ? '+' : '') + fmtMoney(g, baseCur()) + '</span>'; } },
    { key: 'fx', label: 'Change', essential: true, align: 'r', sort: (h) => { const pf = (h.currency || 'EUR') === 'EUR' ? null : Fxp.positionFx(state, h, fxCtx()); return pf && pf.ok ? pf.fxGain : null; }, html: (h) => fxCell(h) },
    { key: 'gainpct', label: '+/- value (%)', essential: true, align: 'r', sort: (h) => gainPct(h), html: (h) => { const g = gainPct(h); return g === null ? '—' : '<span class="' + (g >= 0 ? 'pos' : 'neg') + '">' + fmtPct(g, 1, true) + '</span>'; } },
    { key: 'yprice', label: 'Rendement / cours', align: 'r', sort: (h) => { const v = Engine.value(h); return v && Engine.isPayer(h) ? Engine.annualInPos(h, convert) * h.quantity / v : null; }, html: (h) => { const v = Engine.value(h); return v && Engine.isPayer(h) ? fmtPct(Engine.annualInPos(h, convert) * h.quantity / v, 2) : '—'; } },
    { key: 'currency', label: 'Devise', sort: (h) => h.currency, html: (h) => esc(h.currency) },
    { key: 'perShare', label: 'Dividende / titre', align: 'r', sort: (h) => (h.dividend || {}).lastAmount, html: (h) => { const v = (h.dividend || {}).lastAmount; return v === null || v === undefined ? '—' : fmtMoney(v, Engine.divCur(h), { d: 3 }); } },
    { key: 'freq', label: 'Fréquence', sort: (h) => (h.dividend || {}).frequency, html: (h) => Engine.isPayer(h) ? esc(freqLabel(h.dividend.frequency)) : '—' },
    { key: 'annual', label: 'Dividendes annuels est.', essential: true, align: 'r', sort: (h) => Engine.annualPerShare(h) * h.quantity, html: (h) => Engine.isPayer(h) ? '<span class="pos">' + fmtMoney(Engine.annualPerShare(h) * h.quantity, Engine.divCur(h)) + '</span>' : '—' },
    { key: 'next', label: 'Prochain versement', essential: true, sort: (h) => nextMap[h.id] ? nextMap[h.id].date : '9999', html: (h) => { const e = nextMap[h.id]; return e ? esc(fmtDate(e.date)) + ' <span class="muted">· ' + esc(kindLabel(e.dateKind, e.status, e)) + '</span>' : '—'; } },
    { key: 'yoc', label: 'Rendement / coût', align: 'r', sort: (h) => { const i = Engine.invested(h); return i && Engine.isPayer(h) ? Engine.annualInPos(h, convert) * h.quantity / i : null; }, html: (h) => { const i = Engine.invested(h); return i && Engine.isPayer(h) ? fmtPct(Engine.annualInPos(h, convert) * h.quantity / i, 2) : '—'; } },
    { key: 'tax', label: 'Retenue (%)', align: 'r', sort: (h) => Engine.taxRate(h), html: (h) => Engine.taxRate(h) === null ? '—' : fmtNum(Engine.taxRate(h), 1) + ' %' },
    { key: 'status', label: 'Données dividende', sort: (h) => Engine.dividendStatus(h), html: (h) => divStatusBadge(Engine.dividendStatus(h)) },
    { key: 'updated', label: 'Mise à jour', sort: (h) => (h.dividend || {}).updatedAt || '', html: (h) => (h.dividend || {}).updatedAt ? esc(fmtDate(h.dividend.updatedAt)) : '—' }
  ];
}
/* Filtre « état de l'audit » : À réconcilier, Acceptées avec motif, Sans historique (PRU déclaré), PRU estimé. */
function reconFilterIds() {
  const f = view.port.rec || 'all'; if (f === 'all') return null;
  const ids = new Set(); Audit.positions(state, { rate: (c, d) => rateOnDay(c, d) }).holdings.forEach((p) => {
    if (f === 'reconcile' ? p.status === 'reconcile' : f === 'accepted' ? p.status === 'accepted' : f === 'declared' ? p.status === 'accepted' && p.accepted.how === 'declared' : f === 'estimated' ? p.pruEstimated : false) ids.add(p.id); });
  return ids;
}
function filteredHoldings() {
  const q = view.port.q.trim().toLowerCase(), rcMap = reconFilterIds();
  return visibleHoldings().filter((h) => {
    if (q && !((h.name || '') + ' ' + (h.ticker || '') + ' ' + (h.displayTicker || '') + ' ' + (h.isin || '')).toLowerCase().includes(q)) return false;
    if (view.port.type !== 'all' && h.type !== view.port.type) return false;
    if (view.port.div !== 'all') {
      const s = Engine.dividendStatus(h);
      if (view.port.div === 'payer' && s !== 'payer' && s !== 'irregular') return false;
      if (view.port.div === 'none' && s !== 'none' && s !== 'accumulating') return false;
      if (view.port.div === 'missing' && s !== 'missing') return false;
      if (view.port.div === 'accumulating' && s !== 'accumulating') return false;
    }
    if (rcMap && !rcMap.has(h.id)) return false;
    return true;
  });
}

/* Bandeau de synthèse : valeur, investi, plus-value (PRU) et rendement total (plus-value + dividendes perçus vérifiés). */
/* LIQUIDITÉS du périmètre affiché : TOUS les portefeuilles ensemble quand « Tous les portefeuilles » est choisi, sinon seulement le portefeuille sélectionné (Engine.cashTotals).
   Affichées à part des titres ; elles n'entrent JAMAIS dans la plus-value ni la performance. */
function cashScopeLabel(cash) { return view.account === 'all' ? (cash.count > 1 ? 'total des ' + cash.count + ' portefeuilles' : 'tous les portefeuilles') : accountName(view.account); }
function cashCountedLabel(cash) { return cash.included >= cash.amount - 0.005 ? 'comptées dans la valeur' : cash.included > 0 ? 'comptées en partie dans la valeur' : 'hors de la valeur affichée'; }
/* Barre « titres / liquidités » : part de chacun dans le total (titres valorisés + liquidités du périmètre). */
function cashBarHtml(titres, cash, slim) {
  if (!(cash.amount > 0)) return '';
  const tot = Math.max(0, titres) + cash.amount, pT = tot > 0 ? Math.max(0, titres) / tot : 0, pC = 1 - pT, pc = (x) => fmtPct(x, x < 0.1 && x > 0 ? 1 : 0);
  if (slim) return '<div class="cash-bar" style="margin:8px 0 2px" tabindex="0" data-tip="' + esc('Titres ' + money(Math.max(0, titres), 0) + ' (' + pc(pT) + ') · Liquidités ' + money(cash.amount, 0) + ' (' + pc(pC) + ')') + '"><div style="display:flex;height:6px;border-radius:4px;overflow:hidden;background:var(--border)" role="img" aria-label="Répartition titres et liquidités"><span style="width:' + (pT * 100).toFixed(2) + '%;background:var(--chart-1)"></span><span style="width:' + (pC * 100).toFixed(2) + '%;background:var(--chart-3)"></span></div></div>';
  return '<div class="cash-bar" style="margin:12px 0 4px"><div style="display:flex;height:14px;border-radius:8px;overflow:hidden;background:var(--border)" role="img" aria-label="Répartition titres et liquidités">' +
    '<span style="width:' + (pT * 100).toFixed(2) + '%;background:var(--chart-1)"></span><span style="width:' + (pC * 100).toFixed(2) + '%;background:var(--chart-3)"></span></div>' +
    '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:14px;margin-top:6px"><span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--chart-1);margin-right:5px"></i>Titres <b class="sens">' + money(Math.max(0, titres), 0) + '</b> (' + pc(pT) + ')</span>' +
    '<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--chart-3);margin-right:5px"></i>Liquidités <b class="sens">' + money(cash.amount, 0) + '</b> (' + pc(pC) + ')</span></div></div>';
}
function portfolioSummaryHtml(perf) {
  const ids = visibleIds(), pv = Engine.portfolioValue(state, convert, ids), inv = Engine.investedTotal(state, convert, ids);
  const rec = Engine.receivedBetween(state, '2000-01-01', todayISO(), 'gross', convert, ids), div = rec.verified.total;
  const tr = perf.count && perf.cost > 0 ? (perf.gain + div) / perf.cost : null, cashK = Engine.cashTotals(state, view.account), rompuK = Dividends.summary(state, { to: todayISO(), ids, convert }).rompu;
  const cls = (v) => (v >= 0 ? 'pos' : 'neg');
  const mask = !!state.settings.hideNumbers;
  return '<div class="grid kpis sum-strip' + (mask ? ' hide-nums' : '') + '" style="margin-bottom:12px">' +
    kpiCard('Valeur', pv.count ? money(pv.total, 0) : '—', pv.count + ' / ' + visibleHoldings().length + ' actif(s) valorisé(s)') +
    kpiCard('Investi (PRU)', inv.count ? money(inv.cost, 0) : '—', inv.count + ' actif(s) avec PRU') +
    kpiCard('Plus / moins-value', perf.count ? (perf.gain >= 0 ? '+' : '') + money(perf.gain, 0) : '—', perf.count ? fmtPct(perf.pct, 1, true) + ' sur ' + perf.count + ' actif(s) (PRU + cours)' : 'Nécessite le PRU et le cours', perf.count ? cls(perf.gain) === 'pos' ? 'income' : 'neg' : '') +
    (cashK.amount > 0 ? kpiCard('Liquidités', money(cashK.amount, 0), cashScopeLabel(cashK) + ' · ' + cashCountedLabel(cashK)) : '') +
    fxKpiHtml(ids) +
    (rompuK.count ? kpiCard('Indemnisation des rompus', '+' + money(rompuK.gross, 2), 'Revenu sur opérations sur titres · catégorie séparée des dividendes') : '') +
    kpiCard('Rendement total', tr === null ? '—' : fmtPct(tr, 1, true), tr === null ? 'Plus-value + dividendes perçus' : 'Plus-value + ' + money(div, 0) + ' de dividendes perçus (vérifiés)', tr !== null ? (tr >= 0 ? 'income' : 'neg') : '') + '</div>';
}

/* Bandeau d'alerte : anomalies de l'historique (positions fantômes, quantités négatives, écarts avec les positions réelles…). */
/* Versements dont le net est inconnu : un bouton par versement pour saisir la retenue. */
function openNetPartialList() {
  const ps = Dividends.realPayments(state).filter((x) => Dividends.amounts(x).net === null).sort((x, y) => (y.payDate || '').localeCompare(x.payDate || ''));
  if (!ps.length) { toast('Aucun versement sans net.'); return; }
  openActionList('Versements sans retenue ni net', 'Saisissez la retenue à la source (ou le net reçu) d\'après votre relevé : le net sera calculé. Rien n\'est deviné.', ps.slice(0, 40).map((x) => { const h = holdingById(x.holdingId) || {}; return { label: (h.name || x.name || x.ticker || '—') + ' · ' + (x.payDate ? fmtDate(x.payDate) : 'date inconnue'), note: 'Brut ' + fmtMoney(Number(x.gross) || 0, x.currency || h.currency || 'EUR'), btn: 'Saisir la retenue…', run: () => openPaymentModal(x.id) }; }), ps.length > 40 ? (ps.length - 40) + ' autre(s) : relancez l\'action après celles-ci.' : '');
}
/* Une notification par anomalie (erreurs et points à vérifier), chacune avec ses solutions manuelles et un « Ignorer » durable. */
function diagBannerHtml() {
  if (!state.transactions.length) { Notify.clear('check'); return ''; }
  const d = Ledger.diagnose(state, { today: todayISO() }), items = d.items.filter((it) => it.level !== 'info'), LIM = 8;
  const list = items.slice(0, LIM).map((it) => {
    const acts = (it.act || []).slice();
    if (it.instId && acts.indexOf('edit') < 0 && !/^(fix_tx|del_tx)$/.test(acts[0] || '')) acts.push('edit');
    const first = acts[0];
    return { id: 'diag:' + it.sig, level: it.level === 'error' ? 'error' : 'warn', title: (it.name || 'Historique') + ' — ' + (it.code === 'tx_incomplete' ? 'opérations incomplètes' : it.level === 'error' ? 'anomalie' : 'à vérifier'),
      body: esc(it.cause) + (it.action ? '<br><b>Que faire :</b> ' + esc(it.action) : ''),
      accept: first ? { label: diagActLabel(first, it), run: () => diagAct(first, it), ack: false } : { label: 'Contrôler', run: () => openDiagnostic(), ack: false },
      more: acts.slice(1).map((a) => ({ label: diagActLabel(a, it), run: () => diagAct(a, it) })),
      edit: { label: 'Ouvrir le contrôle', run: () => openDiagnostic() },
      onIgnore: () => diagIgnore(it) };
  });
  if (items.length > LIM) list.push({ id: 'diag:more', level: 'warn', title: (items.length - LIM) + ' autre(s) anomalie(s) dans l\'historique', body: 'Elles sont toutes détaillées, avec leurs actions, dans le contrôle de l\'historique.', accept: { label: 'Contrôler', run: () => openDiagnostic(), ack: false } });
  Notify.set('check', list);
  return '';
}
/* Performance des SEULES positions cochées dans les tableaux (sans les autres actifs) : gain de marché + dividendes, apports séparés ; % seulement si l'historique est complet. */
function selectedPortfolioIds() { const out = new Set(); Object.keys(view.tables || {}).forEach((k) => { if (k.indexOf('portfolio-') === 0 && view.tables[k].sel) view.tables[k].sel.forEach((id) => out.add(id)); }); return out; }
function drawSelPerf(host) {
  const box = $('#selPerf', host); if (!box) return;
  const ids = new Set(Array.from(selectedPortfolioIds()).filter((id) => holdingById(id)));
  if (!ids.size) { box.innerHTML = ''; return; }
  const per = view.port.selPer === undefined ? 12 : view.port.selPer, today = new Date(), hist = Engine.portfolioHistory(state, cvAtFor(today), { months: per, today, ids });
  const names = Array.from(ids).map((id) => { const h = holdingById(id); return h.name || h.displayTicker || h.ticker; }), scope = ids.size + ' position' + (ids.size > 1 ? 's' : '') + ' sélectionnée' + (ids.size > 1 ? 's' : '');
  const pf = perfStripHtml({ ids, per, scope, hist, today, showPct: true, src: 'perfSel' });
  box.innerHTML = '<section class="card card-pad sel-perf" style="margin-bottom:14px"><div class="card-head"><h3>Performance de la sélection</h3><span class="muted" style="font-size:12px">' + esc(names.slice(0, 4).join(', ')) + (names.length > 4 ? ' et ' + (names.length - 4) + ' autre(s)' : '') + ' · sans les autres actifs</span></div>' +
    '<div class="seg" id="selPerSeg" role="group" aria-label="Période de la sélection" style="margin:2px 0 4px">' + HOME_PERIODS.map((q) => '<button type="button" data-sper="' + q[0] + '" class="' + (per === q[0] ? 'on' : '') + '">' + q[1] + '</button>').join('') + '</div>' + pf.html.replace('<div class="perf-strip"', '<div class="perf-strip" style="border-top:0;padding-top:4px"') + '</section>';
  $$('#selPerSeg [data-sper]', box).forEach((b) => b.onclick = () => { view.port.selPer = Number(b.dataset.sper); drawSelPerf(host); });
}
/* Liquidités par portefeuille et rappel du plan d'épargne : saisies sorties des Paramètres, placées ici, là où l'on consulte le portefeuille. */
function cashPlanHtml() {
  const bc = baseCur();
  const cashRows = state.accounts.map((a) => {
    const c = a.cash || {}, bal = Engine.cashBalance(state, a, todayISO()), shown = bal.amount > 0 ? String(bal.amount).replace('.', ',') : '';
    const detail = bal.base > 0 || bal.deposits > 0 || bal.spent > 0 || bal.received > 0 || bal.divs > 0 ? 'Solde calculé : ' + fmtMoney(bal.base, bc) + ' saisis' + (c.asOf ? ' le ' + esc(fmtDate(c.asOf)) : '') + (bal.depositsN ? ' + ' + bal.depositsN + ' versement(s) = ' + fmtMoney(bal.deposits, bc) : '') + (bal.receivedN ? ' + ' + bal.receivedN + ' vente(s) = ' + fmtMoney(bal.received, bc) : '') + (bal.divsN ? ' + ' + bal.divsN + ' dividende(s) = ' + fmtMoney(bal.divs, bc) : '') + (bal.spentN ? ' − ' + bal.spentN + ' achat(s) = ' + fmtMoney(bal.spent, bc) : '') + (bal.short > 0 ? ' · <b>solde insuffisant : manque ' + fmtMoney(bal.short, bc) + '</b>' : '') : '';
    return '<div class="cash-row" data-acc="' + esc(a.id) + '" style="margin:0 0 14px"><div class="lbl-s" style="margin-bottom:6px"><b>' + esc(a.name) + '</b></div>' +
    '<div class="row2">' + fld('Liquidités actuelles (' + esc(bc) + ')', '<input type="text" inputmode="decimal" class="cs-amt" value="' + esc(shown) + '" data-shown="' + esc(shown) + '" placeholder="0">', detail || (c.asOf ? 'saisi le ' + esc(fmtDate(c.asOf)) : ''), '') + fld('Versement automatique par mois (' + esc(bc) + ')', '<input type="text" inputmode="decimal" class="cs-mo" value="' + esc(c.monthly > 0 ? String(c.monthly).replace('.', ',') : '') + '" placeholder="0">', c.monthly > 0 ? '= ' + esc(fmtMoney(c.monthly * 12, bc, { d: 0 })) + ' par an' : '', '') + '</div>' +
    '<div class="row2">' + fld('Jour du versement (dans le mois)', '<input type="text" inputmode="numeric" class="cs-day" value="' + esc(c.monthlyDay > 0 ? String(c.monthlyDay) : '') + '" placeholder="1">', c.monthly > 0 ? (bal.next ? 'prochain versement : ' + esc(fmtDate(bal.next)) : '') : 'ex. 4 = le 4 de chaque mois', '') + '<div></div></div>' +
    '<label class="chk"><input type="checkbox" class="cs-inc"' + (c.include === true ? ' checked' : '') + '><span>Compter ces liquidités dans la valeur du portefeuille</span></label></div>'; }).join('');
  const cash = '<details class="cash-det"' + (state.accounts.some((a) => a.cash && (a.cash.amount > 0 || a.cash.monthly > 0)) ? ' open' : '') + '><summary class="muted" style="cursor:pointer">Liquidités et versements mensuels (facultatif)</summary><div style="margin-top:10px"><div class="hint" style="margin-bottom:10px">Indiquez les liquidités (espèces) de chaque portefeuille et, si vous en avez un, le versement mensuel et son jour : le montant est <b>ajouté automatiquement</b> chaque mois (à partir de la saisie, sans rattrapage), et chaque <b>achat saisi dans l\'application</b> (prix × quantité + frais) est <b>déduit</b> du solde ; le produit net de chaque <b>vente</b> et de chaque <b>dividende reçu</b> saisi y est <b>ajouté</b>. Les liquidités ne comptent <b>jamais</b> dans la plus-value ni dans la performance ; seulement, si la case est cochée, dans la valeur du portefeuille affichée sur l\'accueil.</div>' + cashRows + '</div></details>';
  const dca = state.settings.dca || {}, dcaBox = '<label class="chk"><input type="checkbox" id="sDcaOn"' + (dca.on ? ' checked' : '') + '><span>Me rappeler d\'importer mon relevé après chaque exécution de mon plan d\'épargne</span></label>' +
    fld('Jours du mois des exécutions', '<input type="text" inputmode="numeric" id="sDcaDays" value="' + esc((dca.days || [2, 16]).join(', ')) + '" placeholder="2, 16">', 'Ex. « 2, 16 » : le 2 et le 16 de chaque mois. Le rappel apparaît dans la cloche le lendemain si les achats ne sont pas encore importés. Rien n\'est créé automatiquement.', 'sDcaDays');
  return '<section class="card settings-sec cash-plan" style="margin-top:18px"><h3>Liquidités</h3>' + cash + '</section>' +
    '<section class="card settings-sec"><h3>Plan d\'épargne</h3><div class="sub">Rappel d\'import (Trade Republic…).</div>' + dcaBox + '</section>';
}
function wireCashPlan(host) {
  { const saveDca = () => { const days = ($('#sDcaDays', host).value || '').split(/[^0-9]+/).map(Number).filter((x) => x >= 1 && x <= 28); state.settings.dca = { on: $('#sDcaOn', host).checked, days: Array.from(new Set(days)).sort((a, b) => a - b) }; saveState(); collectGlobalNotices(); };
    ['sDcaOn', 'sDcaDays'].forEach((id) => { const e = $('#' + id, host); if (e) e.addEventListener('change', saveDca); }); }
  $$('.cash-row', host).forEach((row) => {
    const a = state.accounts.find((x) => x.id === row.dataset.acc); if (!a) return;
    const save = () => {
      const amt = numOrNull($('.cs-amt', row).value), mo = numOrNull($('.cs-mo', row).value), inc = $('.cs-inc', row).checked, dd = numOrNull($('.cs-day', row).value);
      const day = dd > 0 ? Math.min(31, Math.max(1, Math.round(dd))) : null, prev = a.cash || {}, shown = numOrNull($('.cs-amt', row).dataset.shown);
      const amtSame = (amt || 0) === (shown || 0);             // montant non modifié : c'est le solde calculé affiché, la base de calcul ne change pas
      const nc = { amount: amtSame ? (prev.amount > 0 ? prev.amount : null) : (amt > 0 ? amt : null), monthly: mo > 0 ? mo : null, monthlyDay: mo > 0 ? day : null, include: inc,
        asOf: amtSame ? (prev.asOf || null) : (amt > 0 ? todayISO() : null), asOfAt: amtSame ? (prev.asOfAt || null) : (amt > 0 ? new Date().toISOString() : null),
        monthlyFrom: mo > 0 ? (prev.monthly === mo && (prev.monthlyDay || null) === day && prev.monthlyFrom ? prev.monthlyFrom : todayISO()) : null };
      Object.keys(nc).forEach((k) => { if (nc[k] === null) delete nc[k]; }); a.cash = nc;
      if (!(nc.amount > 0) && !(nc.monthly > 0)) delete a.cash; saveState();      // pas de réaffichage de la page : la saisie du champ suivant continue sans interruption
    };
    $$('input', row).forEach((i) => i.addEventListener('change', save));
  });
}

function renderPortfolio(host) {
  if (view.port.tab === 'ops') return renderOperations(host);
  if (view.port.tab === 'closed') return renderClosed(host);
  if (!state.holdings.length && !(state.archive || []).length && !state.transactions.length) { host.innerHTML = pageHead('Mon portefeuille', 'Vos actifs, quantités et prix de revient') + emptyPortfolio() + cashPlanHtml(); wireDo(host); wireCashPlan(host); return; }
  scanMemoClear();
  // une seule fois : la colonne « Note /10 » est ajoutée aux colonnes déjà choisies par l'utilisateur (elle reste masquable ensuite)
  if (!state.settings.scoreColAdded) { const pf = (state.settings.columns || {}).portfolio; if (Array.isArray(pf) && pf.indexOf('score') < 0) pf.splice(Math.max(0, pf.indexOf('value')) + 1, 0, 'score'); state.settings.scoreColAdded = true; saveState(); }
  const nextMap = nextByHolding();
  const perfAll = Engine.performance(state, convert, visibleIds()), wMap = {}; perfAll.rows.forEach((r) => { if (r.weight !== null) wMap[r.id] = r.weight; });
  const cols = portfolioColumns(nextMap, wMap, false), colsU = portfolioColumns(nextMap, wMap, true);
  colsU.splice(1, 0, { key: 'category', label: 'Classer en', sort: (h) => Engine.category(h), html: (h) => '<select class="cat-sel" data-cat="' + esc(h.id) + '" aria-label="Catégorie de ' + esc(h.name || h.ticker) + '">' + (Engine.category(h) === 'unknown' ? '<option value="" selected>À classer…</option>' : '') +
      Object.keys(Engine.TYPES).map((k) => '<option value="' + k + '"' + (Engine.category(h) !== 'unknown' && h.type === k ? ' selected' : '') + '>' + Engine.TYPES[k] + '</option>').join('') + '</select>' });
  const footer = (rows) => {
    const inv = Engine.investedTotal({ holdings: rows }, convert, null);
    const run = Engine.runRate({ holdings: rows }, 'gross', convert, null);
    const pv = Engine.portfolioValue({ holdings: rows }, convert, null), un = Engine.unrealized({ holdings: rows }, convert, null);
    return { asset: rows.length + ' actif(s)', invested: money(inv.cost, 0), value: money(pv.total, 0), gain: un.count ? '<span class="' + (un.gain >= 0 ? 'pos' : 'neg') + '">' + (un.gain >= 0 ? '+' : '') + money(un.gain, 0) + '</span>' : '—', gainpct: un.pct === null ? '—' : fmtPct(un.pct, 1, true), annual: money(run.total, 0) };
  };
  // trois sections : à classer (si besoin), ETF, actions — la catégorie vient de l'actif (marché, nom) ou de votre choix manuel, jamais « action » par défaut
  const all = filteredHoldings(), SECS = [['unknown', 'À classer', 'Type non identifié : choisissez Action ou ETF dans la colonne « Classer en » (enregistré, jamais écrasé par un import). Cette colonne disparaît une fois l\'actif classé.'], ['etf', 'ETF', ''], ['stock', 'Actions', '']];
  const cfgs = SECS.map((s) => {
    const rows = all.filter((h) => Engine.category(h) === s[0]);
    return { key: s[0], title: s[1], note: s[2], rows, cfg: { id: 'portfolio-' + s[0], prefId: 'portfolio', forceKeys: s[0] === 'unknown' ? ['category'] : [], columns: s[0] === 'unknown' ? colsU : cols, rows, getId: (h) => h.id, selectable: true, sortKey: 'asset', pageSize: 100, deleteLabel: 'Supprimer la sélection', onAction: (act, id) => scanTableAction(act, id),
      onOpen: (id) => openHoldingModal(id), onBulkDelete: (ids) => confirmDeleteHoldings(ids), onSelection: () => drawSelPerf(host), footer,
      empty: '<div class="card empty"><h3>' + (s[0] === 'etf' ? 'Aucun ETF détenu' : 'Aucune action détenue') + '</h3><p>' + (state.holdings.length ? 'Aucun actif de cette catégorie pour les filtres actuels.' : '') + '</p></div>' } };
  }).filter((x) => x.key !== 'unknown' || x.rows.length);
  const secH = (x) => { const pv = Engine.portfolioValue({ holdings: x.rows }, convert, null); return '<section class="port-sec"><div class="port-sec-h"><h2>' + esc(x.title) + '</h2><span class="muted">' + x.rows.length + ' position(s)' + (pv.count ? ' · ' + money(pv.total, 0) : '') + '</span></div>' + (x.note ? '<div class="notice info" style="margin-bottom:8px">' + esc(x.note) + '</div>' : '') + '<div id="tblHost-' + x.key + '"></div></section>'; };
  host.innerHTML = pageHead('Mon portefeuille', state.holdings.length + ' actif(s) · ' + esc(marketLine()),
    '<button class="btn" type="button" data-do="export-csv">' + icon('download') + 'Exporter</button><button class="btn" type="button" data-do="import">' + icon('upload') + 'Importer</button><button class="btn primary" type="button" data-do="add">' + icon('plus') + 'Ajouter un actif</button>') +
    diagBannerHtml() + portfolioSummaryHtml(perfAll) + scanSummaryHtml() +
    '<div class="toolbar">' + portTabsHtml() + '<input type="search" id="pq" placeholder="Rechercher un actif, un ticker, un ISIN…" value="' + esc(view.port.q) + '">' +
    '<select id="pt" aria-label="Type"><option value="all">Tous les types</option>' + Object.keys(Engine.TYPES).map((k) => '<option value="' + k + '" ' + (view.port.type === k ? 'selected' : '') + '>' + Engine.TYPES[k] + '</option>').join('') + '</select>' +
    '<select id="pd" aria-label="Dividendes"><option value="all">Tous les actifs</option><option value="payer">Versent un dividende</option><option value="none">Sans dividende / capitalisants</option><option value="missing">Données manquantes</option></select>' +
    '<select id="pr" aria-label="État de l\'audit"><option value="all">Tous les états</option><option value="reconcile">À réconcilier</option><option value="accepted">Acceptées avec motif</option><option value="declared">Sans historique (PRU déclaré)</option><option value="estimated">PRU estimé</option></select>' +
    '<span class="grow"></span>' + Tbl.menuHtml(cfgs[cfgs.length - 1].cfg) + '</div><div id="selPerf"></div>' + cfgs.map(secH).join('') + scanBandHtml() + cashPlanHtml();
  $('#pd', host).value = view.port.div; $('#pr', host).value = view.port.rec || 'all';
  const draw = () => { const a2 = filteredHoldings(); cfgs.forEach((x) => { x.cfg.rows = a2.filter((h) => Engine.category(h) === x.key); Tbl.render($('#tblHost-' + x.key), x.cfg); }); Tbl.inst['portfolio'] = Tbl.inst[cfgs[cfgs.length - 1].cfg.id]; };
  let t; $('#pq', host).oninput = (e) => { view.port.q = e.target.value; clearTimeout(t); t = setTimeout(draw, 160); };
  $('#pt', host).onchange = (e) => { view.port.type = e.target.value; draw(); };
  $('#pd', host).onchange = (e) => { view.port.div = e.target.value; draw(); };
  $('#pr', host).onchange = (e) => { view.port.rec = e.target.value; draw(); };
  wirePortTabs(host); draw(); wireDo(host); drawSelPerf(host); wireScanSummary(host); wireCashPlan(host);
  // catégorie choisie à la main : enregistrée (typeLocked) et protégée des imports et des actualisations
  host.onchange = (e) => {
    const sel = e.target.closest && e.target.closest('[data-cat]'); if (!sel) return;
    const h = holdingById(sel.dataset.cat); if (!h || !sel.value) return;
    h.type = sel.value; h.typeLocked = true; h.typeSource = 'user'; if (sel.value === 'etf_acc') { h.dividend = h.dividend || {}; h.dividend.none = true; h.dividend.lastAmount = null; h.dividend.frequency = 'none'; }
    saveState(); toast((h.name || h.ticker) + ' : catégorie enregistrée (' + Engine.TYPES[sel.value] + ').'); renderPortfolio(host);
  };
}

/* ===============================================================
   CALENDRIER DES DIVIDENDES
   =============================================================== */
function calEvents(from, to) {
  let evs = Engine.buildEvents(state, from, to, new Date(), visibleIds());
  if (view.cal.asset !== 'all') evs = evs.filter((e) => e.holdingId === view.cal.asset || (e.ticker === view.cal.asset));
  if (view.cal.status !== 'all') evs = evs.filter((e) => e.status === view.cal.status);
  return evs;
}
function eventRowHtml(e) {
  const a = Engine.amount(e, incomeMode());
  return '<div class="list-row">' + avatar(e.ticker, e.logo, '', e.isin) + '<div class="grow"><div><b>' + esc(e.name || e.ticker) + '</b> <span class="muted">' + esc(e.ticker) + '</span></div>' +
    '<div class="muted" style="font-size:12.5px">' + esc(fmtDate(e.date)) + ' · ' + esc(kindLabel(e.dateKind, e.status, e)) + ' · ' + fmtNum(e.qty) + ' × ' + fmtMoney(e.perShare, e.currency, { d: 3 }) + '</div></div>' +
    '<div style="text-align:right"><div class="amt pos">' + fmtMoney(a.v, e.currency) + '</div>' + statusBadge(e.status, e.verified === false) + '</div></div>';
}
function openDay(dateISO, evs) {
  const m = openModal('<h2>' + esc(fmtDate(dateISO, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) + '</h2><div class="sub">' + evs.length + ' versement(s)</div>' +
    (evs.length ? evs.map((e, i) => eventRowHtml(e) + (e.status === 'forecast' || e.status === 'unrecorded' || e.status === 'confirmed' ? '<div style="margin:-4px 0 8px 46px"><button class="link-btn" type="button" data-rec="' + i + '">Enregistrer comme reçu</button></div>' : '')).join('') : '<div class="empty">Aucun versement ce jour-là.</div>'));
  $$('[data-rec]', m).forEach((b) => b.onclick = () => { const e = evs[Number(b.dataset.rec)]; closeModal(); openPaymentModal(null, { holdingId: e.holdingId, payDate: e.dateKind === 'pay' ? e.date : '', exDate: e.dateKind === 'ex' ? e.date : '', perShare: e.perShare, qty: e.qty }); });
}
function renderCalendar(host) {
  const c = view.cal, y = c.cursor.getFullYear(), mo = c.cursor.getMonth();
  if (!state.holdings.length) { host.innerHTML = pageHead('Calendrier des dividendes') + emptyPortfolio(); wireDo(host); return; }
  const assets = visibleHoldings().slice().sort((a, b) => (a.name || a.ticker).localeCompare(b.name || b.ticker));
  const head = pageHead('Calendrier des dividendes', 'Versements passés et à venir — les prévisions sont des estimations') +
    '<div class="cal-head"><div class="seg" id="calMode"><button type="button" data-m="month" class="' + (c.mode === 'month' ? 'on' : '') + '">Mois</button><button type="button" data-m="year" class="' + (c.mode === 'year' ? 'on' : '') + '">Année</button><button type="button" data-m="logos" class="' + (c.mode === 'logos' ? 'on' : '') + '">Logos</button></div>' +
    '<div class="btn-row"><button class="btn icon" type="button" id="cPrev" aria-label="Précédent">‹</button><span class="period">' + (c.mode === 'month' ? MOIS[mo] + ' ' + y : y) + '</span><button class="btn icon" type="button" id="cNext" aria-label="Suivant">›</button><button class="btn" type="button" id="cToday">Aujourd\'hui</button></div>' +
    '<span style="flex:1"></span><select id="cAsset" aria-label="Actif" style="width:auto;max-width:200px"><option value="all">Tous les actifs</option>' + assets.map((h) => '<option value="' + esc(h.id) + '">' + esc(h.name || h.displayTicker || h.ticker) + '</option>').join('') + '</select>' +
    '<select id="cStatus" aria-label="Statut" style="width:auto"><option value="all">Tous les statuts</option><option value="received">Reçus</option><option value="confirmed">Confirmés</option><option value="forecast">Estimés</option><option value="unrecorded">Non enregistrés</option></select></div>';
  let body = '';
  if (c.mode === 'month') {
    const evs = calEvents(new Date(y, mo, 1), new Date(y, mo + 1, 0));
    const byDay = {}; evs.forEach((e) => { (byDay[e.date] = byDay[e.date] || []).push(e); });
    const off = (new Date(y, mo, 1).getDay() + 6) % 7, dim = new Date(y, mo + 1, 0).getDate(), t = todayISO();
    let cells = JOURS.map((j) => '<div class="mdow">' + j + '</div>').join('');
    for (let i = 0; i < off; i++) cells += '<div class="mday pad"></div>';
    for (let d = 1; d <= dim; d++) {
      const iso = y + '-' + pad2(mo + 1) + '-' + pad2(d), es = byDay[iso] || [];
      cells += '<button type="button" class="mday ' + (iso === t ? 'today' : '') + '" data-d="' + iso + '"><span class="dn">' + d + '</span><span class="chips">' + es.slice(0, 3).map((e) => '<span class="chip ' + e.status + '" data-tip-hover data-tip="' + esc((e.name || e.ticker) + '\n' + fmtMoney(Engine.amount(e, incomeMode()).v, e.currency) + ' · ' + STATUS_LABEL[e.status] + '\n' + kindLabel(e.dateKind, e.status)) + '">' + avatar(e.ticker, e.logo, 'xs', e.isin) + '<span class="ct">' + esc(e.ticker) + '</span></span>').join('') + (es.length > 3 ? '<span class="muted" style="font-size:11px">+' + (es.length - 3) + '</span>' : '') + '</span></button>';
    }
    const sum = Engine.sumEvents(evs, incomeMode(), convert);
    body = '<div class="month-grid">' + cells + '</div>' +
      '<section class="card card-pad section-gap"><div class="page-head" style="margin-bottom:4px"><h3 style="margin:0">Versements de ' + MOIS[mo].toLowerCase() + '</h3><b class="pos">' + money(sum.total) + '</b></div>' +
      (evs.length ? evs.map(eventRowHtml).join('') : '<div class="empty">Aucun versement ce mois-ci avec ces filtres.</div>') + missingNote(sum.missing, 'cal') + '</section>';
    host.innerHTML = head + body;
    $$('.mday[data-d]', host).forEach((b) => b.onclick = () => openDay(b.dataset.d, byDay[b.dataset.d] || []));
  } else if (c.mode === 'year') {
    const evs = calEvents(new Date(y, 0, 1), new Date(y, 11, 31)), byDay = {};
    evs.forEach((e) => { (byDay[e.date] = byDay[e.date] || []).push(e); });
    const t = todayISO();
    body = '<div class="year-grid">' + MOIS.map((nm, m) => {
      const off = (new Date(y, m, 1).getDay() + 6) % 7, dim = new Date(y, m + 1, 0).getDate();
      let cells = JOURS.map((j) => '<div class="d" style="font-weight:700">' + j[0] + '</div>').join('') + '<div></div>'.repeat(off);
      let tot = 0;
      for (let d = 1; d <= dim; d++) {
        const iso = y + '-' + pad2(m + 1) + '-' + pad2(d), es = byDay[iso] || [];
        const onlyF = es.length && es.every((e) => e.status === 'forecast');
        cells += '<div class="d ' + (es.length ? 'has ' : '') + (onlyF ? 'forecast ' : '') + (iso === t ? 'today' : '') + '" ' + (es.length ? 'data-d="' + iso + '"' : '') + '>' + d + (es.length ? '<span class="dl">' + es.slice(0, 2).map((e) => avatar(e.ticker, e.logo, 'xs', e.isin)).join('') + '</span>' : '') + '</div>';
      }
      const ms = Engine.sumEvents(evs.filter((e) => Number(e.date.slice(5, 7)) === m + 1), incomeMode(), convert);
      return '<div class="card mini" data-month="' + m + '"><h4><span>' + nm + '</span><span class="pos">' + (ms.count ? money(ms.total, 0) : '') + '</span></h4><div class="mini-grid">' + cells + '</div></div>';
    }).join('') + '</div>';
    host.innerHTML = head + body;
    $$('.mini', host).forEach((el) => el.addEventListener('click', (e) => { const d = e.target.closest('[data-d]'); if (d) { openDay(d.dataset.d, byDay[d.dataset.d] || []); return; } c.mode = 'month'; c.cursor = new Date(y, Number(el.dataset.month), 1); renderCalendar(host); }));
  } else {
    const evs = calEvents(new Date(y, 0, 1), new Date(y, 11, 31)), byM = Array.from({ length: 12 }, () => []);
    evs.forEach((e) => byM[Number(e.date.slice(5, 7)) - 1].push(e));
    body = '<div class="logo-grid">' + MOIS.map((nm, m) => '<div class="card logo-month"><h4>' + nm + '</h4>' + (byM[m].length ? '<div class="logo-items">' + byM[m].map((e, i) => '<span class="' + (e.status === 'forecast' ? 'forecast' : '') + '" data-d="' + e.date + '" data-tip-hover data-tip="' + esc((e.name || e.ticker) + '\n' + fmtMoney(Engine.amount(e, incomeMode()).v, e.currency) + '\n' + fmtDate(e.date) + ' · ' + STATUS_LABEL[e.status]) + '">' + avatar(e.ticker, e.logo, '', e.isin) + '</span>').join('') + '</div>' : '<div class="muted">Aucun versement</div>') + '</div>').join('') + '</div>';
    host.innerHTML = head + body;
    const byDay = {}; evs.forEach((e) => { (byDay[e.date] = byDay[e.date] || []).push(e); });
    $$('.logo-items [data-d]', host).forEach((b) => b.onclick = () => openDay(b.dataset.d, byDay[b.dataset.d] || []));
  }
  $$('#calMode [data-m]', host).forEach((b) => b.onclick = () => { c.mode = b.dataset.m; renderCalendar(host); });
  const nav = (n) => { c.cursor = c.mode === 'month' ? new Date(y, mo + n, 1) : new Date(y + n, mo, 1); renderCalendar(host); };
  $('#cPrev', host).onclick = () => nav(-1); $('#cNext', host).onclick = () => nav(1);
  $('#cToday', host).onclick = () => { c.cursor = new Date(); renderCalendar(host); };
  $('#cAsset', host).value = c.asset; $('#cStatus', host).value = c.status;
  $('#cAsset', host).onchange = (e) => { c.asset = e.target.value; renderCalendar(host); };
  $('#cStatus', host).onchange = (e) => { c.status = e.target.value; renderCalendar(host); };
  wireDo(host);
}

/* ===============================================================
   HISTORIQUE (versements reçus + opérations)
   =============================================================== */
function paymentRows() {
  const ids = visibleIds(), h = view.hist;
  return Dividends.realPayments(state).filter((p) => {                    // uniquement les versements réellement perçus
    if (p.kind === 'rompu') return false;                                  // les indemnisations de rompus ont leur propre section
    if (ids && !ids.has(p.holdingId)) return false;
    const d = p.payDate || p.exDate || '';
    if (h.year !== 'all' && d.slice(0, 4) !== h.year) return false;
    if (h.month !== 'all' && d.slice(5, 7) !== h.month) return false;
    if (h.asset !== 'all' && p.holdingId !== h.asset) return false;
    return true;
  });
}
function paymentColumns() {
  const c = (p, v) => v === null || v === undefined ? '—' : fmtMoney(v, p.currency);
  return [
    { key: 'date', label: 'Date de paiement', essential: true, sort: (p) => p.payDate || p.exDate || '', html: (p) => p.payDate ? esc(fmtDate(p.payDate)) : '<span class="muted">' + esc(fmtDate(p.exDate)) + ' (détach.)</span>' },
    { key: 'asset', label: 'Actif', essential: true, sort: (p) => (p.name || p.ticker || '').toLowerCase(), html: (p) => { const h = holdingById(p.holdingId); return '<button class="asset" type="button" data-open="' + esc(p.id) + '">' + avatar(p.ticker, h && h.logo, 'sm', h && h.isin) + '<span><span class="nm">' + esc(p.name || p.ticker) + '</span><span class="tkr">' + esc(p.ticker) + (p.kind === 'rompu' ? ' · <b>Indemnité de rompus</b>' : '') + '</span></span></button>'; } },
    { key: 'qty', label: 'Quantité', align: 'r', sort: (p) => p.qty, html: (p) => fmtNum(p.qty) },
    { key: 'perShare', label: 'Par titre', align: 'r', sort: (p) => p.perShare, html: (p) => p.perShare ? fmtMoney(p.perShare, p.currency, { d: 4 }) : '—' },
    { key: 'gross', label: 'Brut', essential: true, align: 'r', sort: (p) => p.gross, html: (p) => c(p, p.gross) },
    { key: 'tax', label: 'Retenue', align: 'r', sort: (p) => p.tax, html: (p) => c(p, p.tax) },
    { key: 'fees', label: 'Frais', align: 'r', sort: (p) => p.fees, html: (p) => c(p, p.fees) },
    { key: 'net', label: 'Net', essential: true, align: 'r', sort: (p) => p.net, html: (p) => p.net == null ? '<span class="muted" title="Net inconnu">—</span>' : '<b class="pos">' + c(p, p.net) + '</b>' },
    { key: 'fxdiv', label: 'Change', essential: true, align: 'r', sort: (p) => { const d = (p.currency || 'EUR') === 'EUR' || p.kind === 'rompu' ? null : Fxp.dividendFx(state, p, fxCtx()); return d && d.ok ? d.impact : null; }, html: (p) => fxDivCell(p) },
    { key: 'ex', label: 'Détachement', sort: (p) => p.exDate || '', html: (p) => esc(fmtDate(p.exDate)) },
    { key: 'currency', label: 'Devise', sort: (p) => p.currency, html: (p) => esc(p.currency) },
    { key: 'broker', label: 'Courtier / compte', essential: true, sort: (p) => accountName((holdingById(p.holdingId) || (state.archive || []).find((x) => x.id === p.holdingId) || {}).account), html: (p) => esc(accountName((holdingById(p.holdingId) || (state.archive || []).find((x) => x.id === p.holdingId) || {}).account)) + (p.calculated ? ' <span class="badge info" title="Calculé d\'après vos achats et le dividende de marché, pas issu d\'un relevé">calculé</span>' : '') },
    { key: 'source', label: 'Source', sort: (p) => p.source, html: (p) => esc({ manual: 'Saisie', csv: 'Import CSV', degiro: 'Relevé DEGIRO' }[p.source] || p.source || '—') + (p.origin && p.origin.file ? '<div class="muted" style="font-size:11px">' + esc(p.origin.file) + '</div>' : '') }
  ];
}
function txRows() {
  const ids = visibleIds(), h = view.hist;
  return state.transactions.filter((t) => {
    if (ids && !ids.has(t.holdingId)) return false;
    if (h.year !== 'all' && (t.date || '').slice(0, 4) !== h.year) return false;
    if (h.month !== 'all' && (t.date || '').slice(5, 7) !== h.month) return false;
    if (h.asset !== 'all' && t.holdingId !== h.asset) return false;
    return true;
  });
}
function txColumns() {
  return [
    { key: 'date', label: 'Date', essential: true, sort: (t) => t.date, html: (t) => esc(fmtDate(t.date)) },
    { key: 'type', label: 'Opération', essential: true, sort: (t) => t.type, html: (t) => t.opening ? '<span class="badge info" title="Quantité détenue au prix de revient saisi">Ouverture</span>' : t.corp ? '<span class="badge info">' + (t.type === 'buy' ? 'Livraison gratuite' : 'Retrait de titres') + '</span>' : t.type === 'buy' ? '<span class="badge received">Achat</span>' : '<span class="badge warn">Vente</span>' },
    { key: 'asset', label: 'Actif', essential: true, sort: (t) => (t.name || t.ticker || '').toLowerCase(), html: (t) => { const h = holdingById(t.holdingId); return '<span class="asset">' + avatar(t.ticker, h && h.logo, 'sm', h && h.isin) + '<span><span class="nm">' + esc(t.name || t.ticker) + '</span><span class="tkr">' + esc(t.ticker) + '</span></span></span>'; } },
    { key: 'qty', label: 'Quantité', essential: true, align: 'r', sort: (t) => t.qty, html: (t) => fmtNum(t.qty) },
    { key: 'price', label: 'Prix', align: 'r', sort: (t) => t.price, html: (t) => (t.price == null ? '<span class="muted" title="Prix non saisi">—</span>' : fmtMoney(t.price, t.currency, { d: 4 })) },
    { key: 'amount', label: 'Montant', essential: true, align: 'r', sort: (t) => (t.price == null ? null : t.qty * t.price), html: (t) => (t.price == null ? '<span class="muted">—</span>' : fmtMoney(t.qty * t.price, t.currency)) },
    { key: 'fees', label: 'Frais', align: 'r', sort: (t) => t.fees, html: (t) => t.fees ? fmtMoney(t.fees, t.currency) : '—' },
    { key: 'currency', label: 'Devise', html: (t) => esc(t.currency) },
    { key: 'source', label: 'Source', html: (t) => esc(t.source === 'csv' ? 'Import CSV' : 'Saisie') }
  ];
}

/* Indemnisations de rompus (catégorie séparée des dividendes et des actions gratuites), mêmes filtres que l'historique. */
function rompuRows() {
  const ids = visibleIds(), h = view.hist;
  return Dividends.rompuPayments(state).filter((p) => {
    if (ids && !ids.has(p.holdingId)) return false;
    const d = p.payDate || p.exDate || '';
    if (h.year !== 'all' && d.slice(0, 4) !== h.year) return false;
    if (h.month !== 'all' && p.dateKnown !== false && d.slice(5, 7) !== h.month) return false;
    if (h.asset !== 'all' && p.holdingId !== h.asset) return false;
    return true;
  }).sort((a, b) => ((b.payDate || '') < (a.payDate || '') ? -1 : 1));
}
function rompuSectionHtml() {
  const rows = rompuRows(); if (!rows.length) return '';
  const tot = rows.reduce((s, p) => { const v = convert(Number(p.gross) || 0, p.currency || 'EUR'); return v === null ? s : s + v; }, 0);
  return '<section class="card card-pad" id="rompuCard" style="margin-top:12px"><div class="card-head"><h3>Indemnisation des rompus</h3><span class="muted">revenu lié à une opération sur titres · hors dividendes · hors actions gratuites</span></div>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Libellé</th><th>Type</th><th class="r">Montant encaissé</th><th>Compte</th></tr></thead><tbody>' + rows.map((p) => {
      const h = holdingById(p.holdingId) || (state.archive || []).find((x) => x.id === p.holdingId) || {};
      return '<tr data-open="' + esc(p.id) + '" style="cursor:pointer"><td>' + (p.dateKnown === false ? esc(String(p.year || (p.payDate || '').slice(0, 4))) + ' <span class="muted">(date exacte à compléter)</span>' : esc(fmtDate(p.payDate))) + '</td><td>' + esc(p.label || 'Indemnisation des rompus') + '</td><td>' + esc(p.rompuType || 'Indemnisation de fractions d\'actions') + '</td><td class="r"><b class="pos">+' + esc(fmtMoney(Number(p.gross) || 0, p.currency || 'EUR')) + '</b></td><td>' + esc(accountName(h.account)) + '</td></tr>';
    }).join('') + '</tbody><tfoot><tr><td colspan="3"><b>Total</b></td><td class="r"><b>+' + esc(money(tot)) + '</b></td><td></td></tr></tfoot></table></div>' +
    '<p class="hint" style="margin-top:6px">Fractions d\'actions vendues lors d\'une attribution d\'actions gratuites. Compté dans vos revenus, <b>pas</b> dans les dividendes ni dans leur rendement ; la quantité détenue et le prix de revient ne sont pas modifiés.</p></section>';
}
function renderHistory(host) {
  const h = view.hist;
  const years = Array.from(new Set(Dividends.realPayments(state).map((p) => (p.payDate || p.exDate || '').slice(0, 4)).concat(state.transactions.map((t) => (t.date || '').slice(0, 4))).filter(Boolean))).sort().reverse();
  const assets = visibleHoldings().slice().sort((a, b) => (a.name || a.ticker).localeCompare(b.name || b.ticker));
  const isPay = h.tab === 'payments';
  const cfg = isPay
    ? { id: 'history', columns: paymentColumns(), rows: paymentRows(), getId: (p) => p.id, selectable: true, sortKey: 'date', sortDir: -1, deleteLabel: 'Supprimer la sélection', onOpen: (id) => openPaymentModal(id), onBulkDelete: (ids) => confirmDeletePayments(ids),
      empty: '<div class="card empty"><h3>Aucun versement enregistré</h3><p>Saisissez vos dividendes reçus, importez vos transactions (Trade Republic…) ou saisissez vos versements.</p><div class="btn-row" style="justify-content:center"><button class="btn primary" data-do="add-payment" type="button">' + icon('plus') + 'Ajouter un versement</button><button class="btn" data-do="import-tx" type="button">' + icon('upload') + 'Importer des transactions</button><button class="btn" data-do="prefill" type="button">Pré-remplir depuis l\'historique</button></div></div>',
      footer: (rows) => {
        const sm = Dividends.summary(Object.assign({}, state, { payments: rows }), { convert });
        return { date: rows.length + ' versement(s)', gross: money(sm.gross), tax: money(sm.tax) + (sm.taxUnknown ? '*' : ''), net: money(sm.net) + (sm.netUnknown ? '*' : '') };
      } }
    : { id: 'transactions', columns: txColumns(), rows: txRows(), getId: (t) => t.id, selectable: true, sortKey: 'date', sortDir: -1, deleteLabel: 'Supprimer la sélection', onBulkDelete: (ids) => confirmDeleteTransactions(ids),
      empty: '<div class="card empty"><h3>Aucune opération enregistrée</h3><p>Importez vos transactions (CSV Trade Republic ou autre) pour reconstituer vos achats, ventes et prix de revient.</p><button class="btn primary" data-do="import-tx" type="button">' + icon('upload') + 'Importer des transactions</button></div>' };
  const mig = isPay ? Dividends.planMigration(state) : null;
  Notify.set('divmig', migrationNotices(mig));
  host.innerHTML = pageHead('Historique', 'Dividendes effectivement reçus et opérations associées',
    '<button class="btn" type="button" data-do="import-tx">' + icon('upload') + 'Importer</button>' + (isPay ? '<button class="btn" type="button" data-do="add-rompu">' + icon('plus') + 'Indemnisation de rompus</button><button class="btn primary" type="button" data-do="add-payment">' + icon('plus') + 'Ajouter un versement</button>' : '')) +
    '<div class="toolbar"><div class="seg" id="hTab"><button type="button" data-t="payments" class="' + (isPay ? 'on' : '') + '">Dividendes reçus</button><button type="button" data-t="transactions" class="' + (!isPay ? 'on' : '') + '">Opérations</button></div>' +
    '<select id="hYear" aria-label="Année" style="width:auto"><option value="all">Toutes les années</option>' + years.map((y) => '<option value="' + y + '">' + y + '</option>').join('') + '</select>' +
    '<select id="hMonth" aria-label="Mois" style="width:auto"><option value="all">Tous les mois</option>' + MOIS.map((m, i) => '<option value="' + pad2(i + 1) + '">' + m + '</option>').join('') + '</select>' +
    '<select id="hAsset" aria-label="Actif" style="width:auto;max-width:180px"><option value="all">Tous les actifs</option>' + assets.map((a) => '<option value="' + esc(a.id) + '">' + esc(a.name || a.displayTicker || a.ticker) + '</option>').join('') + '</select>' +
    '<span class="grow"></span>' + (isPay ? '<button class="btn" type="button" data-do="div-analyze">' + icon('refresh') + 'Analyser mes dividendes</button><button class="btn" type="button" data-do="div-history">' + icon('refresh') + 'Dividendes dus</button>' : '') + Tbl.menuHtml(cfg) + '</div>' +
    '' +
    '<div id="tblHost"></div>' + (isPay ? rompuSectionHtml() : '') + (isPay ? '<p class="hint" style="margin-top:8px">Uniquement les versements réellement perçus (relevés, CSV, saisie). Un total marqué * est partiel : certains versements n\'ont ni retenue ni net connus (non estimés, non remplacés par le brut).</p>' : '');
  $('#hYear', host).value = h.year; $('#hMonth', host).value = h.month; $('#hAsset', host).value = h.asset;
  $$('#rompuCard [data-open]', host).forEach((r) => r.onclick = () => openRompuModal(r.dataset.open));
  ['hYear:year', 'hMonth:month', 'hAsset:asset'].forEach((x) => { const [id, k] = x.split(':'); const el = $('#' + id, host); if (el) el.onchange = (e) => { h[k] = e.target.value; renderHistory(host); }; });
  $$('#hTab [data-t]', host).forEach((b) => b.onclick = () => { h.tab = b.dataset.t; renderHistory(host); });
  Tbl.render($('#tblHost'), cfg); wireDo(host);
}

/* Perçu par courtier, par entreprise et par mois (moteur central : versements réels uniquement). Un clic ouvre le détail. */
function dividendBreakdownHtml(y) {
  const today = new Date(), ids = visibleIds(), cv = convert, yr = Dividends.summary(state, { from: y + '-01-01', to: y + '-12-31', year: y, ids, convert: cv }), all = Dividends.summary(state, { to: Engine.toISO(today), ids, convert: cv });
  if (!all.count) return '';
  const cell = (v, partial) => money(v) + (partial ? '*' : ''), yBy = new Map(yr.byCompany.map((c) => [c.key, c]));
  const brokers = '<section class="card card-pad"><h3>Perçu par courtier / compte</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Courtier / compte</th><th class="r">' + y + ' brut</th><th class="r">' + y + ' net</th><th class="r">Depuis le début : net</th></tr></thead><tbody>' +
    all.byBroker.map((b) => { const yb = yr.byBroker.find((x) => x.id === b.id) || { gross: 0, net: 0 }; return '<tr><td><b>' + esc(b.name) + '</b> <span class="muted">' + b.count + ' versement(s)</span></td><td class="r">' + money(yb.gross) + '</td><td class="r">' + money(yb.net) + '</td><td class="r">' + money(b.net) + '</td></tr>'; }).join('') + '</tbody></table></div></section>';
  const cos = '<section class="card card-pad"><h3>Perçu par entreprise <span class="muted" style="font-weight:500">· cliquez pour le détail</span></h3><div class="tbl-wrap" style="max-height:340px"><table class="tbl"><thead><tr><th>Entreprise</th><th class="r">' + y + ' brut</th><th class="r">Depuis le début : brut</th><th class="r">net</th></tr></thead><tbody>' +
    all.byCompany.map((c) => { const yc = yBy.get(c.key) || { gross: 0 }; return '<tr class="clickable" data-co="' + esc(c.key) + '" style="cursor:pointer"><td><b>' + esc(c.name) + '</b> <span class="muted">' + esc(c.brokers.join(', ')) + '</span></td><td class="r">' + money(yc.gross) + '</td><td class="r">' + money(c.gross) + '</td><td class="r">' + money(c.net) + '</td></tr>'; }).join('') + '</tbody></table></div></section>';
  const months = '<section class="card card-pad"><h3>Historique mensuel ' + y + ' (perçu)</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Mois</th><th class="r">Versements</th><th class="r">Brut</th><th class="r">Retenues</th><th class="r">Net</th></tr></thead><tbody>' +
    yr.byMonth.map((m, i) => '<tr><td>' + MOIS[i] + '</td><td class="r">' + m.count + '</td><td class="r">' + (m.count ? money(m.gross) : '—') + '</td><td class="r">' + (m.count ? money(m.tax) : '—') + '</td><td class="r">' + (m.count ? money(m.net) : '—') + '</td></tr>').join('') +
    '</tbody><tfoot><tr><td><b>Total ' + y + '</b></td><td class="r"><b>' + yr.count + '</b></td><td class="r"><b>' + money(yr.gross) + '</b></td><td class="r"><b>' + cell(yr.tax, yr.taxUnknown) + '</b></td><td class="r"><b>' + cell(yr.net, yr.netUnknown) + '</b></td></tr></tfoot></table></div></section>';
  return '<div class="grid two even section-gap">' + brokers + months + '</div><div class="section-gap">' + cos + '</div>';
}

/* ===============================================================
   STATISTIQUES
   =============================================================== */
function renderStats(host) {
  if (!state.holdings.length) { host.innerHTML = pageHead('Statistiques', 'Évolution des revenus et prévisions') + emptyPortfolio(); wireDo(host); return; }
  const today = new Date(), mode = incomeMode(), ids = visibleIds(), y = view.stats.year;
  const series = Engine.monthlySeries(state, y, mode, convert, today, ids);
  const dist = Engine.distribution(state, mode, convert, ids, 9);
  const f12 = Engine.forecast12(state, mode, convert, today, ids);
  const yearly = Engine.yearlySeries(state, mode, convert, ids);
  const run = Engine.runRate(state, mode, convert, ids);
  const f12Total = f12.reduce((s, x) => s + x.value, 0);
  const top = run.per.slice().sort((a, b) => b.value - a.value).slice(0, 10);
  const acc = visibleHoldings().filter((h) => Engine.isAccumulating(h));
  host.innerHTML = pageHead('Statistiques', 'Évolution des revenus et prévisions · montants en ' + esc(baseCur()), modeSeg()) +
    dividendKpisHtml() + '<div class="grid two even section-gap">' +
    '<section class="card card-pad"><div class="page-head" style="margin-bottom:6px"><h3 style="margin:0">Revenus mensuels ' + y + '</h3><div class="btn-row"><button class="btn sm icon" type="button" data-yr="-1" aria-label="Année précédente">‹</button><button class="btn sm icon" type="button" data-yr="1" aria-label="Année suivante">›</button></div></div>' +
    stackedBars({ labels: MOIS_C, cur: baseCur(), title: 'Revenus mensuels', layers: [{ name: 'Perçus', color: 'var(--chart-1)', values: series.received }, { name: 'À venir (estimés / confirmés)', color: 'var(--chart-1)', faded: true, values: series.upcoming }, { name: 'Non enregistrés', color: 'var(--warn)', dashed: true, values: series.unrecorded }] }) + '</section>' +
    '<section class="card card-pad"><h3>Répartition par actif (revenu annuel estimé)</h3>' + (dist.total ? donut(dist.items, baseCur()) : '<div class="muted">Aucune prévision disponible.</div>') + '</section></div>' +
    '<div class="grid two even section-gap">' +
    '<section class="card card-pad"><h3>Prévision des 12 prochains mois <span class="muted" style="font-weight:500">· ' + money(f12Total, 0) + '</span></h3>' +
    stackedBars({ labels: f12.map((m) => MOIS_C[m.month]), cur: baseCur(), title: 'Prévision 12 mois', layers: [{ name: 'Confirmé / reçu', color: 'var(--chart-1)', values: f12.map((m) => m.confirmed) }, { name: 'Estimé', color: 'var(--chart-1)', faded: true, values: f12.map((m) => m.value - m.confirmed) }] }) + '</section>' +
    '<section class="card card-pad"><h3>Dividendes reçus par année</h3>' + (yearly.length ? stackedBars({ labels: yearly.map((x) => String(x.year)), cur: baseCur(), title: 'Dividendes reçus par année', layers: [{ name: 'Perçus', color: 'var(--chart-1)', values: yearly.map((x) => x.verified) }] }) : '<div class="muted">Aucun versement enregistré : saisissez-les ou importez vos transactions (Historique).</div>') + '</section></div>' +
    dividendBreakdownHtml(y) +
    missingNote(run.missing, 'stats') +
    '<section class="card card-pad section-gap"><h3>Principaux contributeurs</h3>' + (top.length ? '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Actif</th><th class="r">Revenu annuel est.</th><th class="r">Part</th></tr></thead><tbody>' + top.map((t) => '<tr><td><b>' + esc(t.name || t.ticker) + '</b> <span class="muted">' + esc(t.ticker) + '</span></td><td class="r">' + money(t.value) + '</td><td class="r">' + fmtPct(run.total ? t.value / run.total : 0, 1) + '</td></tr>').join('') + '</tbody></table></div>' : '<div class="muted">Aucun actif ne verse de dividende.</div>') + '</section>' +
    (acc.length ? '<section class="card card-pad section-gap"><h3>ETF capitalisants (aucun dividende versé)</h3><div class="muted">' + acc.map((h) => esc(h.name || h.displayTicker || h.ticker)).join(' · ') + '</div></section>' : '');
  wireMode(host); wireDo(host);
  $$('[data-co]', host).forEach((tr) => tr.onclick = () => openCompanyDividends(tr.dataset.co));
  $$('[data-yr]', host).forEach((b) => b.onclick = () => { view.stats.year += Number(b.dataset.yr); renderStats(host); });
}


/* ---------- plus-value journalière : taux et détail ---------- */
function dailyFxOpts() { return { rate: fxNow, ratePrev: fxPrevRate, base: baseCur() }; }
/* Détail position par position (comparable ligne à ligne avec le relevé du courtier) ; copiable en texte pour l'envoyer. */
function openDailyDetail() {
  const d = Engine.dailyChange(state, convert, visibleIds(), todayISO(), dailyFxOpts()), rows = d.rows.slice().sort((x, y) => Math.abs(y.delta || 0) - Math.abs(x.delta || 0)), cur = baseCur();
  const fmt = (v, c) => fmtMoney(v, c, { d: 2 }), sg = (v) => (v >= 0 ? '+' : '') + fmtMoney(v, cur, { d: 2 });
  const tr = rows.map((r) => '<tr><td><b>' + esc(r.name) + '</b>' + (r.why ? '<div class="dg-note warn-t">' + esc(r.why) + '</div>' : '') + (r.priceAt ? '<div class="dg-note">cours du ' + esc(fmtDate(r.priceAt.slice(0, 10), { day: 'numeric', month: 'short' })) + ' à ' + esc(new Date(r.priceAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })) + '</div>' : '') + '</td><td class="r">' + fmtNum(r.qty) + '</td><td class="r">' + fmt(r.price, r.cur) + '</td><td class="r">' + (r.prevClose ? fmt(r.prevClose, r.cur) + '<div class="dg-note">' + esc(fmtDate(r.prevCloseAt, { day: 'numeric', month: 'short' })) + '</div>' : '—') + '</td><td class="r">' + (r.delta === null ? '—' : '<b class="' + (r.delta >= 0 ? 'pos' : 'neg') + '">' + sg(r.delta) + '</b>' + (r.pct != null ? '<div class="dg-note">' + fmtPct(r.pct, 2, true) + '</div>' : '') + (r.bought ? '<div class="dg-note">dont achat du jour ' + sg(r.bought) + (r.boughtTx ? ' (' + r.boughtTx.map((t) => fmtNum(t.qty) + ' × ' + fmt(t.price, t.cur) + ', ' + esc(fmtDate(t.date, { day: 'numeric', month: 'short' }))).join(' ; ') + ')' : '') + '</div>' : '') + (r.boughtSkip ? '<div class="dg-note warn-t">achat récent non compté : ' + esc(r.boughtSkip.reason) + ' (' + r.boughtSkip.txs.map((t) => fmtNum(t.qty) + (t.price ? ' × ' + fmtNum(t.price, 2) + ' ' + esc(t.cur) : '') + ', ' + esc(fmtDate(t.date, { day: 'numeric', month: 'short' }))).join(' ; ') + ')</div>' : '') + (r.fx ? '<div class="dg-note">change inclus</div>' : '')) + '</td></tr>').join('');
  const m = openModal('<h2>Plus-value journalière : détail</h2><div class="sub">Pour chaque position : quantité détenue à la clôture précédente × (cours actuel − clôture précédente), converti en ' + esc(cur) + ' avec l\'effet de change du jour lorsque les taux de la veille sont connus, plus le gain des achats faits depuis. Total : <b class="' + (d.amount >= 0 ? 'pos' : 'neg') + '">' + sg(d.amount) + '</b> sur ' + d.count + ' / ' + d.total + ' position(s)' + (d.missing.length ? ' (' + d.missing.length + ' sans clôture précédente ou taux)' : '') + '.</div>' +
    '<div class="tbl-wrap" style="max-height:55vh"><table class="tbl"><thead><tr><th>Actif</th><th class="r">Qté</th><th class="r">Cours</th><th class="r">Clôture préc.</th><th class="r">Écart</th></tr></thead><tbody>' + tr + '</tbody></table></div>' +
    '<div class="modal-actions"><button class="btn" type="button" id="ddCopy">Copier le détail</button><button class="btn primary" type="button" data-close>Fermer</button></div>', { wide: true });
  $('#ddCopy', m).onclick = async () => {
    const txt = 'Plus-value journalière ' + sg(d.amount) + ' (' + d.count + '/' + d.total + ' positions)\nActif\tQté\tCours\tClôture préc.\tDate\tÉcart (' + cur + ')\tNote\n' + rows.map((r) => [r.name, r.qty, r.price, r.prevClose || '', r.prevCloseAt || '', r.delta === null ? '' : Math.round(r.delta * 100) / 100, r.why || (r.fx ? 'change inclus' : '')].join('\t')).join('\n');
    try { await navigator.clipboard.writeText(txt); } catch (er) { const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e2) { /* ignoré */ } ta.remove(); }
    toast('Détail copié.');
  };
}
