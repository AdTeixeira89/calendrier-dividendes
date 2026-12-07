/* ==================================================================
   fxui.js — interface du SUIVI DU CHANGE (calculs : fxperf.js). Lecture seule : aucune donnée n'est modifiée.
   - colonne « Change » du portefeuille (impact de la devise sur chaque position), détail au clic ;
   - détail d'une position : performance de l'ACTIF (devise d'origine) / performance du CHANGE / résultat total en euros, ventes, dividendes ;
   - section « Devises » (exposition et impact cumulé par devise) ;
   - impact du change sur chaque dividende étranger.
   Taux : courtier si connu ; sinon taux historique BCE de la date de l'opération, toujours signalé « ≈ estimation ».
   ================================================================== */
const fxCtx = () => ({ base: baseCur(), now: (c) => fxNow(c), on: (c, d) => rateOnDay(c, d) });
const fxSigned = (v, d) => (v >= 0 ? '+' : '−') + fmtMoney(Math.abs(v), baseCur(), { d: d === undefined ? 2 : d });
const fxRate = (r) => (r > 0 ? fmtNum(r, r >= 20 ? 2 : 4) : '—');
const fxTone = (v, ref) => { const k = Fxp.tone(v, ref); return k === 'pos' ? 'pos' : k === 'neg' ? 'neg' : 'muted'; };
const fxSrc = (s) => (s === 'courtier' ? 'taux du courtier' : '≈ estimation (taux historique BCE)');
function fxPositionOf(id) { const inst = instrumentById(id); return inst ? { inst, pf: Fxp.positionFx(state, inst, fxCtx()) } : null; }

/* Cellule compacte de la colonne « Change » du portefeuille. */
function fxCell(h) {
  if ((h.currency || 'EUR') === 'EUR' || baseCur() !== 'EUR') return '<span class="muted">—</span>';
  const pf = Fxp.positionFx(state, h, fxCtx());
  if (!pf.available) return '<span class="muted">—</span>';
  if (!pf.ok) return '<button type="button" class="fxc muted" data-fx="' + esc(h.id) + '" title="' + esc(pf.why || 'non calculable') + '"><b>n/d</b><small>' + esc(pf.cur) + '</small></button>';
  const tone = fxTone(pf.fxGain, pf.costBase), est = pf.estimated || !pf.consistent;
  return '<button type="button" class="fxc ' + tone + '" data-fx="' + esc(h.id) + '" title="Impact du change sur cette position : ' + esc(fxSigned(pf.fxGain)) + (est ? ' (estimation ou historique incomplet)' : '') + ' — cliquer pour le détail"><b>' + (est ? '≈ ' : '') + esc(fxSigned(pf.fxGain, 0)) + '</b><small>' + esc(pf.cur) + ' · ' + esc(pf.fxPct == null ? '—' : fmtPct(pf.fxPct, 1, true)) + '</small></button>';
}
document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-fx]'); if (b) { e.stopPropagation(); e.preventDefault(); openFxDetail(b.dataset.fx); } }, true);

/* Impact du change d'un dividende (colonne de l'historique). */
function fxDivCell(p) {
  if ((p.currency || 'EUR') === 'EUR' || p.kind === 'rompu' || baseCur() !== 'EUR') return '<span class="muted">—</span>';
  const d = Fxp.dividendFx(state, p, fxCtx()); if (!d) return '<span class="muted">—</span>';
  if (!d.ok) return '<span class="muted" title="' + esc(d.why) + '">n/d</span>';
  return '<span class="' + fxTone(d.impact, d.theory) + '" title="' + esc(fmtNum(d.amountLocal, 2) + ' ' + d.cur + ' · taux de paiement ' + fxRate(d.payRate) + ' (' + fxSrc(d.paySource) + ') · taux de référence ' + fxRate(d.refRate)) + '">' + (d.estimated ? '≈ ' : '') + esc(fxSigned(d.impact)) + '</span>';
}
function fxDivRows(p) {      // lignes de la fiche d'un versement
  const d = (p.currency || 'EUR') !== 'EUR' && p.kind !== 'rompu' ? Fxp.dividendFx(state, p, fxCtx()) : null; if (!d) return [];
  if (!d.ok) return [['Impact du change', 'non calculable : ' + d.why]];
  return [['Dividende en devise d\'origine', fmtNum(d.amountLocal, 2) + ' ' + d.cur + ' (' + d.basis + ')'], ['Reçu en euros (taux appliqué)', fmtMoney(d.amountBase, baseCur()) + ' · 1 € = ' + fxRate(d.payRate) + ' ' + d.cur + ' — ' + fxSrc(d.paySource)],
    ['Taux de change de référence', '1 € = ' + fxRate(d.refRate) + ' ' + d.cur + ' (taux moyen d\'achat de la position)'], ['Valeur au taux de référence', fmtMoney(d.theory, baseCur())], ['Gain / perte imputable au change', fxSigned(d.impact) + (d.pct != null ? ' (' + fmtPct(d.pct, 1, true) + ')' : '') + (d.estimated ? ' — estimation' : '')]];
}

/* Détail d'une position : actif / change / total, ventes, dividendes. */
function openFxDetail(id) {
  const x = fxPositionOf(id); if (!x) return; const { inst, pf } = x, cur = pf.cur || inst.currency || 'EUR', B = baseCur(), nm = inst.name || inst.displayTicker || inst.ticker;
  if (!pf.available) { toast(pf.domestic ? 'Position en euros : aucun impact de change.' : 'Suivi du change : ' + (pf.why || 'indisponible') + '.', { ms: 5000 }); return; }
  const row = (a, b) => '<tr><td class="muted">' + a + '</td><td class="r">' + b + '</td></tr>', pc = (v) => (v == null ? '—' : fmtPct(v, 1, true)), sg = (v) => (v == null ? '—' : '<b class="' + fxTone(v, pf.costBase) + '">' + esc(fxSigned(v)) + '</b>');
  let held = '';
  if (pf.held && pf.ok) {
    held = '<h3 style="margin:12px 0 4px;font-size:14px">Position détenue (latent)</h3><div class="tbl-wrap"><table class="tbl"><tbody>' +
      row('<b>A. Performance de l\'actif</b> (en ' + esc(cur) + ')', '') + row('Coût d\'achat', esc(fmtNum(pf.costLocal, 2)) + ' ' + esc(cur)) + row('Valeur actuelle', esc(fmtNum(pf.valueLocal, 2)) + ' ' + esc(cur)) + row('Plus-value de l\'actif', '<b class="' + (pf.valueLocal >= pf.costLocal ? 'pos' : 'neg') + '">' + (pf.valueLocal >= pf.costLocal ? '+' : '−') + esc(fmtNum(Math.abs(pf.valueLocal - pf.costLocal), 2)) + ' ' + esc(cur) + '</b> (' + pc(pf.assetPctLocal) + ')') +
      row('<b>B. Performance du change</b>', '') + row('Taux de référence (taux moyen d\'achat)', '1 € = ' + fxRate(pf.refRate) + ' ' + esc(cur) + (pf.estimated ? ' <span class="muted">≈ en partie estimé</span>' : ' <span class="muted">taux du courtier</span>')) + row('Taux actuel', '1 € = ' + fxRate(pf.nowRate) + ' ' + esc(cur)) +
      row('Gain / perte dû au change', sg(pf.fxGain) + ' (' + pc(pf.fxPct) + ')') +
      row('<b>Résultat en euros</b> (hors frais de courtage)', '') + row('Part due à l\'actif (au taux d\'achat)', sg(pf.assetGain) + ' (' + pc(pf.assetPct) + ')') + row('Part due au change', sg(pf.fxGain)) + row('<b>Total</b>', '<b class="' + (pf.totalGain >= 0 ? 'pos' : 'neg') + '">' + esc(fxSigned(pf.totalGain)) + '</b>') + '</tbody></table></div>' +
      (pf.consistent ? '' : '<div class="notice warn" style="margin-top:6px"><span>Historique d\'opérations incomplet ou incohérent avec la quantité détenue : ces chiffres sont indicatifs.</span></div>');
  } else if (pf.held) held = '<div class="notice info" style="margin:8px 0"><span>Impact du change non calculable : ' + esc(pf.why || 'données insuffisantes') + '. Renseignez la date et le prix de vos achats pour qu\'il le soit.</span></div>';
  const sells = pf.sells || [];
  const sellHtml = sells.length ? '<h3 style="margin:12px 0 4px;font-size:14px">Ventes</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th class="r">Qté</th><th class="r">Actif (' + esc(cur) + ')</th><th class="r">Taux achat → vente</th><th class="r">Change</th><th class="r">Résultat réel (frais compris)</th></tr></thead><tbody>' + sells.map((s) =>
    '<tr><td>' + esc(fmtDate(s.date)) + '</td><td class="r">' + fmtNum(s.qty) + '</td><td class="r">' + (s.proceedsLocal - s.costLocal >= 0 ? '+' : '−') + esc(fmtNum(Math.abs(s.proceedsLocal - s.costLocal), 2)) + '<div class="dg-note">' + esc(fmtNum(s.costLocal / s.qty, 2)) + ' → ' + esc(fmtNum(s.proceedsLocal / s.qty, 2)) + ' par titre</div></td><td class="r">' + fxRate(s.refRate) + ' → ' + fxRate(s.saleRate) + (s.estimated ? '<div class="dg-note">≈ taux de vente estimé</div>' : '') + '</td><td class="r">' + (s.fxImpact == null ? '—' : '<b class="' + fxTone(s.fxImpact, s.costBase) + '">' + (s.estimated ? '≈ ' : '') + esc(fxSigned(s.fxImpact)) + '</b>') + '</td><td class="r"><b class="' + (s.realBase >= 0 ? 'pos' : 'neg') + '">' + esc(fxSigned(s.realBase)) + '</b></td></tr>').join('') + '</tbody></table></div>' : '';
  const pays = (state.payments || []).filter((p) => p.holdingId === inst.id && Dividends.isReal(p) && p.kind !== 'rompu' && (p.currency || 'EUR') !== 'EUR').sort((a, b) => ((a.payDate || a.exDate || '') < (b.payDate || b.exDate || '') ? 1 : -1));
  const dvRows = pays.map((p) => ({ p, d: Fxp.dividendFx(state, p, fxCtx()) })).filter((x) => x.d);
  const dvHtml = dvRows.length ? '<h3 style="margin:12px 0 4px;font-size:14px">Dividendes reçus en ' + esc(cur) + '</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th class="r">Montant (' + esc(cur) + ')</th><th class="r">Reçu en €</th><th class="r">Taux réf. → paiement</th><th class="r">Change</th></tr></thead><tbody>' + dvRows.map(({ p, d }) => d.ok ?
    '<tr><td>' + esc(fmtDate(d.date)) + '</td><td class="r">' + esc(fmtNum(d.amountLocal, 2)) + '</td><td class="r">' + esc(fmtMoney(d.amountBase, B)) + '</td><td class="r">' + fxRate(d.refRate) + ' → ' + fxRate(d.payRate) + '<div class="dg-note">' + esc(fxSrc(d.paySource)) + '</div></td><td class="r"><b class="' + fxTone(d.impact, d.theory) + '">' + (d.estimated ? '≈ ' : '') + esc(fxSigned(d.impact)) + '</b></td></tr>'
    : '<tr><td>' + esc(fmtDate(d.date)) + '</td><td class="r">' + esc(fmtNum(d.amountLocal, 2)) + '</td><td colspan="3" class="muted">non calculable : ' + esc(d.why) + '</td></tr>').join('') + '</tbody></table></div>' : '';
  const m = openModal('<h2>Change — ' + esc(nm) + '</h2><div class="sub">Devise <b>' + esc(cur) + '</b>. Le résultat en euros est séparé en <b>performance de l\'actif</b> (variation du cours, dans sa devise) et <b>performance du change</b> (variation de la devise face à l\'euro). Taux : celui du courtier quand il est connu, sinon le taux historique BCE de la date de l\'opération (<b>≈ estimation</b>). Rien n\'est modifié : PRU, opérations et dividendes restent intacts.</div>' + held + sellHtml + dvHtml +
    '<div class="modal-actions"><span class="hint">1 € = x ' + esc(cur) + ' · un taux plus élevé = devise plus faible.</span><button class="btn primary" type="button" data-close>Fermer</button></div>', { wide: true });
  return m;
}

/* Section « Devises » : exposition et impact cumulé du change, uniquement pour les devises présentes dans le portefeuille ou les opérations. */
function fxSectionHtml() {
  if (baseCur() !== 'EUR') return '';
  const sm = Fxp.summary(state, fxCtx()); if (!sm.available || !sm.rows.length) return '';
  const rows = sm.rows.map((r) => '<tr data-fxcur="' + esc(r.cur) + '" style="cursor:pointer"><td><b>' + esc(r.cur) + '</b>' + (r.incomplete ? ' <span class="badge warn" title="' + r.incomplete + ' position(s) ou versement(s) non calculables">incomplet</span>' : '') + '</td><td class="r">' + (r.nowRate ? '1 € = ' + fxRate(r.nowRate) : '—') + '</td><td class="r sens">' + esc(fmtMoney(r.exposure, baseCur(), { d: 0 })) + '</td><td class="r sens"><b class="' + fxTone(r.total, r.exposure) + '">' + (r.estimated ? '≈ ' : '') + esc(fxSigned(r.total, 0)) + '</b></td></tr>').join('');
  const t = sm.totals, cov = sm.rows.reduce((a, r) => ({ b: a.b + r.ops.broker, e: a.e + r.ops.est, m: a.m + r.ops.missing, db: a.db + r.divCount.broker, de: a.de + r.divCount.est, dm: a.dm + r.divCount.missing }), { b: 0, e: 0, m: 0, db: 0, de: 0, dm: 0 });
  return '<section class="card card-pad section-gap" id="fxCard"><div class="card-head"><h3>Devises</h3><span class="muted">impact du change sur votre résultat (hors performance des actions)</span></div>' +
    '<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Devise</th><th class="r">Taux actuel</th><th class="r">Exposition</th><th class="r">Impact cumulé</th></tr></thead><tbody>' + rows + '</tbody><tfoot><tr><td colspan="3"><b>Total</b> <span class="muted">latent ' + esc(fxSigned(t.fxUnrealized, 0)) + ' · ventes ' + esc(fxSigned(t.fxRealized, 0)) + ' · dividendes ' + esc(fxSigned(t.fxDividends, 0)) + '</span></td><td class="r sens"><b class="' + fxTone(t.fxTotal, 1000) + '">' + esc(fxSigned(t.fxTotal, 0)) + '</b></td></tr></tfoot></table></div>' +
    '<p class="hint" style="margin-top:6px">Impact cumulé = positions détenues (latent) + ventes réalisées + dividendes étrangers reçus. « ≈ » : une partie des taux est estimée (taux historique BCE) faute du taux du courtier. Cliquez une devise pour le détail.</p><p class="hint" id="fxCov">Qualité des taux — opérations : <b>' + cov.b + '</b> au taux du courtier, <b>' + cov.e + '</b> estimée(s) (taux historique BCE), <b>' + cov.m + '</b> sans taux exploitable ; dividendes : <b>' + cov.db + '</b> au taux du courtier, <b>' + cov.de + '</b> estimé(s), <b>' + cov.dm + '</b> non calculable(s).</p></section>';
}
function wireFxSection(host) { $$('#fxCard [data-fxcur]', host).forEach((r) => r.onclick = () => openFxCurrency(r.dataset.fxcur)); }
function openFxCurrency(cur) {
  const sm = Fxp.summary(state, fxCtx()), r = sm.rows.find((x) => x.cur === cur); if (!r) return; const sg = (v) => (v == null ? '—' : '<b class="' + fxTone(v, 1000) + '">' + esc(fxSigned(v)) + '</b>');
  const pos = r.positions.map((p) => '<tr data-fx="' + esc(p.id) + '" style="cursor:pointer"><td>' + esc(p.name) + '</td><td class="r">' + (p.fxGain == null ? '<span class="muted">' + esc(p.why || 'n/d') + '</span>' : sg(p.fxGain)) + '</td></tr>').join('');
  const sells = r.sells.map((s) => '<tr><td>' + esc(s.name) + '<div class="dg-note">' + esc(fmtDate(s.date)) + '</div></td><td class="r">' + sg(s.fxImpact) + '</td></tr>').join(''), divs = r.divs.map((d) => '<tr><td>' + esc(d.name) + '<div class="dg-note">' + esc(fmtDate(d.date)) + '</div></td><td class="r">' + sg(d.impact) + '</td></tr>').join('');
  const blk = (title, total, body) => (body ? '<h3 style="margin:12px 0 4px;font-size:14px">' + title + ' <span class="muted" style="font-weight:400">' + sg(total) + '</span></h3><div class="tbl-wrap"><table class="tbl"><tbody>' + body + '</tbody></table></div>' : '');
  openModal('<h2>' + esc(cur) + ' — détail du change</h2><div class="sub">Taux actuel : ' + (r.nowRate ? '1 € = ' + fxRate(r.nowRate) + ' ' + esc(cur) : 'indisponible') + ' · exposition ' + esc(fmtMoney(r.exposure, baseCur(), { d: 0 })) + ' · impact cumulé ' + sg(r.total) + (r.estimated ? ' <span class="muted">(≈ en partie estimé)</span>' : '') + '</div>' + blk('Positions détenues (latent)', r.fxUnrealized, pos) + blk('Ventes réalisées', r.fxRealized, sells) + blk('Dividendes reçus', r.fxDividends, divs) +
    '<div class="modal-actions"><span class="hint">Cliquez une position pour son détail complet.</span><button class="btn primary" type="button" data-close>Fermer</button></div>', { wide: true });
}

/* Carte du portefeuille : résultat des actions / du change / total. */
function fxKpiHtml(ids) {
  if (baseCur() !== 'EUR') return '';
  const hs = (state.holdings || []).filter((h) => (!ids || ids.has(h.id)) && (h.currency || 'EUR') !== 'EUR' && num0(h.quantity) > 0); if (!hs.length) return '';
  let fx = 0, asset = 0, n = 0, est = false; hs.forEach((h) => { const pf = Fxp.positionFx(state, h, fxCtx()); if (pf.ok) { fx += pf.fxGain; asset += pf.assetGain; n++; if (pf.estimated) est = true; } });
  if (!n) return '';
  return kpiCard('Impact du change', '<span class="' + fxTone(fx, 1000) + '">' + (est ? '≈ ' : '') + esc(fxSigned(fx, 0)) + '</span>', 'Positions en devises (' + n + '/' + hs.length + ') : actions ' + esc(fxSigned(asset, 0)) + ' · change ' + esc(fxSigned(fx, 0)) + ' · total ' + esc(fxSigned(asset + fx, 0)));
}
const num0 = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };

/* Positions clôturées : impact du change cumulé de leurs ventes (clic = détail). */
function fxClosedCell(a) {
  if ((a.currency || 'EUR') === 'EUR' || baseCur() !== 'EUR') return '<span class="muted">—</span>';
  const pf = Fxp.positionFx(state, a, fxCtx()); if (!pf.available || !(pf.sells || []).length) return '<span class="muted">—</span>';
  const v = pf.sells.reduce((s, x) => s + (x.fxImpact || 0), 0), est = pf.sells.some((x) => x.estimated);
  return '<button type="button" class="fxc ' + fxTone(v, 1000) + '" data-fx="' + esc(a.id) + '"><b>' + (est ? '≈ ' : '') + esc(fxSigned(v, 0)) + '</b><small>' + esc(pf.cur) + '</small></button>';
}
