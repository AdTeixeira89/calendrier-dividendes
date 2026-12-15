/* ==================================================================
   ledger.js — import intelligent d'un historique de courtier (DEGIRO…) et grand livre.
   Module PUR (aucun accès au DOM ni au stockage) : testé sous Node.

   1. Lecture : détection des colonnes d'après leur SENS (en-têtes en plusieurs langues,
      colonnes sans titre, contenu), nombres à l'européenne, dates, devises.
   2. Grand livre : achats / ventes dans l'ordre chronologique, quantité, coût et PRU
      (coût moyen pondéré, frais d'achat inclus) après chaque opération, résultat réalisé.
   3. Plan d'import : rapprochement avec l'existant, doublons, positions à créer, soldées
      (archivées), divergences — sans jamais modifier ce qui existe sans choix explicite.
   Rien n'est inventé : une donnée absente reste absente et l'opération est signalée.
   ================================================================== */
(function (root) {
  'use strict';
  const EPS = 1e-6;
  const r8 = (x) => Math.round(x * 1e8) / 1e8;
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  const r2 = (x) => Math.round(x * 100) / 100;
  const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
  const isISIN = (s) => ISIN_RE.test(String(s || '').trim().toUpperCase());
  const pad2 = (n) => String(n).padStart(2, '0');

  /* ---------------------------------------------------------------
     NOMBRES, DATES, HEURES
     --------------------------------------------------------------- */
  /* Séparateur décimal du fichier, déduit de l'ensemble des cellules numériques. */
  function inferDecimal(cells) {
    let comma = 0, dot = 0;
    cells.forEach((raw) => {
      const s = String(raw == null ? '' : raw).trim().replace(/[\s  ']/g, '').replace(/[−‒-—]/g, '-');
      if (!/^[-+(]?[\d.,]+\)?$/.test(s)) return;
      const hasC = s.indexOf(',') >= 0, hasD = s.indexOf('.') >= 0;
      if (hasC && hasD) { if (s.lastIndexOf(',') > s.lastIndexOf('.')) comma++; else dot++; }
      else if (hasC) { if (/^[-+(]?\d{1,3}(,\d{3})+\)?$/.test(s)) dot += 0.4; else comma++; }       // « 1,234 » : probablement un milliers
      else if (hasD) { if (/^[-+(]?\d{1,3}(\.\d{3})+\)?$/.test(s)) comma += 0.4; else dot++; }
    });
    return dot > comma ? '.' : ',';
  }
  function parseNumber(raw, dec) {
    if (raw === null || raw === undefined) return NaN;
    if (typeof raw === 'number') return raw;
    let s = String(raw).trim(); if (!s) return NaN;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/[−‒-—]/g, '-').replace(/[\s  ']/g, '').replace(/[A-Za-z€$£¥%]/g, '');
    if (!s || !/^[-+]?[\d.,]+$/.test(s)) return NaN;
    const hasC = s.indexOf(',') >= 0, hasD = s.indexOf('.') >= 0;
    if (hasC && hasD) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (hasC) s = dec === '.' ? s.replace(/,/g, '') : s.replace(/,/g, '.');
    else if (hasD && dec === ',') { if ((s.match(/\./g) || []).length > 1 || /^[-+]?\d{1,3}\.\d{3}$/.test(s)) s = s.replace(/\./g, ''); }
    if ((s.match(/\./g) || []).length > 1) return NaN;
    const v = parseFloat(s);
    return isNaN(v) ? NaN : (neg ? -v : v);
  }
  function validDate(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
  function parseDate(raw, order) {
    const s = String(raw == null ? '' : raw).trim(); if (!s) return null;
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/), y, mo, d;
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/))) {
      const a = +m[1], b = +m[2]; y = +m[3]; if (m[3].length === 2) y += 2000;
      if (order === 'mdy') { mo = a; d = b; } else { d = a; mo = b; }
    } else return null;
    return validDate(y, mo, d) ? y + '-' + pad2(mo) + '-' + pad2(d) : null;
  }
  function inferDateOrder(cells) {
    let dmy = 0, mdy = 0;
    cells.forEach((raw) => { const m = String(raw || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/); if (!m) return; if (+m[1] > 12) dmy++; else if (+m[2] > 12) mdy++; });
    return mdy > dmy ? 'mdy' : 'dmy';
  }
  function parseTime(raw) { const m = String(raw == null ? '' : raw).match(/(\d{1,2}):(\d{2})/); return m ? pad2(m[1]) + ':' + m[2] : ''; }

  /* ---------------------------------------------------------------
     DÉTECTION DES COLONNES (par le sens, pas par un nom fixe)
     --------------------------------------------------------------- */
  const ROLE_TESTS = [
    ['valueDate', /\b(date de valeur|value date|valutadatum|fecha valor|data valuta|valutadatum)\b|^date de$/],
    ['date', /^(date|datum|fecha|data|trade date|transaction date|date de transaction|date d execution|date operation|datum transactie)$/],
    ['time', /^(heure|time|uhrzeit|hora|tijd|ora|heure d execution)$/],
    ['isin', /\bisin\b/],
    ['fx', /(taux de change|exchange rate|wisselkoers|wechselkurs|tipo de cambio|tasso di cambio|fx rate|koers wissel)/],
    ['localValue', /((valeur|value|waarde|wert|valor|valore) (locale|local|lokale|lokaler))|local value|valeur locale|lokale waarde|montant devise locale|local currency amount|betrag in lokaler wahrung/],
    ['orderId', /(id ordre|id de l ordre|order id|orderid|order nr|ordernummer|auftrags|id commande|order reference|ordre id)/],
    ['fee', /(frais|fees?\b|kosten|gebuhr|gebuehr|comision|commission|courtage|brokerage|autofx|costi|spese|transaction costs)/],
    ['total', /^(total|totaal|gesamt|totale|total eur|montant total|totaal eur|montant negocie|net amount|negotiated amount|genegotieerd bedrag|verhandelter betrag)( [a-z]{3})?$/],
    ['valueAcct', /^(valeur|value|waarde|wert|valor|valore|montant|amount|bedrag)( [a-z]{3})?$/],
    ['qty', /^(quantite|quantity|aantal|anzahl|cantidad|quantita|nombre|number|shares|stuks|qty|nb|nombre de titres|nbre)$/],
    ['price', /^(cours|price|koers|kurs|prix|precio|prezzo|cotation|prix unitaire|unit price)( [a-z]{3})?$/],
    ['balance', /^(solde|saldo|balance|rekeningsaldo)$/],
    ['change', /^(variation|mouvements?|mutatie|veranderung|cambio|movimientos?|movements?|bewegung|bewegingen)$/],
    ['type', /^(type|sens|side|buy sell|achat vente|b s|type d operation|operation type|transaction type|soort)$/],
    ['description', /^(description|omschrijving|beschreibung|descripcion|descrizione|operation|libelle)$/],
    ['currency', /^(devise|currency|munt|wahrung|waehrung|moneda|valuta|divisa)( .*)?$/],
    ['venue', /^(lieu d execution|lieu execution|venue|execution venue|ausfuhrungsort|ausfuehrungsort|uitvoeringsplaats|lugar de ejecucion|sede di esecuzione)$/],
    ['exchange', /^(place boursiere selectionnee|place boursiere|bourse de reference|bourse|reference exchange|exchange|referenzborse|referenzboerse|referentiebeurs|beurs|bolsa de referencia|borsa)$/],
    ['product', /^(produit|product|produkt|producto|prodotto|nom|name|titel|security|instrument|titre|naam|nom du produit|asset)$/]
  ];
  function roleOf(header) {
    const h = norm(header); if (!h) return null;
    for (let i = 0; i < ROLE_TESTS.length; i++) if (ROLE_TESTS[i][1].test(h)) return ROLE_TESTS[i][0];
    return null;
  }
  const CUR_RE = /^[A-Z]{3}$/;
  function headerScore(row) { let n = 0; (row || []).forEach((c) => { if (roleOf(c)) n++; }); return n; }
  function findHeaderRow(rows) {
    let best = -1, bs = 0;
    for (let i = 0; i < Math.min(15, rows.length); i++) { const s = headerScore(rows[i]); if (s > bs) { bs = s; best = i; } }
    return bs >= 3 ? best : -1;
  }
  const colVals = (rows, from, c) => rows.slice(from).map((r) => (r && r[c] != null ? String(r[c]).trim() : '')).filter(Boolean);
  const looksCurrencyCol = (vals) => vals.length > 0 && vals.every((v) => /^(?:[A-Z]{3}|GBp|GBX)$/.test(v));
  const looksNumberCol = (vals, dec) => vals.length > 0 && vals.filter((v) => !isNaN(parseNumber(v, dec))).length / vals.length > 0.9;

  /* Reconnaît la structure d'un export. Retourne les indices de colonnes par rôle. */
  function detect(rows, forcedHeader) {
    const out = { headerIdx: -1, cols: { fees: [] }, acctCur: 'EUR', statement: false, missing: [], notes: [] };
    if (!rows || !rows.length) { out.missing = ['date']; return out; }
    const n = Math.max.apply(null, rows.map((r) => (r || []).length));
    const h = forcedHeader !== undefined && forcedHeader !== null ? forcedHeader : findHeaderRow(rows); out.headerIdx = h;
    const head = h >= 0 ? rows[h].slice() : [], from = h + 1; while (head.length < n) head.push('');
    const cols = out.cols;
    head.forEach((cell, i) => {
      const role = roleOf(cell); if (!role) return;
      if (role === 'fee') { cols.fees.push(i); return; }
      if (cols[role] === undefined) cols[role] = i;
    });
    const body = rows.slice(from), dec = inferDecimal([].concat.apply([], body.slice(0, 200)));
    // Colonnes sans titre : devise du cours / de la valeur locale (située juste après)
    const unnamedCur = (idx) => idx !== undefined && idx + 1 < n && !roleOf(head[idx + 1]) && !String(head[idx + 1] || '').trim() && looksCurrencyCol(colVals(rows, from, idx + 1)) ? idx + 1 : undefined;
    if (cols.price !== undefined) { const c = unnamedCur(cols.price); if (c !== undefined) cols.priceCur = c; }
    if (cols.localValue !== undefined) { const c = unnamedCur(cols.localValue); if (c !== undefined) cols.localCur = c; }
    if (cols.currency !== undefined && cols.priceCur === undefined) cols.priceCur = cols.currency;
    if (cols.priceCur === undefined && cols.localCur !== undefined) cols.priceCur = cols.localCur;
    // Relevé de compte DEGIRO : « Variation » (devise) puis montant sans titre
    if (cols.change !== undefined) {
      const a = cols.change, b = a + 1;
      if (looksCurrencyCol(colVals(rows, from, a)) && b < n && looksNumberCol(colVals(rows, from, b), dec)) { cols.changeCur = a; cols.change = b; }
      else if (a > 0 && looksCurrencyCol(colVals(rows, from, a - 1)) && looksNumberCol(colVals(rows, from, a), dec)) cols.changeCur = a - 1;
    }
    // Contenu : date / ISIN si les titres manquent
    if (cols.date === undefined) for (let c = 0; c < n; c++) { const v = colVals(rows, from, c); if (v.length && v.filter((x) => parseDate(x)).length / v.length > 0.8) { cols.date = c; break; } }
    if (cols.isin === undefined) for (let c = 0; c < n; c++) { const v = colVals(rows, from, c); if (v.length && v.filter((x) => isISIN(x)).length / v.length > 0.6) { cols.isin = c; break; } }
    // Devise du compte : lue dans le titre des colonnes de montant (« Total EUR », « Valeur EUR »…)
    [cols.total, cols.valueAcct].concat(cols.fees).forEach((i) => { if (i === undefined) return; const m = String(head[i] || '').trim().match(/(?:^|\s)([A-Z]{3})$/); if (m && out.acctCur === 'EUR') out.acctCur = m[1]; });
    out.statement = cols.qty === undefined && cols.description !== undefined;
    if (cols.date === undefined) out.missing.push('date');
    if (cols.isin === undefined && cols.product === undefined) out.missing.push('produit / ISIN');
    if (!out.statement && cols.qty === undefined) out.missing.push('quantité');
    if (cols.price === undefined && cols.localValue === undefined && cols.valueAcct === undefined && cols.total === undefined && cols.change === undefined) out.missing.push('prix ou montant');
    return out;
  }

  /* ---------------------------------------------------------------
     LECTURE DES OPÉRATIONS
     --------------------------------------------------------------- */
  const TRADE_DESC = /^(achat|vente|buy|sell|bought|sold|koop|verkoop|kauf|verkauf|compra|venta|acquisto|vendita)\s+([\d.,\s]+?)\s+(.+?)\s*@\s*([\d.,\s]+?)\s+([A-Za-z]{3})(?:\s*\(([A-Z0-9]{12})\))?\s*$/i;
  const BUY_WORDS = /^(achat|buy|bought|koop|kauf|compra|acquisto|b|a|c)$/i, SELL_WORDS = /^(vente|sell|sold|verkoop|verkauf|venta|vendita|s|v)$/i;
  function otherKind(desc) {
    const d = norm(desc);
    if (/change de devise|currency (debit|credit)|conversion de devise|wisselkoers|devisen|cambio de divisa|fx (debit|credit)|operation de change/.test(d)) return 'conversion de devise';
    if (/dividend|dividende|dividendo/.test(d)) return 'dividende';
    if (/retenue|withholding|quellensteuer|impot|tax\b/.test(d)) return 'retenue';
    if (/depot|deposit|storting|einzahlung|ingreso|versement|virement|ideal|sofort|flatex/.test(d) && !/frais|fee|kosten/.test(d)) return 'dépôt / virement';
    if (/retrait|withdraw|opname|auszahlung|reembolso|retirada/.test(d)) return 'retrait';
    if (/frais|fee|kosten|gebuhr|commission|courtage|connectivity|connexion|costi/.test(d)) return 'frais';
    if (/interet|interest|rente|zins|interes/.test(d)) return 'intérêts';
    if (/fractionnement|split|regroupement|reverse split|opera?tion sur titre|corporate|spin|fusion|merger|changement de produit|product change|changement d isin|isin change|echange de titres|offre publique|radiation|delisting|conversion/.test(d)) return 'opération sur titres';
    return 'autre';
  }

  /* Hachage 32 bits (deux variantes) pour des identifiants stables et compacts. */
  function hash32(s, seed) { let h = seed >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; }
  function fingerprint(op) {
    const k = ['dg', op.isin || norm(op.name), op.date, op.time || '', op.type, r8(op.qty), r8(op.price), op.priceCur || '', op.amt == null ? '' : r2(op.amt), op.orderId || ''].join('|');
    return hash32(k, 2166136261).toString(36) + hash32(k, 0x9e3779b1).toString(36);
  }

  function parseOps(rows, det, opt) {
    opt = opt || {};
    const out = { ops: [], bad: [], ambiguous: [], other: [], corp: [], divs: [], meta: { decimal: ',', dateOrder: 'dmy', acctCur: det.acctCur || 'EUR', rows: 0, signedQty: true } };
    if (det.headerIdx < 0 && det.cols.date === undefined) return out;
    const cols = det.cols, body = rows.slice(det.headerIdx + 1), base = det.headerIdx + 1;
    const numCols = [cols.qty, cols.price, cols.localValue, cols.valueAcct, cols.total, cols.change, cols.fx].concat(cols.fees).filter((c) => c !== undefined);
    const dec = opt.decimal || inferDecimal([].concat.apply([], body.slice(0, 400).map((r) => numCols.map((c) => r[c])))), order = opt.dateOrder || inferDateOrder(body.map((r) => r[cols.date]));
    out.meta.decimal = dec; out.meta.dateOrder = order; out.meta.rows = body.length;
    const num = (v) => parseNumber(v, dec);
    const g = (r, k) => (cols[k] !== undefined && r[cols[k]] != null ? String(r[cols[k]]).trim() : '');
    const accCur = det.acctCur || 'EUR';
    // Quantités signées ? (vente = quantité négative). Sinon on s'appuie sur le signe du total.
    const qtys = cols.qty !== undefined ? body.map((r) => num(g(r, 'qty'))).filter((x) => !isNaN(x)) : [];
    const signed = qtys.some((x) => x < 0); out.meta.signedQty = signed;

    body.forEach((r, i) => {
      if (!r || !r.some((c) => String(c == null ? '' : c).trim() !== '')) return;
      const line = base + i + 1, raw = r.map((c) => String(c == null ? '' : c).trim()).join(' ; ');
      const dateCell = g(r, 'date'), date = parseDate(dateCell, order);
      if (!date) { if (headerScore(r) >= 3) return; out.bad.push({ line, reason: 'Date illisible (« ' + dateCell + ' »)', raw }); return; }
      if (!out.meta.from || date < out.meta.from) out.meta.from = date; if (!out.meta.to || date > out.meta.to) out.meta.to = date;      // période couverte par le fichier
      let time = parseTime(g(r, 'time')) || parseTime(dateCell);
      let name = g(r, 'product'), isin = g(r, 'isin').toUpperCase();
      const warn = [];
      if (isin && !ISIN_RE.test(isin)) { warn.push('ISIN invalide (« ' + isin + ' »)'); isin = ''; }
      const desc = g(r, 'description'), typeCell = g(r, 'type');
      let kind = null, qty = NaN, price = NaN, priceCur = '', total = null, valueAcct = null, fees = null;
      const fxv = num(g(r, 'fx')), orderId = g(r, 'orderId');

      if (det.statement || (cols.qty === undefined && desc)) {
        const m = desc.match(TRADE_DESC);
        if (!m) {
          const kind0 = otherKind(desc); out.other.push({ line, kind: kind0, desc, date, raw });
          // dividendes et retenues à la source du relevé de compte du courtier : source CONFIRMÉE (montant brut, retenue, devise réels)
          if ((kind0 === 'dividende' || kind0 === 'retenue') && /dividend|dividende/.test(norm(desc))) { const a = num(g(r, 'change')), isTax = /impot|\btax\b|retenue|withholding|quellensteuer/.test(norm(desc)); if (!isNaN(a) && a !== 0 && (isin || name)) out.divs.push({ line, date: (cols.valueDate !== undefined && parseDate(g(r, 'valueDate'), order)) || date, bookedAt: date, isin, name, kind: isTax ? 'tax' : 'dividend', amount: a, cur: (cols.changeCur !== undefined ? g(r, 'changeCur') : '').replace(/\s/g, '').toUpperCase() || det.acctCur || 'EUR' }); }
          if (kind0 === 'opération sur titres') { const rm = desc.match(/(\d+(?:[.,]\d+)?)\s*(?:pour|for|:|\/|contre|voor|zu)\s*(\d+(?:[.,]\d+)?)/i); out.corp.push({ line, date, isin, name, desc, ratio: rm ? parseNumber(rm[1], dec) / parseNumber(rm[2], dec) : null, source: 'csv' }); }
          return;
        }
        kind = BUY_WORDS.test(m[1]) ? 'buy' : 'sell';
        qty = Math.abs(num(m[2])); price = Math.abs(num(m[4])); priceCur = m[5].toUpperCase() === 'GBX' ? 'GBX' : m[5].toUpperCase();
        if (!isin && m[6]) isin = m[6].toUpperCase();
        if (!name) name = m[3].trim();
        const ch = num(g(r, 'change')); if (!isNaN(ch)) total = Math.abs(ch);
      } else {
        qty = num(g(r, 'qty'));
        if (!isNaN(qty) && qty === 0) { out.other.push({ line, kind: 'ligne informative (quantité nulle)', desc: name || isin, date, raw }); return; }     // aucune quantité : pas une opération
        if (isNaN(qty)) { out.bad.push({ line, reason: 'Quantité illisible (« ' + g(r, 'qty') + ' »)', raw }); return; }
        price = Math.abs(num(g(r, 'price')));
        const lv = num(g(r, 'localValue'));
        if (isNaN(price) && !isNaN(lv)) price = Math.abs(lv) / Math.abs(qty);
        priceCur = cols.priceCur !== undefined ? g(r, 'priceCur').replace(/\s/g, '') : '';
        if (priceCur && !/^(?:[A-Za-z]{3})$/.test(priceCur)) priceCur = '';
        priceCur = priceCur === 'GBp' ? 'GBX' : priceCur.toUpperCase();
        const t = num(g(r, 'total')), v = num(g(r, 'valueAcct'));
        total = isNaN(t) ? null : Math.abs(t); valueAcct = isNaN(v) ? null : Math.abs(v);
        if (price === 0 || (total !== null && total === 0)) {
          // Mouvement de titres SANS flux d'argent (livraison gratuite, droits, échange, retrait, radiation…). La quantité est explicite : elle est reprise
          // (livraison = quantité + à coût nul ; retrait = quantité −, sans résultat réalisé), jamais comme un achat ou une vente.
          out.corp.push({ line, date, isin, name, desc: (qty < 0 ? 'Retrait de ' + Math.abs(qty) : 'Livraison de ' + qty) + ' titre(s) sans montant', ratio: null, source: 'csv', zero: true });
          if (opt.zeroMode === 'skip') { out.ambiguous.push({ line, reason: 'Mouvement de titres sans montant (livraison gratuite, droits, échange, retrait) — non importé sur votre demande', raw }); return; }
          if (!signed) { out.ambiguous.push({ line, reason: 'Mouvement de titres sans montant dont le sens est indéterminé (quantité non signée)', raw }); return; }
          out.ops.push({ line, date, time, name, isin, type: qty < 0 ? 'sell' : 'buy', qty: r8(Math.abs(qty)), price: 0, priceCur: priceCur || accCur, valueAcct: 0, acctCur: accCur, fees: 0, total: 0, amt: 0, fxRate: null, orderId: g(r, 'orderId'), venue: g(r, 'venue'), exchange: g(r, 'exchange'), zero: true, warn: [], raw, seq: out.ops.length });
          return;
        }
        if (typeCell) { if (BUY_WORDS.test(typeCell) || /achat|buy|koop|kauf|compra/i.test(typeCell)) kind = 'buy'; else if (SELL_WORDS.test(typeCell) || /vente|sell|verkoop|verkauf|venta/i.test(typeCell)) kind = 'sell'; }
        const signTotal = isNaN(t) || t === 0 ? 0 : (t < 0 ? 1 : -1);        // total négatif = argent sorti = achat
        if (!kind) {
          if (signed) kind = qty < 0 ? 'sell' : 'buy';
          else if (signTotal) kind = signTotal > 0 ? 'buy' : 'sell';
        }
        if (!kind) { out.ambiguous.push({ line, reason: 'Achat ou vente indéterminé (quantité non signée et total absent)', raw }); return; }
        // vente dont les frais dépassent le produit (fraction de titre, petite ligne) : total négatif légitime
        const feesOver = kind === 'sell' && signTotal > 0 && valueAcct !== null && cols.fees.reduce((a, c) => a + (isNaN(num(r[c])) ? 0 : Math.abs(num(r[c]))), 0) + 0.005 >= valueAcct;
        if (signed && signTotal && !feesOver && ((kind === 'buy' && signTotal < 0) || (kind === 'sell' && signTotal > 0))) { out.ambiguous.push({ line, reason: 'Signe de la quantité et du total contradictoires', raw }); return; }
      }
      qty = Math.abs(qty);
      if (isNaN(qty) || qty === 0) { out.bad.push({ line, reason: 'Quantité illisible', raw }); return; }
      if (cols.fees.length) {
        const fv = cols.fees.map((c) => num(r[c])).filter((x) => !isNaN(x));
        fees = fv.length ? fv.reduce((s, x) => s + Math.abs(x), 0) : null;
      }
      if (!name && !isin) { out.bad.push({ line, reason: 'Produit et ISIN absents', raw }); return; }
      if (isNaN(price)) { out.bad.push({ line, reason: 'Prix illisible', raw }); return; }
      if (!priceCur) { priceCur = accCur; warn.push('Devise du cours absente : devise du compte supposée'); }
      // montant en devise du compte, frais compris (achat) / net des frais (vente)
      let amt = null;
      if (total !== null) amt = total;
      else if (valueAcct !== null) amt = kind === 'buy' ? valueAcct + (fees || 0) : valueAcct - (fees || 0);
      else if (priceCur === accCur) amt = kind === 'buy' ? qty * price + (fees || 0) : qty * price - (fees || 0);
      else warn.push('Montant en devise du compte absent : prix de revient non calculable pour cette ligne');
      // contrôles de cohérence
      const tol = (x) => Math.max(0.05, Math.abs(x) * 0.005);
      if (total !== null && valueAcct !== null && fees !== null) {
        const exp = kind === 'buy' ? valueAcct + fees : valueAcct - fees;
        if (Math.abs(exp - total) > tol(total)) warn.push('Total ≠ valeur ± frais');
      }
      if (valueAcct !== null && priceCur === accCur && Math.abs(qty * price - valueAcct) > tol(valueAcct)) warn.push('Quantité × cours ≠ valeur');
      out.ops.push({ line, date, time, name, isin, type: kind, qty: r8(qty), price: price, priceCur, valueAcct, acctCur: accCur, fees, total, amt: amt === null ? null : r4(amt), fxRate: isNaN(fxv) ? null : fxv, orderId, venue: g(r, 'venue'), exchange: g(r, 'exchange'), warn, raw, seq: out.ops.length });
    });
    assignIds(out.ops);
    const oc = {}; out.other.forEach((x) => { oc[x.kind] = (oc[x.kind] || 0) + 1; });
    out.report = { divs: out.divs.length, read: out.ops.length + out.bad.length + out.ambiguous.length + out.other.length, recognized: out.ops.length, bad: out.bad.length, ambiguous: out.ambiguous.length, other: oc, corp: out.corp.length };
    return out;
  }
  /* Identifiant stable : empreinte du contenu + rang d'occurrence (deux lignes strictement identiques
     restent deux opérations distinctes, et le même fichier réimporté redonne les mêmes identifiants). */
  function assignIds(ops) {
    const seen = {};
    ops.forEach((o) => { const fp = fingerprint(o); seen[fp] = (seen[fp] || 0) + 1; o.extId = 'dg:' + fp + ':' + seen[fp]; });
    return ops;
  }

  /* ---------------------------------------------------------------
     GRAND LIVRE (coût moyen pondéré)
     entrées : { date, time, type, qty, amt, fees }
       buy     achat  : quantité +, coût + amt (frais d'achat INCLUS)
       sell    vente  : quantité −, coût − (PRU moyen × quantité vendue) ; résultat réalisé = produit net des frais − coût sorti
                        (les frais de vente restent dans le résultat réalisé, jamais retirés une seconde fois du PRU)
       split   opération sur titres explicite : quantité × ratio, coût inchangé (PRU ÷ ratio) — jamais un achat
       removal sortie hors transaction (radiation, offre, échange) : quantité et coût ramenés à zéro, sans résultat réalisé
     Une nouvelle acquisition après une vente totale ouvre un nouveau cycle (position économique distincte).
     --------------------------------------------------------------- */
  const RANK = { split: 0, buy: 1, grant: 1, sell: 2, retire: 2, removal: 3 };
  const orderKey = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time || '') < (b.time || '') ? -1 : (a.time || '') > (b.time || '') ? 1 : (RANK[a.type] || 0) - (RANK[b.type] || 0));
  function run(entries) {
    const sorted = entries.map((e, i) => ({ e, i })).sort((a, b) => orderKey(a.e, b.e) || a.i - b.i).map((x) => x.e);
    let qty = 0, cost = 0, realized = 0, realizedKnown = true, costUnknown = 0, costUnknownEver = 0, negative = false, hasSell = false, cycle = 0, splits = 0, removed = 0;
    const issues = [], rows = [];
    sorted.forEach((e) => {
      const q = Number(e.qty) || 0, row = Object.assign({}, e);
      if (e.type === 'buy') {
        if (qty <= EPS) cycle++;
        qty += q;
        if (e.amt == null) { costUnknown++; costUnknownEver++; row.issue = 'Montant inconnu : prix de revient non calculable'; }
        else cost += e.amt;
        row.realized = null;
      } else if (e.type === 'grant') {                    // livraison gratuite (droits, actions gratuites, échange) : quantité +, coût inchangé
        if (qty <= EPS) cycle++;
        qty += q; row.realized = null;
      } else if (e.type === 'retire') {                   // retrait de titres sans produit (radiation, offre, échange, expiration de droits) : quantité −, coût sorti, aucun résultat réalisé
        const avg = qty > EPS ? cost / qty : 0, sold = Math.min(q, Math.max(qty, 0));
        if (q - qty > EPS) { negative = true; row.issue = 'Retrait supérieur à la quantité détenue (historique incomplet ?)'; issues.push({ date: e.date, msg: row.issue }); }
        row.costOut = r2(avg * sold); cost -= avg * sold; qty -= sold; row.realized = null; if (qty < EPS) { qty = 0; cost = 0; costUnknown = 0; }
      } else if (e.type === 'split') {
        const r = Number(e.ratio);
        if (!(r > 0) || r === 1) row.issue = 'Ratio de split invalide';
        else { qty *= r; splits++; row.qtyBefore = r8(qty / r); }
        row.realized = null;
      } else if (e.type === 'removal') {
        row.removedQty = r8(qty); row.costOut = r2(cost); removed++; qty = 0; cost = 0; costUnknown = 0; row.realized = null;
      } else {
        hasSell = true;
        const avg = qty > EPS ? cost / qty : 0, sold = Math.min(q, Math.max(qty, 0));
        if (q - qty > EPS) { negative = true; row.issue = 'Vente supérieure à la quantité détenue (historique incomplet ?)'; row.heldBefore = r8(Math.max(qty, 0)); issues.push({ date: e.date, msg: row.issue }); }
        const costOut = avg * sold;
        // produit PRIS EN COMPTE pour la performance : plafonné à la part des titres réellement connus (même règle que le résultat réalisé)
        if (e.amt != null) row.flowAmt = q > 0 ? e.amt * (sold / q) : 0;
        if (e.amt != null && costUnknown === 0 && sold > 0) {
          const proceeds = e.amt * (sold / q);
          row.realized = r2(proceeds - costOut); row.realizedPct = costOut > 0 ? (proceeds - costOut) / costOut : null; row.costOut = r2(costOut);
          realized += proceeds - costOut;
        } else { row.realized = null; realizedKnown = false; }
        cost -= costOut; qty -= sold;
        if (qty < EPS) { qty = 0; cost = 0; costUnknown = 0; }       // position soldée : un prix d'achat inconnu appartient au cycle clos, pas au suivant
      }
      qty = r8(qty);
      row.cycle = cycle || 1; row.qtyAfter = qty; row.costAfter = r2(cost); row.pruAfter = qty > EPS && costUnknown === 0 ? cost / qty : null;
      rows.push(row);
    });
    return { rows, qty, cost: r2(cost), pru: qty > EPS && costUnknown === 0 ? cost / qty : null, realized: r2(realized), realizedKnown: hasSell ? realizedKnown : true, costUnknown, costUnknownEver, negative, issues, cycles: cycle, splits, removed,
      first: sorted.length ? sorted[0].date : null, last: sorted.length ? sorted[sorted.length - 1].date : null };
  }

  /* Facteur de fractionnement : produit des splits postérieurs à une date (ex. 10:1 → 10). */
  function splitFactor(splits, dateISO) { let f = 1; (splits || []).forEach((s) => { if (s && s.date > dateISO && s.ratio > 0) f *= s.ratio; }); return f; }

  /* ---------------------------------------------------------------
     INSTRUMENTS : clé, rapprochement, entrées du grand livre
     --------------------------------------------------------------- */
  const isNameKey = (k) => k.slice(0, 2) === 'N:';          // (un ISIN néerlandais commence aussi par « N »)
  function holdingIsin(h) { return String(h.isin || (isISIN(h.ticker) ? h.ticker : '') || '').toUpperCase(); }
  /* ISIN → ISIN canonique (changement d'ISIN / fusion validés par l'utilisateur). */
  function canon(alias, isin) { let k = isin, n = 0; while (alias && alias[k] && n++ < 10) k = alias[k]; return k; }
  const instKey = (o, alias) => (o.isin ? canon(alias, o.isin) : 'N:' + norm(o.name));
  function findExisting(state, key, name, account) {
    const nn = norm(name), isIsin = !isNameKey(key);
    const hit = (list, kind) => {
      const l = (list || []).filter((x) => !account || x.account === account);
      let f = isIsin ? l.find((x) => canon(state.isinAlias, holdingIsin(x)) === key) : null;
      if (!f && nn) f = l.find((x) => norm(x.name) === nn && (!isIsin || !holdingIsin(x) || canon(state.isinAlias, holdingIsin(x)) === key));
      return f ? { kind, ref: f } : null;
    };
    return hit(state.holdings, 'holding') || hit(state.archive, 'archive');
  }
  /* Tous les identifiants de l'application qui désignent le MÊME actif (détenu ET clôturé) : l'historique d'une copie ne doit jamais être ignoré
     (sinon une vente déjà enregistrée sur la fiche clôturée serait ajoutée une seconde fois). */
  function sameInstrumentIds(state, key, name, account) {
    const nn = norm(name), isIsin = !isNameKey(key), ids = new Set();
    (state.holdings || []).concat(state.archive || []).forEach((x) => {
      if (account && x.account !== account) return;
      const xi = holdingIsin(x);
      if ((isIsin && canon(state.isinAlias, xi) === key) || (nn && norm(x.name) === nn && (!isIsin || !xi || canon(state.isinAlias, xi) === key))) ids.add(x.id);
    });
    return ids;
  }
  const priceClose = (a, b) => Math.abs(a - b) <= Math.max(1e-4, Math.abs(b) * 1e-4);
  const qtyEq = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  /* MARGE D'ERREUR des contrôles (réglable : Paramètres) : sous ces écarts, une position est considérée cohérente. Elle ne change AUCUN calcul (quantité, PRU, résultat) : seulement ce qui est signalé comme anomalie.
     Quantité : 0,01 titre par défaut (arrondi à 2 décimales d'un courtier, jamais un titre entier manquant). PRU : 3 % par défaut (frais d'achat inclus ou non selon le courtier). */
  const MARGIN_DEFAULT = { pru: 0.05, qty: 0.01 };
  const marginOf = (state) => { const m = (state && state.settings && state.settings.margin) || {}, ok = (v) => v !== '' && v != null && isFinite(Number(v)) && Number(v) >= 0; return { pru: ok(m.pru) ? Number(m.pru) : MARGIN_DEFAULT.pru, qty: ok(m.qty) ? Number(m.qty) : MARGIN_DEFAULT.qty }; };
  const qtyNear = (a, b, state) => Math.abs(a - b) <= Math.max(1e-6 * Math.max(1, Math.abs(b)), marginOf(state).qty);
  const pruNear = (a, b, state) => Math.abs(a - b) <= Math.max(0.005, Math.abs(b) * marginOf(state).pru);

  /* Montant d'une opération dans la devise du compte : montant enregistré, sinon quantité × prix ± frais ; INCONNU (null) si le prix n'a pas été saisi (jamais 0 par défaut). */
  function txAmount(t) {
    if (t.amountAcct != null && t.amountAcct !== '') return Number(t.amountAcct);
    if (t.price == null || t.price === '' || !isFinite(Number(t.price))) return null;
    return t.type === 'buy' ? Number(t.qty) * Number(t.price) + Number(t.fees || 0) : Number(t.qty) * Number(t.price) - Number(t.fees || 0);
  }
  /* Opérations sur titres validées (state.corp) d'un instrument → entrées du grand livre. */
  function corpEntries(state, isin) {
    return (state.corp || []).filter((c) => c.validated !== false && isin && c.isin === isin).map((c) => ({ date: c.date, time: '', type: c.kind, qty: 0, ratio: c.ratio, amt: null, corpId: c.id, source: c.source }));
  }
  /* Entrées du grand livre d'un actif enregistré : ses transactions + ses opérations sur titres. Montants dans UNE devise (celle de la première opération).
     Option { cur, rate } (réconciliation) : chaque opération reste dans sa devise d'origine et n'est JAMAIS ignorée pour cause de devise ; son montant est converti dans la devise `cur`
     au taux de SON jour : taux saisi sur l'opération (fxEUR, unités de devise pour 1 €) sinon taux historique rate(devise, date) fourni (BCE, estimé) ; sans taux, montant inconnu (signalé).
     Une opération marquée « exclue » (motif obligatoire) n'entre pas dans le grand livre. */
  function entriesFor(state, inst, opts) {
    const conv = !!(opts && typeof opts.rate === 'function');
    const txs = (state.transactions || []).filter((t) => t.holdingId === inst.id && (t.type === 'buy' || t.type === 'sell') && t.date && !t.splitPair && !t.excluded);      // une paire « split » validée est représentée par l'opération sur titres
    const cc = (t) => t.acctCur || t.currency || 'EUR';
    const first = txs.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0], cur = conv && opts.cur ? opts.cur : (first ? cc(first) : 'EUR');
    const unconverted = []; let fxSrc = null;
    const perEur = (c, t, own) => { if (c === 'EUR') return { r: 1, src: null }; if (own && Number(t.fxEUR) > 0) return { r: Number(t.fxEUR), src: 'saisi' }; const r = Number(opts.rate(c, t.date)); return r > 0 ? { r, src: 'bce' } : null; };
    const entries = txs.map((t) => {
      let amt = null, k = 1;
      if (t.corp) amt = 0;
      else if (cc(t) === cur) amt = txAmount(t);
      else if (conv) {
        const a = txAmount(t), f = perEur(cc(t), t, true), to = perEur(cur, t, false);
        if (a != null && f && to) { k = to.r / f.r; amt = a * k; [f.src, to.src].forEach((x) => { if (x === 'bce') fxSrc = 'bce'; else if (x === 'saisi' && fxSrc !== 'bce') fxSrc = 'saisi'; }); }
        else if (a != null) unconverted.push(t.id);
      }
      return { id: t.id, date: t.date, time: t.time || '', type: t.corp ? (t.type === 'buy' ? 'grant' : 'retire') : t.type, qty: Number(t.qty), amt: t.corp ? 0 : amt, fees: Number(t.fees || 0) * k, tx: t };
    }).concat(corpEntries(state, holdingIsin(inst)));
    return { entries, cur, txs, unconverted, fxSrc };
  }

  /* Positions réelles de référence : relevé de portefeuille DEGIRO chargé (mode « file ») ou, à défaut, positions saisies / importées
     directement (non calculées par l'import d'historique) du même portefeuille (mode « app »). */
  function referenceOf(state, account, force) {
    const rf = state.reference;
    if (force === 'none') return { mode: null, map: new Map() };
    if (force !== 'app' && rf && rf.positions && rf.positions.length && (!account || !rf.account || rf.account === account)) { const map = new Map(); rf.positions.forEach((p) => map.set(p.isin, p)); return { mode: 'file', map, at: rf.at }; }
    const hs = (state.holdings || []).filter((h) => h.derived !== true && (!account || h.account === account));
    if (hs.length) { const map = new Map(); hs.forEach((h) => { const i = holdingIsin(h); if (i) map.set(canon(state.isinAlias, i), { isin: i, name: h.name, qty: Number(h.quantity) || 0 }); }); if (map.size) return { mode: 'app', map }; }
    return { mode: null, map: new Map() };
  }

  /* Verdict sur un instrument d'après son grand livre : peut-il être une position actuelle ? Jamais deviné. */
  function verdict(led, key, ref) {
    if (led.negative) return { code: 'negative', msg: 'Solde négatif : ventes supérieures aux achats connus. Causes probables : split ou regroupement absent du CSV, changement d\'ISIN, historique incomplet.' };
    if (led.qty <= EPS) return { code: 'closed' };
    if (ref && ref.map.size && !isNameKey(key)) {
      const r = ref.map.get(key);
      if (!r) return { code: 'unreferenced', msg: 'Quantité calculée ' + led.qty + ' mais cet actif ne figure pas dans vos positions réelles. Causes probables : changement d\'ISIN, fusion, radiation, vente non visible dans le CSV.' };
      if (ref.mode === 'file' && !qtyEq(r.qty, led.qty)) return { code: 'qty_mismatch', msg: 'Quantité calculée ' + led.qty + ' ≠ position réelle ' + r.qty + '. Cause probable : split ou regroupement absent du CSV.', refQty: r.qty };
    }
    return { code: 'open' };
  }

  /* ---------------------------------------------------------------
     PLAN D'IMPORT
     opt : { account, reference (référenceOf), corp (opérations sur titres en attente), alias }
     --------------------------------------------------------------- */
  function plan(state, ops, opt) {
    opt = opt || {};
    const account = opt.account, txs = state.transactions || [];
    const alias = Object.assign({}, state.isinAlias || {}, opt.alias || {}), ref = opt.reference || referenceOf(state, account);
    const st2 = Object.assign({}, state, { isinAlias: alias, corp: (state.corp || []).concat(opt.corp || []) });
    const byExt = new Set(txs.filter((t) => t.extId).map((t) => t.extId));
    const groups = {}, order = [];
    ops.forEach((o) => { const k = instKey(o, alias); if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(o); });
    const instruments = order.map((key) => {
      const list = groups[key], last = list.slice().sort(orderKey).pop();
      const name = (list.find((o) => o.name) || {}).name || '';
      const found = findExisting(st2, key, name, account), refObj = found ? found.ref : null;
      const sameIds = refObj ? sameInstrumentIds(st2, key, name, account) : new Set();
      if (refObj) sameIds.add(refObj.id);
      const existing = refObj ? txs.filter((t) => sameIds.has(t.holdingId) && (t.type === 'buy' || t.type === 'sell')) : [];
      const byOrder = new Set(existing.filter((t) => t.orderId).map((t) => t.type + '|' + t.orderId));   // même ordre DEGIRO déjà enregistré (ancien identifiant d'import, autre version)
      const used = new Set(), skipPair = new Set(), pairExt = new Set(existing.filter((t) => t.splitPair && t.extId).map((t) => t.extId));
      const dupOps = [], newOps = []; let inst0similar = [];
      list.forEach((o) => {
        if (byExt.has(o.extId)) { dupOps.push(o); if (pairExt.has(o.extId)) skipPair.add(o); return; }
        if (o.orderId && list.filter((x) => x.orderId === o.orderId).length === 1 && byOrder.has(o.type + '|' + o.orderId)) { dupOps.push(o); return; }
        // même opération déjà saisie autrement (autre source) : comparaison un pour un, jamais « même jour = doublon »
        const j = existing.findIndex((t, idx) => !used.has(idx) && t.date === o.date && t.type === o.type && Math.abs(Number(t.qty) - o.qty) < EPS && priceClose(Number(t.price), o.price));
        if (j >= 0) { used.add(j); dupOps.push(o); if (existing[j].splitPair) skipPair.add(o); } else newOps.push(o);
      });
      // « ressemblante » : même sens et même quantité à quelques jours près, mais date ou prix différents → possible doublon saisi à la main. Jamais retiré automatiquement : signalé, l'utilisateur décide.
      const dayN = (d) => Date.parse(d + 'T00:00:00Z') / 864e5;
      inst0similar = newOps.map((o) => { const j = existing.findIndex((t, idx) => !used.has(idx) && t.type === o.type && Math.abs(Number(t.qty) - o.qty) < EPS && t.date && Math.abs(dayN(t.date) - dayN(o.date)) <= 5); return j >= 0 ? { date: o.date, type: o.type, qty: o.qty, price: o.price, priceCur: o.priceCur, txDate: existing[j].date, txPrice: Number(existing[j].price), txCur: existing[j].currency || existing[j].acctCur } : null; }).filter(Boolean);
      const fileIds = new Set(list.map((o) => o.extId)), cur0 = last.acctCur;
      // historique connu = opérations du fichier + opérations déjà enregistrées que ce fichier ne contient pas (autre source, ancien export)
      const extra = existing.filter((t, idx) => !used.has(idx) && !t.splitPair && !(t.extId && fileIds.has(t.extId))).map((t) => ({ date: t.date, time: t.time || '', type: t.corp ? (t.type === 'buy' ? 'grant' : 'retire') : t.type, qty: Number(t.qty), amt: (t.acctCur || t.currency) === cur0 ? txAmount(t) : null, fees: Number(t.fees || 0), line: 'enregistrée' }));
      const entries = list.filter((o) => !skipPair.has(o)).map((o) => ({ date: o.date, time: o.time, type: o.zero ? (o.type === 'buy' ? 'grant' : 'retire') : o.type, qty: o.qty, amt: o.amt, fees: o.fees, extId: o.extId, price: o.price, priceCur: o.priceCur, line: o.line }))
        .concat(extra, corpEntries(st2, isNameKey(key) ? '' : key));
      const led = run(entries);
      const inst = { key, isin: isNameKey(key) ? '' : key, name, ops: list, newOps, dupOps, led, include: true, ref: found, currency: last.priceCur, acctCur: last.acctCur, venue: last.venue || '',
        status: 'check', reasons: [], similar: inst0similar, fill: {}, divergence: null, pruDiff: null, first: led.first, last: led.last, check: null, extraKnown: extra.length };
      inst.warnCount = list.filter((o) => o.warn && o.warn.length).length;
      const v = verdict(led, key, ref); inst.verdict = v;
      if (v.code === 'negative' || v.code === 'unreferenced' || v.code === 'qty_mismatch') { inst.check = { code: v.code, msg: v.msg }; inst.reasons.push(v.msg); }
      if (!found) {
        if (v.code === 'open') { inst.status = 'create'; if (led.pru == null) inst.reasons.push('Prix de revient non calculable (montants manquants sur certaines lignes) : la position sera créée sans PRU.'); }
        else if (v.code === 'closed') inst.status = 'closed';
        else inst.status = 'check';                       // rien n'est ajouté au portefeuille actuel ; les opérations sont conservées « à vérifier »
        return inst;
      }
      if (found.kind === 'archive') { inst.status = v.code === 'open' ? 'reopen' : 'archive'; return inst; }
      // Position déjà dans l'application : jamais modifiée sans choix explicite
      const h = found.ref, hq = Number(h.quantity) || 0;
      inst.status = 'holding';
      const qtyOk = qtyNear(led.qty, hq, state);
      if (h.derived === true && !h.manual && v.code === 'open') {          // position calculée par l'import : recalculée depuis les transactions (jamais une position saisie ou corrigée à la main)
        inst.recompute = !qtyOk || (led.pru != null && !(Math.abs((Number(h.avgCost) || 0) - led.pru) < 1e-4));
        if (inst.recompute) inst.update = { from: hq, to: led.qty, pruFrom: Number(h.avgCost) || null, pruTo: led.pru };
      } else if (!qtyOk) inst.divergence = { app: hq, file: led.qty, diff: r8(led.qty - hq) };
      // Vente(s) du fichier qui soldent EXACTEMENT la quantité détenue (ou historique complet à 0) : clôture PROPOSÉE (case cochée, décochable), jamais silencieuse
      if (hq > EPS && !inst.recompute) {
        const net = newOps.reduce((x, o) => x + (o.type === 'buy' ? 1 : -1) * o.qty, 0), sold = newOps.filter((o) => o.type === 'sell').reduce((x, o) => x + o.qty, 0);
        const soldAll = list.filter((o) => o.type === 'sell').reduce((x, o) => x + o.qty, 0);      // y compris les ventes déjà importées (réimport d'un fichier connu : la position reste à clôturer)
        if (v.code === 'closed' && (soldAll > EPS || existing.some((t) => t.type === 'sell'))) { inst.close = { app: hq, sold: r8(soldAll), last: led.last, incomplete: false }; inst.divergence = null; }
        else if (v.code === 'negative' && sold > EPS && qtyNear(hq + net, 0, state)) { inst.close = { app: hq, sold: r8(sold), last: led.last, incomplete: true }; inst.divergence = null; }
      }
      const hAvg = Number(h.avgCost) > 0 ? Number(h.avgCost) : null, hCostCur = h.costCurrency || h.currency || 'EUR';
      if (hAvg == null && led.pru != null && qtyOk && !inst.recompute) inst.fill.avgCost = { value: led.pru, cur: inst.acctCur };
      if (!inst.recompute && hAvg != null && led.pru != null && hCostCur === inst.acctCur && qtyOk && !pruNear(hAvg, led.pru, state)) inst.pruDiff = { app: hAvg, file: led.pru, cur: inst.acctCur };
      if (!h.isin && inst.isin) inst.fill.isin = inst.isin;
      if (!h.name && name) inst.fill.name = name;
      if (existing.length && existing.reduce((s, t) => s + (t.type === 'buy' ? 1 : -1) * Number(t.qty || 0), 0) !== hq && newOps.length) inst.reasons.push('Historique existant incomplet : les opérations manquantes seront ajoutées.');
      return inst;
    });
    const sum = (f) => instruments.reduce((s, i) => s + f(i), 0);
    const inc = instruments.filter((i) => i.include);
    const totals = {
      detected: ops.length,
      newTx: inc.reduce((s, i) => s + i.newOps.length, 0),
      dups: sum((i) => i.dupOps.length),
      newPositions: inc.filter((i) => i.status === 'create' || i.status === 'reopen').length,
      keptPositions: instruments.filter((i) => i.status === 'holding').length,
      closed: inc.filter((i) => i.status === 'closed').length,
      archived: instruments.filter((i) => i.status === 'archive').length,
      check: inc.filter((i) => i.status === 'check' || (i.status === 'archive' && i.check)).length,
      review: sum((i) => i.warnCount),
      divergences: instruments.filter((i) => i.divergence).length,
      fills: instruments.filter((i) => i.status === 'holding' && (i.fill.avgCost || i.fill.isin || i.fill.name)).length,
      recomputed: instruments.filter((i) => i.recompute).length
    };
    return { instruments, totals, reference: ref };
  }

  const newHoldingFrom = (inst, led, idv, accountId) => ({ id: idv, ticker: inst.isin || inst.name, displayTicker: (inst.isin || inst.name).toUpperCase(), isin: inst.isin, name: inst.name, type: 'stock', quantity: led.qty,
    avgCost: led.pru != null ? r4(led.pru) : null, costCurrency: inst.acctCur, currency: inst.currency === 'GBX' ? 'GBP' : (inst.currency || inst.acctCur), account: accountId, logo: null, source: 'degiro', derived: true, addedAt: led.first,
    dividend: { lastAmount: null, anchorMonth: null, frequency: 'quarterly', dateKind: 'pay', none: false } });
  const archiveFrom = (inst, led, idv, accountId, check) => ({ id: idv, ticker: inst.isin || inst.name, displayTicker: (inst.isin || inst.name).toUpperCase(), isin: inst.isin, name: inst.name, currency: inst.currency === 'GBX' ? 'GBP' : (inst.currency || inst.acctCur),
    account: accountId, source: 'degiro', closedAt: led.last, firstAt: led.first, hist: null, check: check || undefined });

  /* Applique le plan (le premier argument est modifié). choices : { fill: bool, align: { clé: true }, off: { clé: true } }. */
  function apply(state, pl, choices, deps) {
    choices = choices || {}; const uid = deps.uid;
    state.holdings = state.holdings || []; state.archive = state.archive || []; state.transactions = state.transactions || []; state.corp = state.corp || [];
    const res = { tx: 0, created: [], archived: [], checked: [], filled: 0, aligned: 0, reopened: 0, skipped: 0, recomputed: 0 };
    pl.instruments.forEach((inst) => {
      if (!inst.include || (choices.off && choices.off[inst.key])) { res.skipped++; return; }
      const led = inst.led;
      let id, label = inst.name || inst.isin, tickerLabel;
      const accountId = deps.account;
      if (inst.status === 'create') { const h = newHoldingFrom(inst, led, uid(), accountId); state.holdings.push(h); id = h.id; tickerLabel = h.displayTicker; res.created.push(h); }
      else if (inst.status === 'reopen') {
        const a = inst.ref.ref, h = newHoldingFrom(inst, led, a.id, accountId); Object.assign(h, { logo: a.logo || null, hist: a.hist, splits: a.splits, ticker: a.ticker || h.ticker, displayTicker: a.displayTicker || h.displayTicker, currency: a.currency || h.currency });
        state.archive = state.archive.filter((x) => x.id !== a.id); state.holdings.push(h); id = h.id; tickerLabel = h.displayTicker; res.created.push(h); res.reopened++;
      } else if (inst.status === 'closed' || inst.status === 'check') {
        const a = archiveFrom(inst, led, uid(), accountId, inst.check); state.archive.push(a); id = a.id; tickerLabel = a.displayTicker; (inst.status === 'check' ? res.checked : res.archived).push(a);
      } else if (inst.status === 'archive') {
        const a = inst.ref.ref; id = a.id; tickerLabel = a.displayTicker;
        if (inst.check) a.check = inst.check; else delete a.check; a.closedAt = led.last; a.firstAt = led.first;
      } else {                                                  // position existante : jamais écrasée, sauf compléments / alignement choisis
        const h = inst.ref.ref; id = h.id; tickerLabel = h.displayTicker || h.ticker;
        if (choices.fill !== false) {
          let n = 0;
          if (inst.fill.avgCost && !(Number(h.avgCost) > 0)) { h.avgCost = r4(inst.fill.avgCost.value); h.costCurrency = inst.fill.avgCost.cur; n++; }
          if (inst.fill.isin && !h.isin) { h.isin = inst.fill.isin; n++; }
          if (inst.fill.name && !h.name) { h.name = inst.fill.name; n++; }
          if (n) res.filled++;
        }
        if (inst.recompute && led.qty > EPS && !(choices.noRecompute)) { h.quantity = led.qty; if (led.pru != null) { h.avgCost = r4(led.pru); h.costCurrency = inst.acctCur; } res.recomputed = (res.recomputed || 0) + 1; }
        if (choices.align && choices.align[inst.key] && led.qty > EPS) { h.quantity = led.qty; if (led.pru != null) { h.avgCost = r4(led.pru); h.costCurrency = inst.acctCur; } h.derived = true; delete h.manual; res.aligned++; }
      }
      inst.newOps.forEach((o) => {
        state.transactions.push({ id: uid(), holdingId: id, ticker: tickerLabel, name: inst.name || label, isin: inst.isin || undefined, date: o.date, time: o.time || undefined, type: o.type, qty: o.qty, price: o.price, fees: o.fees == null ? 0 : o.fees, feesCur: o.acctCur,
          currency: o.priceCur, amountAcct: o.amt, acctCur: o.acctCur, fxRate: o.fxRate == null ? undefined : o.fxRate, orderId: o.orderId || undefined, venue: o.venue || undefined, exchange: o.exchange || undefined, corp: o.zero ? true : undefined, warn: o.warn && o.warn.length ? o.warn : undefined, source: 'degiro', extId: o.extId });
        res.tx++;
      });
      // clôture choisie : la vente importée solde la position (historique conservé, rien supprimé)
      if (inst.status === 'holding' && inst.close && choices.close && choices.close[inst.key]) {
        const h = inst.ref.ref, today = deps.today || new Date().toISOString().slice(0, 10), d2 = { uid, today };
        if ((state.archive || []).some((x) => x.id === h.id)) state.holdings = state.holdings.filter((x) => x.id !== h.id);          // fiche clôturée déjà présente : on retire seulement la copie « détenue »
        else {
          const { entries } = entriesFor(state, h), l2 = run(entries);
          const net2 = entries.reduce((x, e) => x + ((e.type === 'buy' || e.type === 'grant') ? 1 : -1) * e.qty, 0);        // le grand livre bloque la quantité à 0 quand elle serait négative : on la recalcule
          if (l2.negative && Number(h.avgCost) > 0 && net2 < 0 && qtyNear(-net2, Number(h.quantity), state)) {   // achats antérieurs absents du CSV : ouverture « approximative » reprenant la quantité et le PRU saisis
            const first = entries.slice().sort(orderKey)[0], d0 = h.addedAt ? String(h.addedAt).slice(0, 10) : '', date = d0 && d0 <= first.date ? d0 : first.date, c0 = h.costCurrency || h.currency || 'EUR';
            state.transactions.push({ id: uid(), holdingId: h.id, date, time: '', type: 'buy', qty: r8(-net2), price: Number(h.avgCost), fees: 0, currency: c0, amountAcct: r2(-net2 * Number(h.avgCost)), acctCur: c0, source: 'manual', opening: true, approx: true, ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' });
          }
          archiveKept(state, h.id, d2);
        }
        res.closed = (res.closed || 0) + 1;
      }
    });
    // opérations sur titres validées pendant l'import
    (deps.corp || []).forEach((c) => { if (!state.corp.some((x) => x.isin === c.isin && x.date === c.date && x.kind === c.kind && x.ratio === c.ratio)) state.corp.push(Object.assign({ id: uid() }, c)); });
    return res;
  }

  /* ---------------------------------------------------------------
     RÉÉVALUATION D'UN ACTIF (après validation d'un split, fusion d'ISIN, sortie, nouvelle référence…)
     Les positions calculées par l'import (derived) sont RECALCULÉES depuis les transactions validées ; une position saisie ou modifiée à la main
     (derived absent ou manual) n'est jamais touchée. Les identifiants sont conservés : l'historique reste relié.
     --------------------------------------------------------------- */
  function reevaluate(state, id, deps) {
    const h = (state.holdings || []).find((x) => x.id === id), a = (state.archive || []).find((x) => x.id === id), inst = h || a;
    const out = { id, changed: false, to: null };
    if (!inst) return out;
    const key = holdingIsin(inst) ? canon(state.isinAlias, holdingIsin(inst)) : 'N:' + norm(inst.name);
    const { entries, cur } = entriesFor(state, inst), led = run(entries), ref = referenceOf(state, inst.account), v = verdict(led, key, ref);
    out.led = led; out.verdict = v;
    if (h) {
      if (h.derived !== true || h.manual) return out;
      if (v.code === 'open') {
        if (!qtyEq(h.quantity, led.qty) || (led.pru != null && !(Math.abs((h.avgCost || 0) - led.pru) < 1e-4))) { h.quantity = led.qty; if (led.pru != null) { h.avgCost = r4(led.pru); h.costCurrency = cur; } out.changed = true; }
      } else {
        const arch = { id: h.id, ticker: h.ticker, displayTicker: h.displayTicker, isin: h.isin, name: h.name, currency: h.currency, account: h.account, source: h.source || 'degiro', closedAt: led.last, firstAt: led.first, hist: h.hist || null, splits: h.splits, logo: h.logo || null, marketAt: h.hist ? deps.today : undefined,
          check: v.code === 'closed' ? undefined : { code: v.code, msg: v.msg } };
        state.holdings = state.holdings.filter((x) => x.id !== h.id); state.archive.push(arch); out.changed = true; out.to = 'archive';
      }
    } else {
      if (v.code === 'open') {
        const nh = newHoldingFrom({ isin: a.isin, name: a.name, acctCur: cur, currency: a.currency }, led, a.id, a.account);
        Object.assign(nh, { logo: a.logo || null, hist: a.hist, splits: a.splits, ticker: a.ticker || nh.ticker, displayTicker: a.displayTicker || nh.displayTicker, currency: a.currency || nh.currency });
        state.archive = state.archive.filter((x) => x.id !== a.id); state.holdings.push(nh); out.changed = true; out.to = 'holding';
      } else {
        const chk = v.code === 'closed' ? undefined : { code: v.code, msg: v.msg };
        if (JSON.stringify(a.check || null) !== JSON.stringify(chk || null)) { if (chk) a.check = chk; else delete a.check; out.changed = true; }
        a.closedAt = led.last; a.firstAt = led.first;
      }
    }
    return out;
  }

  /* Opération sur titres validée par l'utilisateur : enregistrée explicitement, puis l'actif est réévalué. */
  function addCorp(state, c, deps) {
    state.corp = state.corp || [];
    if (state.corp.some((x) => x.isin === c.isin && x.date === c.date && x.kind === c.kind && x.ratio === c.ratio)) return { added: false };
    state.corp.push(Object.assign({ id: deps.uid(), validated: true, at: deps.today }, c));
    const ids = (state.holdings || []).concat(state.archive || []).filter((x) => canon(state.isinAlias, holdingIsin(x)) === canon(state.isinAlias, c.isin)).map((x) => x.id);
    return { added: true, results: ids.map((id) => reevaluate(state, id, deps)) };
  }
  /* Changement d'ISIN / fusion : les transactions de « from » rejoignent « to » ; les imports futurs rattachent l'ancien ISIN au nouveau. */
  function mergeInstruments(state, fromId, toId, deps) {
    const from = (state.holdings || []).concat(state.archive || []).find((x) => x.id === fromId), to = (state.holdings || []).concat(state.archive || []).find((x) => x.id === toId);
    if (!from || !to || from.id === to.id) return { ok: false, error: 'Actifs invalides.' };
    if ((state.holdings || []).includes(from) && (from.derived !== true || from.manual)) return { ok: false, error: 'Cette position a été saisie ou modifiée à la main : elle n\'est pas fusionnée automatiquement.' };
    const fi = holdingIsin(from), ti = holdingIsin(to);
    if (!fi || !ti) return { ok: false, error: 'Les deux actifs doivent avoir un ISIN.' };
    state.isinAlias = state.isinAlias || {}; state.isinAlias[fi] = ti;
    (state.transactions || []).forEach((t) => { if (t.holdingId === from.id) { t.holdingId = to.id; t.ticker = to.displayTicker || to.ticker; t.mergedFrom = fi; } });
    (state.corp || []).forEach((c) => { if (c.isin === fi) c.isin = ti; });
    state.holdings = (state.holdings || []).filter((x) => x.id !== from.id); state.archive = (state.archive || []).filter((x) => x.id !== from.id);
    return { ok: true, result: reevaluate(state, to.id, deps) };
  }
  /* Position calculée → archive (sans rien supprimer) : uniquement pour une position issue de l'import. */
  function demote(state, id, code, msg, deps) {
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return { ok: false };
    if (h.derived !== true) return { ok: false, error: 'Cette position a été saisie à la main : elle n\'est pas archivée automatiquement.' };
    const led = run(entriesFor(state, h).entries);
    state.holdings = state.holdings.filter((x) => x.id !== h.id);
    state.archive.push({ id: h.id, ticker: h.ticker, displayTicker: h.displayTicker, isin: h.isin, name: h.name, currency: h.currency, account: h.account, source: h.source || 'degiro', closedAt: led.last, firstAt: led.first, hist: h.hist || null, splits: h.splits, logo: h.logo || null, marketAt: h.hist ? deps.today : undefined, check: code ? { code, msg } : undefined, userArchived: true });
    return { ok: true };
  }
  /* Position retirée du portefeuille actuel SANS rien perdre : elle passe dans « Clôturées » avec ses opérations et ses versements.
     Sans historique d'achats, une opération d'ouverture reprend la quantité et le PRU saisis (jamais inventés : seulement s'ils sont connus). */
  function archiveKept(state, id, deps) {
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return { ok: false };
    const hasTx = (state.transactions || []).some((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    if (!hasTx && Number(h.quantity) > 0 && Number(h.avgCost) > 0) {
      const cur = h.costCurrency || h.currency || 'EUR', added = h.addedAt ? String(h.addedAt).slice(0, 10) : deps.today;
      state.transactions.push({ id: deps.uid(), holdingId: h.id, date: added, time: '', type: 'buy', qty: Number(h.quantity), price: Number(h.avgCost), fees: 0, currency: cur, amountAcct: r2(Number(h.quantity) * Number(h.avgCost)), acctCur: cur, source: 'manual', opening: true, approx: true, ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' });
    }
    const led = run(entriesFor(state, h).entries);
    state.holdings = state.holdings.filter((x) => x.id !== h.id); state.archive = state.archive || [];
    state.archive.push({ id: h.id, ticker: h.ticker, displayTicker: h.displayTicker, isin: h.isin, name: h.name, currency: h.currency, account: h.account, source: h.source || 'manual', closedAt: led.last || deps.today, firstAt: led.first, hist: h.hist || null, splits: h.splits, logo: h.logo || null, marketAt: h.hist ? deps.today : undefined, userArchived: true, removedAt: deps.today, listing: h.listing, delistedAt: h.delistedAt });
    return { ok: true };
  }
  /* Positions « réapparues » : à ne JAMAIS corriger automatiquement (c'est l'utilisateur qui décide).
       - « both » : le même identifiant figure à la fois dans les positions détenues ET dans les clôturées (copie revenue d'un autre appareil) ;
       - « sold » : d'après les transactions, la position est entièrement vendue (quantité 0) alors qu'elle figure encore parmi les positions détenues. */
  function reappeared(state) {
    const arch = new Set((state.archive || []).map((x) => x.id)), out = [];
    (state.holdings || []).forEach((h) => {
      const name = h.name || h.displayTicker || h.ticker || '?';
      if (arch.has(h.id)) { out.push({ id: h.id, name, code: 'both' }); return; }
      const { entries } = entriesFor(state, h); if (!entries.length) return;
      const led = run(entries);
      if (entries.some((e) => e.type === 'sell') && !led.negative && led.qty <= EPS && Number(h.quantity) > EPS) out.push({ id: h.id, name, code: 'sold', closedAt: led.last, qty: Number(h.quantity) });
    });
    return out;
  }
  /* Remet une position réapparue parmi les clôturées. Ne supprime AUCUNE transaction ni versement et n'en ajoute aucune (pas de seconde vente) :
     si une fiche clôturée existe déjà, la copie « détenue » est simplement retirée ; sinon la position est archivée avec son historique. */
  function closeReappeared(state, id, deps) {
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return { ok: false, error: 'Position introuvable.' };
    if ((state.archive || []).some((x) => x.id === id)) { state.holdings = state.holdings.filter((x) => x.id !== id); return { ok: true, kept: 'archive' }; }
    return archiveKept(state, id, deps);
  }

  /* Liquidation d'une position clôturée dont la vente n'a pas été enregistrée (société radiée, liquidée) : enregistre la vente des titres restants
     au produit total indiqué (0 = sans valeur → moins-value égale au coût). Décision de l'utilisateur, jamais automatique. */
  function liquidateArchived(state, id, o, deps) {
    const err = (error) => ({ ok: false, error });
    const a = (state.archive || []).find((x) => x.id === id); if (!a) return err('Position introuvable.');
    const { entries, cur } = entriesFor(state, a), led = run(entries);
    if (!(led.qty > EPS)) return err('Aucun titre restant à liquider selon l\'historique des opérations.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date || '')) || o.date > deps.today) return err('Date invalide (vide ou dans le futur).');
    if (led.last && o.date < led.last) return err('La date ne peut pas précéder la dernière opération (' + led.last + ').');
    const proceeds = Number(o.proceeds); if (!(proceeds >= 0)) return err('Produit invalide (0 si la société est sans valeur).');
    const qty = r8(led.qty);
    state.transactions.push({ id: deps.uid(), holdingId: a.id, date: o.date, time: '', type: 'sell', qty, price: r8(proceeds / qty), fees: 0, currency: cur, amountAcct: r2(proceeds), acctCur: cur, source: 'manual', liquidation: true, ticker: a.displayTicker || a.ticker, name: a.name || '', isin: a.isin || '' });
    a.closedAt = o.date; a.userArchived = true;
    const row = run(entriesFor(state, a).entries).rows.filter((r) => r.type === 'sell').pop();
    return { ok: true, realized: row ? row.realized : null, cur, qty };
  }
  /* Vente (partielle) ou clôture d'une position, enregistrée par l'utilisateur : prix de vente, quantité, frais, date.
     Crée une opération de vente (le résultat réalisé, la quantité restante, l'historique de valeur et les flux du portefeuille en découlent) ; le PRU des titres restants
     ne change pas. Position saisie sans historique d'achats : une opération « d'ouverture » reprend la quantité détenue au PRU saisi (date d'achat facultative ; à défaut la
     date d'ajout dans l'application : le suivi démarre là, rien n'est inventé au-delà). Vente totale → la position quitte le portefeuille actuel (archive « clôturées »). */
  function recordSale(state, id, sale, deps) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    const qBefore = Number(h.quantity) || 0, q = Number(sale.qty), price = Number(sale.price), fees = Number(sale.fees) || 0, tol = 1e-6 * Math.max(1, qBefore);
    if (!(q > 0)) return err('Quantité vendue invalide.'); if (q - qBefore > tol) return err('La quantité vendue (' + q + ') dépasse la quantité détenue (' + qBefore + ').');
    if (!(price > 0 || (sale.worthless && price === 0))) return err('Indiquez le prix de vente par titre (ou cochez « titres sans valeur »).'); if (fees < 0) return err('Frais invalides.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(sale.date || '')) || sale.date > deps.today) return err('Date de vente invalide (vide ou dans le futur).');
    const cur = h.currency || 'EUR', costCur = h.costCurrency || cur, warnings = [];
    const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    const ids = { ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' };
    let opening = null;
    if (!txs.length) {
      const pru = Number(sale.pru != null && sale.pru !== '' ? sale.pru : h.avgCost);
      if (!(pru > 0)) return err('Prix de revient inconnu : indiquez-le pour calculer le résultat réalisé.');
      const added = h.addedAt ? String(h.addedAt).slice(0, 10) : '', od = sale.buyDate && sale.buyDate <= sale.date ? sale.buyDate : (added && added < sale.date ? added : sale.date);
      opening = Object.assign({ id: deps.uid(), holdingId: h.id, date: od, time: '', type: 'buy', qty: qBefore, price: pru, fees: 0, currency: costCur, amountAcct: r2(qBefore * pru), acctCur: costCur, source: 'manual', opening: true, approx: !sale.buyDate }, ids);
    } else {
      const led = run(entriesFor(state, h).entries);
      if (Math.abs(led.qty - qBefore) > tol) warnings.push('L\'historique d\'opérations de cette position (' + led.qty + ' titre(s)) ne correspond pas à la quantité enregistrée (' + qBefore + ') : à contrôler dans « Contrôle de l\'historique ».');
    }
    let amountAcct, acctCur;
    if (costCur === cur) { amountAcct = r2(q * price - fees); acctCur = cur; }
    else if (Number(sale.proceedsCost) > 0) { amountAcct = r2(Number(sale.proceedsCost)); acctCur = costCur; }
    else warnings.push('Le prix de vente est en ' + cur + ' et le prix de revient en ' + costCur + ' : sans le produit net en ' + costCur + ', le résultat réalisé n\'est pas calculable.');
    const sell = Object.assign({ id: deps.uid(), holdingId: h.id, date: sale.date, time: '', type: 'sell', qty: q, price, fees, currency: cur, amountAcct, acctCur, source: 'manual' }, ids);
    if (opening) state.transactions.push(opening); state.transactions.push(sell);
    const remaining = r8(qBefore - q); let closed = false, inst = h;
    if (remaining <= 1e-8) {
      closed = true; state.holdings = state.holdings.filter((x) => x.id !== h.id); state.archive = state.archive || [];
      inst = { id: h.id, ticker: h.ticker, displayTicker: h.displayTicker, isin: h.isin, name: h.name, currency: h.currency, account: h.account, source: h.source || 'manual', closedAt: sale.date, hist: h.hist || null, splits: h.splits, logo: h.logo || null, marketAt: h.hist ? deps.today : undefined, userClosed: true, exitPrice: price };
      state.archive.push(inst);
    } else h.quantity = remaining;
    const led2 = run(entriesFor(state, inst).entries), row = led2.rows.filter((r) => r.type === 'sell').pop();
    return { ok: true, id: sell.id, closed, remaining: closed ? 0 : remaining, realized: row ? row.realized : null, realizedPct: row ? row.realizedPct : null, cur: costCur, warnings, openingAdded: !!opening };
  }

  /* ---------------------------------------------------------------
     ACHATS SAISIS À LA MAIN (plusieurs achats pour une même action : date + nombre d'actions, prix et frais facultatifs)
     Ils alimentent le grand livre : quantité détenue à chaque date (dividendes réellement éligibles), coût et performance. addPurchase (achat DÉJÀ compté, complète l'historique)
     ne modifie PAS la quantité ni le prix de revient de la position : un écart est signalé, pas corrigé. recordBuy (nouvel achat) les met à jour.
     --------------------------------------------------------------- */
  function purchaseSummary(state, h) {
    const { entries, cur, txs } = entriesFor(state, h), led = run(entries), cq = Number(h.quantity) || 0;
    const rows = txs.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((t) => ({ id: t.id, date: t.date, type: t.corp ? (t.type === 'buy' ? 'grant' : 'retire') : t.type, qty: Number(t.qty), price: t.price == null || t.price === '' ? null : Number(t.price), fees: Number(t.fees || 0), cur: t.currency || null, source: t.source || 'manual', opening: !!t.opening, manual: (t.source || 'manual') === 'manual' || !!t.opening }));
    const buys = rows.filter((r) => r.type === 'buy'), withPrice = buys.filter((r) => r.price > 0);
    const buyCurs = Array.from(new Set(buys.map((r) => r.cur || ''))), pruCur = buyCurs.length === 1 && buyCurs[0] ? buyCurs[0] : null, pruCalc = withPrice.length === buys.length && buys.length && buyCurs.length === 1 ? buys.reduce((a, r) => a + r.qty * r.price + r.fees, 0) / buys.reduce((a, r) => a + r.qty, 0) : null;
    const diff = r8(cq - led.qty);
    return { rows, ledgerQty: led.qty, holdingQty: cq, diff, consistent: Math.abs(diff) <= 1e-6 * Math.max(1, cq) && !led.negative, negative: led.negative, pruCalc, pruCur, costKnown: led.costUnknown === 0, cur };
  }
  function addPurchase(state, id, p, deps) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    const qty = Number(p.qty), price = p.price == null || p.price === '' ? null : Number(p.price), fees = Number(p.fees) || 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) || p.date > deps.today) return err('Date d\'achat invalide (vide ou dans le futur).');
    if (!(qty > 0)) return err('Indiquez le nombre d\'actions achetées.'); if (price !== null && !(price > 0)) return err('Prix par action invalide (laissez vide si inconnu).'); if (fees < 0) return err('Frais invalides.');
    const cur = h.currency || 'EUR'; const tx = { id: deps.uid(), holdingId: h.id, date: p.date, time: '', type: 'buy', qty, price, fees, currency: cur, amountAcct: price === null ? null : r2(qty * price + fees), acctCur: cur, source: 'manual', nomSince: /^\d{4}-\d{2}-\d{2}$/.test(String(p.nomSince || '')) ? p.nomSince : undefined, ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' };
    state.transactions = state.transactions || []; state.transactions.push(tx); return { ok: true, id: tx.id };
  }
  /* NOUVEL ACHAT d'une position détenue (fiche de l'action › Achats › « Nouvel achat ») : l'opération est enregistrée ET la position est mise à jour à la source :
       quantité = quantité détenue + quantité achetée ;
       PRU = (quantité détenue × PRU actuel + montant de l'achat, frais compris) / nouvelle quantité  (moyenne pondérée, même règle que le grand livre).
     Sans historique d'opérations, la quantité détenue au PRU saisi est d'abord inscrite comme opération d'ouverture (comme pour une vente), pour que le grand livre
     reste cohérent avec la quantité enregistrée. Prix de revient en devise différente de la cotation : le montant payé dans la devise du PRU est demandé (jamais de taux inventé).
     L'opération porte p.stored = { qty, cost } : sa suppression défait la mise à jour. Mode « history » : achat DÉJÀ compté dans la quantité détenue (complète l'historique), rien n'est modifié. */
  function recordBuy(state, id, p, deps) {
    if (p && p.mode === 'history') return addPurchase(state, id, p, deps);
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    const qty = Number(p.qty), price = Number(p.price), fees = Number(p.fees) || 0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) || p.date > deps.today) return err('Date d\'achat invalide (vide ou dans le futur).');
    if (!(qty > 0)) return err('Indiquez le nombre d\'actions achetées.'); if (!(price > 0)) return err('Indiquez le prix par action : il sert à recalculer le prix de revient.'); if (fees < 0) return err('Frais invalides.');
    const cur = h.currency || 'EUR', costCur = h.costCurrency || cur, warnings = [];
    let amount;                                                         // coût de l'achat dans la devise du prix de revient, frais compris
    if (costCur === cur) amount = qty * price + fees;
    else if (Number(p.amountCost) > 0) amount = Number(p.amountCost);
    else return err('Le prix de revient de cette position est en ' + costCur + ' et le cours en ' + cur + ' : indiquez le montant total payé en ' + costCur + ' (frais compris).');
    const qBefore = Number(h.quantity) || 0, avgBefore = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
    const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    const ids = { ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' };
    let opening = null;
    if (!txs.length && qBefore > EPS) {
      const added = h.addedAt ? String(h.addedAt).slice(0, 10) : '', od = added && added < p.date ? added : p.date;
      opening = Object.assign({ id: deps.uid(), holdingId: h.id, date: od, time: '', type: 'buy', qty: qBefore, price: avgBefore, fees: 0, currency: costCur, amountAcct: avgBefore === null ? null : r2(qBefore * avgBefore), acctCur: costCur, source: 'manual', opening: true, approx: true }, ids);
      if (avgBefore === null) warnings.push('Prix de revient actuel inconnu : la quantité est mise à jour, le prix de revient reste à renseigner.');
    } else if (txs.length) {
      const led = run(entriesFor(state, h).entries);
      if (Math.abs(led.qty - qBefore) > 1e-6 * Math.max(1, qBefore)) warnings.push('L\'historique d\'opérations (' + led.qty + ' titre(s)) ne correspondait pas déjà à la quantité enregistrée (' + qBefore + ') : à contrôler dans « Contrôle de l\'historique ».');
    }
    const qAfter = r8(qBefore + qty);
    let avgAfter = null;
    if (qBefore <= EPS) avgAfter = amount / qAfter; else if (avgBefore !== null) avgAfter = (qBefore * avgBefore + amount) / qAfter;
    if (avgAfter !== null) avgAfter = Math.round(avgAfter * 1e6) / 1e6;
    const tx = Object.assign({ id: deps.uid(), holdingId: h.id, date: p.date, time: '', type: 'buy', qty, price, fees, currency: cur, amountAcct: r2(amount), acctCur: costCur, source: 'manual', stored: { qty, cost: r2(amount) }, nomSince: /^\d{4}-\d{2}-\d{2}$/.test(String(p.nomSince || '')) ? p.nomSince : undefined }, ids);
    state.transactions = state.transactions || []; if (opening) state.transactions.push(opening); state.transactions.push(tx);
    h.quantity = qAfter; if (avgAfter !== null) h.avgCost = avgAfter;
    return { ok: true, id: tx.id, qBefore, qAfter, avgBefore, avgAfter, cur: costCur, warnings, openingAdded: !!opening };
  }
  /* ACTIONS GRATUITES REÇUES (attribution d'actions gratuites, ex. Air Liquide 1 pour 10) : livraison sans montant. L'opération est enregistrée (type « livraison gratuite »,
     coût nul) ET la position est mise à jour : quantité + actions reçues, prix de revient = coût total inchangé / nouvelle quantité (le PRU baisse, l'investi ne bouge pas).
     Sans historique d'opérations, la quantité détenue au PRU saisi est d'abord inscrite comme opération d'ouverture (comme pour un achat). Supprimable : défait la mise à jour. */
  function recordFreeShares(state, id, p, deps) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    const qty = Number(p.qty);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(p.date || '')) || p.date > deps.today) return err('Date d\'attribution invalide (vide ou dans le futur).');
    if (!(qty > 0)) return err('Indiquez le nombre d\'actions gratuites reçues.');
    const cur = h.currency || 'EUR', costCur = h.costCurrency || cur, warnings = [];
    const qBefore = Number(h.quantity) || 0, avgBefore = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
    const txs = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell'));
    const ids = { ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' };
    let opening = null;
    if (!txs.length && qBefore > EPS) {
      const added = h.addedAt ? String(h.addedAt).slice(0, 10) : '', od = added && added < p.date ? added : p.date;
      opening = Object.assign({ id: deps.uid(), holdingId: h.id, date: od, time: '', type: 'buy', qty: qBefore, price: avgBefore, fees: 0, currency: costCur, amountAcct: avgBefore === null ? null : r2(qBefore * avgBefore), acctCur: costCur, source: 'manual', opening: true, approx: true }, ids);
      if (avgBefore === null) warnings.push('Prix de revient actuel inconnu : la quantité est mise à jour, le prix de revient reste à renseigner.');
    } else if (txs.length) {
      const led = run(entriesFor(state, h).entries);
      if (Math.abs(led.qty - qBefore) > 1e-6 * Math.max(1, qBefore)) warnings.push('L\'historique d\'opérations (' + led.qty + ' titre(s)) ne correspondait pas déjà à la quantité enregistrée (' + qBefore + ') : à contrôler dans « Contrôle de l\'historique ».');
    }
    const qAfter = r8(qBefore + qty), avgAfter = avgBefore === null ? null : Math.round((qBefore * avgBefore / qAfter) * 1e6) / 1e6;
    const tx = Object.assign({ id: deps.uid(), holdingId: h.id, date: p.date, time: '', type: 'buy', corp: true, freeShares: true, qty, price: null, fees: 0, currency: costCur, amountAcct: 0, acctCur: costCur, source: 'manual', stored: { qty, cost: 0 }, note: p.note || undefined }, ids);
    state.transactions = state.transactions || []; if (opening) state.transactions.push(opening); state.transactions.push(tx);
    h.quantity = qAfter; if (avgAfter !== null) h.avgCost = avgAfter;
    return { ok: true, id: tx.id, qBefore, qAfter, avgBefore, avgAfter, cur: costCur, warnings, openingAdded: !!opening };
  }
  /* ALIGNER LA POSITION SUR SES ACHATS (sur décision de l'utilisateur, depuis la fiche › Achats) : quand les achats saisis dépassent la quantité enregistrée (achat ajouté avant que
     « Nouvel achat » ne mette la position à jour), la quantité et le PRU enregistrés deviennent ceux du grand livre. Refusé si le grand livre est incohérent, si un coût manque
     ou si le PRU enregistré est dans une autre devise (aucun taux inventé). */
  function alignToLedger(state, id) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    const { entries, cur } = entriesFor(state, h), led = run(entries), qBefore = Number(h.quantity) || 0, avgBefore = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
    if (led.negative) return err('Les ventes dépassent les achats connus : corrigez d\'abord l\'historique.');
    if (led.qty <= EPS) return err('Les achats saisis ne laissent aucun titre en portefeuille.');
    if (led.costUnknown > 0 || led.pru == null) return err('Un prix d\'achat manque : le prix de revient ne peut pas être calculé.');
    if (cur !== (h.costCurrency || h.currency || 'EUR')) return err('Les achats sont en ' + cur + ' et le prix de revient enregistré en ' + (h.costCurrency || h.currency || 'EUR') + ' : pas de conversion inventée.');
    h.quantity = r8(led.qty); h.avgCost = Math.round(led.pru * 1e6) / 1e6;
    return { ok: true, qBefore, qAfter: h.quantity, avgBefore, avgAfter: h.avgCost, cur };
  }
  function removePurchase(state, txId) {
    const i = (state.transactions || []).findIndex((t) => t.id === txId); if (i < 0) return { ok: false, error: 'Opération introuvable.' };
    const t = state.transactions[i]; if ((t.source || 'manual') !== 'manual' && !t.opening) return { ok: false, error: 'Opération importée du courtier : elle ne se supprime pas ici.' };
    // achat enregistré comme « nouvel achat » : sa suppression défait la mise à jour de la quantité et du prix de revient
    if (t.stored && t.stored.qty > 0) {
      const h = (state.holdings || []).find((x) => x.id === t.holdingId);
      if (h) {
        const q = Number(h.quantity) || 0, avg = Number(h.avgCost) > 0 ? Number(h.avgCost) : null, qNew = r8(q - t.stored.qty);
        if (qNew < -1e-6) return { ok: false, error: 'La quantité actuelle (' + q + ') est inférieure à celle de cet achat (' + t.stored.qty + ') : supprimez-le après avoir corrigé la position.' };
        h.quantity = Math.max(0, qNew);
        if (avg !== null && qNew > EPS) h.avgCost = Math.round(Math.max(0, (q * avg - t.stored.cost) / qNew) * 1e6) / 1e6;
      }
    }
    state.transactions.splice(i, 1); return { ok: true, reverted: !!(t.stored && t.stored.qty > 0) };
  }

  /* Archive → position actuelle sur décision de l'utilisateur (quantité et PRU recalculés). */
  function promote(state, id, deps) {
    const a = (state.archive || []).find((x) => x.id === id); if (!a) return { ok: false };
    const { entries, cur } = entriesFor(state, a), led = run(entries);
    if (led.qty <= EPS) return { ok: false, error: 'La quantité calculée est nulle : rien à ajouter. Corrigez l\'historique d\'abord.' };
    const nh = newHoldingFrom({ isin: a.isin, name: a.name, acctCur: cur, currency: a.currency }, led, a.id, a.account);
    Object.assign(nh, { logo: a.logo || null, hist: a.hist, splits: a.splits, ticker: a.ticker || nh.ticker, displayTicker: a.displayTicker || nh.displayTicker, currency: a.currency || nh.currency, userPromoted: true });
    state.archive = state.archive.filter((x) => x.id !== a.id); state.holdings.push(nh);
    return { ok: true };
  }

  /* Relevé de portefeuille DEGIRO (positions réelles) : [{ isin, name, qty, cur }]. */
  function parsePositions(rows) {
    const h = findHeaderRow(rows); if (h < 0) return { positions: [], error: 'En-têtes non reconnus (attendus : produit, ISIN, quantité).' };
    const head = rows[h], c = {}; head.forEach((cell, i) => { const r = roleOf(cell); if (r && c[r] === undefined) c[r] = i; });
    if (c.isin === undefined || c.qty === undefined) return { positions: [], error: 'Colonnes ISIN et quantité introuvables.' };
    const body = rows.slice(h + 1), dec = inferDecimal([].concat.apply([], body.slice(0, 300).map((r) => [r[c.qty]])));
    const positions = [], skipped = [];
    body.forEach((r, i) => {
      const isin = String(r[c.isin] || '').trim().toUpperCase(), q = parseNumber(r[c.qty], dec), name = c.product !== undefined ? String(r[c.product] || '').trim() : '';
      if (!isISIN(isin)) { if (name) skipped.push(name); return; }
      if (isNaN(q)) { skipped.push(name || isin); return; }
      const ex = positions.find((p) => p.isin === isin); if (ex) ex.qty = r8(ex.qty + q); else positions.push({ isin, name, qty: r8(q), cur: c.currency !== undefined ? String(r[c.currency] || '').trim() : '' });
    });
    return { positions: positions.filter((p) => p.qty > 0), skipped };
  }

  /* ---------------------------------------------------------------
     DIAGNOSTIC : anomalies de l'historique enregistré. Chaque anomalie : actif, transactions, cause probable, action recommandée.
     Rien n'est corrigé ici : les corrections incertaines restent à la main de l'utilisateur.
     --------------------------------------------------------------- */
  function diagnose(state, o) {
    o = o || {}; const today = o.today || new Date().toISOString().slice(0, 10);
    const items = [], rows = [], alias = state.isinAlias || {};
    const insts = (state.holdings || []).map((h) => ({ h, kind: 'holding' })).concat((state.archive || []).map((h) => ({ h, kind: 'archive' })));
    const push = (it) => items.push(Object.assign({ level: 'warn', txIds: [], act: [] }, it));
    insts.forEach(({ h, kind }) => {
      const isin = holdingIsin(h), key = isin ? canon(alias, isin) : 'N:' + norm(h.name), ref = referenceOf(state, h.account);
      const { entries, cur, txs } = entriesFor(state, h);
      if (kind === 'holding' && !h.derived) {      // quantité saisie / importée à plat : une année lue comme un nombre (« 2026 ») ou un écart avec la position réelle ne se corrige jamais seul
        const q0 = Number(h.quantity) || 0, r0 = ref.mode === 'file' ? ref.map.get(key) : null, looksYear = Number.isInteger(q0) && q0 >= 1900 && q0 <= 2100;
        if (looksYear && !(r0 && qtyEq(r0.qty, q0))) push({ instId: h.id, isin, name: h.name || h.displayTicker || isin, level: 'error', code: 'qty_year', cause: 'Quantité ' + q0 + ' : ressemble à une année (une date a peut-être été lue comme un nombre lors d\'un import). Les valeurs, le poids et le rendement de cet actif sont faussés.',
          action: r0 ? 'Remplacer par la position réelle (' + r0.qty + ') ou corriger à la main.' : 'Corriger la quantité à la main (aucune position réelle de référence chargée).', act: r0 ? ['set_ref_qty', 'edit'] : ['edit'], refQty: r0 ? r0.qty : null });
        else if (r0 && ref.mode === 'file' && !txs.length && !qtyEq(r0.qty, q0)) push({ instId: h.id, isin, name: h.name || h.displayTicker || isin, level: 'warn', code: 'qty_vs_ref', cause: 'Quantité enregistrée ' + q0 + ' ≠ position réelle du relevé DEGIRO (' + r0.qty + ').',
          action: 'Remplacer par la position réelle ou corriger à la main : rien n\'est modifié sans votre accord.', act: ['set_ref_qty', 'edit'], refQty: r0.qty });
      }
      if (!txs.length && !(kind === 'holding' && h.derived)) {
        if (kind === 'holding') { const r = ref.map.get(key); rows.push({ id: h.id, isin, name: h.name || h.displayTicker, kind, app: Number(h.quantity) || 0, calc: null, ref: r ? r.qty : null, tx: 0, ok: null }); }
        return;
      }
      const led = run(entries), r = ref.map.get(key), base = { instId: h.id, isin, name: h.name || h.displayTicker || isin };
      const hq = kind === 'holding' ? Number(h.quantity) || 0 : 0;
      rows.push({ id: h.id, isin, name: base.name, kind, app: hq, calc: led.qty, ref: r ? r.qty : null, tx: txs.length, ok: led.negative ? false : (kind === 'holding' ? (qtyNear(led.qty, hq, state) && (!r || ref.mode !== 'file' || qtyNear(r.qty, led.qty, state))) : (led.qty <= EPS || !!h.check ? null : false)) });
      if (led.negative) {
        const t = txs.filter((x) => x.type === 'sell').map((x) => x.id);
        push(Object.assign({}, base, { level: 'error', code: 'negative', txIds: t, cause: 'Quantité calculée négative : les ventes dépassent les achats connus. Causes probables : split ou regroupement non présent dans le CSV, changement d\'ISIN (l\'achat est sous l\'ancien ISIN), historique incomplet.',
          action: 'Rechercher un split (Yahoo), fusionner avec l\'ancien ou le nouvel ISIN, ou marquer une sortie hors transaction.', act: ['search_split', 'manual_split', 'alias', 'removal'] }));
      }
      if (kind === 'holding') {
        if (h.derived && led.qty <= EPS && !led.negative) push(Object.assign({}, base, { code: 'zero_held', cause: 'Quantité calculée nulle (position entièrement vendue) mais l\'actif figure encore dans le portefeuille actuel.', action: 'Archiver : la position quitte le portefeuille actuel, ses opérations restent dans l\'historique.', act: ['archive'] }));
        if (ref.map.size && isin && !r && h.derived) push(Object.assign({}, base, { level: 'error', code: 'not_in_ref', cause: 'Position calculée à partir de l\'historique, absente de vos positions réelles. Causes probables : ancienne position (changement d\'ISIN, fusion, radiation), vente ou split non visibles dans le CSV.',
          action: 'Archiver cette position (rien n\'est supprimé), ou la fusionner avec l\'ISIN actuel.', act: ['archive', 'alias', 'removal'] }));
        if (r && !led.negative && led.qty > EPS && !qtyNear(led.qty, r.qty, state)) push(Object.assign({}, base, { level: 'error', code: 'qty_ref', txIds: txs.map((x) => x.id), cause: 'Quantité calculée ' + led.qty + ' ≠ position réelle ' + r.qty + '. Cause probable : split ou regroupement absent du CSV (ou transaction manquante).',
          action: 'Rechercher un split (Yahoo) ; sinon vérifier les transactions de cet actif.', act: ['search_split', 'manual_split'] }));
        else if (hq > 0 && led.qty > EPS && !qtyNear(led.qty, hq, state) && !led.negative && (!r || !qtyNear(r.qty, led.qty, state)) && h.derived && !h.manual) push(Object.assign({}, base, { code: 'qty_app', cause: 'Quantité enregistrée ' + hq + ' ≠ quantité recalculée ' + led.qty + '.', action: 'Recalculer la position à partir des transactions.', act: ['recompute'] }));
        const pr = Number(h.avgCost) > 0 ? Number(h.avgCost) : null;
        if (pr != null && led.pru != null && qtyNear(led.qty, hq, state) && (h.costCurrency || h.currency || 'EUR') === cur && !pruNear(pr, led.pru, state)) push(Object.assign({}, base, { code: 'pru_diff', cause: 'PRU enregistré ' + pr.toFixed(2) + ' ≠ PRU recalculé ' + led.pru.toFixed(2) + ' ' + cur + (h.derived ? '' : ' (PRU saisi à la main : conservé)') + '.',
          action: h.derived && !h.manual ? 'Recalculer la position à partir des transactions.' : 'Aucune : le PRU saisi est protégé ; aligner seulement si vous le souhaitez.', act: h.derived && !h.manual ? ['recompute'] : [] }));
      } else if (h.check && verdict(led, key, ref).code === 'open') {
        push(Object.assign({}, base, { level: 'info', code: 'promote_ok', txIds: [], cause: 'Quantité calculée ' + led.qty + ' confirmée par vos positions réelles : cet actif peut rejoindre le portefeuille actuel.', action: 'Ajouter au portefeuille actuel (quantité et PRU calculés).', act: ['promote'] }));
      } else if (h.check) push(Object.assign({}, base, { level: 'warn', code: 'check_' + h.check.code, cause: h.check.msg, txIds: txs.map((x) => x.id), action: h.check.code === 'unreferenced' ? 'Fusionner avec l\'ISIN actuel s\'il s\'agit d\'un changement d\'ISIN, marquer une sortie (radiation, offre, échange), ou l\'ajouter au portefeuille si c\'est bien une position réelle.' : h.check.code === 'qty_mismatch' ? 'Rechercher un split (Yahoo) ou en saisir un ; sinon vérifier les transactions manquantes.' : 'Rechercher un split (Yahoo), fusionner avec l\'ancien ou le nouvel ISIN, ou marquer une sortie hors transaction.', act: h.check.code === 'unreferenced' ? ['promote', 'alias', 'removal'] : ['search_split', 'manual_split', 'alias', 'removal', 'promote'] }));
      // splits connus du marché, jamais appliqués sans validation
      const first = led.first;
      const zeroMoves = txs.filter((t) => t.corp).map((t) => t.date);
      const cands = (h.splits || []).filter((s) => first && s.date >= first && s.date <= today && !zeroMoves.some((d0) => Math.abs(Date.parse(d0) - Date.parse(s.date)) < 10 * 86400000) && !(state.corp || []).some((c) => c.isin === key && c.kind === 'split' && Math.abs(Date.parse(c.date) - Date.parse(s.date)) < 5 * 86400000));
      if (cands.length && (led.negative || (r && led.qty > EPS && !qtyNear(led.qty, r.qty, state)) || (kind === 'archive' && h.check))) {
        const sim = run(entries.concat(cands.map((s) => ({ date: s.date, time: '', type: 'split', qty: 0, ratio: s.ratio, amt: null }))));
        const coherent = !sim.negative && (r ? qtyNear(sim.qty, r.qty, state) : true);
        push(Object.assign({}, base, { level: coherent ? 'info' : 'warn', code: 'split_candidate', cause: 'Split(s) trouvé(s) dans les données de marché : ' + cands.map((s) => s.ratio + ' pour 1 le ' + s.date).join(' ; ') + '. Avec ce split la quantité calculée serait ' + sim.qty + (r ? ' (position réelle : ' + r.qty + ')' : '') + (coherent ? ' : cohérent.' : ' : toujours incohérent.'),
          action: coherent ? 'Valider le split pour recalculer la quantité et le PRU (le coût total reste inchangé).' : 'Vérifier avant d\'appliquer : le split seul ne suffit pas.', act: coherent ? ['apply_split'] : ['manual_split'], splits: cands, coherent }));
      }
      const bad = (state.transactions || []).filter((t) => t.holdingId === h.id && (t.type === 'buy' || t.type === 'sell') && (!t.date || t.amountAcct == null || (t.source === 'degiro' && !t.isin && !isin)));     // y compris celles SANS date : exclues du calcul, elles doivent être signalées (jamais en silence)
      if (bad.length) push(Object.assign({}, base, { code: 'tx_incomplete', txIds: bad.map((x) => x.id), cause: bad.length + ' transaction(s) sans date, sans montant ou sans ISIN : le PRU et la valorisation ne peuvent pas être calculés avec certitude.', action: 'Saisir la date, le montant ou l\'ISIN manquant à la main (rien n\'est deviné), supprimer ces opérations si elles sont erronées, ou ignorer l\'anomalie.', act: ['fix_tx', 'del_tx'] }));
      const wn = txs.filter((t) => t.warn && t.warn.length);
      if (wn.length) push(Object.assign({}, base, { level: 'info', code: 'tx_warn', txIds: wn.map((x) => x.id), cause: wn.length + ' transaction(s) importée(s) avec alerte : ' + Array.from(new Set([].concat.apply([], wn.map((x) => x.warn)))).slice(0, 3).join(' ; ') + '.', action: 'Contrôler ces lignes dans le CSV d\'origine.' }));
      if (led.cycles > 1) push(Object.assign({}, base, { level: 'info', code: 'cycles', cause: 'Position clôturée puis rachetée : ' + led.cycles + ' cycles distincts, le PRU actuel ne reprend que le dernier cycle.', action: 'Aucune.' }));
    });
    findSplitPairs(state).forEach((p) => {
      const x = insts.find(({ h }) => h.id === p.instId); if (!x) return; const h = x.h, lbl = p.ratio >= 1 ? p.ratio + ' pour 1' : '1 pour ' + r8(1 / p.ratio);
      push({ instId: p.instId, isin: p.isin, name: h.name || h.displayTicker || p.isin, level: 'warn', code: 'split_pair', txIds: [p.buyId, p.sellId], pair: p,
        cause: 'Le ' + p.date + ' : un achat et une vente de même montant, la vente portant sur tous les titres détenus. C\'est un split ' + lbl + ' que le courtier écrit comme un achat et une vente : lu tel quel, il crée un faux résultat réalisé et un prix de revient faux.',
        action: 'Traiter comme un split : le coût total reste inchangé (le PRU est divisé par ' + p.ratio + '), les deux opérations restent dans l\'historique. Une position saisie à la main n\'est pas modifiée.', act: ['apply_split_pair'] });
    });
    findDuplicatePayments(state).forEach((p) => {
      const x = insts.find(({ h }) => h.id === p.holdingId); if (!x) return; const h = x.h, f = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
      push({ instId: p.holdingId, isin: holdingIsin(h), name: h.name || h.displayTicker || holdingIsin(h), level: 'warn', code: 'div_duplicate', txIds: [], payIds: [p.drop], pay: p,
        cause: 'Dividende du ' + p.date + ' enregistré deux fois : ' + f(p.brokerGross) + ' € (import du courtier) et ' + f(p.manualGross) + ' € (saisie à la main). Ils comptent tous les deux dans vos dividendes perçus.',
        action: 'Fusionner : le versement du courtier est conservé' + (p.manualGross > p.brokerGross + 0.011 ? ' avec le brut (' + f(p.manualGross) + ' €), la retenue et le net (' + f(p.brokerGross) + ' € perçus) déduits de la saisie' : '') + ' ; la saisie à la main est supprimée.', act: ['merge_div_dupes'] });
    });
    // opérations enregistrées deux fois par deux voies d'import
    const dupGroups = {}; findDuplicateTx(state).forEach((p) => { (dupGroups[p.instId] = dupGroups[p.instId] || []).push(p); });
    Object.keys(dupGroups).forEach((id) => {
      const x = insts.find(({ h }) => h.id === id); if (!x) return; const h = x.h;
      push({ instId: id, isin: holdingIsin(h), name: h.name || h.displayTicker || holdingIsin(h), level: 'warn', code: 'tx_duplicate', txIds: dupGroups[id].map((p) => p.drop),
        cause: dupGroups[id].length + ' opération(s) enregistrée(s) deux fois (importées par deux voies : l\'import DEGIRO et l\'export du courtier) : même date, même quantité, même prix.',
        action: 'Supprimer les doublons : l\'opération portant l\'identifiant du courtier est conservée ; la quantité enregistrée est corrigée si elle comptait les doublons.', act: ['remove_dupes'] });
    });
    // opérations sur titres repérées dans le CSV (jamais appliquées sans validation)
    const impo = (state.imports || []).slice(-1)[0];
    ((impo && impo.report && impo.report.corp) || []).forEach((c) => {
      if (Array.isArray(c) || typeof c !== 'object' || (c.zero && (state.transactions || []).some((t) => t.corp && t.date === c.date))) return;
      const key = c.isin ? canon(alias, c.isin) : null, inst = key ? insts.find(({ h }) => canon(alias, holdingIsin(h)) === key) : null;
      if ((state.corp || []).some((x) => x.isin === key && Math.abs(Date.parse(x.date) - Date.parse(c.date)) < 5 * 86400000)) return;
      push({ level: 'warn', code: 'csv_corp', instId: inst ? inst.h.id : null, isin: c.isin || '', name: c.name || (inst && inst.h.name) || c.isin || '—', cause: 'Opération sur titres détectée dans le CSV le ' + c.date + ' : ' + c.desc + '. Elle n\'a pas été importée comme achat ou vente.',
        action: c.ratio && c.isin ? 'Valider le split ×' + c.ratio + ' si c\'en est un ; sinon saisir la nature de l\'opération.' : 'Déterminer la nature de l\'opération (split, échange, livraison gratuite) et la saisir.', act: inst ? (c.ratio && c.isin ? ['apply_split', 'manual_split'] : ['manual_split', 'alias', 'removal']) : [], splits: c.ratio && c.isin ? [{ date: c.date, ratio: c.ratio }] : undefined });
    });
    // positions réelles absentes de l'application
    const refs = referenceOf(state, o.account);
    if (refs.mode === 'file') refs.map.forEach((p, isin) => { if (!insts.some(({ h }) => canon(alias, holdingIsin(h)) === isin && (h.kind !== 'archive'))) push({ level: 'warn', code: 'ref_missing', isin, name: p.name, instId: null, cause: 'Position réelle (' + p.qty + ') absente de l\'application.', action: 'Importer l\'historique ou ajouter la position (Mon portefeuille → Importer un relevé).' }); });
    const order = { error: 0, warn: 1, info: 2 };
    items.sort((a, b) => order[a.level] - order[b.level] || String(a.name).localeCompare(String(b.name)));
    // anomalies ignorées par l'utilisateur : signature = code + actif + empreinte de la cause (si les chiffres changent, l'anomalie réapparaît)
    const hash = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
    items.forEach((it) => { it.sig = it.code + '|' + (it.isin || it.instId || norm(it.name)) + '|' + hash(String(it.cause || '')); });
    const ign = state.ignored || {}, ignored = items.filter((it) => ign[it.sig]).map((it) => Object.assign({}, it, { ignoredAt: ign[it.sig].at || null })), kept = items.filter((it) => !ign[it.sig]);
    items.length = 0; kept.forEach((it) => items.push(it));
    const imp = (state.imports || []).slice(-1)[0] || null;
    return { items, ignored, rows, reference: { mode: refs.mode, count: refs.map.size, at: refs.at || null }, lastImport: imp ? { at: imp.at, name: imp.name, report: imp.report } : null,
      counts: { error: items.filter((i) => i.level === 'error').length, warn: items.filter((i) => i.level === 'warn').length, info: items.filter((i) => i.level === 'info').length,
        negative: rows.filter((r) => r.calc !== null && r.calc < -EPS).length, zeroHeld: items.filter((i) => i.code === 'zero_held').length } };
  }

  /* Dividendes du relevé de compte → versements : brut (ligne « Dividende »), retenue (ligne « Impôt sur dividende » du même titre et du même jour), net = brut − retenue.
     Aucune retenue n'est inventée : sans ligne d'impôt, le net reste inconnu (null). */
  function groupDividends(divs) {
    const m = new Map();
    (divs || []).forEach((d) => {
      const k = (d.isin || norm(d.name)) + '|' + d.date + '|' + d.cur;
      const g = m.get(k) || { isin: d.isin, name: d.name, date: d.date, cur: d.cur, gross: 0, tax: 0, hasTax: false, pos: [], neg: [], taxes: [], lines: [] };
      if (d.kind === 'dividend') { g.gross += d.amount; (d.amount >= 0 ? g.pos : g.neg).push(Math.abs(d.amount)); } else { g.tax += Math.abs(d.amount); g.hasTax = true; g.taxes.push(Math.abs(d.amount)); }
      g.lines.push(d.line); m.set(k, g);
    });
    // plusieurs lignes « Dividende » identiques le même jour (deux versements légitimes de même montant) : elles restent des versements distincts (parts), sauf annulation / correction ambiguë
    const parts = (g) => {
      const pos = g.pos.map((x) => Math.round(x * 100)), neg = g.neg.map((x) => Math.round(x * 100));
      for (const n of neg) { const i = pos.indexOf(n); if (i < 0) return 1; pos.splice(i, 1); }
      const tx = g.taxes.map((x) => Math.round(x * 100));
      if (pos.length > 1 && pos.every((x) => x === pos[0]) && (!tx.length || (tx.length === pos.length && tx.every((x) => x === tx[0])))) return pos.length;
      return 1;
    };
    return Array.from(m.values()).filter((g) => g.gross > 0).map((g) => ({ isin: g.isin, name: g.name, date: g.date, cur: g.cur, gross: r2(g.gross), tax: g.hasTax ? r2(g.tax) : null, net: g.hasTax ? r2(g.gross - g.tax) : null, parts: parts(g), lines: g.lines }));
  }

  /* Versements du relevé du courtier → éléments normalisés pour Dividends.reconcile (source RÉELLE).
     - rattachement à la position du MÊME compte par ISIN (alias compris), sinon par nom ; un titre absent de ce compte (société non détenue) reçoit une position archivée « relevé seul » (opt.createMissing) ;
     - les comptes restent indépendants : une position d'un autre compte n'est jamais utilisée quand le compte est connu (opt.account) ;
     - l'identifiant stable est posé par Dividends.stableIds ; legacyStatementId reproduit l'ancien identifiant pour ne jamais dupliquer un versement déjà importé.
     Pure : l'appelant applique (stubs, puis Dividends.reconcile / applyReconcile). opt : { createMissing, account, file, broker } */
  function legacyStatementId(holdingId, date, cur, gross) { return 'dgd:' + hash32([holdingId, date, cur, gross].join('|'), 2166136261).toString(36); }
  function statementDividends(state, groups, uid, opt) {
    opt = opt || {}; const incoming = [], unmatched = [], stubs = [], stubBy = new Map(), alias = state.isinAlias || {};
    const insts = (state.holdings || []).concat(state.archive || []), scoped = opt.account ? insts.filter((x) => x.account === opt.account) : insts;
    const sorted = (groups || []).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    sorted.forEach((g) => {
      const key = g.isin ? canon(alias, g.isin) : null, nk = norm(g.name);
      let h = scoped.find((x) => key && canon(alias, holdingIsin(x)) === key) || scoped.find((x) => !key && g.name && norm(x.name) === nk) || stubBy.get(key || nk);
      if (!h) {
        if (!opt.createMissing || !(g.isin || g.name)) { unmatched.push(g); return; }
        h = { id: uid(), isin: g.isin || '', ticker: g.isin || '', displayTicker: '', name: g.name || g.isin, currency: g.cur, account: opt.account || null, source: 'degiro', closedAt: g.date, userClosed: true, statementOnly: true, hist: null };
        stubs.push(h); stubBy.set(key || nk, h);
      }
      const n = g.parts > 1 ? g.parts : 1;
      for (let i = 0; i < n; i++) incoming.push({ account: h.account || opt.account || '', holdingId: h.id, isin: key || '', name: h.name || g.name || '', ticker: h.displayTicker || h.ticker, payDate: g.date, currency: g.cur, gross: r2(g.gross / n), tax: g.tax == null ? null : r2(g.tax / n), net: g.net == null ? null : r2(g.net / n),
        qty: null, perShare: null, source: 'degiro', brokerId: null, origin: { broker: opt.broker || 'DEGIRO', file: opt.file || null, line: (g.lines || []).join(',') || null } });
    });
    return { incoming, unmatched, stubs };
  }

  /* Contrôle des versements : trouve ce qui fausse les totaux « reçus » SANS rien modifier (pure). Chaque anomalie est une proposition cochable :
     - orpheline : versement estimé dont la position n'existe plus → à supprimer ; versement réel (courtier / CSV / manuel) → rattaché à la position de la même société (ISIN, sinon nom) ou à une position archivée « relevé seul » ;
     - doublon : estimation / brouillon « auto » qui double un versement réel de la même société (même position, ou autre position de quantité voisine (±15 %, l'estimation utilise la quantité actuelle)) à ±25 jours (un détachement → paiement jusqu'à 75 j sur la même position) ;
     - brut Trade Republic : versement CSV Trade Republic (identifiant UUID) dont le « montant » a été lu comme un net alors que l'export donne le brut (brut = net + retenue → brut = montant). */
  function auditPayments(state) {
    const insts = (state.holdings || []).concat(state.archive || []), byId = new Map(insts.map((h) => [h.id, h])), alias = state.isinAlias || {};
    const sq = (s) => norm(s).replace(/ /g, ''), dayN = (d) => Date.parse(d) / 86400000, date = (p) => p.payDate || p.exDate || null;
    const pref = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
    const sameName = (a, b) => { if (!a || !b) return false; const s = a.length <= b.length ? a : b, l = a.length <= b.length ? b : a; return (s.length >= 6 && l.includes(s)) || (s.length >= 3 && l.startsWith(s)) || pref(a, b) >= 8; };
    const isinOf = (p) => { const t = String(p.isin || p.ticker || '').toUpperCase(); return isISIN(t) ? canon(alias, t) : ''; };
    const findInst = (p) => { const k = isinOf(p); if (k) { const h = insts.find((x) => canon(alias, holdingIsin(x)) === k); if (h) return h; } const n = sq(p.name); return n ? insts.find((x) => sameName(n, sq(x.name))) || null : null; };
    const isEst = (p) => !!p.estimated || p.source === 'auto', items = [], virt = new Map(), stubs = new Map();
    const label = (p) => (p.name || p.ticker || '—') + ' · ' + (date(p) || '—') + ' · ' + r2(Number(p.gross) || 0) + ' ' + (p.currency || 'EUR');
    (state.payments || []).forEach((p) => {
      if (byId.has(p.holdingId)) { virt.set(p.id, p.holdingId); return; }
      if (isEst(p)) { items.push({ key: 'o:' + p.id, kind: 'orphan_estimate', payId: p.id, def: true, title: label(p), detail: 'Estimation dont la position n\'existe plus : à supprimer (elle peut être régénérée par « Rechercher les dividendes passés »).' }); virt.set(p.id, null); return; }
      const t = findInst(p);
      if (t) { items.push({ key: 'o:' + p.id, kind: 'orphan_relink', payId: p.id, targetId: t.id, def: true, title: label(p), detail: 'Versement réel sans position : rattaché à « ' + (t.name || t.ticker) + ' ».' }); virt.set(p.id, t.id); return; }
      const sk = isinOf(p) || sq(p.name) || p.holdingId; if (!stubs.has(sk)) stubs.set(sk, { key: sk, isin: isinOf(p), name: p.name || p.ticker || sk, currency: p.currency || 'EUR', last: date(p) || '' });
      const sb = stubs.get(sk); if ((date(p) || '') > sb.last) sb.last = date(p);
      items.push({ key: 'o:' + p.id, kind: 'orphan_stub', payId: p.id, stubKey: sk, def: true, title: label(p), detail: 'Versement réel sans position : rattaché à une position archivée « relevé seul » (' + (p.name || sk) + ').' }); virt.set(p.id, 'stub:' + sk);
    });
    // doublons : estimations ↔ versements réels (appariement un pour un, plus proche d'abord)
    const real = (state.payments || []).filter((p) => !isEst(p) && date(p)), cands = [];
    (state.payments || []).filter((p) => isEst(p) && byId.has(p.holdingId) && date(p)).forEach((e) => {
      real.forEach((r) => {
        const sameHolder = virt.get(r.id) === e.holdingId; let ok = false;
        if (!sameHolder) { const he = byId.get(e.holdingId), hr = byId.get(virt.get(r.id)); const same = he && hr && ((holdingIsin(he) && canon(alias, holdingIsin(he)) === canon(alias, holdingIsin(hr))) || sameName(sq(he.name), sq(hr.name))); if (!same || !(Number(r.qty) > 0) || !(Number(e.qty) > 0) || Math.abs(r.qty - e.qty) / e.qty > 0.15) return; }
        const dd = Math.abs(dayN(date(r)) - dayN(date(e))), lag = e.exDate && r.payDate ? dayN(r.payDate) - dayN(e.exDate) : -1;
        ok = dd <= 25 || (sameHolder && lag >= 0 && lag <= 75); if (ok) cands.push({ e, r, d: Math.min(dd, lag >= 0 ? lag : 1e9) });
      });
    });
    cands.sort((a, b) => a.d - b.d); const usedE = new Set(), usedR = new Set();
    cands.forEach((c) => { if (usedE.has(c.e.id) || usedR.has(c.r.id)) return; usedE.add(c.e.id); usedR.add(c.r.id);
      items.push({ key: 'd:' + c.e.id, kind: 'duplicate', payId: c.e.id, withId: c.r.id, def: true, title: label(c.e), detail: 'Estimation (' + (c.e.source === 'auto' ? 'générée d\'après l\'historique de marché' : 'marché') + ') qui double le versement réel du ' + date(c.r) + ' : ' + r2(Number(c.r.gross) || 0) + ' ' + (c.r.currency || 'EUR') + ' (' + (c.r.source === 'degiro' ? 'relevé DEGIRO' : c.r.source === 'csv' ? 'import CSV' : 'saisi') + '). À supprimer.' }); });
    (state.payments || []).forEach((p) => {
      if (p.source !== 'csv' || p.amountBasis || !/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(p.extId || '')) || !(Number(p.tax) > 0) || p.net == null || Math.abs(Number(p.net) + Number(p.tax) - Number(p.gross)) > 0.011) return;   // identifiant UUID = export Trade Republic ; amountBasis absent = importé avant le choix brut/net
      items.push({ key: 'g:' + p.id, kind: 'tr_gross', payId: p.id, def: true, title: label(p), detail: 'Le montant du CSV a été lu comme un net : brut ' + r2(Number(p.gross)) + ' → ' + r2(Number(p.net)) + ' (le montant de l\'export Trade Republic est le brut), net ' + r2(Number(p.net)) + ' → ' + r2(Number(p.net) - Number(p.tax)) + '.' });
    });
    return { items, stubs: Array.from(stubs.values()) };
  }
  /* Applique les propositions retenues (clés) ; l'appelant a pris l'instantané d'annulation. */
  function applyAudit(state, audit, on, uid) {
    const keep = (it) => on.has(it.key), ids = { del: new Set() }, stubId = new Map(), n = { removed: 0, relinked: 0, regrossed: 0, stubs: 0 };
    const pay = new Map((state.payments || []).map((p) => [p.id, p]));
    audit.items.filter(keep).forEach((it) => {
      const p = pay.get(it.payId); if (!p) return;
      if (it.kind === 'orphan_estimate' || it.kind === 'duplicate') { ids.del.add(p.id); n.removed++; }
      else if (it.kind === 'orphan_relink') { const h = (state.holdings || []).concat(state.archive || []).find((x) => x.id === it.targetId); if (h) { p.holdingId = h.id; p.ticker = h.displayTicker || h.ticker; n.relinked++; } }
      else if (it.kind === 'orphan_stub') {
        if (!stubId.has(it.stubKey)) { const sb = audit.stubs.find((x) => x.key === it.stubKey); const h = { id: uid(), isin: sb.isin, ticker: sb.isin || sb.name, displayTicker: '', name: sb.name, currency: sb.currency, account: null, source: 'csv', closedAt: sb.last, userClosed: true, statementOnly: true, hist: null }; (state.archive = state.archive || []).push(h); stubId.set(it.stubKey, h.id); n.stubs++; }
        p.holdingId = stubId.get(it.stubKey); n.relinked++;
      } else if (it.kind === 'tr_gross') { const net = Number(p.net), tax = Number(p.tax); p.gross = r2(net); p.net = r2(net - tax); p.amountBasis = 'gross'; if (p.qty > 0 && p.perShare != null) p.perShare = Math.round(p.gross / p.qty * 10000) / 10000; n.regrossed++; }
    });
    if (ids.del.size) state.payments = state.payments.filter((p) => !ids.del.has(p.id));
    return n;
  }

  /* ---------------------------------------------------------------
     DÉPLACER DES OPÉRATIONS vers une autre position (opérations rangées dans la mauvaise position).
     Aucune opération n'est créée, supprimée, ni modifiée dans ses montants : seul le rattachement (holdingId) change, avec une trace (movedFrom).
     Ni la quantité ni le PRU STOCKÉS des deux positions ne sont recalculés ici ; le résultat du grand livre avant / après est calculé pour information.
     --------------------------------------------------------------- */
  const instById = (state, id) => (state.holdings || []).find((x) => x.id === id) || (state.archive || []).find((x) => x.id === id) || null;
  function moveSummary(state, inst) {
    const e = entriesFor(state, inst), led = run(e.entries), isHolding = (state.holdings || []).some((x) => x.id === inst.id);
    return { id: inst.id, name: inst.name || inst.displayTicker || inst.ticker || holdingIsin(inst) || '—', isin: holdingIsin(inst), account: inst.account || null, holding: isHolding, qty: led.qty, pru: led.pru, cost: led.cost, cur: e.cur, ops: e.txs.length, negative: led.negative, costUnknown: led.costUnknown,
      storedQty: isHolding ? Number(inst.quantity) || 0 : null, storedPru: isHolding && Number(inst.avgCost) > 0 ? Number(inst.avgCost) : null, storedCostCur: inst.costCurrency || inst.currency || 'EUR' };
  }
  function previewMove(state, txIds, toId) {
    const err = (error) => ({ ok: false, error }), ids = new Set(txIds || []);
    if (!ids.size) return err('Aucune opération sélectionnée.');
    const txs = (state.transactions || []).filter((t) => ids.has(t.id));
    if (txs.length !== ids.size) return err('Opération introuvable.');
    if (txs.some((t) => t.type !== 'buy' && t.type !== 'sell')) return err('Seuls les achats et les ventes peuvent être déplacés.');
    if (new Set(txs.map((t) => t.holdingId)).size !== 1) return err('Les opérations doivent venir d\'une seule position.');
    const from = instById(state, txs[0].holdingId), to = instById(state, toId);
    if (!from) return err('Position d\'origine introuvable.'); if (!to) return err('Position de destination introuvable.'); if (from.id === to.id) return err('La destination est la position d\'origine.');
    const moved = Object.assign({}, state, { transactions: state.transactions.map((t) => (ids.has(t.id) ? Object.assign({}, t, { holdingId: to.id }) : t)) });
    const fi = holdingIsin(from), ti = holdingIsin(to), alias = state.isinAlias || {};
    return { ok: true, from, to, count: txs.length, netQty: r8(txs.reduce((a, t) => a + (t.type === 'buy' ? 1 : -1) * (Number(t.qty) || 0), 0)),
      before: { from: moveSummary(state, from), to: moveSummary(state, to) }, after: { from: moveSummary(moved, from), to: moveSummary(moved, to) },
      fromIsin: fi, toIsin: ti, isinMismatch: !!(fi && ti && canon(alias, fi) !== canon(alias, ti)), canSetIsin: !ti && !!fi, sameAccount: (from.account || null) === (to.account || null) };
  }
  /* o : { setIsin (renseigne l'ISIN de la destination s'il manque), allowMismatch (ISIN différents : l'utilisateur confirme que c'est le même titre) }. */
  function moveTransactions(state, txIds, toId, deps, o) {
    o = o || {}; const pv = previewMove(state, txIds, toId); if (!pv.ok) return pv;
    if (pv.isinMismatch && !o.allowMismatch) return { ok: false, error: 'Les deux positions ont des ISIN différents (' + pv.fromIsin + ' / ' + pv.toIsin + ') : confirmez qu\'il s\'agit du même titre.' };
    const ids = new Set(txIds);
    state.transactions.forEach((t) => { if (!ids.has(t.id)) return; t.movedFrom = { holdingId: pv.from.id, name: pv.from.name || pv.from.displayTicker || pv.from.ticker || '', at: deps.today }; t.holdingId = pv.to.id; });
    let isinSet = false; if (o.setIsin && pv.canSetIsin) { pv.to.isin = pv.fromIsin; isinSet = true; }
    return { ok: true, moved: ids.size, isinSet, from: moveSummary(state, pv.from), to: moveSummary(state, pv.to) };
  }

  /* ---------------------------------------------------------------
     DOUBLONS D'IMPORT : une même opération enregistrée deux fois par deux voies différentes (import DEGIRO : identifiant « dg:… » ; export du courtier : son propre identifiant).
     Mêmes position, date, type, quantité et prix. Deux opérations identiques portant TOUTES DEUX l'identifiant du courtier ne sont jamais considérées comme des doublons
     (deux ordres légitimes identiques le même jour). Rien n'est supprimé ici : findDuplicateTx est en lecture seule.
     --------------------------------------------------------------- */
  function findDuplicateTx(state) {
    const out = [];
    (state.holdings || []).concat(state.archive || []).forEach((inst) => {
      const txs = (state.transactions || []).filter((t) => t.holdingId === inst.id && (t.type === 'buy' || t.type === 'sell') && t.date && !t.corp), used = new Set();
      const mine = txs.filter((t) => /^dg:/.test(String(t.extId || ''))), others = txs.filter((t) => t.extId && !/^dg:/.test(String(t.extId)) && t.source !== 'manual');
      mine.forEach((d) => {
        const k = others.find((o) => !used.has(o.id) && o.type === d.type && o.date === d.date && Math.abs(Number(o.qty) - Number(d.qty)) < EPS && priceClose(Number(o.price), Number(d.price)));
        if (k) { used.add(k.id); out.push({ instId: inst.id, keep: k.id, drop: d.id }); }
      });
    });
    return out;
  }
  /* Supprime les doublons indiqués (celui portant l'identifiant « dg: » ; l'opération du courtier est conservée). Si la quantité ENREGISTRÉE de la position comptait les doublons
     (égale au grand livre d'avant), elle est ramenée à celle du grand livre d'après ; le PRU n'est pas modifié (mêmes prix). */
  function removeDuplicateTx(state, dropIds) {
    const ids = new Set(dropIds || []), pairs = findDuplicateTx(state).filter((p) => ids.has(p.drop));
    if (!pairs.length) return { ok: false, error: 'Aucun doublon à supprimer.' };
    const byInst = {}; pairs.forEach((p) => { (byInst[p.instId] = byInst[p.instId] || []).push(p.drop); });
    const res = { ok: true, removed: 0, qtyFixed: [] };
    Object.keys(byInst).forEach((id) => {
      const inst = instById(state, id), before = run(entriesFor(state, inst).entries);
      state.transactions = state.transactions.filter((t) => byInst[id].indexOf(t.id) < 0); res.removed += byInst[id].length;
      const after = run(entriesFor(state, inst).entries);
      if ((state.holdings || []).includes(inst) && qtyEq(Number(inst.quantity) || 0, before.qty) && !qtyEq(before.qty, after.qty)) { res.qtyFixed.push({ id, from: Number(inst.quantity) || 0, to: after.qty }); inst.quantity = after.qty; }
    });
    return res;
  }

  /* SPLITS ÉCRITS COMME UN ACHAT ET UNE VENTE : DEGIRO note certains splits (ex. 5 pour 1) comme la vente de tous les anciens titres et l'achat des nouveaux, le même jour, pour le même montant.
     Lus tels quels, ils créent un faux résultat réalisé et un PRU faux. findSplitPairs est en lecture seule : même position (ISIN connu), même date, UN achat et UNE vente de même montant,
     la vente portant sur TOUS les titres détenus, cours de la vente / cours de l'achat = ratio. Rien n'est appliqué sans la décision de l'utilisateur. */
  function findSplitPairs(state) {
    const out = [];
    (state.holdings || []).concat(state.archive || []).forEach((inst) => {
      const isin = holdingIsin(inst); if (!isin) return;
      const { entries, txs } = entriesFor(state, inst), byDate = {};
      txs.forEach((t) => { (byDate[t.date] = byDate[t.date] || []).push(t); });
      Object.keys(byDate).forEach((d) => {
        const day = byDate[d], buys = day.filter((t) => t.type === 'buy' && !t.corp), sells = day.filter((t) => t.type === 'sell' && !t.corp); if (buys.length !== 1 || sells.length !== 1) return;
        const b = buys[0], s = sells[0], ab = Math.abs(txAmount(b) || 0), as = Math.abs(txAmount(s) || 0);
        if (!(ab > 0) || Math.abs(ab - as) > Math.max(0.05, ab * 0.01)) return;
        const before = run(entries.filter((e) => e.date < d)).qty;
        if (!(before > EPS) || Math.abs(before - Number(s.qty)) > 1e-6 * Math.max(1, before)) return;
        const ratio = Number(b.qty) / Number(s.qty); if (!(ratio > 0) || Math.abs(ratio - 1) < 1e-6) return;
        const pb = Number(b.price), ps = Number(s.price); if (pb > 0 && ps > 0 && Math.abs(ps / pb - ratio) > 0.02 * ratio) return;
        out.push({ instId: inst.id, isin, date: d, ratio: r8(ratio), buyId: b.id, sellId: s.id });
      });
    });
    return out;
  }
  /* Enregistre le split (opération sur titres validée) et marque les deux opérations d'origine : elles restent dans l'historique, mais le grand livre les remplace par le split
     (le coût total est conservé, le PRU est divisé par le ratio, aucun résultat réalisé). Les positions saisies à la main ne sont jamais modifiées (seul le grand livre change). */
  function applySplitPair(state, pair, deps) {
    const found = findSplitPairs(state).find((p) => p.buyId === (pair && pair.buyId) && p.sellId === (pair && pair.sellId)); if (!found) return { ok: false, error: 'Cette paire achat / vente n\'est plus reconnue comme un split.' };
    const b = state.transactions.find((t) => t.id === found.buyId), s = state.transactions.find((t) => t.id === found.sellId), id = deps.uid();
    state.corp = state.corp || [];
    state.corp.push({ id, isin: found.isin, date: found.date, kind: 'split', ratio: found.ratio, validated: true, at: deps.today, source: 'split-pair', note: 'Split noté par le courtier comme un achat et une vente (même jour, même montant)', txIds: [found.buyId, found.sellId] });
    b.splitPair = id; s.splitPair = id;
    return { ok: true, ratio: found.ratio, result: reevaluate(state, found.instId, deps) };
  }

  /* VERSEMENTS EN DOUBLE : un même dividende enregistré deux fois, une fois par l'import du courtier (identifiant du courtier) et une fois à la main (sans identifiant), à moins de 4 jours d'écart.
     Le montant du courtier est le montant crédité (souvent le NET) ; la saisie à la main porte souvent le BRUT. Compatible si brut(main) ≥ montant(courtier) et ≤ 1,5 × montant(courtier).
     Deux versements portant TOUS DEUX un identifiant du courtier ne sont jamais associés (ex. dividende en numéraire + dividende en actions le même jour). Lecture seule. */
  function findDuplicatePayments(state) {
    const real = (p) => !p.estimated && p.verified !== false && p.source !== 'auto' && p.source !== 'market-history', day = (p) => Date.parse(p.payDate || p.exDate || '') / 86400000;
    const ids = new Set((state.holdings || []).concat(state.archive || []).map((h) => h.id)), out = [], used = new Set();
    const pays = (state.payments || []).filter((p) => real(p) && ids.has(p.holdingId) && (p.payDate || p.exDate) && Number(p.gross) > 0), brokers = pays.filter((p) => p.extId), manual = pays.filter((p) => !p.extId);
    const cands = [];
    brokers.forEach((b) => manual.forEach((m) => {
      if (m.holdingId !== b.holdingId) return; const dd = Math.abs(day(b) - day(m)), bg = Number(b.gross), mg = Number(m.gross);
      if (dd <= 4 && mg >= bg - 0.011 && mg <= bg * 1.5 + 0.011) cands.push({ b, m, d: dd });
    }));
    cands.sort((x, y) => x.d - y.d).forEach((c) => { if (used.has(c.b.id) || used.has(c.m.id)) return; used.add(c.b.id); used.add(c.m.id); out.push({ holdingId: c.b.holdingId, keep: c.b.id, drop: c.m.id, brokerGross: Number(c.b.gross), manualGross: Number(c.m.gross), date: c.b.payDate || c.b.exDate }); });
    return out;
  }
  /* Fusionne : le versement du courtier est conservé (identifiant d'origine). Si la saisie à la main portait un brut supérieur et que le versement du courtier n'avait ni retenue ni net,
     le montant du courtier devient le NET perçu et la différence la retenue (révision conservée). La saisie à la main est supprimée. */
  function mergeDuplicatePayments(state, dropIds) {
    const ids = new Set(dropIds || []), pairs = findDuplicatePayments(state).filter((p) => ids.has(p.drop)); if (!pairs.length) return { ok: false, error: 'Aucun versement en double à fusionner.' };
    const r2n = (x) => Math.round(x * 100) / 100, now = new Date().toISOString(); let merged = 0, enriched = 0;
    pairs.forEach((p) => {
      const b = state.payments.find((x) => x.id === p.keep), m = state.payments.find((x) => x.id === p.drop); if (!b || !m) return;
      if (Number(m.gross) > Number(b.gross) + 0.011 && b.tax == null && b.net == null) {
        b.revisions = (b.revisions || []).concat([{ at: now, kind: 'fusion', before: { gross: b.gross, tax: b.tax, net: b.net } }]);
        const received = r2n(Number(b.gross)); b.gross = r2n(Number(m.gross)); b.net = received; b.tax = r2n(b.gross - received - Number(b.fees || 0)); if (Number(b.qty) > 0) b.perShare = Math.round(b.gross / Number(b.qty) * 10000) / 10000; enriched++;
      }
      state.payments = state.payments.filter((x) => x.id !== m.id); merged++;
    });
    return { ok: true, merged, enriched };
  }

  /* ---------- Import de transactions par colonnes (Trade Republic, générique) : lecture PURE ----------
     Les signes sont conservés (Trade Republic : achat négatif, vente et dividende positifs, retenue prélevée positive, remboursement négatif) ; la devise d'origine et le taux sont gardés ;
     tout type non reconnu est SIGNALÉ (jamais ignoré en silence) ; annulation de dividende et remboursement de retenue ne deviennent jamais un dividende / une retenue positifs.
     deps (facultatif) : { parseNum, parseDate, norm }. opts : { divMode: 'gross'|'net', isTR }. cols : indices de colonnes (date, type, cat, sym, name, shares, price, amount, fee, tax, cur, id, acct, orig, ocur, fx, desc). */
  const CASH_ONLY = /\b(deposit|depot|withdraw|retrait|interest|interet|card|carte|transfer|virement|inbound|outbound|cashback|referral|parrainage|payin|payout|top up|topup|fee only|tax payment)\b/;
  const POSITION_IMPACT = /split|merger|fusion|spin|gratuit|free|bonus|stock dividend|exchange|echange|conversion|reverse|transfer in|transfer out|delivery|livraison|subscription|souscription|rights|droits/;
  function classifyRow(typeStr, catStr, descStr, nrm) {
    const n0 = nrm || norm; nrm = (x) => n0(x).replace(/[_\-]+/g, ' ').trim(); const ty = nrm(typeStr), t = ty + ' ' + nrm(catStr), d = nrm(descStr);
    if (/tax refund|remboursement.*(impot|retenue|taxe)|refund.*tax|withholding.*refund|steuererstattung/.test(t + ' ' + d)) return 'tax_refund';
    if (/reinvest|drip|wiederanlage/.test(t + ' ' + d)) return 'buy';                      // dividende réinvesti = achat de titres, pas un dividende
    if (/dividend|dividende|coupon|distribution|ausschuttung/.test(t)) return 'dividend';
    if (/\b(sell|vente|verkauf|cession)\b/.test(t)) return 'sell';
    if (/\b(buy|achat|kauf|purchase|acquisition|saveback|savings plan|plan d epargne|sparplan|round up|stock perk)\b/.test(t)) return 'buy';
    if (POSITION_IMPACT.test(t)) return 'unrecognized';
    if (CASH_ONLY.test(t)) return 'cash';
    return 'unrecognized';
  }
  function txFromRows(rows, hIdx, cols, opts, deps) {
    opts = opts || {}; deps = deps || {}; const nrm = deps.norm || norm, pn = deps.parseNum || ((v) => parseNumber(v, '.')), pd = deps.parseDate || ((v) => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : null; });
    const out = { buys: [], sells: [], dividends: [], flagged: [], skipped: 0, bad: 0 }, g = (r, k) => (cols[k] >= 0 && cols[k] != null ? r[cols[k]] : ''), TR = !!opts.isTR;
    rows.slice(hIdx + 1).forEach((r, ri) => {
      const typeRaw = String(g(r, 'type') || '').trim(), kind = classifyRow(typeRaw, g(r, 'cat'), g(r, 'desc'), nrm), line = hIdx + ri + 2;
      const date = pd(g(r, 'date')), sym = String(g(r, 'sym') || '').trim(), name = String(g(r, 'name') || '').trim(), cur = String(g(r, 'cur') || '').trim().toUpperCase();
      const amountRaw = pn(g(r, 'amount')), amount = Math.abs(amountRaw), shares = Math.abs(pn(g(r, 'shares'))), price = Math.abs(pn(g(r, 'price')));
      const fee = Math.abs(pn(g(r, 'fee'))) || 0, taxRaw = cols.tax >= 0 && String(g(r, 'tax')).trim() !== '' ? pn(g(r, 'tax')) : null;
      const ext = String(g(r, 'id') || '').trim();
      const flag = (k, extra) => out.flagged.push(Object.assign({ kind: k, type: typeRaw, name: name || sym, date, line, amount: isNaN(amountRaw) ? null : amountRaw, id: ext || null }, extra || {}));
      if (kind === 'cash') { out.skipped++; return; }
      if (kind === 'unrecognized') { flag('unrecognized', { impactsPosition: POSITION_IMPACT.test(nrm(typeRaw).replace(/[_\-]+/g, ' ') + ' ' + nrm(g(r, 'cat')).replace(/[_\-]+/g, ' ')) }); return; }
      if (kind === 'tax_refund') { flag('tax_refund'); return; }
      if (!date || (!sym && !name)) { out.bad++; return; }
      const orig = cols.orig >= 0 && (String(g(r, 'orig')).trim() !== '' || String(g(r, 'ocur')).trim() !== '' || String(g(r, 'fx')).trim() !== '') ? { amount: isNaN(pn(g(r, 'orig'))) ? null : pn(g(r, 'orig')), currency: String(g(r, 'ocur') || '').trim().toUpperCase() || null, fx: isNaN(pn(g(r, 'fx'))) ? null : pn(g(r, 'fx')) } : null;
      const base = { date, sym, name, currency: /^[A-Z]{3}$/.test(cur) ? cur : null, ext, line, acct: String(g(r, 'acct') || '').trim().toUpperCase(), orig, type: typeRaw };
      if (kind === 'dividend') {
        if (isNaN(amountRaw) || !amountRaw) { out.bad++; return; }
        if (TR && amountRaw < 0) { flag('dividend_cancel'); return; }              // annulation d'un dividende : jamais un dividende positif
        let gross, net, taxv = taxRaw !== null && !isNaN(taxRaw) ? (TR ? (taxRaw > 0 ? taxRaw : null) : Math.abs(taxRaw)) : null;
        if (TR && taxRaw !== null && taxRaw < 0) flag('tax_refund', { taxAmount: taxRaw });  // export Trade Republic : retenue prélevée = positive ; une valeur négative est un remboursement, jamais une retenue
        if (taxv === 0) taxv = null;
        if (opts.divMode === 'gross') { gross = amount; net = taxv !== null ? Math.round((gross - taxv) * 100) / 100 : null; }
        else { net = amount; gross = Math.round((net + (taxv || 0)) * 100) / 100; }
        out.dividends.push(Object.assign(base, { gross, net, tax: taxv, shares: isNaN(shares) ? null : shares, basis: opts.divMode === 'gross' ? 'gross' : 'net' }));
      } else {
        let qty = isNaN(shares) ? NaN : shares, pr = isNaN(price) ? NaN : price, netAmount = null;
        if (TR && kind === 'sell' && !isNaN(amountRaw) && amountRaw < 0 && (isNaN(pr) || !pr) && qty) { netAmount = amountRaw; pr = (amountRaw + fee) / qty; if (!(pr > 0)) pr = Math.abs(pr); }      // produit net NÉGATIF (frais > produit) : signe conservé
        if ((isNaN(qty) || !qty) && !isNaN(amount) && pr) qty = amount / pr;
        if ((isNaN(pr) || !pr) && qty && !isNaN(amount)) pr = amount / qty;
        if (!qty || isNaN(qty) || isNaN(pr)) { out.bad++; return; }
        (kind === 'buy' ? out.buys : out.sells).push(Object.assign(base, { qty, price: pr, fees: fee, netAmount }));
      }
    });
    return out;
  }

  /* ===================================================================
     RÉCONCILIATION DES POSITIONS (audit) : l'utilisateur décide, l'application journalise.
     - Jamais de correction automatique ni silencieuse : aucune de ces actions ne modifie la quantité ni le PRU STOCKÉS de la position.
     - Chaque action exige un MOTIF (sauf l'ouverture : « saisie manuelle d'ouverture »), est datée, consignée dans h.recon.history et RÉVERSIBLE (reconUndo).
     - Une position « acceptée » le reste tant que sa signature (quantité, PRU, opérations, opérations sur titres) ne change pas ; tout changement la rouvre.
     Actions : accept (how : history_incomplete | declared | pru_estimated | pru_gap | other), missing_sale, transfer_out, transfer_in, grant, exclude,
               fill_amount, set_fx, opening.
     =================================================================== */
  function reconSig(state, h) {
    const rows = (state.transactions || []).filter((t) => t.holdingId === h.id).map((t) => [t.id, t.date, t.type, t.qty, t.price, t.fees, t.amountAcct, t.acctCur || t.currency, t.excluded ? 1 : 0, t.fxEUR == null ? '' : t.fxEUR, t.corp ? 1 : 0].join(':')).sort();
    const corp = corpEntries(state, holdingIsin(h)).map((c) => [c.corpId, c.date, c.type, c.ratio].join(':')).sort();
    const k = [h.quantity, h.avgCost, h.costCurrency || h.currency || '', rows.join('|'), corp.join('|')].join('#');
    return hash32(k, 2166136261).toString(36) + hash32(k, 0x9e3779b1).toString(36);
  }
  /* null : jamais acceptée · 'reopened' : acceptée puis modifiée (dossier rouvert) · sinon le type d'acceptation (history_incomplete, declared, pru_estimated, pru_gap, other). */
  function reconKind(state, h) { const a = h && h.recon && h.recon.accepted; if (!a) return null; return a.sig === reconSig(state, h) ? (a.how || 'other') : 'reopened'; }
  const RECON_KINDS = ['accept', 'missing_sale', 'transfer_out', 'transfer_in', 'grant', 'exclude', 'fill_amount', 'set_fx', 'opening'];
  const ACCEPT_HOW = ['history_incomplete', 'declared', 'pru_estimated', 'pru_gap', 'other'];
  function reconApply(state, id, a, deps) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h) return err('Position introuvable.');
    a = a || {}; deps = deps || {}; const kind = a.kind, today = deps.today || new Date().toISOString().slice(0, 10), at = deps.now || new Date().toISOString(), uid = deps.uid;
    if (RECON_KINDS.indexOf(kind) < 0) return err('Action inconnue.');
    const OPEN_NOTE = 'saisie manuelle d\'ouverture', reason = String(a.reason || '').trim() || (kind === 'opening' ? 'Saisie manuelle d\'ouverture' : '');
    if (!reason) return err('Un motif est obligatoire : indiquez pourquoi.');
    const nz = (v) => (v === '' || v == null ? null : Number(v)), dateOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && d <= today;
    const entry = { id: uid(), kind, how: null, at, date: today, reason, txIds: [], prev: [] };
    const cur = a.currency || h.costCurrency || h.currency || 'EUR', ids = { ticker: h.displayTicker || h.ticker, name: h.name || '', isin: h.isin || '' };
    const created = [];
    const mine = (txId) => (state.transactions || []).find((t) => t.id === txId && t.holdingId === h.id);
    const mkTx = (type, extra, qty, price, amount, fees) => Object.assign({ id: uid(), holdingId: h.id, date: a.date, time: '', type, qty, price: price == null ? null : price, fees: fees || 0, currency: cur, amountAcct: amount == null ? null : amount, acctCur: cur, source: 'reconciliation', recon: entry.id, note: reason }, ids, extra || {});
    const qty = nz(a.qty), price = nz(a.price), fees = nz(a.fees) || 0, amtIn = nz(a.amount);
    const needQtyDate = () => (!dateOk(a.date) ? 'Date invalide (vide ou dans le futur).' : !(qty > 0) ? 'Indiquez une quantité supérieure à zéro.' : null);
    const total = (type) => (amtIn != null ? r2(amtIn) : price != null ? r2(type === 'buy' ? qty * price + fees : qty * price - fees) : null);
    let e;
    if (kind === 'accept') {
      const how = ACCEPT_HOW.indexOf(a.how) >= 0 ? a.how : 'other', method = String(a.method || '').trim();
      if (how === 'pru_estimated' && !method) return err('Choisissez la méthode du PRU estimé (ex. PRU déclaré par le courtier).');
      entry.how = how; entry.prevAccepted = h.recon && h.recon.accepted ? h.recon.accepted : null;
      h.recon = h.recon || { accepted: null, history: [] };
      h.recon.accepted = { how, reason, date: today, at, sig: reconSig(state, h), method: method || null };
    } else if (kind === 'missing_sale') {
      if ((e = needQtyDate())) return err(e); created.push(mkTx('sell', null, qty, price, total('sell'), fees));
    } else if (kind === 'transfer_out') {
      if ((e = needQtyDate())) return err(e); created.push(mkTx('sell', { corp: true, transfer: 'out' }, qty, null, 0, 0));
    } else if (kind === 'grant') {
      if ((e = needQtyDate())) return err(e); created.push(mkTx('buy', { corp: true, freeShares: true, loyalty: a.loyalty === true ? true : undefined }, qty, null, 0, 0));
    } else if (kind === 'transfer_in') {
      if ((e = needQtyDate())) return err(e); created.push(mkTx('buy', { transfer: 'in' }, qty, price, total('buy'), fees));
    } else if (kind === 'opening') {
      if ((e = needQtyDate())) return err(e);
      if (amtIn == null && price == null) return err('Indiquez le prix ou le montant total de l\'ouverture (rien n\'est deviné).');
      created.push(mkTx('buy', { opening: true, manualOpening: true, note: OPEN_NOTE + (reason !== 'Saisie manuelle d\'ouverture' ? ' — ' + reason : '') }, qty, price, total('buy'), fees));
    } else if (kind === 'exclude') {
      const t = mine(a.txId); if (!t) return err('Opération introuvable.');
      entry.prev.push({ txId: t.id, fields: {}, missing: ['excluded'] }); t.excluded = { reason, at, date: today }; entry.txIds.push(t.id);
    } else if (kind === 'fill_amount') {
      const t = mine(a.txId); if (!t) return err('Opération introuvable.');
      if (t.amountAcct != null && t.amountAcct !== '') return err('Cette opération a déjà un montant.');
      if (!(amtIn != null && amtIn >= 0) && !(price != null && price >= 0)) return err('Indiquez le prix unitaire ou le montant total (rien n\'est deviné).');
      entry.prev.push({ txId: t.id, fields: { amountAcct: t.amountAcct == null ? null : t.amountAcct, price: t.price == null ? null : t.price }, missing: t.manualFix === undefined ? ['manualFix'] : [] });
      if (amtIn != null && amtIn >= 0) t.amountAcct = r2(amtIn); else { t.price = price; t.amountAcct = r2(t.type === 'buy' ? Number(t.qty) * price + Number(t.fees || 0) : Number(t.qty) * price - Number(t.fees || 0)); }
      t.manualFix = true; entry.txIds.push(t.id);
    } else if (kind === 'set_fx') {
      const t = mine(a.txId), rate = nz(a.rate); if (!t) return err('Opération introuvable.');
      if (!(rate > 0)) return err('Indiquez un taux de change supérieur à zéro (unités de la devise de l\'opération pour 1 €).');
      entry.prev.push({ txId: t.id, fields: t.fxEUR === undefined ? {} : { fxEUR: t.fxEUR }, missing: t.fxEUR === undefined ? ['fxEUR'] : [] }); t.fxEUR = rate; entry.txIds.push(t.id);
    }
    created.forEach((t) => { state.transactions = state.transactions || []; state.transactions.push(t); entry.txIds.push(t.id); entry.created = (entry.created || []).concat(t.id); });
    h.recon = h.recon || { accepted: null, history: [] }; h.recon.history = h.recon.history || []; h.recon.history.push(entry);
    return { ok: true, entryId: entry.id, txIds: entry.txIds.slice() };
  }
  /* Annule une rectification : opérations créées supprimées, champs restaurés, acceptation retirée. Le journal conserve la trace (entrée marquée « annulée »). */
  function reconUndo(state, id, entryId, deps) {
    const err = (error) => ({ ok: false, error });
    const h = (state.holdings || []).find((x) => x.id === id); if (!h || !h.recon) return err('Position introuvable.');
    const en = (h.recon.history || []).find((x) => x.id === entryId); if (!en) return err('Rectification introuvable.'); if (en.undone) return err('Cette rectification est déjà annulée.');
    if (en.kind === 'accept') h.recon.accepted = en.prevAccepted || null;
    if (en.created && en.created.length) { const set = new Set(en.created); state.transactions = (state.transactions || []).filter((t) => !set.has(t.id)); }
    (en.prev || []).forEach((p) => { const t = (state.transactions || []).find((x) => x.id === p.txId); if (!t) return; Object.keys(p.fields || {}).forEach((k) => { t[k] = p.fields[k]; }); (p.missing || []).forEach((k) => { delete t[k]; }); });
    en.undone = (deps && deps.now) || new Date().toISOString(); return { ok: true };
  }

  root.Ledger = { txFromRows, classifyRow, reappeared, closeReappeared, norm, isISIN, inferDecimal, parseNumber, parseDate, parseTime, inferDateOrder, roleOf, detect, parseOps, assignIds, fingerprint, run, splitFactor, plan, apply, orderKey, otherKind, qtyEq, reconSig, reconKind, reconApply, reconUndo,
    purchaseSummary, addPurchase, recordBuy, recordFreeShares, alignToLedger, removePurchase, txAmount, recordSale, groupDividends, statementDividends, legacyStatementId, auditPayments, applyAudit, holdingIsin, canon, entriesFor, corpEntries, referenceOf, verdict, reevaluate, addCorp, mergeInstruments, demote, archiveKept, liquidateArchived, promote, parsePositions, diagnose, previewMove, moveTransactions, findDuplicateTx, removeDuplicateTx, qtyNear, pruNear, marginOf, findSplitPairs, applySplitPair, findDuplicatePayments, mergeDuplicatePayments };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Ledger;
})(typeof self !== 'undefined' ? self : this);
