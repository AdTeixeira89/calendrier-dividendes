/* ==================================================================
   settings.js — Paramètres : compte, affichage, données de marché,
   sauvegarde, sécurité de l'appareil, rappels.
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
  const dataSrc = '<div class="field"><label for="sRelay">Adresse du relais de données (Yahoo Finance)</label><input type="text" id="sRelay" value="' + esc(s.relayUrl) + '" placeholder="https://…workers.dev"><span class="hint">Fournit nom, devise et historique des dividendes (date de détachement et montant par titre). Ne fournit ni date de paiement, ni retenue fiscale : saisissez-les à la main ou importez vos transactions.</span></div>' +
    '<div class="btn-row"><button class="btn" type="button" id="sTest">Tester le relais</button><button class="btn" type="button" id="sRefresh">' + icon('refresh') + 'Actualiser tous les actifs</button></div><div class="hint" id="sRelayMsg" style="margin-top:8px">' + esc(marketLine()) + '</div>' +
    '<label class="chk" style="margin-top:8px"><input type="checkbox" id="sNews" ' + (s.news !== false ? 'checked' : '') + '><span>Accueil : actualités de mes actifs (Yahoo Finance, gratuit ; panneau à droite sur ordinateur). Nécessite le relais à jour.</span></label>' +
    '<label class="chk" style="margin-top:8px"><input type="checkbox" id="sNewsFr" ' + (s.newsFr !== false ? 'checked' : '') + '><span>Traduire automatiquement les titres des actualités en français (service de traduction public de Google via le relais : seuls les titres des articles sont envoyés).</span></label>' +
    '<label class="chk" style="margin-top:8px"><input type="checkbox" id="sAuto" ' + (s.autoRefresh ? 'checked' : '') + '><span>Actualiser automatiquement les cours (à l\'ouverture, quand vous revenez, et régulièrement si l\'application reste ouverte)</span></label>' +
    '<div class="field" style="margin-top:6px"><label for="sAutoMin">Actualiser si les dernières données ont plus de…</label><select id="sAutoMin">' + REFRESH_CHOICES.map((m) => opt(String(m), m < 60 ? m + ' minutes' : m === 60 ? '1 heure' : (m / 60) + ' heures', refreshEveryMin() === m)).join('') + '</select><div class="hint">Plus c\'est court, plus les cours sont à jour, mais plus le relais est sollicité (limite gratuite de Cloudflare : 100 000 requêtes par jour, très largement suffisante). Les cours ne sont jamais actualisés application fermée.</div></div>';
  const BG = [['aurore', 'Selon le thème', 'linear-gradient(135deg,#2fbf84,#3b8fdc 55%,#8c64e6)'], ['emeraude', 'Émeraude', 'linear-gradient(135deg,#10b981,#14b8a6 55%,#84cc16)'], ['saphir', 'Saphir', 'linear-gradient(135deg,#3b82f6,#6366f1 55%,#0ea5e9)'], ['or', 'Or', 'linear-gradient(135deg,#eab308,#f59e0b 55%,#17a064)'], ['aucun', 'Sobre', 'linear-gradient(135deg,#eef1f4,#dde3e9)']];
  const PAL = PALETTES.map((x) => '<button type="button" class="pal-card ' + (((s.palette || 'emeraude') === x[0]) ? 'on' : '') + '" data-pal="' + x[0] + '" aria-pressed="' + ((s.palette || 'emeraude') === x[0]) + '"><div class="pal-prevs"><div class="pal-prev" data-palette="' + x[0] + '" data-theme="light"><b></b><i></i><span></span></div><div class="pal-prev" data-palette="' + x[0] + '" data-theme="dark"><b></b><i></i><span></span></div></div>' + x[1] + '</button>').join('');
  const th = s.theme || 'auto';
  const look = '<div class="lbl-s" style="margin-bottom:6px">Thème</div><div class="pal-grid" id="sPal">' + PAL + '</div>' +
    '<div class="field"><label for="sTheme">Mode</label><select id="sTheme">' + opt('auto', 'Automatique', th === 'auto') + opt('light', 'Jour', th === 'light') + opt('dark', 'Nuit', th === 'dark') + '</select></div>' +
    '<div class="field' + (th === 'auto' ? '' : ' hide') + '" id="sAutoByBox"><label for="sAutoBy">Le mode automatique suit…</label><select id="sAutoBy">' + opt('system', 'le réglage de l\'appareil (clair / sombre)', (s.autoBy || 'system') === 'system') + opt('hours', 'l\'heure : jour de 7 h à 19 h, nuit le reste du temps', s.autoBy === 'hours') + '</select></div>' +
    '<div class="field"><label for="sNav">Menu de navigation (ordinateur et tablette)</label><select id="sNav">' + opt('top', 'En haut, aligné (graphiques plus larges)', (s.navLayout || 'top') === 'top') + opt('menu', 'Menu à cliquer (☰), pleine largeur', s.navLayout === 'menu') + opt('side', 'Colonne à gauche (classique)', s.navLayout === 'side') + '</select></div>' +
    '<div class="lbl-s" style="margin-bottom:8px">Fond de page</div><div class="swatches" id="sBg">' + BG.map((b) => '<button type="button" class="swatch ' + ((s.bg || 'aurore') === b[0] ? 'on' : '') + '" data-bg="' + b[0] + '" aria-pressed="' + ((s.bg || 'aurore') === b[0]) + '"><i style="background:' + b[2] + '"></i>' + b[1] + '</button>').join('') + '</div>';
  const display = '<div class="row2"><div class="field"><label for="sBase">Devise d\'affichage des totaux</label><select id="sBase">' + CURRENCIES.map((c) => opt(c, c, c === baseCur())).join('') + '</select><span class="hint">Taux de change BCE ' + (fx.date ? '(du ' + esc(fmtDate(fx.date)) + ')' : '(indisponibles pour le moment)') + '.</span></div>' +
    '<div class="field"><label for="sMode">Revenus affichés par défaut</label><select id="sMode">' + opt('gross', 'Bruts (avant retenue)', incomeMode() === 'gross') + opt('net', 'Nets (après retenue, si connue)', incomeMode() === 'net') + '</select></div></div>' +
    '<label class="chk"><input type="checkbox" id="sLogos" ' + (s.autoLogos !== false ? 'checked' : '') + '><span>Afficher les logos des sociétés (services publics Parqet et FMP Images : seuls le ticker ou l\'ISIN sont transmis, jamais vos quantités)</span></label>' +
    '<label class="chk"><input type="checkbox" id="sTicker" ' + (s.tickerAuto ? 'checked' : '') + '><span>Défilement automatique du bandeau des prochains versements</span></label>' +
    '<div class="btn-row" style="margin-top:10px"><button class="btn" type="button" id="sAcc">Gérer les portefeuilles</button><button class="btn" type="button" id="sCols">Réinitialiser les colonnes des tableaux</button></div>';
  const backup = '<div class="btn-row"><button class="btn" type="button" id="sExport">' + icon('download') + 'Exporter une sauvegarde (JSON)</button><button class="btn" type="button" id="sImport">' + icon('upload') + 'Importer une sauvegarde</button><button class="btn" type="button" id="sAudit">Audit des positions (lecture seule)</button></div>' +
    '<div class="hint" style="margin-top:8px">Le fichier exporté n\'est pas chiffré (il contient vos positions et versements) : gardez-le en lieu sûr.<br>Stockage durable sur cet appareil : ' + (Vault.isPersisted() ? 'activé ✓' : 'non garanti — installez l\'app sur l\'écran d\'accueil') + '.</div>';
  const security = '<p class="muted" style="margin:0 0 10px">' + (Vault.hasPin() ? '🔒 Un code protège l\'ouverture de l\'application sur cet appareil (données locales chiffrées).' : '🔓 Aucun code de verrouillage sur cet appareil.') + '</p><button class="btn" type="button" id="sPin">Code de verrouillage…</button>';
  const bc = baseCur();
  const cashRows = state.accounts.map((a) => {
    const c = a.cash || {}, bal = Engine.cashBalance(state, a, todayISO()), shown = bal.amount > 0 ? String(bal.amount).replace('.', ',') : '';
    const detail = bal.base > 0 || bal.deposits > 0 || bal.spent > 0 || bal.received > 0 || bal.divs > 0 ? 'Solde calculé : ' + fmtMoney(bal.base, bc) + ' saisis' + (c.asOf ? ' le ' + esc(fmtDate(c.asOf)) : '') + (bal.depositsN ? ' + ' + bal.depositsN + ' versement(s) = ' + fmtMoney(bal.deposits, bc) : '') + (bal.receivedN ? ' + ' + bal.receivedN + ' vente(s) = ' + fmtMoney(bal.received, bc) : '') + (bal.divsN ? ' + ' + bal.divsN + ' dividende(s) = ' + fmtMoney(bal.divs, bc) : '') + (bal.spentN ? ' − ' + bal.spentN + ' achat(s) = ' + fmtMoney(bal.spent, bc) : '') + (bal.short > 0 ? ' · <b>solde insuffisant : manque ' + fmtMoney(bal.short, bc) + '</b>' : '') : '';
    return '<div class="cash-row" data-acc="' + esc(a.id) + '" style="margin:0 0 14px"><div class="lbl-s" style="margin-bottom:6px"><b>' + esc(a.name) + '</b></div>' +
    '<div class="row2">' + fld('Liquidités actuelles (' + esc(bc) + ')', '<input type="text" inputmode="decimal" class="cs-amt" value="' + esc(shown) + '" data-shown="' + esc(shown) + '" placeholder="0">', detail || (c.asOf ? 'saisi le ' + esc(fmtDate(c.asOf)) : ''), '') + fld('Versement automatique par mois (' + esc(bc) + ')', '<input type="text" inputmode="decimal" class="cs-mo" value="' + esc(c.monthly > 0 ? String(c.monthly).replace('.', ',') : '') + '" placeholder="0">', c.monthly > 0 ? '= ' + esc(fmtMoney(c.monthly * 12, bc, { d: 0 })) + ' par an' : '', '') + '</div>' +
    '<div class="row2">' + fld('Jour du versement (dans le mois)', '<input type="text" inputmode="numeric" class="cs-day" value="' + esc(c.monthlyDay > 0 ? String(c.monthlyDay) : '') + '" placeholder="1">', c.monthly > 0 ? (bal.next ? 'prochain versement : ' + esc(fmtDate(bal.next)) : '') : 'ex. 4 = le 4 de chaque mois', '') + '<div></div></div>' +
    '<label class="chk"><input type="checkbox" class="cs-inc"' + (c.include === true ? ' checked' : '') + '><span>Compter ces liquidités dans la valeur du portefeuille</span></label></div>'; }).join('');
  const cash = '<details class="cash-det"' + (state.accounts.some((a) => a.cash && (a.cash.amount > 0 || a.cash.monthly > 0)) ? ' open' : '') + '><summary class="muted" style="cursor:pointer">Liquidités et versements mensuels (facultatif)</summary><div style="margin-top:10px"><div class="hint" style="margin-bottom:10px">Indiquez les liquidités (espèces) de chaque portefeuille et, si vous en avez un, le versement mensuel et son jour : le montant est <b>ajouté automatiquement</b> chaque mois (à partir de la saisie, sans rattrapage), et chaque <b>achat saisi dans l\'application</b> (prix × quantité + frais) est <b>déduit</b> du solde ; le produit net de chaque <b>vente</b> et de chaque <b>dividende reçu</b> saisi y est <b>ajouté</b>. Les liquidités ne comptent <b>jamais</b> dans la plus-value ni dans la performance ; seulement, si la case est cochée, dans la valeur du portefeuille affichée sur l\'accueil.</div>' + cashRows + '</div></details>';
  const mg = Ledger.marginOf(state), fnum = (x) => String(x).replace('.', ',');
  const margin = '<div class="hint" style="margin-bottom:10px">Sous ces écarts, une position est considérée <b>cohérente</b> : le rapport d\'audit et le contrôle de l\'historique ne la signalent plus. Cela ne change <b>aucun calcul</b> (quantités, prix de revient, résultats) ; seul ce qui est signalé change. Un titre entier manquant est toujours signalé.</div>' +
    '<div class="row2">' + fld('Marge sur le prix de revient (%)', '<input type="text" inputmode="decimal" id="sMarPru" value="' + esc(fnum(Math.round(mg.pru * 1000) / 10)) + '">', 'Par défaut 5 % : frais d\'achat comptés ou non selon le courtier.', 'sMarPru') + fld('Marge sur la quantité (titres)', '<input type="text" inputmode="decimal" id="sMarQty" value="' + esc(fnum(mg.qty)) + '">', 'Par défaut 0,01 : arrondi à 2 décimales d\'un courtier.', 'sMarQty') + '</div>';
  const dca = state.settings.dca || {}, dcaBox = '<label class="chk"><input type="checkbox" id="sDcaOn"' + (dca.on ? ' checked' : '') + '><span>Me rappeler d\'importer mon relevé après chaque exécution de mon plan d\'épargne</span></label>' +
    fld('Jours du mois des exécutions', '<input type="text" inputmode="numeric" id="sDcaDays" value="' + esc((dca.days || [2, 16]).join(', ')) + '" placeholder="2, 16">', 'Ex. « 2, 16 » : le 2 et le 16 de chaque mois. Le rappel apparaît dans la cloche le lendemain si les achats ne sont pas encore importés. Rien n\'est créé automatiquement.', 'sDcaDays');
  const notif = '<p class="muted" style="margin:0 0 10px" id="nStatus">' + esc(notifStatusText()) + '</p><div class="btn-row"><button class="btn" type="button" id="nEnable">Activer les rappels</button><button class="btn" type="button" id="nIcs">Ajouter à l\'agenda (.ics)</button></div>';
  host.innerHTML = pageHead('Paramètres', 'Compte, préférences d\'affichage et gestion des données') +
    (account ? sec('Compte utilisateur', 'Retrouvez vos données sur tous vos appareils.', account) : '') + sec('Apparence', 'Mode et thème de fond de l\'application.', look) + sec('Affichage', '', display) + sec('Données de marché', 'Source unique des historiques de dividendes (aucune clé API requise).', dataSrc) +
    (Vault.hasPin() ? sec('Verrouillage', '', security) : '') + sec('Sauvegarde et import', 'Vos données sont enregistrées sur cet appareil. Exportez-les pour les conserver ou les changer d\'appareil.', backup) + sec('Liquidités', '', cash) + sec('Plan d\'épargne', 'Rappel d\'import (Trade Republic…).', dcaBox) + sec('Marge d\'erreur des contrôles', 'Écarts tolérés avant de signaler une anomalie.', margin) + sec('Rappels de versement', '', notif) +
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
  $('#sNews', host).onchange = (e) => { state.settings.news = e.target.checked; saveState(); };
  $('#sNewsFr', host).onchange = (e) => { state.settings.newsFr = e.target.checked; saveState(); };
  $('#sAuto', host).onchange = (e) => { state.settings.autoRefresh = e.target.checked; saveState(); };
  if ($('#sAutoMin', host)) $('#sAutoMin', host).onchange = (e) => { state.settings.autoRefreshMin = Number(e.target.value); saveState(); toast('Actualisation automatique : si les données ont plus de ' + e.target.selectedOptions[0].textContent + '.', { ms: 3500 }); };
  $('#sBase', host).onchange = (e) => { state.settings.baseCurrency = e.target.value; saveState(); renderPage(); };
  $('#sMode', host).onchange = (e) => { state.settings.incomeMode = e.target.value; saveState(); toast('Préférence enregistrée.'); };
  $('#sLogos', host).onchange = (e) => { state.settings.autoLogos = e.target.checked; saveState(); renderPage(); };
  $('#sTheme', host).onchange = (e) => { state.settings.theme = e.target.value; saveState(); applyAppearance(); const bx = $('#sAutoByBox', host); if (bx) bx.classList.toggle('hide', e.target.value !== 'auto'); };
  { const ab = $('#sAutoBy', host); if (ab) ab.onchange = (e) => { state.settings.autoBy = e.target.value; saveState(); applyAppearance(); }; }
  $$('#sPal [data-pal]', host).forEach((b) => { b.onclick = () => { state.settings.palette = b.dataset.pal; saveState(); applyAppearance(); $$('#sPal [data-pal]', host).forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); }); }; });
  if ($('#sNav', host)) $('#sNav', host).onchange = (e) => { state.settings.navLayout = e.target.value; saveState(); applyAppearance(); };
  $$('#sBg [data-bg]', host).forEach((b) => b.onclick = () => { state.settings.bg = b.dataset.bg; saveState(); applyAppearance(); $$('#sBg .swatch', host).forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); });
  $('#sTicker', host).onchange = (e) => { state.settings.tickerAuto = e.target.checked; saveState(); };
  on('sAcc', openAccountsModal);
  on('sCols', () => { state.settings.columns = {}; saveState(); toast('Colonnes réinitialisées.'); });
  on('sExport', exportData);
  on('sAudit', openPositionsAudit);
  on('sImport', async () => { const f = await pickFile('application/json,.json'); if (f) importBackup(f); });
  on('sPin', openSecurityModal);
  { const saveDca = () => { const days = ($('#sDcaDays', host).value || '').split(/[^0-9]+/).map(Number).filter((x) => x >= 1 && x <= 28); state.settings.dca = { on: $('#sDcaOn', host).checked, days: Array.from(new Set(days)).sort((a, b) => a - b) }; saveState(); collectGlobalNotices(); };
    ['sDcaOn', 'sDcaDays'].forEach((id) => { const e = $('#' + id, host); if (e) e.addEventListener('change', saveDca); }); }
  { const saveMargin = () => { const p = numOrNull($('#sMarPru', host).value), q = numOrNull($('#sMarQty', host).value); state.settings.margin = { pru: p !== null && p >= 0 ? p / 100 : null, qty: q !== null && q >= 0 ? q : null }; saveState(); renderPageSoft(); };
    ['sMarPru', 'sMarQty'].forEach((id) => { const e = $('#' + id, host); if (e) e.addEventListener('change', saveMargin); }); }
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
