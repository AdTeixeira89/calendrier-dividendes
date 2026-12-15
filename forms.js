/* ==================================================================
   forms.js — fenêtres de saisie : actif, versement, comptes, suppressions,
   imports (positions CSV/Excel, transactions Trade Republic / autres),
   pré-remplissage de l'historique.
   ================================================================== */

const fld = (label, input, hint, id) => '<div class="field"><label' + (id ? ' for="' + id + '"' : '') + '>' + label + '</label>' + input + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</div>';
const opt = (v, t, sel) => '<option value="' + esc(v) + '"' + (sel ? ' selected' : '') + '>' + esc(t) + '</option>';
const numOrNull = (v) => { if (v === '' || v === null || v === undefined) return null; const n = parseNum(v); return isNaN(n) ? null : n; };

/* Nombre « à la française ou anglaise » : 1 234,56 / 1,234.56 / 12.5 */
function parseNum(raw) {
  if (raw === undefined || raw === null) return NaN;
  let s = String(raw).trim().replace(/\s/g, '').replace(/[€$£]/g, '').replace(/^\u2212/, '-').replace(/^\((.*)\)$/, '-$1');
  if (!s) return NaN;
  const c = s.includes(','), d = s.includes('.');
  if (c && d) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (c) s = s.replace(',', '.');
  // lecture stricte : une date (« 15/03/2026 », « 2026-03-15 ») ou un texte ne doit jamais être lu comme un nombre (« 15 » ou « 2026 »)
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? parseFloat(s) : NaN;
}
function parseDateLoose(raw) {
  const s = String(raw || '').trim(); if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/); if (m) return m[3] + '-' + pad2(m[2]) + '-' + pad2(m[1]);
  m = s.match(/^(\d{4})\/(\d{2})\/(\d{2})/); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  return null;
}

/* ===============================================================
   ACTIF (ajout / modification)
   =============================================================== */
let hDraft = null;
function openHoldingModal(id) {
  const ex = id ? holdingById(id) : null;
  hDraft = ex ? clone(ex) : { id: uid(), ticker: '', displayTicker: '', isin: '', name: '', type: 'stock', quantity: 1, avgCost: null, currency: baseCur(), logo: null, source: 'manual', addedAt: todayISO(),
    account: view.account !== 'all' ? view.account : state.accounts[0].id, dividend: { lastAmount: null, anchorMonth: null, frequency: 'quarterly', dateKind: 'pay', none: false } };
  const d = hDraft, dv = d.dividend || {};
  const payer = !dv.none;
  const m = openModal('<h2>' + (ex ? 'Modifier' : 'Ajouter') + ' un actif</h2><div class="sub">Action ou ETF. Seuls le ticker (ou ISIN) et la quantité sont indispensables.</div>' +
    '<div style="position:relative">' + fld('Nom, ticker ou ISIN', '<input type="text" id="hTicker" value="' + esc(d.ticker) + '" placeholder="ex : Air Liquide, AAPL, AI.PA, FR0000120073" autocomplete="off">',
      'Tapez un nom pour rechercher (Yahoo Finance), ou un ticker : Paris .PA · Amsterdam .AS · Allemagne .DE · Londres .L', 'hTicker') + '<div id="hSuggest" class="dd-panel hide" style="left:0;right:0"></div></div><div id="hSym" style="margin:-4px 0 10px"></div>' +
    (ex ? fld('Cotation', '<select id="hListing">' + opt('', 'Cotée en bourse', d.listing !== 'delisted') + opt('delisted', 'Plus cotée en bourse (radiée, liquidée, rachetée…)', d.listing === 'delisted') + '</select>', 'Une société déclarée « plus cotée » n\'est plus actualisée (plus d\'erreur) et aucun dividende n\'est prévu ; vos versements déjà reçus sont conservés.', 'hListing') : '') +
    (ex ? '<label class="chk" style="margin:-2px 0 10px"><input type="checkbox" id="hMarketOff"' + (d.marketOff ? ' checked' : '') + '><span>Ne pas actualiser le cours (Yahoo ne connaît pas ce titre : je saisis le cours à la main)</span></label>' : '') +
    '<div class="row2">' + fld('Quantité détenue', '<input type="number" id="hQty" min="0" step="any" inputmode="decimal" value="' + esc(d.quantity) + '">', '', 'hQty') +
    fld('Prix de revient unitaire (PRU)' + (ex ? '' : ' *'), '<input type="number" id="hCost" min="0" step="any" inputmode="decimal" value="' + esc(d.avgCost === null ? '' : d.avgCost) + '" placeholder="' + (ex ? 'facultatif' : 'obligatoire') + '">', 'Ce que vous avez payé par titre. Sans PRU, la position compte dans la valeur du portefeuille mais <b>pas</b> dans la plus-value.', 'hCost') + '</div>' +
    (ex ? '' : '<div class="row2">' + fld('Date d\'achat *', '<input type="date" id="hBuyDate" max="' + todayISO() + '">', 'Date de l\'achat (ou du premier achat).', 'hBuyDate') + '<div class="field"><label class="chk"><input type="checkbox" id="hNoPru"><span>Je ne connais pas mon PRU</span></label><label class="chk"><input type="checkbox" id="hNoDate"><span>Je ne connais pas la date d\'achat</span></label></div></div>') +
    '<div class="row2">' + fld('Devise du PRU', '<select id="hCostCur">' + (CURRENCIES.indexOf(d.costCurrency || d.currency) < 0 ? [d.costCurrency || d.currency] : []).concat(CURRENCIES).map((c) => opt(c, c, c === (d.costCurrency || d.currency))).join('') + '</select>', 'Souvent l\'euro, même pour une action cotée en dollars', 'hCostCur') + fld('Cours actuel', '<input type="number" id="hPrice" min="0" step="any" inputmode="decimal" value="' + esc(d.price > 0 ? d.price : '') + '" placeholder="automatique">', d.priceAt ? 'Mis à jour automatiquement (cours du ' + esc(fmtDate(d.priceAt.slice(0, 10))) + ')' : 'Mis à jour par « Actualiser » ; saisie manuelle possible', 'hPrice') + '</div>' +
    '<div class="row2">' + fld('Nom', '<input type="text" id="hName" value="' + esc(d.name) + '">', '', 'hName') + fld('Compte', '<select id="hAcc">' + state.accounts.map((a) => opt(a.id, a.name, a.id === d.account)).join('') + '</select>', '', 'hAcc') + '</div>' +
    '<div class="row2">' + fld('Catégorie', '<select id="hType">' + (ex && Engine.category(d) === 'unknown' ? '<option value="" selected>À classer (à confirmer)</option>' : '') + Object.keys(Engine.TYPES).map((k) => opt(k, Engine.TYPES[k], !(ex && Engine.category(d) === 'unknown') && d.type === k)).join('') + '</select>', 'ETF ou action : un choix manuel est enregistré et jamais écrasé par un import ou une actualisation. Un ETF capitalisant ne verse aucun dividende.', 'hType') +
    fld('Devise', '<select id="hCur">' + (CURRENCIES.indexOf(d.currency) < 0 ? [d.currency] : []).concat(CURRENCIES).map((c) => opt(c, c, c === d.currency)).join('') + '</select>', '', 'hCur') + '</div>' +
    '<div class="row2">' + fld('Secteur', '<select id="hSector"><option value="">Automatique (données de marché)</option>' + Object.keys(SECTOR_FR).map((k) => opt(k, SECTOR_FR[k], d.sector === k)).join('') + (d.sector && !SECTOR_FR[d.sector] ? opt(d.sector, d.sector, true) : '') + '</select>', d.geoLocked ? 'Saisi par vous : jamais écrasé' : 'Récupéré automatiquement, modifiable', 'hSector') +
    fld('Pays', '<input type="text" id="hCountry" list="countryList" value="' + esc(d.country || '') + '" placeholder="automatique"><datalist id="countryList">' + Array.from(new Set(Object.values(Market.COUNTRY_NAME).concat(['ETF multi-pays']))).sort().map((c) => '<option value="' + esc(c) + '">').join('') + '</datalist>', 'Pays de l\'émetteur (d\'après l\'ISIN)', 'hCountry') + '</div>' +
    '<div id="hDivBox"><div class="sec">Dividende</div>' +
    '<div class="btn-row" style="margin-bottom:10px"><button class="btn sm" type="button" id="hFetch">' + icon('refresh') + 'Récupérer automatiquement</button><span class="hint" id="hFetchMsg"></span></div>' +
    fld('Distribution', '<select id="hPays"><option value="1"' + (payer ? ' selected' : '') + '>Verse un dividende</option><option value="0"' + (!payer ? ' selected' : '') + '>Ne verse pas de dividende</option></select>', 'Aucun dividende n\'est jamais inventé : sans données, l\'actif reste « données manquantes ».', 'hPays') +
    '<label class="chk" style="margin:2px 0 8px" title="Pour une position sans relevé du courtier (ex. actions au nominatif pur)"><input type="checkbox" id="hAutoDiv"' + (d.autoDividends ? ' checked' : '') + '><span>Enregistrer automatiquement les dividendes de cette position (calculés d\'après mes achats et ventes datés et le dividende de marché ; marqués « calculé »)</span></label>' +
    '<div id="hDivFields"><div class="row2">' + fld('Dividende par titre (dernier)', '<input type="number" id="hDiv" step="any" inputmode="decimal" value="' + esc(dv.lastAmount === null || dv.lastAmount === undefined ? '' : dv.lastAmount) + '">', '', 'hDiv') +
    fld('Fréquence', '<select id="hFreq">' + ['monthly', 'quarterly', 'semiannual', 'annual'].map((f) => opt(f, FREQ_LABEL[f], dv.frequency === f)).join('') + '</select>', '', 'hFreq') + '</div>' +
    fld('Devise du dividende', '<select id="hDivCur"><option value=""' + (!dv.currency ? ' selected' : '') + '>Même devise que le cours (' + esc(d.currency || '') + ')</option>' + CURRENCIES.filter((c) => c !== d.currency).map((c) => opt(c, c, dv.currency === c)).join('') + '</select>', 'À choisir si la société verse son dividende dans une autre devise que celle de la cotation (ex. HKD pour une action de Hong Kong cotée en euros). Le montant saisi est alors conservé et converti au taux du jour.', 'hDivCur') +
    '<div class="row2">' + fld('Mois d\'un versement', '<select id="hMonth"><option value="">—</option>' + MOIS.map((mm, i) => opt(i + 1, mm, Number(dv.anchorMonth) === i + 1)).join('') + '</select>', 'Les autres mois sont déduits de la fréquence.', 'hMonth') +
    fld('Ce mois correspond à…', '<select id="hKind">' + opt('pay', 'la date de paiement', (dv.dateKind || 'pay') === 'pay') + opt('ex', 'la date de détachement', dv.dateKind === 'ex') + '</select>', 'Les données de marché donnent le détachement ; le paiement est estimé (détachement + délai habituel).', 'hKind') + '</div>' +
    '<div class="row2">' + fld('Jour de paiement (facultatif)', '<select id="hDay"><option value="">Inconnu</option>' + Array.from({ length: 31 }, (_, i) => opt(i + 1, i + 1, Number(dv.payDay) === i + 1)).join('') + '</select>', '', 'hDay') +
    fld('Retenue à la source (%)', '<input type="number" id="hTax" min="0" max="100" step="any" inputmode="decimal" value="' + esc(dv.taxRate === null || dv.taxRate === undefined ? '' : dv.taxRate) + '" placeholder="facultatif">', 'Permet d\'estimer le net.', 'hTax') + '</div>' +
    '<div class="row2">' + fld('Prime de fidélité (%)', '<input type="number" id="hLoyPct" min="0" max="100" step="any" inputmode="decimal" value="' + esc(dv.loyalty && dv.loyalty.pct > 0 ? dv.loyalty.pct : '') + '" placeholder="facultatif (ex. 10)">', 'Ex. Air Liquide : +10 % pour les actions au nominatif détenues depuis 2 ans. Appliquée seulement aux titres détenus assez longtemps (d\'après vos opérations) ; jamais devinée.', 'hLoyPct') +
    fld('…détenus depuis (ans)', '<input type="number" id="hLoyYears" min="0.5" max="20" step="any" inputmode="decimal" value="' + esc(dv.loyalty && dv.loyalty.years > 0 ? dv.loyalty.years : 2) + '">', '', 'hLoyYears') + '</div></div></div>' +
    '<div class="modal-actions"><div class="btn-row">' + (ex ? '<button class="btn" type="button" id="hAnalyze">Analyser les dividendes</button>' : '') + (ex && Engine.category(ex) !== 'etf' ? '<button class="btn" type="button" id="hScan">Note de prix /10</button>' : '') + (ex ? '<button class="btn danger" type="button" id="hDel">' + icon('trash') + 'Supprimer</button>' : '') + (ex ? '<button class="btn" type="button" id="hBuys">Achats…</button>' : '') + (ex && Number(ex.quantity) > 0 ? '<button class="btn" type="button" id="hSell">Vendre / clôturer…</button>' : '') + '</div><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="hSave">Enregistrer</button></div></div>', { wide: true });
  const sync = () => {
    const acc = $('#hType', m).value === 'etf_acc', none = $('#hPays', m).value === '0';
    $('#hDivBox', m).classList.toggle('hide', false);
    $('#hPays', m).disabled = acc; if (acc) $('#hPays', m).value = '0';
    $('#hDivFields', m).classList.toggle('hide', acc || $('#hPays', m).value === '0');
    $('#hFetch', m).disabled = !state.settings.relayUrl;
    $('#hFetchMsg', m).textContent = state.settings.relayUrl ? '' : 'Relais de données non configuré (Paramètres).';
  };
  $('#hType', m).onchange = sync; $('#hPays', m).onchange = sync; sync();
  $('#hFetch', m).onclick = () => fetchIntoHoldingForm(m);
  wireTickerSearch(m);
  if (ex && Market.isISIN(ex.isin || ex.ticker)) {
    const box = $('#hSym', m), pick = (x) => { $('#hTicker', m).value = x.symbol; fetchIntoHoldingForm(m); };
    if (ex.marketError || !(ex.price > 0)) showSymbolSuggestions(box, ex.isin || ex.ticker, ex.name, pick);
    else if (state.settings.relayUrl) { box.innerHTML = '<button type="button" class="btn sm ghost" id="hSymMore">Voir les autres cotations de cet ISIN (ex. en euros)</button>'; $('#hSymMore', m).onclick = () => showSymbolSuggestions(box, ex.isin || ex.ticker, ex.name, pick); }
  }
  if (ex) $('#hDel', m).onclick = () => { closeModal(); confirmDeleteHoldings([ex.id]); };
  if (ex && $('#hScan', m)) $('#hScan', m).onclick = () => { closeModal(); openScanSheet(ex.id); };
  if (ex && $('#hAnalyze', m)) $('#hAnalyze', m).onclick = () => { closeModal(); runDividendAnalysis({ ids: new Set([ex.id]) }); };
  if (ex && $('#hBuys', m)) $('#hBuys', m).onclick = () => { closeModal(); openBuysModal(ex.id); };
  if (ex && $('#hSell', m)) $('#hSell', m).onclick = () => { closeModal(); openSellModal(ex.id); };
  $('#hSave', m).onclick = () => saveHoldingForm(m, ex);
}

function wireTickerSearch(m) {
  const input = $('#hTicker', m), list = $('#hSuggest', m); let t;
  input.addEventListener('input', () => {
    clearTimeout(t); const q = input.value.trim();
    if (q.length < 2 || !state.settings.relayUrl || Market.isISIN(q)) { list.classList.add('hide'); return; }
    t = setTimeout(async () => {
      try {
        const res = (await market.search(q)).filter((x) => !x.quoteType || ['EQUITY', 'ETF'].indexOf(x.quoteType) >= 0).slice(0, 7);
        if (!res.length) { list.classList.add('hide'); return; }
        list.innerHTML = res.map((r) => '<button type="button" class="nav-link" data-sym="' + esc(r.symbol) + '" data-nm="' + esc(r.longname || r.shortname || '') + '" data-ty="' + esc(r.quoteType || '') + '"><span><b>' + esc(r.symbol) + '</b> <span class="muted">' + esc(r.shortname || r.longname || '') + ' · ' + esc(r.exchDisp || r.exchange || '') + '</span></span></button>').join('');
        list.classList.remove('hide');
        $$('[data-sym]', list).forEach((b) => b.onclick = () => { input.value = b.dataset.sym; if (!$('#hName', m).value) $('#hName', m).value = b.dataset.nm; if (b.dataset.ty === 'ETF') $('#hType', m).value = 'etf_dist'; list.classList.add('hide'); $('#hType', m).dispatchEvent(new Event('change')); fetchIntoHoldingForm(m); });
      } catch (e) { list.classList.add('hide'); }
    }, 300);
  });
  input.addEventListener('blur', () => setTimeout(() => list.classList.add('hide'), 200));
}
async function fetchIntoHoldingForm(m) {
  const msg = $('#hFetchMsg', m), t = $('#hTicker', m).value.trim();
  if (!t) { msg.textContent = 'Renseignez d\'abord un ticker.'; return; }
  msg.textContent = 'Récupération…';
  try {
    const a = await market.fetchAsset(t, $('#hName', m).value);
    const tmp = { dividend: {}, type: $('#hType', m).value, ticker: t };
    Market.applyToHolding(tmp, a, todayISO());
    $('#hTicker', m).value = a.symbol;
    if (a.name && !$('#hName', m).value) $('#hName', m).value = a.name;
    if (a.currency) { $('#hCur', m).value = a.currency; if (!$('#hCost', m).value) $('#hCostCur', m).value = a.currency; }
    if (a.price > 0) { $('#hPrice', m).value = a.price; hDraft.priceAt = a.priceAt; }
    if ($('#hType', m).value !== tmp.type && !hDraft.typeLocked) $('#hType', m).value = tmp.type;
    const d = tmp.dividend;
    $('#hPays', m).value = d.none ? '0' : '1';
    if (!d.none) { $('#hDiv', m).value = d.lastAmount; $('#hFreq', m).value = d.frequency === 'irregular' ? 'quarterly' : d.frequency; $('#hMonth', m).value = d.anchorMonth; $('#hKind', m).value = d.dateKind || 'pay'; }
    hDraft.dividend.history = d.history; hDraft.dividend.updatedAt = d.updatedAt; hDraft.dividend.payDayApi = d.payDayApi || null;
    $('#hType', m).dispatchEvent(new Event('change'));
    const used = 'Cote utilisée : ' + a.symbol + (a.exchange ? ' · ' + a.exchange : '') + (a.currency ? ' · ' + a.currency : '') + (a.name ? ' · ' + a.name : '') + (Market.isISIN(t) ? ' (même ISIN que votre courtier : c\'est le même titre, même si la place de cotation diffère de celle de votre courtier, par exemple SIX)' : '. Vérifiez que c\'est bien votre titre (ISIN, devise, place de cotation) : un même ticker peut désigner un autre produit ailleurs, par exemple une version américaine d\'un ETF européen.');
    msg.textContent = (d.none ? 'Aucun dividende récent trouvé : actif marqué « sans dividende ». ' : '✓ Données récupérées (paiement estimé d\'après l\'historique). ') + used;
  } catch (e) { msg.textContent = '✗ ' + e.message; }
}
/* LIQUIDITÉS : un achat saisi dans l'application est déduit du solde du portefeuille (prix × quantité + frais, converti en devise de base au taux du jour).
   La vente fait l'inverse : son produit net (prix × quantité − frais) est ajouté au solde.
   L'opération est simplement marquée (cashBase / cashAt) : le solde est recalculé à partir des données (Engine.cashBalance) ; supprimer l'achat rend les liquidités.
   Ignoré si le portefeuille n'a pas de liquidités suivies, ou si l'achat est antérieur à la saisie des liquidités (déjà déduit du montant saisi), ou si le taux de change manque.
   Retourne un message court à afficher, ou ''. */
function cashOnBuy(txId, holdingId, amount, cur, date) { return cashOnFlow(state.transactions.find((x) => x.id === txId), holdingId, amount, cur, date, -1); }
function cashOnSale(txId, holdingId, amount, cur, date) { return cashOnFlow(state.transactions.find((x) => x.id === txId), holdingId, amount, cur, date, 1); }
/* Dividende reçu saisi à la main : le NET (à défaut brut − retenue − frais) est ajouté au solde à la date de paiement (un versement futur n'est compté qu'à son arrivée). */
function cashOnDividend(p) {
  const net = p.net != null ? Number(p.net) : Number(p.gross) - (Number(p.tax) || 0) - (Number(p.fees) || 0);
  return cashOnFlow(p, p.holdingId, net, p.currency, p.payDate || p.exDate, 1);
}
function cashOnFlow(tx, holdingId, amount, cur, date, sign) {
  const h = holdingById(holdingId) || (state.archive || []).find((x) => x.id === holdingId), a = h && state.accounts.find((x) => x.id === h.account);
  if (!a || !a.cash || !tx || !(Number(amount) > 0)) return '';
  const c = a.cash; if (!(Number(c.amount) > 0) && !(Number(c.monthly) > 0)) return '';
  if (c.asOf && date && date < c.asOf) return '';
  const base = convert(Number(amount), cur || 'EUR'); if (base === null || !(base > 0)) return ' Liquidités non modifiées : taux de change ' + (cur || '') + ' indisponible.';
  tx.cashBase = Math.round(base * 100) / 100; tx.cashAt = new Date().toISOString();
  const b = Engine.cashBalance(state, a, todayISO());
  return ' Liquidités « ' + (a.name || '') + ' » : ' + (sign > 0 ? '+' : '−') + fmtMoney(tx.cashBase, baseCur()) + ' → ' + fmtMoney(b.amount, baseCur()) + (b.short > 0 ? ' (solde insuffisant : manque ' + fmtMoney(b.short, baseCur()) + ', ramené à 0)' : '') + '.';
}

function saveHoldingForm(m, ex) {
  const t = $('#hTicker', m).value.trim();
  if (!t) { toast('Renseignez un ticker ou un ISIN.', { error: true }); return; }
  const d = hDraft, q = numOrNull($('#hQty', m).value);
  if (q === null || q < 0) { toast('Quantité invalide.', { error: true }); return; }
  let buyDate = '';
  if (!ex) {          // nouvelle position : PRU et date d'achat obligatoires, sauf case « inconnu » (non bloquant ; sans PRU, pas de comptage dans la plus-value)
    const noPru = !!($('#hNoPru', m) && $('#hNoPru', m).checked), noDate = !!($('#hNoDate', m) && $('#hNoDate', m).checked), cost0 = numOrNull($('#hCost', m).value); buyDate = ($('#hBuyDate', m) || { value: '' }).value;
    if (!(cost0 > 0) && !noPru) { toast('Renseignez le PRU, ou cochez « Je ne connais pas mon PRU » (la position ne comptera alors pas dans la plus-value).', { error: true }); $('#hCost', m).focus(); return; }
    if (!buyDate && !noDate) { toast('Renseignez la date d\'achat, ou cochez « Je ne connais pas la date d\'achat ».', { error: true }); $('#hBuyDate', m).focus(); return; }
    if (buyDate && buyDate > todayISO()) { toast('Date d\'achat dans le futur.', { error: true }); return; }
    if (noPru) $('#hCost', m).value = '';
  }
  const prevType = ex ? ex.type : null;
  d.ticker = t; d.displayTicker = t.toUpperCase(); d.quantity = q; d.avgCost = numOrNull($('#hCost', m).value);
  d.price = numOrNull($('#hPrice', m).value); if (!(d.price >= 0)) { d.price = null; d.priceAt = null; } else if (!ex || ex.price !== d.price) d.priceAt = todayISO();       // 0 saisi = cours réellement nul (titre sans valeur) ; champ vide = inconnu
  d.name = $('#hName', m).value.trim(); d.account = $('#hAcc', m).value; d.currency = $('#hCur', m).value; const cc = $('#hCostCur', m).value; d.costCurrency = cc === d.currency ? null : cc;
  const tv = $('#hType', m).value;
  if (tv) { const wasUnknown = ex && Engine.category(ex) === 'unknown'; d.type = tv; if (wasUnknown || (prevType !== null && prevType !== tv)) { d.typeLocked = true; d.typeSource = 'user'; } }
  if (ex && (Number(ex.quantity) !== d.quantity || (Number(ex.avgCost) || null) !== (Number(d.avgCost) || null))) d.manual = true;       // correction manuelle : protégée du recalcul par l'import d'historique
  if (Market.isISIN(t)) d.isin = t.toUpperCase();
  // secteur / pays : une saisie manuelle est protégée des actualisations ; vide = retour à l'automatique
  const secV = $('#hSector', m).value, ctyV = $('#hCountry', m).value.trim();
  if (secV || ctyV) { d.sector = secV || d.sector || null; d.country = ctyV || d.country || null; d.geoLocked = true; }
  else { if (d.geoLocked) { d.sector = null; d.country = null; } d.geoLocked = false; }
  const dv = d.dividend = d.dividend || {};
  const dvBefore = ex ? JSON.stringify([ex.dividend && ex.dividend.lastAmount, ex.dividend && ex.dividend.frequency, ex.dividend && ex.dividend.anchorMonth]) : null;
  const none = d.type === 'etf_acc' || $('#hPays', m).value === '0';
  dv.none = none; if ($('#hAutoDiv', m)) { if ($('#hAutoDiv', m).checked) d.autoDividends = true; else delete d.autoDividends; }
  if (none) { dv.lastAmount = null; dv.anchorMonth = null; dv.frequency = 'none'; }
  else {
    dv.lastAmount = numOrNull($('#hDiv', m).value); dv.frequency = $('#hFreq', m).value;
    { const dc = $('#hDivCur', m) ? $('#hDivCur', m).value : ''; if (dc && dc !== d.currency) dv.currency = dc; else delete dv.currency; }
    const mo = $('#hMonth', m).value; dv.anchorMonth = mo ? Number(mo) : null; dv.dateKind = $('#hKind', m).value;
    const day = $('#hDay', m).value; dv.payDay = day ? Number(day) : null; dv.taxRate = numOrNull($('#hTax', m).value);
    { const lp = $('#hLoyPct', m) ? numOrNull($('#hLoyPct', m).value) : null, ly = $('#hLoyYears', m) ? numOrNull($('#hLoyYears', m).value) : null; if (lp > 0) dv.loyalty = { pct: lp, years: ly > 0 ? ly : 2 }; else delete dv.loyalty; }
  }
  if (none) dv.taxRate = numOrNull($('#hTax', m).value);
  // une saisie manuelle du dividende prime sur les créneaux automatiques (recalculés à la prochaine actualisation)
  if (dvBefore !== JSON.stringify([dv.lastAmount, dv.frequency, dv.anchorMonth])) dv.slots = null;
  { const off = !!($('#hMarketOff', m) && $('#hMarketOff', m).checked); if (off) { d.marketOff = true; d.marketError = null; delete d.listingSuspect; } else delete d.marketOff; }
  const lst = $('#hListing', m) ? $('#hListing', m).value : '';
  if (lst === 'delisted') { if (d.listing !== 'delisted') d.delistedAt = null; d.listing = 'delisted'; dv.none = true; dv.lastAmount = null; dv.anchorMonth = null; dv.frequency = 'none'; dv.slots = null; delete d.listingSuspect; d.marketError = null; }
  else if (d.listing === 'delisted') { delete d.listing; delete d.delistedAt; d.fullAt = 1; }          // de nouveau cotée : actualisation complète
  const symChanged = ex && (String(ex.ticker || '').toUpperCase() !== t.toUpperCase());
  if (symChanged) { d.marketError = null; delete d.listingSuspect; d.fullAt = 1; delete d.quickAt; delete d.divHist; }      // nouveau symbole : l'historique de dividendes (et sa devise) est à relire      // nouveau symbole : l'ancienne erreur ne vaut plus, actualisation complète
  const i = state.holdings.findIndex((h) => h.id === d.id);
  if (i >= 0) state.holdings[i] = d; else state.holdings.push(d);
  let cashMsg = '';
  if (!ex && buyDate) { d.addedAt = buyDate; if (d.avgCost > 0 && d.quantity > 0) { const ap = Ledger.addPurchase(state, d.id, { date: buyDate, qty: d.quantity, price: d.avgCost, fees: 0 }, { uid, today: todayISO() }); if (ap.ok) cashMsg = cashOnBuy(ap.id, d.id, d.quantity * d.avgCost, d.costCurrency || d.currency, buyDate); } }      // l'achat daté alimente l'historique (dividendes éligibles, plus-value)
  saveState(); closeModal(); toast('Actif enregistré.' + cashMsg, { ms: cashMsg ? 9000 : undefined }); renderPage();
  if ((symChanged || (ex && ex.marketError && !d.marketOff) || (ex && d.listing !== 'delisted' && ex.listing === 'delisted')) && !d.marketOff && state.settings.relayUrl) { toast('Vérification du symbole…', { ms: 2000 }); if (!symChanged) d.fullAt = 1; refreshMarket([d], { silent: true }).then(() => { const cur = holdingById(d.id); toast(cur && cur.marketError ? 'Toujours introuvable : ' + cur.marketError : 'Symbole vérifié : cours et dividendes à jour.', { error: !!(cur && cur.marketError), ms: cur && cur.marketError ? 14000 : 6000, action: cur && cur.marketError ? { label: 'Ne plus actualiser', fn: () => setMarketOff(d.id) } : undefined }); afterInstrumentFix(); }); }
  else afterInstrumentFix();
}

/* ===============================================================
   SUPPRESSIONS (position ≠ historique ≠ compte utilisateur)
   =============================================================== */
/* ---------------------------------------------------------------
   ACHATS D'UNE POSITION (plusieurs achats : date + nombre d'actions ; prix et frais facultatifs)
   Alimente le calcul des dividendes réellement éligibles et de la performance. « Nouvel achat » met à jour la quantité et le PRU de la position (Ledger.recordBuy) ; « Achat déjà compté » complète seulement l'historique.
   --------------------------------------------------------------- */
function openBuysModal(id, startMode) {
  const h = holdingById(id); if (!h) return;
  const isAirLiquide = Attrib.issuerOf(h) === 'FR0000120073';
  const cur = h.currency || 'EUR', costCur = h.costCurrency || cur, sm = Ledger.purchaseSummary(state, h), lbl = { buy: 'Achat', sell: 'Vente', grant: 'Livraison gratuite', retire: 'Retrait' };
  const rows = sm.rows.map((r) => '<tr><td>' + esc(fmtDate(r.date)) + '</td><td>' + (r.opening ? '<span class="badge info" title="Quantité détenue au prix de revient saisi">Ouverture</span>' : esc(lbl[r.type] || r.type)) + '</td><td class="r">' + fmtNum(r.qty) + '</td><td class="r">' + (r.price == null ? '<span class="muted" title="Prix non saisi">—</span>' : fmtMoney(r.price, r.cur || cur, { d: 4 })) + '</td><td class="muted">' + esc({ degiro: 'DEGIRO', csv: 'Import CSV', manual: 'Saisie' }[r.source] || r.source) + '</td><td class="r">' + (r.manual && (r.type === 'buy') ? '<button class="btn sm ghost" type="button" data-rm="' + esc(r.id) + '" aria-label="Supprimer cet achat">' + icon('trash') + '</button>' : '') + '</td></tr>').join('');
  const status = sm.negative ? '<div class="notice warn"><span>Les ventes dépassent les achats connus : historique incomplet.</span></div>'
    : sm.consistent ? '<div class="notice info"><span>✓ <b>' + fmtNum(sm.ledgerQty) + '</b> titre(s) d\'après les achats : cohérent avec la quantité détenue.' + (sm.pruCalc != null ? ' Prix de revient d\'après ces achats : <b>' + fmtMoney(sm.pruCalc, sm.pruCur || cur) + '</b>' + (Number(h.avgCost) > 0 ? ' (saisi : ' + fmtMoney(h.avgCost, h.costCurrency || cur) + ' — non modifié)' : '') + '.' : ' Au moins un prix manque : le coût et la performance de ce titre ne sont pas calculés précisément.') + '</span></div>'
    : '<div class="notice warn"><span>Achats saisis : <b>' + fmtNum(sm.ledgerQty) + '</b> sur <b>' + fmtNum(sm.holdingQty) + '</b> titre(s) détenu(s) — ' + (sm.diff > 0 ? '<b>il manque ' + fmtNum(sm.diff) + ' titre(s)</b> (achat manquant ?)' : 'les achats dépassent de ' + fmtNum(-sm.diff) + ' (vente manquante ?)') + '. Tant que ce n\'est pas cohérent, les dividendes et la performance ne sont pas calculés d\'après ces achats.</span>' +
      (sm.diff < 0 ? '<div class="btn-row" style="margin-top:8px"><button class="btn sm primary" type="button" id="byAlign">Mettre la position à jour d\'après ces achats (' + fmtNum(sm.ledgerQty) + ' titres)</button></div>' : '') + '</div>';
  const m = openModal('<h2>Achats de ' + esc(h.name || h.displayTicker || h.ticker) + '</h2><div class="sub">Quantité détenue : <b>' + fmtNum(h.quantity) + '</b>' + (Number(h.avgCost) > 0 ? ' · prix de revient <b>' + fmtMoney(h.avgCost, costCur) + '</b>' : '') + '. Chaque achat (date + nombre d\'actions) alimente les <b>dividendes réellement éligibles</b> à chaque détachement et la <b>performance</b>.</div>' + status +
    (rows ? '<div class="tbl-wrap" style="max-height:220px;margin-top:8px"><table class="tbl"><thead><tr><th>Date</th><th>Opération</th><th class="r">Quantité</th><th class="r">Prix</th><th>Source</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<div class="muted" style="margin:8px 0">Aucun achat enregistré pour cette position.</div>') +
    (Attrib.matches(h) ? attribSectionHtml(h) : '') + '<div class="sec">Ajouter un achat</div><div class="row2">' + fld('Date d\'achat', '<input type="date" id="byDate" max="' + todayISO() + '">', '', 'byDate') + fld('Nombre d\'actions', '<input type="text" inputmode="decimal" id="byQty" placeholder="ex : 5" autocomplete="off">', sm.diff > 1e-6 && !sm.negative ? 'manquants dans l\'historique : ' + fmtNum(sm.diff) : '', 'byQty') + '</div>' +
    '<div class="row2">' + fld('Prix par action (' + cur + ', facultatif)', '<input type="text" inputmode="decimal" id="byPrice" placeholder="si connu" autocomplete="off">', 'sans prix, le titre reste valorisé sans coût inventé', 'byPrice') + fld('Frais (facultatif)', '<input type="text" inputmode="decimal" id="byFees" placeholder="0">', '', 'byFees') + '</div>' +
    (Attrib.modeOf(state, h).mode === 'registered' ? fld('Date d\'inscription au nominatif (si différente, ex. titres transférés d\'un compte-titres)', '<input type="date" id="byNom" max="' + todayISO() + '">', 'départ de l\'ancienneté pour la prime de fidélité ; vide = date d\'achat', 'byNom') : '') +
    (costCur !== cur ? '<div id="byCostRow">' + fld('Montant total payé en ' + costCur + ' (frais compris)', '<input type="text" inputmode="decimal" id="byCost" placeholder="montant débité" autocomplete="off">', 'le prix de revient est en ' + costCur + ' et le cours en ' + cur + ' : pas de taux de change inventé', 'byCost') + '</div>' : '') +
    '<div id="byPrev" class="dg-summary" style="margin-top:6px"></div><div class="hint" id="byModeNote" style="margin:6px 0 0"></div><div id="byErr" class="notice err hide"></div>' +
    '<details class="hero-more" id="fsBox"' + (isAirLiquide ? ' open' : '') + '><summary>Actions gratuites reçues (attribution)</summary>' +
    '<div class="hint" style="margin:4px 0 8px">Une attribution d\'actions gratuites s\'ajoute à votre quantité <b>sans coût</b> : le prix de revient baisse, la somme investie ne change pas.' + (isAirLiquide ? ' Chez Air Liquide, l\'attribution (1 pour 10) est la même <b>au porteur</b> (compte-titres, PEA) <b>et au nominatif</b> ; seule la <b>prime de fidélité</b> (+ 10 % d\'actions gratuites) est réservée aux actions au nominatif détenues depuis plus de 2 années civiles pleines. Elle se calcule compte par compte : les rompus sont versés en espèces.' : '') + '</div>' +
    (isAirLiquide ? '<div class="btn-row" style="margin-bottom:6px"><button type="button" class="btn sm" id="fsAL">Remplir : attribution Air Liquide du 10 juin 2026 (1 pour 10)</button></div>' : '') +
    '<div class="row2">' + fld('Date d\'attribution', '<input type="date" id="fsDate" max="' + todayISO() + '">', '', 'fsDate') + fld('1 gratuite pour … détenues', '<input type="text" inputmode="decimal" id="fsN" placeholder="ex : 10" autocomplete="off">', 'pour calculer le nombre reçu', 'fsN') + '</div>' +
    '<div class="row2">' + fld('dont éligibles à la prime de fidélité', '<input type="text" inputmode="decimal" id="fsElig" placeholder="0 (nominatif depuis plus de 2 ans)" autocomplete="off">', 'facultatif : titres au nominatif', 'fsElig') + fld('Actions gratuites reçues', '<input type="text" inputmode="decimal" id="fsQty" placeholder="nombre reçu" autocomplete="off">', 'à laisser VIDE si l\'attribution est déjà comptée : seule l\'indemnité est alors enregistrée', 'fsQty') + '</div>' +
    '<div class="row2">' + fld('Indemnité de rompus reçue (' + esc(costCur) + ', facultatif)', '<input type="text" inputmode="decimal" id="fsRompu" placeholder="si connue" autocomplete="off">', 'versée en espèces pour la fraction de titre : enregistrée comme revenu, sous le libellé « Indemnité de rompus »', 'fsRompu') + '<div></div></div>' +
    '<div id="fsPrev" class="dg-summary" style="margin-top:6px"></div><div id="fsErr" class="notice err hide"></div>' +
    '<div class="btn-row" style="margin-top:6px"><button class="btn" type="button" id="fsAdd">' + icon('plus') + 'Ajouter les actions gratuites</button></div></details><div class="modal-actions"><span></span><div class="btn-row"><button class="btn" type="button" id="byAdd">' + icon('plus') + 'Ajouter cet achat</button><button class="btn primary" type="button" data-close>Terminé</button></div></div>', { wide: true, onClose: () => renderPageSoft() });
  $$('[data-rm]', m).forEach((b) => b.onclick = () => {
    const prevUndo = state.undo; snapshotForUndo('suppression d\'un achat');
    const r = Ledger.removePurchase(state, b.dataset.rm);
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; toast(r.error, { error: true }); return; }
    saveState(); renderPage(); openBuysModal(id); if (r.reverted) toast('Achat supprimé : quantité et prix de revient remis à leur valeur d\'avant.', { ms: 9000, action: { label: 'Annuler', fn: undoLastImport } });
  });
  /* Un seul bouton « Ajouter cet achat » : c'est la DATE qui décide.
       - achat daté après l'ajout de la position dans l'application, ou historique déjà complet → NOUVEL achat : la quantité et le prix de revient sont recalculés ;
       - achat daté au plus tard le jour de l'ajout de la position, et dans la limite des titres manquants de l'historique → achat DÉJÀ COMPTÉ : il complète l'historique, rien d'autre ne change.
     L'interprétation est affichée avant validation, avec un lien pour la corriger. */
  const added = h.addedAt ? String(h.addedAt).slice(0, 10) : '';
  let forced = startMode === 'history' || startMode === 'new' ? startMode : null;
  const autoMode = (date, qty) => (sm.diff > 1e-6 && !sm.negative && date && added && date <= added && !(qty > sm.diff + 1e-6) ? 'history' : 'new');
  const val = (i) => { const e = $('#' + i, m); return e ? numOrNull(e.value) : null; };
  const modeNow = () => forced || autoMode($('#byDate', m).value, val('byQty'));
  const read = () => ({ mode: modeNow(), date: $('#byDate', m).value, qty: val('byQty'), price: val('byPrice'), fees: val('byFees') || 0, amountCost: val('byCost'), nomSince: ($('#byNom', m) || {}).value || undefined });
  const refresh = () => {
    const mode = modeNow(), why = mode === 'history' ? (forced ? '' : ' (daté du ' + fmtDate($('#byDate', m).value) + ', avant ou le jour de l\'ajout de la position)') : '';
    $('#byModeNote', m).innerHTML = (mode === 'new' ? 'Nouvel achat : la quantité détenue et le prix de revient sont recalculés (moyenne pondérée, frais compris).' : 'Achat déjà compté dans votre quantité' + esc(why) + ' : il complète l\'historique, la quantité et le prix de revient ne changent pas.') +
      ' <button type="button" class="link-btn" id="byFlip">' + (mode === 'new' ? 'C\'est un achat déjà compté dans ma quantité' : 'C\'est un nouvel achat') + '</button>';
    $('#byFlip', m).onclick = () => { forced = mode === 'new' ? 'history' : 'new'; refresh(); };
    const cr = $('#byCostRow', m); if (cr) cr.classList.toggle('hide', mode !== 'new');
    const x = read(), box = $('#byPrev', m), qB = Number(h.quantity) || 0, aB = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
    if (mode === 'history') { box.innerHTML = sm.diff > 1e-6 ? '<span class="muted">Il manque <b>' + fmtNum(sm.diff) + '</b> titre(s) dans l\'historique : saisissez les achats correspondants.</span>' : '<span class="muted">L\'historique est déjà complet : un achat « déjà compté » le ferait dépasser la quantité détenue.</span>'; return; }
    if (!(x.qty > 0) || !(x.price > 0)) { box.innerHTML = '<span class="muted">Indiquez le nombre d\'actions et le prix pour voir la nouvelle quantité et le nouveau prix de revient.</span>'; return; }
    const amount = costCur === cur ? x.qty * x.price + (x.fees || 0) : x.amountCost, qA = qB + x.qty, aA = !(amount > 0) ? null : qB <= 1e-9 ? amount / qA : aB !== null ? (qB * aB + amount) / qA : null;
    box.innerHTML = '<ul><li>Quantité : <b>' + fmtNum(qB) + '</b> → <b>' + fmtNum(qA) + '</b></li><li>Prix de revient : ' + (aB !== null ? '<b>' + fmtMoney(aB, costCur) + '</b>' : '<b>inconnu</b>') + ' → ' + (aA !== null ? '<b>' + fmtMoney(aA, costCur) + '</b>' : '<b>à renseigner</b>') + '</li></ul>';
  };
  if ($('#byAlign', m)) $('#byAlign', m).onclick = () => {
    const prevUndo = state.undo; snapshotForUndo('mise à jour de ' + (h.name || h.ticker) + ' d\'après ses achats');
    const r = Ledger.alignToLedger(state, id);
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; toast(r.error, { error: true, ms: 9000 }); return; }
    saveState(); renderPage(); openBuysModal(id);
    toast(fmtNum(r.qBefore) + ' → ' + fmtNum(r.qAfter) + ' titre(s), prix de revient ' + (r.avgBefore != null ? fmtMoney(r.avgBefore, r.cur) : '—') + ' → ' + fmtMoney(r.avgAfter, r.cur) + '.', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
  m.addEventListener('input', refresh);
  refresh();
  if (Attrib.matches(h)) wireAttrib(m, h, id);
  /* Actions gratuites : calcul facultatif (1 pour N détenues, prime de fidélité) puis enregistrement (quantité + PRU mis à jour) */
  const fsCalc = () => {
    const d = $('#fsDate', m).value, N = val('fsN'), E = val('fsElig') || 0, box = $('#fsPrev', m), qIn = $('#fsQty', m);
    if (d && N > 0) {
      const held = Engine.quantityAt(state, h, d), base = Math.floor(held / N + 1e-9), bonus = E > 0 ? Math.floor(E / N * 0.1 + 1e-9) : 0;
      if (document.activeElement !== qIn && !qIn.dataset.touched) qIn.value = String(base + bonus);
      box.innerHTML = '<span class="muted">' + fmtNum(held) + ' titre(s) détenu(s) à cette date → ' + base + ' gratuite(s)' + (bonus ? ' + ' + bonus + ' (prime de fidélité)' : '') + ' ; le reste (rompu) est versé en espèces. À corriger avec le nombre de votre relevé si différent.</span>';
    }
    const q = val('fsQty'), qB = Number(h.quantity) || 0, aB = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
    if (q > 0) box.innerHTML += '<ul><li>Quantité : <b>' + fmtNum(qB) + '</b> → <b>' + fmtNum(qB + q) + '</b></li><li>Prix de revient : ' + (aB !== null ? '<b>' + fmtMoney(aB, costCur) + '</b> → <b>' + fmtMoney(qB * aB / (qB + q), costCur) + '</b> (coût total inchangé)' : '<b>inconnu</b>') + '</li></ul>';
  };
  $('#fsQty', m).addEventListener('input', () => { $('#fsQty', m).dataset.touched = '1'; });
  ['fsDate', 'fsN', 'fsElig', 'fsQty'].forEach((i) => $('#' + i, m).addEventListener('input', fsCalc));
  if ($('#fsAL', m)) $('#fsAL', m).onclick = () => { $('#fsDate', m).value = '2026-06-10'; $('#fsN', m).value = '10'; delete $('#fsQty', m).dataset.touched; fsCalc(); };
  $('#fsAdd', m).onclick = () => {
    const btn = $('#fsAdd', m); if (btn.disabled) return; btn.disabled = true;
    if (!(val('fsQty') > 0) && val('fsRompu') > 0) {          // attribution déjà comptée : on n'enregistre QUE l'indemnité de rompus (catégorie séparée), sans toucher à la quantité ni au PRU
      const d = $('#fsDate', m).value, r0 = Dividends.addRompu(state, { holdingId: id, date: d || null, year: d ? d.slice(0, 4) : String(new Date().getFullYear()), amount: val('fsRompu') }, { uid, today: todayISO() });
      if (!r0.ok) { btn.disabled = false; const e = $('#fsErr', m); e.textContent = r0.error; e.classList.remove('hide'); return; }
      saveState(); renderPage(); openBuysModal(id); toast('Indemnisation de rompus enregistrée (revenu, hors dividendes). Quantité et prix de revient inchangés.', { ms: 6000 }); return;
    }
    const prevUndo = state.undo; snapshotForUndo('actions gratuites de ' + (h.name || h.ticker));
    const r = Ledger.recordFreeShares(state, id, { date: $('#fsDate', m).value, qty: val('fsQty') }, { uid, today: todayISO() });
    if (r.ok && val('fsRompu') > 0) Attrib.setRompuOnTx(state, r.id, val('fsRompu'), { uid, today: todayISO() });
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; btn.disabled = false; const e = $('#fsErr', m); e.textContent = r.error; e.classList.remove('hide'); return; }
    saveState(); renderPage(); openBuysModal(id);
    toast('Actions gratuites ajoutées : ' + fmtNum(r.qAfter) + ' titre(s)' + (r.avgAfter != null ? ', prix de revient ' + fmtMoney(r.avgAfter, r.cur) : '') + (r.warnings.length ? ' · ' + r.warnings[0] : '') + '.', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
  $('#byAdd', m).onclick = () => {
    const btn = $('#byAdd', m); if (btn.disabled) return; btn.disabled = true;           // pas de double validation (l\'achat ne peut pas être enregistré deux fois)
    const x = read(), prevUndo = state.undo; snapshotForUndo('achat de ' + (h.name || h.ticker));
    const r = Ledger.recordBuy(state, id, x, { uid, today: todayISO() });
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; btn.disabled = false; const e = $('#byErr', m); e.textContent = r.error; e.classList.remove('hide'); return; }
    const wasNew = x.mode === 'new'; let cashMsg = '';
    if (x.mode !== 'history') { const t0 = state.transactions.find((t) => t.id === r.id); if (t0) cashMsg = cashOnBuy(r.id, id, t0.amountAcct, t0.acctCur || t0.currency, t0.date); }
    saveState(); renderPage(); openBuysModal(id);
    if (wasNew) toast('Achat ajouté : ' + fmtNum(r.qAfter) + ' titre(s)' + (r.avgAfter != null ? ', prix de revient ' + fmtMoney(r.avgAfter, r.cur) : '') + (r.warnings.length ? ' · ' + r.warnings[0] : '') + '.' + cashMsg, { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
    else toast('Achat ajouté à l\'historique (quantité et prix de revient inchangés).', { ms: 4000 });
  };
  setTimeout(() => $('#byDate', m).focus(), 50);
}

/* ---------------------------------------------------------------
   VENDRE / CLÔTURER UNE POSITION (prix de sortie, vente partielle) : le calcul du portefeuille est ajusté
   --------------------------------------------------------------- */
function openSellModal(id, mode) {
  const h = holdingById(id); if (!h) return;
  const qty0 = Number(h.quantity) || 0, cur = h.currency || 'EUR', costCur = h.costCurrency || cur, hasTx = state.transactions.some((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
  const need = { pru: !hasTx && !(Number(h.avgCost) > 0), fx: costCur !== cur };
  const m = openModal('<h2>Vendre ou clôturer</h2><div class="sub"><b>' + esc(h.name || h.displayTicker || h.ticker) + '</b> · ' + fmtNum(qty0) + ' titre(s)' + (Number(h.avgCost) > 0 ? ' · prix de revient ' + fmtMoney(h.avgCost, costCur) : '') + '. Enregistrez la vente pour que le portefeuille soit ajusté : quantité restante, résultat réalisé, valeur et rendement.</div>' +
    '<div class="seg" id="slMode" role="group" aria-label="Type de vente" style="margin-bottom:10px"><button type="button" data-m="all" class="' + (mode === 'part' ? '' : 'on') + '">Clôturer toute la position</button><button type="button" data-m="part" class="' + (mode === 'part' ? 'on' : '') + '">J\'en ai vendu une partie</button></div>' +
    '<div class="row2">' + fld('Quantité vendue', '<input type="text" inputmode="decimal" id="slQty" value="' + (mode === 'part' ? '' : String(qty0)) + '"' + (mode === 'part' ? '' : ' readonly') + '>', 'sur ' + fmtNum(qty0) + ' détenu(s)', 'slQty') +
    fld('Prix de vente par titre (' + cur + ')', '<input type="text" inputmode="decimal" id="slPrice" placeholder="ex : 123,45" autocomplete="off">', 'prix auquel la vente a été exécutée', 'slPrice') + '</div>' +
    '<label class="chk" style="margin:4px 0"><input type="checkbox" id="slWorthless"><span>Titres sans valeur (société liquidée, produit nul) : le coût d\'acquisition est enregistré comme moins-value</span></label>' +
    '<div class="row2">' + fld('Date de la vente', '<input type="date" id="slDate" value="' + todayISO() + '" max="' + todayISO() + '">', '', 'slDate') + fld('Frais de vente (' + cur + ', facultatif)', '<input type="text" inputmode="decimal" id="slFees" placeholder="0">', 'courtage, taxes sur la vente', 'slFees') + '</div>' +
    (need.fx ? fld('Produit net reçu en ' + costCur + ' (après frais)', '<input type="text" inputmode="decimal" id="slProceeds" placeholder="montant crédité">', 'le prix de vente est en ' + cur + ' et le prix de revient en ' + costCur + ' : sans ce montant, le résultat réalisé n\'est pas calculable', 'slProceeds') : '') +
    (!hasTx ? '<div class="notice info" style="margin:6px 0"><span>Cette position n\'a pas d\'historique d\'achats : le <b>prix de revient saisi</b> sert de coût de départ.' + (need.pru ? ' Indiquez-le ci-dessous.' : '') + ' Sans date d\'achat, le suivi de la position démarre à sa date d\'ajout dans l\'application (' + esc(fmtDate(String(h.addedAt || todayISO()).slice(0, 10))) + ').</span></div>' +
      '<div class="row2">' + fld('Date d\'achat (facultatif)', '<input type="date" id="slBuy" max="' + todayISO() + '">', 'améliore le suivi dans le temps', 'slBuy') + (need.pru ? fld('Prix de revient par titre (' + costCur + ')', '<input type="text" inputmode="decimal" id="slPru" placeholder="requis">', 'nécessaire au calcul du résultat', 'slPru') : '<div></div>') + '</div>' : '') +
    '<div id="slPrev" class="dg-summary" style="margin-top:8px"></div><div id="slErr" class="notice err hide" style="margin-top:8px"></div>' +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="slGo">Enregistrer la vente</button></div></div>', {});
  let md = mode === 'part' ? 'part' : 'all';
  const val = (i) => { const e = $('#' + i, m); return e ? numOrNull(e.value) : null; };
  const read = () => ({ qty: md === 'all' ? qty0 : val('slQty'), price: ($('#slWorthless', m) && $('#slWorthless', m).checked) ? 0 : val('slPrice'), worthless: !!($('#slWorthless', m) && $('#slWorthless', m).checked), fees: val('slFees') || 0, date: $('#slDate', m).value, buyDate: $('#slBuy', m) ? $('#slBuy', m).value || null : null, pru: val('slPru'), proceedsCost: val('slProceeds') });
  const prev = () => {
    const x = read(), box = $('#slPrev', m), go = $('#slGo', m); go.textContent = md === 'all' ? 'Clôturer la position' : 'Enregistrer la vente';
    if (!(x.qty > 0) || !(x.price > 0 || x.worthless)) { box.innerHTML = '<span class="muted">Indiquez la quantité et le prix de vente pour voir le résultat.</span>'; return; }
    const net = x.qty * x.price - (x.fees || 0), pru = Number(h.avgCost) > 0 ? Number(h.avgCost) : x.pru, left = Math.max(0, qty0 - x.qty);
    box.innerHTML = '<ul><li>Produit de la vente : <b>' + fmtMoney(net, cur) + '</b>' + (x.fees ? ' (frais ' + fmtMoney(x.fees, cur) + ' déduits)' : '') + '</li>' + (pru > 0 && !need.fx ? '<li>Résultat réalisé : <b class="' + (net - x.qty * pru >= 0 ? 'pos' : 'neg') + '">' + (net - x.qty * pru >= 0 ? '+' : '') + fmtMoney(net - x.qty * pru, costCur) + '</b> (' + fmtPct((net - x.qty * pru) / (x.qty * pru), 1, true) + ' sur le coût)</li>' : '') +
      '<li>' + (left > 1e-8 ? 'Reste en portefeuille : <b>' + fmtNum(left) + '</b> titre(s), prix de revient inchangé' : 'La position quitte le portefeuille actuel (conservée dans « Clôturées » avec son résultat)') + '</li></ul>';
  };
  $$('#slMode [data-m]', m).forEach((b) => b.onclick = () => { md = b.dataset.m; $$('#slMode [data-m]', m).forEach((c) => c.classList.toggle('on', c === b)); const q = $('#slQty', m); q.readOnly = md === 'all'; if (md === 'all') q.value = String(qty0); else { q.value = ''; q.focus(); } prev(); });
  m.addEventListener('input', prev); $('#slWorthless', m).onchange = () => { $('#slPrice', m).disabled = $('#slWorthless', m).checked; prev(); }; prev(); setTimeout(() => $('#slPrice', m).focus(), 50);
  $('#slGo', m).onclick = () => {
    const x = read(), e = $('#slErr', m); e.classList.add('hide');
    const prevUndo = state.undo; snapshotForUndo('vente de ' + (h.name || h.ticker));
    const r = Ledger.recordSale(state, h.id, x, { uid, today: todayISO() });
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; e.textContent = r.error; e.classList.remove('hide'); return; }
    const t1 = state.transactions.find((t) => t.id === r.id), cashMsg = t1 ? cashOnSale(r.id, h.id, t1.amountAcct, t1.acctCur || t1.currency, t1.date) : '';
    saveState(); closeModal(); renderPage();
    const res = r.realized == null ? '' : ' · résultat réalisé ' + (r.realized >= 0 ? '+' : '') + fmtMoney(r.realized, r.cur);
    toast((r.closed ? 'Position clôturée' : 'Vente partielle enregistrée (reste ' + fmtNum(r.remaining) + ')') + res + (r.warnings.length ? ' · ' + r.warnings[0] : '') + '.' + cashMsg, { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
}

/* Avant de supprimer UNE position détenue : la position a-t-elle été vendue ? (prix de sortie, vente partielle) → le portefeuille est alors ajusté au lieu de simplement effacer. */
function askClosingReason(h) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal('<h2>Que s\'est-il passé ?</h2><div class="sub"><b>' + esc(h.name || h.displayTicker || h.ticker) + '</b> · ' + fmtNum(h.quantity) + ' titre(s). Si la position a été vendue, enregistrez le prix de vente : le résultat réalisé et le calcul du portefeuille seront ajustés.</div>' +
      '<div class="choice-list"><button class="btn" type="button" data-c="all">Je l\'ai vendue en totalité (clôturer) — indiquer le prix</button><button class="btn" type="button" data-c="part">J\'en ai vendu une partie seulement — indiquer la quantité et le prix</button><button class="btn danger" type="button" data-c="delete">Je l\'ai ajoutée par erreur : supprimer sans enregistrer de vente</button></div>' +
      '<div class="modal-actions"><span></span><button class="btn" type="button" data-close>Annuler</button></div>', { onClose: () => { if (!done) { done = true; resolve(null); } } });
    $$('[data-c]', m).forEach((b) => b.onclick = () => { done = true; closeModal(); resolve(b.dataset.c); });
  });
}

async function confirmDeleteHoldings(ids) {
  const hs = ids.map(holdingById).filter(Boolean); if (!hs.length) return;
  if (hs.length === 1 && Number(hs[0].quantity) > 0) { const why = await askClosingReason(hs[0]); if (!why) return; if (why !== 'delete') { openSellModal(hs[0].id, why); return; } }
  const idset = new Set(ids);
  const nPay = state.payments.filter((p) => idset.has(p.holdingId)).length, nTx = state.transactions.filter((t) => idset.has(t.holdingId)).length;
  const c = await confirmDialog({
    title: 'Supprimer ' + hs.length + ' position' + (hs.length > 1 ? 's' : '') + ' ?',
    body: '<b>' + hs.slice(0, 6).map((h) => esc(h.name || h.displayTicker || h.ticker)).join(', ') + (hs.length > 6 ? '…' : '') + '</b><br><br>' +
      (nPay + nTx ? 'Les positions quittent le portefeuille actuel mais sont <b>conservées dans « Clôturées »</b> avec leurs <b>' + nPay + '</b> versement(s) et <b>' + nTx + '</b> opération(s) (dates d\'achat et de vente, dividendes, plus ou moins-value). Cochez ci-dessous uniquement pour tout effacer définitivement.' : 'Aucun versement ni opération n\'est associé.') + '<br>Votre compte utilisateur n\'est pas concerné.',
    checkbox: nPay + nTx ? { label: 'Effacer aussi définitivement leur historique (versements et opérations)', checked: false } : null,
    confirmLabel: 'Supprimer ' + hs.length + ' position' + (hs.length > 1 ? 's' : ''), danger: true
  });
  if (!c.ok) return;
  const snap = { holdings: clone(state.holdings), payments: clone(state.payments), transactions: clone(state.transactions), archive: clone(state.archive || []) };
  if (c.checked || !(nPay + nTx)) state.holdings = state.holdings.filter((h) => !idset.has(h.id));
  else hs.forEach((h) => { const hasHist = state.payments.some((p) => p.holdingId === h.id) || state.transactions.some((t) => t.holdingId === h.id); if (hasHist) Ledger.archiveKept(state, h.id, { uid, today: todayISO() }); else state.holdings = state.holdings.filter((x) => x.id !== h.id); });
  if (c.checked) { state.payments = state.payments.filter((p) => !idset.has(p.holdingId)); state.transactions = state.transactions.filter((t) => !idset.has(t.holdingId)); }
  Object.keys(view.tables || {}).forEach((k) => { if (k.indexOf('portfolio') === 0) hs.forEach((h) => view.tables[k].sel.delete(h.id)); });
  saveState(); renderPage();
  toast(hs.length + ' position' + (hs.length > 1 ? 's supprimées' : ' supprimée') + '.', { action: { label: 'Annuler', fn: () => { state.holdings = snap.holdings; state.payments = snap.payments; state.transactions = snap.transactions; state.archive = snap.archive; saveState(); renderPage(); toast('Suppression annulée.'); } } });
}
/* Supprime DÉFINITIVEMENT une position clôturée, ses opérations et ses versements (ex. position créée en double par un import dans le mauvais portefeuille). Confirmation explicite, annulable. */
async function confirmDeleteArchived(id) {
  const a = (state.archive || []).find((x) => x.id === id); if (!a) return;
  const nTx = state.transactions.filter((t) => t.holdingId === id).length, nPay = state.payments.filter((p) => p.holdingId === id).length;
  const c = await confirmDialog({ title: 'Supprimer définitivement cette position clôturée ?', body: '<b>' + esc(a.name || a.displayTicker || a.ticker) + '</b> (' + esc(accountName(a.account)) + ')<br><br>Seront effacés : <b>' + nTx + '</b> opération(s) et <b>' + nPay + '</b> versement(s) de dividende rattachés à cette position. À utiliser pour une position créée en double par erreur ; vous pourrez annuler juste après.', confirmLabel: 'Supprimer définitivement', danger: true });
  if (!c.ok) return;
  snapshotForUndo('suppression d\'une position clôturée');
  state.archive = state.archive.filter((x) => x.id !== id); state.transactions = state.transactions.filter((t) => t.holdingId !== id); state.payments = state.payments.filter((p) => p.holdingId !== id);
  saveState(); renderPage();
  toast('Position clôturée supprimée (' + nTx + ' opération(s), ' + nPay + ' versement(s)).', { ms: 14000, action: { label: 'Annuler', fn: undoLastImport } });
}
async function confirmDeletePayments(ids) {
  const c = await confirmDialog({ title: 'Supprimer ' + ids.length + ' versement' + (ids.length > 1 ? 's' : '') + ' ?', body: 'Ces versements disparaîtront de l\'historique et des totaux « reçus ». Vos positions ne sont pas modifiées.', confirmLabel: 'Supprimer', danger: true });
  if (!c.ok) return;
  const snap = clone(state.payments), set = new Set(ids);
  state.payments = state.payments.filter((p) => !set.has(p.id)); if (view.tables.history) view.tables.history.sel.clear();
  saveState(); renderPage();
  toast(ids.length + ' versement(s) supprimé(s).', { action: { label: 'Annuler', fn: () => { state.payments = snap; saveState(); renderPage(); } } });
}
async function confirmDeleteTransactions(ids) {
  const c = await confirmDialog({ title: 'Supprimer ' + ids.length + ' opération' + (ids.length > 1 ? 's' : '') + ' ?', body: 'Les quantités et prix de revient de vos positions ne sont <b>pas</b> recalculés automatiquement.', confirmLabel: 'Supprimer', danger: true });
  if (!c.ok) return;
  const snap = clone(state.transactions), set = new Set(ids);
  state.transactions = state.transactions.filter((t) => !set.has(t.id)); if (view.tables.transactions) view.tables.transactions.sel.clear();
  saveState(); renderPage();
  toast(ids.length + ' opération(s) supprimée(s).', { action: { label: 'Annuler', fn: () => { state.transactions = snap; saveState(); renderPage(); } } });
}

let lastImportName = null;     // nom du dernier fichier choisi (provenance des opérations importées)
/* Provenance d'un versement (lecture seule) : courtier / compte, source, fichier importé, ligne, date d'import, identifiant, révisions. */
const SOURCE_LABEL = { manual: 'Saisie manuelle', csv: 'Import CSV', degiro: 'Relevé de compte DEGIRO' };
function provenanceHtml(p) {
  const o = p.origin || {}, h = holdingById(p.holdingId) || (state.archive || []).find((x) => x.id === p.holdingId), imp = (state.imports || []).find((x) => x.id === o.importId);
  const rows = [['Courtier / compte', accountName(h && h.account)], ['Source', SOURCE_LABEL[p.source] || p.source || '—'], ['Fichier importé', o.file || (imp && imp.name) || '—'], ['Ligne(s) du fichier', o.line || '—'], ['Importé le', (o.at || (imp && imp.at)) ? fmtDate(String(o.at || imp.at).slice(0, 10)) : '—'], ['Identifiant', p.extId || '—']];
  fxDivRows(p).forEach((r) => rows.push(r));
  if (p.kind === 'rompu') rows.push(['Catégorie', 'Indemnisation des rompus : fractions d\'actions vendues lors d\'une attribution d\'actions gratuites, versées en espèces (ni dividende, ni action gratuite)']);
  if (p.taxEstimated && p.tax != null) rows.push(['Retenue', 'estimée d\'après le taux saisi sur la position (pas un montant du courtier) ; remplacée par le relevé importé']);
  if (p.calculated) rows.push(['Calcul', 'versement calculé : quantité détenue la veille du détachement (' + (p.basis && p.basis.qty != null ? p.basis.qty : '—') + ') × dividende de marché (' + (p.basis && p.basis.perShare != null ? p.basis.perShare : '—') + ' par titre)' + (p.basis && p.basis.bonus > 0 ? ' + prime de fidélité ' + p.basis.bonus + ' ' + (p.currency || '') : '') + ' — pas un relevé du courtier ; un relevé importé le remplacera']);
  if (p.revisions && p.revisions.length) rows.push(['Révisions', p.revisions.map((r) => fmtDate(String(r.at).slice(0, 10)) + ' (brut ' + r.before.gross + ')').join(' ; ')]);
  return '<details class="dg-cols" style="margin:8px 0"><summary>Provenance du versement</summary><div class="tbl-wrap"><table class="tbl"><tbody>' + rows.map((r) => '<tr><td class="muted">' + esc(r[0]) + '</td><td>' + esc(String(r[1])) + '</td></tr>').join('') + '</tbody></table></div></details>';
}
/* Détail d'une entreprise : les versements perçus qui composent son total (tous courtiers), avec accès à la provenance de chacun. */
function openCompanyDividends(key) {
  const sm = Dividends.summary(state, { ids: visibleIds(), convert }), co = sm.byCompany.find((c) => c.key === key); if (!co) return;
  const its = sm.items.filter((i) => i.companyKey === key);
  const m = openModal('<h2>' + esc(co.name) + '</h2><div class="sub">' + co.count + ' versement(s) perçu(s) · brut <b>' + money(co.gross) + '</b> · retenues <b>' + money(co.tax) + '</b> · net <b>' + money(co.net) + '</b> (' + esc(co.brokers.join(', ')) + '). Cliquez sur un versement pour voir sa provenance.</div>' +
    '<div class="tbl-wrap" style="max-height:380px"><table class="tbl"><thead><tr><th>Date</th><th>Courtier</th><th class="r">Brut</th><th class="r">Retenue</th><th class="r">Net</th></tr></thead><tbody>' + its.map((i) => '<tr data-pv="' + esc(i.id) + '" style="cursor:pointer"><td>' + esc(fmtDate(i.date)) + '</td><td>' + esc(i.broker) + '</td><td class="r">' + fmtMoney(i.gross, i.currency) + '</td><td class="r">' + (i.tax == null ? '—' : fmtMoney(i.tax, i.currency)) + '</td><td class="r">' + (i.net == null ? '<span class="muted" title="Net inconnu">—</span>' : fmtMoney(i.net, i.currency)) + '</td></tr>').join('') + '</tbody></table></div>' +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn primary" type="button" data-close>Fermer</button></div></div>', { wide: true });
  $$('[data-pv]', m).forEach((tr) => tr.onclick = () => { closeModal(); openPaymentModal(tr.dataset.pv); });
}

/* ===============================================================
   VERSEMENT (saisie / modification)
   =============================================================== */
function openPaymentModal(id, preset) {
  const ex = id ? state.payments.find((p) => p.id === id) : null;
  if (ex && ex.kind === 'rompu') { openRompuModal(ex.id); return; }
  const p = ex ? clone(ex) : Object.assign({ id: uid(), holdingId: (view.account !== 'all' ? (visibleHoldings()[0] || {}).id : (state.holdings[0] || {}).id) || '', exDate: '', payDate: todayISO(), qty: null, perShare: null, gross: null, tax: null, fees: null, net: null, currency: 'EUR', source: 'manual', verified: true }, preset || {}, preset || {});
  if (!state.holdings.length && !ex) { toast("Ajoutez d'abord un actif.", { error: true }); return; }
  // positions détenues ET positions clôturées (une position vendue a pu verser des dividendes pendant sa détention) ; les « relevé seul » restent exclues sauf si le versement en dépend
  const arch = (state.archive || []).filter((a) => !a.statementOnly || a.id === p.holdingId), nm_ = (h) => (h.name || h.ticker || h.displayTicker || '');
  const hs = state.holdings.slice().sort((a, b) => nm_(a).localeCompare(nm_(b))).concat(arch.slice().sort((a, b) => nm_(a).localeCompare(nm_(b))));
  const m = openModal('<h2>' + (ex ? 'Modifier' : 'Ajouter') + ' un versement</h2><div class="sub">Dividende effectivement reçu. Le net est calculé : brut − retenue − frais.</div>' + (ex ? provenanceHtml(ex) : '') +
    fld('Actif', '<select id="pH">' + hs.map((h) => opt(h.id, (h.name || h.displayTicker || h.ticker) + ' (' + (h.displayTicker || h.ticker) + ')' + (state.holdings.includes(h) ? '' : ' — clôturée'), h.id === p.holdingId)).join('') + (ex && !instrumentById(p.holdingId) ? opt(p.holdingId, (p.name || p.ticker) + ' (position supprimée)', true) : '') + '</select>', '', 'pH') +
    '<div class="row2">' + fld('Date de paiement', '<input type="date" id="pPay" value="' + esc(p.payDate || '') + '">', '', 'pPay') + fld('Date de détachement (facultatif)', '<input type="date" id="pEx" value="' + esc(p.exDate || '') + '">', '', 'pEx') + '</div>' +
    '<div class="row2">' + fld('Quantité détenue', '<input type="number" id="pQty" step="any" inputmode="decimal" value="' + esc(p.qty === null ? '' : p.qty) + '">', 'Par défaut : quantité à la date', 'pQty') + fld('Montant par titre', '<input type="number" id="pPer" step="any" inputmode="decimal" value="' + esc(p.perShare === null || p.perShare === undefined ? '' : p.perShare) + '">', '', 'pPer') + '</div>' +
    '<div class="row2">' + fld('Montant brut', '<input type="number" id="pGross" step="any" inputmode="decimal" value="' + esc(p.gross === null ? '' : p.gross) + '">', '', 'pGross') + fld('Retenue à la source / impôt', '<input type="number" id="pTax" step="any" inputmode="decimal" value="' + esc(p.tax === null || p.tax === undefined ? '' : Math.abs(p.tax)) + '">', '', 'pTax') + '</div>' +
    '<div class="row2">' + fld('Frais', '<input type="number" id="pFees" step="any" inputmode="decimal" value="' + esc(p.fees === null || p.fees === undefined ? '' : p.fees) + '">', '', 'pFees') + fld('Net reçu', '<input type="number" id="pNet" step="any" inputmode="decimal" value="' + esc(p.net === null || p.net === undefined ? '' : p.net) + '">', 'Laissez vide si inconnu', 'pNet') + '</div>' +
    fld('Devise', '<select id="pCur">' + (CURRENCIES.indexOf(p.currency) < 0 ? [p.currency] : []).concat(CURRENCIES).map((c) => opt(c, c, c === p.currency)).join('') + '</select>', '', 'pCur') +
    '<div class="modal-actions"><div>' + (ex ? '<button class="btn danger" type="button" id="pDel">' + icon('trash') + 'Supprimer</button>' : '') + '</div><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="pSave">Enregistrer</button></div></div>');
  const g = (i) => numOrNull($('#' + i, m).value);
  let netTouched = !!(ex && ex.net != null);
  const recalc = () => {
    const q = g('pQty'), per = g('pPer');
    if (g('pGross') === null && q && per) $('#pGross', m).value = Math.round(q * per * 100) / 100;
    if (!netTouched) { const gr = g('pGross'), tx = g('pTax'), fe = g('pFees'); $('#pNet', m).value = gr !== null && (tx !== null || fe !== null) ? Math.round((gr - (tx || 0) - (fe || 0)) * 100) / 100 : ''; }
  };
  ['pQty', 'pPer', 'pGross', 'pTax', 'pFees'].forEach((i) => $('#' + i, m).addEventListener('input', recalc));
  $('#pNet', m).addEventListener('input', () => { netTouched = $('#pNet', m).value !== ''; });
  const fillFromHolding = () => {
    const h = instrumentById($('#pH', m).value); if (!h) return;
    $('#pCur', m).value = h.currency;
    if (!$('#pQty', m).value) $('#pQty', m).value = Engine.quantityAt(state, h, $('#pPay', m).value || $('#pEx', m).value || todayISO());
    if (!$('#pPer', m).value && h.dividend && h.dividend.lastAmount && !ex) $('#pPer', m).value = h.dividend.lastAmount;
    if (h.dividend && h.dividend.taxRate != null && !$('#pTax', m).value && !ex) { /* proposé seulement après saisie du brut */ }
    recalc();
  };
  $('#pH', m).onchange = () => { $('#pQty', m).value = ''; fillFromHolding(); };
  if (!ex && !p.qty) fillFromHolding();
  if (ex) $('#pDel', m).onclick = () => { closeModal(); confirmDeletePayments([ex.id]); };
  $('#pSave', m).onclick = async () => {
    const h = instrumentById($('#pH', m).value), gross = g('pGross');
    const payDate = $('#pPay', m).value || null, exDate = $('#pEx', m).value || null;
    if (!payDate && !exDate) { toast('Indiquez au moins une date.', { error: true }); return; }
    if (gross === null || gross < 0) { toast('Indiquez le montant brut.', { error: true }); return; }
    const tax = g('pTax'), fees = g('pFees'); let net = g('pNet');
    if (net === null && (tax !== null || fees !== null)) net = Math.round((gross - (tax || 0) - (fees || 0)) * 100) / 100;
    const np = Object.assign({}, p, { holdingId: $('#pH', m).value, ticker: h ? (h.displayTicker || h.ticker) : p.ticker, name: h ? h.name : p.name, payDate, exDate, qty: g('pQty') || 0, perShare: g('pPer'),
      gross, tax: tax === null ? null : Math.abs(tax), fees, net, currency: $('#pCur', m).value, verified: true, source: ex ? ex.source : 'manual' });
    if (ex && ex.taxEstimated && !(tax === null ? ex.tax == null : ex.tax != null && Math.abs(Number(ex.tax)) === Math.abs(tax))) delete np.taxEstimated;      // retenue corrigée à la main : plus une estimation
    const dup = state.payments.find((x) => x.id !== np.id && Engine.paymentKey(x) === Engine.paymentKey(np));
    if (dup && !(await confirmDialog({ title: 'Versement identique déjà enregistré', body: 'Un versement du même actif, à la même date et pour le même montant existe déjà. Deux versements légitimes peuvent être identiques : l\'ajouter quand même ?', confirmLabel: 'Ajouter quand même' })).ok) return;
    const i = state.payments.findIndex((x) => x.id === np.id);
    if (i >= 0) state.payments[i] = np; else state.payments.push(np);
    let cashMsg = '';
    if (ex && ex.cashBase > 0) {                  // versement déjà compté dans les liquidités : le montant est mis à jour (même date de prise en compte)
      const at = ex.cashAt, net = np.net != null ? Number(np.net) : Number(np.gross) - (Number(np.tax) || 0) - (Number(np.fees) || 0), b = convert(net, np.currency);
      if (b !== null && b > 0) { np.cashBase = Math.round(b * 100) / 100; np.cashAt = at; } else { delete np.cashBase; delete np.cashAt; }
    } else if (!ex || !ex.cashBase) { delete np.cashBase; delete np.cashAt; if (!ex) cashMsg = cashOnDividend(np); }
    Dividends.learnPayLags(state, Market, todayISO());
    saveState(); closeModal(); toast('Versement enregistré.' + cashMsg, { ms: cashMsg ? 9000 : undefined }); renderPage();
  };
}


/* ---------------------------------------------------------------
   INDEMNISATION DES ROMPUS (catégorie propre) : virement reçu pour la vente des fractions d'actions non attribuées lors d'une attribution d'actions gratuites.
   Revenu lié à une opération sur titres : ni dividende, ni action gratuite ; ne modifie ni la quantité ni le PRU. Date exacte facultative (l'année suffit).
   --------------------------------------------------------------- */
function openRompuModal(id, holdingId) {
  const ex = id ? state.payments.find((p) => p.id === id && p.kind === 'rompu') : null;
  const all = state.holdings.concat((state.archive || []).filter((a) => !a.statementOnly)), nm = (h) => (h.name || h.ticker || '');
  const pref = ex ? ex.holdingId : (holdingId || (state.holdings.filter((h) => Attrib.matches(h) && (view.account === 'all' || h.account === view.account)).sort((a, b) => (/nominatif/i.test(accountName(b.account)) ? 1 : 0) - (/nominatif/i.test(accountName(a.account)) ? 1 : 0))[0] || {}).id || (all[0] || {}).id);
  if (!all.length) { toast('Ajoutez d\'abord un actif.', { error: true }); return; }
  const yr = ex ? (ex.year || (ex.payDate || '').slice(0, 4)) : String(new Date().getFullYear()), known = ex ? ex.dateKnown !== false : false;
  const opts = all.slice().sort((a, b) => nm(a).localeCompare(nm(b))).map((h) => '<option value="' + esc(h.id) + '"' + (h.id === pref ? ' selected' : '') + '>' + esc(nm(h)) + ' — ' + esc(accountName(h.account)) + (state.holdings.includes(h) ? '' : ' (clôturée)') + '</option>').join('');
  const m = openModal('<h2>' + (ex ? 'Modifier' : 'Ajouter') + ' une indemnisation de rompus</h2><div class="sub">Virement reçu pour la <b>vente de fractions d\'actions</b> non attribuées en actions entières lors d\'une attribution d\'actions gratuites. Catégorie <b>« Indemnisation des rompus »</b> : comptée dans vos revenus, <b>jamais</b> dans les dividendes, et sans effet sur la quantité ni sur le prix de revient.</div>' +
    fld('Position et compte', '<select id="rpH">' + opts + '</select>', '', 'rpH') +
    '<div class="row2">' + fld('Date exacte (si connue)', '<input type="date" id="rpDate" max="' + todayISO() + '" value="' + esc(known && ex ? ex.payDate : '') + '">', 'laissez vide si vous ne connaissez que l\'année', 'rpDate') + fld('Année (si pas de date exacte)', '<input type="text" inputmode="numeric" id="rpYear" maxlength="4" value="' + esc(yr) + '">', '', 'rpYear') + '</div>' +
    fld('Libellé', '<input type="text" id="rpLabel" value="' + esc(ex ? ex.label : '') + '" placeholder="Régularisation rompus Air Liquide 2026">', 'vide = « Régularisation rompus <actif> <année> »', 'rpLabel') +
    fld('Montant encaissé', '<input type="text" inputmode="decimal" id="rpAmt" value="' + esc(ex ? ex.gross : '') + '" placeholder="ex : 99,37">', '', 'rpAmt') +
    '<div class="notice info"><span>Type : <b>Indemnisation de fractions d\'actions</b> · Catégorie : <b>Indemnisation des rompus</b></span></div><div id="rpErr" class="notice err hide"></div>' +
    '<div class="modal-actions"><div>' + (ex ? '<button class="btn danger" type="button" id="rpDel">' + icon('trash') + 'Supprimer</button>' : '') + '</div><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="rpSave">Enregistrer</button></div></div>');
  if (ex) $('#rpDel', m).onclick = () => { closeModal(); confirmDeletePayments([ex.id]); };
  $('#rpSave', m).onclick = () => {
    const r = Dividends.addRompu(state, { id: ex ? ex.id : undefined, key: ex ? ex.rompuKey : undefined, holdingId: $('#rpH', m).value, date: $('#rpDate', m).value || null, year: $('#rpYear', m).value.trim(), amount: numOrNull($('#rpAmt', m).value), label: $('#rpLabel', m).value }, { uid, today: todayISO() });
    if (!r.ok) { const e = $('#rpErr', m); e.textContent = r.error; e.classList.remove('hide'); return; }
    saveState(); closeModal(); renderPage(); toast('Indemnisation de rompus enregistrée (revenu, hors dividendes).', { ms: 5000 });
  };
}

/* Valide d'un coup les versements générés d'après l'historique de marché (ils deviennent des versements « reçus »). */
/* Mise à jour des dividendes (migration réversible) : sépare le perçu (versements réels) du dû / prévisionnel (estimations rangées dans state.estimates, jamais supprimées),
   rattache les versements réels sans position, corrige le brut Trade Republic. Rien n'est modifié avant validation ; annulable. */
function openDividendMigration() {
  const plan = Dividends.planMigration(state);
  if (plan.empty) { toast('Rien à mettre à jour : les dividendes sont déjà séparés.'); return; }
  const groups = [['orphan_relink', 'Versements réels à rattacher à leur position'], ['orphan_stub', 'Versements réels de sociétés non détenues (position archivée « relevé seul »)'], ['tr_gross', 'Brut Trade Republic mal lu (le montant de l\'export est le brut)']];
  const body = groups.map(([k, t]) => { const its = plan.items.filter((i) => i.kind === k); return its.length ? '<h3 style="margin:12px 0 4px;font-size:14px">' + t + ' (' + its.length + ')</h3><ul style="list-style:none;margin:0;padding:0;max-height:160px;overflow:auto">' + its.map((i) => '<li style="padding:3px 0"><label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" data-au="' + esc(i.key) + '" checked><span><b>' + esc(i.title) + '</b><br><span class="hint">' + esc(i.detail) + '</span></span></label></li>').join('') + '</ul>' : ''; }).join('');
  const est = plan.estimates.length;
  const m = openModal('<h2>Mise à jour des dividendes</h2><div class="sub">Trois catégories restent séparées : <b>perçu</b> (relevés, CSV, saisie), <b>dû</b> (calculé d\'après vos positions) et <b>prévisionnel</b>. Seul le perçu alimente « Dividendes perçus ».</div>' +
    (est ? '<div class="notice info" style="margin:8px 0"><b>' + est + ' estimation(s)</b> (historique de marché, brouillons « à vérifier ») seront <b>rangées à part</b> : elles ne sont pas supprimées et ne comptent plus dans le perçu. Le « dû » est recalculé à la demande (bouton « Dividendes dus »).</div>' : '') + body +
    '<div class="modal-actions"><span class="hint" id="auCount"></span><div class="btn-row"><button class="btn" type="button" data-close>Fermer</button><button class="btn primary" type="button" id="auGo">Appliquer</button></div></div>', { wide: true });
  const sel = () => $$('[data-au]', m).filter((c) => c.checked).map((c) => c.dataset.au), upd = () => { $('#auCount', m).textContent = (plan.items.length ? sel().length + ' / ' + plan.items.length + ' correction(s) sélectionnée(s)' : ''); };
  m.addEventListener('change', upd); upd();
  $('#auGo', m).onclick = () => {
    const on = new Set(sel()); snapshotForUndo('mise à jour des dividendes');
    const r = Dividends.applyMigration(state, Object.assign({}, plan, { items: plan.items.filter((i) => on.has(i.key)) }), { uid }); saveState(); closeModal(); renderPage();
    toast('Dividendes mis à jour : ' + r.estimatesMoved + ' estimation(s) rangée(s), ' + r.relinked + ' rattaché(s), ' + r.regrossed + ' brut corrigé(s). Perçu depuis le 1er janvier : ' + money(Engine.receivedBetween(state, new Date().getFullYear() + '-01-01', todayISO(), incomeMode(), convert, visibleIds()).verified.total) + '.', { ms: 14000, action: { label: 'Annuler', fn: undoLastImport } });
  };
}

/* ===============================================================
   DIVIDENDES DUS (catégorie B : opérations importées × dividendes passés des données de marché) — CALCUL À LA DEMANDE, lecture seule.
   Rien n'est enregistré : un dividende dû n'est jamais compté comme perçu ; seul un versement réel (relevé, CSV, saisie) l'est.
   =============================================================== */
async function runDividendHistory() {
  if (!state.settings.relayUrl) { toast('Renseignez d\'abord le relais de données (Paramètres) : l\'historique des dividendes vient des données de marché.', { error: true }); return; }
  const ids = visibleIds();
  // positions détenues ET positions clôturées (elles ont aussi perçu des dividendes tant qu\'elles étaient détenues)
  const hs = visibleHoldings().concat((state.archive || []).filter((a) => !a.statementOnly && (!ids || ids.has(a.id)))).filter((h) => !Engine.isAccumulating(h) && (h.ticker || h.isin));
  if (!hs.length) { toast('Aucune action ou ETF distribuant à analyser.', { ms: 5000 }); return; }
  let cancelled = false;
  const m = openModal('<h2>Recherche des dividendes passés</h2><div class="sub">Analyse de vos positions (détenues et clôturées), de vos achats et ventes datés, puis de l\'historique des dividendes en espèces (données de marché Yahoo). Rien n\'est enregistré avant votre validation.</div><div class="progress"><i id="dhBar" style="width:0%"></i></div><div id="dhMsg" class="hint" style="margin-top:8px">Préparation…</div><div class="modal-actions"><span></span><button class="btn" type="button" data-close>Annuler</button></div>', { onClose: () => { cancelled = true; } });
  const errors = []; let done = 0; const weekAgo = Date.now() - 7 * 86400000;
  for (const h of hs) {
    if (cancelled) return;
    const msg = $('#dhMsg', m); if (msg) msg.textContent = 'Dividendes de ' + (h.name || h.displayTicker || h.ticker) + ' (' + (done + 1) + ' / ' + hs.length + ')…';
    if (!h.divHist || !h.divHist.at || Date.parse(h.divHist.at) < weekAgo || !h.divHist.currency) {
      try { const r = await market.fetchDividends(h.ticker || h.isin, h.name); h.divHist = { at: new Date().toISOString(), symbol: r.symbol, currency: r.currency, items: r.items }; }
      catch (e) { if (!(state.archive || []).includes(h)) errors.push((h.name || h.ticker) + ' : ' + e.message); if (e.rate || e.fatal) { done = hs.length; break; } }
      await new Promise((r) => setTimeout(r, 250));
    }
    done++; const bar = $('#dhBar', m); if (bar) bar.style.width = Math.round(100 * done / hs.length) + '%';
  }
  if (cancelled) return;
  saveState(); closeModal();
  openDividendReview(Engine.dividendProposals(state, new Date(), uid, { ids: ids || null }), errors);
}

function openDividendReview(res, errors) {
  const rows = res.proposals, cur = (r) => r.currency || 'EUR', batch = rows.filter((r) => !r.atypical && !r.pending);
  const skipped = res.unverifiable.length + res.noData.length + res.accumulating.length + res.notFetched.length + (errors ? errors.length : 0);
  const chip = (n, label, cls) => '<div class="card stat-chip"><span>' + label + '</span><b class="' + (n ? cls : '') + '">' + n + '</b></div>';
  const flag = (r) => r.atypical ? '<span class="badge warn">Montant atypique</span>' : r.pending ? '<span class="badge warn">Récent</span><div class="dg-note">détaché il y a ' + r.ageDays + ' j : paiement peut-être pas encore reçu</div>' : '<span class="badge info">Détachement passé</span><div class="dg-note">il y a ' + r.ageDays + ' j</div>';
  const body = rows.length ? '<div class="tbl-wrap" style="max-height:340px"><table class="tbl"><thead><tr><th>Titre</th><th>Détachement</th><th class="r">Qté éligible</th><th class="r">Par titre</th><th class="r">Brut dû (théorique)</th><th>Statut</th><th></th></tr></thead><tbody>' + rows.map((r, i) =>
    '<tr><td><b>' + esc(r.name) + '</b>' + (r.closed ? ' <span class="badge">clôturée</span>' : '') + '<div class="dg-note">' + esc(r.ticker) + '</div></td><td>' + esc(fmtDate(r.exDate)) + '</td><td class="r">' + fmtNum(r.qty) + '</td><td class="r">' + fmtMoney(r.perShare, cur(r), { d: 4 }) + '</td><td class="r">' + fmtMoney(r.gross, cur(r)) + '</td><td>' + flag(r) + '</td>' +
    '<td><button class="btn sm" type="button" data-rec="' + i + '">Saisir le versement réel</button></td></tr>').join('') + '</tbody></table></div>'
    : '<div class="notice info">Aucun dividende dû non enregistré : ' + (res.already.length ? 'tout ce qui était éligible correspond à un versement réel.' : 'aucun versement éligible trouvé pour vos positions d\'après vos opérations importées.') + '</div>';
  const skipTxt = [].concat(res.unverifiable.map((x) => '<li><b>' + esc(x.name) + '</b> — ' + esc(x.reason) + ' <button class="btn sm" type="button" data-buys="' + esc(x.id) + '">Saisir les achats</button></li>'), res.noData.map((n) => '<li><b>' + esc(n) + '</b> — aucun dividende trouvé dans les données de marché</li>'),
    res.accumulating.map((n) => '<li><b>' + esc(n) + '</b> — ETF capitalisant : aucun dividende perçu</li>'), res.notFetched.map((n) => '<li><b>' + esc(n) + '</b> — données de dividendes non récupérées</li>'), (errors || []).map((e) => '<li>' + esc(e) + '</li>')).join('');
  const m = openModal('<h2>Dividendes dus non enregistrés</h2><div class="sub">Pour chaque titre, l\'application reprend vos <b>achats et ventes datés</b> pour connaître la quantité détenue <b>la veille de chaque détachement</b>, puis le dividende versé par titre (données de marché). C\'est ce à quoi vous aviez <b>théoriquement droit</b> : <b>ces montants ne sont jamais ajoutés à vos dividendes perçus</b>. Retrouvez le versement réel dans votre relevé (import) ou saisissez-le : seul un versement réel compte.</div>' +
    '<div class="chips-row">' + chip(rows.length, 'Dus non enregistrés', 'warn-t') + chip(res.already.length, 'Correspondent à un versement réel', 'pos') + chip(res.notEligible, 'Non éligibles (non détenus)', '') + chip(skipped, 'Titres non calculables', 'warn-t') + '</div>' + body +
    (skipTxt ? '<details class="dg-cols" open><summary>Titres non calculables ou ignorés (' + skipped + ')</summary><ul style="margin:8px 0 0 18px;max-height:150px;overflow:auto">' + skipTxt + '</ul><div class="hint">Importez l\'historique de transactions (ou saisissez les achats) pour qu\'un titre sans opérations devienne calculable : sa date d\'acquisition n\'est jamais supposée.</div></details>' : '') +
    '<div class="modal-actions"><span class="hint">Rien n\'est enregistré sans votre accord.</span><div class="btn-row">' + (batch.length ? '<button class="btn" type="button" id="drAll">Enregistrer ces ' + batch.length + ' dividende(s) comme reçus (calculés)</button>' : '') + '<button class="btn primary" type="button" data-close>Fermer</button></div></div>', { wide: true });
  if ($('#drAll', m)) $('#drAll', m).onclick = async () => {
    const c = await confirmDialog({ title: 'Enregistrer ces dividendes comme reçus ?', body: batch.length + ' versement(s) seront ajoutés à vos <b>dividendes perçus</b>, <b>calculés</b> d\'après la quantité détenue la veille de chaque détachement × le dividende par titre des données de marché. Ils sont marqués « calculé », modifiables et supprimables, et un relevé du courtier importé ensuite les remplacera. Les montants récents ou atypiques ne sont pas inclus. Annulable.', confirmLabel: 'Enregistrer' });
    if (!c.ok) return;
    const prevUndo = state.undo; snapshotForUndo('dividendes calculés'); const r = Dividends.recordDue(state, batch, { uid, today: todayISO() });
    saveState(); closeModal(); renderPage(); toast(r.added + ' dividende(s) enregistré(s) (calculés).', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
  $$('[data-buys]', m).forEach((b) => b.onclick = () => { closeModal(); openBuysModal(b.dataset.buys); });
  $$('[data-rec]', m).forEach((b) => b.onclick = () => { const r = rows[Number(b.dataset.rec)]; closeModal(); openPaymentModal(null, { holdingId: r.holdingId, ticker: r.ticker, name: r.name, exDate: r.exDate, payDate: '', qty: r.qty, currency: r.currency }); });
}

/* ===============================================================
   PORTEFEUILLES / COMPTES
   =============================================================== */
/* Création rapide d'un autre portefeuille (compte-titres) ; il devient le portefeuille affiché. */
function openNewAccountModal(onDone) {
  const m = openModal('<h2>Nouveau portefeuille</h2><div class="sub">Par exemple un deuxième compte-titres, un PEA ou le compte d\'un proche. Les actifs et l\'historique s\'y rattachent à l\'ajout ou à l\'import.</div>' +
    fld('Nom du portefeuille', '<input type="text" id="naName" placeholder="ex : PEA, DEGIRO, Trade Republic" maxlength="40" autocomplete="off">', '', 'naName') +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="naGo">Créer</button></div></div>', {});
  const go = () => {
    const v = $('#naName', m).value.trim(); if (!v) { $('#naName', m).focus(); return; }
    if (state.accounts.some((a) => a.name.toLowerCase() === v.toLowerCase())) { toast('Un portefeuille « ' + v + ' » existe déjà.', { error: true }); return; }
    const a = { id: uid(), name: v }; state.accounts.push(a); view.account = a.id; saveState(); closeModal(); renderPage(); toast('Portefeuille « ' + v + ' » créé.'); if (onDone) onDone(a);
  };
  $('#naGo', m).onclick = go; $('#naName', m).onkeydown = (e) => { if (e.key === 'Enter') go(); }; setTimeout(() => $('#naName', m).focus(), 50);
}
function openAccountsModal() {
  const rows = state.accounts.map((a) => '<div class="list-row" data-id="' + esc(a.id) + '"><input type="text" value="' + esc(a.name) + '" data-rename="' + esc(a.id) + '" aria-label="Nom"><span class="muted" style="white-space:nowrap">' + state.holdings.filter((h) => h.account === a.id).length + ' actif(s)</span><button class="btn sm icon ghost" type="button" data-del="' + esc(a.id) + '" aria-label="Supprimer" ' + (state.accounts.length <= 1 ? 'disabled' : '') + '>' + icon('trash') + '</button></div>').join('');
  const m = openModal('<h2>Portefeuilles / comptes-titres</h2><div class="sub">Séparez par exemple votre CTO et votre PEA. Chaque actif est rattaché à un portefeuille.</div>' + rows +
    '<div class="list-row"><input type="text" id="newAcc" placeholder="Nom du nouveau portefeuille"><button class="btn primary sm" type="button" id="addAcc">Ajouter</button></div><div class="modal-actions"><span></span><button class="btn" type="button" data-close>Fermer</button></div>');
  $$('[data-rename]', m).forEach((i) => i.onchange = () => { const a = state.accounts.find((x) => x.id === i.dataset.rename); if (a && i.value.trim()) { a.name = i.value.trim(); saveState(); renderPage(); } });
  $$('[data-del]', m).forEach((b) => b.onclick = async () => {
    const id = b.dataset.del, n = state.holdings.filter((h) => h.account === id).length, fb = state.accounts.find((a) => a.id !== id);
    const c = await confirmDialog({ title: 'Supprimer ce portefeuille ?', body: n ? n + ' actif(s) seront déplacés vers « ' + esc(fb.name) + ' » (aucun actif n\'est supprimé).' : 'Ce portefeuille est vide.', confirmLabel: 'Supprimer', danger: true });
    if (!c.ok) { openAccountsModal(); return; }
    state.holdings.forEach((h) => { if (h.account === id) h.account = fb.id; }); (state.archive || []).forEach((h) => { if (h.account === id) h.account = fb.id; });
    state.accounts = state.accounts.filter((a) => a.id !== id); if (view.account === id) view.account = 'all';
    saveState(); renderPage(); openAccountsModal();
  });
  $('#addAcc', m).onclick = () => { const v = $('#newAcc', m).value.trim(); if (!v) return; state.accounts.push({ id: uid(), name: v }); saveState(); renderPage(); openAccountsModal(); };
}

/* ===============================================================
   LECTURE DE FICHIERS (CSV / Excel)
   =============================================================== */
function readFileRows(file) {
  return new Promise((resolve, reject) => {
    const name = file.name.toLowerCase(), r = new FileReader();
    if (name.endsWith('.csv') || name.endsWith('.txt')) {
      r.onload = () => {
        if (typeof Papa === 'undefined') return reject(new Error('Bibliothèque CSV indisponible (hors-ligne ?).'));
        let text = r.result; if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
        resolve(Papa.parse(text, { header: false, skipEmptyLines: true }).data);
      };
      r.readAsText(file, 'UTF-8');
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      r.onload = () => {
        if (typeof XLSX === 'undefined') return reject(new Error('Bibliothèque Excel indisponible (hors-ligne ?).'));
        const wb = XLSX.read(new Uint8Array(r.result), { type: 'array' });
        resolve(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '', dateNF: 'yyyy-mm-dd' }));
      };
      r.readAsArrayBuffer(file);
    } else reject(new Error('Format non pris en charge : utilisez un fichier .csv ou .xlsx.'));
    r.onerror = () => reject(new Error('Lecture du fichier impossible.'));
  });
}
function pickFile(accept) {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.style.display = 'none';
    i.onchange = () => { resolve(i.files[0] || null); i.remove(); };
    document.body.appendChild(i); i.click();
  });
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function guessHeaderRow(rows, kws) {
  for (let i = 0; i < Math.min(10, rows.length); i++) { const c = (rows[i] || []).map(norm); if (kws.every((k) => c.some((x) => k.some((w) => x.includes(w))))) return i; }
  return 0;
}
function colSelect(id, headerRow, sel, allowNone) {
  let o = allowNone === false ? '' : '<option value="-1">— Ignorer —</option>';
  headerRow.forEach((h, i) => { o += '<option value="' + i + '"' + (i === sel ? ' selected' : '') + '>' + esc(h || ('Colonne ' + (i + 1))) + '</option>'; });
  return '<select id="' + id + '">' + o + '</select>';
}
function guessCol(headerRow, kws, exclude) { const hs = headerRow.map(norm); for (let i = 0; i < hs.length; i++) { if (exclude && exclude.some((x) => hs[i] === x)) continue; if (kws.some((k) => hs[i] === k)) return i; } for (let i = 0; i < hs.length; i++) { if (kws.some((k) => hs[i].includes(k))) return i; } return -1; }
function previewTable(rows, headerIdx, n) {
  return '<div class="tbl-wrap" style="max-height:200px"><table class="tbl"><tbody>' + rows.slice(0, n || 8).map((r, i) => '<tr style="' + (i === headerIdx ? 'font-weight:700;background:var(--accent-soft)' : '') + '"><td class="muted">' + (i + 1) + '</td>' + r.map((c) => '<td>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
}

/* ===============================================================
   IMPORT DES POSITIONS (relevé de portefeuille : DEGIRO, Trade Republic…)
   =============================================================== */
async function openImportPositions() { return routeImport('positions'); }
function renderPositionsMapping(rows, hIdx) {
  const head = rows[hIdx] || [], n = Math.max.apply(null, rows.map((r) => r.length));
  while (head.length < n) head.push('');
  const T = guessCol(head, ['symbole/isin', 'symbole', 'symbol', 'ticker', 'isin', 'code']), Q = guessCol(head, ['quantite', 'quantity', 'nombre', 'qte', 'qty', 'position', 'en portefeuille']), N = guessCol(head, ['produit', 'nom', 'name', 'societe', 'company', 'libelle']);
  const C = guessCol(head, ['prix de revient', 'pru', 'cout moyen', 'average cost', 'prix moyen', 'average price']), U = guessCol(head, ['devise locale', 'devise', 'currency']);
  const m = openModal('<h2>Importer un relevé de portefeuille</h2><div class="sub">Choisissez les colonnes. La ligne surlignée dans l\'aperçu est l\'en-tête.</div>' +
    fld('Ligne d\'en-tête', '<select id="mH">' + rows.slice(0, 10).map((r, i) => opt(i, 'Ligne ' + (i + 1) + ' — ' + r.slice(0, 3).join(' / '), i === hIdx)).join('') + '</select>', '', 'mH') +
    '<div class="row2">' + fld('Ticker ou ISIN', colSelect('mT', head, T, false), '', 'mT') + fld('Quantité', colSelect('mQ', head, Q, false), '', 'mQ') + '</div>' +
    '<div class="row2">' + fld('Nom (facultatif)', colSelect('mN', head, N), '', 'mN') + fld('Prix de revient unitaire (facultatif)', colSelect('mC', head, C), 'Ne choisissez pas « Clôture » : ce n\'est pas votre prix d\'achat.', 'mC') + '</div>' +
    '<div class="row2">' + fld('Devise (facultatif)', colSelect('mU', head, U), '', 'mU') + fld('Portefeuille de destination', '<select id="mA">' + state.accounts.map((a) => opt(a.id, a.name, (view.account !== 'all' ? view.account : state.accounts[0].id) === a.id)).join('') + '</select>', '', 'mA') + '</div>' +
    '<div id="mSummary" class="notice info" style="margin-top:6px"></div><span class="hint">Les actifs déjà présents (même ISIN, ticker ou nom) sont <b>conservés tels quels</b> : quantité, PRU et toutes leurs données restent inchangés. Seuls les nouveaux actifs sont ajoutés, puis leurs données de marché sont récupérées automatiquement.</span><div class="sec">Aperçu</div>' + previewTable(rows, hIdx) +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="mGo">Importer</button></div></div>', { wide: true });
  $('#mH', m).onchange = (e) => renderPositionsMapping(rows, Number(e.target.value));
  const cols = () => ({ t: Number($('#mT', m).value), q: Number($('#mQ', m).value), nm: Number($('#mN', m).value), cc: Number($('#mC', m).value), cu: Number($('#mU', m).value), acc: $('#mA', m).value });
  const refresh = () => {
    const c = cols(); const sm = $('#mSummary', m);
    if (c.t < 0 || c.q < 0) { sm.innerHTML = '<span>Choisissez les colonnes ticker / ISIN et quantité.</span>'; return null; }
    const r = classifyPositions(rows, hIdx, c);
    sm.innerHTML = '<span><b>' + r.fresh.length + '</b> nouvel(s) actif(s) à ajouter · <b>' + r.dups.length + '</b> déjà présent(s) <b>conservé(s) sans modification</b>' + (r.bad ? ' · ' + r.bad + ' ligne(s) ignorée(s)' : '') + '</span>' +
      (r.dateLike ? '<div class="warn-t" style="margin-top:4px">⚠ ' + r.dateLike + ' valeur(s) de la colonne Quantité ressemblent à des <b>dates</b> : mauvaise colonne choisie ? (ces lignes sont ignorées, jamais lues comme des nombres).</div>' : '') +
      (r.yearLike ? '<div class="warn-t" style="margin-top:4px">⚠ ' + r.yearLike + ' quantité(s) comprise(s) entre 1900 et 2100 : vérifiez qu\'il ne s\'agit pas d\'années.</div>' : '');
    return r;
  };
  $$('select', m).forEach((x) => x.addEventListener('change', (e) => { if (e.target.id !== 'mH') refresh(); }));
  refresh();
  $('#mGo', m).onclick = async () => {
    const c = cols(); if (c.t < 0 || c.q < 0) { toast('Sélectionnez au minimum les colonnes ticker et quantité.', { error: true }); return; }
    const r = classifyPositions(rows, hIdx, c), added = r.fresh;
    notifyDuplicates('relevé de portefeuille', r.dups.map((x) => ({ name: String(x), n: 1 })));
    if (!added.length) { closeModal(); toast('Aucun nouvel actif : ' + r.dups.length + ' déjà présent(s), conservé(s) tel(s) quel(s)' + (r.bad ? ' · ' + r.bad + ' ligne(s) invalide(s) (colonnes mal choisies ?)' : '') + '.', { ms: 6000 }); return; }
    // Les actifs existants ne sont JAMAIS modifiés : on n'ajoute que les nouveaux.
    state.holdings.push.apply(state.holdings, added); saveState(); closeModal(); renderPage();
    toast(added.length + ' nouvel(s) actif(s) ajouté(s) · ' + r.dups.length + ' déjà présent(s) conservé(s) sans modification' + (r.bad ? ' · ' + r.bad + ' ligne(s) ignorée(s)' : '') + '.', { ms: 6000 });
    if (state.settings.relayUrl) await refreshMarket(added);
  };
}

/* Sépare les lignes d'un relevé en NOUVEAUX actifs et actifs DÉJÀ PRÉSENTS (même portefeuille).
   Un actif est « déjà présent » s'il porte le même ISIN, le même ticker ou, à défaut, le même nom
   (cas d'un ancien actif dont l'ISIN n'a pas été conservé). */
function classifyPositions(rows, hIdx, c) {
  const inAcc = state.holdings.filter((h) => h.account === c.acc);
  const keys = new Set(), names = new Set();
  inAcc.forEach((h) => { [h.ticker, h.displayTicker, h.isin].forEach((k) => { if (k) keys.add(String(k).trim().toUpperCase()); }); if (h.name) names.add(norm(h.name)); });
  const fresh = [], dups = []; let bad = 0, dateLike = 0, yearLike = 0;
  rows.slice(hIdx + 1).forEach((r) => {
    const tk = String(r[c.t] || '').trim(), qty = parseNum(r[c.q]);
    if (parseDateLoose(r[c.q])) dateLike++;
    if (!tk || !qty || qty <= 0 || isNaN(qty)) { bad++; return; }
    if (Number.isInteger(qty) && qty >= 1900 && qty <= 2100) yearLike++;
    const name = c.nm >= 0 ? String(r[c.nm] || '').trim() : '';
    if (keys.has(tk.toUpperCase()) || (name && names.has(norm(name)))) { dups.push(tk); return; }
    keys.add(tk.toUpperCase()); if (name) names.add(norm(name));
    const cur = c.cu >= 0 ? String(r[c.cu] || '').trim().toUpperCase() : '';
    fresh.push({ id: uid(), ticker: tk, displayTicker: tk.toUpperCase(), isin: Market.isISIN(tk) ? tk.toUpperCase() : '', name, type: 'stock', quantity: qty,
      avgCost: c.cc >= 0 && !isNaN(parseNum(r[c.cc])) ? parseNum(r[c.cc]) : null, currency: /^[A-Z]{3}$/.test(cur) ? cur : baseCur(), account: c.acc, logo: null, source: 'import', addedAt: todayISO(),
      dividend: { lastAmount: null, anchorMonth: null, frequency: 'quarterly', dateKind: 'pay', none: false } });
  });
  return { fresh, dups, bad, dateLike, yearLike };
}

/* ===============================================================
   IMPORT DES TRANSACTIONS (Trade Republic, DEGIRO, générique)
   Colonnes reconnues automatiquement par leur nom d'en-tête ; l'utilisateur
   vérifie le résultat dans l'aperçu avant l'import.
   =============================================================== */
function classifyTx(typeStr, catStr) {
  const t = norm(typeStr) + ' ' + norm(catStr);
  if (/dividend|dividende|coupon|distribution|ausschuttung/.test(t)) return 'dividend';
  if (/\b(sell|vente|verkauf|cession)\b/.test(t)) return 'sell';
  if (/\b(buy|achat|kauf|purchase|acquisition|saveback|savings plan|plan d.epargne|sparplan|round up|stock perk)\b/.test(t)) return 'buy';
  return 'other';
}
async function openImportTransactions() { return routeImport('generic'); }
function txFromRows(rows, hIdx, cols, opts) {
  const out = { buys: [], sells: [], dividends: [], skipped: 0, bad: 0 };
  const g = (r, k) => cols[k] >= 0 ? r[cols[k]] : '';
  rows.slice(hIdx + 1).forEach((r, ri) => {
    const kind = classifyTx(g(r, 'type'), g(r, 'cat'));
    if (kind === 'other') { out.skipped++; return; }
    const date = parseDateLoose(g(r, 'date')); const sym = String(g(r, 'sym') || '').trim();
    const name = String(g(r, 'name') || '').trim(); const cur = String(g(r, 'cur') || '').trim().toUpperCase();
    const amount = Math.abs(parseNum(g(r, 'amount'))), shares = Math.abs(parseNum(g(r, 'shares'))), price = Math.abs(parseNum(g(r, 'price')));
    const fee = Math.abs(parseNum(g(r, 'fee'))) || 0, tax = cols.tax >= 0 && String(g(r, 'tax')).trim() !== '' ? Math.abs(parseNum(g(r, 'tax'))) : null;
    const ext = String(g(r, 'id') || '').trim();
    if (!date || (!sym && !name)) { out.bad++; return; }
    const base = { date, sym, name, currency: /^[A-Z]{3}$/.test(cur) ? cur : null, ext, line: hIdx + ri + 2, acct: String(g(r, 'acct') || '').trim().toUpperCase() };
    if (kind === 'dividend') {
      if (isNaN(amount) || !amount) { out.bad++; return; }
      let gross, net, taxv = tax && !isNaN(tax) ? tax : null;
      if (opts.divMode === 'gross') { gross = amount; net = taxv !== null ? Math.round((gross - taxv) * 100) / 100 : null; }
      else { net = amount; gross = Math.round((net + (taxv || 0)) * 100) / 100; }
      out.dividends.push(Object.assign(base, { gross, net, tax: taxv, shares: isNaN(shares) ? null : shares, basis: opts.divMode === 'gross' ? 'gross' : 'net' }));
    } else {
      let qty = isNaN(shares) ? NaN : shares, pr = isNaN(price) ? NaN : price;
      if ((isNaN(qty) || !qty) && !isNaN(amount) && pr) qty = amount / pr;
      if ((isNaN(pr) || !pr) && qty && !isNaN(amount)) pr = amount / qty;
      if (!qty || isNaN(qty) || isNaN(pr)) { out.bad++; return; }
      (kind === 'buy' ? out.buys : out.sells).push(Object.assign(base, { qty, price: pr, fees: fee }));
    }
  });
  return out;
}
function renderTxMapping(rows, hIdx, prev) {
  const head = rows[hIdx] || [], n = Math.max.apply(null, rows.map((r) => r.length)); while (head.length < n) head.push('');
  const G = (k, kws) => prev[k] !== undefined ? prev[k] : guessCol(head, kws);
  const sel = { date: G('date', ['datetime', 'date', 'time']), type: G('type', ['type', 'operation', 'transaction', 'description']), cat: G('cat', ['category', 'categorie']), sym: G('sym', ['symbol', 'symbole', 'isin', 'ticker']), name: G('name', ['name', 'nom', 'produit', 'libelle']),
    shares: G('shares', ['shares', 'quantite', 'quantity', 'nombre', 'qty']), price: G('price', ['price', 'prix', 'cours']), amount: G('amount', ['amount', 'montant', 'total', 'valeur']), fee: G('fee', ['fee', 'frais', 'commission']), tax: G('tax', ['tax', 'impot', 'retenue', 'taxe']),
    cur: G('cur', ['currency', 'devise']), id: G('id', ['transaction id', 'transaction_id', 'id']), acct: G('acct', ['account_type', 'account type', 'type de compte']) };
  const isTR = head.map(norm).includes('transaction_id') || head.map(norm).includes('asset_class');
  const divMode = prev.divMode || 'gross';
  const m = openModal('<h2>Importer des transactions</h2><div class="sub">' + (isTR ? 'Format <b>Trade Republic</b> reconnu. ' : '') + 'Vérifiez les colonnes, puis contrôlez le résultat avant d\'importer.</div>' +
    fld('Ligne d\'en-tête', '<select id="xH">' + rows.slice(0, 10).map((r, i) => opt(i, 'Ligne ' + (i + 1) + ' — ' + r.slice(0, 3).join(' / '), i === hIdx)).join('') + '</select>', '', 'xH') +
    '<div class="row2">' + fld('Date', colSelect('xdate', head, sel.date, false), '', 'xdate') + fld('Type d\'opération', colSelect('xtype', head, sel.type, false), 'Achat, vente, dividende…', 'xtype') + '</div>' +
    '<div class="row2">' + fld('Catégorie (facultatif)', colSelect('xcat', head, sel.cat), '', 'xcat') + fld('ISIN / symbole', colSelect('xsym', head, sel.sym), '', 'xsym') + '</div>' +
    '<div class="row2">' + fld('Nom de l\'actif', colSelect('xname', head, sel.name), '', 'xname') + fld('Quantité', colSelect('xshares', head, sel.shares), '', 'xshares') + '</div>' +
    '<div class="row2">' + fld('Prix unitaire', colSelect('xprice', head, sel.price), '', 'xprice') + fld('Montant', colSelect('xamount', head, sel.amount), '', 'xamount') + '</div>' +
    '<div class="row2">' + fld('Frais', colSelect('xfee', head, sel.fee), '', 'xfee') + fld('Retenue / impôt', colSelect('xtax', head, sel.tax), '', 'xtax') + '</div>' +
    '<div class="row2">' + fld('Devise', colSelect('xcur', head, sel.cur), '', 'xcur') + fld('Identifiant de transaction (anti-doublon)', colSelect('xid', head, sel.id), '', 'xid') + '</div>' +
    fld('Le montant d\'un dividende est…', '<select id="xmode">' + opt('gross', 'le brut (avant retenue) — cas Trade Republic', divMode === 'gross') + opt('net', 'le net reçu (après retenue)', divMode === 'net') + '</select>', 'Détermine le calcul du brut et du net enregistrés.', 'xmode') +
    fld('Type de compte (facultatif)', colSelect('xacct', head, sel.acct), 'Ex. « PEA » ou « DEFAULT » (CTO) chez Trade Republic : chaque type est rangé dans le portefeuille choisi.', 'xacct') + '<div id="xAccMap"></div>' +
    fld('Portefeuille pour les nouveaux actifs', '<select id="xacc">' + state.accounts.map((a) => opt(a.id, a.name, (view.account !== 'all' ? view.account : state.accounts[0].id) === a.id)).join('') + '</select>', '', 'xacc') +
    '<div id="xSummary" class="notice info" style="margin-top:6px"></div><div id="xPrev"></div>' +
    '<label class="chk"><input type="checkbox" id="xNew" checked><span>Créer les actifs qui ne sont pas encore dans le portefeuille (quantité et prix de revient calculés)</span></label>' +
    '<label class="chk"><input type="checkbox" id="xUpd"><span>Mettre aussi à jour la quantité et le prix de revient des actifs existants (seulement si le fichier couvre tout l\'historique)</span></label>' +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="xGo">Importer</button></div></div>', { wide: true });
  const cols = () => { const c = {}; ['date', 'type', 'cat', 'sym', 'name', 'shares', 'price', 'amount', 'fee', 'tax', 'cur', 'id', 'acct'].forEach((k) => { c[k] = Number($('#x' + k, m).value); }); return c; };
  const accMap = Object.assign({}, prev.accMap || {}); let relinkOn = prev.relink !== false;
  const guessAcct = (v) => {
    const pea = state.accounts.find((a) => /\bpea\b/i.test(a.name)), cto = state.accounts.find((a) => !/\bpea\b/i.test(a.name) && /cto|compte.?titres|trade/i.test(a.name));
    if (v === 'PEA' && pea) return pea.id; if ((v === 'DEFAULT' || v === 'CTO') && cto) return cto.id; return null;
  };
  const refresh = () => {
    const parsed = txFromRows(rows, hIdx, cols(), { divMode: $('#xmode', m).value });
    {
      const all = [].concat(parsed.buys, parsed.sells, parsed.dividends), vals = Array.from(new Set(all.map((r) => r.acct).filter(Boolean))), box = $('#xAccMap', m), defAcc = $('#xacc', m).value;
      vals.forEach((v) => { if (!accMap[v] || !state.accounts.some((a) => a.id === accMap[v])) accMap[v] = guessAcct(v) || defAcc; });
      const elsewhere = new Map();
      all.forEach((r) => {
        const acc = (r.acct && accMap[r.acct]) || defAcc; if (holdingMatching(r, acc, true)) return;
        const other = holdingMatching(r, acc, false); if (other) elsewhere.set(String(r.sym || norm(r.name)).toUpperCase(), (r.name || r.sym) + ' (dans « ' + accountName(other.account) + ' »)');
      });
      // opérations du fichier DÉJÀ présentes (même identifiant) : où se trouvent-elles ? (elles ne seront pas ajoutées une seconde fois)
      const byExt = new Map(state.transactions.filter((t) => t.extId).map((t) => [t.extId, t])), known = new Map();
      [].concat(parsed.buys, parsed.sells).forEach((r) => {
        const t = r.ext && byExt.get(r.ext); if (!t) return;
        const have = instrumentById(t.holdingId), acc = (r.acct && accMap[r.acct]) || defAcc, tgt = holdingMatching(r, acc, true);
        const e = known.get(t.holdingId) || { n: 0, name: have ? (have.name || have.displayTicker || have.ticker) : 'position supprimée', where: have ? accountName(have.account) : '—', other: !!((tgt || $('#xNew', m).checked) && !(tgt && tgt.id === t.holdingId)) };
        e.n++; known.set(t.holdingId, e);
      });
      const knownHtml = known.size ? '<div class="notice ' + (Array.from(known.values()).some((e) => e.other) ? 'warn' : 'info') + '" style="margin:6px 0"><span><b>' + Array.from(known.values()).reduce((x, e) => x + e.n, 0) + ' opération(s) du fichier sont déjà dans l\'application</b> (même identifiant, elles ne seront pas ajoutées une seconde fois) : ' + esc(Array.from(known.values()).map((e) => e.n + ' dans « ' + e.name + ' » (' + e.where + ')').join(' ; ')) + '.' + (Array.from(known.values()).some((e) => e.other) ? ' <b>Certaines sont rattachées à une AUTRE position que celle du portefeuille choisi</b> : elles peuvent être rattachées à la bonne position pendant l\'import.' : '') + '</span></div>' + (Array.from(known.values()).some((e) => e.other) ? '<label class="chk"><input type="checkbox" id="xRelink"' + (relinkOn ? ' checked' : '') + '><span>Rattacher ces opérations à la position du portefeuille choisi (rien n\'est créé ni supprimé ; annulable)</span></label>' : '') : '';
      box.innerHTML = knownHtml + (vals.length ? '<div class="notice info" style="margin:6px 0"><span>Le fichier distingue plusieurs types de compte : chacun est rangé dans le portefeuille choisi ci-dessous.</span></div>' + vals.map((v) => '<div class="field"><label>Type « ' + esc(v) + ' » → portefeuille</label><select data-av="' + esc(v) + '">' + state.accounts.map((a) => opt(a.id, a.name, accMap[v] === a.id)).join('') + '</select></div>').join('') : '') +
        (elsewhere.size ? '<div class="notice warn" style="margin:6px 0"><span><b>' + elsewhere.size + ' actif(s) du fichier existent déjà dans un AUTRE portefeuille</b> : ' + esc(Array.from(elsewhere.values()).slice(0, 6).join(' ; ')) + (elsewhere.size > 6 ? '…' : '') + '. Si leurs achats doivent rejoindre ces positions, choisissez ce portefeuille ; sinon des doublons seront créés.</span></div>' : '');
      { const rl = $('#xRelink', box); if (rl) rl.onchange = () => { relinkOn = rl.checked; }; }
      $$('[data-av]', box).forEach((sl) => { sl.onchange = () => { accMap[sl.dataset.av] = sl.value; refresh(); }; });
    }
    $('#xSummary', m).innerHTML = '<span><b>' + parsed.buys.length + '</b> achat(s) · <b>' + parsed.sells.length + '</b> vente(s) · <b>' + parsed.dividends.length + '</b> dividende(s) détecté(s)' + (parsed.skipped ? ' · ' + parsed.skipped + ' autre(s) opération(s) ignorée(s) (dépôts, intérêts, cartes…)' : '') + (parsed.bad ? ' · ' + parsed.bad + ' ligne(s) illisible(s)' : '') + '</span>';
    const sample = parsed.dividends.slice(0, 4).map((d) => '<tr><td>' + esc(d.date) + '</td><td>' + esc(d.name || d.sym) + '</td><td class="r">' + fmtMoney(d.gross, d.currency || 'EUR') + '</td><td class="r">' + (d.tax === null ? '—' : fmtMoney(d.tax, d.currency || 'EUR')) + '</td><td class="r">' + (d.net === null ? '—' : fmtMoney(d.net, d.currency || 'EUR')) + '</td></tr>').join('');
    $('#xPrev', m).innerHTML = sample ? '<div class="sec">Dividendes — aperçu (brut / retenue / net)</div><div class="tbl-wrap"><table class="tbl"><tbody>' + sample + '</tbody></table></div>' : '';
    return parsed;
  };
  $$('select', m).forEach((s) => s.addEventListener('change', (e) => { if (e.target.id === 'xH') renderTxMapping(rows, Number(e.target.value), {}); else refresh(); }));
  refresh();
  $('#xGo', m).onclick = () => { const parsed = refresh(); commitTransactions(parsed, { acc: $('#xacc', m).value, accMap: accMap, relink: $('#xRelink', m) ? $('#xRelink', m).checked : true, createNew: $('#xNew', m).checked, updateExisting: $('#xUpd', m).checked }); };
}
/* Position détenue qui correspond à une ligne de fichier (même ISIN, même ticker ou même nom). same = true : dans le portefeuille acc ; false : dans un autre portefeuille. */
function holdingMatching(r, acc, same) {
  const s = String(r.sym || '').toUpperCase(), nmn = norm(r.name);
  return state.holdings.find((h) => (same ? h.account === acc : h.account !== acc) && ((s && (String(h.isin || '').toUpperCase() === s || String(h.ticker).toUpperCase() === s)) || (nmn && norm(h.name) === nmn)));
}
function commitTransactions(p, o) {
  if (!p.buys.length && !p.sells.length && !p.dividends.length) { toast('Aucune opération exploitable : vérifiez les colonnes choisies, ou saisissez vos positions à la main.', { error: true, ms: 12000, action: { label: 'Saisir à la main', fn: () => { closeModal(); openHoldingModal(null); } } }); return; }
  const accOf = (r) => (r.acct && o.accMap && o.accMap[r.acct]) || o.acc;       // portefeuille de la ligne : celui du type de compte (PEA, CTO…) du fichier, sinon le portefeuille choisi
  const findHolding = (r) => {
    const s = r.sym.toUpperCase(), nmn = norm(r.name);
    return state.holdings.find((h) => h.account === accOf(r) && ((s && (String(h.isin || '').toUpperCase() === s || String(h.ticker).toUpperCase() === s)) || (nmn && norm(h.name) === nmn)));   // les comptes restent indépendants : jamais de rattachement à la position d'un autre compte
  };
  snapshotForUndo('import de transactions');                // l'import peut être annulé (bouton « Annuler l'import » du message)
  const created = [], touched = new Set(), dupBy = {}; let dupTx = 0, noHolding = 0;
  const all = p.buys.map((x) => Object.assign(x, { kind: 'buy' })).concat(p.sells.map((x) => Object.assign(x, { kind: 'sell' })), p.dividends.map((x) => Object.assign(x, { kind: 'dividend' })));
  const findArchived = (r) => {      // position déjà clôturée du même portefeuille : ses opérations et dividendes s'y rattachent (jamais de doublon)
    const s = r.sym.toUpperCase(), nmn = norm(r.name);
    return (state.archive || []).find((x) => !x.statementOnly && x.account === accOf(r) && ((s && (String(x.isin || '').toUpperCase() === s || String(x.ticker || '').toUpperCase() === s)) || (nmn && norm(x.name) === nmn)));
  };
  const resolve = (r) => {
    let h = findHolding(r) || created.find((c) => c.account === accOf(r) && ((r.sym && (c.isin === r.sym.toUpperCase() || c.ticker.toUpperCase() === r.sym.toUpperCase())) || (r.name && norm(c.name) === norm(r.name)))) || findArchived(r);
    if (!h && o.createNew) {
      const sym = r.sym || r.name;
      h = { id: uid(), ticker: sym, displayTicker: sym.toUpperCase(), isin: Market.isISIN(sym) ? sym.toUpperCase() : '', name: r.name || '', type: 'stock', quantity: 0, avgCost: null, currency: r.currency || baseCur(), account: accOf(r), logo: null, source: 'import-tx', addedAt: r.date,
        dividend: { lastAmount: null, anchorMonth: null, frequency: 'quarterly', dateKind: 'pay', none: false } };
      created.push(h);
    }
    return h;
  };
  const txKeys = new Set(state.transactions.map((t) => t.extId || [t.type, t.date, t.holdingId, t.qty, t.price].join('|'))), byExtId = new Map(state.transactions.filter((t) => t.extId).map((t) => [t.extId, t])); let relinked = 0;
  const newTx = [], incoming = [];
  all.forEach((r) => {
    const h = resolve(r); if (!h) { noHolding++; return; }
    touched.add(h);
    if (r.kind === 'dividend') {
      const qty = r.shares || Engine.quantityAt(state, h, r.date) || h.quantity;
      incoming.push({ account: h.account, holdingId: h.id, isin: h.isin || '', name: h.name || r.name, ticker: h.displayTicker || h.ticker, payDate: r.date, currency: r.currency || h.currency, gross: r.gross, tax: r.tax, net: r.net, qty,
        perShare: r.shares ? Math.round(r.gross / r.shares * 10000) / 10000 : null, source: 'csv', brokerId: r.ext || null, amountBasis: r.basis, origin: { broker: accountName(h.account), file: lastImportName, line: r.line || null } });
    } else {
      const tx = { id: uid(), holdingId: h.id, ticker: h.displayTicker || h.ticker, name: h.name || r.name, date: r.date, type: r.kind, qty: r.qty, price: r.price, fees: r.fees || 0, currency: r.currency || h.currency, source: 'csv', extId: r.ext || undefined };
      const key = r.ext || [tx.type, tx.date, tx.holdingId, tx.qty, tx.price].join('|');
      const ex = r.ext && byExtId.get(r.ext);           // même identifiant du courtier : c'est la même opération
      if (txKeys.has(key) && o.relink && ex && ex.holdingId !== h.id && !ex.movedFrom) {      // déjà présente mais rattachée à une AUTRE position (doublon d'un ancien import) : rattachée à la bonne ; jamais si l'utilisateur l'a déplacée lui-même
        const from = instrumentById(ex.holdingId); ex.movedFrom = { holdingId: ex.holdingId, name: from ? (from.name || from.displayTicker || from.ticker || '') : '', at: todayISO() }; ex.holdingId = h.id; relinked++; return;
      }
      if (txKeys.has(key)) { dupTx++; const nm = h.name || h.displayTicker || h.ticker; dupBy[nm] = (dupBy[nm] || 0) + 1; return; }
      txKeys.add(key); newTx.push(tx);
    }
  });
  created.forEach((h) => state.holdings.push(h));
  state.transactions.push.apply(state.transactions, newTx);
  // dividendes : identifiants stables, rapprochement avec l'existant (réimporter le même fichier ne crée rien), compte rendu et journal
  const impId = uid(); Dividends.stableIds(incoming, 'csv');
  const rec = Dividends.reconcile(state, incoming, {}), dv = Dividends.applyReconcile(state, rec, { uid, importId: impId });
  Dividends.learnPayLags(state, Market, todayISO());
  Dividends.logImport(state, { id: impId, kind: 'transactions', name: lastImportName, account: o.acc, report: Object.assign({ newTx: newTx.length, dupTx }, dv) });
  // quantité et prix de revient : actifs créés (toujours) ; existants (si demandé)
  const reopened = [];
  touched.forEach((h) => {
    if (!state.holdings.includes(h)) {       // position clôturée recevant de nouvelles opérations : date de clôture mise à jour ; rouverte seulement si le grand livre indique à nouveau des titres
      const led = Ledger.run(Ledger.entriesFor(state, h).entries);
      if (led.qty > 1e-8) { if (Ledger.promote(state, h.id, { uid, today: todayISO() }).ok) reopened.push(h.name || h.displayTicker || h.ticker); } else if (led.last) h.closedAt = led.last;
      return;
    }
    if (!(created.indexOf(h) >= 0 || o.updateExisting)) return;
    const pos = Engine.positionFor(state, h);                      // même moteur que l'import d'historique (grand livre) : splits validés, ordre des opérations, PRU inconnu si un montant manque
    h.quantity = pos.quantity; h.avgCost = pos.avgCost;
    if (pos.avgCost != null) h.costCurrency = pos.costCurrency;      // devise du PRU = devise des montants du relevé (et non celle de la cotation Yahoo, qui peut différer)
  });
  // position créée par ce fichier et entièrement vendue (achat et vente dans le même relevé) : elle va directement dans « Clôturées » avec ses opérations et ses dividendes
  const closedNow = created.filter((h) => !(Number(h.quantity) > 1e-8) && state.transactions.some((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell')));
  closedNow.forEach((h) => Ledger.archiveKept(state, h.id, { uid, today: todayISO() }));
  saveState(); closeModal(); renderPage();
  const msg = [newTx.length + ' opération(s)', 'dividendes : ' + dv.fresh + ' nouveau(x), ' + (dv.known + dv.adopted) + ' déjà connu(s), ' + dv.updated + ' corrigé(s)/mis à jour, ' + dv.ignored + ' ignoré(s)' + (dv.repeated ? ', ' + dv.repeated + ' identifiant(s) courtier répété(s) dans le fichier (conservés tous)' : '')];
  if (created.length - closedNow.length) msg.push((created.length - closedNow.length) + ' actif(s) créé(s)');
  if (closedNow.length) msg.push(closedNow.length + ' position(s) soldée(s) rangée(s) dans « Clôturées »');
  if (reopened.length) msg.push(reopened.length + ' position(s) clôturée(s) rouverte(s) : ' + reopened.join(', '));
  if (relinked) msg.push(relinked + ' opération(s) déjà présente(s) rattachée(s) à la bonne position');
  if (dupTx) { msg.push(dupTx + ' opération(s) déjà connue(s)'); notifyDuplicates(lastImportName, Object.keys(dupBy).map((k) => ({ name: k, n: dupBy[k] }))); } if (noHolding) msg.push(noHolding + ' sans actif correspondant');
  toast('Import : ' + msg.join(' · ') + '.', { ms: 14000, action: { label: 'Annuler l\'import', fn: undoLastImport } });
  const openNew = created.filter((h) => closedNow.indexOf(h) < 0), closedArch = closedNow.map((h) => (state.archive || []).find((x) => x.id === h.id)).filter(Boolean);
  (state.settings.relayUrl ? Promise.resolve().then(() => (openNew.length ? refreshMarket(openNew) : null)).then(() => (closedArch.length ? refreshArchive(closedArch, todayISO()).then(() => saveState()) : null)) : Promise.resolve()).then(() => runDividendAnalysis({ auto: true, ids: null })).catch((e) => console.error(e));
}


/* ==================================================================
   Aides « résolution manuelle » des notifications.
   ================================================================== */
/* Liste de lignes avec un bouton chacune : rows = [{ label, note, btn, run }]. */
function openActionList(title, sub, rows, more) {
  const m = openModal('<h2>' + esc(title) + '</h2><div class="sub">' + sub + '</div><div class="act-list">' + rows.map((r, i) => '<div class="diag-item lvl-warn"><div class="diag-h"><b>' + esc(r.label) + '</b></div>' + (r.note ? '<div class="diag-line muted">' + esc(r.note) + '</div>' : '') + '<div class="btn-row" style="margin-top:6px"><button class="btn sm primary" type="button" data-al="' + i + '">' + esc(r.btn || 'Corriger…') + '</button>' + (r.run2 ? '<button class="btn sm" type="button" data-al2="' + i + '">' + esc(r.btn2 || 'Autre…') + '</button>' : '') + (r.run3 ? '<button class="btn sm" type="button" data-al3="' + i + '">' + esc(r.btn3 || 'Autre…') + '</button>' : '') + '</div></div>').join('') + (more ? '<div class="hint">' + esc(more) + '</div>' : '') + '</div><div class="modal-actions"><span></span><button class="btn" type="button" data-close>Fermer</button></div>');
  $$('[data-al]', m).forEach((b) => b.onclick = () => { const r = rows[Number(b.dataset.al)]; closeModal(); r.run(); });
  $$('[data-al2]', m).forEach((b) => b.onclick = () => { const r = rows[Number(b.dataset.al2)]; closeModal(); r.run2(); });
  $$('[data-al3]', m).forEach((b) => b.onclick = () => { const r = rows[Number(b.dataset.al3)]; closeModal(); r.run3(); });
}
const holdingByNameAny = (name) => state.holdings.concat(state.archive || []).find((h) => (h.name || h.displayTicker || h.ticker) === name);
/* Actifs dont l'actualisation échoue : corriger le symbole, la place de cotation ou le nom. */
function openFailingHoldings(list) {
  const hs = (list || state.holdings.concat((state.archive || []).filter((x) => !x.statementOnly)).filter((h) => h.marketError)).filter((h) => h.listing !== 'delisted' && !h.marketOff);
  if (!hs.length) { toast('Aucun actif en échec pour le moment.'); return; }
  openActionList('Actifs à corriger', 'Pour chaque titre : corrigez le symbole (ex. « AI.PA » pour Air Liquide à Paris) <b>ou</b> indiquez qu\'il n\'est plus coté en bourse (radiation, liquidation, rachat), ou choisissez <b>« Ne plus actualiser »</b> si Yahoo ne connaît tout simplement pas ce titre : son cours est alors saisi à la main et l\'erreur ne revient plus.', hs.slice(0, 40).map((h) => ({ label: (h.name || h.displayTicker || h.ticker) + ' (' + (h.displayTicker || h.ticker || h.isin) + ')' + (instrumentIsArchived(h.id) ? ' · position clôturée' : ''), note: h.marketError || (h.isin ? h.isin : ''), btn: 'Corriger le symbole…', run: () => openInstrumentFix(h.id), btn2: 'Plus cotée en bourse…', run2: () => openDelistModal(h.id), btn3: 'Ne plus actualiser', run3: () => setMarketOff(h.id) })), hs.length > 40 ? (hs.length - 40) + ' autre(s) non affichés.' : '');
}
const instrumentIsArchived = (id) => !state.holdings.some((h) => h.id === id) && (state.archive || []).some((x) => x.id === id);
/* Correction d'un actif : fiche complète pour une position détenue, petite fenêtre pour une position clôturée (qui n'a pas de fiche). */
function openInstrumentFix(id) {
  if (state.holdings.some((h) => h.id === id)) { openHoldingModal(id); return; }
  const a = (state.archive || []).find((x) => x.id === id); if (!a) { toast('Actif introuvable.', { error: true }); return; }
  const m = openModal('<h2>' + esc(a.name || a.ticker || a.isin) + ' <span class="muted" style="font-weight:400">· position clôturée</span></h2><div class="sub">Cette position n\'est plus détenue : son symbole sert seulement à valoriser le passé (courbe de valeur). Corrigez-le, ou indiquez que la société n\'est plus cotée.</div>' +
    fld('Symbole boursier ou ISIN', '<input type="text" id="afTicker" value="' + esc(a.ticker || a.isin || '') + '" autocomplete="off" autocapitalize="characters">', 'Ex. AI.PA (Paris), SAP.DE (Allemagne), ou l\'ISIN.', 'afTicker') + '<div id="afSym" style="margin:-4px 0 10px"></div>' +
    '<label class="chk" style="margin:0 0 10px"><input type="checkbox" id="afOff"' + (a.marketOff ? ' checked' : '') + '><span>Ne plus chercher son cours (Yahoo ne connaît pas ce titre)</span></label>' +
    fld('Cotation', '<select id="afListing">' + opt('', 'Cotée en bourse', a.listing !== 'delisted') + opt('delisted', 'Plus cotée en bourse (radiée, liquidée, rachetée…)', a.listing === 'delisted') + '</select>', 'Une société déclarée « plus cotée » n\'est plus actualisée (plus d\'erreur).', 'afListing') +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="afOk">Enregistrer</button></div>');
  if (a.marketError && Market.isISIN(a.isin || a.ticker)) showSymbolSuggestions($('#afSym', m), a.isin || a.ticker, a.name, (x) => { $('#afTicker', m).value = x.symbol; });
  $('#afOk', m).onclick = async () => {
    const t = $('#afTicker', m).value.trim(), lst = $('#afListing', m).value, before = JSON.stringify([a.ticker, a.listing]);
    if (lst !== 'delisted' && !t) { toast('Renseignez un symbole ou un ISIN.', { error: true }); return; }
    if ($('#afOff', m).checked) { a.marketOff = true; a.marketError = null; delete a.listingSuspect; } else delete a.marketOff;
    if (t) { a.ticker = t; if (Market.isISIN(t)) a.isin = t.toUpperCase(); }
    if (lst === 'delisted') { if (a.listing !== 'delisted') a.delistedAt = null; a.listing = 'delisted'; a.marketError = null; delete a.listingSuspect; } else { delete a.listing; delete a.delistedAt; }
    const changed = before !== JSON.stringify([a.ticker, a.listing]);
    if (changed && lst !== 'delisted') { a.marketError = null; delete a.listingSuspect; delete a.hist; }
    saveState(); closeModal();
    if (changed && lst !== 'delisted' && state.settings.relayUrl) { toast('Vérification du symbole…', { ms: 2000 }); await refreshArchive([a], todayISO()); saveState(); toast(a.marketError ? 'Toujours introuvable : ' + a.marketError : 'Symbole vérifié : historique chargé.', { error: !!a.marketError, ms: 6000 }); }
    else toast('Enregistré.');
    afterInstrumentFix();
  };
}
/* Après une correction : toutes les notifications sont recalculées, y compris celles de la page d'accueil. */
function afterInstrumentFix() {
  updateMarketNotices(); if (view.page === 'home') renderPage(); else { Notify.clear('home'); renderPageSoft(); }
}
/* Devises sans taux de change : taux saisi à la main (1 EUR = … devise), utilisé seulement quand le taux officiel manque. */
function missingFxCurrencies() {
  const cs = new Set(); state.holdings.concat(state.archive || []).forEach((h) => { cs.add(h.currency || 'EUR'); cs.add(Engine.costCur(h)); }); (state.payments || []).forEach((p) => cs.add(p.currency || 'EUR')); (state.transactions || []).forEach((t) => cs.add(t.acctCur || 'EUR'));
  return Array.from(cs).filter((c) => c && c !== 'EUR' && (convert(1, c) === null || (!(fx.rates || {})[c] && (state.settings.fxManual || {})[c]))).sort();
}
function openManualFx(only) {
  const cs = (only && only.length ? only : missingFxCurrencies()); if (!cs.length) { toast('Tous les taux de change sont disponibles.'); return; }
  const man = state.settings.fxManual || {};
  const m = openModal('<h2>Saisir un taux de change</h2><div class="sub">Pour chaque devise, indiquez combien vaut <b>1 euro</b> (ex. 1 EUR = 1,08 USD). Ce taux n\'est utilisé <b>que tant que le taux officiel (BCE) est indisponible</b> ; vous pouvez le retirer à tout moment (champ vide).</div>' + cs.map((c, i) => fld('1 EUR = … ' + esc(c), '<input type="number" id="mfx' + i + '" min="0" step="any" inputmode="decimal" value="' + esc(man[c] || '') + '">', '', 'mfx' + i)).join('') +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="mfxOk">Enregistrer</button></div>');
  $('#mfxOk', m).onclick = () => {
    const next = Object.assign({}, state.settings.fxManual || {}); let bad = false;
    cs.forEach((c, i) => { const v = $('#mfx' + i, m).value.trim(); if (!v) delete next[c]; else if (Number(v) > 0) next[c] = Number(v); else bad = true; });
    if (bad) { toast('Taux invalide (nombre positif attendu).', { error: true }); return; }
    state.settings.fxManual = next; saveState(); closeModal(); renderPage(); toast('Taux enregistré(s).');
  };
}

/* Société plus cotée en bourse (radiée, liquidée, rachetée) : décision de l'utilisateur, jamais automatique. */
function openDelistModal(id) {
  const h = instrumentById(id); if (!h) return;
  const isHolding = state.holdings.some((x) => x.id === id);
  const nm = h.name || h.displayTicker || h.ticker;
  const m = openModal('<h2>' + esc(nm) + ' : plus cotée en bourse</h2><div class="sub">La société a été radiée, liquidée ou rachetée. L\'actualisation s\'arrête pour ce titre (plus d\'erreur), aucun dividende n\'est prévu ; <b>vos versements et opérations déjà enregistrés sont conservés</b>. La position reste dans votre portefeuille au dernier cours connu' + (h.price > 0 ? ' (' + esc(fmtMoney(h.price, h.currency || 'EUR')) + ')' : '') + ' ; si elle est sans valeur ou vendue, utilisez « Clôturer la position… ».</div>' +
    fld('Date de radiation ou de dernière cotation (facultatif)', '<input type="date" id="dlDate" max="' + todayISO() + '">', 'À titre d\'information.', 'dlDate') +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><div class="btn-row"><button class="btn" type="button" id="dlSell">Clôturer la position…</button><button class="btn primary" type="button" id="dlOk">Marquer comme plus cotée</button></div></div>');
  if (!isHolding) $('#dlSell', m).textContent = 'Enregistrer la liquidation…';
  $('#dlSell', m).onclick = () => { closeModal(); if (isHolding) openSellModal(id); else openLiquidationModal(id); };
  $('#dlOk', m).onclick = () => {
    const before = clone(h), dt = $('#dlDate', m).value;
    h.listing = 'delisted'; h.delistedAt = dt || null; delete h.listingSuspect; h.marketError = null;
    if (isHolding) { const dv = h.dividend = h.dividend || {}; dv.none = true; dv.lastAmount = null; dv.anchorMonth = null; dv.frequency = 'none'; dv.slots = null; }
    saveState(); closeModal(); afterInstrumentFix();
    toast(nm + ' marquée comme plus cotée.', { ms: 9000, action: { label: 'Annuler', fn: () => { const L = isHolding ? state.holdings : state.archive, i = L.findIndex((x) => x.id === h.id); if (i >= 0) { L[i] = before; saveState(); afterInstrumentFix(); } } } });
  };
}

/* Liquidation d'une position clôturée (ex. société radiée) : enregistre la vente des titres restants et la plus ou moins-value. */
function openLiquidationModal(id) {
  const a = (state.archive || []).find((x) => x.id === id); if (!a) return;
  const led = Ledger.run(Ledger.entriesFor(state, a).entries), cur = Ledger.entriesFor(state, a).cur;
  if (!(led.qty > 1e-8)) { toast('Rien à liquider : l\'historique ne montre plus aucun titre en portefeuille.'); return; }
  const m = openModal('<h2>Enregistrer la liquidation</h2><div class="sub"><b>' + esc(a.name || a.ticker) + '</b> : l\'historique montre encore <b>' + fmtNum(led.qty) + '</b> titre(s)' + (led.cost ? ' pour un coût de <b>' + fmtMoney(led.cost, cur) + '</b>' : '') + '. Indiquez ce qui a été reçu à la liquidation : <b>0 si la société est sans valeur</b> (la moins-value est alors égale au coût). Vos achats, dividendes et dates restent enregistrés.</div>' +
    fld('Date de la liquidation ou de la radiation', '<input type="date" id="lqDate" value="' + esc(a.delistedAt || todayISO()) + '" max="' + todayISO() + '">', '', 'lqDate') +
    fld('Produit total reçu (' + esc(cur) + ')', '<input type="text" inputmode="decimal" id="lqAmt" value="0">', 'Net des frais. 0 = titres sans valeur.', 'lqAmt') +
    '<div id="lqErr" class="notice err hide"></div><div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="lqOk">Enregistrer la liquidation</button></div>');
  $('#lqOk', m).onclick = () => {
    const prevUndo = state.undo; snapshotForUndo('liquidation de ' + (a.name || a.ticker));
    const r = Ledger.liquidateArchived(state, id, { date: $('#lqDate', m).value, proceeds: numOrNull($('#lqAmt', m).value) }, { uid, today: todayISO() });
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; const e = $('#lqErr', m); e.textContent = r.error; e.classList.remove('hide'); return; }
    saveState(); closeModal(); renderPage();
    toast('Liquidation enregistrée' + (r.realized == null ? '' : ' · résultat réalisé ' + (r.realized >= 0 ? '+' : '') + fmtMoney(r.realized, r.cur)) + '.', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
}


/* ==================================================================
   REVUE EN LOT DES SOCIÉTÉS PROBABLEMENT PLUS COTÉES
   Liste → PDF (à faire vérifier, par exemple par un assistant IA) → import du fichier de résultats (dates de radiation) avec aperçu ;
   rien n'est appliqué sans confirmation, rien n'est supprimé.
   ================================================================== */
const pendingListing = () => state.holdings.concat((state.archive || []).filter((x) => !x.statementOnly)).filter((h) => h.listing !== 'delisted' && (h.listingSuspect || h.marketError));
const instIsin = (h) => String(h.isin || (Market.isISIN(h.ticker) ? h.ticker : '') || '').toUpperCase();
function pendingRows() {
  return pendingListing().map((h) => {
    const held = state.holdings.some((x) => x.id === h.id), ent = Ledger.entriesFor(state, h), led = Ledger.run(ent.entries), s = h.listingSuspect;
    const why = s ? (s.kind === 'stale' ? 'Dernière cotation le ' + (s.since || '?') + ' : cotation arrêtée ou suspendue.' : (s.msg || 'Yahoo Finance ne connaît plus ce titre.')) : (h.marketError || '');
    return { id: h.id, name: h.name || h.displayTicker || h.ticker || '—', isin: instIsin(h), ticker: h.displayTicker || h.ticker || '', held, first: led.first || '', last: led.last || '', qty: led.qty, why };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
/* Remet un fichier à l'utilisateur : feuille de partage du téléphone, sinon téléchargement. */
async function deliverFile(file, title, text) {
  try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share(text ? { files: [file], title, text } : { files: [file], title }); return; } }
  catch (e) { if (e && e.name === 'AbortError') return; }
  const url = URL.createObjectURL(file), a = document.createElement('a'); a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function delistReviewLines(rows) {
  const W = 92, L = [];
  const add = (t, b, ind) => Pdf.wrap(t, W, ind || 0).forEach((x) => L.push(b ? { t: x, b: true } : x));
  add('StockPilot — Positions à vérifier : sociétés probablement plus cotées en bourse', true);
  add('Document généré le ' + fmtDate(todayISO()) + ' — ' + rows.length + ' position(s)');
  L.push('');
  add('MISSION', true);
  add('Pour CHAQUE position de la liste ci-dessous, cherche sur le web (Euronext, Boursorama, Yahoo Finance, communiqués de la société, journaux financiers) si la société est bien radiée de la cote (liquidation, rachat, fusion, offre publique, faillite) et donne la DATE DE RADIATION exacte. Vérifie aussi que ce n\'est pas simplement un mauvais ISIN ou symbole : si la société est toujours cotée, indique-le et donne le bon symbole boursier (ex. AI.PA). Si tu n\'es pas sûr, dis-le : ne devine jamais une date.');
  L.push('');
  add('FORMAT DE RÉPONSE (obligatoire) : uniquement un fichier JSON, sans texte autour :', true);
  ['{ "radiations": [', '  { "isin": "FR0010907956", "name": "CARMAT SA", "status": "radiee",', '    "delistedAt": "2025-07-15", "source": "https://...", "note": "liquidation judiciaire" },', '  { "isin": "XX0000000000", "name": "EXEMPLE", "status": "toujours_cotee",', '    "symbol": "EX.PA", "source": "https://...", "note": "mauvais symbole" } ] }'].forEach((x) => L.push(x));
  add('status : "radiee" (avec delistedAt AAAA-MM-JJ), "toujours_cotee" (avec symbol si connu) ou "incertain".');
  L.push('');
  add('LISTE DES POSITIONS', true);
  rows.forEach((r, i) => {
    L.push(''); add((i + 1) + '. ' + r.name, true);
    add('ISIN : ' + (r.isin || 'inconnu') + ' | Symbole : ' + (r.ticker || '-') + ' | ' + (r.held ? 'position détenue' : 'position clôturée'), false, 3);
    add('Premier achat : ' + (r.first || 'inconnu') + ' | Dernière opération : ' + (r.last || 'inconnue') + (r.qty > 1e-8 ? ' | titres restants selon l\'historique : ' + r.qty : ''), false, 3);
    add('Constat de l\'application : ' + r.why, false, 3);
  });
  return L;
}
async function exportDelistPdf() {
  const rows = pendingRows(); if (!rows.length) { toast('Aucune position à vérifier.'); return; }
  const bytes = Pdf.toBytes(Pdf.build(delistReviewLines(rows))), file = new File([bytes], 'positions-a-verifier-' + todayISO() + '.pdf', { type: 'application/pdf' });
  await deliverFile(file, 'Positions à vérifier (StockPilot)', delistPlainText(rows)); toast('PDF de ' + rows.length + ' position(s) prêt.');
}
const delistPlainText = (rows) => delistReviewLines(rows).map((x) => (typeof x === 'string' ? x : x.t)).join('\n');
/* Copie la même liste en texte (à coller dans une conversation) : utile quand le partage du PDF n'est pas accepté par l'autre application. */
async function copyDelistText() {
  const rows = pendingRows(); if (!rows.length) { toast('Aucune position à vérifier.'); return; }
  const txt = delistPlainText(rows);
  try { await navigator.clipboard.writeText(txt); }
  catch (e) { const ta = document.createElement('textarea'); ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (er) { /* ignoré */ } ta.remove(); }
  toast('Liste copiée (' + rows.length + ' position(s)) : collez-la dans la conversation.', { ms: 6000 });
}
/* Applique « plus cotée » à une position (détenue ou clôturée) ; la date de radiation reste vide si elle est inconnue. */
function markDelisted(inst, date, source) {
  const held = state.holdings.some((x) => x.id === inst.id);
  inst.listing = 'delisted'; inst.delistedAt = date || null; if (source) inst.delistedSource = String(source).slice(0, 300); inst.marketError = null; delete inst.listingSuspect;
  if (held) { const dv = inst.dividend = inst.dividend || {}; dv.none = true; dv.lastAmount = null; dv.anchorMonth = null; dv.frequency = 'none'; dv.slots = null; }
}
const validISODate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d)) && d <= todayISO();
/* Fenêtre d'import : toujours visible immédiatement ; fichier (tous types acceptés, utile sur téléphone) OU contenu collé. */
function importDelistFile() {
  const m = openModal('<h2>Importer les dates de radiation</h2><div class="sub">Choisissez le fichier de résultats (<b>radiations.json</b>), ou collez son contenu ci-dessous. Vous verrez un aperçu avant que quoi que ce soit soit appliqué.</div>' +
    '<div class="btn-row" style="margin:8px 0"><button class="btn primary" type="button" id="dlPick">' + icon('upload') + 'Choisir le fichier…</button><span class="hint" id="dlPickMsg"></span></div>' +
    fld('… ou coller le contenu du fichier', '<textarea id="dlText" rows="6" placeholder="{ &quot;radiations&quot;: [ … ] }" style="width:100%;font-family:monospace;font-size:12px"></textarea>', '', 'dlText') +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="dlGo">Continuer avec le texte collé</button></div>');
  $('#dlGo', m).onclick = () => { const t = $('#dlText', m).value.trim(); if (!t) { toast('Collez d\'abord le contenu du fichier.', { error: true }); return; } closeModal(); applyDelistText(t); };
  const inp = document.createElement('input'); inp.type = 'file'; inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px'; m.appendChild(inp);          // sans filtre de type : un .json enregistré depuis une conversation peut avoir un autre type
  inp.onchange = async () => { const file = inp.files && inp.files[0]; if (!file) return; $('#dlPickMsg', m).textContent = 'Lecture de ' + file.name + '…'; let txt = ''; try { txt = await file.text(); } catch (e) { toast('Impossible de lire ce fichier : collez son contenu à la place.', { error: true }); return; } closeModal(); applyDelistText(txt); };
  $('#dlPick', m).onclick = () => { inp.click(); };
}
async function applyDelistText(text) {
  let data; try { data = JSON.parse(String(text).replace(/^\uFEFF/, '').replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim()); } catch (e) { toast('Fichier illisible : ce n\'est pas un JSON valide.', { error: true }); return; }
  const items = Array.isArray(data) ? data : (data && Array.isArray(data.radiations) ? data.radiations : null);
  if (!items) { toast('Format non reconnu : attendu { "radiations": [ … ] }.', { error: true }); return; }
  const insts = state.holdings.concat((state.archive || []).filter((x) => !x.statementOnly)).filter((h) => h.listing !== 'delisted');
  const find = (it) => { const isin = String(it.isin || '').toUpperCase(); return insts.find((h) => isin && instIsin(h) === isin) || insts.find((h) => it.name && Ledger.norm(h.name || '') === Ledger.norm(it.name)); };
  const rows = [], seen = new Set(); let unmatched = 0;
  items.forEach((it) => { const h = it && find(it); if (!h) { unmatched++; return; } if (seen.has(h.id)) return; seen.add(h.id); const st = String(it.status || (it.delistedAt ? 'radiee' : 'incertain')).toLowerCase(); rows.push({ h, st, date: validISODate(it.delistedAt) ? it.delistedAt : '', src: it.source || '', note: it.note || '', sym: it.symbol || '' }); });
  if (!rows.length) { toast('Aucune position du fichier ne correspond à vos actifs' + (unmatched ? ' (' + unmatched + ' ligne(s) ignorée(s))' : '') + '.', { error: true }); return; }
  const label = { radiee: 'Radiée', toujours_cotee: 'Toujours cotée', incertain: 'Incertain' };
  const m = openModal('<h2>Dates de radiation du fichier</h2><div class="sub">Vérifiez avant d\'appliquer. Seules les lignes cochées sont appliquées : « plus cotée » (la date est modifiable) ou, pour une société toujours cotée, correction du symbole. Les lignes « incertaines » ne sont pas cochées.</div>' +
    '<div class="act-list">' + rows.map((r, i) => { const on = r.st === 'radiee' || (r.st === 'toujours_cotee' && !!r.sym); return '<div class="diag-item ' + (on ? 'lvl-info' : 'lvl-warn') + '"><label class="chk"><input type="checkbox" data-dl-on="' + i + '"' + (on ? ' checked' : '') + '><span><b>' + esc(r.h.name || r.h.ticker) + '</b> · ' + esc(instIsin(r.h)) + ' · <b>' + esc(label[r.st] || r.st) + '</b></span></label>' +
      '<div class="row2" style="margin-top:6px">' + (r.st === 'toujours_cotee' && r.sym ? '<div class="field"><b>Corriger le symbole → ' + esc(r.sym) + '</b><span class="hint">La société est toujours cotée : le symbole est corrigé et l\'historique rechargé.</span></div>' : fld('Date de radiation', '<input type="date" data-dl-date="' + i + '" value="' + esc(r.date) + '" max="' + todayISO() + '">', '', '')) + '<div class="field"><span class="hint">' + esc(r.note || '') + (r.sym ? ' · symbole proposé : ' + esc(r.sym) : '') + (r.src ? ' · <a href="' + esc(/^https?:\/\//.test(r.src) ? r.src : '#') + '" target="_blank" rel="noopener">source</a>' : '') + '</span></div></div></div>'; }).join('') + '</div>' +
    '<label class="chk" style="margin-top:8px"><input type="checkbox" id="dlLiq"><span>Pour les positions <b>clôturées non vendues</b> cochées : enregistrer aussi la liquidation à <b>0</b> (moins-value = coût) à la date de radiation. À ne cocher que si la société est sans valeur.</span></label>' +
    (unmatched ? '<div class="hint">' + unmatched + ' ligne(s) du fichier ne correspondent à aucun de vos actifs.</div>' : '') +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="dlApply">Appliquer</button></div>', { wide: true });
  $('#dlApply', m).onclick = () => {
    const prevUndo = state.undo; snapshotForUndo('dates de radiation importées'); let n = 0, liq = 0, noDate = 0; const fixed = [];
    rows.forEach((r, i) => {
      if (!$('[data-dl-on="' + i + '"]', m).checked) return;
      if (r.st === 'toujours_cotee') { if (!r.sym) return; const h = r.h; h.ticker = String(r.sym).trim(); h.displayTicker = h.ticker.toUpperCase(); h.marketError = null; delete h.listingSuspect; delete h.hist; h.fullAt = 1; delete h.quickAt; fixed.push(h); return; }
      const date = $('[data-dl-date="' + i + '"]', m).value, ok = validISODate(date) ? date : '';
      markDelisted(r.h, ok, r.src); n++; if (!ok) noDate++;
      if ($('#dlLiq', m).checked && ok && !state.holdings.some((x) => x.id === r.h.id)) { const q = Ledger.liquidateArchived(state, r.h.id, { date: ok, proceeds: 0 }, { uid, today: todayISO() }); if (q.ok) liq++; }
    });
    if (!n && !fixed.length) { if (prevUndo) state.undo = prevUndo; else delete state.undo; toast('Aucune ligne cochée.'); return; }
    saveState(); closeModal(); afterInstrumentFix();
    if (fixed.length && state.settings.relayUrl) (async () => { const held = fixed.filter((h) => state.holdings.some((x) => x.id === h.id)), arch = fixed.filter((h) => !held.includes(h)); toast('Vérification de ' + fixed.length + ' symbole(s)…', { ms: 2500 }); if (arch.length) await refreshArchive(arch, todayISO()); if (held.length) await refreshMarket(held, { silent: true }); saveState(); afterInstrumentFix(); const bad = fixed.filter((h) => h.marketError); toast(fixed.length - bad.length + ' symbole(s) corrigé(s)' + (bad.length ? ' · ' + bad.length + ' toujours introuvable(s) : ' + bad.map((h) => h.ticker).join(', ') : '') + '.', { error: !!bad.length, ms: 8000 }); })();
    toast((fixed.length ? fixed.length + ' symbole(s) corrigé(s) · ' : '') + n + ' position(s) marquée(s) « plus cotées »' + (noDate ? ' (' + noDate + ' sans date)' : '') + (liq ? ' · ' + liq + ' liquidation(s) enregistrée(s)' : '') + '.', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  };
}
/* Tout marquer « plus cotées » d'un coup (décision explicite de l'utilisateur, annulable). */
async function markAllDelisted() {
  const list = pendingListing(); if (!list.length) return;
  const c = await confirmDialog({ title: 'Marquer ' + list.length + ' position(s) « plus cotées » ?', body: '<b>' + list.slice(0, 8).map((h) => esc(h.name || h.ticker)).join(', ') + (list.length > 8 ? '…' : '') + '</b><br><br>Elles ne seront plus actualisées (plus d\'erreur) et aucun dividende ne sera prévu ; vos achats, ventes, dividendes perçus et dates restent enregistrés. La date de radiation reste vide (vous pouvez l\'importer ensuite). Annulable.', confirmLabel: 'Tout marquer' });
  if (!c.ok) return;
  const prevUndo = state.undo; snapshotForUndo('positions marquées plus cotées'); list.forEach((h) => markDelisted(h, null, null)); saveState(); afterInstrumentFix();
  toast(list.length + ' position(s) marquée(s) « plus cotées ».', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
}

/* Symboles possibles pour un ISIN (ancien / nouveau symbole, autres places) avec leur dernier cours : l'utilisateur touche le bon, rien n'est appliqué tout seul. */
async function showSymbolSuggestions(box, isin, name, onPick) {
  if (!box || !state.settings.relayUrl || !Market.isISIN(isin)) return;
  box.innerHTML = '<span class="hint">Recherche des symboles possibles pour ' + esc(isin) + '…</span>';
  try {
    const list = await market.suggestSymbols(isin, name);
    if (!list.length) { box.innerHTML = '<span class="hint">Aucun symbole trouvé pour cet ISIN chez Yahoo Finance : la société n\'est peut-être plus cotée.</span>'; return; }
    box.innerHTML = '<div class="hint" style="margin-bottom:4px">Symboles trouvés pour cet ISIN — touchez le bon :</div>' + list.map((x, i) => '<button type="button" class="btn sm' + (x.price > 0 ? ' primary' : '') + '" data-sg="' + i + '" style="margin:2px 4px 2px 0">' + esc(x.symbol) + (x.price > 0 ? ' · ' + esc(fmtMoney(x.price, x.currency || 'EUR')) : ' · aucun cours') + (x.exchange ? ' · ' + esc(x.exchange) : '') + '</button>').join('');
    $$('[data-sg]', box).forEach((b) => b.onclick = () => onPick(list[Number(b.dataset.sg)]));
  } catch (e) { box.innerHTML = '<span class="hint">' + esc(e.message) + '</span>'; }
}


/* ==================================================================
   DOUBLONS D'IMPORT, POSITIONS À COMPLÉTER, CONTINUITÉ DES DIVIDENDES (cloche)
   ================================================================== */
/* Un fichier réimporté (ou en partie déjà connu) : rien n'est recompté, la cloche l'indique. */
function notifyDuplicates(file, list, divKnown) {
  const n = list.reduce((s, x) => s + x.n, 0) + (divKnown || 0); if (!n) return;
  const top = list.slice().sort((a, b) => b.n - a.n).slice(0, 6).map((x) => esc(x.name) + ' (' + x.n + ')');
  Notify.push({ level: 'info', title: 'Import' + (file ? ' « ' + String(file).slice(0, 60) + ' »' : '') + ' : ' + n + ' doublon(s) ignoré(s)',
    body: 'Déjà enregistrés, donc <b>non recomptés</b>' + (top.length ? ' : ' + top.join(', ') + (list.length > 6 ? '…' : '') : '') + (divKnown ? (top.length ? ' · ' : ' : ') + divKnown + ' dividende(s) déjà connu(s)' : '') + '. Une ligne n\'est ajoutée que si elle porte une autre date ou un autre prix (nouvel achat).' });
}
/* Positions détenues sans PRU (non comptées dans la plus-value) ou sans date d'achat. */
function positionsToComplete() {
  const hs = state.holdings.filter((h) => Number(h.quantity) > 0);
  return { noPru: hs.filter((h) => !(Number(h.avgCost) > 0)), noDate: hs.filter((h) => !state.transactions.some((t) => t.holdingId === h.id && t.type === 'buy' && t.date)) };
}
function positionNotices() {
  const p = positionsToComplete(), ids = new Set(p.noPru.concat(p.noDate).map((h) => h.id)); if (!ids.size) return [];
  return [{ id: 'pos:todo', level: 'warn', title: ids.size + ' position(s) à compléter (PRU, date d\'achat)', body: (p.noPru.length ? '<b>' + p.noPru.length + '</b> sans PRU : leur valeur reste dans le portefeuille mais elles ne comptent <b>ni dans la plus-value totale ni dans celle du jour</b>. ' : '') + (p.noDate.length ? '<b>' + p.noDate.length + '</b> sans date d\'achat : les dividendes éligibles ne peuvent pas être vérifiés précisément.' : ''),
    accept: { label: 'Compléter…', run: () => openPositionsToComplete(), ack: false } }];
}
/* Rappel du plan d'épargne : notification quand les exécutions de la dernière date du plan ne sont pas encore importées (aucun achat créé automatiquement). */

/* ===============================================================
   OPÉRATIONS SUR TITRES — attributions d'actions gratuites (Air Liquide) : droits, prime de fidélité, rompus (attrib.js)
   La fiche (Achats) affiche, par position (compte), l'historique des opérations et propose celles qui restent à appliquer. Rien n'est appliqué sans validation,
   sauf si l'utilisateur active l'application automatique ET que l'opération est entièrement vérifiée (aucune réserve).
   =============================================================== */
const ATT_MODE = { bearer: 'Au porteur (compte-titres, PEA)', registered: 'Au nominatif (pur chez Air Liquide / Uptevia, ou administré)' };
function attribHoldingsAI() { return (state.holdings || []).filter((h) => Attrib.matches(h)); }
function attribBadge(st, reasons) {
  return st === 'rompu_only' ? '<span class="badge">Aucune action gratuite entière</span>' : st === 'applied' ? '<span class="badge received">Déjà appliquée</span>' : st === 'proposed' ? '<span class="badge info">Vérifiée — à appliquer</span>' : '<span class="badge warn" title="' + esc((reasons || []).join(' ; ')) + '">En attente de vérification</span>';
}
function attribSectionHtml(h) {
  const today = todayISO(), cur = h.costCurrency || h.currency || 'EUR', props = Attrib.proposals(state, today).filter((p) => p.h.id === h.id);
  const opsDone = state.attribApplied.filter((a) => a.holdingId === h.id);
  const mi = Attrib.modeOf(state, h), mode = mi.mode, explicit = h.holdMode === 'registered' || h.holdMode === 'bearer' ? h.holdMode : '', accName = accountName(h.account);
  const modeSel = '<div class="row2">' + fld('Mode de détention de cette position', '<select id="atMode"><option value=""' + (explicit ? '' : ' selected') + '>' + (mi.inferred ? 'Automatique : ' + esc(ATT_MODE[mi.mode].split(' (')[0]) + ' (d\'après le nom du portefeuille « ' + esc(accName) + ' »)' : 'À indiquer…') + '</option><option value="bearer"' + (explicit === 'bearer' ? ' selected' : '') + '>' + esc(ATT_MODE.bearer) + '</option><option value="registered"' + (explicit === 'registered' ? ' selected' : '') + '>' + esc(ATT_MODE.registered) + '</option></select>', 'déduit du nom du portefeuille « ' + esc(accName) + ' » ; sans nom reconnu et sans choix, aucune prime de fidélité n\'est supposée', 'atMode') + '</div>';
  const lastOp = Attrib.operations(state).filter((o) => (o.creditDate || o.exDate) <= today).pop();
  let elig = '';
  if (mode === 'registered' && lastOp) {
    const c = Attrib.compute(state, h, lastOp);
    elig = '<div class="hint" style="margin:2px 0 6px">Éligibles à la prime de fidélité pour l\'opération du ' + esc(fmtDate(lastOp.creditDate || lastOp.exDate)) + ' : <b>' + fmtNum(c.eligible) + '</b> titre(s) sur ' + fmtNum(c.held) + ' détenus (plus de deux années civiles pleines au nominatif). ' +
      (c.lots.length ? c.lots.map((l) => fmtNum(l.qty) + ' inscrit(s) le ' + (l.since ? fmtDate(l.since) : '?') + ' → éligible(s) ' + (l.since ? 'à partir de ' + (Attrib.effYear(l.since) + 3) : '—')).join(' · ') : '') + '</div>';
  }
  const rows = props.map((p) => {
    const op = p.op, d = op.creditDate || op.exDate;
    if (p.status === 'applied') {
      const r = p.applied.rec;
      if (!r) { const tx = p.applied.tx; return '<tr><td>' + esc(fmtDate(tx.date)) + '</td><td class="r">—</td><td class="r">' + fmtNum(tx.qty) + '</td><td class="r">—</td><td class="r">rompus<div><input type="text" inputmode="decimal" class="at-rt" data-rt="' + esc(tx.id) + '" placeholder="indemnité (' + esc(cur) + ')" value="' + (tx.rompuCash == null ? '' : tx.rompuCash) + '" style="width:110px"></div></td><td class="r">—</td><td>' + attribBadge('applied') + '<div class="dg-note">livraison gratuite déjà enregistrée (saisie ou import)</div></td></tr>'; }
      return '<tr><td>' + esc(fmtDate(r.date)) + '</td><td class="r">' + fmtNum(r.before) + '</td><td class="r">' + fmtNum(r.base) + '</td><td class="r">' + (r.mode === 'registered' ? fmtNum(r.bonus) : '—') + '</td><td class="r">' + fmtNum(r.rompuQty, 3) + ' titre' + '<div><input type="text" inputmode="decimal" class="at-rc" data-rc="' + esc(r.id) + '" placeholder="indemnité (' + esc(cur) + ')" value="' + (r.rompuCash == null ? '' : r.rompuCash) + '" style="width:110px"></div></td><td class="r"><b>' + fmtNum(r.after) + '</b></td><td>' + attribBadge('applied') + '<div><button type="button" class="link-btn" data-atrv="' + esc(r.id) + '">Annuler cette opération</button></div></td></tr>';
    }
    const c = p.calc;
    if (p.status === 'rompu_only') return '<tr><td>' + esc(fmtDate(d)) + '<div class="dg-note">1 pour ' + op.N + '</div></td><td class="r">' + fmtNum(c.held) + '</td><td class="r">0</td><td class="r">—</td><td class="r">' + fmtNum(c.rompuQty, 3) + ' titre</td><td class="r"><b>' + fmtNum(c.held) + '</b></td><td>' + attribBadge('rompu_only') + '<div class="dg-note">' + fmtNum(c.held) + ' titre(s) : moins de ' + op.N + ' pour recevoir une action gratuite. La fraction est indemnisée en espèces (à saisir avec « Ajouter une indemnisation de rompus »).</div></td></tr>';
    return '<tr><td>' + esc(fmtDate(d)) + '<div class="dg-note">1 pour ' + op.N + '</div></td><td class="r">' + fmtNum(c.held) + '</td><td class="r">' + fmtNum(c.base) + '</td><td class="r">' + (c.mode === 'registered' ? fmtNum(c.bonus) + '<div class="dg-note">' + fmtNum(c.eligible) + ' éligible(s)</div>' : '—') + '</td><td class="r">' + fmtNum(c.rompuQty, 3) + ' titre</td><td class="r"><b>' + fmtNum(c.after) + '</b></td><td>' + attribBadge(p.status, c.reasons) +
      (c.mode === 'registered' ? '<div><input type="text" inputmode="decimal" class="at-el" data-elig="' + esc(op.id) + '" placeholder="éligibles (si connu)" style="width:130px"></div>' : '') + '<div class="btn-row" style="margin-top:4px"><button type="button" class="btn sm primary" data-atap="' + esc(op.id) + '">' + (p.status === 'proposed' ? 'Appliquer' : 'Vérifier et appliquer') + '</button></div></td></tr>';
  }).join('');
  const none = !props.length && !opsDone.length;
  return '<div class="sec">Opérations sur titres</div>' + modeSel + elig +
    (rows ? '<div class="tbl-wrap" style="margin-top:6px"><table class="tbl"><thead><tr><th>Date</th><th class="r">Avant</th><th class="r">Gratuites</th><th class="r">Bonus fidélité (+10 %)</th><th class="r">Rompus</th><th class="r">Après</th><th>Statut</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
    (none ? '<div class="muted" style="margin:4px 0">Aucune opération d\'attribution en attente pour cette position.</div>' : '') +
    '<div class="hint" style="margin:6px 0">Attribution compte par compte : le porteur et le nominatif sont calculés séparément, les rompus aussi (valeur versée en espèces, à saisir quand vous la connaissez : elle n\'est jamais comptée comme dividende). Le prix de revient baisse, la somme investie ne change pas.</div>' +
    '<label class="chk" style="margin:4px 0"><input type="checkbox" id="atAuto"' + (state.settings.attribAuto ? ' checked' : '') + '><span>Appliquer automatiquement les attributions entièrement vérifiées (sinon : proposition à valider). Un cas incertain n\'est jamais appliqué sans validation.</span></label>' +
    '<div class="btn-row" style="margin-bottom:6px"><button class="btn sm primary" type="button" id="atRompu" title="Pour une attribution déjà comptée : seul le montant reçu est enregistré (quantité et PRU inchangés)">Ajouter une indemnisation de rompus (montant seulement)</button><button class="btn sm" type="button" id="atCons">Vue consolidée Air Liquide (tous comptes)</button></div>';
}
function wireAttrib(m, h, id) {
  const reopen = () => { saveState(); renderPage(); openBuysModal(id); };
  if ($('#atMode', m)) $('#atMode', m).onchange = () => { const v = $('#atMode', m).value; if (v) h.holdMode = v; else delete h.holdMode; reopen(); };
  if ($('#atCons', m)) $('#atCons', m).onclick = () => openAttribConsolidated();
  if ($('#atRompu', m)) $('#atRompu', m).onclick = () => { closeModal(); openRompuModal(null, h.id); };
  if ($('#atAuto', m)) $('#atAuto', m).onchange = () => { if ($('#atAuto', m).checked) state.settings.attribAuto = true; else delete state.settings.attribAuto; saveState(); };
  $$('[data-atap]', m).forEach((b) => b.onclick = async () => {
    const opId = b.dataset.atap, p = Attrib.proposals(state, todayISO()).find((x) => x.h.id === h.id && x.op.id === opId); if (!p || p.status === 'applied') return;
    const elEl = $('[data-elig="' + opId + '"]', m), ov = elEl && elEl.value !== '' ? numOrNull(elEl.value) : null;
    const c = p.calc;
    if (p.status === 'review') {
      const ok = await confirmDialog({ title: 'Appliquer cette attribution ?', body: 'Quelques points ne sont pas confirmés :<ul style="margin:6px 0 6px 18px">' + c.reasons.map((r) => '<li>' + esc(r) + '</li>').join('') + '</ul>Résultat proposé : <b>' + c.free + '</b> action(s) gratuite(s) (dont ' + c.bonus + ' de prime de fidélité) ; la quantité passe de <b>' + fmtNum(c.held) + '</b> à <b>' + fmtNum(c.after) + '</b>. Le nombre de votre relevé fait foi : s\'il diffère, annulez et utilisez « Actions gratuites reçues ».', confirmLabel: 'Appliquer' });
      if (!ok.ok) return;
    }
    const prevUndo = state.undo; snapshotForUndo('attribution d\'actions gratuites ' + (h.name || h.ticker));
    const r = Attrib.apply(state, opId, h.id, { uid, today: todayISO() }, ov != null ? { eligibleOverride: ov } : {});
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; toast(r.error, { error: true, ms: 9000 }); return; }
    saveState(); renderPage(); openBuysModal(id);
    toast('Attribution appliquée : +' + r.rec.free + ' action(s) gratuite(s) → ' + fmtNum(r.rec.after) + ' titre(s).', { ms: 12000, action: { label: 'Annuler', fn: undoLastImport } });
  });
  $$('[data-atrv]', m).forEach((b) => b.onclick = async () => {
    const ok = await confirmDialog({ title: 'Annuler cette opération ?', body: 'La livraison gratuite est retirée : la quantité et le prix de revient reviennent à leur valeur d\'avant.', confirmLabel: 'Annuler l\'opération', danger: true }); if (!ok.ok) return;
    const prevUndo = state.undo; snapshotForUndo('annulation d\'une attribution'); const r = Attrib.revert(state, b.dataset.atrv);
    if (!r.ok) { if (prevUndo) state.undo = prevUndo; else delete state.undo; toast(r.error, { error: true }); return; } reopen();
  });
  $$('.at-rt', m).forEach((i) => i.onchange = () => {
    const r = Attrib.setRompuOnTx(state, i.dataset.rt, i.value === '' ? null : numOrNull(i.value), { uid, today: todayISO() });
    if (!r.ok) { toast(r.error, { error: true }); return; } saveState(); renderPageSoft(); toast('Indemnité de rompus enregistrée : revenu perçu, visible dans l\'historique des versements sous « Indemnité de rompus ».', { ms: 5000 });
  });
  $$('.at-rc', m).forEach((i) => i.onchange = () => { const r = Attrib.setRompuCash(state, i.dataset.rc, i.value === '' ? null : numOrNull(i.value), { uid, today: todayISO() }); if (r.ok) { saveState(); renderPageSoft(); toast('Indemnité de rompus enregistrée : revenu perçu, visible dans l\'historique des versements sous « Indemnité de rompus ».', { ms: 5000 }); } else toast(r.error, { error: true }); });
}
/* Vue consolidée : chaque compte reste distinct, le total est calculé en plus. */
function openAttribConsolidated() {
  const hs = attribHoldingsAI(), today = todayISO(), lastOp = Attrib.operations(state).filter((o) => (o.creditDate || o.exDate) <= today).pop();
  if (!hs.length) { toast('Aucune position Air Liquide.'); return; }
  const cols = hs.map((h) => {
    const mode = Attrib.modeOf(state, h).mode, c = lastOp ? Attrib.compute(state, h, lastOp) : null, rec = lastOp ? state.attribApplied.find((a) => a.opId === lastOp.id && a.holdingId === h.id) : null;
    const cashRows = state.attribApplied.filter((a) => a.holdingId === h.id && a.rompuCash != null).map((a) => a.rompuCash).concat(state.transactions.filter((t) => t.holdingId === h.id && t.corp && t.rompuCash != null && !state.attribApplied.some((a) => a.txId === t.id)).map((t) => t.rompuCash)), rompuCash = cashRows.reduce((s, v) => s + v, 0), hasCash = cashRows.length > 0;
    return { h, mode, qty: Number(h.quantity) || 0, eligible: mode === 'registered' && c ? c.eligible : (mode === 'bearer' ? 0 : null), bonus: rec ? rec.bonus : (c && mode ? c.bonus : null), free: rec ? rec.free : (c && mode ? c.free : null), rompu: rec ? rec.rompuQty : (c ? c.rompuQty : null), cash: hasCash ? rompuCash : null, applied: !!rec };
  });
  const sum = (k) => cols.every((c) => c[k] != null) ? cols.reduce((s, c) => s + c[k], 0) : null, cell = (v, d) => (v == null ? '<span class="muted">—</span>' : fmtNum(v, d || 0));
  const head = cols.map((c) => '<th class="r">' + esc(accountName(c.h.account)) + '<div class="dg-note">' + esc(c.mode ? ATT_MODE[c.mode].split(' (')[0] : 'mode à indiquer') + '</div></th>').join('') + '<th class="r">Total consolidé</th>';
  const line = (lbl, key, d) => '<tr><td>' + lbl + '</td>' + cols.map((c) => '<td class="r">' + cell(c[key], d) + '</td>').join('') + '<td class="r"><b>' + cell(sum(key), d) + '</b></td></tr>';
  const m = openModal('<h2>Air Liquide — vue consolidée</h2><div class="sub">Chaque compte et chaque mode de détention restent <b>distincts</b> (positions, historiques, prime de fidélité, rompus) ; le total est seulement une vue d\'ensemble.' + (lastOp ? ' Dernière opération : <b>' + esc(fmtDate(lastOp.creditDate || lastOp.exDate)) + '</b> (1 pour ' + lastOp.N + ').' : '') + '</div>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th></th>' + head + '</tr></thead><tbody>' + line('Actions détenues', 'qty') + line('Éligibles à la prime de fidélité', 'eligible') + line('Bonus fidélité (+10 %)', 'bonus') + line('Actions gratuites (dernière opération)', 'free') + line('Rompus (fraction de titre)', 'rompu', 3) +
    '<tr><td>Indemnité de rompus saisie</td>' + cols.map((c) => '<td class="r">' + (c.cash == null ? '<span class="muted">—</span>' : esc(fmtMoney(c.cash, c.h.costCurrency || c.h.currency || 'EUR'))) + '</td>').join('') + '<td class="r muted">—</td></tr></tbody></table></div>' +
    '<div class="hint" style="margin-top:6px">« — » : information non disponible (mode de détention à indiquer, ou opération non appliquée). Rien n\'est estimé.</div>' +
    '<div class="modal-actions"><span></span><div class="btn-row"><button class="btn primary" type="button" data-close>Fermer</button></div></div>', { wide: true });
}
/* Cloche : opérations à valider + vérification tous les 6 mois (les attributions Air Liquide ont lieu environ tous les 2 ans ; la vérification est périodique). */
function attribNotices() {
  const hs = attribHoldingsAI(); if (!hs.length) return [];
  const pend = Attrib.proposals(state, todayISO()).filter((p) => p.status === 'proposed' || p.status === 'review'); if (!pend.length) return [];
  return [{ id: 'attrib:' + pend.map((p) => p.op.id + p.h.id).sort().join(','), level: 'info', title: 'Attribution d\'actions gratuites à valider',
    body: pend.slice(0, 3).map((p) => '<b>' + esc(accountName(p.h.account)) + '</b> : ' + p.calc.free + ' gratuite(s) (1 pour ' + p.op.N + ', ' + esc(fmtDate(p.op.creditDate || p.op.exDate)) + ')' + (p.status === 'review' ? ' — à vérifier' : '')).join('<br>') + (pend.length > 3 ? '<br>…' : ''),
    accept: { label: 'Ouvrir la fiche', run: () => { openBuysModal(pend[0].h.id); }, ack: false } }];
}
/* Au démarrage : (1) application automatique, si activée, des opérations ENTIÈREMENT vérifiées ; (2) vérification périodique (6 mois) des opérations Air Liquide. */
function attribAutoRun() {
  const hs = attribHoldingsAI(); if (!hs.length) return;
  const today = todayISO(), last = state.settings.attribCheckAt, due = !last || (Date.parse(today) - Date.parse(last)) / 86400000 >= 183;
  let applied = 0;
  if (state.settings.attribAuto) Attrib.proposals(state, today).filter((p) => p.status === 'proposed').forEach((p) => {
    const prevUndo = state.undo; snapshotForUndo('attribution automatique ' + (p.h.name || ''));
    const r = Attrib.apply(state, p.op.id, p.h.id, { uid, today });
    if (r.ok) applied++; else if (prevUndo) state.undo = prevUndo; else delete state.undo;
  });
  if (applied) { saveState(); Notify.push({ level: 'info', title: applied + ' attribution(s) d\'actions gratuites appliquée(s)', body: 'Opérations Air Liquide entièrement vérifiées : quantité et prix de revient mis à jour, trace conservée dans la fiche (Opérations sur titres).', accept: { label: 'Annuler', run: () => undoLastImport(), ack: false } }); }
  if (due) {
    state.settings.attribCheckAt = today; saveState();
    const pend = Attrib.proposals(state, today).filter((p) => p.status === 'proposed' || p.status === 'review').length;
    Notify.push({ level: 'info', title: 'Vérification des opérations Air Liquide', body: pend ? pend + ' attribution(s) à valider dans la fiche Air Liquide (Opérations sur titres).' : 'Aucune attribution d\'actions gratuites en attente. (Air Liquide en distribue environ tous les deux ans, en juin des années paires.)' });
  }
}

/* COURS À VÉRIFIER : un cours très éloigné du dernier cours historique (même source) ou, à devise identique, du prix de revient est le plus souvent une erreur de DEVISE ou de PLACE DE
   COTATION (ex. cours de Hong Kong en HKD lu comme des euros : +500 % de plus-value et une valeur de portefeuille surestimée). Seul un signalement : rien n'est corrigé tout seul. */
function priceSuspects() {
  const out = [];
  (state.holdings || []).forEach((h) => {
    if (!(Number(h.price) > 0) || !(Number(h.quantity) > 0)) return;          // y compris un cours saisi à la main (« Ne plus actualiser ») ou une société déclarée plus cotée : un prix figé et faux doit être vu
    const cur = h.currency || 'EUR', costCur = h.costCurrency || cur, hs = h.hist; let why = null;
    const dc = hs && hs.d && hs.d.c && hs.d.c.length ? hs.d.c[hs.d.c.length - 1] : null, mc = hs && hs.c && hs.c.length > 1 ? hs.c[hs.c.length - 2] : null, ref = dc > 0 ? dc : (mc > 0 ? mc : null);
    if (ref && (h.price / ref > 3 || h.price / ref < 1 / 3)) why = 'le cours enregistré (' + fmtMoney(h.price, cur) + ') est ' + (h.price > ref ? 'bien plus élevé' : 'bien plus bas') + ' que le dernier cours historique du même actif (' + fmtMoney(ref, cur) + ')';
    else if (Number(h.avgCost) > 0 && costCur === cur && (h.price / Number(h.avgCost) > 5 || h.price / Number(h.avgCost) < 0.15)) why = 'le cours enregistré (' + fmtMoney(h.price, cur) + ') est ' + fmtNum(h.price / Number(h.avgCost), 1) + ' fois votre prix de revient (' + fmtMoney(h.avgCost, costCur) + ')';
    if (why) out.push({ h, why, manual: !!h.marketOff, delisted: h.listing === 'delisted' });
  });
  return out;
}
/* Position VENDUE (d'après vos transactions) mais revenue dans le portefeuille — typiquement après une synchronisation entre deux appareils.
   Rien n'est corrigé tout seul : le bouton la remet parmi les positions clôturées SANS ajouter de vente ni supprimer d'opération (annulable). */
function reappearedNotices() {
  return Ledger.reappeared(state).map((x) => ({ id: 'reapp:' + x.id + ':' + x.code, level: 'warn',
    title: x.name + ' : position vendue mais revenue dans le portefeuille',
    body: x.code === 'both' ? '<b>' + esc(x.name) + '</b> figure à la fois dans vos positions détenues et dans vos positions clôturées (copie revenue d\'un autre appareil lors d\'une synchronisation). Ne la revendez pas : aucune vente n\'est nécessaire.'
      : 'D\'après vos transactions, <b>' + esc(x.name) + '</b> a été entièrement vendue' + (x.closedAt ? ' (dernière opération le ' + esc(fmtDate(x.closedAt)) + ')' : '') + ', mais elle figure encore dans vos positions détenues avec ' + esc(fmtNum(x.qty)) + ' titre(s). Cela arrive quand un autre appareil, pas encore à jour, renvoie l\'ancienne fiche lors de la synchronisation. <b>Ne la revendez pas</b> : cela créerait une seconde vente.',
    accept: { label: 'Remettre en position clôturée', ack: false, run: () => {
      const prev = state.undo; snapshotForUndo('Position remise en clôturée : ' + x.name);
      const r = Ledger.closeReappeared(state, x.id, { uid, today: todayISO() });
      if (r.ok === false) { if (prev) state.undo = prev; else delete state.undo; toast(r.error || 'Opération impossible.', { error: true }); return; }
      saveState(); renderPage(); toast(x.name + ' : remise parmi les positions clôturées (aucune vente ajoutée).', { ms: 9000, action: { label: 'Annuler', fn: () => undoLastImport() } }); } },
    edit: { label: 'Ouvrir la fiche', run: () => openHoldingModal(x.id) } }));
}
function priceSuspectNotices() {
  return priceSuspects().map(({ h, why, manual, delisted }) => ({ id: 'pxsus:' + h.id + ':' + Math.round(h.price), level: 'warn', title: 'Cours à vérifier : ' + (h.name || h.displayTicker || h.ticker),
    body: 'Pour <b>' + esc(h.name || h.displayTicker || h.ticker) + '</b> (' + esc(h.displayTicker || h.ticker) + '), ' + esc(why) + '.' + (manual ? ' <b>Ce cours a été saisi à la main (« Ne plus actualiser ») : il n\'est jamais actualisé.</b>' : delisted ? ' <b>Cette société est déclarée « plus cotée » : son cours n\'est plus actualisé.</b>' : '') + ' Souvent une erreur de <b>devise</b> (cours en HKD, USD, GBp… lu comme des euros) ou de <b>place de cotation</b> : la valeur du portefeuille et la plus-value en sont faussées. Ouvrez la fiche et vérifiez le symbole et la devise du cours.<br><span class="muted">Symbole <b>' + esc(h.ticker || '—') + '</b> · devise du cours <b>' + esc(h.currency || 'EUR') + '</b> · prix de revient en <b>' + esc(h.costCurrency || h.currency || 'EUR') + '</b>' + (h.priceAt ? ' · cours du ' + esc(fmtDate(String(h.priceAt).slice(0, 10))) : '') + '</span>',
    accept: { label: 'Ouvrir la fiche', run: () => openHoldingModal(h.id), ack: false } }));
}
function dcaNotices() {
  const r = Engine.dcaDue(state, todayISO()); if (!r) return [];
  return [{ id: 'dca:' + r.due, level: 'info', title: 'Plan d\'épargne : relevé à importer',
    body: 'Les exécutions du plan du <b>' + esc(fmtDate(r.due)) + '</b> ne sont pas encore importées (dernier import : ' + (r.lastImport ? esc(fmtDate(r.lastImport)) : 'aucun') + (r.lastTx ? ' ; dernier achat importé : ' + esc(fmtDate(r.lastTx)) : '') + '). Exportez vos transactions depuis l\'application du courtier, puis importez-les : seuls les nouveaux achats sont ajoutés.',
    accept: { label: 'Importer un relevé', run: () => openImport(), ack: false } }];
}
function openPositionsToComplete() {
  const p = positionsToComplete(), all = new Map(); p.noPru.forEach((h) => all.set(h.id, h)); p.noDate.forEach((h) => all.set(h.id, h));
  const hs = Array.from(all.values()).sort((a, b) => (a.name || a.ticker || '').localeCompare(b.name || b.ticker || ''));
  if (!hs.length) { toast('Toutes les positions sont complètes.'); return; }
  openActionList('Positions à compléter', 'Un PRU et une date d\'achat fiables donnent une plus-value juste. Sans PRU, la position n\'est pas comptée dans la plus-value (jamais de faux chiffre).', hs.slice(0, 60).map((h) => { const miss = [!(Number(h.avgCost) > 0) ? 'PRU manquant' : '', !state.transactions.some((t) => t.holdingId === h.id && t.type === 'buy' && t.date) ? 'date d\'achat manquante' : ''].filter(Boolean).join(' · '); return { label: (h.name || h.displayTicker || h.ticker), note: miss, btn: 'Saisir le PRU…', run: () => openHoldingModal(h.id), btn2: 'Ajouter un achat daté…', run2: () => openBuysModal(h.id) }; }), hs.length > 60 ? (hs.length - 60) + ' autre(s) non affichées.' : '');
}
/* Interruption de dividende pendant la détention (aussi pour les positions vendues ou radiées). */
function dividendGapRows() {
  const out = [], today = todayISO();
  state.holdings.map((h) => ({ h, held: true })).concat((state.archive || []).filter((a) => !a.statementOnly).map((h) => ({ h, held: false }))).forEach(({ h, held }) => {
    const divs = h.divHist && Array.isArray(h.divHist.items) && h.divHist.items.length ? h.divHist.items.map((x) => x[0]) : (held ? ((h.dividend || {}).history || []).map((x) => x.exDate) : []);
    if (divs.length < 3) return;
    const led = Ledger.run(Ledger.entriesFor(state, h).entries), from = led.first || String(h.addedAt || '').slice(0, 10);
    let to = held ? today : (led.last || h.closedAt || ''); if (h.listing === 'delisted') to = h.delistedAt || led.last || ''; if (!from || !to) return;
    const r = Dividends.continuity(divs, from, to); if (r.status === 'interrupted') out.push({ id: h.id, name: h.name || h.displayTicker || h.ticker, held, gaps: r.gaps, every: r.medianDays });
  });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
const gapText = (r) => r.gaps.slice(0, 2).map((g) => 'aucun dividende du ' + fmtDate(g.from) + ' au ' + fmtDate(g.to)).join(' ; ') + ' (habituellement tous les ~' + (r.every >= 330 ? Math.round(r.every / 365) + ' an(s)' : Math.max(1, Math.round(r.every / 30)) + ' mois') + ')';
function continuityNotices() {
  const rows = dividendGapRows(); if (!rows.length) return [];
  return [{ id: 'div:continuity', level: 'info', title: rows.length + ' position(s) avec une interruption de dividende pendant la détention', body: rows.slice(0, 3).map((r) => '<b>' + esc(r.name) + '</b> : ' + esc(gapText(r))).join('<br>') + (rows.length > 3 ? '<br>…' : '') + '<br>Peut être normal (société qui a suspendu son dividende) ou signaler un versement non enregistré.',
    accept: { label: 'Voir la liste', run: () => openContinuityList(), ack: false } }];
}
function openContinuityList() {
  const rows = dividendGapRows(); if (!rows.length) { toast('Aucune interruption de dividende détectée.'); return; }
  openActionList('Dividendes interrompus pendant la détention', 'Comparaison entre vos dates de détention et l\'historique des dividendes de la société (Yahoo Finance). Vérifiez si un versement manque dans vos relevés.', rows.slice(0, 60).map((r) => ({ label: r.name + (r.held ? '' : ' · position clôturée'), note: gapText(r), btn: 'Voir les opérations', run: () => { view.port.tab = 'ops'; view.ops.asset = r.id; go('portfolio'); } })), rows.length > 60 ? (rows.length - 60) + ' autre(s) non affichées.' : '');
}

/* Mise à jour du relais Cloudflare (5 étapes) avec copie du nouveau code. */
function openRelayUpdateHelp() {
  const m = openModal('<h2>Mettre à jour le relais de données</h2><div class="sub">Le relais est le petit programme Cloudflare qui va chercher les cours chez Yahoo. L\'ancienne version garde chaque cours 6 h en mémoire ; la nouvelle, 1 minute.</div>' +
    '<ol style="margin:8px 0 8px 18px;line-height:1.6"><li>Appuyez sur <b>« Copier le nouveau code »</b> ci-dessous.</li><li>Ouvrez <b>dash.cloudflare.com</b> → <b>Workers &amp; Pages</b> → votre relais (ex. <i>dividende-relais</i>).</li><li>Appuyez sur <b>Edit code</b>, <b>supprimez tout</b> le code existant, puis <b>collez</b> le nouveau.</li><li>Appuyez sur <b>Deploy</b>.</li><li>Revenez ici et actualisez : l\'alerte disparaît.</li></ol>' +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Fermer</button><button class="btn primary" type="button" id="rlCopy">Copier le nouveau code</button></div>');
  $('#rlCopy', m).onclick = async () => {
    try { const r = await fetch('relay/worker.js', { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); const txt = await r.text(); try { await navigator.clipboard.writeText(txt); } catch (e) { const ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); } toast('Code copié (' + txt.length + ' caractères) : collez-le dans Cloudflare.', { ms: 8000 }); }
    catch (e) { toast('Impossible de copier le code automatiquement (' + e.message + '). Il est dans le dossier relay/ du dépôt GitHub (worker.js).', { error: true, ms: 9000 }); }
  };
}

/* « Ne plus actualiser » : le cours de cette position n'est plus cherché chez Yahoo ; vous le saisissez (avec sa date) et il sert à la valeur et aux plus-values.
   Un rappel dans la cloche signale un cours saisi depuis plus de 30 jours. */
function setMarketOff(id) {
  const h = instrumentById(id); if (!h) return;
  const held = state.holdings.some((x) => x.id === id), cur = h.currency || 'EUR';
  if (!held) { h.marketOff = true; h.marketError = null; delete h.listingSuspect; saveState(); afterInstrumentFix(); toast((h.name || h.ticker) + ' : cours non cherché.', { ms: 6000 }); return; }
  const m = openModal('<h2>Cours saisi à la main</h2><div class="sub"><b>' + esc(h.name || h.ticker) + '</b> : Yahoo ne fournit pas de cours pour ce titre. Saisissez le <b>dernier cours connu</b> (par exemple celui de votre courtier) : il sert à la valeur du portefeuille et aux plus-values. L\'application vous rappellera de le mettre à jour s\'il a plus de 30 jours.</div>' +
    '<div class="row2">' + fld('Cours (' + esc(cur) + ')', '<input type="text" inputmode="decimal" id="moPrice" value="' + esc(h.price > 0 ? String(h.price).replace('.', ',') : '') + '">', '', 'moPrice') + fld('Date de ce cours', '<input type="date" id="moDate" value="' + esc(String(h.priceAt || todayISO()).slice(0, 10)) + '" max="' + todayISO() + '">', '', 'moDate') + '</div>' +
    '<div class="modal-actions"><button class="btn" type="button" data-close>Annuler</button><button class="btn primary" type="button" id="moOk">Enregistrer</button></div>');
  $('#moOk', m).onclick = () => {
    const v = numOrNull($('#moPrice', m).value), dt = $('#moDate', m).value || todayISO(); if (!(v > 0)) { toast('Saisissez un cours valide.', { error: true }); return; }
    h.marketOff = true; h.marketError = null; delete h.listingSuspect; h.price = v; h.priceAt = dt; saveState(); closeModal(); afterInstrumentFix(); renderPage();
    toast((h.name || h.ticker) + ' : cours ' + fmtMoney(v, cur) + ' enregistré (non actualisé).', { ms: 9000, action: { label: 'Annuler', fn: () => { delete h.marketOff; saveState(); afterInstrumentFix(); renderPage(); } } });
  };
}

/* Choix d'un symbole proposé pour l'ISIN : la position reprend ce symbole, ses cours et dividendes sont relus (PRU et quantité inchangés). */
async function applySymbolChoice(id, symbol) {
  const h = instrumentById(id); if (!h) return;
  h.ticker = symbol; h.displayTicker = String(symbol).toUpperCase(); h.marketError = null; delete h.listingSuspect; delete h.symbolSuggest; delete h.divHist; h.fullAt = 1; delete h.quickAt; saveState();
  toast('Vérification de ' + symbol + '…', { ms: 2000 });
  if (state.holdings.some((x) => x.id === id)) await refreshMarket([h], { silent: true }); else { delete h.hist; await refreshArchive([h], todayISO()); saveState(); }
  toast(h.marketError ? 'Toujours sans cours : ' + h.marketError : symbol + ' : cours à jour.', { error: !!h.marketError, ms: 6000 }); afterInstrumentFix();
}
