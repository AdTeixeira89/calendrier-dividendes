/* ==================================================================
   settings.js — Paramètres : Apparence, Affichage, Mes comptes, Données,
   Rappels de dividendes, Compte et sécurité, Avancé (replié).
   (Liquidités et plan d'épargne : voir cashPlanHtml, dans Portefeuille.)
   ================================================================== */

function renderSettings(host) {
  const u = Cloud.user(), cfgd = Cloud.configured(), s = state.settings;
  const sec = (title, sub, body) => '<section class="card settings-sec"><h3>' + title + '</h3>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + body + '</section>';
  let account;
  if (u) {
    account = '<dl class="kv"><dt>Adresse e-mail</dt><dd>' + esc(u.email) + '</dd><dt>Vérification</dt><dd>' + (u.emailVerified ? 'Adresse vérifiée' : 'Non vérifiée') + '</dd><dt>Synchronisation</dt><dd>' + esc(view.sync.msg || 'Compte connecté') + '</dd></dl>' +
      '<div class="btn-row" style="margin-top:12px"><button class="btn" type="button" id="sSync">' + icon('refresh') + 'Synchroniser maintenant</button><button class="btn" type="button" id="sReset">Changer le mot de passe (e-mail)</button>' +
      (u.emailVerified ? '' : '<button class="btn" type="button" id="sVerify">Renvoyer l\'e-mail de vérification</button>') + '<button class="btn" type="button" id="sOut">Se déconnecter</button></div>' +
      '<div class="section-gap"><button class="btn danger sm" type="button" id="sDelAcc">' + icon('trash') + 'Supprimer mon compte et mes données cloud</button><div class="hint" style="margin-top:6px">Irréversible. Les données de cet appareil sont supprimées aussi.</div></div>';
  } else if (cfgd) {
    account = '<div class="notice info">Vous utilisez l\'application sans compte : vos données restent sur cet appareil uniquement.</div><div class="btn-row" style="margin-top:12px"><button class="btn primary" type="button" id="sIn">Se connecter / créer un compte</button></div><div class="hint" style="margin-top:8px">À la connexion, vos données actuelles peuvent être envoyées dans votre compte sans rien perdre.</div>';
  } else {
    account = '';  }
  const PAL = PALETTES.map((x) => '<button type="button" class="pal-card ' + (((s.palette || 'emeraude') === x[0]) ? 'on' : '') + '" data-pal="' + x[0] + '" aria-pressed="' + ((s.palette || 'emeraude') === x[0]) + '"><div class="pal-prevs"><div class="pal-prev" data-palette="' + x[0] + '" data-theme="light"><b></b><i></i><span></span></div><div class="pal-prev" data-palette="' + x[0] + '" data-theme="dark"><b></b><i></i><span></span></div></div>' + x[1] + '</button>').join('');
  const th = s.theme || 'auto';
  // une ligne de réglage : libellé (+ aide courte si utile) à gauche, contrôle à droite (empilés sur téléphone)
  const line = (label, ctl, hint, id, extra) => '<div class="set-line' + (extra ? ' ' + extra : '') + '"' + (id ? ' id="' + id + 'Box"' : '') + '><div class="set-txt"><label' + (id ? ' for="' + id + '"' : '') + '>' + label + '</label>' + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</div><div class="set-ctl">' + ctl + '</div></div>';
  const chk = (id, on, text) => '<label class="chk"><input type="checkbox" id="' + id + '" ' + (on ? 'checked' : '') + '><span>' + text + '</span></label>';
  const look = '<div class="pal-grid" id="sPal">' + PAL + '</div>' +
    line('Mode', '<select id="sTheme">' + opt('auto', 'Automatique', th === 'auto') + opt('light', 'Jour', th === 'light') + opt('dark', 'Nuit', th === 'dark') + '</select>', '', 'sTheme') +
    line('Le mode automatique suit…', '<select id="sAutoBy">' + opt('system', 'l\'appareil', (s.autoBy || 'system') === 'system') + opt('hours', 'l\'heure (jour 7 h – 19 h)', s.autoBy === 'hours') + '</select>', '', 'sAutoBy', th === 'auto' ? '' : 'hide');
  // devises proposées : l'euro, celles réellement utilisées dans vos portefeuilles, la devise choisie et quelques grandes devises
  const usedCur = new Set(['EUR', baseCur(), 'USD', 'GBP', 'CHF', 'CAD', 'JPY']);
  state.holdings.concat(state.archive || []).forEach((h) => { if (/^[A-Z]{3}$/.test(h.currency || '')) usedCur.add(h.currency); });
  state.transactions.forEach((t) => { if (/^[A-Z]{3}$/.test(t.currency || '')) usedCur.add(t.currency); });
  const curList = CURRENCIES.filter((c) => usedCur.has(c)).concat(Array.from(usedCur).filter((c) => CURRENCIES.indexOf(c) < 0));
  const display = line('Devise des totaux', '<select id="sBase">' + curList.map((c) => opt(c, c, c === baseCur())).join('') + '</select>', 'Taux BCE ' + (fx.date ? '(du ' + esc(fmtDate(fx.date)) + ')' : '(indisponibles pour le moment)'), 'sBase') +
    line('Dividendes affichés', '<select id="sMode">' + opt('gross', 'Bruts', incomeMode() === 'gross') + opt('net', 'Nets (si la retenue est connue)', incomeMode() === 'net') + '</select>', '', 'sMode') +
    chk('sHide', !!s.hideNumbers, 'Masquer les montants (aussi avec l\'œil de l\'Accueil)') +
    chk('sLogos', s.autoLogos !== false, 'Logos des sociétés <span class="hint">(seuls le ticker ou l\'ISIN sont transmis)</span>') +
    chk('sTicker', !!s.tickerAuto, 'Défilement automatique du bandeau des prochains versements');
  const accRows = state.accounts.map((a) => '<div class="acc-row" data-id="' + esc(a.id) + '"><input type="text" value="' + esc(a.name) + '" data-rename="' + esc(a.id) + '" aria-label="Nom du portefeuille"><span class="muted">' + state.holdings.filter((h) => h.account === a.id).length + ' actif(s)</span><button class="btn sm icon ghost" type="button" data-del="' + esc(a.id) + '" aria-label="Supprimer ' + esc(a.name) + '" ' + (state.accounts.length <= 1 ? 'disabled' : '') + '>' + icon('trash') + '</button></div>').join('');
  const accounts = '<div id="sAccList">' + accRows + '</div><div class="acc-row acc-add"><input type="text" id="sAccNew" placeholder="Nom du nouveau portefeuille" aria-label="Nom du nouveau portefeuille"><button class="btn primary sm" type="button" id="sAccAdd">Ajouter</button></div>';
  const backup = '<div class="btn-row"><button class="btn" type="button" id="sImportStmt">' + icon('upload') + 'Importer un relevé</button><button class="btn" type="button" id="sRefresh">' + icon('refresh') + 'Actualiser les cours</button><button class="btn" type="button" id="sExport">' + icon('download') + 'Exporter une sauvegarde</button><button class="btn" type="button" id="sImport">Importer une sauvegarde</button></div>' +
    '<div class="notice" style="margin-top:12px">⚠ La sauvegarde exportée (JSON) n\'est pas chiffrée : elle contient vos positions et vos versements. Gardez-la en lieu sûr.</div>' +
    '<div class="hint" style="margin-top:8px" id="sMarketLine">' + esc(marketLine()) + ' · stockage durable sur cet appareil : ' + (Vault.isPersisted() ? 'activé ✓' : 'non garanti (installez l\'app sur l\'écran d\'accueil)') + '.</div>' +
    chk('sAuto', !!s.autoRefresh, 'Actualiser automatiquement les cours (ouverture, retour sur l\'app, puis régulièrement)') +
    line('Actualiser si les données ont plus de…', '<select id="sAutoMin">' + REFRESH_CHOICES.map((m) => opt(String(m), m < 60 ? m + ' minutes' : m === 60 ? '1 heure' : (m / 60) + ' heures', refreshEveryMin() === m)).join('') + '</select>', 'Jamais application fermée.', 'sAutoMin');
  const notif = '<p class="muted" style="margin:0 0 10px" id="nStatus">' + esc(notifStatusText()) + '</p><div class="btn-row"><button class="btn" type="button" id="nEnable">Activer les rappels</button><button class="btn" type="button" id="nIcs">' + 'Ajouter à l\'agenda (.ics)</button></div>';
  const lock = line('Code de verrouillage', '<button class="btn" type="button" id="sPin">' + (Vault.hasPin() ? 'Modifier ou retirer…' : 'Activer…') + '</button>', Vault.hasPin() ? '🔒 Actif : données chiffrées sur cet appareil.' : '🔓 Aucun code sur cet appareil.', 'sPin');
  const mg = Ledger.marginOf(state), fnum = (x) => String(x).replace('.', ',');
  const adv = '<details id="sAdv"><summary>Marge d\'erreur, relais de données, audit des positions…</summary><div class="adv-body">' +
    '<div class="adv-h">Marge d\'erreur des contrôles</div><div class="hint" style="margin-bottom:10px">Sous ces écarts, une position est considérée cohérente. Aucun calcul n\'est modifié ; seuls les signalements changent.</div>' +
    '<div class="row2">' + fld('Prix de revient (%)', '<input type="text" inputmode="decimal" id="sMarPru" value="' + esc(fnum(Math.round(mg.pru * 1000) / 10)) + '">', 'Défaut 5 % (frais selon le courtier).', 'sMarPru') + fld('Quantité (titres)', '<input type="text" inputmode="decimal" id="sMarQty" value="' + esc(fnum(mg.qty)) + '">', 'Défaut 0,01 (arrondi).', 'sMarQty') + '</div>' +
    '<div class="adv-h">Relais de données de marché</div>' +
    '<div class="field"><label for="sRelay">Adresse du relais (Yahoo Finance)</label><input type="text" id="sRelay" value="' + esc(s.relayUrl) + '" placeholder="https://…workers.dev"><span class="hint">Fournit nom, devise et historique des dividendes (ni date de paiement, ni retenue).</span></div>' +
    '<div class="btn-row"><button class="btn" type="button" id="sTest">Tester le relais</button></div><div class="hint" id="sRelayMsg" style="margin-top:8px">' + esc(marketLine()) + '</div>' +
    chk('sNews', s.news !== false, 'Accueil : actualités de mes actifs (via le relais)') + chk('sNewsFr', s.newsFr !== false, 'Traduire les titres en français (seuls les titres sont envoyés)') +
    '<div class="adv-h">Outils</div><div class="btn-row"><button class="btn" type="button" id="sAudit">Audit et réconciliation des positions</button><button class="btn" type="button" id="sCols">Réinitialiser les colonnes des tableaux</button></div>' +
    line('Menu de navigation (ordinateur et tablette)', '<select id="sNav">' + opt('top', 'En haut', (s.navLayout || 'top') === 'top') + opt('menu', 'Menu à cliquer (☰)', s.navLayout === 'menu') + opt('side', 'Colonne à gauche', s.navLayout === 'side') + '</select>', '', 'sNav') +
    '</div></details>';
  const acctSec = account ? sec('Compte et sécurité', 'Retrouvez vos données sur tous vos appareils.', account + '<div class="set-sep"></div>' + lock) : sec('Compte et sécurité', '', lock);
  host.innerHTML = pageHead('Paramètres', 'Apparence, comptes, données et sécurité') +
    sec('Apparence', '', look) + sec('Affichage', '', display) + sec('Mes comptes', 'Portefeuilles auxquels sont rattachés vos actifs.', accounts) + sec('Données', '', backup) +
    sec('Rappels de dividendes', '', notif) + acctSec + sec('Avancé', '', adv) +
    '<p class="hint" style="text-align:center;margin-top:18px">StockPilot · build ' + APP_BUILD + ' · ' + (Cloud.configured() ? 'synchronisation activée' : 'données sur cet appareil') + '</p>';
  wireDo(host);
  const on = (id, fn) => { const e = $('#' + id, host); if (e) e.onclick = fn; };
  on('sIn', () => showAuth('in'));
  on('sSync', async () => { const ok = await syncNow(); renderSettings(host); toast(ok ? 'Synchronisé.' : 'Synchronisation impossible : ' + (view.sync.msg || 'voir l\'indicateur'), { error: !ok }); });
  on('sReset', async () => { try { await Cloud.resetPassword(u.email); toast('E-mail de réinitialisation envoyé à ' + u.email + '.', { ms: 6000 }); } catch (e) { toast(Cloud.friendly(e), { error: true }); } });
  on('sVerify', async () => { try { await Cloud.sendVerification(); toast('E-mail de vérification envoyé.'); } catch (e) { toast(Cloud.friendly(e), { error: true }); } });
  on('sOut', doLogout);
  on('sDelAcc', deleteAccountFlow);
  on('sTest', async () => { const url = $('#sRelay', host).value.trim().replace(/\/+$/, ''); if (!/^https:\/\//i.test(url)) { $('#sRelayMsg', host).textContent = 'Saisissez une adresse commençant par https://'; return; } state.settings.relayUrl = url; saveState(); $('#sRelayMsg', host).textContent = 'Test en cours…'; try { const a = await market.fetchAsset('AI.PA'); $('#sRelayMsg', host).textContent = '✓ Relais OK — ' + (a.name || 'AI.PA') + ' : ' + a.dividends.length + ' dividende(s) dans l\'historique.'; } catch (e) { $('#sRelayMsg', host).textContent = '✗ ' + e.message; } });
  $('#sRelay', host).onchange = (e) => { state.settings.relayUrl = e.target.value.trim().replace(/\/+$/, ''); saveState(); };
  on('sRefresh', () => refreshMarket(null));
  on('sImportStmt', () => openImport());
  $('#sNews', host).onchange = (e) => { state.settings.news = e.target.checked; saveState(); };
  $('#sNewsFr', host).onchange = (e) => { state.settings.newsFr = e.target.checked; saveState(); };
  $('#sAuto', host).onchange = (e) => { state.settings.autoRefresh = e.target.checked; saveState(); };
  $('#sAutoMin', host).onchange = (e) => { state.settings.autoRefreshMin = Number(e.target.value); saveState(); toast('Actualisation automatique : si les données ont plus de ' + e.target.selectedOptions[0].textContent + '.', { ms: 3500 }); };
  $('#sBase', host).onchange = (e) => { state.settings.baseCurrency = e.target.value; saveState(); renderPage(); };
  $('#sMode', host).onchange = (e) => { state.settings.incomeMode = e.target.value; saveState(); toast('Préférence enregistrée.'); };
  $('#sHide', host).onchange = (e) => { state.settings.hideNumbers = e.target.checked; saveState(); };
  $('#sLogos', host).onchange = (e) => { state.settings.autoLogos = e.target.checked; saveState(); renderPage(); };
  $('#sTheme', host).onchange = (e) => { state.settings.theme = e.target.value; saveState(); applyAppearance(); const bx = $('#sAutoByBox', host); if (bx) bx.classList.toggle('hide', e.target.value !== 'auto'); };
  $('#sAutoBy', host).onchange = (e) => { state.settings.autoBy = e.target.value; saveState(); applyAppearance(); };
  $$('#sPal [data-pal]', host).forEach((b) => { b.onclick = () => { state.settings.palette = b.dataset.pal; saveState(); applyAppearance(); $$('#sPal [data-pal]', host).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); }; });
  $('#sNav', host).onchange = (e) => { state.settings.navLayout = e.target.value; saveState(); applyAppearance(); };
  $('#sTicker', host).onchange = (e) => { state.settings.tickerAuto = e.target.checked; saveState(); };
  $$('#sAccList [data-rename]', host).forEach((i) => i.onchange = () => { const a = state.accounts.find((x) => x.id === i.dataset.rename); if (a && i.value.trim()) { a.name = i.value.trim(); saveState(); renderPage(); } else if (a) i.value = a.name; });
  $$('#sAccList [data-del]', host).forEach((b) => b.onclick = async () => {
    const id = b.dataset.del, n = state.holdings.filter((h) => h.account === id).length, fb = state.accounts.find((a) => a.id !== id); if (!fb) return;
    const c = await confirmDialog({ title: 'Supprimer ce portefeuille ?', body: n ? n + ' actif(s) seront déplacés vers « ' + esc(fb.name) + ' » (aucun actif n\'est supprimé).' : 'Ce portefeuille est vide.', confirmLabel: 'Supprimer', danger: true });
    if (!c.ok) return;
    state.holdings.forEach((h) => { if (h.account === id) h.account = fb.id; }); (state.archive || []).forEach((h) => { if (h.account === id) h.account = fb.id; });
    state.accounts = state.accounts.filter((a) => a.id !== id); if (view.account === id) view.account = 'all';
    saveState(); renderPage();
  });
  { const add = () => { const v = $('#sAccNew', host).value.trim(); if (!v) return; state.accounts.push({ id: uid(), name: v }); saveState(); renderPage(); }; on('sAccAdd', add); $('#sAccNew', host).onkeydown = (e) => { if (e.key === 'Enter') add(); }; }
  on('sCols', () => { state.settings.columns = {}; saveState(); toast('Colonnes réinitialisées.'); });
  on('sExport', exportData);
  on('sAudit', openPositionsAudit);
  on('sImport', async () => { const f = await pickFile('application/json,.json'); if (f) importBackup(f); });
  on('sPin', openSecurityModal);
  { const saveMargin = () => { const p = numOrNull($('#sMarPru', host).value), q = numOrNull($('#sMarQty', host).value); state.settings.margin = { pru: p !== null && p >= 0 ? p / 100 : null, qty: q !== null && q >= 0 ? q : null }; saveState(); renderPageSoft(); };
    ['sMarPru', 'sMarQty'].forEach((id) => { const e = $('#' + id, host); if (e) e.addEventListener('change', saveMargin); }); }
  on('nEnable', async () => { await enableNotifications(); const st = $('#nStatus', host); if (st) st.textContent = notifStatusText(); });
  on('nIcs', downloadICS);
}

async function deleteAccountFlow() {
  const u = Cloud.user(); if (!u) return;
  const m = openModal('<h2>Supprimer mon compte ?</h2><div class="sub">Votre compte et <b>toutes vos données cloud</b> seront supprimés définitivement, ainsi que les données de cet appareil. Exportez d\'abord une sauvegarde si vous souhaitez les conserver.</div>' +
    fld('Mot de passe', '<input type="password" id="dPwd" autocomplete="current-password">', '', 'dPwd') + '<div id="dErr" class="notice err hide"></div>' +
    '<div class="modal-actions"><button class="btn" type="button" id="dExp">Exporter une sauvegarde</button><div class="btn-row"><button class="btn" type="button" data-close>Annuler</button><button class="btn danger" type="button" id="dGo">Supprimer définitivement</button></div></div>');
  $('#dExp', m).onclick = exportData;
  $('#dGo', m).onclick = async () => {
    const e = $('#dErr', m); e.classList.add('hide');
    try { await Cloud.deleteAccount($('#dPwd', m).value); }
    catch (ex) { e.textContent = Cloud.friendly(ex); e.classList.remove('hide'); return; }
    closeModal(); state = defaultState(); state.settings.relayUrl = CFG.relayUrl || ''; Vault.write(JSON.stringify(state)); localStorage.removeItem('dca_guest');
    toast('Compte supprimé.'); showAuth('in');
  };
}

/* Code de verrouillage de l'appareil (chiffrement local, voir vault.js) */
function openSecurityModal() {
  const pin = Vault.hasPin();
  const inp = (id, label) => fld(label, '<input type="password" id="' + id + '" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off">', '', id);
  const m = openModal('<h2>Code de verrouillage</h2><div class="sub">' + (pin ? '🔒 Actif : les données stockées sur cet appareil sont chiffrées.' : '🔓 Aucun code : l\'app s\'ouvre directement.') + '</div>' +
    (pin ? inp('cCur', 'Code actuel') : '') + inp('cNew', 'Nouveau code (4 à 8 chiffres, 6 recommandé)') + inp('cNew2', 'Confirmer le nouveau code') +
    '<p class="hint" style="color:var(--warn)">⚠ Le code ne peut pas être récupéré. Avec un compte connecté, vos données restent dans le cloud ; sinon exportez une sauvegarde.</p>' +
    '<div id="cErr" class="notice err hide"></div><div class="btn-row"><button class="btn primary" type="button" id="cSet">' + (pin ? 'Changer le code' : 'Activer le code') + '</button></div>' +
    (pin ? '<div class="sec">Retirer le code</div>' + inp('cRm', 'Code actuel') + '<button class="btn" type="button" id="cRemove">Retirer le code</button>' : '') +
    '<div class="modal-actions"><span></span><button class="btn" type="button" data-close>Fermer</button></div>');
  const err = (t) => { const e = $('#cErr', m); e.textContent = t; e.classList.toggle('hide', !t); };
  const valid = (v) => /^\d{4,8}$/.test(v);
  $('#cSet', m).onclick = async () => {
    const n1 = $('#cNew', m).value.trim(), n2 = $('#cNew2', m).value.trim();
    if (!valid(n1)) return err('Le code doit comporter 4 à 8 chiffres.');
    if (n1 !== n2) return err('Les deux codes ne correspondent pas.');
    if (pin) { try { await Vault.verifyPin($('#cCur', m).value.trim()); } catch (e) { return err('Code actuel incorrect.'); } }
    await Vault.setPin(n1, JSON.stringify(state)); snapshotForWorker(); toast(pin ? 'Code modifié.' : 'Code activé.'); closeModal(); renderPage();
  };
  if (pin) $('#cRemove', m).onclick = async () => {
    try { await Vault.verifyPin($('#cRm', m).value.trim()); } catch (e) { return err('Code actuel incorrect.'); }
    await Vault.removePin(JSON.stringify(state)); snapshotForWorker(); toast('Code retiré.'); closeModal(); renderPage();
  };
}
