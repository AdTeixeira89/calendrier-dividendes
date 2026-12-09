/* ==================================================================
   scannerui.js — page « Scanner » : tapez un ticker (ou choisissez un de vos actifs), l'application récupère les comptes publiés
   (Yahoo Finance via le relais), calcule 15 ratios, les note en vert / jaune / rouge et donne une note de prix sur 10.
   Le calcul est dans scanner.js (pur, testé). Rien n'est enregistré dans votre portefeuille : les comptes sont seulement mis en cache
   12 h dans ce navigateur pour éviter de rappeler Yahoo.
   ================================================================== */
const SCAN_KEY = 'scanner_v1', SCAN_TTL = 12 * 3600 * 1000;
const scan = { input: '', sym: null, loading: false, step: '', err: null, errKind: null, data: null, res: null };

function scanCacheGet(sym) { try { const c = (JSON.parse(localStorage.getItem(SCAN_KEY)) || {})[sym]; return c && Date.now() - c.at < SCAN_TTL ? c : null; } catch (e) { return null; } }
function scanCachePut(sym, c) {
  try {
    const all = JSON.parse(localStorage.getItem(SCAN_KEY)) || {}; all[sym] = c;
    Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(25).forEach((k) => delete all[k]);        // 25 titres au plus
    localStorage.setItem(SCAN_KEY, JSON.stringify(all));
  } catch (e) { /* stockage indisponible : l'analyse fonctionne quand même */ }
}
/* Unités de la devise `to` pour 1 unité de `from` (taux BCE de l'application) ; null si inconnu. */
function scanFx(from, to) { if (from === to) return 1; const a = fxNow(from), b = fxNow(to); return a && b ? b / a : null; }
function scanCompute(c) { return Scanner.analyze(c.f, { price: c.q.price, priceCur: c.q.currency, divs: c.q.divs, fxRate: scanFx }); }

async function scanRun(input, force) {
  const sym = String(input || '').trim().toUpperCase(); if (!sym) return;
  scan.input = sym; scan.sym = sym; scan.err = null; scan.errKind = null; scan.loading = true; scan.step = 'Récupération du cours…'; scan.res = null; scan.data = null; scanPaint();
  try {
    let c = force ? null : scanCacheGet(sym);
    if (!c) {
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
      scan.step = 'Récupération des comptes…'; scanPaint();
      const f = await market.fetchFundamentals(asset.symbol);
      c = { at: Date.now(), f, q: { symbol: asset.symbol, name: asset.name || asset.symbol, price: asset.price, priceAt: asset.priceAt, currency: asset.currency, exchange: asset.exchange, divs: asset.dividends || [] } };
      scanCachePut(sym, c);
    }
    scan.step = 'Calcul des 15 ratios…'; scan.data = c; scan.res = scanCompute(c);
  } catch (e) { scan.err = e.message || String(e); scan.errKind = e.oldRelay ? 'relay' : e.kind || null; }
  scan.loading = false; scanPaint();
}

const SCAN_LABEL = { g: 'Bon', a: 'Moyen', r: 'Mauvais' };
const SCAN_TONE = { g: 'var(--income)', y: '#c9a227', a: 'var(--warn)', r: 'var(--danger)' };

function scanRatioHtml(r) {
  const sub = r.s ? r.basis : r.why || 'donnée indisponible';
  return '<div class="scn-ratio"><div class="scn-rinfo"><div class="scn-rname">' + esc(r.name) + '</div><div class="scn-rthr">' + esc(r.thr) + '</div>' + (sub ? '<div class="scn-rbasis">' + esc(sub) + '</div>' : '') + '</div>' +
    '<div class="scn-rval' + (r.s ? '' : ' nd') + '">' + esc(r.text) + '</div><div class="scn-pill ' + (r.s || 'n') + '">' + (r.s ? SCAN_LABEL[r.s] : 'n/d') + '</div></div>';
}
function scanResultHtml() {
  const c = scan.data, a = scan.res, q = c.q, CIRC = 2 * Math.PI * 64;
  const v = a.verdict, score = a.score, tone = v ? SCAN_TONE[v.tone] : 'var(--faint)';
  const pc = q.currency || '', fc = a.currencies.accounts || '';
  const ring = '<div class="scn-ring"><svg width="148" height="148" viewBox="0 0 148 148" aria-hidden="true"><circle class="bg" cx="74" cy="74" r="64"/><circle class="fg" cx="74" cy="74" r="64" style="stroke:' + tone + ';stroke-dasharray:' + CIRC.toFixed(1) + ';stroke-dashoffset:' + (CIRC * (1 - (score === null ? 0 : score / 10))).toFixed(1) + '"/></svg>' +
    '<div class="mid"><b>' + (score === null ? '–' : String(score.toFixed(1)).replace('.', ',')) + '</b><span>sur 10</span></div></div>';
  const verdict = v
    ? '<h3>' + esc(v.t) + '</h3><p>' + esc(v.d) + '</p><div class="scn-scale"><div class="bar"><i style="left:' + (score * 10) + '%"></i></div><div class="lab"><span>0 · Prix exagéré</span><span>5 · Prix juste</span><span>10 · Très bon marché</span></div></div>'
    : '<h3>Note non calculée</h3><p>Trop peu de ratios disponibles pour ce titre (' + a.available + ' sur ' + a.total + '). Les ratios connus restent affichés ci-dessous.</p>';
  const counts = '<div class="scn-counts"><span class="g"><i></i>' + a.counts.g + ' bons</span><span class="a"><i></i>' + a.counts.a + ' moyens</span><span class="r"><i></i>' + a.counts.r + ' mauvais</span><span class="n">' + a.available + ' ratios sur ' + a.total + ' disponibles</span></div>';
  const age = Math.round((Date.now() - c.at) / 60000);
  return '<section class="card card-pad scn-company"><div class="scn-top"><div><h2>' + esc(q.name) + '</h2><div class="scn-meta">' + esc(q.symbol) + (q.exchange ? ' · ' + esc(q.exchange) : '') + ' · cours en ' + esc(pc) + (fc && fc !== pc ? ' · comptes en ' + esc(fc) : '') + '</div></div>' +
    '<div class="scn-price"><b>' + esc(fmtMoney(q.price, pc || 'EUR')) + '</b><span>' + (q.priceAt ? 'Dernier cours · ' + esc(fmtDate(q.priceAt.slice(0, 10))) : '') + '</span></div></div>' +
    '<div class="scn-hero">' + ring + '<div class="scn-verdict">' + verdict + counts + '</div></div>' +
    '<div class="btn-row scn-actions"><button class="btn primary" type="button" id="scnAdd">' + icon('plus') + 'Ajouter au portefeuille</button><button class="btn" type="button" id="scnRef">Actualiser les comptes</button>' +
    '<span class="scn-age">Comptes mis en cache ' + (age < 1 ? 'à l\'instant' : age < 120 ? 'il y a ' + age + ' min' : 'il y a ' + Math.round(age / 60) + ' h') + '</span></div></section>' +
    a.groups.map((g, i) => '<section class="card scn-group"><div class="scn-ghead"><h3><span class="num">' + (i + 1) + '</span>' + esc(g.name) + '</h3><span class="scn-w">' + g.weight + ' % de la note</span></div>' + g.ratios.map(scanRatioHtml).join('') + '</section>').join('') +
    '<div class="scn-legend"><span><i style="background:var(--income)"></i><b>Vert — Bon</b> dans la zone saine</span><span><i style="background:var(--warn)"></i><b>Jaune — Moyen</b> acceptable, à surveiller</span><span><i style="background:var(--danger)"></i><b>Rouge — Mauvais</b> hors zone</span></div>' +
    '<div class="scn-note"><b>À garder en tête :</b> la note juge le prix par rapport aux comptes, pas la qualité de l\'entreprise. Seuils par défaut, non ajustés par secteur (un PER de 25 n\'a pas le même sens en technologie qu\'en industrie). ' +
    'Données : comptes publiés via Yahoo Finance, parfois incomplets ou en retard ; capitalisation estimée à partir du nombre d\'actions du dernier bilan. Outil de tri, pas un conseil d\'achat.' +
    (a.notes.length ? '<ul>' + a.notes.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul>' : '') + '</div>';
}
function scanMethodHtml() {
  const W = Scanner.WEIGHTS, rows = Scanner.GROUPS.map((g) => '<div class="scn-wrow"><span>' + esc(g.name.replace(' · 3 ans', '')) + '</span><div class="wbar"><i style="width:' + (W[g.key] * 2.5) + '%"></i></div><b>' + W[g.key] + ' %</b></div>').join('');
  return '<details class="card card-pad scn-method"><summary>Comment ça marche</summary>' +
    '<p>Pour chaque titre : (1) vous tapez le ticker, (2) l\'application récupère bilans, résultats et flux de trésorerie, (3) les 15 ratios sont calculés et comparés à leurs seuils — vert = 2 points, jaune = 1, rouge = 0 —, (4) les points sont pondérés par groupe et ramenés sur 10. Les ratios indisponibles (« n/d ») sont exclus et les poids rééquilibrés ; sous 7 ratios disponibles, aucune note n\'est donnée.</p>' +
    '<h4>Pondération</h4><div class="scn-weights">' + rows + '</div>' +
    '<h4>Lecture de la note</h4><table class="scn-scale-t"><tr><td style="color:var(--income)">9 – 10</td><td><b>Très bon marché</b> — nettement sous ce que les comptes justifient.</td></tr><tr><td style="color:var(--income)">7 – 8,9</td><td><b>Bon marché</b> — prix attractif par rapport aux fondamentaux.</td></tr><tr><td style="color:#c9a227">5 – 6,9</td><td><b>Prix juste</b> — ni décote ni prime excessive.</td></tr><tr><td style="color:var(--warn)">3 – 4,9</td><td><b>Cher</b> — le prix intègre déjà beaucoup d\'attentes.</td></tr><tr><td style="color:var(--danger)">0 – 2,9</td><td><b>Très cher / exagéré</b> — prix déconnecté des comptes actuels.</td></tr></table></details>';
}

function scanPaint() { const p = document.getElementById('page'); if (p && view.page === 'scanner') renderScanner(p); }

function renderScanner(host) {
  const held = []; state.holdings.forEach((h) => { const t = h.ticker && !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(h.ticker) ? h.ticker : null; if (t && h.type !== 'etf' && !held.includes(t)) held.push(t); });
  const chip = (t, on) => '<button class="scn-chip' + (on ? ' on' : '') + '" type="button" data-scn="' + esc(t) + '">' + esc(t) + '</button>';
  const examples = ['ABBN.SW', 'AAPL', 'TTE.PA', 'MC.PA'].filter((t) => !held.includes(t));
  let body = '';
  if (scan.loading) body = '<div class="card card-pad scn-loading" role="status"><div class="spin"></div><p><b>Analyse de ' + esc(scan.sym) + '…</b><span>' + esc(scan.step) + '</span></p></div>';
  else if (scan.err) body = '<div class="scn-err" role="alert"><b>' + (scan.errKind === 'relay' ? 'Relais à mettre à jour' : 'Analyse impossible') + '</b><br>' + esc(scan.err) + (scan.errKind === 'relay' ? '<div class="btn-row" style="margin-top:8px"><button class="btn" type="button" id="scnHelp">Comment faire ?</button></div>' : '') + '</div>';
  else if (scan.res) body = scanResultHtml();
  else body = '<div class="card card-pad scn-intro"><h3>Un actif, quinze ratios, une note de prix</h3><p>Entrez un ticker ou choisissez un de vos actifs : l\'analyse récupère ses comptes et note <b>15 ratios</b> en vert, jaune ou rouge, puis donne une <b>note de prix sur 10</b> — bon marché ou exagéré, <b>par rapport à ses propres comptes</b>.</p></div>';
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
