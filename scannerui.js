/* ==================================================================
   scannerui.js — SCANNER D'ACTIONS dans l'application :
     1. la page « Scanner » : tapez un ticker (ou choisissez un de vos actifs), l'application récupère les comptes publiés
        (Yahoo Finance via le relais), calcule 15 ratios, les note en vert / jaune / rouge et donne une note de prix sur 10 ;
     2. la colonne « Note /10 » du portefeuille, la fiche détaillée d'une action, l'encart de synthèse en haut du portefeuille
        et le bandeau « Total du portefeuille » en bas.
   Le calcul des ratios et de la note est dans scanner.js (pur, testé) : il n'est JAMAIS modifié ici.
   Rien n'est écrit dans votre portefeuille (positions, PRU, transactions) : seuls les comptes téléchargés sont mis en cache
   24 h dans ce navigateur. Si l'API ne répond pas, la dernière note connue est conservée avec sa date.
   ================================================================== */
const SCAN_KEY = 'scanner_v1', SCAN_TTL = 24 * 3600 * 1000, SCAN_MAX = 60;       // cache : 24 h, 60 titres au plus
const scan = { input: '', sym: null, loading: false, step: '', err: null, errKind: null, warn: null, data: null, res: null };

/* ---------- cache local des comptes (un objet par symbole : { at, f, q }) ---------- */
let _scanAll = null;                                       // copie en mémoire : le tableau du portefeuille la lit très souvent
function scanAll() { if (!_scanAll) { try { _scanAll = JSON.parse(localStorage.getItem(SCAN_KEY)) || {}; } catch (e) { _scanAll = {}; } } return _scanAll; }
function scanEntry(sym) { return scanAll()[sym] || null; }                // dernière entrée connue, même ancienne
const scanIsOld = (e) => !e || Date.now() - e.at >= SCAN_TTL;
function scanCachePut(sym, c) {
  const all = scanAll(); all[sym] = c;
  Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(SCAN_MAX).forEach((k) => delete all[k]);
  try { localStorage.setItem(SCAN_KEY, JSON.stringify(all)); } catch (e) { /* stockage indisponible : l'analyse fonctionne quand même */ }
}

/* Unités de la devise `to` pour 1 unité de `from` (taux BCE de l'application) ; null si inconnu. */
function scanFx(from, to) { if (from === to) return 1; const a = fxNow(from), b = fxNow(to); return a && b ? b / a : null; }
/* Analyse (calcul de scanner.js) à partir des comptes en cache. `o.price` / `o.cur` : cours actuel imposé (celui du portefeuille). */
function scanCompute(c, o) {
  o = o || {};
  const price = o.price > 0 ? o.price : c.q.price, cur = o.price > 0 ? o.cur : c.q.currency;
  const a = Scanner.analyze(c.f, { price, priceCur: cur, divs: c.q.divs, fxRate: scanFx });
  a.priceUsed = { price, cur }; return a;
}

/* Télécharge cours + comptes d'un symbole (cours Yahoo puis /fundamentals du relais) ; lève une erreur explicite en cas d'échec. */
async function scanDownload(sym) {
  let asset;
  try { asset = await market.fetchAsset(sym, null, { range: '5y', needSector: false }); }
  catch (e) {
    if (e.rate || e.fatal) throw e;
    const qs = await market.search(sym).catch(() => []);                          // nom ou ticker sans suffixe de place (ex. ABBN → ABBN.SW)
    const eq = qs.find((x) => x && x.symbol && (x.quoteType || 'EQUITY') === 'EQUITY');
    if (!eq) throw Object.assign(new Error('Aucun titre trouvé pour « ' + sym + ' ». Essayez le ticker complet avec la place de cotation (ex. ABBN.SW, TTE.PA, AAPL).'), { kind: 'notfound' });
    asset = await market.fetchAsset(eq.symbol, null, { range: '5y', needSector: false });
  }
  if (asset.instrumentType && asset.instrumentType !== 'EQUITY') throw Object.assign(new Error('« ' + asset.symbol + ' » est un ' + asset.instrumentType + ' (fonds, ETF…) : il n\'a pas de comptes d\'entreprise à analyser.'), { kind: 'type' });
  if (!(asset.price > 0)) throw Object.assign(new Error('Pas de cours disponible pour « ' + asset.symbol + ' ».'), { kind: 'notfound' });
  const f = await market.fetchFundamentals(asset.symbol);
  const from = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);   // seuls les 12 derniers mois de dividendes servent au rendement
  return { at: Date.now(), f, q: { symbol: asset.symbol, name: asset.name || asset.symbol, price: asset.price, priceAt: asset.priceAt, currency: asset.currency, exchange: asset.exchange, divs: (asset.dividends || []).filter((d) => d.exDate >= from) } };
}
/* Comptes d'un symbole : cache de 24 h, sinon téléchargement. Si l'API ne répond pas, renvoie la DERNIÈRE entrée connue (avec l'erreur). */
async function scanFetch(sym, force) {
  const old = scanEntry(sym);
  if (old && !force && !scanIsOld(old)) return { entry: old };
  try { const entry = await scanDownload(sym); scanCachePut(sym, entry); return { entry }; }
  catch (e) { return { entry: old, err: e }; }
}
const scanErrText = (e) => (e && e.message) || 'Réponse indisponible.';

/* ---------- page « Scanner » ---------- */
async function scanRun(input, force) {
  const sym = String(input || '').trim().toUpperCase(); if (!sym) return;
  scan.input = sym; scan.sym = sym; scan.err = null; scan.errKind = null; scan.warn = null; scan.loading = true; scan.step = 'Récupération du cours et des comptes…'; scan.res = null; scan.data = null; scanPaint();
  const r = await scanFetch(sym, force);
  if (r.entry) { scan.data = r.entry; scan.res = scanCompute(r.entry); if (r.err) scan.warn = scanErrText(r.err); }
  else { scan.err = scanErrText(r.err); scan.errKind = r.err && r.err.oldRelay ? 'relay' : r.err && r.err.kind || null; }
  scan.loading = false; scanPaint();
}

const SCAN_LABEL = { g: 'Bon', a: 'Moyen', r: 'Mauvais' };
const SCAN_TONE = { g: 'var(--income)', y: '#c9a227', a: 'var(--warn)', r: 'var(--danger)' };
const scanFmt = (x) => String(x.toFixed(1)).replace('.', ',');

function scanRatioHtml(r) {
  const sub = r.s ? r.basis : r.why || 'donnée indisponible';
  return '<div class="scn-ratio"><div class="scn-rinfo"><div class="scn-rname">' + esc(r.name) + '</div><div class="scn-rthr">' + esc(r.thr) + '</div>' + (sub ? '<div class="scn-rbasis">' + esc(sub) + '</div>' : '') + '</div>' +
    '<div class="scn-rval' + (r.s ? '' : ' nd') + '">' + esc(r.text) + '</div><div class="scn-pill ' + (r.s || 'n') + '">' + (r.s ? SCAN_LABEL[r.s] : 'n/d') + '</div></div>';
}
/* Jauge 0–10 avec repère : réutilisée par la fiche, la page Scanner et le bandeau du portefeuille. */
/* Deux notes lisibles d'un coup d'œil : PRIX (est-ce cher ?) et QUALITÉ (entreprise rentable, en croissance, solide ?). Une entreprise peut être excellente et chère, ou médiocre et bradée. */
function scanSubHtml(a) {
  const one = (label, hint, v) => { const t = v === null || v === undefined ? null : Scanner.tone(v), col = t === 'g' ? 'var(--income)' : t === 'a' ? '#c9a227' : t === 'r' ? 'var(--danger)' : 'var(--faint)';
    return '<div class="scn-sub" title="' + esc(hint) + '"><span>' + label + '</span><div class="tr"><i style="width:' + (v === null || v === undefined ? 0 : v * 10) + '%;background:' + col + '"></i></div><b style="color:' + col + '">' + (v === null || v === undefined ? 'n/d' : scanFmt(v)) + '</b></div>'; };
  return '<div class="scn-subs">' + one('Prix', 'Valorisation (PER, EV/EBITDA, EV/FCF, rendement du cash libre) : 10 = très bon marché', a.priceScore) + one('Qualité', 'Rentabilité, croissance, solidité financière, dividende : 10 = entreprise très solide', a.quality) + '</div>';
}
function scanCapsHtml(a) {
  return a.capped && a.caps.length ? '<div class="scn-cap" role="note"><b>Note plafonnée à 5/10</b> (calculée : ' + esc(scanFmt(a.rawScore)) + ') — un point faible grave ne se compense pas par la moyenne :<ul>' + a.caps.map((c) => '<li>' + esc(c.msg) + '</li>').join('') + '</ul></div>'
    : a.caps && a.caps.length ? '<div class="scn-cap" role="note"><b>Point de vigilance</b> (note déjà ≤ 5, aucun plafond appliqué) :<ul>' + a.caps.map((c) => '<li>' + esc(c.msg) + '</li>').join('') + '</ul></div>' : '';
}
function scanGaugeHtml(score) {
  return '<div class="scn-scale"><div class="bar"><i style="left:' + (score * 10) + '%"></i></div><div class="lab"><span>0 · Prix exagéré</span><span>5 · Prix juste</span><span>10 · Très bon marché</span></div></div>';
}
/* Résultat complet : carte société + score, 5 groupes de ratios, légende et notes.
   o.actions : boutons de la carte ; o.priceAt : date du cours affiché ; o.banner : message affiché en haut (ex. API en panne). */
function scanResultHtml(c, a, o) {
  o = o || {};
  const q = c.q, CIRC = 2 * Math.PI * 64, px = a.priceUsed || { price: q.price, cur: q.currency };
  const v = a.verdict, score = a.score, tone = v ? SCAN_TONE[v.tone] : 'var(--faint)';
  const pc = px.cur || '', fc = a.currencies.accounts || '';
  const ring = '<div class="scn-ring"><svg width="148" height="148" viewBox="0 0 148 148" aria-hidden="true"><circle class="bg" cx="74" cy="74" r="64"/><circle class="fg" cx="74" cy="74" r="64" style="stroke:' + tone + ';stroke-dasharray:' + CIRC.toFixed(1) + ';stroke-dashoffset:' + (CIRC * (1 - (score === null ? 0 : score / 10))).toFixed(1) + '"/></svg>' +
    '<div class="mid"><b>' + (score === null ? '–' : scanFmt(score)) + '</b><span>sur 10</span></div></div>';
  const verdict = v
    ? '<h3>' + esc(v.t) + '</h3><p>' + esc(v.d) + '</p>' + scanGaugeHtml(score)
    : '<h3>Note non calculée</h3><p>Trop peu de ratios disponibles pour ce titre (' + a.available + ' sur ' + a.total + '). Les ratios connus restent affichés ci-dessous.</p>';
  const counts = '<div class="scn-counts"><span class="g"><i></i>' + a.counts.g + ' bons</span><span class="a"><i></i>' + a.counts.a + ' moyens</span><span class="r"><i></i>' + a.counts.r + ' mauvais</span><span class="n">' + a.available + ' ratios sur ' + a.total + ' disponibles</span></div>';
  const priceAt = o.priceAt || q.priceAt;
  return (o.banner || '') + '<section class="card card-pad scn-company"><div class="scn-top"><div><h2>' + esc(q.name) + '</h2><div class="scn-meta">' + esc(q.symbol) + (q.exchange ? ' · ' + esc(q.exchange) : '') + ' · cours en ' + esc(pc) + (fc && fc !== pc ? ' · comptes en ' + esc(fc) : '') + '</div></div>' +
    '<div class="scn-price"><b>' + esc(fmtMoney(px.price, pc || 'EUR')) + '</b><span>' + (priceAt ? 'Dernier cours · ' + esc(fmtDate(priceAt.slice(0, 10))) : '') + '</span></div></div>' +
    '<div class="scn-hero">' + ring + '<div class="scn-verdict">' + verdict + scanSubHtml(a) + counts + '</div></div>' + scanCapsHtml(a) +
    '<div class="btn-row scn-actions">' + (o.actions || '') + '<span class="scn-age">Comptes récupérés le ' + esc(fmtDateTime(c.at)) + (scanIsOld(c) ? ' · <b>plus de 24 h</b>' : '') + '</span></div></section>' +
    a.groups.map((g, i) => '<section class="card scn-group"><div class="scn-ghead"><h3><span class="num">' + (i + 1) + '</span>' + esc(g.name) + '</h3><span class="scn-w">' + g.weight + ' % de la note</span></div>' + g.ratios.map(scanRatioHtml).join('') + '</section>').join('') +
    '<div class="scn-legend"><span><i style="background:var(--income)"></i><b>Vert — Bon</b> dans la zone saine</span><span><i style="background:var(--warn)"></i><b>Jaune — Moyen</b> acceptable, à surveiller</span><span><i style="background:var(--danger)"></i><b>Rouge — Mauvais</b> hors zone</span></div>' +
    '<div class="scn-note"><b>À garder en tête :</b> la note globale est surtout une note de prix ; la note « Qualité » complète le tableau (une excellente entreprise peut être chère, une médiocre bradée). Elle ne tient pas compte du secteur, de la concurrence ni de l\'avenir : seuils par défaut, non ajustés par secteur (un PER de 25 n\'a pas le même sens en technologie qu\'en industrie). ' +
    'Données : comptes publiés via Yahoo Finance, parfois incomplets ou en retard ; capitalisation estimée à partir du nombre d\'actions du dernier bilan. Outil de tri, pas un conseil d\'achat.' +
    (a.notes.length ? '<ul>' + a.notes.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '') + '</div>';
}
function scanMethodHtml() {
  const W = Scanner.WEIGHTS, rows = Scanner.GROUPS.map((g) => '<div class="scn-wrow"><span>' + esc(g.name.replace(' · 3 ans', '')) + '</span><div class="wbar"><i style="width:' + (W[g.key] * 2.5) + '%"></i></div><b>' + W[g.key] + ' %</b></div>').join('');
  return '<details class="card card-pad scn-method"><summary>Comment ça marche</summary>' +
    '<p>Pour chaque titre : (1) vous tapez le ticker, (2) l\'application récupère bilans, résultats et flux de trésorerie, (3) les 15 ratios sont calculés et comparés à leurs seuils — vert = 2 points, jaune = 1, rouge = 0 —, (4) les points sont pondérés par groupe et ramenés sur 10. En plus de la note globale, une note « Prix » et une note « Qualité » sont affichées séparément ; et un point faible grave (dette nette supérieure à 4× l\'EBITDA, intérêts couverts moins de 2 fois, cash libre cumulé négatif sur 3 ans) plafonne la note à 5/10. Les ratios indisponibles (« n/d ») sont exclus et les poids rééquilibrés ; sous 7 ratios disponibles, aucune note n\'est donnée.</p>' +
    '<h4>Pondération</h4><div class="scn-weights">' + rows + '</div>' +
    '<h4>Lecture de la note</h4><table class="scn-scale-t"><tr><td style="color:var(--income)">9 – 10</td><td><b>Très bon marché</b> — nettement sous ce que les comptes justifient.</td></tr><tr><td style="color:var(--income)">7 – 8,9</td><td><b>Bon marché</b> — prix attractif par rapport aux fondamentaux.</td></tr><tr><td style="color:#c9a227">5 – 6,9</td><td><b>Prix juste</b> — ni décote ni prime excessive.</td></tr><tr><td style="color:var(--warn)">3 – 4,9</td><td><b>Cher</b> — le prix intègre déjà beaucoup d\'attentes.</td></tr><tr><td style="color:var(--danger)">0 – 2,9</td><td><b>Très cher / exagéré</b> — prix déconnecté des comptes actuels.</td></tr></table></details>';
}

function scanPaint() { const p = document.getElementById('page'); if (p && view.page === 'scanner') renderScanner(p); }

function renderScanner(host) {
  const held = []; state.holdings.forEach((h) => { const t = scanHoldingKey(h); if (t && Engine.category(h) !== 'etf' && !held.includes(t)) held.push(t); });
  const chip = (t, on) => '<button class="scn-chip' + (on ? ' on' : '') + '" type="button" data-scn="' + esc(t) + '">' + esc(t) + '</button>';
  const examples = ['ABBN.SW', 'AAPL', 'TTE.PA', 'MC.PA'].filter((t) => !held.includes(t));
  let body = '';
  if (scan.loading) body = '<div class="card card-pad scn-loading" role="status"><div class="spin"></div><p><b>Analyse de ' + esc(scan.sym) + '…</b><span>' + esc(scan.step) + '</span></p></div>';
  else if (scan.err) body = '<div class="scn-err" role="alert"><b>' + (scan.errKind === 'relay' ? 'Relais à mettre à jour' : 'Analyse impossible') + '</b><br>' + esc(scan.err) + (scan.errKind === 'relay' ? '<div class="btn-row" style="margin-top:8px"><button class="btn" type="button" id="scnHelp">Comment faire ?</button></div>' : '') + '</div>';
  else if (scan.res) body = scanResultHtml(scan.data, scan.res, {
    banner: scan.warn ? '<div class="scn-err" role="alert"><b>Mise à jour impossible</b> — ' + esc(scan.warn) + '<br>Dernière note connue conservée (comptes du ' + esc(fmtDateTime(scan.data.at)) + ').</div>' : '',
    actions: '<button class="btn primary" type="button" id="scnAdd">' + icon('plus') + 'Ajouter au portefeuille</button><button class="btn" type="button" id="scnRef">Actualiser les comptes</button>' });
  else body = '<div class="card card-pad scn-intro"><h3>Un actif, quinze ratios, une note de prix</h3><p>Entrez un ticker ou choisissez un de vos actifs : l\'analyse récupère ses comptes et note <b>15 ratios</b> en vert, jaune ou rouge, puis donne une <b>note de prix sur 10</b> — bon marché ou exagéré, <b>par rapport à ses propres comptes</b>. Les notes de vos actions apparaissent aussi dans la colonne « Note /10 » de votre portefeuille.</p></div>';
  host.innerHTML = '<div id="scnHost">' + pageHead('Scanner d\'actions', 'Ratios, note de prix et verdict à partir des comptes publiés') +
    '<section class="card card-pad scn-search"><form id="scnForm" class="scn-row" autocomplete="off"><label class="scn-box">' + icon('scan') + '<input id="scnIn" type="text" placeholder="Ticker ou nom — ex. ABBN.SW, AAPL, TTE.PA, Air Liquide" autocapitalize="characters" spellcheck="false" value="' + esc(scan.input) + '" aria-label="Ticker à analyser"></label>' +
    '<button class="btn primary" type="submit" id="scnGo"' + (scan.loading ? ' disabled' : '') + '>Analyser</button></form>' +
    (held.length ? '<div class="scn-chips"><span>Mes actifs :</span>' + held.slice(0, 12).map((t) => chip(t, scan.sym === t.toUpperCase())).join('') + '</div>' : '') +
    '<div class="scn-chips"><span>Exemples :</span>' + examples.map((t) => chip(t, scan.sym === t)).join('') + '</div></section>' +
    '<div class="scn-body">' + body + '</div>' + scanMethodHtml() + '</div>';
  const f = host.querySelector('#scnForm'); f.onsubmit = (e) => { e.preventDefault(); scanRun(host.querySelector('#scnIn').value); };
  host.querySelectorAll('[data-scn]').forEach((b) => b.onclick = () => scanRun(b.dataset.scn));
  const add = host.querySelector('#scnAdd'); if (add) add.onclick = () => { openHoldingModal(null); const t = document.getElementById('hTicker'); if (t) { t.value = scan.data.q.symbol; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); } };
  const ref = host.querySelector('#scnRef'); if (ref) ref.onclick = () => scanRun(scan.sym, true);
  const help = host.querySelector('#scnHelp'); if (help) help.onclick = () => openRelayUpdateHelp();
}

/* ==================================================================
   PORTEFEUILLE : colonne « Note /10 », fiche détaillée, synthèse en haut, bandeau « Total du portefeuille » en bas
   ================================================================== */
const scanMemo = new Map(), scanBusy = new Set();         // mémo du calcul (vidé à chaque affichage) ; actifs en cours d'analyse
const scanMemoClear = () => scanMemo.clear();
/* Symbole Yahoo d'un actif du portefeuille (son ticker) ; null s'il n'y a qu'un ISIN : Yahoo ne publie pas de comptes par ISIN. */
function scanHoldingKey(h) { const t = String(h.ticker || '').trim().toUpperCase(); return t && !Market.isISIN(t) ? t : null; }
/* Note d'un actif d'après les comptes en cache, avec SON cours actuel du portefeuille (le cours bouge chaque jour, les comptes non).
   Renvoie null si l'actif n'a jamais été analysé. */
function scanHoldingScore(h) {
  const key = scanHoldingKey(h), e = key && scanEntry(key); if (!e) return null;
  const same = h.price > 0 && (!h.currency || h.currency === e.q.currency);           // cours du portefeuille utilisé seulement s'il est dans la devise de la cotation analysée
  const mk = key + '|' + e.at + '|' + (same ? h.price : '');
  let a = scanMemo.get(mk); if (!a) { a = scanCompute(e, same ? { price: h.price, cur: h.currency || e.q.currency } : null); scanMemo.set(mk, a); }
  return { key, e, a, score: a.score, old: scanIsOld(e) };
}
const scanDay = (e) => new Date(e.at).toISOString().slice(0, 10);

/* Contenu de la cellule « Note /10 » du tableau. */
function scanCellHtml(h) {
  if (Engine.category(h) === 'etf') return '<span class="muted" title="Un ETF n\'a pas de comptes d\'entreprise à noter">—</span>';
  const key = scanHoldingKey(h); if (!key) return '<span class="muted" title="Renseignez le ticker boursier de cet actif pour pouvoir l\'analyser">—</span>';
  const r = scanHoldingScore(h);
  if (!r) return scanBusy.has(h.id) ? '<span class="muted">Analyse…</span>' : '<span class="muted">—</span> <button class="scn-an" type="button" data-act="scn-run" title="Récupérer les comptes et calculer la note">Analyser</button>';
  const date = 'Note du ' + fmtDate(scanDay(r.e)) + (r.old ? ' — comptes de plus de 24 h, ouvrez la fiche pour actualiser' : '');
  if (r.score === null) return '<button class="scn-np n" type="button" data-act="scn-open" title="Données insuffisantes pour noter cet actif. ' + esc(date) + '">n/d</button>';
  return '<button class="scn-np ' + Scanner.tone(r.score) + (r.old ? ' old' : '') + '" type="button" data-act="scn-open" title="' + esc(date) + '">' + scanFmt(r.score) + '</button>';
}
/* Clic sur une cellule du tableau : ouvrir la fiche, ou lancer l'analyse d'un actif non encore analysé. */
async function scanTableAction(act, id) {
  const h = holdingById(id); if (!h) return;
  if (act === 'scn-open') return openScanSheet(id);
  if (act !== 'scn-run' || scanBusy.has(id)) return;
  scanBusy.add(id); renderPage();
  const r = await scanFetch(scanHoldingKey(h)); scanBusy.delete(id);
  if (r.err && !r.entry) toast((h.name || h.ticker) + ' : ' + scanErrText(r.err), { error: true, ms: 9000 });
  renderPage();
}

/* ---------- fiche détaillée d'un actif ---------- */
async function openScanSheet(hid) {
  const h = holdingById(hid), key = h && scanHoldingKey(h);
  if (!key) { toast('Renseignez d\'abord le ticker boursier de cet actif (fiche → Modifier).', { error: true }); return; }
  const m = openModal('<div id="scnSheet" class="scn-sheet"></div>', { wide: true }), box = () => m.querySelector('#scnSheet');
  const st = { loading: false, err: null };
  const paint = () => {
    const el = box(); if (!el) return;                                          // fenêtre fermée pendant le chargement
    const r = scanHoldingScore(h);
    if (!r) { el.innerHTML = '<h2>Note de prix</h2>' + (st.loading ? '<div class="card card-pad scn-loading" role="status"><div class="spin"></div><p><b>Analyse de ' + esc(h.name || key) + '…</b><span>Récupération du cours et des comptes…</span></p></div>'
        : '<div class="scn-err" role="alert"><b>Analyse impossible</b><br>' + esc(scanErrText(st.err)) + '</div><div class="btn-row" style="margin-top:10px"><button class="btn primary" type="button" id="scnRefresh">Réessayer</button></div>'); wire(); return; }
    const banner = st.err ? '<div class="scn-err" role="alert"><b>Mise à jour impossible</b> — ' + esc(scanErrText(st.err)) + '<br>Dernière note connue conservée : <b>' + (r.score === null ? 'non calculée' : scanFmt(r.score) + ' / 10') + '</b> (comptes du ' + esc(fmtDateTime(r.e.at)) + ').</div>' : '';
    el.innerHTML = '<h2>Note de prix · ' + esc(h.name || h.displayTicker || key) + '</h2>' + scanResultHtml(r.e, r.a, { banner, priceAt: h.price > 0 ? h.priceAt : null,
      actions: '<button class="btn primary" type="button" id="scnRerun" title="Recalcule la note avec les comptes en cache et le cours actuel de votre portefeuille">' + (st.loading ? 'Analyse…' : 'Relancer le test') + '</button><button class="btn" type="button" id="scnRefresh" title="Retélécharge les comptes publiés">Actualiser</button>' });
    wire();
  };
  const wire = () => {
    const re = box() && box().querySelector('#scnRerun'), rf = box() && box().querySelector('#scnRefresh');
    if (re) re.onclick = () => { scanMemoClear(); paint(); renderPage(); toast('Test relancé avec le cours actuel.'); };
    if (rf) rf.onclick = () => load(true);
  };
  const load = async (force) => {
    st.loading = true; st.err = null; paint();
    const r = await scanFetch(key, force); st.loading = false; st.err = r.err || null; scanMemoClear(); paint(); renderPage();     // la page derrière la fenêtre affiche la note à jour
  };
  paint();
  if (scanIsOld(scanEntry(key))) load(false);                                    // jamais analysé ou comptes de plus de 24 h : actualisation ; en cas d'échec, la dernière note reste affichée
}

/* ---------- synthèse en haut du portefeuille ---------- */
/* Positions à noter de la vue courante : actions (et actifs non classés) ; les ETF n'ont pas de comptes d'entreprise. */
function scanPortfolioRows() {
  const hs = visibleHoldings().filter((h) => Engine.category(h) !== 'etf');
  return hs.map((h) => { const r = scanHoldingScore(h), v = Engine.value(h); return { h, r, name: h.name || h.displayTicker || h.ticker || '?', score: r ? r.score : null, value: v === null ? null : convert(v, h.currency) }; });
}
function scanSummaryHtml() {
  scanMemoClear();
  const rows = scanPortfolioRows(), st = Scanner.portfolioStats(rows), etf = visibleHoldings().length - rows.length;
  if (!rows.length) return '';
  const todo = rows.filter((x) => scanHoldingKey(x.h) && (!x.r || x.r.old)).length;
  const dot = (t, n) => '<span class="scn-dot ' + t + '"><i></i>' + n + '</span>';
  const tn = (s) => (s === null ? '' : ' ' + Scanner.tone(s));
  return '<section class="card card-pad scn-sum" id="scnSum"><div class="scn-sum-h"><h3>Note de prix du portefeuille</h3><div class="btn-row">' +
    (todo ? '<button class="btn" type="button" id="scnAll">' + (rows.some((x) => !x.r) ? 'Analyser les actifs non notés' : 'Actualiser les notes') + ' (' + todo + ')</button>' : '') + '<button class="btn" type="button" data-go="scanner">Scanner</button></div></div>' +
    '<div class="scn-sum-grid"><div><span>Note moyenne pondérée</span><b class="' + tn(st.weighted).trim() + '">' + (st.weighted === null ? '—' : scanFmt(st.weighted)) + '</b><small>' + (st.weighted === null ? 'aucun actif noté' : '/ 10 · ' + esc(Scanner.verdictFor(st.weighted).t) + ' · pondérée par la valeur') + '</small></div>' +
    '<div><span>Note moyenne simple</span><b class="' + tn(st.simple).trim() + '">' + (st.simple === null ? '—' : scanFmt(st.simple)) + '</b><small>/ 10 · tous les actifs notés comptent autant</small></div>' +
    '<div><span>Actifs notés</span><b>' + st.rated + ' <em>sur ' + st.total + '</em></b><small>' + (etf ? etf + ' ETF non notable(s) · ' : '') + 'actions et actifs non classés</small></div>' +
    '<div><span>Répartition</span><b class="scn-dots">' + dot('g', st.counts.g) + dot('a', st.counts.a) + dot('r', st.counts.r) + '</b><small>vert ≥ 7 · jaune 5 à 6,9 · rouge &lt; 5</small></div></div>' +
    (st.unrated.length ? '<p class="scn-sum-note"><b>Non notés (exclus du calcul) :</b> ' + st.unrated.map(esc).join(', ') + '.</p>' : '') +
    (st.unweighted.length ? '<p class="scn-sum-note">Sans valeur de position, exclus de la moyenne pondérée : ' + st.unweighted.map(esc).join(', ') + '.</p>' : '') +
    (rows.some((x) => x.r && x.r.old) ? '<p class="scn-sum-note">Certaines notes datent de plus de 24 h (pastille en pointillés) : « Actualiser » les met à jour ; en cas d\'échec, la dernière note connue est conservée.</p>' : '') + '</section>';
}
function wireScanSummary(host) {
  const b = host.querySelector('#scnAll'); if (!b) return;
  b.onclick = async () => {
    const todo = scanPortfolioRows().filter((x) => scanHoldingKey(x.h) && (!x.r || x.r.old)).map((x) => ({ key: scanHoldingKey(x.h), name: x.name }));
    const seen = new Set(), list = todo.filter((x) => !seen.has(x.key) && seen.add(x.key)), failed = []; let stop = null;
    b.disabled = true;
    for (let i = 0; i < list.length && !stop; i++) {
      b.textContent = 'Analyse ' + (i + 1) + ' / ' + list.length + '…';
      const r = await scanFetch(list[i].key, true);
      if (r.err) { failed.push(list[i].name + ' (' + scanErrText(r.err).replace(/\s*\(.*$/, '').replace(/\s+/g, ' ').slice(0, 110) + ')'); if (r.err.rate || r.err.fatal || r.err.oldRelay) stop = r.err; }
      if (i < list.length - 1) await new Promise((ok) => setTimeout(ok, 300));            // petite pause : ménage le relais et Yahoo
    }
    renderPage();
    if (failed.length) toast(failed.length + ' actif(s) non mis à jour — dernière note conservée : ' + failed.slice(0, 3).join(' ; ') + (failed.length > 3 ? '…' : ''), { error: true, ms: 12000 });
    else toast('Notes mises à jour : ' + list.length + ' actif(s).');
  };
  host.querySelectorAll('#scnSum [data-go]').forEach((x) => x.onclick = () => go(x.dataset.go));
}

/* ---------- bandeau « Total du portefeuille » (tout en bas du portefeuille et de la répartition) ---------- */
function scanBandHtml() {
  scanMemoClear();
  const ids = visibleIds(), pv = Engine.portfolioValue(state, convert, ids), perf = Engine.performance(state, convert, ids);
  const div = Engine.receivedBetween(state, '2000-01-01', todayISO(), 'gross', convert, ids).verified.total;
  const rows = scanPortfolioRows(), st = Scanner.portfolioStats(rows), sc = st.weighted, v = sc === null ? null : Scanner.verdictFor(sc);
  const cls = (x) => (x >= 0 ? 'pos' : 'neg'), mask = state.settings.hideNumbers ? ' hide-nums' : '';
  return '<section class="card card-pad scn-band' + mask + '" id="scnBand"><h3>Total du portefeuille</h3><div class="scn-band-grid">' +
    '<div class="sens"><span>Valeur totale</span><b>' + (pv.count ? money(pv.total, 0) : '—') + '</b></div>' +
    '<div class="sens"><span>Performance totale</span><b class="' + (perf.count ? cls(perf.gain) : '') + '">' + (perf.count ? (perf.gain >= 0 ? '+' : '') + money(perf.gain, 0) + ' <em>' + fmtPct(perf.pct, 1, true) + '</em>' : '—') + '</b></div>' +
    '<div class="sens"><span>Dividendes totaux perçus</span><b>' + money(div, 0) + '</b></div>' +
    '<div class="scn-band-score"><span>Note moyenne pondérée</span><b class="' + (sc === null ? '' : Scanner.tone(sc)) + '">' + (sc === null ? '—' : scanFmt(sc) + ' <em>/ 10</em>') + '</b>' + (v ? '<strong>' + esc(v.t) + '</strong>' : '') + '</div></div>' +
    (sc === null ? '<p class="scn-sum-note">Aucun actif noté pour l\'instant : lancez l\'analyse de vos actions (colonne « Note /10 » du portefeuille).</p>' : scanGaugeHtml(sc)) +
    '<p class="scn-sum-note">' + (sc === null ? '' : 'Moyenne des notes pondérée par la valeur des positions : ' + st.weightedN + ' actif(s) sur ' + st.total + '. ') + (st.unrated.length ? 'Non notés, exclus : ' + st.unrated.map(esc).join(', ') + '.' : '') + '</p></section>';
}
