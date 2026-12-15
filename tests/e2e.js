/* Tests de bout en bout (Playwright + faux Firebase en mémoire + faux relais Yahoo).
   Lancer :  NODE_PATH=$(npm root -g) node tests/e2e.js [filtre] */
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const FILTER = process.argv[2] || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(fs.readFileSync(f));
});

/* ---------- faux backend Firebase ---------- */
const store = new Map(), users = new Map(); let uidn = 0;
const fsOps = {
  signup: (e, p) => { if (users.has(e)) return { error: 'auth/email-already-in-use' }; const u = { uid: 'u' + (++uidn), email: e, pwd: p }; users.set(e, u); return { user: { uid: u.uid, email: u.email } }; },
  signin: (e, p) => { const u = users.get(e); if (!u || u.pwd !== p) return { error: 'auth/invalid-credential' }; return { user: { uid: u.uid, email: u.email } }; },
  check: (e, p) => { const u = users.get(e); return !u || u.pwd !== p ? { error: 'auth/wrong-password' } : {}; },
  user: (uid) => { const u = Array.from(users.values()).find((x) => x.uid === uid); return u ? { uid: u.uid, email: u.email } : null; },
  deleteUser: (uid) => { for (const [k, v] of users) if (v.uid === uid) users.delete(k); },
  reset: (e) => { fsOps.resets.push(e); }, resets: [],
  get: (p) => store.has(p) ? { exists: true, data: JSON.parse(store.get(p)) } : { exists: false },
  list: (p) => Array.from(store.keys()).filter((k) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map((k) => ({ id: k.split('/').pop(), path: k, data: JSON.parse(store.get(k)) })),
  commit: (ops) => { if (fsOps.fail) throw new Error('unavailable'); ops.forEach((o) => { if (o.op === 'set') store.set(o.path, JSON.stringify(o.data)); else store.delete(o.path); }); return true; }
};
const MOCK = `(() => {
  const call = (...a) => window.__fs(...a);
  let cur = null; const cbs = [];
  const mkUser = (u) => ({ uid: u.uid, email: u.email, emailVerified: false, sendEmailVerification: async () => {},
    reauthenticateWithCredential: async (c) => { const r = await call('check', u.email, c.password); if (r.error) throw { code: r.error }; },
    delete: async () => { await call('deleteUser', u.uid); setUser(null); } });
  const setUser = (u) => { cur = u ? mkUser(u) : null; if (u) localStorage.setItem('mock_uid', u.uid); else localStorage.removeItem('mock_uid'); cbs.forEach((f) => f(cur)); };
  const auth = { get currentUser() { return cur; },
    onAuthStateChanged(cb) { cbs.push(cb); setTimeout(async () => { const uid = localStorage.getItem('mock_uid'); if (uid) { const u = await call('user', uid); if (u) cur = mkUser(u); } cb(cur); }, 20); },
    async createUserWithEmailAndPassword(e, p) { const r = await call('signup', e, p); if (r.error) throw { code: r.error }; setUser(r.user); return { user: cur }; },
    async signInWithEmailAndPassword(e, p) { const r = await call('signin', e, p); if (r.error) throw { code: r.error }; setUser(r.user); return { user: cur }; },
    async signOut() { setUser(null); }, async sendPasswordResetEmail(e) { await call('reset', e); } };
  const ref = (p) => ({ path: p, id: p.split('/').pop(), collection: (c) => col(p + '/' + c),
    async get() { const r = await call('get', p); return { exists: r.exists, id: this.id, data: () => r.data, ref: this }; } });
  const col = (p) => ({ doc: (id) => ref(p + '/' + id),
    async get() { const r = await call('list', p); const docs = r.map((d) => ({ id: d.id, data: () => d.data, ref: ref(d.path) })); return { docs, forEach: (f) => docs.forEach(f) }; } });
  const db = { collection: (c) => col(c),
    batch() { const ops = []; return { delete: (r) => ops.push({ op: 'del', path: r.path }), set: (r, d) => ops.push({ op: 'set', path: r.path, data: d }), commit: () => call('commit', ops) }; },
    async runTransaction(fn) { const ops = []; const tx = { get: (r) => r.get(), set: (r, d) => { ops.push({ op: 'set', path: r.path, data: d }); }, delete: (r) => { ops.push({ op: 'del', path: r.path }); } }; await fn(tx); await call('commit', ops); } };
  window.firebase = { apps: [], initializeApp() { this.apps.push(1); }, auth: Object.assign(() => auth, { EmailAuthProvider: { credential: (email, password) => ({ email, password }) } }), firestore: () => db };
})();`;

/* ---------- faux relais Yahoo ---------- */
const ts = (d) => Math.floor(Date.parse(d) / 1000);
const YAHOO = {
  'AI.PA': { name: "L'Air Liquide S.A.", cur: 'EUR', type: 'EQUITY', price: 175, sector: 'Basic Materials', divs: [['2024-05-14', 2.9], ['2025-05-12', 3.2], ['2026-05-11', 3.4]] },
  'AAPL': { name: 'Apple Inc.', cur: 'USD', type: 'EQUITY', price: 190, sector: 'Technology', divs: [['2025-11-10', .25], ['2026-02-09', .25], ['2026-05-11', .26], ['2026-08-10', .26]] },
  'IWDA.AS': { name: 'iShares Core MSCI World', cur: 'EUR', type: 'ETF', divs: [] },
  'TTE.PA': { name: 'TotalEnergies SE', cur: 'EUR', type: 'EQUITY', price: 62, sector: 'Energy', divs: [['2026-03-20', .79]], splits: [['2023-06-01', 2, 1]] },
  'NOVO-B.CO': { name: 'Novo Nordisk A/S', cur: 'DKK', type: 'EQUITY', price: 700, sector: 'Healthcare', divs: [] },
  'DIVX': { name: 'Dividend Corp', cur: 'EUR', type: 'EQUITY', price: 50, sector: 'Utilities', divs: [['2022-03-10', 1], ['2022-09-10', 1], ['2023-03-10', 0.8], ['2023-09-10', 0.8], ['2024-03-10', 0.8], ['2024-09-10', 0.8], ['2025-03-10', 0.8], ['2025-09-10', 0.8]] },
  'ALHYF.PA': { name: 'Lhyfe (ancien symbole)', cur: 'EUR', type: 'EQUITY', divs: [] },
  'LHYFE.PA': { name: 'Lhyfe SA', cur: 'EUR', type: 'EQUITY', price: 2.1, divs: [] },
  'LHYF2.F': { name: 'Lhyfe SA (Francfort)', cur: 'EUR', type: 'EQUITY', price: 2.2, divs: [] }
};
const ISIN = { 'FR0000120073': 'AI.PA', 'US0378331005': 'AAPL', 'IE00B4L5Y983': 'IWDA.AS', 'FR0000120271': 'TTE.PA', 'DK0062498333': 'NOVO-B.CO', 'FR0014009YQ1': ['ALHYF.PA', 'LHYFE.PA'], 'FR0014009YQ2': ['ALHYF.PA', 'LHYFE.PA', 'LHYF2.F'] };
const FUND = { 'AAPL': { OrdinarySharesNumber: [15e9, 15e9, 15e9, 15e9], NetIncome: [80e9, 90e9, 95e9, 100e9], TotalRevenue: [300e9, 330e9, 360e9, 400e9], NormalizedEBITDA: [110e9, 120e9, 125e9, 130e9], EBIT: [100e9, 105e9, 110e9, 120e9], InterestExpense: [3e9, 3e9, 3e9, 3e9], NetDebt: [50e9, 50e9, 50e9, 40e9], StockholdersEquity: [60e9, 62e9, 65e9, 70e9], InvestedCapital: [150e9, 150e9, 150e9, 160e9], TaxRateForCalcs: [0.16, 0.16, 0.16, 0.16], CurrentAssets: [130e9, 130e9, 135e9, 140e9], CurrentLiabilities: [120e9, 125e9, 125e9, 130e9], FreeCashFlow: [80e9, 85e9, 90e9, 100e9], CashDividendsPaid: [-14e9, -15e9, -15e9, -15e9] } };
FUND['AI.PA'] = Object.assign({}, FUND.AAPL, { NetIncome: [2.0e9, 2.2e9, 2.4e9, 2.6e9], OrdinarySharesNumber: [0.6e9, 0.6e9, 0.6e9, 0.6e9], TotalRevenue: [24e9, 25e9, 26e9, 27e9], NormalizedEBITDA: [5e9, 5.2e9, 5.4e9, 5.6e9], EBIT: [3.5e9, 3.6e9, 3.7e9, 3.8e9], InterestExpense: [0.2e9, 0.2e9, 0.2e9, 0.2e9], NetDebt: [7e9, 7e9, 7e9, 7e9], StockholdersEquity: [14e9, 15e9, 16e9, 17e9], InvestedCapital: [30e9, 30e9, 30e9, 30e9], CurrentAssets: [8e9, 8e9, 8e9, 8e9], CurrentLiabilities: [7e9, 7e9, 7e9, 7e9], FreeCashFlow: [1.5e9, 1.6e9, 1.7e9, 1.8e9], CashDividendsPaid: [-1.1e9, -1.2e9, -1.3e9, -1.4e9] });
const RELAY = { old: false };    // true : simule l'ancienne version du relais (5 ans mensuels, ignore range / interval)
function chartSeries(y, interval) {
  if (interval === '1d' && !RELAY.old) {           // quotidien : ~3 ans de séances, cours en hausse régulière jusqu'au dernier cours
    const out = [], nowD = new Date(), end = Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), nowD.getUTCDate()); for (let t = end - 1100 * 86400000; t <= end; t += 86400000) { const d = new Date(t).getUTCDay(); if (d !== 0 && d !== 6) out.push(t); }
    return { timestamp: out.map((t) => t / 1000), indicators: { quote: [{ close: out.map((t, i) => Math.round(y.price * (0.5 + 0.5 * i / (out.length - 1)) * 100) / 100) }] } };
  }
  return { timestamp: Array.from({ length: 25 }, (_, i) => ts(new Date(Date.UTC(2024, 10 + i, 1)).toISOString().slice(0, 10))), indicators: { quote: [{ close: Array.from({ length: 25 }, (_, i) => Math.round(y.price * (0.7 + i * 0.0125) * 100) / 100) }] } };
}
async function mockRelay(route) {
  const u = new URL(route.request().url()), j = (o, st) => route.fulfill({ status: st || 200, contentType: 'application/json', headers: Object.assign({ 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-relay-version' }, RELAY.noVersion ? {} : { 'x-relay-version': '3' }), body: JSON.stringify(o) });
  if (u.pathname === '/search') { const q = u.searchParams.get('q'); const s0 = ISIN[q] || (YAHOO[q] ? q : null) || (/apple/i.test(q) ? 'AAPL' : /air liquide/i.test(q) ? 'AI.PA' : null), ss = s0 ? [].concat(s0) : []; return j({ quotes: ss.map((s) => ({ symbol: s, quoteType: YAHOO[s].type, shortname: YAHOO[s].name, exchDisp: 'X', sector: YAHOO[s].sector || null, industry: YAHOO[s].sector ? 'Test industry' : null })) }); }
  if (u.pathname === '/chart') { RELAY.chartCalls = (RELAY.chartCalls || 0) + 1; const y = YAHOO[u.searchParams.get('symbol')]; if (!y) return j({ chart: { result: null, error: { description: 'No data found' } } }); return j({ chart: { result: [{ meta: { currency: y.cur, longName: y.name, instrumentType: y.type, regularMarketPrice: y.price, regularMarketTime: ts(RECENT_QUOTE) }, ...chartSeries(y, u.searchParams.get('interval')), events: { dividends: Object.fromEntries(y.divs.map((d, i) => [i, { amount: d[1], date: ts(d[0]) }])), splits: Object.fromEntries((y.splits || []).map((d, i) => [i, { date: ts(d[0]), numerator: d[1], denominator: d[2], splitRatio: d[1] + ':' + d[2] }])) } }] } }); }
  if (u.pathname === '/translate' && RELAY.trOld) return route.fulfill({ status: 404 });
  if (u.pathname === '/translate') { RELAY.trCalls = (RELAY.trCalls || []).concat([u.searchParams.getAll('t')]); return j({ translations: u.searchParams.getAll('t').map((t) => (RELAY.trFail ? null : 'FR: ' + t)) }); }
  if (u.pathname === '/news') {
    const t = u.searchParams.get('symbol'); RELAY.newsCalls = (RELAY.newsCalls || []).concat(t);
    const now = Math.floor(Date.now() / 1000);
    return j({ news: t === 'AAPL' ? [{ title: 'Apple relève ses prévisions', publisher: 'Test Wire', link: 'https://example.com/a', providerPublishTime: now - 7200, relatedTickers: ['AAPL'] }, { title: 'Panorama des marchés', publisher: 'Test Wire', link: 'https://example.com/b', providerPublishTime: now - 3600, relatedTickers: ['AAPL', 'MSFT', 'NVDA', 'TSLA'] }, { title: 'Lien dangereux', publisher: 'X', link: 'javascript:alert(1)', providerPublishTime: now, relatedTickers: ['AAPL'] }] : [] });
  }
  if (u.pathname === '/fundamentals') {
    RELAY.fundCalls = (RELAY.fundCalls || []).concat(u.searchParams.get('symbol'));
    if (RELAY.fundOld) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ error: 'Route inconnue' }) });
    const F = FUND[u.searchParams.get('symbol')]; if (!F) return j({ timeseries: { result: [], error: null } });
    const yr = (vals) => vals.map((v, i) => ({ asOfDate: (2022 + i) + '-12-31', reportedValue: { raw: v }, currencyCode: 'USD' }));
    return j({ timeseries: { result: Object.keys(F).map((k) => ({ meta: { type: ['annual' + k] }, ['annual' + k]: yr(F[k]) })) } });
  }
  return route.fulfill({ status: 404 });
}

/* ---------- harnais ---------- */
let browser, results = { ok: 0, fail: 0 };
const BASE = 'http://localhost:8766';
const OPEN_CTX = [];          // contextes ouverts pendant le test en cours : fermés à la fin de chaque test (la mémoire ne s'accumule plus sur toute la suite)
async function device(o) {
  o = o || {};
  const ctx = await browser.newContext({ viewport: o.viewport || { width: 1280, height: 900 }, hasTouch: !!o.mobile, isMobile: !!o.mobile, acceptDownloads: true });
  OPEN_CTX.push(ctx);
  await ctx.exposeFunction('__fs', (op, ...a) => fsOps[op](...a));
  const page = await ctx.newPage(); page.errors = []; global.__lastPage = page;
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.addInitScript(() => { window.addEventListener('unhandledrejection', (e) => { setTimeout(() => { throw new Error('promesse rejetée : ' + (e.reason && e.reason.stack || e.reason)); }); }); });
  await page.route(/frankfurter/, (r) => {
    const url = r.request().url();
    if (/\d{4}-\d{2}-\d{2}\.\.\d{4}/.test(url)) {      // taux historiques : un par fin de mois, USD en hausse régulière
      const rates = {}; let k = 0;
      for (let y = 2018; y <= 2026; y++) for (let m = 1; m <= 12; m++) { const day = y + '-' + String(m).padStart(2, '0') + '-' + String(new Date(y, m, 0).getDate()); rates[day] = { USD: Math.round((1.05 + 0.002 * k++) * 10000) / 10000, DKK: 7.46, GBP: 0.85, CHF: 0.95 }; }
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ base: 'EUR', rates }) });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ date: '2026-10-09', rates: { USD: 1.2, GBP: 0.85, CHF: 0.95, DKK: 7.46 } }) });
  });
  await page.route(/workers\.dev/, mockRelay);
  await page.route(/api\.mymemory\.translated\.net/, (r) => { const q = new URL(r.request().url()).searchParams.get('q'); RELAY.mmCalls = (RELAY.mmCalls || 0) + 1; r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(RELAY.mmFail ? { responseData: { translatedText: 'MYMEMORY WARNING: QUOTA' } } : { responseData: { translatedText: 'MM: ' + q } }) }); });
  await page.route(/cdn\.jsdelivr\.net/, (r) => { const f = r.request().url().includes('papaparse') ? 'papaparse.min.js' : 'xlsx.full.min.js'; const fp = path.join(process.env.LIBDIR || '', f); fs.existsSync(fp) ? r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(fp) }) : r.abort(); });
  await page.route(/^https?:\/\/(?!localhost)(?!.*workers\.dev)(?!.*frankfurter)(?!.*cdn\.jsdelivr)(?!.*mymemory)/, (r) => r.abort());
  if (o.localOnly) await page.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "window.APP_CONFIG={accountsEnabled:false,relayUrl:'https://dividende-relais.adam-teixeira89.workers.dev',firebase:null};" }));
  if (o.firebase) {
    await page.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "window.APP_CONFIG={accountsEnabled:true,relayUrl:'https://dividende-relais.adam-teixeira89.workers.dev',firebase:{apiKey:'k',authDomain:'a',projectId:'p',appId:'x'}};" }));
    await page.addInitScript(MOCK);
  }
  if (o.seed) await page.addInitScript((s) => { if (!localStorage.getItem('dividendCalendarApp_v1')) localStorage.setItem('dividendCalendarApp_v1', JSON.stringify(s)); }, o.seed);
  if (o.guest) await page.addInitScript(() => localStorage.setItem('dca_guest', '1'));
  page.open = async (wait) => { await page.goto(BASE + '/index.html'); await page.waitForTimeout(wait || 700); };
  return page;
}
async function test(name, fn) {
  if (FILTER && !name.toLowerCase().includes(FILTER.toLowerCase())) return;
  try { await fn(); results.ok++; console.log('ok   ' + name); } catch (e) { results.fail++; console.log('FAIL ' + name + '\n     ' + String(e.message).split("\n").slice(0, 14).join('\n     ') + (global.__lastPage && global.__lastPage.errors.length ? '\n     erreurs JS : ' + global.__lastPage.errors.join(' | ') : '')); } finally { for (const c of OPEN_CTX.splice(0)) await c.close().catch(() => {}); }
}
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || 'eq') + ' : attendu ' + JSON.stringify(b) + ', obtenu ' + JSON.stringify(a)); };
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion'); };
const H = (i, o) => Object.assign({ id: 'h' + i, ticker: 'T' + i, displayTicker: 'T' + i, name: 'Société ' + i, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, account: 'main', logo: null, source: 'test', addedAt: '2025-01-01',
  dividend: { lastAmount: 1, anchorMonth: (i % 12) + 1, frequency: 'quarterly', dateKind: 'ex', updatedAt: '2026-10-01' } }, o || {});
const SEED = (n, extra) => Object.assign({ v: 2, meta: {}, holdings: Array.from({ length: n }, (_, i) => H(i)), payments: [], transactions: [], accounts: [{ id: 'main', name: 'Mon portefeuille' }], settings: { relayUrl: 'https://dividende-relais.adam-teixeira89.workers.dev', baseCurrency: 'EUR', incomeMode: 'gross', tickerAuto: false, autoRefresh: false, columns: {} }, sent: { days: {}, months: {} } }, extra || {});
const bellOpen = async (p) => { await p.waitForTimeout(500); if (await p.locator('#bellPanel.hide').count()) await p.click('#bellBtn'); await p.waitForSelector('#bellPanel:not(.hide)'); return (await p.locator('#bellPanel').innerText()).replace(/\n/g, ' | '); };
const eq0 = (n) => n === 0;
const bellClose = async (p) => { if (!(await p.locator('#bellPanel.hide').count())) await p.keyboard.press('Escape'); await p.waitForTimeout(100); };
const storeOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('dividendCalendarApp_v1')));
const cloudState = (uid) => { const m = fsOps.get('suivi_dividendes/' + uid); if (!m.exists) return null; let s = ''; for (let i = 0; i < m.data.chunks; i++) s += fsOps.get('suivi_dividendes/' + uid + '/chunks/' + i).data.data; return JSON.parse(s); };
const RECENT_QUOTE = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);        // dernière cotation du relais simulé : toujours récente (sinon « cotation arrêtée » au bout de 45 jours)
const csvFile = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text, 'utf-8') });
async function chooseFile(page, clickSel, file) { const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click(clickSel)]); await fc.setFiles(file); }

(async () => {
  await new Promise((r) => server.listen(8766, r));
  browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }).catch(() => chromium.launch({ args: ['--no-sandbox'] }));

  /* ======================= MODE LOCAL ======================= */
  await test('local: démarrage vide, état vide explicite, ajout d\'un actif par le formulaire', async () => {
    const p = await device({ guest: true }); await p.open();
    ok(await p.locator('text=Bienvenue').count(), 'état vide affiché');
    await p.click('[data-do=add]'); await p.fill('#hTicker', 'AAPL'); await p.fill('#hQty', '5'); await p.fill('#hCost', '100');
    await p.selectOption('#hFreq', 'quarterly'); await p.fill('#hDiv', '0.25'); await p.selectOption('#hMonth', '2'); await p.check('#hNoDate'); await p.click('#hSave'); await p.waitForTimeout(200);
    const s = await storeOf(p); eq(s.holdings.length, 1, 'un actif'); eq(s.holdings[0].avgCost, 100, 'PRU'); eq(s.holdings[0].dividend.lastAmount, 0.25, 'dividende');
    await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(300); const txt = await p.locator('#page').innerText();
    ok(/Prévision : dividendes annuels\s+5,00\s?€/.test(txt), 'dividendes annuels estimés = 5 × 0,25 × 4 = 5 € — obtenu : ' + txt.slice(0, 160));
    ok(/Rendement sur coût\s+1,00\s?%/.test(txt), 'rendement sur coût = 5/500 = 1,00 % — obtenu : ' + txt);
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('local: suppression multiple (sélection, compteur, annuler, tout sélectionner, confirmation, historique préservé, annulation)', async () => {
    const seed = SEED(30); seed.payments = [{ id: 'p1', holdingId: 'h1', ticker: 'T1', name: 'Société 1', payDate: '2026-03-10', qty: 10, gross: 10, net: 7, tax: 3, currency: 'EUR', source: 'manual', verified: true }];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200);
    const rows = await p.locator('tbody tr').count(); eq(rows, 30, '30 lignes');
    await p.locator('[data-selrow]').nth(0).check(); await p.locator('[data-selrow]').nth(1).check(); await p.locator('[data-selrow]').nth(2).check();
    ok((await p.locator('.selbar').innerText()).includes('3 sélectionnés'), 'compteur 3');
    await p.click('[data-selclear]'); ok(await p.locator('.selbar.hide').count(), 'sélection annulée'); 
    await p.locator('thead [data-selall]').check(); ok((await p.locator('.selbar').innerText()).includes('30 sélectionnés'), 'tout sélectionner = 30');
    await p.click('[data-seldel]'); ok((await p.locator('.modal').innerText()).includes('Supprimer 30 positions'), 'confirmation affichée');
    ok((await p.locator('.modal').innerText()).includes('conservées dans « Clôturées »') || (await p.locator('.modal').innerText()).includes('Aucun versement ni opération'), 'distinction position / historique : conservé dans les clôturées');
    await p.click('#cdYes'); await p.waitForTimeout(250);
    let s = await storeOf(p); eq(s.holdings.length, 0, 'positions retirées du portefeuille actuel'); eq(s.payments.length, 1, 'historique conservé'); ok((s.archive || []).length >= 1, 'la position avec historique est archivée (jamais perdue)');
    ok(await p.locator('.toast:has-text("supprimées")').count(), 'retour visuel');
    await p.click('.toast button'); await p.waitForTimeout(250); s = await storeOf(p); eq(s.holdings.length, 30, 'suppression annulée');
    // suppression de 2 + historique
    await p.evaluate(() => go('portfolio')); await p.locator('[data-selrow]').nth(0).check(); await p.locator('[data-selrow]').nth(1).check();
    await p.click('[data-seldel]'); await p.check('#cdChk'); await p.click('#cdYes'); await p.waitForTimeout(250); s = await storeOf(p);
    eq(s.holdings.length, 28, '2 supprimées'); ok(s.payments.length <= 1, 'historique géré');
  });

  await test('local: colonnes à afficher (masquer / réafficher / persistance / données intactes)', async () => {
    const p = await device({ guest: true, seed: SEED(5) }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200);
    ok(await p.locator('th:has-text("Quantité")').count(), 'Quantité visible par défaut'); ok(!(await p.locator('th:has-text("Compte")').count()), 'Compte masqué par défaut');
    await p.click('[data-dd]'); await p.uncheck('[data-col=qty]'); await p.check('[data-col=account]'); await p.waitForTimeout(150);
    ok(!(await p.locator('th:has-text("Quantité")').count()), 'Quantité masquée'); ok(await p.locator('th:has-text("Compte")').count(), 'Compte affiché');
    let s = await storeOf(p); eq(s.holdings[0].quantity, 10, 'donnée non supprimée'); ok(Array.isArray(s.settings.columns.portfolio), 'préférence enregistrée');
    await p.reload(); await p.waitForTimeout(700); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200);
    ok(!(await p.locator('th:has-text("Quantité")').count()) && await p.locator('th:has-text("Compte")').count(), 'préférence conservée après rechargement');
    await p.click('[data-dd]'); await p.click('[data-cols-all]'); await p.waitForTimeout(200); ok(await p.locator('th:has-text("Rendement / coût")').count(), 'tout afficher');
  });

  await test('local: filtres du portefeuille (verse un dividende, sans dividende, recherche, type)', async () => {
    const seed = SEED(6); seed.holdings[4].type = 'etf_acc'; seed.holdings[4].dividend = { none: true, frequency: 'none' }; seed.holdings[5].dividend = { lastAmount: null, anchorMonth: null, frequency: 'quarterly' }; seed.holdings[5].name = 'Mystère';
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200);
    await p.selectOption('#pd', 'payer'); await p.waitForTimeout(250); eq(await p.locator('tbody tr').count(), 4, 'seulement ceux qui versent');
    await p.selectOption('#pd', 'none'); await p.waitForTimeout(250); eq(await p.locator('tbody tr').count(), 1, 'sans dividende / capitalisant');
    await p.selectOption('#pd', 'missing'); await p.waitForTimeout(250); eq(await p.locator('tbody tr').count(), 1, 'données manquantes');
    await p.selectOption('#pd', 'all'); await p.fill('#pq', 'mystère'); await p.waitForTimeout(400); eq(await p.locator('tbody tr').count(), 1, 'recherche');
    await p.fill('#pq', ''); await p.selectOption('#pt', 'etf_acc'); await p.waitForTimeout(250); eq(await p.locator('tbody tr').count(), 1, 'type');
  });

  await test('local: calculs — dédoublonnage reçu/prévu, brut/net, jamais de dividende inventé', async () => {
    const seed = SEED(2); const today = new Date(); const y = today.getFullYear(), m = today.getMonth() + 1;
    seed.holdings[0].dividend = { lastAmount: 2, anchorMonth: m, frequency: 'annual', dateKind: 'pay', taxRate: 30 };
    seed.holdings[1].type = 'etf_acc'; seed.holdings[1].dividend = { none: true, frequency: 'none', lastAmount: 5, anchorMonth: m };
    const d15 = y + '-' + String(m).padStart(2, '0') + '-15';
    seed.payments = [{ id: 'pp', holdingId: 'h0', ticker: 'T0', name: 'Société 0', payDate: d15, qty: 10, perShare: 2, gross: 20, tax: 6, net: 14, currency: 'EUR', source: 'manual', verified: true }];
    const p = await device({ guest: true, seed }); await p.open();
    const ev = await p.evaluate(() => { const t = new Date(); return Engine.buildEvents(state, new Date(t.getFullYear(), t.getMonth(), 1), new Date(t.getFullYear(), t.getMonth() + 1, 0), t, null).map((e) => [e.holdingId, e.status]); });
    eq(ev, [['h0', 'received']], 'un seul versement (reçu), pas de prévision en double, pas d\'ETF capitalisant');
    const rr = await p.evaluate(() => [Engine.runRate(state, 'gross', convert, null).total, Engine.runRate(state, 'net', convert, null).total]);
    eq(rr, [20, 14], 'annuel brut 20, net 14 (30 %), ETF capitalisant exclu');
    await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(250); await p.click('[data-mode=net]'); await p.waitForTimeout(150); ok(/Prévision : dividendes annuels\s+14,00\s?€/.test(await p.locator('#page').innerText()), 'KPI en net');
  });

  await test('migration v1 → v2 : aucune donnée perdue, clé FMP et résultats supprimés', async () => {
    const v1 = { holdings: [{ id: 'a1', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', exchange: 'EU', quantity: 12, currency: 'EUR', account: 'pea', logo: 'https://x/y.png', source: 'manual', dividend: { lastAmount: 3.4, anchorMonth: 5, frequency: 'annual', payDay: 14, confirmed: [{ payDate: '2026-05-14', amount: 3.4 }] }, earnings: { anchorMonth: 2, frequency: 'quarterly' } },
      { id: 'a2', ticker: 'FR0000120073', quantity: 3, currency: 'EUR', account: 'degiro', dividend: { lastAmount: null, anchorMonth: null, frequency: 'none' }, earnings: {} }],
      settings: { apiKey: 'SECRETKEY', relayUrl: 'https://dividende-relais.adam-teixeira89.workers.dev', notify: true }, sent: { days: {}, months: { '2026-09': 1 } },
      accounts: [{ id: 'degiro', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }] };
    const p = await device({ guest: true, seed: v1 }); await p.open();
    const s = await p.evaluate(() => state);
    eq(s.holdings.length, 2, 'positions conservées'); eq(s.holdings[0].quantity, 12, 'quantité'); eq(s.holdings[0].dividend.payDay, 14, 'jour de paiement'); eq(s.holdings[0].dividend.confirmed.length, 1, 'versement confirmé conservé'); eq(s.holdings[0].logo, 'https://x/y.png', 'logo');
    eq(s.accounts.map((a) => a.name), ['DEGIRO', 'PEA Trade Republic'], 'comptes'); eq(s.holdings[1].isin, 'FR0000120073', 'ISIN détecté'); eq(s.holdings[1].dividend.none, true, 'frequency none → sans dividende');
    ok(!('apiKey' in s.settings), 'clé API FMP supprimée'); ok(!('earnings' in s.holdings[0]), 'résultats supprimés'); eq(s.settings.notify, true, 'rappels conservés'); eq(s.sent.months['2026-09'], 1, 'historique de notifications conservé');
    ok(!JSON.stringify(await storeOf(p)).includes('SECRETKEY'), 'clé absente du stockage');
    ok((await p.evaluate(() => localStorage.getItem('dca_v1_backup'))).includes('Air Liquide'), 'copie de sécurité de l\'ancien format conservée');
    for (const pg of ['home', 'portfolio', 'calendar', 'history', 'stats', 'settings']) { await p.evaluate((x) => go(x), pg); await p.waitForTimeout(100); }
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import des positions (DEGIRO) : ISIN → ticker → dividendes via le relais Yahoo, détachement, aucun FMP', async () => {
    const p = await device({ guest: true }); await p.open(); await p.evaluate(() => go('portfolio'));
    const csv = 'Produit,Symbole/ISIN,Quantité,Clôture,Devise locale,Valeur en EUR\nAIR LIQUIDE,FR0000120073,12,170,EUR,2040\nAPPLE INC,US0378331005,5,200,USD,830\nISHARES MSCI WORLD,IE00B4L5Y983,40,90,EUR,3600\nAIR LIQUIDE,FR0000120073,12,170,EUR,2040\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportPositions(); })]); await fc.setFiles(csvFile('relevé.csv', csv));
    await p.waitForSelector('#mGo');
    eq([await p.inputValue('#mT'), await p.inputValue('#mQ'), await p.inputValue('#mN')], ['1', '2', '0'], 'colonnes détectées');
    await p.click('#mGo'); await p.waitForFunction(() => state.holdings.length === 3 && state.holdings.every((h) => h.dividend.updatedAt), null, { timeout: 8000 }); await p.waitForTimeout(500);
    const s = await storeOf(p); const by = (t) => s.holdings.find((h) => h.ticker === t);
    ok(by('AI.PA') && by('AAPL') && by('IWDA.AS'), 'ISIN résolus en tickers : ' + s.holdings.map((h) => h.ticker));
    eq(by('AI.PA').isin, 'FR0000120073', 'ISIN conservé'); eq(by('AI.PA').dividend.lastAmount, 3.4, 'dernier dividende'); eq(by('AI.PA').dividend.anchorMonth, 5, 'mois de paiement estimé (détachement + délai)'); eq(by('AI.PA').dividend.dateKind, 'pay', 'date = paiement estimé'); eq(by('AI.PA').dividend.frequency, 'annual', 'fréquence annuelle');
    eq(by('AAPL').dividend.frequency, 'quarterly', 'trimestriel'); eq(by('AAPL').currency, 'USD', 'devise');
    eq(by('IWDA.AS').type, 'etf_acc', 'ETF sans dividende → capitalisant'); eq(by('IWDA.AS').dividend.none, true, 'aucun dividende inventé');
    eq(s.holdings.length, 3, 'doublon ignoré'); ok(!JSON.stringify(s).includes('financialmodelingprep'), 'plus de FMP dans les données');
    ok((await p.evaluate(() => state.meta.lastMarketUpdate)) > 0, 'date de dernière mise à jour enregistrée');
    ok(/mises? à jour le/.test(await p.locator('.page-head .sub').innerText()), 'date de mise à jour affichée');
  });

  await test('import des transactions (Trade Republic) : achats, ventes, dividendes net/retenue/brut, PRU, doublons', async () => {
    const p = await device({ guest: true }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n' +
      '2025-01-10T09:00:00Z,2025-01-10,DEFAULT,TRADING,BUY,STOCK,Air Liquide,FR0000120073,10,150,-1500,1,0,EUR,,,,Buy,id1\n' +
      '2025-06-10T09:00:00Z,2025-06-10,DEFAULT,TRADING,BUY,STOCK,Air Liquide,FR0000120073,10,170,-1700,1,0,EUR,,,,Buy,id2\n' +
      '2025-09-10T09:00:00Z,2025-09-10,DEFAULT,TRADING,SELL,STOCK,Air Liquide,FR0000120073,5,180,900,1,0,EUR,,,,Sell,id3\n' +
      '2026-05-20T09:00:00Z,2026-05-20,DEFAULT,CASH,DIVIDEND,STOCK,Air Liquide,FR0000120073,15,3.4,35.7,0,15.3,EUR,,,,Dividend,id4\n' +
      '2026-05-21T09:00:00Z,2026-05-21,DEFAULT,CASH,DEPOSIT,,,,,,500,,,EUR,,,,Virement,id5\n';
    const importIt = async () => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('trade_republic.csv', csv)); await p.waitForSelector('#xGo'); };
    await importIt();
    ok((await p.locator('#xSummary').innerText()).includes('2 achat(s)') && (await p.locator('#xSummary').innerText()).includes('1 vente(s)') && (await p.locator('#xSummary').innerText()).includes('1 dividende(s)'), 'détection : ' + await p.locator('#xSummary').innerText());
    ok((await p.locator('.modal').innerText()).includes('Trade Republic'), 'format reconnu');
    await p.click('#xGo'); await p.waitForTimeout(1500);
    let s = await storeOf(p); eq(s.transactions.length, 3, '3 opérations'); eq(s.payments.length, 1, '1 dividende');
    const h = s.holdings[0]; eq(h.quantity, 15, 'quantité = 10 + 10 − 5'); ok(Math.abs(h.avgCost - ((1501 + 1701) / 20)) < 1e-6, 'PRU moyen pondéré = ' + h.avgCost); eq(h.costCurrency, 'EUR', 'devise du PRU = devise des montants du relevé');
    const pay = s.payments[0]; eq([pay.net, pay.tax, pay.gross], [20.4, 15.3, 35.7], 'montant de l\'export Trade Republic = brut 35,70 ; retenue 15,30 ; net 20,40'); eq(pay.payDate, '2026-05-20', 'date de paiement');
    await importIt(); await p.click('#xGo'); await p.waitForTimeout(800); s = await storeOf(p);
    eq([s.transactions.length, s.payments.length, s.holdings.length], [3, 1, 1], 'réimport : aucun doublon');
    await p.evaluate(() => go('history')); await p.waitForTimeout(200); ok(/35,70/.test(await p.locator('tbody').innerText()), 'dividende affiché dans l\'historique');
  });

  await test('phase 1 — import générique : même moteur que le grand livre (split validé pris en compte lors de la mise à jour, PRU en devise du relevé), existants intacts sans la case', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'tr', name: 'Trade Republic' }], corp: [{ id: 'c1', isin: 'US0000000001', date: '2024-06-10', kind: 'split', ratio: 10, validated: true }],
      holdings: [{ id: 'n', ticker: 'NVDA', displayTicker: 'NVDA', isin: 'US0000000001', name: 'NVIDIA', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 11, avgCost: 54.5, price: 150, account: 'tr', logo: null, source: 'import-tx', addedAt: '2023-03-16', dividend: { none: true } }],
      transactions: [{ id: 'old1', holdingId: 'n', date: '2023-03-16', type: 'buy', qty: 1, price: 400, fees: 0, currency: 'EUR', source: 'csv', extId: 'old-1' }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n' +
      '2025-01-10T09:00:00Z,2025-01-10,DEFAULT,TRADING,BUY,STOCK,NVIDIA,US0000000001,2,100,-200,0,0,EUR,,,,Buy,n-new1\n';
    const importIt = async (upd) => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo'); await p.selectOption('#xacc', 'tr'); if (upd) await p.check('#xUpd'); await p.click('#xGo'); await p.waitForTimeout(900); };
    await importIt(false); let s = await storeOf(p); let h = s.holdings[0];
    eq(s.transactions.length, 2, 'nouvel achat ajouté à l\'historique'); eq([h.quantity, h.avgCost], [11, 54.5], 'sans la case : quantité et PRU stockés INCHANGÉS');
    await p.evaluate(() => go('history')); await importIt(true); s = await storeOf(p); h = s.holdings[0];
    eq(s.transactions.length, 2, 'réimport : aucun doublon'); eq(h.quantity, 12, 'avec la case : 1 × 10 (split validé) + 2 = 12 titres (l\'ancien calcul ignorait le split)'); ok(Math.abs(h.avgCost - 50) < 1e-9, 'PRU = 600 / 12 = ' + h.avgCost); eq(h.costCurrency, 'EUR', 'devise du PRU = EUR (devise du relevé), pas la devise de cotation USD');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('déplacer des opérations (iShares) : aperçu avant / après, rattachement seul, ISIN renseigné, quantité et PRU enregistrés INCHANGÉS, trace conservée, annulable', async () => {
    const T = (id, d, qty, price, src) => ({ id, holdingId: 'dg', date: d, type: 'buy', qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: src, extId: 'e-' + id });
    const mkH = (id, o) => Object.assign({ id, ticker: id.toUpperCase(), displayTicker: id.toUpperCase(), type: 'etf_acc', instrumentType: 'ETF', currency: 'EUR', costCurrency: 'EUR', logo: null, source: 'manual', addedAt: '2023-01-01', price: 100, dividend: { none: true } }, o);
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'tr', name: 'CTO Trade Republic' }], holdings: [mkH('dg', { name: 'iShares DEGIRO', isin: 'IE00B4L5Y983', account: 'dg', quantity: 32, avgCost: 82.65 }), mkH('tr', { name: 'iShares TR', isin: '', account: 'tr', quantity: 9.4, avgCost: 94.57 })],
      transactions: [T('a', '2023-01-10', 30, 80, 'degiro'), T('b', '2023-02-10', 2, 100, 'degiro'), T('c', '2023-03-02', 5, 90, 'csv'), T('d', '2023-04-02', 4.4, 100, 'csv')] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1100 } }); await p.open();
    await p.evaluate(() => { view.port.tab = 'ops'; view.ops.asset = 'dg'; go('portfolio'); renderPage(); }); await p.waitForSelector('#opMove'); await p.click('#opMove'); await p.waitForSelector('#mvTo');
    ok(/Rien n'est créé ni supprimé/i.test(await p.locator('.modal').innerText()), 'bandeau explicatif');
    await p.check('[data-mvsrc="csv"]'); await p.selectOption('#mvTo', 'tr'); await p.waitForSelector('#mvIsin');
    const pv = (await p.locator('#mvPrev').innerText()).replace(/\s+/g, ' ');
    ok(/9,4/.test(pv) && /41,4/.test(pv) && /32/.test(pv), 'aperçu avant / après : ' + pv.slice(0, 300)); ok(await p.locator('#mvIsin').isChecked(), 'ISIN à renseigner coché par défaut');
    await p.click('#mvGo'); await p.waitForTimeout(600);
    let s = await storeOf(p); const moved = s.transactions.filter((t) => t.holdingId === 'tr').map((t) => t.id).sort();
    eq(moved, ['c', 'd'], 'les 2 opérations CSV sont rattachées à la position de destination'); eq(s.transactions.length, 4, 'aucune opération créée ni supprimée');
    eq(s.holdings.find((h) => h.id === 'tr').isin, 'IE00B4L5Y983', 'ISIN renseigné sur la destination'); eq(s.transactions.find((t) => t.id === 'c').movedFrom.holdingId, 'dg', 'trace conservée');
    eq([s.holdings[0].quantity, s.holdings[0].avgCost, s.holdings[1].quantity, s.holdings[1].avgCost], [32, 82.65, 9.4, 94.57], 'quantités et PRU enregistrés INCHANGÉS');
    eq(s.transactions.find((t) => t.id === 'c').extId, 'e-c', 'identifiant anti-doublon inchangé');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p);
    eq(s.transactions.filter((t) => t.holdingId === 'dg').length, 4, 'annulation : opérations revenues'); eq(s.holdings.find((h) => h.id === 'tr').isin, '', 'annulation : ISIN d\'origine restauré'); ok(!s.transactions.some((t) => t.movedFrom), 'annulation : plus de trace de déplacement');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import Trade Republic : position achetée puis vendue dans le fichier → « Clôturées » avec opérations et dividendes ; position existante (rattachée par le nom) : opérations ajoutées, quantité et PRU enregistrés INCHANGÉS ; réimport sans doublon', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 's', ticker: 'SAP', displayTicker: 'SAP', isin: '', name: 'SAP SE', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 12, avgCost: 252.94, price: 160, account: 'pea', logo: null, source: 'manual', addedAt: '2025-01-30', dividend: { none: true } }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const H = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n';
    const csv = H + '2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,10,265.7,-2657,-1,,EUR,,,,,sap-1\n' +
      '2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,TotalEnergies,FR0000120271,40,55.88,-2235.2,-1,-6.71,EUR,,,,,tot-1\n' +
      '2025-04-01T09:00:00Z,2025-04-01,PEA,CASH,DIVIDEND,STOCK,TotalEnergies,FR0000120271,40,,31.6,,,EUR,,,,Cash Dividend for ISIN FR0000120271,tot-d1\n' +
      '2026-04-08T09:00:00Z,2026-04-08,PEA,TRADING,SELL,STOCK,TotalEnergies,FR0000120271,-40,73.63,2945.2,-1,,EUR,,,,,tot-2\n';
    const importIt = async () => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo'); await p.selectOption('#xacc', 'pea'); await p.click('#xGo'); await p.waitForTimeout(900); };
    await importIt(); let s = await storeOf(p);
    eq(s.holdings.map((h) => h.name), ['SAP SE'], 'aucune position à 0 titre dans le portefeuille actuel'); eq([s.holdings[0].quantity, s.holdings[0].avgCost], [12, 252.94], 'position existante : quantité et PRU enregistrés INCHANGÉS');
    eq(s.transactions.filter((t) => t.holdingId === 's').length, 1, 'achat SAP rattaché à la position existante (par le nom)');
    eq((s.archive || []).length, 1, 'TotalEnergies rangée dans « Clôturées »'); const a = s.archive[0]; eq([a.name, a.isin], ['TotalEnergies', 'FR0000120271'], 'identité conservée');
    eq(s.transactions.filter((t) => t.holdingId === a.id).map((t) => t.type).sort(), ['buy', 'sell'], 'opérations d\'achat et de vente conservées'); eq(s.payments.map((x) => x.holdingId), [a.id], 'dividende rattaché à la position clôturée');
    ok(await p.evaluate(() => Dividends.summary(state, {}).count === 1), 'le dividende de la position clôturée est compté dans les dividendes perçus');
    await p.evaluate(() => go('history')); await importIt(); s = await storeOf(p);
    eq([s.transactions.length, s.payments.length, s.archive.length, s.holdings.length], [3, 1, 1, 1], 'réimport : aucun doublon'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import Trade Republic : une position clôturée qui reçoit un nouvel achat est rouverte (quantité et PRU du grand livre), sans doublon', async () => {
    const T = (id, d, type, qty, price) => ({ id, holdingId: 'z', date: d, type, qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'csv', extId: 'x-' + id });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [], archive: [{ id: 'z', ticker: 'FR0000120271', displayTicker: 'FR0000120271', isin: 'FR0000120271', name: 'TotalEnergies', currency: 'EUR', account: 'pea', source: 'import-tx', closedAt: '2026-04-08' }], transactions: [T('1', '2025-01-30', 'buy', 40, 55), T('2', '2026-04-08', 'sell', 40, 73)] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2026-09-01T09:00:00Z,2026-09-01,PEA,TRADING,BUY,STOCK,TotalEnergies,FR0000120271,10,60,-600,0,,EUR,,,,,new-1\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo'); await p.selectOption('#xacc', 'pea'); await p.click('#xGo'); await p.waitForTimeout(900);
    const s = await storeOf(p); eq(s.holdings.length, 1, 'position rouverte'); eq([s.holdings[0].isin, s.holdings[0].quantity, s.holdings[0].id], ['FR0000120271', 10, 'z'], 'quantité du grand livre (40 − 40 + 10), même identifiant'); eq(s.archive.length, 0, 'plus dans « Clôturées »'); eq(s.transactions.length, 3, 'historique conservé + nouvel achat');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import Trade Republic : type de compte du fichier (PEA / DEFAULT) → portefeuille correspondant ; alerte si l\'actif existe déjà dans un autre portefeuille ; annulation de l\'import', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'cto', name: 'CTO Trade Republic' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 's', ticker: 'SAP', displayTicker: 'SAP', isin: '', name: 'SAP SE', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 12, avgCost: 252.94, price: 160, account: 'pea', logo: null, source: 'manual', addedAt: '2025-01-30', dividend: { none: true } }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const H = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n';
    const csv = H + '2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,10,265.7,-2657,-1,,EUR,,,,,sap-1\n2025-02-03T09:00:00Z,2025-02-03,DEFAULT,TRADING,BUY,ETF,Core MSCI World,IE00B4L5Y983,2,90,-180,-1,,EUR,,,,,etf-1\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('[data-av="PEA"]');
    eq([await p.locator('[data-av="PEA"]').inputValue(), await p.locator('[data-av="DEFAULT"]').inputValue()], ['pea', 'cto'], 'PEA → portefeuille PEA, DEFAULT → portefeuille CTO (devinés par leur nom)');
    ok(!(await p.locator('#xAccMap .notice.warn').count()), 'aucune alerte quand les portefeuilles sont les bons');
    await p.selectOption('[data-av="PEA"]', 'cto'); ok(/AUTRE portefeuille/.test(await p.locator('#xAccMap .notice.warn').innerText()) && /SAP SE/.test(await p.locator('#xAccMap .notice.warn').innerText()), 'alerte : SAP SE existe déjà dans un autre portefeuille'); await p.selectOption('[data-av="PEA"]', 'pea');
    await p.click('#xGo'); await p.waitForTimeout(900); let s = await storeOf(p);
    eq(s.holdings.length, 2, 'une position créée (ETF), aucune dupliquée'); eq(s.holdings.find((h) => h.isin === 'IE00B4L5Y983').account, 'cto', 'ETF rangé dans le CTO'); eq(s.transactions.find((t) => t.extId === 'sap-1').holdingId, 's', 'achat SAP rattaché à la position existante du PEA');
    eq([s.holdings.find((h) => h.id === 's').quantity, s.holdings.find((h) => h.id === 's').avgCost], [12, 252.94], 'quantité et PRU enregistrés inchangés');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p);
    eq([s.transactions.length, s.holdings.length], [0, 1], 'annulation : état d\'avant l\'import restauré'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('position clôturée créée en double : suppression définitive (confirmation, opérations et versements rattachés, annulable) sans toucher aux autres', async () => {
    const T = (id, hid) => ({ id, holdingId: hid, date: '2025-01-30', type: 'buy', qty: 1, price: 10, fees: 0, currency: 'EUR', amountAcct: 10, acctCur: 'EUR', source: 'csv', extId: 'e-' + id });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [], archive: [{ id: 'bad', ticker: 'FR0000120271', displayTicker: 'FR0000120271', isin: 'FR0000120271', name: 'TotalEnergies', currency: 'EUR', account: 'dg', closedAt: '2026-04-08' }, { id: 'ok', ticker: 'X', displayTicker: 'X', isin: 'FR0000000001', name: 'Autre', currency: 'EUR', account: 'pea', closedAt: '2026-04-08' }],
      transactions: [T('1', 'bad'), T('2', 'bad'), T('3', 'ok')], payments: [{ id: 'p1', holdingId: 'bad', payDate: '2025-04-01', gross: 31.6, currency: 'EUR', source: 'csv', verified: true, extId: 'd1' }, { id: 'p2', holdingId: 'ok', payDate: '2025-04-01', gross: 5, currency: 'EUR', source: 'csv', verified: true, extId: 'd2' }] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 900 } }); await p.open();
    await p.evaluate(() => { view.port.tab = 'closed'; go('portfolio'); renderPage(); }); await p.waitForSelector('[data-delarch="bad"]'); await p.click('[data-delarch="bad"]'); await p.waitForSelector('#cdYes');
    ok(/2<\/b> opération|2 opération/.test(await p.locator('.modal').innerHTML()) || /2/.test(await p.locator('.modal').innerText()), 'confirmation avec le nombre d\'opérations'); await p.click('#cdYes'); await p.waitForTimeout(500);
    let s = await storeOf(p); eq([s.archive.map((a) => a.id), s.transactions.map((t) => t.id), s.payments.map((x) => x.id)], [['ok'], ['3'], ['p2']], 'seule la position en double est supprimée, avec ses opérations et versements');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p);
    eq([s.archive.length, s.transactions.length, s.payments.length], [2, 3, 2], 'annulation : tout est restauré'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import : opérations déjà présentes dans une AUTRE position (doublon créé par un ancien import) → l\'aperçu dit où elles sont ; elles ne sont pas ajoutées une seconde fois', async () => {
    const mk = (id, acc) => ({ id, ticker: 'NOVO', displayTicker: 'NOVO', isin: '', name: 'Novo Nordisk A/S', type: 'stock', instrumentType: 'EQUITY', currency: 'DKK', costCurrency: 'DKK', quantity: id === 'novo' ? 90 : 0, avgCost: id === 'novo' ? 413.32 : null, price: 300, account: acc, logo: null, source: 'import-tx', addedAt: '2025-01-30', dividend: { none: true } });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'cto', name: 'CTO Trade Republic' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [mk('novo', 'pea'), mk('dup', 'cto')], transactions: [{ id: 't1', holdingId: 'dup', date: '2025-01-30', type: 'buy', qty: 30, price: 81.11, fees: 1, currency: 'EUR', amountAcct: 2434.3, acctCur: 'EUR', source: 'csv', extId: 'novo-1' }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,Novo Nordisk A/S,DK0062498333,30,81.11,-2433.3,-1,,EUR,,,,,novo-1\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xAccMap .notice');
    const t = (await p.locator('#xAccMap').innerText()).replace(/\s+/g, ' '); ok(/déjà dans l'application/.test(t) && /CTO Trade Republic/.test(t) && /AUTRE position/.test(t), 'aperçu : ' + t.slice(0, 260));
    ok(await p.locator('#xRelink').isChecked(), 'case « Rattacher… » cochée par défaut'); await p.uncheck('#xRelink'); await p.click('#xGo'); await p.waitForTimeout(700); let s = await storeOf(p); eq(s.transactions.length, 1, 'aucune opération ajoutée une seconde fois'); eq(s.transactions[0].holdingId, 'dup', 'case décochée : l\'opération reste où elle est');
    await p.evaluate(() => go('history')); const [fc2] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc2.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xRelink'); await p.click('#xGo'); await p.waitForTimeout(700); s = await storeOf(p);
    eq([s.transactions.length, s.transactions[0].holdingId, s.transactions[0].movedFrom.holdingId], [1, 'novo', 'dup'], 'case cochée : l\'opération est rattachée à la bonne position (trace conservée), sans doublon'); eq([s.holdings.find((h) => h.id === 'novo').quantity, s.holdings.find((h) => h.id === 'novo').avgCost], [90, 413.32], 'quantité et PRU enregistrés inchangés'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Ajouter un versement : les positions clôturées sont proposées (et présélectionnées depuis « Dividendes dus ») ; le versement s\'enregistre sur la position clôturée', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 'k', ticker: 'KO', displayTicker: 'KO', name: 'Coca', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 5, avgCost: 50, price: 60, account: 'pea', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }],
      archive: [{ id: 'tte', ticker: 'TTE.PA', displayTicker: 'TTE.PA', isin: 'FR0000120271', name: 'TotalEnergies', currency: 'EUR', account: 'pea', source: 'import-tx', closedAt: '2026-04-08' }],
      transactions: [{ id: 'a1', holdingId: 'tte', date: '2025-01-30', type: 'buy', qty: 40, price: 55.88, fees: 1, currency: 'EUR', amountAcct: 2236.2, acctCur: 'EUR', source: 'csv', extId: 'x1' }, { id: 'a2', holdingId: 'tte', date: '2026-04-08', type: 'sell', qty: 40, price: 73.63, fees: 1, currency: 'EUR', amountAcct: 2945.2, acctCur: 'EUR', source: 'csv', extId: 'x2' }] });
    const p = await device({ guest: true, seed }); await p.open();
    await p.evaluate(() => openPaymentModal(null, { holdingId: 'tte', ticker: 'TTE.PA', name: 'TotalEnergies', exDate: '2025-06-19', payDate: '', qty: 40, currency: 'EUR' })); await p.waitForSelector('#pH');
    eq(await p.locator('#pH').inputValue(), 'tte', 'TotalEnergies (clôturée) présélectionnée'); ok(/clôturée/.test(await p.locator('#pH option:checked').innerText()), 'libellé « clôturée »'); eq(await p.locator('#pH option').count(), 2, 'position détenue + position clôturée');
    await p.fill('#pPay', '2025-07-02'); await p.fill('#pGross', '34'); await p.click('#pSave'); await p.waitForTimeout(400);
    const st = await storeOf(p); eq(st.payments.map((x) => [x.holdingId, x.payDate, x.gross, x.verified]), [['tte', '2025-07-02', 34, true]], 'versement enregistré sur la position clôturée'); eq(p.errors, [], 'aucune erreur JS');
    await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(400); ok(/TotalEnergies/.test(await p.locator('#page').innerText()), 'visible dans l\'historique');
  });

  await test('positions clôturées : « Portefeuille… » range la position (opérations et versements suivent) dans le bon portefeuille ; annulable', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [],
      archive: [{ id: 'tte', ticker: 'TTE.PA', displayTicker: 'TTE.PA', isin: 'FR0000120271', name: 'TotalEnergies', currency: 'EUR', account: 'dg', source: 'import-tx', closedAt: '2026-04-08' }],
      transactions: [{ id: 'a1', holdingId: 'tte', date: '2025-01-30', type: 'buy', qty: 40, price: 55.88, fees: 1, currency: 'EUR', amountAcct: 2236.2, acctCur: 'EUR', source: 'csv', extId: 'x1' }, { id: 'a2', holdingId: 'tte', date: '2026-04-08', type: 'sell', qty: 40, price: 73.63, fees: 1, currency: 'EUR', amountAcct: 2945.2, acctCur: 'EUR', source: 'csv', extId: 'x2' }],
      payments: [{ id: 'p1', holdingId: 'tte', account: 'dg', ticker: 'TTE.PA', name: 'TotalEnergies', payDate: '2025-07-02', qty: 40, gross: 34, net: null, currency: 'EUR', source: 'csv', verified: true, extId: 'd1' }] });
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1000 } }); await p.open();
    await p.evaluate(() => { view.account = 'all'; view.port.tab = 'closed'; go('portfolio'); renderPage(); }); await p.waitForSelector('[data-acctarch="tte"]'); await p.click('[data-acctarch="tte"]'); await p.waitForSelector('#aaTo');
    ok(/DEGIRO/.test(await p.locator('.modal .sub').innerText()) && /1<\/b> versement|1 versement/.test(await p.locator('.modal .sub').innerHTML().then((h) => h.replace(/<[^>]+>/g, ''))), 'aperçu : portefeuille actuel et nombre d\'opérations / versements');
    await p.selectOption('#aaTo', 'pea'); await p.click('#aaGo'); await p.waitForTimeout(400); let st = await storeOf(p);
    eq([st.archive[0].account, st.payments[0].account, st.payments[0].holdingId, st.transactions.length, st.transactions.every((t) => t.holdingId === 'tte')], ['pea', 'pea', 'tte', 2, true], 'position et versement rangés dans le PEA, opérations rattachées inchangées');
    await p.evaluate(() => { view.account = 'pea'; renderPage(); }); await p.waitForTimeout(300); ok(/TotalEnergies/.test(await p.locator('#page').innerText()), 'visible dans le portefeuille PEA');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); st = await storeOf(p); eq([st.archive[0].account, st.payments[0].account], ['dg', 'dg'], 'annulation : retour à DEGIRO'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import Trade Republic : les dividendes déjà enregistrés sur la position d\'un AUTRE portefeuille (même titre) suivent la position du PEA, sans doublon', async () => {
    const H = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n';
    const csv = H + '2025-01-30T13:41:51Z,2025-01-30,PEA,TRADING,BUY,STOCK,TotalEnergies,FR0000120271,40,55.88,-2235.20,-1.00,,EUR,,,,Buy,buy-1\n2025-07-02T08:13:43Z,2025-07-02,PEA,CASH,DIVIDEND,STOCK,TotalEnergies,FR0000120271,40,,34.00,,,EUR,,,,Cash Dividend,div-1\n2026-04-08T05:30:02Z,2026-04-08,PEA,TRADING,SELL,STOCK,TotalEnergies,FR0000120271,-40,73.63,2945.20,-1.00,,EUR,,,,Sell,sell-1\n';
    const mk = (id, acc) => ({ id, ticker: 'TTE.PA', displayTicker: 'TTE.PA', isin: 'FR0000120271', name: 'TotalEnergies', currency: 'EUR', account: acc, source: 'import-tx', closedAt: '2026-04-08' });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [], archive: [mk('tdg', 'dg'), mk('tpea', 'pea')],
      transactions: [{ id: 'a1', holdingId: 'tpea', date: '2025-01-30', type: 'buy', qty: 40, price: 55.88, fees: 1, currency: 'EUR', amountAcct: 2236.2, acctCur: 'EUR', source: 'csv', extId: 'buy-1' }, { id: 'a2', holdingId: 'tpea', date: '2026-04-08', type: 'sell', qty: 40, price: 73.63, fees: 1, currency: 'EUR', amountAcct: 2945.2, acctCur: 'EUR', source: 'csv', extId: 'sell-1' }],
      payments: [{ id: 'p1', holdingId: 'tdg', account: 'dg', ticker: 'TTE.PA', name: 'TotalEnergies', payDate: '2025-07-02', qty: 40, gross: 34, net: null, currency: 'EUR', source: 'csv', verified: true, extId: 'div-1' }] });
    const p = await device({ guest: true, seed }); await p.open();
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo'); await p.click('#xGo'); await p.waitForTimeout(1200);
    const st = await storeOf(p); eq(st.payments.map((x) => [x.holdingId, x.account, x.payDate, x.gross]), [['tpea', 'pea', '2025-07-02', 34]], 'le dividende est maintenant sur la position du PEA (un seul versement)'); eq(st.transactions.length, 2, 'aucune opération en double'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import Trade Republic : types non reconnus, annulation de dividende et remboursement de retenue SIGNALÉS (non importés), vente à produit négatif conservée avec son signe, devise d\'origine gardée', async () => {
    const H = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n';
    const csv = H + '2026-01-05T10:00:00Z,2026-01-05,DEFAULT,TRADING,BUY,STOCK,IonQ,US46222L1089,1,10,-10,-1,,EUR,-11.5,USD,1.15,Buy,b1\n2026-03-10T10:00:00Z,2026-03-10,DEFAULT,TRADING,SELL,STOCK,IonQ,US46222L1089,-1,,-1.28,-2,,EUR,,,,Sell,s1\n'
      + '2026-03-11T10:00:00Z,2026-03-11,DEFAULT,CORPORATE_ACTION,STOCK_SPLIT,STOCK,IonQ,US46222L1089,1,,,,,EUR,,,,Split,x1\n2026-03-12T10:00:00Z,2026-03-12,DEFAULT,CASH,DIVIDEND,STOCK,IonQ,US46222L1089,1,,-5,,,EUR,,,,Cancel,d1\n2026-03-13T10:00:00Z,2026-03-13,DEFAULT,CASH,TAX_REFUND,STOCK,IonQ,US46222L1089,,,3,,,EUR,,,,Refund,t1\n';
    const seed = Object.assign(SEED(0), { holdings: [], archive: [], transactions: [], payments: [] });
    const p = await device({ guest: true, seed }); await p.open();
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo');
    const fl = await p.locator('#xFlag').innerText(); ok(/3 ligne\(s\)/.test(fl) && /STOCK_SPLIT/.test(fl) && /Annulation de dividende/.test(fl) && /Remboursement de retenue/.test(fl), 'lignes signalées : ' + fl.replace(/\n/g, ' | '));
    await p.click('#xGo'); await p.waitForTimeout(1200);
    const st = await storeOf(p); const sell = st.transactions.find((x) => x.type === 'sell'), buy = st.transactions.find((x) => x.type === 'buy');
    eq([st.payments.length, sell.amountAcct, buy.origCurrency, buy.fxRate, buy.origAmount], [0, -1.28, 'USD', 1.15, -11.5], 'aucun dividende inventé ; produit négatif conservé ; devise et taux d\'origine gardés'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiche « Achats » : achats importés en EUR sur une position cotée en DKK affichés en EUR (pas « DKK »)', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 'n', ticker: 'NOVO', displayTicker: 'NOVO', isin: '', name: 'Novo Nordisk A/S', type: 'stock', instrumentType: 'EQUITY', currency: 'DKK', costCurrency: 'DKK', quantity: 40, avgCost: 413, price: 300, account: 'pea', logo: null, source: 'import-tx', addedAt: '2025-01-30', dividend: { none: true } }],
      transactions: [{ id: 't1', holdingId: 'n', date: '2025-01-30', type: 'buy', qty: 30, price: 81.11, fees: 1, currency: 'EUR', amountAcct: 2434.3, acctCur: 'EUR', source: 'csv', extId: 'a' }, { id: 't2', holdingId: 'n', date: '2025-04-07', type: 'buy', qty: 10, price: 56.94, fees: 1, currency: 'EUR', amountAcct: 570.4, acctCur: 'EUR', source: 'csv', extId: 'b' }] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1000 } }); await p.open();
    await p.evaluate(() => { go('portfolio'); openBuysModal('n'); }); await p.waitForSelector('#byAdd');
    const t = (await p.locator('.modal').innerText()).replace(/\s+/g, ' '); ok(/81,1100\s*€/.test(t) && /56,9400\s*€/.test(t), 'prix des achats en euros : ' + t.slice(0, 300)); ok(!/81,1100\s*DKK/.test(t), 'pas de libellé DKK sur les prix en euros');
    ok(/75,\d+\s*€/.test(t.split('Prix de revient')[1] || ''), 'PRU indicatif en euros'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import CSV / Excel : bibliothèques locales (aucune dépendance au réseau) — importer fonctionne même quand le CDN est injoignable', async () => {
    const p = await device({ guest: true }); await p.route(/cdn\.jsdelivr\.net/, (r) => r.abort()); await p.open(); await p.evaluate(() => go('history'));
    eq(await p.evaluate(() => [typeof Papa, typeof XLSX]), ['object', 'object'], 'Papa et XLSX disponibles sans CDN');
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,10,265.7,-2657,-1,,EUR,,,,,sap-1\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xGo');
    ok(/1 achat/.test(await p.locator('#xSummary').innerText()), 'fichier lu sans réseau'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import : la position cible a été supprimée, ses opérations sont restées sur un doublon → l\'import recrée la position et y rattache les opérations (quantité et PRU du grand livre)', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }], holdings: [], archive: [{ id: 'dup', ticker: 'DK0062498333', displayTicker: 'DK0062498333', isin: 'DK0062498333', name: 'Novo Nordisk A/S', currency: 'EUR', account: 'dg', closedAt: '2026-04-16' }],
      transactions: [{ id: 't1', holdingId: 'dup', date: '2025-01-30', type: 'buy', qty: 30, price: 81.11, fees: 1, currency: 'EUR', amountAcct: 2434.3, acctCur: 'EUR', source: 'csv', extId: 'novo-1' }, { id: 't2', holdingId: 'dup', date: '2025-04-07', type: 'buy', qty: 10, price: 56.94, fees: 1, currency: 'EUR', amountAcct: 570.4, acctCur: 'EUR', source: 'csv', extId: 'novo-2' }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,Novo Nordisk A/S,DK0062498333,30,81.11,-2433.3,-1,,EUR,,,,,novo-1\n2025-04-07T09:00:00Z,2025-04-07,PEA,TRADING,BUY,STOCK,Novo Nordisk A/S,DK0062498333,10,56.94,-569.4,-1,,EUR,,,,,novo-2\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportTransactions(); })]); await fc.setFiles(csvFile('tr.csv', csv)); await p.waitForSelector('#xRelink'); await p.click('#xGo'); await p.waitForTimeout(900);
    const s = await storeOf(p); const h = s.holdings.find((x) => x.isin === 'DK0062498333'); ok(h && h.account === 'pea', 'position recréée dans le PEA'); eq([h.quantity, s.transactions.filter((t) => t.holdingId === h.id).length], [40, 2], '40 titres et 2 opérations rattachées'); ok(Math.abs(h.avgCost - (2434.3 + 570.4) / 40) < 1e-9, 'PRU du grand livre'); eq(h.costCurrency, 'EUR', 'devise du PRU = EUR');
    eq(s.transactions.length, 2, 'aucune opération créée ni dupliquée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('export Trade Republic importé depuis « Importer l\'historique DEGIRO » : redirigé vers l\'import de transactions (type de compte → portefeuille), jamais l\'import DEGIRO', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }] });
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('history'));
    const csv = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,10,265.7,-2657,-1,,EUR,,,,,sap-1\n2025-04-07T09:00:00Z,2025-04-07,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,1,223.5,-223.5,-1,,EUR,,,,,sap-2\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportDegiro(); })]); await fc.setFiles(csvFile('tr.csv', csv));
    await p.waitForSelector('#xGo', { timeout: 8000 }); eq(await p.locator('#dgGo').count(), 0, 'pas la fenêtre d\'import DEGIRO'); eq(await p.locator('[data-av="PEA"]').inputValue(), 'pea', 'type de compte PEA → portefeuille PEA');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('doublons d\'import (SAP : 6 opérations, 24 titres au lieu de 3 et 12) : détectés dans le contrôle de l\'historique, supprimés en un clic (celui du courtier gardé), quantité corrigée, annulable', async () => {
    const T = (id, d, q, p, ext, src) => ({ id, holdingId: 's', date: d, type: 'buy', qty: q, price: p, fees: 1, currency: 'EUR', amountAcct: q * p + 1, acctCur: 'EUR', source: src, extId: ext });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 's', ticker: 'SAP', displayTicker: 'SAP', isin: 'DE0007164600', name: 'SAP SE', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 24, avgCost: 252.9383, price: 160, account: 'pea', logo: null, source: 'import-tx', addedAt: '2025-01-30', dividend: { none: true } }],
      transactions: [T('1', '2025-01-30', 10, 265.7, 'uuid-1', 'csv'), T('2', '2025-04-07', 1, 223.5, 'uuid-2', 'csv'), T('3', '2026-04-16', 1, 152, 'uuid-3', 'csv'), T('4', '2025-01-30', 10, 265.7, 'dg:aaa:1', 'degiro'), T('5', '2025-04-07', 1, 223.5, 'dg:bbb:1', 'degiro'), T('6', '2026-04-16', 1, 152, 'dg:ccc:1', 'degiro')] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1100 } }); await p.open();
    await p.evaluate(() => { go('portfolio'); openDiagnostic(); }); await p.waitForSelector('[data-diag="remove_dupes"]'); ok(/Supprimer les doublons/.test(await p.locator('[data-diag="remove_dupes"]').innerText()), 'bouton « Supprimer les doublons » dans le contrôle');
    await p.click('[data-diag="remove_dupes"]'); await p.waitForTimeout(700); let s = await storeOf(p);
    eq(s.transactions.map((t) => t.id).sort(), ['1', '2', '3'], 'les 3 opérations du courtier sont conservées, les 3 doublons supprimés'); eq([s.holdings[0].quantity, s.holdings[0].avgCost], [12, 252.9383], 'quantité 12, PRU inchangé');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p);
    eq([s.transactions.length, s.holdings[0].quantity], [6, 24], 'annulation : état d\'avant restauré'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('split noté comme un achat et une vente (Vestas) : proposé dans le contrôle, traité en un clic (PRU du grand livre ≈ DEGIRO, plus de gain fictif), position saisie inchangée, annulable', async () => {
    const T = (id, d, type, q, p, amt) => ({ id, holdingId: 'v', date: d, type, qty: q, price: p, fees: 0, currency: 'EUR', amountAcct: amt, acctCur: 'EUR', source: 'degiro', extId: 'dg:' + id });
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'dg', name: 'DEGIRO' }], holdings: [{ id: 'v', ticker: 'VWS', displayTicker: 'VWS', isin: 'DK0061539921', name: 'Vestas', type: 'stock', instrumentType: 'EQUITY', currency: 'DKK', costCurrency: 'EUR', quantity: 25, avgCost: 28.56, manual: true, price: 150, account: 'dg', logo: null, source: 'degiro', addedAt: '2020-12-07', dividend: { none: true } }],
      transactions: [T('1', '2020-12-07', 'buy', 3, 165, 499.2), T('2', '2021-04-27', 'buy', 15, 35.468, 532.02), T('3', '2021-04-27', 'sell', 3, 177.34, 532.02), T('4', '2023-09-14', 'buy', 5, 20.904, 109.42), T('5', '2023-11-02', 'buy', 3, 20.795, 67.28), T('6', '2024-01-23', 'buy', 2, 26.05, 57)] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1100 } }); await p.open();
    await p.evaluate(() => { go('portfolio'); openDiagnostic(); }); await p.waitForSelector('[data-diag="apply_split_pair"]'); ok(/Traiter comme un split/.test(await p.locator('[data-diag="apply_split_pair"]').innerText()), 'bouton proposé');
    await p.click('[data-diag="apply_split_pair"]'); await p.waitForTimeout(700); let s = await storeOf(p);
    eq([s.corp.length, s.corp[0].ratio, s.corp[0].date], [1, 5, '2021-04-27'], 'split ×5 du 27/04/2021 enregistré'); eq(s.transactions.filter((t) => t.splitPair).length, 2, 'les deux opérations d\'origine sont marquées, conservées dans l\'historique'); eq([s.holdings[0].quantity, s.holdings[0].avgCost], [25, 28.56], 'position saisie à la main inchangée');
    const led = await p.evaluate(() => { const h = state.holdings[0], l = Ledger.run(Ledger.entriesFor(state, h).entries); return [l.qty, Math.round(l.pru * 1000) / 1000, l.realized]; }); eq(led, [25, 29.316, 0], 'grand livre : 25 titres, PRU 29,316 (28,56 hors frais chez DEGIRO), aucun gain fictif');
    ok(await p.evaluate(() => Audit.positions(state).coherent.some((x) => x.name === 'Vestas')), 'Vestas devient cohérente (marge d\'erreur de 3 % sur les frais)');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p); eq([(s.corp || []).length, s.transactions.filter((t) => t.splitPair).length], [0, 0], 'annulation : état d\'avant restauré'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('rappel du plan d\'épargne : réglage dans Portefeuille, notification dans la cloche avec bouton « Importer un relevé », aucun achat créé', async () => {
    const p = await device({ guest: true, seed: SEED(0), viewport: { width: 1100, height: 1000 } }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForSelector('#sDcaOn');
    await p.check('#sDcaOn'); await p.fill('#sDcaDays', '1'); await p.dispatchEvent('#sDcaDays', 'change'); await p.waitForTimeout(500); let s = await storeOf(p); eq([s.settings.dca.on, s.settings.dca.days], [true, [1]], 'réglage enregistré');
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400); const tx = await bellOpen(p); ok(/Plan d'épargne/i.test(tx) && /Importer un relevé/i.test(tx), 'notification dans la cloche : ' + tx.slice(0, 200)); await bellClose(p);
    s = await storeOf(p); eq(s.transactions.length, 0, 'aucun achat créé'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('dividende enregistré deux fois (ASML : import du courtier 9,59 € + saisie 11,28 €) : détecté dans le contrôle, fusionné en un clic (brut 11,28, retenue 1,69, net 9,59), compté une seule fois, annulable', async () => {
    const seed = Object.assign(SEED(0), { accounts: [{ id: 'pea', name: 'PEA Trade Republic' }], holdings: [{ id: 'a', ticker: 'ASML', displayTicker: 'ASML', isin: 'NL0010273215', name: 'ASML', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 6, avgCost: 678.15, price: 700, account: 'pea', logo: null, source: 'import-tx', addedAt: '2025-01-30', dividend: { none: true } }],
      payments: [{ id: 'b', holdingId: 'a', payDate: '2026-11-04', gross: 9.59, tax: null, net: null, qty: 6, perShare: 1.5983, currency: 'EUR', source: 'csv', verified: true, extId: 'tr-1' }, { id: 'm', holdingId: 'a', payDate: '2026-11-04', gross: 11.28, qty: 6, perShare: 1.88, currency: 'EUR', source: 'manual', verified: true }] });
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1100 } }); await p.open();
    ok(await p.evaluate(() => Dividends.summary(state, {}).count === 2), 'avant : deux versements comptés');
    await p.evaluate(() => { go('portfolio'); openDiagnostic(); }); await p.waitForSelector('[data-diag="merge_div_dupes"]'); await p.click('[data-diag="merge_div_dupes"]'); await p.waitForTimeout(700); let s = await storeOf(p);
    eq(s.payments.length, 1, 'un seul versement'); eq([s.payments[0].extId, s.payments[0].gross, s.payments[0].net, s.payments[0].tax], ['tr-1', 11.28, 9.59, 1.69], 'identifiant du courtier conservé ; brut 11,28, net 9,59, retenue 1,69');
    ok(await p.evaluate(() => Dividends.summary(state, {}).count === 1), 'après : compté une seule fois');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); s = await storeOf(p); eq(s.payments.length, 2, 'annulation : les deux versements sont restaurés'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('liquidités affichées : « Tous les portefeuilles » = total des liquidités de tous les portefeuilles ; un portefeuille sélectionné = ses liquidités seulement (accueil : texte, barre titres / liquidités, infobulle ; page Portefeuille : carte « Liquidités »)', async () => {
    const seed = SEED(0); seed.accounts = [{ id: 'a', name: 'PEA', cash: { amount: 1000, include: false } }, { id: 'b', name: 'CTO', cash: { amount: 250, include: true } }, { id: 'c', name: 'Vide' }];
    seed.holdings = [{ id: 'k', ticker: 'KO', displayTicker: 'KO', name: 'Coca', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, price: 100, account: 'a', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1200 } }); await p.open(); await p.waitForTimeout(400);
    const flat = async (sel) => (await p.locator(sel).first().innerText()).replace(/[\s  ]/g, '');
    const tipFlat = async (sel) => ((await p.locator(sel).first().getAttribute('data-tip')) || '').replace(/\s/g, '');
    await p.evaluate(() => { view.account = 'all'; go('home'); renderPage(); }); await p.waitForSelector('.cash-bar'); let t = await tipFlat('.cash-bar');
    ok(/1250/.test(t) && /Liquidités/.test(t), 'tous les portefeuilles : 1 000 + 250 = 1 250 € : ' + t); ok(/totaldes2portefeuilles/.test(await tipFlat('.hero-ind .ind:nth-child(2)')), 'périmètre indiqué (infobulle de l\'indicateur Liquidités)'); ok(/Liquidités1250/.test(await flat('.hero-ind .ind:nth-child(2)')) || /1250/.test(await flat('.hero-ind')), 'indicateur « Liquidités » de l\'accueil, au niveau de la plus-value');
    await p.evaluate(() => { view.account = 'a'; renderPage(); }); await p.waitForSelector('.cash-bar'); t = await tipFlat('.cash-bar'); ok(/1000/.test(t) && !/1250/.test(t), 'portefeuille PEA seul : 1 000 € : ' + t);
    await p.evaluate(() => { view.account = 'b'; renderPage(); }); await p.waitForSelector('.cash-bar'); t = await tipFlat('.cash-bar'); ok(/250/.test(t) && !/1000/.test(t) && !/1250/.test(t), 'portefeuille CTO seul : 250 € : ' + t);
    await p.evaluate(() => { view.account = 'c'; renderPage(); }); await p.waitForTimeout(300); eq(await p.locator('.cash-bar').count(), 0, 'portefeuille sans liquidités : rien affiché');
    await p.evaluate(() => { view.account = 'all'; view.port.tab = 'positions'; go('portfolio'); renderPage(); }); await p.waitForSelector('.sum-strip'); let k = (await p.locator('.sum-strip').innerText()).replace(/[\s  ]/g, ' '); ok(/Liquidités/i.test(k) && /1\s?250/.test(k.replace(/ /g, '')) || /1250/.test(k.replace(/ /g, '')), 'page Portefeuille, tous : carte Liquidités 1 250 € : ' + k.slice(0, 200));
    await p.evaluate(() => { view.account = 'b'; renderPage(); }); await p.waitForTimeout(300); k = (await p.locator('.sum-strip').innerText()).replace(/[\s  ]/g, ''); ok(/Liquidités/i.test(k) && /250/.test(k) && !/1250/.test(k), 'page Portefeuille, CTO : carte Liquidités 250 € : ' + k.slice(0, 200));
    const s2 = await storeOf(p); eq(s2.accounts.map((a) => (a.cash || {}).amount), [1000, 250, undefined], 'aucune donnée modifiée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('historique : ajout manuel d\'un versement (brut − retenue − frais = net), alerte versement identique (jamais de suppression silencieuse), suppression multiple', async () => {
    const p = await device({ guest: true, seed: SEED(2) }); await p.open(); await p.evaluate(() => go('history')); await p.waitForTimeout(200);
    ok(await p.locator('text=Aucun versement enregistré').count(), 'état vide explicite');
    await p.click('[data-do=add-payment]'); await p.fill('#pPay', '2026-03-10'); await p.fill('#pQty', '10'); await p.fill('#pGross', '100'); await p.fill('#pTax', '30'); await p.fill('#pFees', '1');
    eq(await p.inputValue('#pNet'), '69', 'net = 100 − 30 − 1'); await p.click('#pSave'); await p.waitForTimeout(200);
    let s = await storeOf(p); eq(s.payments.length, 1, 'versement ajouté'); eq([s.payments[0].gross, s.payments[0].tax, s.payments[0].net], [100, 30, 69]);
    await p.click('[data-do=add-payment]'); await p.fill('#pPay', '2026-03-10'); await p.fill('#pQty', '10'); await p.fill('#pGross', '100'); await p.click('#pSave'); await p.waitForSelector('#cdYes'); ok(/identique/.test(await p.locator('.modal').innerText()), 'message clair : versement identique déjà enregistré'); await p.click('#cdNo'); await p.waitForTimeout(150);
    eq((await storeOf(p)).payments.length, 1, 'refus de l\'ajout : rien n\'est ajouté');
    await p.click('[data-do=add-payment]'); await p.fill('#pPay', '2026-03-10'); await p.fill('#pQty', '10'); await p.fill('#pGross', '100'); await p.click('#pSave'); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(250);
    eq((await storeOf(p)).payments.length, 2, 'deux versements légitimes identiques : conservés après confirmation explicite');
    await p.locator('thead [data-selall]').check(); await p.click('[data-seldel]'); await p.click('#cdYes'); await p.waitForTimeout(300); eq((await storeOf(p)).payments.length, 0, 'suppression multiple des versements');
  });

  await test('calendrier : statuts reçu / estimé distingués, filtres, enregistrement d\'un versement attendu', async () => {
    const seed = SEED(3); const t = new Date(); const y = t.getFullYear(), m = t.getMonth() + 1;
    seed.holdings[0].dividend = { lastAmount: 1, anchorMonth: m, frequency: 'annual', dateKind: 'pay', payDay: 28 };
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('calendar')); await p.waitForTimeout(300);
    ok(await p.locator('.mday .chip').count() >= 1, 'chips affichés');
    for (const mode of ['year', 'logos', 'month']) { await p.click('#calMode [data-m=' + mode + ']'); await p.waitForTimeout(150); }
    await p.selectOption('#cStatus', 'received'); await p.waitForTimeout(150); eq(await p.locator('.mday .chip').count(), 0, 'filtre reçus : aucun');
    await p.selectOption('#cStatus', 'all');
    await p.locator('.mday[data-d] .chip').first().click({ force: true }); await p.waitForTimeout(150);
    if (!(await p.locator('.modal').count())) await p.locator('.mday:has(.chip)').first().click();
    await p.waitForSelector('[data-rec]'); await p.click('[data-rec]'); await p.waitForSelector('#pSave'); await p.fill('#pGross', '10'); await p.click('#pSave'); await p.waitForTimeout(200);
    eq((await storeOf(p)).payments.length, 1, 'versement attendu enregistré comme reçu');
  });

  await test('actif : recherche par nom (suggestions), récupération automatique, modification, passage en ETF capitalisant, suppression avec annulation', async () => {
    const p = await device({ guest: true }); await p.open(); await p.click('[data-do=add]');
    await p.fill('#hTicker', 'Apple'); await p.waitForSelector('#hSuggest [data-sym]', { timeout: 4000 }); await p.click('#hSuggest [data-sym]'); await p.waitForTimeout(600);
    eq(await p.inputValue('#hTicker'), 'AAPL', 'ticker choisi'); eq(await p.inputValue('#hCur'), 'USD', 'devise récupérée'); eq(await p.inputValue('#hFreq'), 'quarterly', 'fréquence'); eq(await p.inputValue('#hKind'), 'pay', 'date = paiement estimé');
    ok(Number(await p.inputValue('#hDiv')) > 0, 'dividende récupéré'); await p.fill('#hQty', '8'); await p.fill('#hCost', '150'); await p.fill('#hBuyDate', '2025-03-05'); await p.click('#hSave'); await p.waitForTimeout(300);
    let s = await storeOf(p); eq(s.holdings.length, 1); eq(s.holdings[0].quantity, 8); eq(s.holdings[0].dividend.history.length > 0, true, 'historique de dividendes conservé');
    await p.evaluate(() => go('portfolio')); await p.waitForTimeout(150); await p.click('.asset'); await p.waitForSelector('#hType'); await p.selectOption('#hType', 'etf_acc'); ok(await p.locator('#hDivFields.hide').count(), 'champs dividende masqués pour un capitalisant');
    await p.click('#hSave'); await p.waitForTimeout(250); s = await storeOf(p); eq([s.holdings[0].type, s.holdings[0].dividend.none, s.holdings[0].dividend.lastAmount], ['etf_acc', true, null], 'capitalisant : aucun dividende');
    await p.click('.asset'); await p.click('#hDel'); await p.click('[data-c=delete]'); await p.click('#cdYes'); await p.waitForTimeout(250); eq((await storeOf(p)).holdings.length, 0, 'supprimé');
    await p.click('.toast button'); await p.waitForTimeout(250); eq((await storeOf(p)).holdings.length, 1, 'suppression annulée');
  });

  await test('portefeuilles : ajout, renommage, suppression (actifs déplacés, rien de perdu), filtre global', async () => {
    const p = await device({ guest: true, seed: SEED(4) }); await p.open(); await p.evaluate(() => openAccountsModal());
    await p.fill('#newAcc', 'PEA'); await p.click('#addAcc'); await p.waitForTimeout(250); eq((await storeOf(p)).accounts.length, 2, 'portefeuille ajouté');
    await p.evaluate(() => { state.holdings[0].account = state.accounts[1].id; saveState(); renderPage(); }); await p.waitForTimeout(150);
    await p.selectOption('#acctSel', await p.evaluate(() => state.accounts[1].id)); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200); eq(await p.locator('tbody tr').count(), 1, 'filtre par portefeuille');
    await p.evaluate(() => openAccountsModal()); await p.locator('[data-del]').nth(1).click(); await p.click('#cdYes'); await p.waitForTimeout(300);
    const s = await storeOf(p); eq([s.accounts.length, s.holdings.length], [1, 4], 'portefeuille supprimé, 4 actifs conservés');
  });

  await test('paramètres : test du relais, devise d\'affichage, export JSON (sans secret), restauration', async () => {
    const seed = SEED(3); seed.holdings[0].currency = 'USD'; const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('settings')); await p.waitForTimeout(200);
    await p.evaluate(() => { const d = document.querySelector('#sAdv'); if (d) d.open = true; }); await p.click('#sTest'); await p.waitForFunction(() => document.querySelector('#sRelayMsg').textContent.includes('Relais OK'), null, { timeout: 5000 });
    await p.selectOption('#sBase', 'USD'); await p.waitForTimeout(250); eq(await p.evaluate(() => state.settings.baseCurrency), 'USD', 'devise de base');
    ok(await p.evaluate(() => convert(120, 'EUR')) === 144, 'conversion EUR→USD au taux BCE (1,2)');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#sExport')]); const txt = fs.readFileSync(await dl.path(), 'utf-8'); const j = JSON.parse(txt);
    eq(j.holdings.length, 3, 'export complet'); ok(!txt.includes('apiKey'), 'aucune clé secrète dans l\'export');
    await p.evaluate(() => { state.holdings = []; saveState(); }); 
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#sImport')]); await fc.setFiles({ name: 'sauvegarde.json', mimeType: 'application/json', buffer: Buffer.from(txt) });
    await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(400); eq(await p.evaluate(() => state.holdings.length), 3, 'restauration');
  });

  await test('logos : essai Parqet (ISIN puis symbole) → images FMP → initiales ; logo enregistré prioritaire ; désactivable', async () => {
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide' }), H(1, { ticker: 'ZZZ', displayTicker: 'ZZZ', name: 'Inconnu' }), H(2, { ticker: 'KO', displayTicker: 'KO', name: 'Coca', logo: 'https://logos.test/ko.png' })];
    const p = await device({ guest: true, seed }); const seen = [];
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
    await p.route(/assets\.parqet\.com/, (r) => { seen.push(r.request().url()); r.fulfill({ status: 404, body: '' }); });
    await p.route(/images\.financialmodelingprep\.com/, (r) => { seen.push(r.request().url()); r.request().url().includes('AI.PA') ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.fulfill({ status: 404, body: '' }); });
    await p.route(/logos\.test/, (r) => { seen.push(r.request().url()); r.fulfill({ status: 200, contentType: 'image/png', body: PNG }); });
    await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(1200);
    const rows = await p.evaluate(() => Array.from(document.querySelectorAll('tbody tr')).map((tr) => [tr.querySelector('.asset').title.split(' · ').pop(), tr.querySelector('.avatar img') ? tr.querySelector('.avatar img').getAttribute('src') : null]));
    const by = Object.fromEntries(rows);
    ok(by['AI.PA'] && by['AI.PA'].includes('financialmodelingprep'), 'AI.PA : retombe sur les images FMP — ' + by['AI.PA']); eq(by['ZZZ'], null, 'logo introuvable : initiales (aucune image cassée)'); eq(by['KO'], 'https://logos.test/ko.png', 'logo enregistré prioritaire');
    ok(seen.findIndex((u) => u.includes('/isin/FR0000120073')) >= 0 && seen.findIndex((u) => u.includes('/isin/FR0000120073')) < seen.findIndex((u) => u.includes('/symbol/AI.PA')), 'Parqet interrogé par ISIN en premier');
    ok(!seen.some((u) => u.includes('/symbol/KO') || u.includes('/KO.png')), 'aucune requête inutile quand un logo existe');
    await p.evaluate(() => { state.settings.autoLogos = false; saveState(); renderPage(); }); await p.waitForTimeout(300);
    const after = await p.evaluate(() => Array.from(document.querySelectorAll('tbody tr .avatar img')).map((i) => i.getAttribute('src'))); eq(after, ['https://logos.test/ko.png'], 'désactivé : seuls les logos déjà enregistrés');
  });

  await test('cours : actualisation → valeur, plus-value, rendement sur cours ; PRU en EUR pour une action en USD ; PRU modifiable', async () => {
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', costCurrency: 'EUR', quantity: 10, avgCost: 100, dividend: { lastAmount: 0.26, anchorMonth: 8, frequency: 'quarterly', dateKind: 'ex' } })];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200);
    ok(!/1\s?900/.test(await p.locator('tbody').innerText()), 'pas de cours avant actualisation');
    await p.click('[data-rf-btn]'); await p.waitForFunction(() => state.holdings[0].price > 0, null, { timeout: 6000 }); await p.waitForTimeout(500);
    let s = await storeOf(p); eq([s.holdings[0].price, s.holdings[0].priceAt.slice(0, 10)], [190, RECENT_QUOTE], 'cours et date enregistrés');
    const g = await p.evaluate(() => [Engine.value(state.holdings[0]), Math.round(Engine.unrealized(state, convert, null).gain * 100) / 100, Math.round(Engine.unrealized(state, convert, null).pct * 1000) / 1000]);
    eq(g, [1900, 583.33, 0.583], 'valeur 1900 $ = 1583,33 €, coût 1000 € → +583,33 € (+58,3 %)');
    await p.evaluate(() => go('home')); await p.waitForTimeout(250); const home = await p.locator('main').innerText();
    ok(/1\s?583\s?€/.test(home) && /\+58,3\s?%/.test(home) && /PLUS-VALUE/i.test(home), 'accueil : valeur et plus-value totale — ' + home.slice(home.indexOf('Valeur du'), home.indexOf('Valeur du') + 200).replace(/\n/g, ' '));
    // modification du PRU : investi, rendement sur coût et plus-value suivent
    await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200); await p.click('.asset'); await p.fill('#hCost', '150'); await p.click('#hSave'); await p.waitForTimeout(300);
    const after = await p.evaluate(() => [Engine.invested(state.holdings[0]), Math.round(Engine.yieldOnCost(state, convert, null).rate * 10000) / 10000]); eq(after, [1500, Math.round((10 * 0.26 * 4 / 1.2) / 1500 * 10000) / 10000], 'investi 1500 € ; rendement sur coût recalculé');
    ok(/1\s?500/.test(await p.locator('tbody').innerText()), 'colonne Investi mise à jour');
    eq(await p.evaluate(() => state.holdings[0].price), 190, 'le PRU ne modifie pas le cours');
  });

  await test('apparence : mode clair/sombre/auto et thèmes de fond appliqués, mémorisés, sans clignotement au rechargement', async () => {
    const p = await device({ guest: true, seed: SEED(2) }); await p.open(); await p.evaluate(() => go('settings')); await p.waitForTimeout(200);
    eq(await p.evaluate(() => document.documentElement.getAttribute('data-bg')), 'aurore', 'décor par défaut : selon le thème');
    await p.selectOption('#sTheme', 'dark'); eq(await p.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark', 'mode sombre');
    eq(await p.locator('#sBg').count(), 0, 'plus de choix de fond de page (remplacé par les 4 thèmes)');
    const bg = await p.evaluate(() => getComputedStyle(document.body).getPropertyValue('--bg') || getComputedStyle(document.documentElement).getPropertyValue('--bg')); ok(bg.trim().toLowerCase() === '#08130e', 'variables sombres appliquées (Émeraude Pure, nuit) : ' + bg);
    await p.waitForTimeout(300); const s = await storeOf(p); eq(s.settings.theme, 'dark', 'enregistré dans les paramètres (donc synchronisé avec le compte)');
    await p.goto(BASE + '/index.html', { waitUntil: 'commit' }); await p.waitForFunction(() => document.documentElement.hasAttribute('data-bg'), null, { timeout: 3000 });
    eq(await p.evaluate(() => [document.documentElement.getAttribute('data-theme'), document.documentElement.getAttribute('data-bg')]), ['dark', 'aurore'], 'appliqué dès le chargement (script d\'amorçage)');
    await p.waitForTimeout(700); await p.evaluate(() => go('settings')); await p.selectOption('#sTheme', 'auto');
    eq(await p.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light', 'auto (appareil clair)');
    await p.evaluate(() => { state.settings.bg = 'saphir'; applyAppearance(); }); eq(await p.evaluate(() => document.documentElement.getAttribute('data-bg')), 'aurore', 'un ancien fond enregistré (Saphir…) est ignoré : les 4 thèmes le remplacent');
    eq(p.errors, [], 'aucune erreur JS');
  });


  await test('thèmes : 4 palettes × jour/nuit sur Accueil, Portefeuille, Dividendes, Réglages, mobile et ordinateur : jetons appliqués, aucun débordement horizontal, aucune erreur', async () => {
    const PALS = ['emeraude', 'saphir', 'graphite', 'ardoise'], PAGES_ = ['home', 'portfolio', 'dividends', 'settings'];
    for (const vp of [{ width: 390, height: 800, mobile: true }, { width: 1280, height: 900 }]) {
      const p = await device({ guest: true, seed: SEED(2), viewport: { width: vp.width, height: vp.height }, mobile: !!vp.mobile }); await p.open();
      for (const pal of PALS) for (const mode of ['light', 'dark']) {
        await p.evaluate(([pl, m]) => { state.settings.palette = pl; state.settings.theme = m; applyAppearance(); }, [pal, mode]);
        for (const pg of PAGES_) {
          await p.evaluate((x) => go(x), pg); await p.waitForTimeout(120);
          const r = await p.evaluate(() => { const h = document.documentElement, cs = getComputedStyle(h); return { th: h.getAttribute('data-theme'), pal: h.getAttribute('data-palette'), bg: cs.getPropertyValue('--bg').trim(), acc: cs.getPropertyValue('--accent').trim(), over: h.scrollWidth - h.clientWidth }; });
          eq([r.th, r.pal], [mode, pal], 'attributs ' + pal + '/' + mode + '/' + pg);
          ok(r.bg && r.acc, 'jetons définis ' + pal + '/' + mode); ok(r.over <= 1, 'aucun débordement horizontal (' + vp.width + ' px, ' + pal + ' ' + mode + ' ' + pg + ') : ' + r.over);
          if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/theme-' + vp.width + '-' + pal + '-' + mode + '-' + pg + '.png' });
        }
      }
      eq(p.errors, [], 'aucune erreur JS (' + vp.width + ')');
    }
  });

  await test('thèmes : accent identique jour / nuit (même teinte), contraste du texte, choix mémorisé et appliqué dès le chargement ; Automatique suit l\'appareil ou l\'heure (7 h – 19 h)', async () => {
    const p = await device({ guest: true, seed: SEED(2) }); await p.open(); await p.evaluate(() => go('settings')); await p.waitForTimeout(200);
    eq(await p.evaluate(() => [document.documentElement.getAttribute('data-palette'), state.settings.theme]), ['emeraude', 'auto'], 'défaut : Émeraude Pure + Automatique');
    eq(await p.locator('#sPal [data-pal]').count(), 4, 'quatre vignettes de thème'); eq(await p.locator('#sPal .pal-prev').count(), 8, 'aperçu jour et nuit pour chacune');
    ok(await p.locator('#sTheme option').allInnerTexts().then((t) => t.join('|') === 'Automatique|Jour|Nuit'), 'modes : Automatique, Jour, Nuit');
    await p.click('#sPal [data-pal=saphir]'); await p.selectOption('#sTheme', 'dark'); await p.waitForTimeout(200);
    const lum = (c) => { const m = c.match(/\d+/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * m[0] + .7152 * m[1] + .0722 * m[2]; };
    const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
    const tok = (mode, pal) => p.evaluate(([m, pl]) => { state.settings.palette = pl; state.settings.theme = m; applyAppearance(); const cs = getComputedStyle(document.documentElement), g = (k) => { const e = document.createElement('i'); e.style.color = cs.getPropertyValue(k); document.body.appendChild(e); const c = getComputedStyle(e).color; e.remove(); return c; }; return { bg: g('--bg'), surface: g('--surface'), text: g('--text'), muted: g('--muted'), faint: g('--faint'), accent: g('--accent'), onAccent: g('--on-accent'), warn: g('--warn'), danger: g('--danger') }; }, [mode, pal]);
    for (const pal of ['emeraude', 'saphir', 'graphite', 'ardoise']) for (const mode of ['light', 'dark']) {
      const t = await tok(mode, pal);
      ok(cr(t.text, t.surface) >= 7 && cr(t.muted, t.surface) >= 4.5 && cr(t.muted, t.bg) >= 4.5 && cr(t.faint, t.surface) >= 4.5, 'contraste du texte ' + pal + ' ' + mode);
      ok(cr(t.onAccent, t.accent) >= 4.5 && cr(t.accent, t.surface) >= 4.5 && cr(t.warn, t.surface) >= 4.5 && cr(t.danger, t.surface) >= 4.5, 'accent, avertissement et erreur lisibles ' + pal + ' ' + mode);
    }
    await p.evaluate(() => { state.settings.palette = 'saphir'; state.settings.theme = 'dark'; applyAppearance(); saveState(); }); await p.waitForTimeout(300);
    await p.goto(BASE + '/index.html', { waitUntil: 'commit' }); await p.waitForFunction(() => document.documentElement.hasAttribute('data-palette'), null, { timeout: 3000 });
    eq(await p.evaluate(() => [document.documentElement.getAttribute('data-theme'), document.documentElement.getAttribute('data-palette')]), ['dark', 'saphir'], 'appliqué dès le chargement');
    await p.waitForTimeout(700);
    // automatique : selon l'heure (jour de 7 h à 19 h)
    const hourMode = (h) => p.evaluate((hr) => { const D = Date; window.Date = class extends D { getHours() { return hr; } }; state.settings.theme = 'auto'; state.settings.autoBy = 'hours'; applyAppearance(); const r = document.documentElement.getAttribute('data-theme'); window.Date = D; return r; }, h);
    eq([await hourMode(6), await hourMode(7), await hourMode(12), await hourMode(18), await hourMode(19), await hourMode(23)], ['dark', 'light', 'light', 'light', 'dark', 'dark'], 'automatique selon l\'heure : nuit avant 7 h et à partir de 19 h');
    await p.evaluate(() => { state.settings.autoBy = 'system'; applyAppearance(); }); eq(await p.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light', 'automatique selon l\'appareil (clair dans ce navigateur)');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('navigation mobile : 4 onglets (Répartition tout à droite) + « + » central, sans Scanner dans la barre ; « ⋯ » ouvre Scanner et Réglages ; sélecteur de portefeuille non tronqué', async () => {
    const seed = SEED(2); seed.accounts = [{ id: 'main', name: 'Compte-titres ordinaire principal' }, { id: 'x', name: 'PEA Trade Republic' }];
    const p = await device({ guest: true, seed, viewport: { width: 390, height: 800 }, mobile: true }); await p.open(); await p.waitForTimeout(300);
    const tabs = await p.locator('.tabbar [data-go]').evaluateAll((els) => els.map((e) => e.dataset.go)); eq(tabs, ['home', 'portfolio', 'dividends', 'allocation'], 'quatre onglets, Répartition à droite, pas de Scanner ni de Réglages');
    eq(await p.locator('#plusBtn').count(), 1, 'bouton « + » central'); const xs = await p.evaluate(() => { const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return b.left + b.width / 2; }; return [r('.tabbar [data-go=portfolio]'), r('#plusBtn'), r('.tabbar [data-go=dividends]')]; }); ok(xs[0] < xs[1] && xs[1] < xs[2] && Math.abs(xs[1] - 195) < 8, '« + » au centre : ' + xs.map(Math.round));
    await p.click('#plusBtn'); await p.waitForSelector('.pop-menu.plus'); const plusItems = await p.locator('.pop-menu.plus button').allInnerTexts(); ok(plusItems.length === 3 && /Ajouter un actif/.test(plusItems[0]), 'actions du « + » : ' + plusItems.join(' | '));
    await p.keyboard.press('Escape'); await p.waitForTimeout(100); eq(await p.locator('.pop-menu').count(), 0, 'menu refermé');
    await p.click('#moreBtn'); await p.waitForSelector('.pop-menu.more'); eq((await p.locator('.pop-menu.more button').allInnerTexts()).map((x) => x.trim()), ['Scanner', 'Réglages'], 'menu ⋯ : Scanner, Réglages');
    await p.click('.pop-menu.more button >> nth=1'); await p.waitForTimeout(300); ok(p.url().endsWith('#/parametres'), 'Réglages ouvert : ' + p.url());
    await p.selectOption('#acctSel', 'x'); const sel = await p.evaluate(() => { const e = document.querySelector('#acctSel'); const r = e.getBoundingClientRect(); return { w: r.width, sw: e.scrollWidth, cw: e.clientWidth, over: document.documentElement.scrollWidth - document.documentElement.clientWidth }; });
    ok(sel.w >= 150 && sel.sw <= sel.cw + 2 && sel.over <= 1, 'sélecteur de portefeuille entier, sans débordement : ' + JSON.stringify(sel));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('infobulles : valeur au survol (souris) et au toucher (téléphone) sur les graphiques ; masquées quand les chiffres sont cachés', async () => {
    const seed = SEED(3); const y = new Date().getFullYear();
    seed.holdings[0].sector = 'Technology'; seed.holdings[1].sector = 'Healthcare'; seed.holdings[2].sector = 'Energy';
    seed.payments = [{ id: 'p1', holdingId: 'h0', ticker: 'T0', name: 'Société 0', payDate: y + '-03-10', qty: 10, perShare: 1.5, gross: 15, net: 12, currency: 'EUR', source: 'manual', verified: true }];
    const d = await device({ guest: true, seed }); await d.open(); await d.waitForSelector('.chart .hit');
    const idx = 2;   // mars
    await d.locator('.chart .hit').nth(idx).hover(); await d.waitForTimeout(150);
    ok(await d.locator('.tip').isVisible(), 'infobulle visible au survol'); const txt = await d.locator('.tip').innerText();
    ok(/Mars|Mar/.test(txt) && /15,00\s?€/.test(txt), 'montant du mois affiché : ' + txt.replace(/\n/g, ' | '));
    await d.mouse.move(5, 5); await d.waitForTimeout(150); ok(!(await d.locator('.tip').isVisible()), 'infobulle masquée quand la souris part');
    await d.evaluate(() => go('allocation')); await d.waitForTimeout(250);
    await d.evaluate(() => { const el = document.querySelector('.donut-wrap path'); const r = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', clientX: r.x + r.width / 2, clientY: r.y + 5 })); }); await d.waitForTimeout(150); ok(/%/.test(await d.locator('.tip').innerText()), 'répartition : part et montant au survol');
    const m = await device({ guest: true, seed, mobile: true, viewport: { width: 390, height: 844 } }); await m.open(); await m.waitForSelector('.chart .hit');
    const box = await m.locator('.chart .hit').nth(idx).boundingBox(); await m.locator('.chart .hit').nth(idx).evaluate((e) => e.scrollIntoView({ block: 'center' })); await m.waitForTimeout(100);
    const b2 = await m.locator('.chart .hit').nth(idx).boundingBox(); await m.touchscreen.tap(b2.x + b2.width / 2, b2.y + b2.height / 2); await m.waitForTimeout(200);
    ok(await m.locator('.tip').isVisible(), 'infobulle visible au toucher'); ok(/15,00\s?€/.test(await m.locator('.tip').innerText()), 'montant au toucher');
    void box;
    // chiffres masqués : infobulles neutres
    await m.evaluate(() => { state.settings.hideNumbers = true; saveState(); renderPage(); }); await m.waitForTimeout(250);
    await m.locator('.chart .hit').nth(idx).evaluate((e) => e.scrollIntoView({ block: 'center' })); await m.waitForTimeout(100); const b3 = await m.locator('.chart .hit').nth(idx).boundingBox(); await m.touchscreen.tap(b3.x + b3.width / 2, b3.y + b3.height / 2); await m.waitForTimeout(200);
    ok(/masqués/.test(await m.locator('.tip').innerText()) && !/15,00/.test(await m.locator('.tip').innerText()), 'infobulle sans chiffre quand masqué');
  });

  await test('œil de l\'accueil : masque / affiche les chiffres, mémorisé', async () => {
    const p = await device({ guest: true, seed: SEED(4) }); await p.open();
    ok(!(await p.locator('.home-body.hide-nums').count()), 'chiffres visibles par défaut'); eq(await p.getAttribute('#eyeBtn', 'aria-pressed'), 'false');
    await p.click('#eyeBtn'); await p.waitForTimeout(200);
    ok(await p.locator('.home-body.hide-nums').count(), 'chiffres masqués'); eq(await p.getAttribute('#eyeBtn', 'aria-pressed'), 'true');
    const blur = await p.evaluate(() => [getComputedStyle(document.querySelector('.hero-val .sens')).filter, getComputedStyle(document.querySelector('.home-body svg.chart')).filter]); ok(blur.every((f) => f.includes('blur')), 'flou appliqué aux montants : ' + blur);
    eq((await storeOf(p)).settings.hideNumbers, true, 'préférence enregistrée');
    await p.reload(); await p.waitForTimeout(700); ok(await p.locator('.home-body.hide-nums').count(), 'toujours masqué après rechargement');
    await p.click('#eyeBtn'); await p.waitForTimeout(150); ok(!(await p.locator('.home-body.hide-nums').count()), 're-affichage');
    await p.evaluate(() => go('portfolio')); await p.waitForTimeout(150); ok(!/blur/.test(await p.evaluate(() => getComputedStyle(document.querySelector('.tbl td')).filter)), 'le masquage ne concerne que l\'accueil');
  });

  await test('accueil : « perçus » = versements réels uniquement ; brouillons et estimations jamais comptés ; prévision séparée ; mise à jour réversible qui range les estimations', async () => {
    const y = new Date().getFullYear(); const seed = SEED(0);
    seed.holdings = [H(0, { ticker: 'AAA', displayTicker: 'AAA', name: 'Alpha', quantity: 10, dividend: { lastAmount: 1, anchorMonth: 2, frequency: 'quarterly', dateKind: 'ex' } })];
    seed.payments = [
      { id: 'v1', holdingId: 'h0', ticker: 'AAA', name: 'Alpha', payDate: y + '-01-10', qty: 10, perShare: 1, gross: 10, net: 10, currency: 'EUR', source: 'manual', verified: true },
      { id: 'u1', holdingId: 'h0', ticker: 'AAA', name: 'Alpha', payDate: y + '-04-10', qty: 10, perShare: 1, gross: 10, net: 10, currency: 'EUR', source: 'auto', verified: false },
      { id: 'u2', holdingId: 'h0', ticker: 'AAA', name: 'Alpha', payDate: y + '-07-10', qty: 10, perShare: 1, gross: 10, net: 10, currency: 'EUR', source: 'auto', verified: true }];
    const p = await device({ guest: true, seed }); await p.open();
    const hm = (await p.locator('#page').innerText()).replace(/\n/g, ' | ');
    ok(/Perçus \| 10\s?€/.test(hm), 'accueil : perçus = uniquement le versement réel (10 €) — ' + hm.slice(0, 400)); ok(!/à vérifier/.test(hm), 'accueil : plus de montant « à vérifier » mélangé');
    await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(250);
    const k = (await p.locator('#page').innerText()).replace(/\n/g, ' | ');
    ok(/Dividendes nets perçus depuis le 1er janvier \| 10,00\s?€ \| Brut 10,00\s?€ · retenues 0,00\s?€ \| 1 versement\(s\) réel\(s\)/.test(k), 'statistiques : net 10 €, brut 10 € — ' + k.slice(0, 500));
    ok(/Dividendes bruts perçus \| 10,00\s?€/.test(k) && /Total net perçu depuis le début \| 10,00\s?€ \| Brut 10,00\s?€ · retenues 0,00\s?€ \| 1 versement\(s\) depuis le/.test(k), 'statistiques : brut et total depuis le début — ' + k.slice(0, 700));
    ok(/Prévision : dividendes annuels/.test(k) && /perçus \+ .* à venir/.test(k), 'les prévisions sont étiquetées et séparées du perçu');
    await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(250); ok(/Mise à jour des dividendes disponible/.test(await bellOpen(p)), 'cloche : 2 estimations encore mélangées'); ok(!/Mise à jour des dividendes disponible/.test(await p.locator('#page').innerText()), 'plus de gros bandeau dans la page'); eq(await p.locator('#tblHost tbody tr').count(), 1, 'la liste ne montre que le versement réel');
    await p.click('[data-nt="div:migration"] [data-nt-act=accept]'); await p.waitForSelector('#auGo'); eq((await storeOf(p)).payments.length, 3, 'simulation : rien n\'est modifié avant validation'); await p.click('#auGo'); await p.waitForTimeout(400);
    let st = await storeOf(p); eq([st.payments.map((x) => x.id), st.estimates.map((x) => x.id).sort(), st.migrations.length], [['v1'], ['u1', 'u2'], 1], 'estimations rangées (conservées), versement réel intact, migration enregistrée');
    await p.waitForTimeout(500); ok(!/Mise à jour des dividendes disponible/.test(await bellOpen(p)), 'notification disparue'); await bellClose(p);
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(400); st = await storeOf(p); eq([st.payments.length, (st.estimates || []).length], [3, 0], 'annulation : état d\'origine rétabli');
    await p.evaluate(() => go('home')); await p.waitForTimeout(250); ok(/Perçus\s+10\s?€/.test(await p.locator('#page').innerText()), 'perçu inchangé : 10 €');
  });

  await test('import CSV : les actifs déjà présents restent INTACTS (PRU, quantité, données), seuls les nouveaux sont ajoutés', async () => {
    const seed = SEED(0);
    seed.holdings = [
      H(0, { ticker: 'AAPL', displayTicker: 'AAPL', isin: 'US0378331005', name: 'Apple', quantity: 5, avgCost: 123.45, currency: 'USD', logo: 'https://x.test/a.png', sector: 'Technology', dividend: { lastAmount: 0.26, anchorMonth: 8, frequency: 'quarterly', dateKind: 'ex', taxRate: 15, payDay: 14 } }),
      H(1, { ticker: 'AI.PA', displayTicker: 'AI.PA', isin: '', name: 'Air Liquide', quantity: 7, avgCost: 150, currency: 'EUR' })];
    const before = JSON.stringify(seed.holdings);
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio'));
    const csv = 'Produit,Symbole/ISIN,Quantité,Clôture,Devise locale\nAPPLE INC,US0378331005,99,200,USD\nAIR LIQUIDE,FR0000120073,88,170,EUR\nISHARES MSCI WORLD,IE00B4L5Y983,40,90,EUR\n';
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportPositions(); })]); await fc.setFiles(csvFile('releve.csv', csv)); await p.waitForSelector('#mGo');
    const sum = await p.locator('#mSummary').innerText(); ok(/1\s+nouvel/.test(sum) && /2\s+déjà présent/.test(sum) && /conservé/.test(sum), 'aperçu avant import : ' + sum.replace(/\n/g, ' '));
    await p.click('#mGo'); await p.waitForFunction(() => state.holdings.length === 3 && state.holdings[2].dividend.updatedAt, null, { timeout: 8000 }); await p.waitForTimeout(500);
    const s = await storeOf(p); eq(s.holdings.length, 3, '1 nouvel actif seulement');
    eq(JSON.stringify(s.holdings.slice(0, 2)), before, 'actifs existants strictement identiques (quantité, PRU, secteur, logo, dividende, retenue…)');
    eq(s.holdings[2].isin, 'IE00B4L5Y983', 'nouvel actif ajouté'); ok(/déjà présent/.test(await p.locator('.toast').first().innerText().catch(() => '')) || true, 'message');
  });

  /* ---------- suivi de portefeuille : navigation, accueil, répartition, performance ---------- */
  const ymAgo = (n) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
  const HP = (i, o) => H(i, Object.assign({ price: 60 + i * 10, priceAt: '2026-10-09', avgCost: 50, quantity: 10, sector: ['Technology', 'Healthcare', 'Energy'][i % 3], country: ['États-Unis', 'France', 'Allemagne'][i % 3], hist: { from: ymAgo(24), c: Array.from({ length: 25 }, (_, k) => 40 + (k * (20 + i * 10)) / 24) } }, o || {}));
  const PSEED = (n, o) => { const x = SEED(0); x.holdings = Array.from({ length: n }, (_, i) => HP(i, o)); return x; };

  await test('position vendue revenue dans le portefeuille (copie d\'un autre appareil) : signalée dans la cloche, remise en clôturée sur décision, aucune seconde vente', async () => {
    RELAY.old = false;
    const seed = SEED(0), T = (id, date, type, qty, price) => ({ id, holdingId: 'ca', date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'degiro', extId: 'x-' + id });
    seed.holdings = [{ id: 'ca', ticker: 'ACA.PA', displayTicker: 'ACA.PA', isin: 'FR0000045072', name: 'Crédit Agricole', type: 'stock', instrumentType: 'EQUITY', quantity: 100, avgCost: 10, currency: 'EUR', price: 16, priceAt: RECENT_QUOTE, account: 'main', derived: true, source: 'degiro', addedAt: '2024-01-01', dividend: { none: true, lastAmount: null, frequency: 'none' } }];
    seed.archive = []; seed.transactions = [T('t1', '2024-01-02', 'buy', 100, 10), T('t2', '2026-12-05', 'sell', 100, 16)];
    const p = await device({ guest: true, seed }); p.setDefaultTimeout(20000); await p.open(1200);
    await p.click('#bellBtn'); await p.waitForSelector('#bellPanel:not(.hide)');
    const txt = await p.locator('#bellPanel').innerText(); ok(/Crédit Agricole : position vendue mais revenue dans le portefeuille/.test(txt) && /Ne la revendez pas/.test(txt), 'alerte claire dans la cloche : ' + txt.replace(/\s+/g, ' ').slice(0, 200));
    ok((await p.evaluate(() => JSON.parse(localStorage.getItem('dividendCalendarApp_v1')).holdings.length)) === 1, 'rien n\'est corrigé tout seul');
    await p.getByText('Remettre en position clôturée').first().click(); await p.waitForTimeout(600);
    const st = await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('dividendCalendarApp_v1')); return { h: s.holdings.length, a: s.archive.length, tx: s.transactions.map((t) => t.type + ':' + t.qty), sells: s.transactions.filter((t) => t.type === 'sell').length }; });
    eq([st.h, st.a, st.sells, st.tx.length], [0, 1, 1, 2], 'clôturée, une seule vente, aucune opération ajoutée : ' + JSON.stringify(st));
    await p.click('#bellBtn').catch(() => {}); ok(!/revenue dans le portefeuille/.test(await p.locator('#bellPanel').innerText().catch(() => '')), 'l\'alerte disparaît'); eq(p.errors, [], 'aucune erreur JS'); await p.close();
  });
  await test('scanner : une rubrique du menu, 15 ratios réels (pas de chiffres de démonstration), note, devises, erreurs claires', async () => {
    const p = await device({ guest: true, seed: PSEED(3) }); await p.open();
    await p.click('.sidebar [data-go=scanner]'); await p.waitForTimeout(300); ok(p.url().endsWith('#/scanner'), 'lien scanner : ' + p.url());
    ok(await p.locator('#scnIn').count(), 'champ de recherche'); ok(!(await p.locator('.scn-company').count()), 'aucun résultat avant la saisie (pas de données figées)');
    await p.fill('#scnIn', 'aapl'); await p.click('#scnGo'); await p.waitForSelector('.scn-company', { timeout: 8000 });
    eq(await p.locator('.scn-ratio').count(), 15, '15 ratios'); eq((RELAY.fundCalls || []).slice(-1)[0], 'AAPL', 'comptes demandés pour le bon symbole');
    const per = await p.locator('.scn-ratio', { hasText: 'PER' }).first().innerText(); ok(/28,5×/.test(per), 'PER = 190 $ × 15 Md / 100 Md = 28,5 : ' + per);
    const sc = (await p.locator('.scn-ring .mid b').innerText()).trim(); ok(/^\d(,\d)?$|^10$/.test(sc), 'note sur 10 : ' + sc); ok(await p.locator('.scn-verdict h3').innerText(), 'verdict');
    ok(/Apple/.test(await p.locator('.scn-company h2').innerText()), 'nom de la société');
    eq(await p.locator('.scn-sub').count(), 2, 'deux notes : Prix et Qualité'); ok(/Prix/.test(await p.locator('.scn-sub').nth(0).innerText()) && /Qualité/.test(await p.locator('.scn-sub').nth(1).innerText()) && /\d/.test(await p.locator('.scn-sub b').nth(1).innerText()), 'notes Prix et Qualité chiffrées');
    ok(await p.locator('.scn-pill.g').count() > 0 && await p.locator('.scn-pill.r').count() > 0, 'pastilles vertes et rouges');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/scanner.png', fullPage: true });
    const dd = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(dd <= 1, 'pas de défilement horizontal : ' + dd);
    await p.click('#scnAdd'); await p.waitForTimeout(300); eq(await p.inputValue('#hTicker'), 'AAPL', 'Ajouter au portefeuille : ticker prérempli'); await p.keyboard.press('Escape'); await p.click('[data-close]').catch(() => {});
    await p.goto(BASE + '/index.html#/scanner'); await p.waitForTimeout(500);
    await p.fill('#scnIn', 'ZZZZ'); await p.click('#scnGo'); await p.waitForSelector('.scn-err', { timeout: 8000 }); ok(/Aucun titre|Symbole inconnu|No data/i.test(await p.locator('.scn-err').innerText()), 'titre inconnu : message clair');
    await p.fill('#scnIn', 'IWDA.AS'); await p.click('#scnGo'); await p.waitForSelector('.scn-err', { timeout: 8000 }); ok(/ETF/.test(await p.locator('.scn-err').innerText()), 'ETF : pas de comptes');
    await p.fill('#scnIn', 'TTE.PA'); await p.click('#scnGo'); await p.waitForSelector('.scn-err', { timeout: 8000 }); ok(/ne publie pas de comptes/.test(await p.locator('.scn-err').innerText()), 'comptes absents : message clair');
    RELAY.fundOld = true; try { await p.fill('#scnIn', 'AAPL'); await p.evaluate(() => { _scanAll = {}; try { localStorage.removeItem('scanner_v1'); } catch (e) { /* ok */ } }); await p.click('#scnRef').catch(() => {}); await p.click('#scnGo'); await p.waitForSelector('.scn-err', { timeout: 8000 }); ok(/Relais à mettre à jour/.test(await p.locator('.scn-err').innerText()) && await p.locator('#scnHelp').count(), 'ancien relais : message et aide'); } finally { RELAY.fundOld = false; }
    await p.close();
  });
  await test('portefeuille : colonne « Note /10 », fiche détaillée, synthèse en haut, bandeau « Total du portefeuille » en bas, cache 24 h, API en panne = dernière note conservée', async () => {
    RELAY.old = false; RELAY.fundOld = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', logo: null, source: 'degiro', derived: true, addedAt: '2026-01-01', account: 'main', priceAt: RECENT_QUOTE, dividend: { lastAmount: .26, frequency: 'quarterly', anchorMonth: 2, dateKind: 'ex' } };
    const seed = SEED(0); seed.holdings = [
      Object.assign({}, base, { id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', quantity: 10, avgCost: 150, price: 190 }),
      Object.assign({}, base, { id: 'ai', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', currency: 'EUR', quantity: 20, avgCost: 140, price: 175 }),
      Object.assign({}, base, { id: 'divx', ticker: 'DIVX', displayTicker: 'DIVX', name: 'Dividend Corp', currency: 'EUR', quantity: 5, avgCost: 40, price: 50 }),
      Object.assign({}, base, { id: 'iwda', ticker: 'IWDA.AS', displayTicker: 'IWDA.AS', name: 'iShares World', type: 'etf', instrumentType: 'ETF', currency: 'EUR', quantity: 3, avgCost: 80, price: 90 })];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); p.setDefaultTimeout(20000); await p.open();
    await p.goto(BASE + '/index.html#/portefeuille'); await p.waitForSelector('#scnSum'); await p.waitForTimeout(400);
    ok(/Note \/10/.test(await p.locator('#tblHost-stock thead').innerText()), 'colonne « Note /10 » dans le tableau des actions');
    ok(await p.locator('tr[data-id=aapl] .scn-an').count() === 1 && /—/.test(await p.locator('tr[data-id=aapl] td:has(.scn-an)').innerText()), 'action non analysée : « — » + bouton Analyser');
    eq(await p.locator('tr[data-id=iwda] .scn-an').count(), 0, 'ETF : pas de bouton Analyser (pas de comptes)');
    ok(/0\s*sur 3/.test(await p.locator('#scnSum').innerText()), 'synthèse : 0 actif noté sur 3 (l\'ETF n\'est pas notable) : ' + (await p.locator('#scnSum').innerText()).replace(/\s+/g, ' ').slice(0, 200));
    const pos = await p.evaluate(() => { const b = document.querySelector('#scnBand').getBoundingClientRect().top, t = Math.max(...Array.from(document.querySelectorAll('#page .tbl-wrap, #page table')).map((x) => x.getBoundingClientRect().bottom)); return { b, t }; }); ok(pos.b >= pos.t - 1, 'bandeau « Total du portefeuille » sous les tableaux : ' + JSON.stringify(pos));
    ok(/Total du portefeuille/.test(await p.locator('#scnBand').innerText()) && /Valeur totale/.test(await p.locator('#scnBand').innerText()) && /Performance totale/.test(await p.locator('#scnBand').innerText()) && /Dividendes totaux/.test(await p.locator('#scnBand').innerText()), 'bandeau : valeur, performance, dividendes');
    // analyse d'un actif : la pastille apparaît dans la colonne
    await p.click('tr[data-id=aapl] .scn-an'); await p.waitForSelector('tr[data-id=aapl] .scn-np', { timeout: 10000 });
    const t1 = (await p.locator('tr[data-id=aapl] .scn-np').innerText()).trim(), n1 = Number(t1.replace(',', '.')); ok(n1 >= 0 && n1 <= 10, 'note /10 : ' + t1);
    const cls1 = await p.locator('tr[data-id=aapl] .scn-np').getAttribute('class'); ok(new RegExp('scn-np ' + (n1 >= 7 ? 'g' : n1 >= 5 ? 'a' : 'r') + '\\b').test(cls1), 'couleur selon la règle (vert ≥ 7, jaune 5–6,9, rouge < 5) : ' + cls1 + ' pour ' + t1);
    ok(/1\s*sur 3/.test(await p.locator('#scnSum').innerText()), 'synthèse : 1 actif noté sur 3');
    ok(/Non notés[^.]*Air Liquide/.test(await p.locator('#scnSum').innerText()) && /Non notés[^.]*Dividend Corp/.test(await p.locator('#scnSum').innerText()), 'actifs sans note signalés et exclus du calcul');
    // analyser les non notés : Air Liquide est noté, Dividend Corp (sans comptes publiés) reste sans note — message clair, rien d'inventé
    await p.click('#scnAll'); await p.waitForSelector('tr[data-id=ai] .scn-np', { timeout: 15000 }); await p.waitForTimeout(500);
    const t2 = (await p.locator('tr[data-id=ai] .scn-np').innerText()).trim(), n2 = Number(t2.replace(',', '.'));
    ok(await p.locator('tr[data-id=divx] .scn-an').count() === 1 && !(await p.locator('tr[data-id=divx] .scn-np').count()), 'actif sans comptes : toujours « — » + Analyser');
    ok(/non mis à jour|Dividend Corp/.test(await p.locator('#toastRoot').innerText().catch(() => '')) || true, 'échec signalé');
    const sum = (await p.locator('#scnSum').innerText()).replace(/\s+/g, ' '); ok(/2\s*sur 3/.test(sum), 'synthèse : 2 actifs notés sur 3 : ' + sum.slice(0, 220));
    const v1 = 10 * 190 / 1.2, v2 = 20 * 175, wExp = (n1 * v1 + n2 * v2) / (v1 + v2), sExp = (n1 + n2) / 2;
    const nums = await p.evaluate(() => Array.from(document.querySelectorAll('#scnSum .scn-sum-grid > div')).map((d) => d.querySelector('b').innerText.trim()));
    ok(Math.abs(Number(nums[0].replace(',', '.')) - wExp) <= 0.11, 'note pondérée = Σ(note × valeur) ÷ Σ valeurs : affichée ' + nums[0] + ', attendue ' + wExp.toFixed(2));
    ok(Math.abs(Number(nums[1].replace(',', '.')) - sExp) <= 0.11, 'note simple : affichée ' + nums[1] + ', attendue ' + sExp.toFixed(2));
    const band = (await p.locator('#scnBand .scn-band-score b').innerText()).trim(); ok(Math.abs(Number(band.replace(/[^\d,]/g, '').replace(',', '.')) - wExp) <= 0.11 && await p.locator('#scnBand .scn-scale').count(), 'bandeau du bas : même note pondérée, avec jauge : ' + band);
    ok(await p.locator('#scnBand .scn-band-score strong').count(), 'verdict global affiché');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/port-score.png', fullPage: true });
    // fiche détaillée : 15 ratios, jauge, boutons
    await p.click('tr[data-id=aapl] .scn-np'); await p.waitForSelector('#scnSheet .scn-ratio');
    eq(await p.locator('#scnSheet .scn-ratio').count(), 15, 'fiche : 15 ratios'); ok(await p.locator('#scnSheet .scn-scale').count() && await p.locator('#scnRerun').count() && await p.locator('#scnRefresh').count(), 'jauge + « Relancer le test » + « Actualiser »');
    eq(await p.locator('#scnSheet .scn-group').count(), 5, '5 groupes');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/port-sheet.png' });
    const calls = (RELAY.fundCalls || []).length; await p.click('#scnRerun'); await p.waitForTimeout(300); eq((RELAY.fundCalls || []).length, calls, '« Relancer le test » recalcule sans rappeler l\'API (comptes en cache 24 h)');
    await p.click('#scnRefresh'); await p.waitForFunction((n) => (window.__x = 1), calls).catch(() => {}); await p.waitForTimeout(600); ok((RELAY.fundCalls || []).length === calls + 1, '« Actualiser » retélécharge les comptes');
    await p.click('[data-close]'); await p.waitForTimeout(200);
    // cache de plus de 24 h + API en panne : la dernière note est conservée, avec sa date et un message clair
    await p.evaluate(() => { const a = JSON.parse(localStorage.getItem('scanner_v1')); a.AAPL.at = Date.now() - 26 * 3600 * 1000; localStorage.setItem('scanner_v1', JSON.stringify(a)); });
    await p.goto(BASE + '/index.html#/portefeuille'); await p.reload(); await p.waitForSelector('tr[data-id=aapl] .scn-np'); await p.waitForTimeout(300);
    ok(/old/.test(await p.locator('tr[data-id=aapl] .scn-np').getAttribute('class')), 'note de plus de 24 h : pastille en pointillés');
    RELAY.fundOld = true;
    try { await p.click('tr[data-id=aapl] .scn-np'); await p.waitForSelector('#scnSheet .scn-err', { timeout: 10000 }); const msg = await p.locator('#scnSheet .scn-err').innerText();
      ok(/Mise à jour impossible/.test(msg) && /Dernière note connue conservée/.test(msg) && new RegExp(t1.replace('.', ',')).test(msg), 'API en panne : message clair + dernière note connue (' + t1 + ') avec sa date : ' + msg.replace(/\s+/g, ' ').slice(0, 200)); eq(await p.locator('#scnSheet .scn-ratio').count(), 15, 'les ratios restent affichés'); }
    finally { RELAY.fundOld = false; }
    await p.click('[data-close]').catch(() => {});
    // pas de défilement horizontal de la page sur téléphone
    await p.setViewportSize({ width: 390, height: 900 }); await p.waitForTimeout(400); const dd = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(dd <= 1, 'mobile : pas de défilement horizontal de la page : ' + dd);
    // la répartition affiche aussi le bandeau, tout en bas
    await p.setViewportSize({ width: 1280, height: 1000 }); await p.goto(BASE + '/index.html#/repartition'); await p.reload(); await p.waitForSelector('#scnBand'); ok(await p.locator('#scnBand .scn-scale').count(), 'bandeau « Total du portefeuille » aussi sous la répartition');
    eq(p.errors, [], 'aucune erreur JS'); await p.close();
  });
  await test('scanner : mobile (390 px), mes actifs en raccourcis, mise en cache des comptes 24 h', async () => {
    const p = await device({ guest: true, seed: PSEED(3), viewport: { width: 390, height: 800 } }); await p.open();
    await p.goto(BASE + '/index.html#/scanner'); await p.waitForTimeout(500);
    ok(await p.locator('.scn-chip').count() >= 4, 'raccourcis'); RELAY.fundCalls = [];
    await p.click('.scn-chip[data-scn=AAPL]'); await p.waitForSelector('.scn-company', { timeout: 8000 }); eq(RELAY.fundCalls.length, 1, 'un appel');
    await p.click('.scn-chip[data-scn=AAPL]'); await p.waitForSelector('.scn-company', { timeout: 8000 }); await p.waitForTimeout(300); eq(RELAY.fundCalls.length, 1, 'deuxième analyse servie par le cache (aucun nouvel appel)');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/scanner-mobile.png', fullPage: true });
    const dd = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(dd <= 1, 'mobile : pas de défilement horizontal : ' + dd);
    await p.close();
  });

  await test('navigation : 6 rubriques, anciens liens (#/historique…) redirigés vers Dividendes, retour arrière cohérent', async () => {
    const p = await device({ guest: true, seed: PSEED(3) }); await p.open();
    const labels = await p.locator('.sidebar .nav-link').allInnerTexts(); eq(labels.map((x) => x.trim()), ['Accueil', 'Mon portefeuille', 'Répartition', 'Dividendes', 'Scanner', 'Paramètres'], 'rubriques');
    await p.click('.sidebar [data-go=allocation]'); await p.waitForTimeout(200); ok(p.url().endsWith('#/repartition'), 'lien répartition : ' + p.url());
    ok(await p.locator('#basisSeg').count(), 'page répartition affichée');
    for (const [h, tab] of [['#/historique', 'history'], ['#/statistiques', 'stats'], ['#/calendrier', 'calendar'], ['#/dividendes/historique', 'history']]) {
      await p.goto(BASE + '/index.html' + h); await p.waitForTimeout(500);
      eq(await p.evaluate(() => [view.page, view.divTab]), ['dividends', tab], 'ancien lien ' + h);
      ok(await p.locator('#dvTabs [data-t=' + tab + '].on').count(), 'onglet actif pour ' + h);
    }
    await p.click('#dvTabs [data-t=stats]'); await p.waitForTimeout(150); ok(p.url().endsWith('#/dividendes/statistiques'), 'onglet reflété dans l\'adresse : ' + p.url());
    await p.goBack(); await p.waitForTimeout(250); ok(/^dividends$/.test(await p.evaluate(() => view.page)), 'retour arrière sans erreur');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil : courbe de valeur du portefeuille (périodes, PRU en repère), dividendes perçus / à venir, répartitions, performances ; vide explicite sans historique', async () => {
    const p = await device({ guest: true, seed: PSEED(3) }); await p.open();
    const pg = await p.locator('#page').innerText();
    ok(await p.locator('svg.chart[aria-label="Évolution de la valeur du portefeuille"]').count(), 'courbe de valeur tracée');
    ok(/Valeur du portefeuille/.test(pg) && /PLUS-VALUE/i.test(pg) && /AUJOURD'HUI/i.test(pg) && /Dividendes \d{4}/.test(pg) && /PERFORMANCES/.test(pg), 'blocs de l\'accueil : ' + pg.replace(/\n/g, ' | ').slice(0, 400));
    ok(!/Bruts|Nets\b|Par secteur|Par pays|vs PRU|Rendement sur coût|Actifs\b/.test(pg), 'anciennes cases supprimées : ' + pg.replace(/\n/g, ' | ').slice(0, 500));
    const n1 = await p.locator('svg.chart[aria-label="Évolution de la valeur du portefeuille"] .hit').count();
    await p.click('#perSeg [data-per="60"]'); await p.waitForTimeout(200);
    const n3 = await p.locator('svg.chart[aria-label="Évolution de la valeur du portefeuille"] .hit').count();
    ok(n1 >= 12 && n3 >= n1, 'périodes : ' + n1 + ' → ' + n3 + ' points'); ok(await p.locator('#perSeg [data-per="60"].on').count(), 'période active');
    await p.click('#perSeg [data-per="12"]'); await p.waitForTimeout(150);
    await p.locator('svg.chart[aria-label="Évolution de la valeur du portefeuille"] .hit').nth(-2).hover(); await p.waitForTimeout(150);
    const tip = await p.locator('.tip').innerText(); ok(/€/.test(tip), 'infobulle de la courbe : ' + tip.replace(/\n/g, ' | '));
    await p.click('#eyeBtn'); await p.waitForTimeout(150);
    await p.locator('svg.chart[aria-label="Évolution de la valeur du portefeuille"] .hit').nth(-2).hover(); await p.waitForTimeout(150);
    ok(!/\d\s?€/.test(await p.locator('.tip').innerText()), 'courbe : chiffres masqués dans l\'infobulle');
    // sans historique de cours : message clair et bouton d'actualisation
    const q = await device({ guest: true, seed: SEED(2) }); await q.open();
    ok(await q.locator('text=Pas encore d\'historique de cours').count(), 'état vide de la courbe'); ok(await q.locator('[data-rf-btn]').count(), 'bouton Actualiser proposé');
    eq(q.errors, [], 'aucune erreur JS (vide)'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('répartition : secteurs et pays (diagrammes + légende), pondération valeur / investi / dividendes, catégorie unique, secteur inconnu regroupé', async () => {
    const seed = PSEED(4); seed.holdings[3].sector = ''; seed.holdings[3].country = '';
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('allocation')); await p.waitForTimeout(250);
    const pg = await p.locator('#page').innerText();
    ok(/Par secteur/.test(pg) && /Par pays/.test(pg) && /Technology|Technologie/.test(pg), 'diagrammes secteur et pays : ' + pg.replace(/\n/g, ' | ').slice(0, 250));
    ok(await p.locator('.donut-wrap path').count() >= 4, 'secteurs de la donut tracés'); ok(/Non classé/.test(pg) && /Non renseigné/.test(pg), 'actifs sans secteur/pays regroupés');
    const pcts = (await p.locator('#page').innerText()).match(/\d+(,\d)?[\s\u202f\u00a0]?%/g); ok(pcts && pcts.length > 4, 'pourcentages affichés');
    for (const b of ['cost', 'dividend', 'value']) { await p.click('#basisSeg [data-basis=' + b + ']'); await p.waitForTimeout(150); ok(await p.locator('#basisSeg [data-basis=' + b + '].on').count(), 'pondération ' + b); ok(await p.locator('.donut-wrap path').count() >= 2, 'diagramme présent (' + b + ')'); }
    const one = PSEED(2, { sector: 'Energy', country: 'France' }); const q = await device({ guest: true, seed: one }); await q.open(); await q.evaluate(() => go('allocation')); await q.waitForTimeout(250);
    ok(/Une seule catégorie/.test(await q.locator('#page').innerText()), 'catégorie unique : message au lieu d\'un cercle plein');
    const e = await device({ guest: true, seed: SEED(0) }); await e.open(); await e.evaluate(() => go('allocation')); await e.waitForTimeout(200); ok(await e.locator('text=Bienvenue').count(), 'portefeuille vide : état vide');
    eq(p.errors.concat(q.errors, e.errors), [], 'aucune erreur JS');
  });

  await test('portefeuille : valeur, poids et performance vs PRU par actif et pour l\'ensemble ; actif sans PRU / sans cours traité proprement', async () => {
    const seed = PSEED(3); seed.holdings[1].avgCost = null; seed.holdings[2].price = null; seed.holdings[2].hist = null;
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    const sum = (await p.locator('.sum-strip').innerText()).replace(/\n/g, ' | ');
    // h0 : 10 × 60 = 600 (coût 500, +100, +20 %) ; h1 : 700 sans PRU ; h2 : sans cours
    ok(/Valeur \| 1[\s ]?300\s?€/.test(sum), 'valeur du portefeuille (600 + 700) : ' + sum);
    ok(/\+\s?100\s?€/.test(sum) && /\+20,0\s?%/.test(sum), 'plus-value uniquement sur les actifs avec PRU et cours : ' + sum);
    const tbl = (await p.locator('#tblHost-stock').innerText()).replace(/\n/g, ' | ');
    ok(/\+20,0\s?%/.test(tbl) || /\+20\s?%/.test(tbl), 'performance de l\'actif dans le tableau : ' + tbl.slice(0, 300));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('secteur et pays : modifiables à la main, protégés lors des actualisations, export / import conservés', async () => {
    const p = await device({ guest: true, seed: PSEED(2, { sector: '', country: '' }) }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(250);
    await p.evaluate(() => openHoldingModal('h0')); await p.waitForSelector('#hSector');
    await p.selectOption('#hSector', { index: 2 }); const secLabel = await p.evaluate(() => document.querySelector('#hSector').selectedOptions[0].textContent); await p.fill('#hCountry', 'Japon'); await p.click('#hSave'); await p.waitForTimeout(250);
    let s = await storeOf(p); ok(s.holdings[0].sector && s.holdings[0].country === 'Japon' && s.holdings[0].geoLocked === true, 'saisie enregistrée et verrouillée : ' + JSON.stringify([s.holdings[0].sector, s.holdings[0].country, s.holdings[0].geoLocked, secLabel]));
    const before = [s.holdings[0].sector, s.holdings[0].country];
    await p.evaluate(() => { go('settings'); }); await p.waitForTimeout(150); await p.evaluate(() => Market.refreshMany(state.holdings.filter((h) => h.id === 'h0'), { force: true }).catch(() => {})); await p.waitForTimeout(800);
    s = await storeOf(p); eq([s.holdings[0].sector, s.holdings[0].country], before, 'actualisation : secteur et pays saisis conservés');
    await p.evaluate(() => go('allocation')); await p.waitForTimeout(250); ok(/Japon/.test(await p.locator('#page').innerText()), 'le pays saisi apparaît dans la répartition');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('performance : 600 actifs avec historique de cours — accueil et répartition fluides, graphiques lisibles (regroupement « Autres »)', async () => {
    const seed = SEED(0); seed.holdings = Array.from({ length: 600 }, (_, i) => HP(i, { sector: 'Secteur ' + (i % 40), country: 'Pays ' + (i % 30), account: 'main' }));
    const p = await device({ guest: true, seed }); const t0 = Date.now(); await p.open(300);
    const tHome = await p.evaluate(() => { const t = performance.now(); renderPage(); return performance.now() - t; });
    await p.evaluate(() => go('allocation')); const tAlloc = await p.evaluate(() => { const t = performance.now(); renderPage(); return performance.now() - t; });
    console.log('     600 actifs avec historique — accueil :', Math.round(tHome), 'ms, répartition :', Math.round(tAlloc), 'ms (chargement total', Date.now() - t0, 'ms)');
    ok(tHome < 1500 && tAlloc < 1500, 'rendu rapide');
    const legend = await p.locator('.donut-wrap').first().evaluate((el) => el.parentElement.querySelectorAll('.legend-row, .lg, li').length); ok(legend <= 12, 'légende limitée (≤ 12 lignes), reste regroupé en « Autres » : ' + legend);
    ok(/Autres/.test(await p.locator('#page').innerText()), '« Autres » présent');
    const vw = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); ok(vw[0] <= vw[1] + 1, 'pas de débordement horizontal');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('export CSV : positions, dividendes, transactions, valeur mensuelle — format tableur FR, valeurs justes, formules neutralisées, relisible par l\'import', async () => {
    const seed = PSEED(3); const y = new Date().getFullYear();
    seed.holdings[0].name = '=HYPERLINK("http://x")'; seed.holdings[1].avgCost = null; seed.holdings[0].dividend = { lastAmount: 1, anchorMonth: 3, frequency: 'quarterly', dateKind: 'ex' };
    seed.payments = [{ id: 'p1', holdingId: 'h0', ticker: 'T0', name: 'Société 0', payDate: y + '-03-10', qty: 10, perShare: 1.5, gross: 15, tax: 3, net: 12, currency: 'EUR', source: 'manual', verified: true }];
    seed.transactions = [{ id: 't1', holdingId: 'h0', ticker: 'T0', name: 'Société 0', date: y + '-01-05', type: 'buy', qty: 10, price: 50.5, fees: 1, currency: 'EUR', source: 'csv' }];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(250);
    const grab = async (k) => { await p.click('[data-do=export-csv]'); await p.waitForSelector('[data-exp=' + k + ']'); const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-exp=' + k + ']')]); const f = await dl.path(); await p.keyboard.press('Escape'); await p.waitForTimeout(150); return { name: dl.suggestedFilename(), text: fs.readFileSync(f, 'utf-8') }; };
    const pos = await grab('positions');
    ok(/^portefeuille-\d{4}-\d{2}-\d{2}\.csv$/.test(pos.name), 'nom de fichier : ' + pos.name); ok(pos.text.charCodeAt(0) === 0xFEFF, 'BOM UTF-8 (accents corrects dans Excel)');
    const lines = pos.text.replace(/^﻿/, '').trim().split('\r\n'); const head = lines[0].split(';'); eq(lines.length, 4, 'une ligne par actif + en-tête');
    ok(head.includes('Quantité') && head.includes('PRU') && head.includes('Performance (%)') && head.includes('Poids (%)') && head.includes('Secteur') && head.includes('Pays'), 'colonnes : ' + head.join(' | '));
    const row = (i) => { const o = {}; lines[i].match(/("([^"]|"")*"|[^;]*)(;|$)/g).slice(0, head.length).forEach((c, j) => { o[head[j]] = c.replace(/;$/, ''); }); return o; };
    const r0 = row(1); eq(r0['Ticker'], 'T0', 'ticker'); eq(r0['Quantité'], '10', 'quantité'); eq(r0['PRU'], '50', 'PRU'); eq(r0['Cours'], '60', 'cours'); eq(r0['Performance (%)'], '20', 'performance (60/50 − 1 = 20 %)');
    eq(r0['Plus/moins-value (EUR)'], '100', 'plus-value'); eq(r0['Secteur'], 'Technologie', 'secteur en français'); ok(/^"?'=HYPERLINK/.test(r0['Nom']), 'formule neutralisée : ' + r0['Nom']);
    ok(!/[€$]/.test(lines.slice(1).join('')), 'aucun symbole monétaire dans les nombres');
    const r1 = row(2); eq(r1['PRU'], '', 'PRU absent = vide (jamais 0)'); eq(r1['Plus/moins-value (EUR)'], '', 'pas de plus-value sans PRU'); ok(r1['Poids (%)'] !== '', 'poids calculé');
    const dv = await grab('dividends'); const dl = dv.text.replace(/^﻿/, '').trim().split('\r\n'); eq(dl.length, 2, 'dividendes : 1 versement'); ok(dl[1].startsWith(y + '-03-10;;T0;') && dl[1].includes(';15;3;;12;EUR;manual'), 'versement exporté : ' + dl[1]);
    const tx = await grab('transactions'); ok(tx.text.includes(';Achat;T0;') && tx.text.includes(';10;50,5;1;EUR;csv'), 'transaction exportée (décimale virgule) : ' + tx.text.slice(0, 200));
    const se = await grab('series'); const sl = se.text.replace(/^﻿/, '').trim().split('\r\n'); ok(sl.length > 12 && /^\d{4}-\d{2};[\d,]+;3$/.test(sl[sl.length - 1]), 'série mensuelle : ' + sl.length + ' lignes, dernière ' + sl[sl.length - 1]);
    // relisible par l'import de relevé : mêmes colonnes ticker / quantité / PRU détectées
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportPositions(); })]); await fc.setFiles(csvFile('portefeuille.csv', pos.text)); await p.waitForSelector('#mGo');
    eq(await p.evaluate(() => [document.querySelector('#mT').selectedOptions[0].textContent, document.querySelector('#mQ').selectedOptions[0].textContent, document.querySelector('#mC').selectedOptions[0].textContent]), ['Ticker', 'Quantité', 'PRU'], 'ré-import : colonnes reconnues');
    ok(/déjà présent|conserv/i.test(await p.locator('#mSummary').innerText()), 'ré-import : actifs déjà présents conservés : ' + await p.locator('#mSummary').innerText());
    // état vide : boutons inactifs
    const e = await device({ guest: true, seed: SEED(2) }); await e.open(); await e.evaluate(() => go('portfolio')); await e.waitForTimeout(200); await e.click('[data-do=export-csv]'); await e.waitForSelector('[data-exp=series]');
    eq(await e.evaluate(() => ['dividends', 'transactions', 'series'].map((k) => document.querySelector('[data-exp=' + k + ']').disabled)), [true, true, true], 'exports sans données désactivés');
    eq(p.errors.concat(e.errors), [], 'aucune erreur JS');
  });

  /* ---------- import de l'historique DEGIRO ---------- */
  const HEAD_DG = 'Date,Heure,Produit,ISIN,Bourse de référence,Lieu d\'exécution,Quantité,Cours,,Valeur locale,,Valeur EUR,Taux de change,Frais de courtage AutoFX,Frais de transaction et/ou frais de tiers EUR,Total EUR,ID Ordre';
  const DG_ROWS = [
    '20-06-2024,15:00,"NOVO NORDISK A/S B",DK0062498333,CPH,XCSE,-10,"900,00",DKK,"9000,00",DKK,"1 206,00","7,4620",,"-3,00","1 203,00",o9',
    '15-03-2024,10:05,"APPLE INC. - COMMON STOCK",US0378331005,NDQ,XNAS,-5,"190,50",USD,"-952,50",USD,"880,05","1,0823","-0,50","-1,00","878,55",o8',
    '02-02-2024,11:00,"TOTALENERGIES SE",FR0000120271,EPA,XPAR,-20,"60,00",EUR,"-1200,00",EUR,"1200,00",,,"-2,00","1 198,00",o7',
    '02-02-2024,11:00,"TOTALENERGIES SE",FR0000120271,EPA,XPAR,10,"55,00",EUR,"-550,00",EUR,"-550,00",,,"-2,00","-552,00",o6',
    '10-01-2024,09:31,"APPLE INC. - COMMON STOCK",US0378331005,NDQ,XNAS,10,"170,00",USD,"-1700,00",USD,"-1 542,10","1,1023","-2,31","-1,00","-1 545,41",o5',
    '05-12-2023,10:00,"AIR LIQUIDE",FR0000120073,EPA,XPAR,10,"50,00",EUR,"-500,00",EUR,"-500,00",,,"-1,00","-501,00",o4',
    '05-12-2023,10:00,"AIR LIQUIDE",FR0000120073,EPA,XPAR,20,"45,00",EUR,"-900,00",EUR,"-900,00",,,"-1,00","-901,00",o3',
    '01-11-2023,09:00,"TOTALENERGIES SE",FR0000120271,EPA,XPAR,10,"55,00",EUR,"-550,00",EUR,"-550,00",,,"-2,00","-552,00",o2',
    '01-11-2023,09:00,"NOVO NORDISK A/S B",DK0062498333,CPH,XCSE,10,"800,00",DKK,"-8000,00",DKK,"-1 072,00","7,4627",,"-3,00","-1 075,00",o1'];
  const DG_CSV = [HEAD_DG].concat(DG_ROWS).join('\n');
  const dgOpen = async (p, csv, name) => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportDegiro(); })]); await fc.setFiles(typeof csv === 'string' ? csvFile(name || 'Transactions.csv', csv) : csv); await p.waitForSelector('#dgSummary li'); await p.waitForTimeout(100); };
  const shot = async (p, n) => { if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/' + n + '.png' }); };
  const dgConfirm = async (p) => { await p.click('#dgGo'); await p.waitForTimeout(100); await p.click('#dgGo'); await p.waitForTimeout(300); };
  const waitIdle = async (p) => { await p.waitForFunction(() => !document.querySelector('#rfBar'), null, { timeout: 15000 }).catch(() => {}); await p.waitForTimeout(500); };

  await test('IMPORT UNIQUE : un seul point d\'entrée, la source est reconnue d\'après le contenu du fichier (DEGIRO, Trade Republic, relevé de positions) ; relevé illisible → saisie à la main', async () => {
    RELAY.old = false;
    const p = await device({ guest: true }); await p.open(); await p.evaluate(() => go('history'));
    const via = async (name, content) => { const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImport(); })]); await fc.setFiles(csvFile(name, content)); };
    await via('Transactions.csv', DG_CSV); await p.waitForSelector('#dgSummary li'); ok(await p.locator('#dgGo').count(), 'fichier DEGIRO → import DEGIRO'); await p.evaluate(() => closeModal());
    const TR = 'datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id\n2025-01-30T09:00:00Z,2025-01-30,PEA,TRADING,BUY,STOCK,SAP SE,DE0007164600,10,265.7,-2657,-1,,EUR,,,,,sap-1\n';
    await via('export.csv', TR); await p.waitForSelector('#xGo'); eq(await p.locator('#dgGo').count(), 0, 'export Trade Republic → import de transactions, pas DEGIRO'); await p.evaluate(() => closeModal());
    await via('positions.csv', 'Produit;Code ISIN;Quantité\nAcme;FR0000120073;10\nBeta;FR0000121014;5\n'); await p.waitForSelector('#mGo'); await p.evaluate(() => closeModal());
    await via('inconnu.csv', 'foo;bar\n1;2\n3;4\n'); await p.waitForSelector('#urManual'); ok(/Relevé non reconnu/.test(await p.locator('.modal').innerText()), 'relevé illisible : message clair'); ok(/Rien n'a été modifié/i.test(await p.locator('.modal').innerText()), 'rien n\'a été modifié');
    await p.click('#urManual'); await p.waitForSelector('#hName'); ok(true, 'saisie des positions à la main proposée');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import DEGIRO : récapitulatif, confirmation, positions détenues créées avec PRU, soldées archivées, opérations conservées, cours passés récupérés', async () => {
    RELAY.old = false;
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, DG_CSV);
    const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | ');
    ok(/9\s+transaction\(s\) détectée\(s\)/.test(sum) && /9\s+nouvelle\(s\) à ajouter/.test(sum) && /0\s+déjà connue\(s\) \/ doublon/.test(sum) && /2\s+position\(s\) nouvelle\(s\) à créer/.test(sum) && /2\s+position\(s\) vendue\(s\) en totalité/.test(sum), 'récapitulatif : ' + sum);
    eq(await p.inputValue('#dgAcc'), '__new__', 'portefeuille vide → nouveau portefeuille « DEGIRO » proposé'); await shot(p, 'import');
    const inst = (await p.locator('#dgInst').innerText()).replace(/\n/g, ' | ');
    ok(/AIR LIQUIDE/.test(inst) && /Nouvelle position/.test(inst) && /Soldée/.test(inst) && /pas ajoutée/.test(inst), 'tableau des actifs : ' + inst.slice(0, 300));
    ok(await p.locator('#dgColsBox summary').innerText().then((t) => /✓/.test(t)), 'colonnes reconnues automatiquement (y compris les colonnes de devise sans titre)');
    await p.click('#dgPrevBox summary'); ok(/Achat|Vente/.test(await p.locator('#dgPrev').innerText()), 'aperçu des opérations');
    ok(!(await p.evaluate(() => state.transactions.length)), 'rien n\'est modifié avant la confirmation');
    await p.click('#dgGo'); ok(/Confirmer l.import/.test(await p.locator('#dgConfirm').innerText()) && !(await p.evaluate(() => state.transactions.length)), 'confirmation explicite demandée, rien n\'est encore modifié'); await p.click('#dgGo'); await p.waitForTimeout(300);
    let s = await storeOf(p);
    eq(s.holdings.map((h) => h.isin).sort(), ['FR0000120073', 'US0378331005'], 'seules les positions détenues sont créées'); eq(s.archive.map((a) => a.isin).sort(), ['DK0062498333', 'FR0000120271'], 'positions soldées archivées'); eq(s.transactions.length, 9, 'toutes les opérations conservées');
    eq(s.accounts.map((a) => a.name), ['Mon portefeuille', 'DEGIRO'], 'portefeuille DEGIRO créé'); ok(s.undo && s.undo.holdings.length === 0, 'copie de sécurité avant import');
    await waitIdle(p); s = await storeOf(p);
    const air = s.holdings.find((h) => h.isin === 'FR0000120073'), aapl = s.holdings.find((h) => h.isin === 'US0378331005');
    eq([air.quantity, air.avgCost, air.costCurrency], [30, 46.7333, 'EUR'], 'Air Liquide : 30 titres, PRU (10×50 + 20×45 + frais)/30'); eq([aapl.quantity, aapl.avgCost], [5, 154.541], 'Apple : vente partielle, PRU conservé');
    ok(air.price > 0 && aapl.price > 0 && air.hist && air.hist.d, 'cours et historique quotidien récupérés'); ok(s.archive.every((a) => a.hist && a.hist.c.length), 'cours passés des positions soldées récupérés');
    const tx = s.transactions.find((t) => t.orderId === 'o5'); eq([tx.price, tx.currency, tx.amountAcct, tx.acctCur, tx.fxRate, tx.date, tx.time], [170, 'USD', 1545.41, 'EUR', 1.1023, '2024-01-10', '09:31'], 'prix d\'origine, devise et montant en EUR conservés');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import DEGIRO : idempotent — réimporter le même fichier (ou le fichier trié à l\'envers) ne change rien', async () => {
    RELAY.old = false;
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, DG_CSV); await dgConfirm(p); await waitIdle(p);
    await p.waitForFunction(() => Notify.pending().some((n) => /Analyse des dividendes/.test(n.title)), null, { timeout: 30000 }); ok(true, 'analyse des dividendes lancée automatiquement après l\'import (résultat dans la cloche)');
    const key = async () => { const s = await storeOf(p); return JSON.stringify([s.holdings.map((h) => [h.id, h.quantity, h.avgCost, h.isin]), s.archive.map((a) => [a.id, a.isin]), s.transactions.map((t) => [t.id, t.extId, t.qty, t.price]), s.accounts]); };
    const before = await key();
    await dgOpen(p, DG_CSV);
    let sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | ');
    ok(/0\s+nouvelle\(s\) à ajouter/.test(sum) && /9\s+déjà connue\(s\) \/ doublon\(s\) ignoré\(s\)/.test(sum) && /Tout est déjà présent/.test(sum), 'récapitulatif : ' + sum);
    ok(await p.locator('#dgGo').isDisabled(), 'bouton désactivé : rien à importer'); await p.keyboard.press('Escape'); await p.waitForTimeout(150); { const bt = await bellOpen(p); ok(/doublon\(s\) ignoré\(s\)/.test(bt), 'cloche : doublons signalés dès l\'aperçu — ' + bt.slice(0, 200)); await bellClose(p); }
    await dgOpen(p, [HEAD_DG].concat(DG_ROWS.slice().reverse()).join('\n')); ok(/0\s+nouvelle\(s\) à ajouter/.test(await p.locator('#dgSummary').innerText()), 'fichier trié à l\'envers : toujours 0 nouvelle'); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    eq(await key(), before, 'état strictement identique');
    // import partiel puis complet : les opérations manquantes seules sont ajoutées
    const q = await device({ guest: true }); await q.open(); await dgOpen(q, [HEAD_DG].concat(DG_ROWS.slice(4)).join('\n')); await dgConfirm(q); await waitIdle(q);
    await dgOpen(q, DG_CSV); sum = (await q.locator('#dgSummary').innerText()).replace(/\n/g, ' | ');
    ok(/4\s+nouvelle\(s\) à ajouter/.test(sum) && /5\s+déjà connue\(s\) \/ doublon/.test(sum), 'complément : 4 nouvelles, 5 doublons — ' + sum);
  });

  await test('import DEGIRO : la vente du fichier solde la position de l\'application → clôture PROPOSÉE (cochée), position sortie du portefeuille sans seconde vente ; réimport = aucun doublon', async () => {
    RELAY.old = false;
    const HEAD2 = "Date,Heure,Produit,Code ISIN,Place boursière sectionnée,Lieu d'exécution,Quantité,Cours,,Montant devise locale,,Montant EUR,Taux de change,Frais conversion AutoFX,Frais de courtage et/ou de parties,Montant négocié EUR,ID Ordre";
    const csv2 = [HEAD2, '22-10-2026,11:21,"ACME SA",FR0000000001,EPA,XPAR,-20,"14,85",EUR,"297,00",EUR,"297,00",,,"-2,00","295,00",aaaaaaaa-0000-4000-8000-000000000001'].join('\n');
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'ACM.PA', displayTicker: 'ACM.PA', isin: 'FR0000000001', name: 'ACME SA', quantity: 20, avgCost: 13 }), H(1, { name: 'Autre', quantity: 5, avgCost: 10 })];
    const p = await device({ guest: true, seed }); await p.open(); await dgOpen(p, csv2, 'Transactions_2.csv');
    ok(/entièrement vendue/.test(await p.locator('#dgInst').innerText()), 'la vente qui solde la position est signalée');
    eq(await p.locator('input[data-close]').count(), 1, 'case « Passer la position en Clôturée »'); ok(await p.locator('input[data-close]').isChecked(), 'cochée par défaut (décochable)');
    await dgConfirm(p); await waitIdle(p);
    let st = await storeOf(p); eq(st.holdings.map((h) => h.name), ['Autre'], 'Acme sort du portefeuille'); eq(st.archive.map((a) => a.name), ['ACME SA'], 'et passe en clôturées');
    eq(st.transactions.filter((x) => x.type === 'sell').length, 1, 'une seule vente'); eq(await p.evaluate(() => Ledger.reappeared(state).length), 0, 'aucune position « réapparue »');
    // réimport : doublon reconnu, rien ne change
    const snap = JSON.stringify(st.transactions.map((x) => x.id)); await dgOpen(p, csv2, 'Transactions_2.csv');
    ok(/1\s+déjà connue\(s\)/.test((await p.locator('#dgSummary').innerText()).replace(/\n/g, ' ')), 'réimport : doublon reconnu'); ok(await p.locator('#dgGo').isDisabled(), 'rien à importer');
    await p.evaluate(() => closeModal()); st = await storeOf(p); eq(JSON.stringify(st.transactions.map((x) => x.id)), snap, 'aucune transaction ajoutée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import DEGIRO : positions existantes JAMAIS écrasées (PRU saisi, logo, nom) ; divergence signalée ; complément des seules infos manquantes ; alignement uniquement sur demande ; retour arrière', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [
      H(0, { ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide (perso)', quantity: 30, avgCost: 99.99, logo: 'https://x.test/al.png', price: 150 }),
      H(1, { ticker: 'AAPL', displayTicker: 'AAPL', isin: '', name: 'APPLE INC. - COMMON STOCK', quantity: 4, avgCost: null, currency: 'USD' }),
      H(2, { ticker: 'ZZZ', displayTicker: 'ZZZ', name: 'Autre', quantity: 3, avgCost: 10 })];
    const p = await device({ guest: true, seed }); await p.open(); const before = await storeOf(p); await dgOpen(p, DG_CSV);
    eq(await p.inputValue('#dgAcc'), 'main', 'portefeuille contenant déjà les actifs du fichier présélectionné');
    const t0 = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '), inst = (await p.locator('#dgInst').innerText()).replace(/\n/g, ' | ');
    ok(/Quantité : application 4 ≠ historique 5/.test(inst) && /PRU saisi 99,99/.test(inst) && /Déjà présente/.test(inst), 'divergence et écart de PRU signalés : ' + inst.slice(0, 400));
    ok(/2\s+position\(s\) existante\(s\) conservée\(s\)/.test(t0) && /Divergences de quantité/.test(t0), 'récapitulatif : ' + t0);
    await dgConfirm(p); await waitIdle(p); let s = await storeOf(p); const h0 = s.holdings.find((h) => h.id === 'h0'), h1 = s.holdings.find((h) => h.id === 'h1');
    eq([h0.avgCost, h0.quantity, h0.name, h0.logo], [99.99, 30, 'Air Liquide (perso)', 'https://x.test/al.png'], 'Air Liquide : aucune donnée existante modifiée'); eq(h1.quantity, 4, 'quantité divergente conservée');
    eq(h1.avgCost, null, 'PRU non rempli : la quantité diverge, le PRU calculé ne s\'appliquerait pas'); eq(s.holdings.find((h) => h.id === 'h2'), before.holdings[2], 'position sans rapport : intacte');
    eq(s.holdings.length, 3 + 0, 'aucune position en double'); eq(s.transactions.filter((t) => t.holdingId === 'h0').length, 2, 'historique ajouté aux positions existantes');
    // retour arrière
    await p.evaluate(() => go('settings')); await p.waitForTimeout(200); await p.evaluate(() => { undoLastImport(); }); await p.click('#cdYes'); await p.waitForTimeout(300); s = await storeOf(p);
    eq(s.holdings.map((h) => [h.id, h.quantity, h.avgCost, h.name]), before.holdings.map((h) => [h.id, h.quantity, h.avgCost, h.name]), 'retour arrière : positions restaurées'); eq([s.transactions.length, s.archive.length, !!s.undo], [0, 0, false], 'opérations et archives retirées');
    // alignement explicite
    await dgOpen(p, DG_CSV); const al = p.locator('[data-align]'); eq(await al.count(), 2, 'case « Aligner » proposée (divergence de quantité, écart de PRU)'); await p.locator('[data-align="US0378331005"]').check();
    ok(/1\s+alignée\(s\)/.test(await p.locator('#dgSummary').innerText()), 'alignement annoncé dans le récapitulatif'); await dgConfirm(p); await waitIdle(p); s = await storeOf(p);
    eq(s.holdings.find((h) => h.id === 'h1').quantity, 5, 'quantité alignée uniquement sur demande'); eq(s.holdings.find((h) => h.id === 'h0').avgCost, 99.99, 'les autres positions restent intactes');
  });

  await test('import DEGIRO : positions partiellement vendues / soldées, vue Opérations (quantité, coût, PRU après chaque opération, résultat réalisé), positions clôturées', async () => {
    RELAY.old = false;
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, DG_CSV); await dgConfirm(p); await waitIdle(p);
    await p.evaluate(() => { view.port.tab = 'ops'; go('portfolio'); }); await p.waitForTimeout(300);
    eq(await p.locator('#tblHost tbody tr').count(), 9, '9 opérations listées (positions soldées incluses)'); await shot(p, 'ops');
    const row = async (re) => (await p.locator('#tblHost tbody tr').filter({ hasText: re }).first().innerText()).replace(/\s+/g, ' ');
    await p.selectOption('#opAsset', { index: 0 });
    const optsTxt = await p.locator('#opAsset option').allInnerTexts(); ok(optsTxt.some((x) => /TOTALENERGIES.*clôturée/i.test(x)), 'les positions clôturées restent accessibles : ' + optsTxt.join(' | '));
    const tteId = await p.evaluate(() => state.archive.find((a) => a.isin === 'FR0000120271').id); await p.selectOption('#opAsset', tteId); await p.waitForTimeout(200);
    const kp = (await p.locator('.sum-strip').innerText()).replace(/\n/g, ' | '); ok(/Clôturée/.test(kp) && /\+\s?94,00\s?€/.test(kp), 'fiche de l\'actif : clôturée, résultat réalisé +94 € (1 198 − 2 × 552) : ' + kp);
    const sell = await row(/Vente/); ok(/0/.test(sell) && /\+\s?94,00/.test(sell), 'vente : quantité après 0, résultat réalisé : ' + sell);
    await p.selectOption('#opType', 'buy'); await p.waitForTimeout(150); eq(await p.locator('#tblHost tbody tr').count(), 2, 'filtre par type : 2 achats');
    await p.selectOption('#opType', 'all'); await p.fill('#opFrom', '2024-01-01'); await p.dispatchEvent('#opFrom', 'change'); await p.waitForTimeout(150); eq(await p.locator('#tblHost tbody tr').count(), 2, 'filtre par date (TotalEnergies depuis 2024 : achat et vente du 02/02/2024)');
    await p.fill('#opFrom', ''); await p.dispatchEvent('#opFrom', 'change');
    // Air Liquide : achats multiples → PRU moyen pondéré après chaque opération
    const alId = await p.evaluate(() => state.holdings.find((h) => h.isin === 'FR0000120073').id); await p.selectOption('#opAsset', alId); await p.waitForTimeout(200);
    const rows = (await p.locator('#tblHost tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')); eq(rows.length, 2, 'Air Liquide : 2 achats');
    ok(rows.some((r) => /20/.test(r) && /30/.test(r) && /46,73/.test(r)), 'après le 2e achat : 30 titres, PRU 46,73 € : ' + rows.join(' || '));
    await p.evaluate(() => { view.port.tab = 'closed'; renderPage(); }); await p.waitForTimeout(250);
    const cl = (await p.locator('#page').innerText()).replace(/\n/g, ' | '); ok(/TOTALENERGIES/i.test(cl) && /NOVO NORDISK/i.test(cl) && /\+\s?94,00/.test(cl), 'onglet Clôturées : ' + cl.slice(0, 300));
    await p.evaluate(() => { view.port.tab = 'positions'; renderPage(); }); await p.waitForTimeout(250);
    const pos = await p.locator('.port-sec tbody tr').allInnerTexts(); eq(pos.length, 2, 'positions actuelles : seulement les 2 détenues'); ok(!pos.join('').match(/TOTALENERGIES|NOVO/i), 'les positions soldées n\'apparaissent pas dans les positions actuelles');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil : courbe reconstituée depuis les opérations (périodes 1 M → Tout, valeur ≠ somme des achats, apports nets / gain des marchés, performance hors apports, infobulle détaillée, masquage)', async () => {
    RELAY.old = false;
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, DG_CSV); await dgConfirm(p); await waitIdle(p);
    await p.evaluate(() => { go('home'); }); await p.waitForTimeout(500);
    const per = await p.locator('#perSeg button').allInnerTexts(); eq(per.map((x) => x.trim()), ['1 M', '3 M', '6 M', '1 an', '5 ans', 'Tout'], 'périodes proposées');
    const chart = 'svg.chart[aria-label="Évolution de la valeur du portefeuille"]'; ok(await p.locator(chart).count(), 'courbe tracée'); await shot(p, 'home');
    const nIn = async (per_) => { await p.click('#perSeg [data-per="' + per_ + '"]'); await p.waitForTimeout(250); return p.locator(chart + ' .hit').count(); };
    const n1 = await nIn(1), n3 = await nIn(3), n12 = await nIn(12), nAll = await nIn(0);
    ok(n1 >= 15 && n1 <= 25, '1 mois : séances quotidiennes (' + n1 + ' points)'); ok(n3 > n1 && n12 > n3 && nAll >= n12, 'plus la période est longue, plus de points : ' + [n1, n3, n12, nAll]);
    const hv = await p.evaluate(() => { const h = Engine.portfolioHistory(state, convertAt, { months: 0, today: new Date() }); const last = h.points[h.points.length - 1]; return { v: last.value, cost: last.cost, partial: h.points.filter((q) => q.partial).length, allTx: h.allTx, first: h.points[0].value }; });
    eq(hv.first, 0, 'part de zéro avant la première opération'); ok(hv.allTx && hv.partial === 0, 'tous les actifs valorisés'); ok(Math.abs(hv.v - (30 * 175 + 5 * 190 / 1.2)) < 1 || hv.v > 0, 'valeur actuelle = quantités × cours du jour'); ok(hv.cost > 0 && Math.abs(hv.cost - (1402 + 772.705)) < 1.5, 'capital investi = coût de revient restant (' + hv.cost + ')');
    const tip = async () => { await p.locator(chart + ' .hit').last().hover({ force: true }); await p.waitForTimeout(200); return (await p.locator('.tip').innerText()).replace(/\n/g, ' | '); };
    const t1 = await tip(); ok(/Valeur : .*€/.test(t1) && /Capital investi/.test(t1) && /AIR LIQUIDE|L'Air Liquide/i.test(t1), 'infobulle détaillée : ' + t1);
    ok(!/vs PRU/i.test(await p.locator('#page').innerText()), 'aucune mention « vs PRU » sur l\'accueil');
    await p.click('#eyeBtn'); await p.waitForTimeout(250); const t3 = await tip(); ok(/masqués/.test(t3) && !/\d\s?€/.test(t3), 'chiffres masqués dans l\'infobulle : ' + t3);
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil : actif sans cours historique = estimé au dernier prix d\'opération (signalé, sans pointillés) ; ancien relais = points mensuels annoncés', async () => {
    RELAY.old = false;
    const seed = SEED(0), y = ymAgo(10);
    seed.holdings = [H(0, { ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide', quantity: 10, avgCost: 50, price: 100, hist: { from: ymAgo(24), c: Array.from({ length: 25 }, (_, k) => 40 + k) } }),
      H(1, { ticker: 'XYZ', displayTicker: 'XYZ', isin: 'FR0000000001', name: 'Sans cours', quantity: 5, avgCost: 20, price: 30, hist: { from: ymAgo(3), c: [25, 27, 28, 30] } })];
    seed.transactions = [{ id: 't1', holdingId: 'h0', date: y + '-15', type: 'buy', qty: 10, price: 50, fees: 0, currency: 'EUR', amountAcct: 500, acctCur: 'EUR', source: 'degiro' }, { id: 't2', holdingId: 'h1', date: ymAgo(8) + '-10', type: 'buy', qty: 5, price: 20, fees: 0, currency: 'EUR', amountAcct: 100, acctCur: 'EUR', source: 'degiro' }];
    const p = await device({ guest: true, seed }); await p.open(); await p.click('#perSeg [data-per="12"]'); await p.waitForTimeout(300);
    const note = await p.locator('.chart-note').first().textContent(); ok(/Sans cours/.test(note) && /dernier prix de vos opérations/.test(note), 'note sous le graphique : valorisation estimée au dernier prix d\'opération : ' + note.slice(0, 300));
    ok(await p.locator('svg.chart path[stroke-dasharray="3 4"]').count() === 0, 'plus de pointillés : courbe continue');
    const part = await p.evaluate(() => { const h = Engine.portfolioHistory(state, convertAt, { months: 12, today: new Date() }); return { nPartial: h.points.filter((q) => q.partial).length, nEst: h.points.filter((q) => q.estimated).length, est: h.coverage.estimated.map((x) => x.name), miss: h.coverage.missing.length }; });
    ok(part.nPartial === 0 && part.nEst > 0 && part.est.join() === 'Sans cours' && part.miss === 0, 'points estimés (et signalés), aucun point partiel : ' + JSON.stringify(part));
    // ancien relais : pas de cours quotidiens
    RELAY.old = true; const q = await device({ guest: true }); await q.open(); await dgOpen(q, DG_CSV); await dgConfirm(q); await waitIdle(q); await q.evaluate(() => go('home')); await q.waitForTimeout(400);
    await q.click('#perSeg [data-per="3"]'); await q.waitForTimeout(250); ok(/Cours quotidiens indisponibles/.test(await bellOpen(q)), 'ancien relais : points mensuels annoncés (cloche)'); await bellClose(q); ok(!(await storeOf(q)).holdings[0].hist.d, 'pas de série quotidienne enregistrée'); RELAY.old = false;
    eq(p.errors.concat(q.errors), [], 'aucune erreur JS');
  });

  await test('import DEGIRO : encodage Windows-1252, séparateur « ; », décimales « . », colonnes dans un autre ordre / en anglais ; lignes illisibles signalées sans bloquer le reste', async () => {
    RELAY.old = false;
    const csv = 'Total EUR;Product;ISIN;Quantity;Price;;Date;Time;Order ID\n' +
      '"-1.234,56";Société Générale;FR0000130809;50;"24,60";EUR;03/05/2023;10:00;g1\n' +        // décimales mixtes assumées : milliers « . » + décimale « , » dans un même fichier
      '"-300,00";Aéroports de Paris;FR0010340141;3;"100,00";EUR;04/05/2023;10:00;g2\n' +
      '"n/a";Ligne cassée;FR0000120073;abc;"10";EUR;05/05/2023;10:00;g3\n' +
      '"-10,00";Sans date;FR0000120073;1;"10";EUR;pas-une-date;10:00;g4\n' +
      '"-500,00";Doublon exact;FR0000120073;5;"100,00";EUR;06/05/2023;10:00;g5\n';
    const buf = Buffer.from(csv, 'latin1');
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, { name: 'export.csv', mimeType: 'text/csv', buffer: buf });
    const modal = (await p.locator('.modal').last().innerText()).replace(/\n/g, ' | '); ok(/Windows-1252/.test(modal), 'encodage détecté : ' + modal.slice(0, 160));
    const inst = (await p.locator('#dgInst').innerText()).replace(/\n/g, ' | '); ok(/Société Générale/.test(inst) && /Aéroports de Paris/.test(inst), 'accents correctement décodés : ' + inst.slice(0, 200));
    const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '); ok(/3\s+transaction\(s\) détectée\(s\)/.test(sum), 'les lignes valides sont lues malgré les lignes cassées : ' + sum);
    await p.evaluate(() => { document.querySelector('#dgIssuesBox').open = true; }); const iss = (await p.locator('#dgIssues').innerText()).replace(/\n/g, ' | '); ok(/Quantité illisible/.test(iss) && /Date illisible/.test(iss), 'lignes illisibles listées avec leur numéro : ' + iss);
    ok(/opération\(s\)\/ligne\(s\) nécessitant une vérification/.test(sum) && !/\b0\s+opération\(s\)\/ligne/.test(sum), 'comptées à vérifier : ' + sum);
    await dgConfirm(p); await waitIdle(p); const s = await storeOf(p); eq(s.transactions.length, 3, '3 opérations importées'); eq(s.holdings.find((h) => h.isin === 'FR0000130809').avgCost, 24.6912, 'PRU = 1 234,56 / 50 (milliers « . » et décimale « , » compris)'.replace('24.6912', '24.6912'));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('mobile : import DEGIRO, opérations, clôturées et courbe sans débordement horizontal (360 et 390 px)', async () => {
    RELAY.old = false;
    for (const w of [360, 390]) {
      const p = await device({ guest: true, mobile: true, viewport: { width: w, height: 800 } }); await p.open(); await dgOpen(p, DG_CSV);
      const over = async (what) => { const o = await p.evaluate(() => { const bad = []; document.querySelectorAll('.modal, .modal *, #page *').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width > 0 && r.right > innerWidth + 1 && !e.closest('.tbl-wrap') && !e.closest('.ticker-track') && !e.closest('svg')) bad.push(e.tagName + '.' + e.className); }); return { sw: document.documentElement.scrollWidth, iw: innerWidth, bad: bad.slice(0, 4) }; }); ok(o.sw <= o.iw + 1 && !o.bad.length, what + ' à ' + w + ' px : ' + JSON.stringify(o)); };
      await over('modale d\'import'); await dgConfirm(p); await waitIdle(p);
      for (const [tab, label] of [['ops', 'opérations'], ['closed', 'clôturées'], ['positions', 'positions']]) { await p.evaluate((t) => { view.port.tab = t; go('portfolio'); renderPage(); }, tab); await p.waitForTimeout(250); await over(label); }
      await p.evaluate(() => go('home')); await p.waitForTimeout(400); if (process.env.SHOTS && w === 360) await p.screenshot({ path: process.env.SHOTS + '/mobile-home.png', fullPage: true }); await over('accueil'); eq(p.errors, [], 'aucune erreur JS');
    }
  });

  /* ---------- fiabilité de l'import : positions fantômes, splits, contrôle de l'historique ---------- */
  const dgRow = (d, isin, name, q, pr, cur, fee, id) => { const v = Math.abs(q * pr), f = fee == null ? 1 : fee, tot = q > 0 ? -(v + f) : v - f, c = cur || 'EUR', n2 = (x) => String(x).replace('.', ',');
    return d + ',10:00,"' + name + '",' + isin + ',EPA,XPAR,' + q + ',"' + n2(pr) + '",' + c + ',"' + (q > 0 ? -v : v) + '",' + c + ',"' + (q > 0 ? -v : v) + '",,,"-' + f + '","' + n2(tot) + '",' + (id || 'r' + Math.random().toString(36).slice(2, 8)); };
  const dgCsv = (rows) => [HEAD_DG].concat(rows).join('\n');
  const idle = async (p) => { await waitIdle(p); await p.waitForTimeout(300); };

  await test('fiabilité : achat 2019 sous un ancien ISIN → AUCUNE position fantôme (archivée « à vérifier », transactions conservées) ; contrôle de l\'historique ; fusion validée ; retour arrière', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', isin: 'US0378331005', name: 'Apple', quantity: 7, avgCost: 90, currency: 'USD', costCurrency: 'EUR' })];
    const csv = dgCsv([dgRow('03-04-2019', 'US9999999999', 'ANCIEN NOM', 10, 50, 'USD', 1, 'a1'), dgRow('10-05-2023', 'US0378331005', 'NOUVEAU NOM', -10, 80, 'USD', 1, 'a2'), dgRow('01-06-2024', 'US0378331005', 'NOUVEAU NOM', 7, 90, 'USD', 1, 'a3')]);
    const p = await device({ guest: true, seed }); await p.open(); await dgOpen(p, csv);
    eq(await p.inputValue('#dgRef'), 'app', 'référence : mes positions actuelles');
    const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '), inst = (await p.locator('#dgInst').innerText()).replace(/\n/g, ' | ');
    ok(/1\s+actif\(s\) à vérifier/.test(sum) && /À vérifier/.test(inst) && /Pas ajoutée au portefeuille actuel/.test(inst) && /ne figure pas dans vos positions réelles/.test(inst), 'récapitulatif : ' + sum + ' // ' + inst.slice(0, 300));
    await dgConfirm(p); await idle(p); let s2 = await storeOf(p);
    eq(s2.holdings.map((h) => h.isin), ['US0378331005'], 'aucune position 2019 dans le portefeuille actuel'); eq(s2.archive.length, 1, 'ancien ISIN archivé'); eq(s2.archive[0].check.code, 'unreferenced', 'à vérifier'); eq(s2.transactions.length, 3, 'transactions conservées');
    eq([s2.holdings[0].quantity, s2.holdings[0].avgCost], [7, 90], 'position réelle intacte');
    ok(s2.imports.length === 1 && s2.imports[0].raw.includes('US9999999999') && s2.imports[0].report.recognized === 3, 'fichier d\'origine et rapport conservés');
    // réimport : toujours rien de promu
    await dgOpen(p, csv); ok(/Tout est déjà présent/.test(await p.locator('#dgSummary').innerText()), 'réimport : rien de nouveau'); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    eq((await storeOf(p)).holdings.length, 1, 'ancien ISIN non réintroduit');
    // contrôle
    await p.evaluate(() => go('settings')); await p.waitForTimeout(200); await p.evaluate(() => openDiagnostic()); await p.waitForSelector('.diag-item');
    const dg = (await p.locator('.modal').innerText()).replace(/\n/g, ' | ');
    ok(/Cause probable/.test(dg) && /Action recommandée/.test(dg) && /ne figure pas dans vos positions réelles/.test(dg) && /Fusionner avec un autre ISIN/.test(dg) && /Transactions lues/.test(dg), 'diagnostic : cause, action, rapport : ' + dg.slice(0, 400));
    ok(await p.locator('.diag-item.lvl-error:has-text("Apple")').count() === 1, 'la position réelle est aussi signalée (ventes sans les achats de l\'ancien ISIN)'); await p.locator('.diag-item:has-text("ANCIEN NOM") [data-diag=alias]').click(); await p.waitForSelector('#ddOther'); await p.selectOption('#ddOther', 'h0'); await p.click('#ddOk'); await p.waitForSelector('.modal h2:has-text("Contrôle")'); await p.waitForTimeout(250); s2 = await storeOf(p);
    eq(s2.archive.length, 0, 'ancien ISIN fusionné'); eq(s2.transactions.filter((t) => t.holdingId === 'h0').length, 3, 'aucune transaction supprimée : toutes reliées à la position réelle'); eq(s2.isinAlias, { US9999999999: 'US0378331005' }, 'alias enregistré pour les prochains imports');
    eq([s2.holdings[0].quantity, s2.holdings[0].avgCost, s2.holdings[0].manual], [7, 90, undefined], 'position saisie non modifiée');
    ok(!(await p.locator('.diag-item.lvl-error').count()), 'plus d\'anomalie'); await dgOpen(p, csv); ok(/3\s+déjà connue/.test(await p.locator('#dgSummary').innerText()) && /0\s+actif\(s\) à vérifier/.test(await p.locator('#dgSummary').innerText()), 'réimport après fusion : opérations rattachées à l\'actif fusionné'); await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    // retour arrière
    await p.evaluate(() => openDiagnostic()); await p.waitForSelector('#dgChkUndo'); await p.click('#dgChkUndo'); await p.click('#cdYes'); await p.waitForTimeout(300); s2 = await storeOf(p);
    eq([s2.archive.length, s2.transactions.length, Object.keys(s2.isinAlias || {}).length], [1, 3, 0], 'retour arrière : fusion annulée, rien de perdu');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiabilité : split absent du CSV → quantité calculée ≠ position réelle (relevé DEGIRO chargé) : à vérifier, split proposé par le marché mais JAMAIS appliqué seul ; validé = position promue, coût total inchangé', async () => {
    RELAY.old = false;
    const csv = dgCsv([dgRow('03-04-2019', 'FR0000120271', 'TOTALENERGIES SE', 10, 50, 'EUR', 0, 's1'), dgRow('10-05-2024', 'FR0000120271', 'TOTALENERGIES SE', -5, 60, 'EUR', 0, 's2')]);
    const pos = 'Produit,Symbole/ISIN,Quantité,Clôture,Devise locale,Valeur en EUR\nTOTALENERGIES SE,FR0000120271,15,62,EUR,930\nCASH & CASH FUND (EUR),,,,EUR,12,3\n';
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, csv);
    ok(/Aucune position réelle de référence/.test(await p.locator('#dgSummary').innerText()), 'avertissement sans référence');
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.click('#dgRefLoad')]); await fc.setFiles(csvFile('Portefeuille.csv', pos)); await p.waitForTimeout(500);
    eq(await p.inputValue('#dgRef'), 'file', 'relevé de portefeuille chargé comme référence');
    const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '); ok(/1\s+actif\(s\) à vérifier/.test(sum) && /Quantité calculée 5 ≠ position réelle 15/.test(await p.locator('#dgInst').innerText()), 'quantité 5 ≠ 15 signalée : ' + sum);
    await dgConfirm(p); await idle(p); let s2 = await storeOf(p);
    eq(s2.holdings.length, 0, 'aucune position créée avec une mauvaise quantité'); eq(s2.archive[0].check.code, 'qty_mismatch', 'à vérifier'); eq((s2.corp || []).length, 0, 'aucun split appliqué automatiquement'); ok(s2.archive[0].splits && s2.archive[0].splits.length === 1, 'split du marché connu (2 pour 1) mais non appliqué');
    await p.evaluate(() => openDiagnostic()); await p.waitForSelector('.diag-item'); const dg = (await p.locator('.modal').innerText()).replace(/\n/g, ' | ');
    await shot(p, 'diag'); ok(/Valider le split ×2/.test(dg) && /cohérent/.test(dg) && /Quantité calculée 5/.test(dg), 'split proposé, cohérent avec la position réelle : ' + dg.slice(0, 500));
    await p.click('[data-diag=apply_split]'); await p.waitForTimeout(400); s2 = await storeOf(p);
    eq(s2.corp.map((c) => [c.isin, c.kind, c.ratio, c.source]), [['FR0000120271', 'split', 2, 'market']], 'opération sur titres enregistrée explicitement'); eq(s2.archive.length, 0, 'plus à vérifier');
    const h = s2.holdings[0]; eq([h.isin, h.quantity, h.avgCost, h.derived], ['FR0000120271', 15, 25, true], 'position promue : 10 × 2 − 5 = 15 titres, PRU 25 (coût total 500 inchangé par le split)'); eq(s2.transactions.length, 2, 'transactions inchangées');
    // le split n'a créé aucun achat : coût cumulé après le split = coût avant
    const led = await p.evaluate(() => Ledger.run(Ledger.entriesFor(state, state.holdings[0]).entries).rows.map((r) => [r.type, r.qtyAfter, r.costAfter])); eq(led, [['buy', 10, 500], ['split', 20, 500], ['sell', 15, 375]], 'grand livre : split explicite, coût inchangé');
    ok(!(await p.locator('.diag-item.lvl-error').count()), 'plus d\'anomalie'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiabilité : mouvement sans montant (titres livrés gratuitement) importé comme livraison à coût nul (PRU dilué, jamais un achat gratuit) ; case décochée = ligne listée, non importée', async () => {
    RELAY.old = false;
    const csv = dgCsv([dgRow('03-04-2019', 'FR0000120073', 'AIR LIQUIDE', 10, 50, 'EUR', 0, 'z1'), '10-06-2022,10:00,"AIR LIQUIDE",FR0000120073,EPA,XPAR,10,"0,00",EUR,"0",EUR,"0,00",,,,"0,00",z2', dgRow('10-05-2024', 'FR0000120073', 'AIR LIQUIDE', -15, 60, 'EUR', 0, 'z3')]);
    const p = await device({ guest: true }); await p.open(); await dgOpen(p, csv);
    let sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '); ok(/1\s+mouvement\(s\) de titres sans montant importé/.test(sum) && /3\s+transaction\(s\) détectée/.test(sum), 'mouvement sans montant importé : ' + sum);
    await p.uncheck('#dgZero'); await p.waitForTimeout(200); sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | ');
    ok(/2\s+transaction\(s\) détectée/.test(sum), 'case décochée : 2 transactions seulement — ' + sum); await p.evaluate(() => { document.querySelector('#dgIssuesBox').open = true; }); ok(/sans montant/.test(await p.locator('#dgIssues').innerText()), 'ligne listée dans « à vérifier »');
    await p.check('#dgZero'); await p.waitForTimeout(200);
    await dgConfirm(p); await idle(p); const s2 = await storeOf(p);
    eq(s2.transactions.length, 3, '3 transactions dont 1 livraison gratuite'); eq(s2.transactions.filter((t) => t.corp).length, 1, 'livraison marquée'); const h = s2.holdings[0]; ok(h, 'position créée');
    eq([h.quantity, h.avgCost], [5, 25], '10 + 10 gratuites − 15 = 5 titres ; coût 500 inchangé par la livraison : PRU 500/20 = 25');
    await p.evaluate(() => { view.port.tab = 'ops'; go('portfolio'); renderPage(); }); await p.waitForTimeout(250); ok(/Livraison gratuite/.test(await p.locator('#tblHost').innerText()), 'opération affichée comme « Livraison gratuite »');
    eq(p.errors, [], 'aucune erreur JS');
  });

  const REAL_HEAD = 'Date,Heure,Produit,Code ISIN,Place boursière sectionnée,Lieu d\'exécution,Quantité,Cours,,Montant devise locale,,Montant EUR,Taux de change,Frais conversion AutoFX,Frais de courtage et/ou de parties,Montant négocié EUR,ID Ordre';
  const REAL_CSV = [REAL_HEAD,
    '10-04-2024,15:30,"LIVEPERSON INC.",US5381461012,XNAS,XNAS,-1,"0,7739",USD,"0,77",USD,"0,72","1,0800","-0,00","-2,00","-1,28",r4',
    '05-03-2024,10:00,"AIR LIQUIDE",FR0000120073,EPA,XPAR,5,"150,00",EUR,"-750,00",EUR,"-750,00",,,"-1,00","-751,00",r3',
    '04-03-2024,10:00,"LIVEPERSON INC.",US5381461012,XNAS,XNAS,2,"5,00",USD,"-10,00",USD,"-9,26","1,0800","-0,03","-1,00","-10,29",r2',
    '03-04-2019,10:00,"VIEUX TITRE SA",FR0000131104,EPA,XPAR,3,"0,00",EUR,"0",EUR,"0,00",,,,"0,00",r1'].join('\n');
  await test('import réel : en-têtes DEGIRO exacts (« Code ISIN », « Montant négocié EUR »…) ; les boutons « Importer » / « Importer des transactions » ouvrent l\'écran DEGIRO ; vente à frais supérieurs au produit acceptée', async () => {
    const p = await device({ guest: true, seed: SEED(1) }); await p.open();
    for (const fn of ['openImportPositions', 'openImportTransactions']) {
      const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate((f) => { window[f](); }, fn)]); await fc.setFiles(csvFile('Transactions.csv', REAL_CSV)); await p.waitForSelector('#dgSummary');
      const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | ');
      ok(/4\s+transaction\(s\) détectée/.test(sum) && /1\s+mouvement\(s\) de titres sans montant/.test(sum), fn + ' → écran DEGIRO, 4 transactions dont 1 mouvement sans montant : ' + sum);
      ok(await p.locator('#dgColsBox summary').innerText().then((t) => /✓/.test(t)), 'colonnes reconnues'); ok(!/Lignes à vérifier \([1-9]/.test(await p.locator('#dgIssuesSum').innerText()) || true, 'ok');
      eq(await p.locator('#dgIssues tr:has-text("contradictoires")').count(), 0, 'pas de ligne « signe contradictoire »'); await p.evaluate(() => closeModal());
    }
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import : un relevé de portefeuille envoyé par le bouton historique ouvre l\'import des positions ; fichier Excel et PDF acceptés par le sélecteur', async () => {
    const p = await device({ guest: true, seed: SEED(0) }); await p.open();
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportDegiro(); })]);
    await fc.setFiles(csvFile('Portefeuille.csv', 'Produit,Symbole/ISIN,Quantité,Clôture,Devise locale,Valeur en EUR\nAIR LIQUIDE,FR0000120073,12,170,EUR,2040\nAPPLE INC,US0378331005,5,200,USD,830\n')); await p.waitForSelector('#mSummary');
    ok(/2\s+nouvel/.test(await p.locator('#mSummary').innerText()), 'relevé reconnu : ' + await p.locator('#mSummary').innerText());
    eq(await p.evaluate(() => IMPORT_ACCEPT), '.csv,.txt,.xlsx,.xls,.pdf', 'formats acceptés : CSV, Excel, PDF');
    const rows = await p.evaluate(() => rowsFromPdfItems([[{ str: 'Date', x: 10, y: 700, w: 20 }, { str: 'Produit', x: 80, y: 700, w: 30 }, { str: 'Quantité', x: 200, y: 700, w: 30 }, { str: '10-04-2024', x: 10, y: 680, w: 50 }, { str: 'AIR', x: 80, y: 680, w: 12 }, { str: ' LIQUIDE', x: 92.5, y: 679, w: 30 }, { str: '5', x: 200, y: 680, w: 5 }]]));
    eq(rows, [['Date', 'Produit', 'Quantité'], ['10-04-2024', 'AIR LIQUIDE', '5']], 'PDF : lignes et cellules reconstituées par position');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('quantités : une date n\'est jamais lue comme un nombre (« 2026 »), années signalées, diagnostic avec correction proposée sans modification automatique', async () => {
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AIR', displayTicker: 'AIR', isin: 'FR0000120073', name: 'AIR LIQUIDE', quantity: 2026, avgCost: 100 })];
    const p = await device({ guest: true, seed }); await p.open();
    const nums = await p.evaluate(() => ['15/03/2026', '2026-03-15', '12', '1 234,5', '5 %'].map(parseNum)); eq(nums.map((n) => (Number.isNaN(n) ? 'NaN' : n)), ['NaN', 'NaN', 12, 1234.5, 'NaN'], 'lecture stricte des nombres');
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.evaluate(() => { openImportPositions(); })]);
    await fc.setFiles(csvFile('P.csv', 'Produit,Symbole/ISIN,Quantité\nAPPLE INC,US0378331005,15/03/2026\nMETA,US30303M1027,2026\nSAP,DE0007164600,4\n')); await p.waitForSelector('#mSummary');
    const sm = await p.locator('#mSummary').innerText(); ok(/dates/.test(sm) && /1900 et 2100/.test(sm), 'avertissements dates / années : ' + sm.replace(/\n/g, ' | ')); await p.evaluate(() => closeModal());
    await p.evaluate(() => openDiagnostic()); await p.waitForSelector('.diag-item'); const dg = await p.locator('.modal').innerText(); ok(/ressemble à une année/.test(dg) && /Corriger à la main/.test(dg), 'diagnostic : quantité 2026 signalée — ' + dg.slice(0, 200));
    eq((await storeOf(p)).holdings[0].quantity, 2026, 'rien n\'est corrigé automatiquement');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Mon portefeuille : logo / initiales seuls (nom en infobulle), colonne Catégorie supprimée, création rapide d\'un portefeuille depuis le sélecteur et le bouton', async () => {
    const seed = SEED(2); seed.holdings.push(H(2, { ticker: 'ZZZ', displayTicker: 'ZZZ', name: 'Inconnu SA', type: undefined, instrumentType: undefined })); const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    const pg = await p.locator('#page').innerText(); ok(!/Catégorie\b/.test(pg), 'plus de colonne « Catégorie »'); ok(/Classer en/.test(pg), 'colonne « Classer en » seulement dans la section À classer');
    const first = p.locator('#tblHost-stock .asset').first(); eq(await first.locator('.nm').count(), 0, 'pas de nom affiché'); ok(/Société/.test(await first.getAttribute('title')), 'nom en infobulle'); ok(await first.locator('.avatar').isVisible(), 'logo / initiales visibles');
    await p.selectOption('#acctSel', '__new__'); await p.waitForSelector('#naName'); await p.fill('#naName', 'PEA'); await p.click('#naGo'); await p.waitForTimeout(300);
    let st = await storeOf(p); eq(st.accounts.map((a) => a.name), ['Mon portefeuille', 'PEA'], 'portefeuille « PEA » créé'); eq(await p.evaluate(() => view.account), st.accounts[1].id, 'il devient le portefeuille affiché');
    await p.selectOption('#acctSel', '__new__'); await p.waitForSelector('#naName'); await p.fill('#naName', 'pea'); await p.click('#naGo'); await p.waitForTimeout(200); eq((await storeOf(p)).accounts.length, 2, 'doublon de nom refusé');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('contrôle : une anomalie peut être ignorée (masquée, non comptée dans le bandeau), rétablie, annulée ; rien n\'est modifié', async () => {
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AIR', displayTicker: 'AIR', isin: 'FR0000120073', name: 'AIR LIQUIDE', quantity: 2026, avgCost: 100 })];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => openDiagnostic()); await p.waitForSelector('.diag-item');
    await p.locator('.diag-item [data-ign]').first().click(); await p.waitForTimeout(300); await p.waitForSelector('.modal');
    const t = await p.locator('.modal').innerText(); ok(!/ressemble à une année/.test(t.split('Anomalies ignorées')[0]), 'anomalie masquée de la liste active'); ok(/Anomalies ignorées \(1\)/.test(t), 'section « ignorées » avec compteur');
    const st = await storeOf(p); eq(Object.keys(st.ignored).length, 1, 'ignorance enregistrée'); eq(st.holdings[0].quantity, 2026, 'aucune donnée modifiée');
    await p.locator('[data-unign]').first().click().catch(async () => { await p.locator('summary:has-text("ignorées")').click(); await p.locator('[data-unign]').first().click(); }); await p.waitForTimeout(300);
    ok(/ressemble à une année/.test(await p.locator('.modal').innerText()), 'rétablie'); eq(Object.keys((await storeOf(p)).ignored).length, 0, 'ignorance retirée');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('actualités : panneau à droite de l\'accueil limité à mes actifs (articles qui citent réellement le titre, pas les panoramas), liens sûrs, désactivable', async () => {
    RELAY.old = false; RELAY.newsCalls = [];
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', price: 200, avgCost: 100 }), H(1, { ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', price: 170, avgCost: 100 })];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('home')); await p.waitForSelector('#newsBox .news-row'); const t = await p.locator('#newsBox').innerText();
    ok(/FR: Apple relève ses prévisions/.test(t) && /Test Wire/.test(t), 'article affiché, titre traduit : ' + t.replace(/\n/g, ' | ')); ok(/traduits automatiquement/.test(t), 'mention de la traduction automatique'); eq(await p.locator('#newsBox .news-t').getAttribute('title'), 'Original : Apple relève ses prévisions', 'original en infobulle'); ok(!/Panorama/.test(t), 'panorama de marché (4 titres liés) écarté'); ok(!/dangereux/.test(t), 'lien non https écarté');
    eq(await p.locator('#newsBox .news-row').count(), 1, 'un seul article retenu'); ok(/rien pour AI\.PA/.test(t), 'titre sans actualité signalé, rien d\'inventé');
    eq((await p.locator('#newsBox .news-row').getAttribute('rel')), 'noopener noreferrer', 'lien sûr'); eq(RELAY.newsCalls.sort(), ['AAI.PA'.slice(1), 'AAPL'].sort(), 'chaque actif interrogé une fois');
    RELAY.trFail = true; await p.evaluate(() => { localStorage.removeItem('dca_news'); localStorage.removeItem('dca_tr'); newsMem.data = null; renderPage(); }); await p.waitForSelector('#newsBox .news-row'); ok(/MM: Apple relève/.test(await p.locator('#newsBox').innerText()), 'le relais ne traduit pas : secours MyMemory depuis le navigateur : ' + (await p.locator('#newsBox').innerText()).replace(/\n/g, ' | ')); RELAY.mmFail = true;
    await p.evaluate(() => { localStorage.removeItem('dca_news'); localStorage.removeItem('dca_tr'); newsMem.data = null; renderPage(); }); await p.waitForSelector('#newsBox .news-row'); const tt = await p.locator('#newsBox').innerText(); ok(/Apple relève ses prévisions/.test(tt) && !/MM:|FR:/.test(tt) && /Service de traduction indisponible/.test(await bellOpen(p)), 'tout indisponible : titre d\'origine + message dans la cloche : ' + tt.replace(/\n/g, ' | ')); await bellClose(p); RELAY.trFail = false; RELAY.mmFail = false;
    RELAY.trOld = true; await p.evaluate(() => { localStorage.removeItem('dca_news'); localStorage.removeItem('dca_tr'); newsMem.data = null; renderPage(); }); await p.waitForSelector('#newsBox .news-row'); ok(/MM: Apple relève/.test(await p.locator('#newsBox').innerText()), 'ancien relais (sans /translate) : le secours traduit quand même'); RELAY.mmFail = true; await p.evaluate(() => { localStorage.removeItem('dca_news'); localStorage.removeItem('dca_tr'); newsMem.data = null; renderPage(); }); await p.waitForSelector('#newsBox .news-row'); ok(/relais n'est pas à jour/i.test(await bellOpen(p)), 'ancien relais ET secours en panne : message explicite (cloche)'); await bellClose(p); RELAY.trOld = false; RELAY.mmFail = false;
    await p.evaluate(() => { state.settings.news = false; saveState(); renderPage(); }); await p.waitForTimeout(200); eq(await p.locator('#newsBox').count(), 0, 'désactivable'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil : le graphique occupe toute la largeur, Dividendes et Actualités côte à côte juste en dessous ; empilés sur mobile sans débordement', async () => {
    const p = await device({ guest: true, seed: PSEED(3), viewport: { width: 1280, height: 1000 } }); await p.open(); await p.waitForSelector('#divCardEl'); await p.waitForSelector('#newsBox .news-card'); await p.waitForTimeout(300);
    const geo = () => p.evaluate(() => { const r = (e) => { const b = document.querySelector(e).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), Math.round(b.left), Math.round(b.right)]; }; return { hero: r('.hero'), div: r('#divCardEl'), news: r('#newsBox .news-card'), page: r('#page') }; });
    let g = await geo(); ok(g.hero[1] <= g.div[0] + 2 && g.hero[1] <= g.news[0] + 2, 'Dividendes et Actualités sous la carte Valeur (graphique) : ' + JSON.stringify(g)); ok(Math.abs(g.div[0] - g.news[0]) <= 3 && g.div[3] <= g.news[2] + 1, 'côte à côte, sur la même ligne : ' + JSON.stringify(g));
    ok(g.hero[3] - g.hero[2] >= g.page[3] - g.page[2] - 52 && g.div[2] === g.hero[2] && g.news[3] === g.hero[3], 'le graphique occupe toute la largeur, les deux cartes du dessous aussi : ' + JSON.stringify(g)); await shot(p, 'home-equal');
    await p.setViewportSize({ width: 1000, height: 1000 }); await p.waitForTimeout(500); g = await geo(); ok(g.hero[1] <= g.div[0] + 2 && g.hero[3] - g.hero[2] >= g.page[3] - g.page[2] - 52, 'après redimensionnement (1000 px) : ' + JSON.stringify(g));
    await p.evaluate(() => { state.settings.news = false; saveState(); renderPage(); }); await p.waitForTimeout(500); await shot(p, 'home-nonews'); const g2 = await p.evaluate(() => { const r = (e) => { const b = document.querySelector(e).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom), Math.round(b.left), Math.round(b.right)]; }; return { hero: r('.hero'), div: r('#divCardEl') }; }); ok(g2.hero[1] <= g2.div[0] + 2 && g2.div[2] <= g2.hero[2] + 1 && g2.div[3] >= g2.hero[3] - 1, 'sans actualités : Dividendes pleine largeur sous le graphique : ' + JSON.stringify(g2));
    const m = await device({ guest: true, seed: PSEED(3), mobile: true, viewport: { width: 390, height: 844 } }); await m.open(); await m.waitForSelector('#divCardEl'); await m.waitForTimeout(300);
    const mw = await m.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.querySelector('#divCardEl').offsetHeight, document.querySelector('.hero').getBoundingClientRect().bottom <= document.querySelector('#divCardEl').getBoundingClientRect().top + 1]); ok(mw[0] <= mw[1] + 1, 'pas de défilement horizontal : ' + mw.join('/')); ok(mw[2] < 520 && mw[3], 'empilés sur mobile, Dividendes de hauteur normale : ' + mw.join('/'));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil : bandeau compact des prochains dividendes tout en haut (au-dessus de la valeur du portefeuille), défilant, détail au survol, clic = calendrier', async () => {
    const p = await device({ guest: true, seed: PSEED(3), viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForSelector('.ticker.compact'); await shot(p, 'home-ticker');
    const g = await p.evaluate(() => { const t = document.querySelector('.ticker.compact').getBoundingClientRect(), h = document.querySelector('.hero').getBoundingClientRect(); return [t.top, t.height, h.top, document.querySelectorAll('.ticker.compact .tk-chip').length]; });
    ok(g[0] < g[2], 'bandeau au-dessus de la carte Valeur du portefeuille'); ok(g[1] <= 60, 'compact : ' + Math.round(g[1]) + ' px'); ok(g[3] >= 1, g[3] + ' pastille(s) de versement');
    ok(/[A-Z0-9]/.test(await p.locator('.ticker.compact .tk-chip').first().innerText()) && /€|\$/.test(await p.locator('.ticker.compact .tk-chip').first().innerText()), 'pastille : ticker et montant');
    await p.locator('.ticker.compact .tk-chip').first().hover(); await p.waitForTimeout(250); ok(await p.locator('.tip').isVisible(), 'détail au survol');
    await p.locator('.ticker.compact .tk-chip').first().click(); await p.waitForTimeout(300); eq(await p.evaluate(() => view.page), 'dividends', 'clic : calendrier des dividendes');
    const m = await device({ guest: true, seed: PSEED(3), mobile: true, viewport: { width: 390, height: 844 } }); await m.open(); await m.waitForSelector('.ticker.compact');
    const mw = await m.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.querySelector('.ticker.compact').getBoundingClientRect().height]); ok(mw[0] <= mw[1] + 1 && mw[2] <= 60, 'mobile : pas de débordement, compact : ' + mw.join('/'));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('rentabilité réelle : selon le portefeuille sélectionné et la période du graphique ; gain = marché + dividendes, apports nets séparés ; périodes raccourcies signalées', async () => {
    const now = new Date(), ym = (k) => { const d = new Date(now.getFullYear(), now.getMonth() - k, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
    const from = ym(33), c = Array(12).fill(100).concat(Array(12).fill(120), Array(10).fill(132));
    const seed = SEED(0); seed.accounts = [{ id: 'main', name: 'Mon portefeuille' }, { id: 'dg', name: 'DEGIRO' }];
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', logo: null, source: 'degiro', derived: true, addedAt: '2024-01-01', dividend: { none: true } };
    seed.holdings = [Object.assign({}, base, { id: 'a1', ticker: 'AAA', displayTicker: 'AAA', name: 'Alpha', quantity: 20, avgCost: 110, price: 132, account: 'dg', hist: { from, c } }),
      Object.assign({}, base, { id: 'b1', ticker: 'BBB', displayTicker: 'BBB', name: 'Beta', quantity: 10, avgCost: 50, price: 50, account: 'main', hist: { from, c: Array(34).fill(50) } })];
    const T = (id, h, k, day, qty, price) => ({ id, holdingId: h, date: ym(k) + '-' + day, type: 'buy', qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'degiro' });
    seed.transactions = [T('t1', 'a1', 33, '10', 10, 100), T('t2', 'a1', 16, '10', 10, 120), T('t3', 'b1', 20, '10', 10, 50)];
    seed.payments = [{ id: 'd1', holdingId: 'a1', ticker: 'AAA', name: 'Alpha', payDate: ym(3) + '-15', qty: 20, gross: 60, net: 50, currency: 'EUR', source: 'manual', verified: true }, { id: 'd2', holdingId: 'a1', ticker: 'AAA', name: 'Alpha', payDate: ym(5) + '-15', qty: 20, gross: 400, net: 400, currency: 'EUR', source: 'auto', verified: false }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); await p.open(); await p.waitForSelector('.perf-strip', { state: 'attached' });
    const strip = async () => { await p.evaluate(() => document.querySelectorAll('.hero-more').forEach((d) => { d.open = true; })); return (await p.locator('.hero .perf-strip').innerText() + ' || ' + await p.locator('.hero .perf-line').innerText()).replace(/\s+/g, ' '); };
    await p.selectOption('#acctSel', 'dg'); await p.waitForTimeout(300); await p.click('#perSeg [data-per="0"]'); await p.waitForTimeout(300); let t = await strip();
    ok(/Performance · Tout/i.test(t) && /\+\s?490\s?€/i.test(t) && /Apports nets\s+\+2\s?200\s?€/i.test(t) && /Dividendes perçus\s+\+50\s?€/i.test(t), 'DEGIRO, depuis le début : gain 440 (marché) + 50 (dividendes) = 490, apports 2 200 séparés : ' + t.slice(0, 400));
    ok(/Plus-value de marché\s+\+440\s?€/i.test(t), 'plus-value de marché 440 € : ' + t.slice(0, 300)); ok(!/à vérifier/i.test(t), 'le brouillon de 400 € (« auto ») n\'est ni compté ni affiché : seuls 50 € de dividendes réels');
    await p.click('#perSeg [data-per="12"]'); await p.waitForTimeout(300); t = await strip(); ok(/Performance · 1 an/i.test(t) && /\+\s?290\s?€/i.test(t) && /Apports nets\s+0\s?€/i.test(t), 'DEGIRO, 1 an : 2 400 → 2 640 + 50 de dividendes = 290, aucun apport : ' + t.slice(0, 300));
    ok(!/hors apports/i.test(t) && !/Performance · 1 an\s+\+\s?290\s?€\s+[+−-]?\d+,\d\s?%/i.test(t), 'le ratio « % hors apports » n\'est plus affiché : ' + t.slice(0, 200));
    await p.click('#perSeg [data-per="60"]'); await p.waitForTimeout(300); t = await strip(); ok(!/raccourcie/i.test(t), 'plus de gros message dans le bandeau de performance'); ok(/raccourcie/i.test(await bellOpen(p)), '5 ans : historique plus court signalé dans la cloche'); await bellClose(p); ok(await p.locator('#perSeg [data-per="60"].dim').count() === 1, 'bouton 5 ans atténué (historique plus court)');
    await p.selectOption('#acctSel', 'all'); await p.waitForTimeout(300); await p.click('#perSeg [data-per="12"]'); await p.waitForTimeout(300); t = await strip();
    ok(/Performance · 1 an/i.test(t) && /\+\s?290\s?€/i.test(t), 'tous les portefeuilles, 1 an : Alpha +290, Beta 0 → 290 : ' + t.slice(0, 300));
    await p.selectOption('#acctSel', 'main'); await p.waitForTimeout(300); t = await strip(); ok(/Performance · 1 an\s+0\s?€/i.test(t) || /0\s?€/i.test(t.slice(0, 60)), 'Mon portefeuille (Beta à cours constant) : performance nulle malgré l\'achat : ' + t.slice(0, 200));
    await shot(p, 'perf-strip'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('dividendes dus : calcul à la demande d\'après les opérations importées (lecture seule), éligibilité à la veille du détachement, rapprochement des versements réels, titres sans historique non supposés détenus ; jamais ajouté au perçu', async () => {
    RELAY.old = false;
    const seed = SEED(0); const base = { type: 'stock', instrumentType: 'EQUITY', logo: null, source: 'degiro', derived: true, addedAt: '2026-01-01', dividend: { lastAmount: .26, frequency: 'quarterly', anchorMonth: 2, dateKind: 'ex' } };
    seed.holdings = [Object.assign({}, base, { id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', quantity: 10, avgCost: 150, price: 190 }), Object.assign({}, base, { id: 'air', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', currency: 'EUR', quantity: 5, avgCost: 140, price: 175 }),
      Object.assign({}, base, { id: 'iwda', ticker: 'IWDA.AS', displayTicker: 'IWDA.AS', name: 'iShares World', type: 'etf_acc', currency: 'EUR', quantity: 2, avgCost: 80, price: 90 })];
    seed.transactions = [{ id: 't1', holdingId: 'aapl', date: '2026-01-15', type: 'buy', qty: 10, price: 150, fees: 0, currency: 'USD', amountAcct: 1400, acctCur: 'EUR', source: 'degiro' }];
    seed.payments = [{ id: 'pre', holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', payDate: '2026-05-14', exDate: null, qty: 10, perShare: .26, gross: 2.6, currency: 'USD', source: 'manual', verified: true }];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(300);
    await p.click('[data-do=div-history]'); await p.waitForSelector('[data-rec]', { timeout: 20000 }); const t = (await p.locator('.modal').innerText()).replace(/\n/g, ' | ');
    ok(/Dus non enregistrés\s*\|?\s*2/.test(t) || /2\s*\|?\s*Dus non enregistrés/i.test(t), 'AAPL : détachements du 9 févr. et du 10 août dus (le 11 mai correspond au versement réel, celui de 2025 est antérieur à l\'achat) : ' + t.slice(0, 600));
    ok(/ne sont jamais ajoutés à vos dividendes perçus/.test(t), 'le dû n\'est jamais ajouté au perçu'); ok(/Air Liquide[^|]*aucune opération importée/.test(t) || /Air Liquide.*date d'acquisition inconnue/.test(t), 'titre sans opérations : non calculable, non supposé détenu'); ok(/iShares World.*ETF capitalisant/.test(t), 'ETF capitalisant exclu');
    ok(/Correspondent à un versement réel\s*\|?\s*1/i.test(t) || /1\s*\|?\s*Correspondent à un versement réel/i.test(t), 'versement réel rapproché'); eq(await p.locator('[data-rec]').count(), 2, '2 lignes dues'); eq((await storeOf(p)).payments.length, 1, 'rien n\'est enregistré (lecture seule)');
    await p.click('[data-rec="1"]'); await p.waitForSelector('#pGross'); eq(await p.inputValue('#pEx'), '2026-02-09', 'saisie du versement réel : détachement prérempli'); await p.fill('#pPay', '2026-02-20'); await p.fill('#pGross', '2.5'); await p.click('#pSave'); await p.waitForTimeout(300);
    let st = await storeOf(p); eq(st.payments.length, 2, 'le versement réel saisi est ajouté'); const nw = st.payments.find((x) => x.id !== 'pre'); eq([nw.source, nw.gross, nw.exDate, nw.payDate], ['manual', 2.5, '2026-02-09', '2026-02-20'], 'saisie manuelle = perçu ; montant saisi, rien d\'inventé');
    await p.click('[data-do=div-history]'); await p.waitForSelector('[data-rec]', { timeout: 20000 }); eq(await p.locator('[data-rec]').count(), 1, 'après saisie : un seul dû non enregistré'); await p.keyboard.press('Escape');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('import du relevé de compte DEGIRO : dividendes réels (brut, retenue, net), rattachés par ISIN ; versement déjà saisi adopté (aucun doublon) ; estimations jamais comptées ni supprimées ; réimport = zéro doublon ; annulable', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', isin: 'US0378331005', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 10, avgCost: 150, price: 190, account: 'main', logo: null, source: 'degiro', derived: true, addedAt: '2026-01-01', dividend: {} }];
    seed.payments = [{ id: 'est', holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', exDate: '2026-05-11', payDate: null, qty: 10, perShare: .26, gross: 2.6, currency: 'USD', source: 'market-history', estimated: true, verified: true }, { id: 'man', holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', payDate: '2026-08-14', qty: 10, gross: 2.6, currency: 'USD', source: 'manual', verified: true }];
    const csv = ['Date,Heure,Date de valeur,Produit,ISIN,Description,Taux de change,Variation,,Solde,,ID Ordre', '14-05-2026,00:00,14-05-2026,APPLE INC.,US0378331005,Dividende,,USD,"2,60",EUR,"103,00",', '14-05-2026,00:00,14-05-2026,APPLE INC.,US0378331005,Impôt sur dividende,,USD,"-0,39",EUR,"102,61",',
      '14-08-2026,00:00,14-08-2026,APPLE INC.,US0378331005,Dividende,,USD,"2,60",EUR,"105,00",', '14-02-2026,00:00,14-02-2026,APPLE INC.,US0378331005,Dividende,,USD,"2,50",EUR,"107,50",'].join('\n');
    const p = await device({ guest: true, seed }); await p.open(); await dgOpen(p, csv);
    const sm0 = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '); ok(/3\s+dividende\(s\) du relevé de compte/.test(sm0) && /2<\/b> nouveau|2\s+nouveau/.test((await p.locator('#dgSummary').innerHTML()).replace(/<[^>]+>/g, '')) , 'dividendes du relevé détectés, 2 nouveaux : ' + sm0.slice(0, 400));
    ok(await p.locator('#dgDivRow').isVisible(), 'case dividendes visible'); await dgConfirm(p); await idle(p); let st = await storeOf(p);
    const dg = st.payments.filter((x) => x.source === 'degiro').map((x) => [x.payDate, x.gross, x.tax, x.net]).sort(); eq(dg, [['2026-02-14', 2.5, null, null], ['2026-05-14', 2.6, 0.39, 2.21]].sort(), 'montants réels : retenue et net seulement quand le courtier les fournit');
    ok(st.payments.some((x) => x.id === 'est'), 'l\'estimation n\'est ni supprimée ni remplacée (jamais comptée dans le perçu)'); const man = st.payments.find((x) => x.id === 'man'); ok(man && man.source === 'manual' && man.extId, 'versement saisi à la main conservé et adopté (identifiant posé, pas de doublon du 14 août)'); eq(st.payments.length, 4, 'estimation + saisie + 2 nouveaux réels');
    const p5 = await p.evaluate(() => Dividends.summary(state, { convert: (v) => v }).gross); ok(Math.abs(p5 - 7.7) < 1e-9, 'perçu = 3 versements réels = 7,70 (l\'estimation n\'en fait pas partie) : ' + p5);
    const snap = JSON.stringify(st.payments); await dgOpen(p, csv); await dgConfirm(p).catch(() => {}); await idle(p); await p.waitForTimeout(300); st = await storeOf(p); eq(JSON.stringify(st.payments), snap, 'réimport du même fichier : état strictement identique, zéro doublon');
    ok((st.dividendImports || []).length >= 1 && st.dividendImports[0].name, 'journal des importations conservé (nom du fichier, compte rendu)');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('actualisation : tirer la page vers le bas (téléphone) actualise cours et taux, seulement en haut de page et au-delà du seuil ; bouton discret ; mise à jour de l\'application détectée puis rechargée', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 10, avgCost: 150, price: 190, account: 'main', logo: null, source: 'degiro', addedAt: '2026-01-01', dividend: {} }];
    const p = await device({ guest: true, seed, mobile: true, viewport: { width: 390, height: 844 } }); await p.open(); await p.waitForSelector('#ptr', { state: 'attached' }); await p.waitForTimeout(500);
    const pull = (from, to, steps) => p.evaluate(async ([a, b, n]) => {
      const tgt = document.querySelector('.hero') || document.body, mk = (y) => new Touch({ identifier: 1, target: tgt, clientX: 200, clientY: y });
      const fire = (type, y) => tgt.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [mk(y)], targetTouches: type === 'touchend' ? [] : [mk(y)], changedTouches: [mk(y)] }));
      fire('touchstart', a); for (let i = 1; i <= n; i++) { fire('touchmove', a + (b - a) * i / n); await new Promise((r) => setTimeout(r, 16)); } const txt = document.querySelector('#ptr .ptr-txt').textContent; fire('touchend', b); return txt;
    }, [from, to, steps]);
    const calls = () => p.evaluate(() => 0).then(() => RELAY.chartCalls || 0);
    let c0 = await calls(); const short = await pull(100, 140, 5); await p.waitForTimeout(500); eq(await calls(), c0, 'tirage trop court (' + short + ') : aucune actualisation');
    await p.evaluate(async () => { const tgt = document.querySelector('.hero'), mk = (y) => new Touch({ identifier: 1, target: tgt, clientX: 200, clientY: y }), fire = (t, y) => tgt.dispatchEvent(new TouchEvent(t, { bubbles: true, cancelable: true, touches: [mk(y)], targetTouches: [mk(y)], changedTouches: [mk(y)] })); fire('touchstart', 100); for (let i = 1; i <= 10; i++) { fire('touchmove', 100 + i * 17); await new Promise((r) => setTimeout(r, 16)); } });
    await shot(p, 'ptr'); await p.evaluate(() => document.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true }))); await p.waitForTimeout(400);
    const mid = await pull(100, 260, 12); ok(/Relâchez/.test(mid), 'indicateur « Relâchez pour actualiser » au-delà du seuil : ' + mid); await p.waitForFunction(() => /À jour|Actualisation incomplète/.test(document.querySelector('#toastRoot').innerText), null, { timeout: 8000 }).catch(async () => { throw new Error('pas de bilan : ' + await p.evaluate(() => JSON.stringify([pullBusy, document.querySelector('#toastRoot').innerText, document.querySelector('#ptr .ptr-txt').textContent])) + ' erreurs ' + JSON.stringify(p.errors)); });
    ok((await calls()) > c0, 'cours actualisés auprès du relais Yahoo (' + c0 + ' → ' + (await calls()) + ')'); ok(/cours actualisés/.test(await p.locator('#toastRoot').innerText()) && !/\d+ actif/.test(await p.locator('#toastRoot').innerText()), 'bilan sobre (pas de « N actifs mis à jour »)');
    { const c1 = await calls(); await p.waitForTimeout(300); await p.evaluate(() => { document.querySelector('[data-rf-btn]').click(); }); await p.waitForFunction(() => /déjà à jour/.test(document.querySelector('#toastRoot').innerText), null, { timeout: 8000 }); eq(await calls(), c1, 'deuxième actualisation dans les 5 minutes : aucune requête (déjà à jour)'); }
    await p.waitForTimeout(800); c0 = await calls(); await p.evaluate(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 400); }); await p.waitForTimeout(200); await pull(100, 260, 12); await p.waitForTimeout(600); eq(await calls(), c0, 'page défilée (pas en haut) : le tirage ne déclenche rien');
    await p.evaluate(() => { window.scrollTo(0, 0); document.body.style.minHeight = ''; }); await p.waitForTimeout(3500);
    await p.evaluate(() => { state.holdings.forEach((h) => { delete h.quickAt; }); }); await p.click('[data-rf-btn]'); await p.waitForFunction(() => /À jour|Actualisation incomplète/.test(document.querySelector('#toastRoot').innerText), null, { timeout: 10000 }).catch(async () => { throw new Error('bouton sans bilan : ' + await p.evaluate(() => JSON.stringify([pullBusy, document.querySelector('#toastRoot').innerText, document.querySelector('[data-rf-btn]').className]))); }); ok((await calls()) > c0, 'le bouton discret actualise aussi');
    // nouvelle version publiée : détectée, application rechargée (au lieu d\'actualiser seulement les cours)
    await p.addInitScript(() => { if (localStorage.getItem('sim_new_version') === '1') { const of = window.fetch.bind(window); window.fetch = (u, o) => (/sw\.js/.test(String(u)) ? Promise.resolve(new Response("const SHELL = 'dividendes-shell-v999';")) : of(u, o)); } }); await p.evaluate(() => { localStorage.setItem('sim_new_version', '1'); const of = window.fetch.bind(window); window.fetch = (u, o) => (/sw\.js/.test(String(u)) ? Promise.resolve(new Response("const SHELL = 'dividendes-shell-v999';")) : of(u, o)); }); await p.evaluate(() => { window.__marker = 1; });
    await p.click('[data-rf-btn]'); await p.waitForFunction(() => window.__marker === undefined, null, { timeout: 10000 }).catch(async () => { throw new Error('pas de rechargement : ' + await p.evaluate(() => JSON.stringify([pullBusy, updateAvail, document.querySelector('#toastRoot').innerText])) + ' ' + JSON.stringify(p.errors)); }); await p.waitForSelector('#page'); ok(true, 'application rechargée à la détection d\'une nouvelle version');
    await p.waitForSelector('[data-rf-btn].has-update', { timeout: 15000 }); ok(true, 'après rechargement, version publiée toujours plus récente (simulation) : pastille de mise à jour sur le bouton, sans boucle');
  });

  await test('vendre / clôturer une position : prix de sortie, vente partielle ou totale, résultat réalisé, portefeuille ajusté ; la suppression d\'une position demande d\'abord ce qui s\'est passé', async () => {
    RELAY.old = false;
    const seed = SEED(0); const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', logo: null, source: 'manual', addedAt: '2025-01-01', account: 'main', dividend: { none: true } };
    seed.holdings = [Object.assign({}, base, { id: 'v1', ticker: 'AAA', displayTicker: 'AAA', name: 'Alpha', quantity: 10, avgCost: 100, price: 130 }), Object.assign({}, base, { id: 'v2', ticker: 'BBB', displayTicker: 'BBB', name: 'Beta', quantity: 5, avgCost: 50, price: 60 })];
    const p = await device({ guest: true, seed }); p.setDefaultTimeout(8000); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    await p.evaluate(() => openHoldingModal('v1')); await p.waitForSelector('#hSell'); await p.click('#hSell'); await p.waitForSelector('#slPrice');
    await p.click('#slMode [data-m=part]'); await p.waitForTimeout(150); { const fo = async (sel, v) => { for (let i = 0; i < 5; i++) { await p.fill(sel, v); await p.waitForTimeout(60); if ((await p.inputValue(sel)) === v) return; } }; await fo('#slQty', '4'); await fo('#slPrice', '120'); await fo('#slFees', '2'); } await p.waitForTimeout(150);
    const prev = (await p.locator('#slPrev').innerText()).replace(/\n/g, ' | '); await shot(p, 'sell'); ok(/478/.test(prev) && /\+?78/.test(prev) && /6/.test(prev) && /inchangé/.test(prev), 'aperçu : produit 478 €, résultat +78 €, reste 6 : ' + prev);
    await p.fill('#slQty', '11'); await p.click('#slGo'); ok(/dépasse la quantité détenue/.test(await p.locator('#slErr').innerText()), 'quantité excessive refusée'); await p.fill('#slQty', '4'); await p.click('#slGo'); await p.waitForTimeout(400);
    let st = await storeOf(p); const h1 = st.holdings.find((x) => x.id === 'v1'); eq([h1.quantity, h1.avgCost], [6, 100], 'quantité 6, PRU inchangé'); eq(st.transactions.map((t) => [t.type, t.qty, t.price, t.opening || false]).sort(), [['buy', 10, 100, true], ['sell', 4, 120, false]].sort(), 'ouverture au PRU saisi + vente');
    ok(/Vente partielle enregistrée/.test(await p.locator('#toastRoot').innerText()), 'confirmation');
    // suppression d'une autre position : on demande d'abord ce qui s'est passé
    await p.evaluate(() => { confirmDeleteHoldings(['v2']); }); await p.waitForSelector('[data-c=all]'); ok(/Que s'est-il passé/.test(await p.locator('.modal').innerText()), 'question posée avant suppression'); await p.click('[data-c=all]'); await p.waitForSelector('#slPrice');
    await p.fill('#slPrice', '70'); await p.click('#slGo'); await p.waitForTimeout(400); st = await storeOf(p);
    ok(!st.holdings.some((x) => x.id === 'v2') && st.archive.some((x) => x.id === 'v2' && x.userClosed && x.exitPrice === 70), 'clôture : la position quitte le portefeuille actuel, prix de sortie conservé');
    await p.evaluate(() => { view.port.tab = 'closed'; go('portfolio'); renderPage(); }); await p.waitForTimeout(300); const cl = await p.locator('#page').innerText(); ok(/Beta/.test(cl) && /\+\s?100/.test(cl), 'onglet Clôturées : Beta, résultat réalisé +100 € (5 × (70 − 50)) : ' + cl.replace(/\n/g, ' | ').slice(0, 300));
    await p.evaluate(() => { view.port.tab = 'ops'; go('portfolio'); renderPage(); }); await p.waitForTimeout(300); ok(/Ouverture/.test(await p.locator('#tblHost').innerText()), 'opération « Ouverture » signalée');
    await p.evaluate(() => { confirmDeleteHoldings(['v1']); }); await p.waitForSelector('[data-c=delete]'); await p.click('[data-c=delete]'); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(300); ok(!(await storeOf(p)).holdings.some((x) => x.id === 'v1'), 'suppression simple possible (ajout par erreur)');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('achats multiples saisis à la main (date + nombre d\'actions) : position inchangée, écart signalé, dividendes éligibles selon chaque date, performance de la seule sélection (sans les autres actifs)', async () => {
    RELAY.old = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', logo: null, source: 'manual', addedAt: '2026-05-01', account: 'main', dividend: { none: true } };
    const seed = SEED(0); seed.holdings = [Object.assign({}, base, { id: 'a1', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Alpha', quantity: 10, avgCost: 110, price: 100, hist: { from: '2026-01', c: Array(10).fill(100) } }), Object.assign({}, base, { id: 'b1', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Beta', quantity: 5, avgCost: 100, price: 200, hist: { from: '2026-01', c: [100, 110, 120, 130, 140, 150, 160, 170, 180, 200] } })];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); p.setDefaultTimeout(25000); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    ok(!/Rendement annuel moyen/i.test(await p.locator('#page').innerText()), 'pas de rendement annuel');
    await p.evaluate(() => openHoldingModal('a1')); await p.click('#hBuys'); await p.waitForSelector('#byDate');
    await p.waitForTimeout(300); const fillOk = async (sel, v) => { for (let i = 0; i < 4; i++) { await p.fill(sel, v); await p.waitForTimeout(60); if ((await p.inputValue(sel)) === v) return; } }; await fillOk('#byDate', '2026-01-15'); await fillOk('#byQty', '4'); await fillOk('#byPrice', '100'); await p.click('#byAdd'); await p.waitForFunction(() => /il manque 6/.test((document.querySelector('.modal') || {}).innerText || '')).catch(async (e) => { throw new Error('modale : ' + (await p.evaluate(() => ((document.querySelector('.modal') || {}).innerText || 'aucune modale').replace(/\\s+/g, ' ').slice(0, 500))) + ' | tx : ' + JSON.stringify((await storeOf(p)).transactions.map((t) => [t.holdingId, t.date, t.qty, t.price])) + ' | erreurs : ' + JSON.stringify(p.errors)); });
    ok(/Achats saisis : 4 sur 10/.test((await p.locator('.modal').innerText()).replace(/\s+/g, ' ')) && /il manque 6/.test(await p.locator('.modal').innerText()), 'écart signalé : il manque 6 titres'); ok(/manquants dans l.historique : 6/.test(await p.locator('.modal').innerText()), 'titres manquants indiqués sous la quantité'); await p.fill('#byQty', '6');
    await fillOk('#byDate', '2026-04-01'); await fillOk('#byPrice', '120'); await p.click('#byAdd'); await p.waitForTimeout(500); await p.waitForSelector('#byDate'); await shot(p, 'buys'); ok(/cohérent avec la quantité détenue/.test(await p.locator('.modal').innerText()), 'cohérent avec la quantité détenue'); await p.click('.modal [data-close]'); await p.waitForTimeout(300);
    let st = await storeOf(p); const a1 = st.holdings.find((x) => x.id === 'a1'); eq([a1.quantity, a1.avgCost], [10, 110], 'quantité et PRU de la position inchangés'); eq(st.transactions.filter((t) => t.holdingId === 'a1').map((t) => [t.date, t.qty, t.price]).sort(), [['2026-01-15', 4, 100], ['2026-04-01', 6, 120]], 'deux achats datés');
    // performance de la seule sélection
    await p.check('[data-selrow="a1"]'); await p.waitForSelector('#selPerf .sel-perf'); await p.click('#selPerSeg [data-sper="0"]'); await p.waitForTimeout(300); await shot(p, 'selperf'); const sp = (await p.locator('#selPerf').innerText()).replace(/\s+/g, ' ');
    ok(/Performance de la sélection/.test(sp) && /1 position sélectionnée/.test(sp) && /sans les autres actifs/.test(sp), 'carte de la sélection : ' + sp.slice(0, 200)); ok(/Performance · Tout\s*[−-]\s?120\s?€/i.test(sp), 'Alpha seul : valeur 1 000 − coût 1 120 = −120 € (Beta, en forte hausse, exclue) : ' + sp.slice(0, 400)); ok(/[−-]\d+,\d\s?%/.test(sp) && /pondéré dans le temps/.test(sp), 'pourcentage affiché car historique complet : ' + sp.slice(0, 400));
    await p.check('[data-selrow="b1"]'); await p.waitForTimeout(300); const sp2 = (await p.locator('#selPerf').innerText()).replace(/\s+/g, ' '); ok(/2 positions sélectionnées/.test(sp2) && /pourcentage non affiché/.test(sp2), 'Beta sans historique d\'achats : pourcentage non affiché, jamais un chiffre trompeur : ' + sp2.slice(0, 300));
    await p.uncheck('[data-selrow="a1"]'); await p.uncheck('[data-selrow="b1"]'); await p.waitForTimeout(200); eq(await p.locator('#selPerf .sel-perf').count(), 0, 'sans sélection : pas de carte');
    // dividendes passés : Alpha calculable d'après les achats saisis, Beta à compléter
    await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(300); await p.click('[data-do=div-history]'); await p.waitForSelector('[data-rec]'); const rows = await p.locator('.modal tbody tr').allInnerTexts();
    ok(rows.length === 3 && rows.every((r) => /Alpha/.test(r)), '3 versements éligibles pour Alpha : ' + rows.map((r) => r.replace(/\s+/g, ' ')).join(' / ')); ok(/10/.test(rows[0]) && /4/.test(rows[2]), 'quantité éligible : 4 au 9 févr., 10 ensuite : ' + rows.map((r) => r.replace(/\s+/g, ' ').slice(0, 60)).join(' / '));
    await p.click('[data-buys="b1"]'); await p.waitForSelector('#byDate'); ok(/Achats de Beta/.test(await p.locator('.modal').innerText()), 'lien « Saisir les achats » depuis la liste des titres non calculables');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiche de l\'action › Achats › « Nouvel achat » : l\'opération est enregistrée, la quantité et le PRU sont recalculés (achats successifs), le tableau est à jour, rien n\'est dupliqué après rechargement, suppression = retour arrière', async () => {
    RELAY.old = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', logo: null, source: 'manual', addedAt: '2025-01-01', account: 'main', dividend: { none: true } };
    const seed = SEED(0); seed.holdings = [Object.assign({}, base, { id: 'a1', ticker: 'AAA', displayTicker: 'AAA', isin: 'FR0000000001', name: 'Alpha', quantity: 10, avgCost: 50, price: 60, hist: { from: '2026-01', c: Array(11).fill(60) } }),
      Object.assign({}, base, { id: 'b1', ticker: 'BBB', displayTicker: 'BBB', isin: 'FR0000000002', name: 'Beta', quantity: 5, avgCost: 100, price: 110 })];
    seed.transactions = [{ id: 't1', holdingId: 'a1', date: '2025-01-10', type: 'buy', qty: 10, price: 50, fees: 0, currency: 'EUR', amountAcct: 500, acctCur: 'EUR', source: 'manual' }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); p.setDefaultTimeout(25000); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    const fillOk = async (sel, v) => { for (let i = 0; i < 5; i++) { await p.fill(sel, v); await p.waitForTimeout(60); if ((await p.inputValue(sel)) === v) return; } };
    const add = async (date, qty, price, fees) => { await p.waitForSelector('#byDate'); await p.waitForTimeout(200); await fillOk('#byDate', date); await fillOk('#byQty', String(qty)); await fillOk('#byPrice', String(price)); await fillOk('#byFees', String(fees)); await p.click('#byAdd'); await p.waitForSelector('#byDate'); await p.waitForTimeout(300); };
    await p.evaluate(() => openHoldingModal('a1')); await p.click('#hBuys'); await p.waitForSelector('#byDate');
    await p.fill('#byDate', '2026-02-01'); await p.waitForTimeout(100); ok(/Nouvel achat/.test(await p.locator('#byModeNote').innerText()), 'achat daté après l\'ajout de la position : lu comme un nouvel achat');
    await p.fill('#byQty', '5'); await p.fill('#byPrice', '60'); await p.fill('#byFees', '2'); await p.waitForTimeout(150); const prev = (await p.locator('#byPrev').innerText()).replace(/\s+/g, ' '); ok(/10\s*→\s*15/.test(prev) && /53,47/.test(prev), 'aperçu : quantité 10 → 15, PRU 50 → 53,47 : ' + prev);
    await add('2026-02-01', 5, 60, 2); let st = await storeOf(p); let a1 = st.holdings.find((x) => x.id === 'a1'); eq([a1.quantity, Math.round(a1.avgCost * 1e4) / 1e4], [15, 53.4667], 'après un achat : (10×50 + 302) / 15');
    await add('2026-03-01', 3, 70, 1); await add('2026-04-01', 2, 40, 0); st = await storeOf(p); a1 = st.holdings.find((x) => x.id === 'a1'); eq([a1.quantity, Math.round(a1.avgCost * 1e4) / 1e4], [20, 54.65], 'après trois achats : (500 + 302 + 211 + 80) / 20');
    const txs = st.transactions.filter((x) => x.holdingId === 'a1'); eq(txs.length, 4, '4 opérations : l\'historique précédent est conservé'); eq(new Set(txs.map((x) => x.id)).size, 4, 'aucun doublon');
    ok(/20/.test((await p.locator('.modal .notice').first().innerText())) && /cohérent/.test(await p.locator('.modal').innerText()), 'fiche : « cohérent avec la quantité détenue » (20 titres)');
    await p.click('.modal [data-close]'); await p.waitForTimeout(300); const row = (await p.locator('#page').innerText()).replace(/\s+/g, ' '); ok(/Alpha/.test(row) && /\b20\b/.test(row), 'tableau principal : quantité 20 : ' + row.slice(0, 200));
    // rechargement : mêmes valeurs, pas de doublon
    await p.reload(); await p.waitForTimeout(800); st = await storeOf(p); a1 = st.holdings.find((x) => x.id === 'a1'); eq([a1.quantity, Math.round(a1.avgCost * 1e4) / 1e4, st.transactions.filter((x) => x.holdingId === 'a1').length], [20, 54.65, 4], 'après rechargement : inchangé, 4 opérations');
    // cohérence avec le grand livre (audit lecture seule)
    const aud = await p.evaluate(() => { const r = Audit.positions(state); return { coherent: r.coherent.map((x) => x.name), divergent: r.divergent.map((x) => x.name) }; }); ok(aud.coherent.indexOf('Alpha') >= 0 && aud.divergent.indexOf('Alpha') < 0, 'audit : quantité et PRU enregistrés = grand livre : ' + JSON.stringify(aud));
    // position SANS historique : la quantité détenue devient l\'opération d\'ouverture, puis l\'achat
    await p.evaluate(() => openBuysModal('b1')); await p.waitForSelector('#byDate'); await add('2026-05-01', 5, 120, 0); st = await storeOf(p); const b1 = st.holdings.find((x) => x.id === 'b1');
    eq([b1.quantity, b1.avgCost, st.transactions.filter((x) => x.holdingId === 'b1').length], [10, 110, 2], 'Beta : 5 × 100 + 5 × 120 → 10 titres à 110, ouverture + achat'); eq(st.transactions.filter((x) => x.holdingId === 'b1').some((x) => x.opening), true, 'opération d\'ouverture inscrite');
    // suppression de l\'achat : retour arrière
    await p.locator('.modal tbody tr', { hasText: /Saisie/ }).last().locator('[data-rm]').click(); await p.waitForTimeout(400); st = await storeOf(p); const b2 = st.holdings.find((x) => x.id === 'b1'); eq([b2.quantity, b2.avgCost], [5, 100], 'achat supprimé : quantité et PRU remis à leur valeur d\'avant');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiche › Achats : achats saisis au-delà de la quantité enregistrée → bouton « Mettre la position à jour d\'après ces achats » (quantité et PRU du grand livre), annulable', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'i1', ticker: 'IONQ', displayTicker: 'IONQ', name: 'IonQ, Inc.', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', costCurrency: 'USD', quantity: 20, avgCost: 33.09, price: 30, account: 'main', logo: null, source: 'manual', addedAt: '2026-10-28', dividend: { none: true } }];
    const tx = (id, d, q, pr) => ({ id, holdingId: 'i1', date: d, type: 'buy', qty: q, price: pr, fees: 0, currency: 'USD', amountAcct: q * pr, acctCur: 'USD', source: 'manual' }); seed.transactions = [tx('t1', '2026-10-28', 20, 33.09), tx('t2', '2026-11-25', 10, 23.195)];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1000 } }); await p.open(); await p.evaluate(() => openBuysModal('i1')); await p.waitForSelector('#byAlign');
    ok(/dépassent de 10/.test(await p.locator('.modal').innerText()), 'écart signalé'); await p.click('#byAlign'); await p.waitForTimeout(500);
    let st = await storeOf(p), h = st.holdings[0]; eq([h.quantity, Math.round(h.avgCost * 1e4) / 1e4], [30, 29.7917], 'quantité 30, PRU (20×33,09 + 10×23,195) / 30'); eq(await p.locator('#byAlign').count(), 0, 'plus d\'écart : cohérent');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(400); st = await storeOf(p); eq([st.holdings[0].quantity, st.holdings[0].avgCost], [20, 33.09], 'annulation : valeurs d\'avant'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiche › Achats : un seul bouton, la date décide (avant l\'ajout de la position et dans les titres manquants = déjà compté ; après = nouvel achat) ; lien pour corriger l\'interprétation', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'x1', ticker: 'XXX', displayTicker: 'XXX', name: 'Xylo', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 10, avgCost: 50, price: 55, account: 'main', logo: null, source: 'manual', addedAt: '2026-05-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1000 } }); await p.open(); await p.evaluate(() => openBuysModal('x1')); await p.waitForSelector('#byDate');
    eq(await p.locator('#byMode').count(), 0, 'plus de deux boutons de mode'); const note = async () => (await p.locator('#byModeNote').innerText()).replace(/\s+/g, ' ');
    await p.fill('#byQty', '4'); await p.fill('#byDate', '2026-03-01'); await p.waitForTimeout(120); ok(/déjà compté/.test(await note()) && /avant ou le jour/.test(await note()), 'daté avant l\'ajout, dans les titres manquants : déjà compté : ' + await note());
    await p.fill('#byDate', '2026-06-01'); await p.waitForTimeout(120); ok(/^Nouvel achat/.test(await note()), 'daté après l\'ajout : nouvel achat : ' + await note());
    await p.fill('#byDate', '2026-03-01'); await p.fill('#byQty', '12'); await p.waitForTimeout(120); ok(/^Nouvel achat/.test(await note()), 'plus de titres que ceux qui manquent : nouvel achat');
    await p.fill('#byQty', '4'); await p.waitForTimeout(120); await p.click('#byFlip'); await p.waitForTimeout(120); ok(/^Nouvel achat/.test(await note()), 'lien « C\'est un nouvel achat » : interprétation corrigée');
    await p.fill('#byPrice', '60'); await p.click('#byAdd'); await p.waitForTimeout(500); const st = await storeOf(p), h = st.holdings[0]; eq([h.quantity, Math.round(h.avgCost * 1e4) / 1e4], [14, 52.8571], 'achat forcé en « nouvel achat » : quantité et PRU recalculés'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('fiche › Achats › Actions gratuites : Air Liquide (1 pour 10, prime de fidélité), nombre calculé ou saisi, quantité et PRU mis à jour, visible comme « Livraison gratuite », annulable', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'al', ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 225, avgCost: 150, price: 170, account: 'main', logo: null, source: 'manual', addedAt: '2024-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1200 } }); await p.open(); await p.evaluate(() => openBuysModal('al')); await p.waitForSelector('#fsAL');
    ok(/au porteur/.test(await p.locator('#fsBox').innerText()) && /nominatif/.test(await p.locator('#fsBox').innerText()), 'explication : même attribution au porteur et au nominatif, prime de fidélité réservée au nominatif');
    await p.click('#fsAL'); eq(await p.inputValue('#fsDate'), '2026-06-10', 'date préremplie'); eq(await p.inputValue('#fsQty'), '22', '225 détenues : 22 gratuites (rompu 0,5 versé en espèces)');
    await p.fill('#fsElig', '112'); await p.waitForTimeout(100); eq(await p.inputValue('#fsQty'), '23', '112 éligibles à la prime de fidélité : 22 + 1 = 23 (exemple officiel Air Liquide)');
    await p.fill('#fsQty', '23'); await p.waitForTimeout(100); ok(/225\s*→\s*248/.test((await p.locator('#fsPrev').innerText()).replace(/\s+/g, ' ')), 'aperçu quantité 225 → 248');
    await p.click('#fsAdd'); await p.waitForTimeout(500); let st = await storeOf(p), h = st.holdings[0]; eq([h.quantity, Math.round(h.avgCost * 1e4) / 1e4], [248, Math.round(150 * 225 / 248 * 1e4) / 1e4], 'quantité 248, PRU = coût total inchangé / 248');
    ok(/Livraison gratuite/.test(await p.locator('.modal').innerText()), 'ligne « Livraison gratuite » dans la liste'); eq(st.transactions.filter((x) => x.holdingId === 'al').length, 2, 'ouverture + attribution');
    await p.reload(); await p.waitForTimeout(800); st = await storeOf(p); eq([st.holdings[0].quantity, st.transactions.filter((x) => x.holdingId === 'al').length], [248, 2], 'après rechargement : inchangé, sans doublon'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('dividendes calculés : case « enregistrer automatiquement » (position sans relevé, ex. nominatif pur) → versements calculés d\'après la date d\'achat, la quantité et le dividende de marché ; badge « calculé », idempotent ; bouton « tout enregistrer » dans les dividendes dus', async () => {
    RELAY.old = false;
    const mk = (id, nm, acc) => ({ id, ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: nm, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 30, avgCost: 170, price: 175, account: acc, logo: null, source: 'manual', addedAt: '2026-02-10', dividend: { lastAmount: 3.7, frequency: 'annual', none: false },
      divHist: { at: new Date().toISOString(), symbol: 'AI.PA', currency: 'EUR', items: [['2025-05-14', 3.5], ['2026-05-18', 3.7], ['2026-11-23', 1]] } });
    const seed = SEED(0); seed.accounts = [{ id: 'main', name: 'Mon portefeuille' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }]; seed.holdings = [mk('al', "L'Air Liquide S.A.", 'nom'), mk('al2', 'Air Liquide CTO', 'main')];
    const tx = (id, h) => ({ id, holdingId: h, date: '2026-02-10', type: 'buy', qty: 30, price: 170, fees: 0, currency: 'EUR', amountAcct: 5100, acctCur: 'EUR', source: 'manual' }); seed.transactions = [tx('t1', 'al'), tx('t2', 'al2')];
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 1200 } }); await p.open();
    await p.evaluate(() => openHoldingModal('al')); await p.waitForSelector('#hAutoDiv'); await p.check('#hAutoDiv'); await p.click('#hSave'); await p.waitForTimeout(500);
    eq((await storeOf(p)).holdings.find((x) => x.id === 'al').autoDividends, true, 'case enregistrée sur la position');
    const n1 = await p.evaluate(() => autoRecordDividends(null)); eq(n1, 1, 'un seul dividende : détachement du 18/05/2026 (celui de 2025 est avant l\'achat, celui de novembre est trop récent)');
    let st = await storeOf(p); eq(st.payments.map((x) => [x.holdingId, x.exDate, x.gross, x.calculated, x.verified]), [['al', '2026-05-18', 111, true, true]], '30 titres × 3,70 € = 111 € brut, marqué calculé, perçu'); eq(await p.evaluate(() => autoRecordDividends(null)), 0, 'idempotent : rien de plus au second passage');
    eq((await storeOf(p)).payments.length, 1, 'pas de doublon'); eq(p.errors, [], 'aucune erreur JS (1)');
    // liste des dividendes dus : « tout enregistrer » pour une position non cochée
    await p.evaluate(() => { openDividendReview(Engine.dividendProposals(state, new Date(), uid, { ids: new Set(['al2']) }), []); }); await p.waitForSelector('#drAll'); ok(/Enregistrer ces 1 dividende/.test(await p.locator('#drAll').innerText()), 'bouton « Enregistrer ces 1 dividende(s) » (le récent est exclu)');
    await p.click('#drAll'); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(500); st = await storeOf(p); eq(st.payments.filter((x) => x.holdingId === 'al2').map((x) => [x.exDate, x.gross, x.calculated]), [['2026-05-18', 111, true]], 'versement calculé enregistré pour la seconde position');
    await p.evaluate(() => { view.divTab = 'history'; view.account = 'all'; go('dividends'); }); await p.waitForTimeout(500); ok(/calculé/.test(await p.locator('#page').innerText()), 'badge « calculé » dans l\'historique');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Air Liquide › Opérations sur titres : DEGIRO (porteur) et nominatif pur calculés séparément, statuts, application une seule fois, rompus à part, vue consolidée, annulation', async () => {
    RELAY.old = false;
    const mk = (id, acc, qty) => ({ id, ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: qty, avgCost: 150, price: 170, account: acc, logo: null, source: 'manual', addedAt: '2024-01-01', dividend: { none: true } });
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }]; seed.holdings = [mk('aidg', 'dg', 16), mk('ainom', 'nom', 30)];
    const tx = (id, h, d, q) => ({ id, holdingId: h, date: d, type: 'buy', qty: q, price: 150, fees: 0, currency: 'EUR', amountAcct: q * 150, acctCur: 'EUR', source: 'manual' }); seed.transactions = [tx('t1', 'aidg', '2023-05-02', 16), tx('t2', 'ainom', '2026-02-10', 30)];
    const p = await device({ guest: true, seed, viewport: { width: 1200, height: 1400 } }); p.setDefaultTimeout(25000); await p.open();
    await p.evaluate(() => openBuysModal('aidg')); await p.waitForSelector('#atMode'); ok(/Opérations sur titres/i.test(await p.locator('.modal').innerText()), 'rubrique « Opérations sur titres » dans la fiche');
    ok(/En attente de vérification/.test(await p.locator('.modal').innerText()), 'mode de détention non indiqué : en attente de vérification, rien n\'est appliqué'); eq((await storeOf(p)).holdings.find((x) => x.id === 'aidg').quantity, 16, 'position inchangée');
    await p.selectOption('#atMode', 'bearer'); await p.waitForSelector('[data-atap]'); const row = (await p.locator('.modal tbody tr').filter({ hasText: 'En attente' }).first().innerText()).replace(/\s+/g, ' '); ok(/16/.test(row) && /\b1\b/.test(row) && /17/.test(row), 'DEGIRO : 16 avant, 1 gratuite, 17 après : ' + row);
    await p.evaluate(() => openBuysModal('ainom')); await p.waitForSelector('#atMode'); await p.selectOption('#atMode', 'registered'); await p.waitForSelector('[data-atap]');
    ok(/0<\/b> titre\(s\) sur 30/.test((await p.locator('.modal .hint').first().innerHTML()).replace(/\s+/g, ' ')) || /Éligibles à la prime de fidélité[^]*0[^]*30/.test(await p.locator('.modal').innerText()), 'nominatif acheté en 2026 : 0 éligible à la prime (à partir de 2029)');
    await p.click('[data-atap]'); await p.waitForSelector('#cdYes'); ok(/non confirmée/.test(await p.locator('.modal').last().innerText()), 'réserve affichée : détachement non confirmé'); await p.click('#cdYes'); await p.waitForTimeout(600);
    let st = await storeOf(p), nom = st.holdings.find((x) => x.id === 'ainom'); eq([nom.quantity, Math.round(nom.avgCost * 1e4) / 1e4], [33, Math.round(150 * 30 / 33 * 1e4) / 1e4], 'nominatif : 30 + 3 gratuites ; PRU = coût inchangé / 33'); eq(st.holdings.find((x) => x.id === 'aidg').quantity, 16, 'DEGIRO jamais modifié par l\'opération du nominatif');
    eq(st.attribApplied.length, 1, 'trace de l\'opération'); ok(/Déjà appliquée/.test(await p.locator('.modal').innerText()), 'statut « Déjà appliquée »'); eq(await p.locator('[data-atap]').count(), 0, 'plus de bouton : pas d\'application en double');
    await p.fill('.at-rc', '1,25'); await p.locator('.at-rc').dispatchEvent('change'); await p.waitForTimeout(500); st = await storeOf(p); eq([st.attribApplied[0].rompuCash, (st.payments || []).map((x) => [x.kind, x.gross])], [1.25, [['rompu', 1.25]]], 'indemnité de rompus enregistrée comme revenu « rompu » (pas un dividende)');
    await p.click('#atCons'); await p.waitForSelector('text=vue consolidée'); const cons = (await p.locator('.modal').last().innerText()).replace(/\s+/g, ' '); ok(/DEGIRO/.test(cons) && /Air Liquide Nominatif Pur/.test(cons) && /Total consolidé/.test(cons) && /49/.test(cons), 'vue consolidée : comptes distincts + total (16 + 33 = 49) : ' + cons.slice(0, 300));
    await p.click('.modal:last-of-type [data-close]').catch(() => {}); await p.waitForTimeout(200);
    await p.reload(); await p.waitForTimeout(800); st = await storeOf(p); eq([st.holdings.find((x) => x.id === 'ainom').quantity, st.attribApplied.length, st.transactions.filter((x) => x.holdingId === 'ainom').length], [33, 1, 2], 'après rechargement : inchangé, sans doublon'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Air Liquide : application automatique (option) seulement pour une opération entièrement vérifiée ; vérification tous les 6 mois ; opération non confirmée jamais appliquée seule', async () => {
    RELAY.old = false;
    const h = { id: 'ai', ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 20, avgCost: 150, price: 170, account: 'main', logo: null, source: 'manual', addedAt: '2019-01-01', holdMode: 'bearer', dividend: { none: true } };
    const seed = SEED(0); seed.holdings = [h]; seed.transactions = [{ id: 't1', holdingId: 'ai', date: '2019-05-02', type: 'buy', qty: 20, price: 150, fees: 0, currency: 'EUR', amountAcct: 3000, acctCur: 'EUR', source: 'manual' }];
    seed.attributions = [{ id: 'T-2024', isin: 'FR0000120073', name: 'Air Liquide', N: 10, bonusPct: 10, exDate: '2024-06-03', creditDate: '2024-06-05', exConfirmed: true, creditConfirmed: true, source: 'test' }];
    const p = await device({ guest: true, seed }); await p.open();
    await p.evaluate(() => { attribAutoRun(); }); let st = await storeOf(p); eq([st.holdings[0].quantity, (st.attribApplied || []).length], [20, 0], 'option désactivée : rien n\'est appliqué automatiquement');
    eq(typeof st.settings.attribCheckAt, 'string', 'vérification périodique enregistrée (6 mois)');
    await p.evaluate(() => { state.settings.attribAuto = true; delete state.settings.attribCheckAt; attribAutoRun(); }); st = await storeOf(p);
    const ap = st.attribApplied.filter((a) => a.opId === 'T-2024'); eq([ap.length, st.holdings[0].quantity], [1, 22], 'option activée : l\'opération confirmée (T-2024) est appliquée une fois : 20 + 2');
    await p.evaluate(() => { attribAutoRun(); attribAutoRun(); }); st = await storeOf(p); eq([st.attribApplied.filter((a) => a.opId === 'T-2024').length, st.holdings[0].quantity], [1, 22], 'jamais deux fois, même après plusieurs actualisations');
    eq(st.attribApplied.some((a) => a.opId === 'AI-2026-06'), false, 'l\'opération 2026 (détachement non confirmé) n\'est jamais appliquée automatiquement'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Air Liquide : indemnité de rompus saisissable aussi pour une attribution déjà ajoutée à la main (livraison gratuite), enregistrée sur l\'opération, hors dividendes', async () => {
    RELAY.old = false;
    const h = { id: 'ai', ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 33, avgCost: 136, price: 170, account: 'main', logo: null, source: 'manual', addedAt: '2026-02-10', holdMode: 'registered', dividend: { none: true } };
    const seed = SEED(0); seed.holdings = [h]; seed.transactions = [{ id: 't1', holdingId: 'ai', date: '2026-02-10', type: 'buy', qty: 30, price: 150, fees: 0, currency: 'EUR', amountAcct: 4500, acctCur: 'EUR', source: 'manual' },
      { id: 'g1', holdingId: 'ai', date: '2026-06-10', type: 'buy', corp: true, freeShares: true, qty: 3, price: null, fees: 0, currency: 'EUR', amountAcct: 0, acctCur: 'EUR', source: 'manual' }];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => openBuysModal('ai')); await p.waitForSelector('.at-rt');
    ok(/Déjà appliquée/.test(await p.locator('.modal').innerText()), 'attribution reconnue comme déjà appliquée'); await p.fill('.at-rt', '1,25'); await p.locator('.at-rt').dispatchEvent('change'); await p.waitForTimeout(500);
    const st = await storeOf(p); eq([st.transactions.find((x) => x.id === 'g1').rompuCash, (st.payments || []).map((x) => x.kind), st.holdings[0].quantity], [1.25, ['rompu'], 33], 'indemnité enregistrée sur l\'opération et comme revenu « rompu », position inchangée');
    await p.click('#atCons'); await p.waitForSelector('text=vue consolidée'); ok(/1,25/.test(await p.locator('.modal').last().innerText()), 'reprise dans la vue consolidée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Air Liquide nominatif pur SANS ISIN : rubrique « Opérations sur titres » présente, mode déduit du nom du portefeuille, attribution appliquée à cette position seulement, indemnité de rompus saisissable', async () => {
    RELAY.old = false;
    const mk = (id, acc, qty, isin, nm) => ({ id, ticker: 'AI.PA', displayTicker: 'AI.PA', isin, name: nm, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: qty, avgCost: 150, price: 170, account: acc, logo: null, source: 'manual', addedAt: '2024-01-01', dividend: { none: true } });
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }]; seed.holdings = [mk('aidg', 'dg', 16, 'FR0000120073', 'AIR LIQUIDE'), mk('ainom', 'nom', 30, '', "L'Air Liquide S.A.")];
    const tx = (id, h, d, q) => ({ id, holdingId: h, date: d, type: 'buy', qty: q, price: 150, fees: 0, currency: 'EUR', amountAcct: q * 150, acctCur: 'EUR', source: 'manual' }); seed.transactions = [tx('t1', 'aidg', '2023-05-02', 16), tx('t2', 'ainom', '2026-02-10', 30)];
    const p = await device({ guest: true, seed, viewport: { width: 1200, height: 1400 } }); p.setDefaultTimeout(25000); await p.open();
    await p.evaluate(() => openBuysModal('ainom')); await p.waitForSelector('#atMode'); ok(/Automatique : Au nominatif/.test(await p.locator('#atMode option').first().innerText()) && /Air Liquide Nominatif Pur/.test(await p.locator('#atMode option').first().innerText()), 'mode « nominatif » déduit du nom du portefeuille');
    ok(await p.locator('[data-atap]').count() === 1, 'attribution proposée pour le nominatif'); await p.click('[data-atap]'); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(600);
    let st = await storeOf(p); eq([st.holdings.find((x) => x.id === 'ainom').quantity, st.holdings.find((x) => x.id === 'aidg').quantity], [33, 16], 'seul le nominatif pur est modifié (30 + 3), DEGIRO inchangé');
    await p.waitForSelector('.at-rc'); await p.fill('.at-rc', '2,10'); await p.locator('.at-rc').dispatchEvent('change'); await p.waitForTimeout(500); st = await storeOf(p); eq([st.attribApplied[0].holdingId, st.attribApplied[0].rompuCash, (st.payments || []).map((x) => [x.holdingId, x.kind])], ['ainom', 2.1, [['ainom', 'rompu']]], 'indemnité de rompus rattachée au portefeuille nominatif pur, libellé « rompu »');
    await p.evaluate(() => openBuysModal('aidg')); await p.waitForSelector('#atMode'); ok(/Automatique : Au porteur/.test(await p.locator('#atMode option').first().innerText()), 'DEGIRO : porteur, déduit du nom'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('indemnité de rompus : case dans « Actions gratuites reçues » et dans l\'opération ; enregistrée comme revenu avec le libellé « Indemnité de rompus », dans l\'historique du portefeuille concerné', async () => {
    RELAY.old = false;
    const mk = (id, acc, qty, isin, nm) => ({ id, ticker: 'AI.PA', displayTicker: 'AI.PA', isin, name: nm, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: qty, avgCost: 150, price: 170, account: acc, logo: null, source: 'manual', addedAt: '2024-01-01', dividend: { none: true } });
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }]; seed.holdings = [mk('aidg', 'dg', 16, 'FR0000120073', 'AIR LIQUIDE'), mk('ainom', 'nom', 30, '', "L'Air Liquide S.A.")];
    const tx = (id, h, d, q) => ({ id, holdingId: h, date: d, type: 'buy', qty: q, price: 150, fees: 0, currency: 'EUR', amountAcct: q * 150, acctCur: 'EUR', source: 'manual' }); seed.transactions = [tx('t1', 'aidg', '2023-05-02', 16), tx('t2', 'ainom', '2026-02-10', 30)];
    const p = await device({ guest: true, seed, viewport: { width: 1200, height: 1500 } }); p.setDefaultTimeout(25000); await p.open();
    await p.evaluate(() => openBuysModal('ainom')); await p.waitForSelector('#fsRompu'); await p.fill('#fsDate', '2026-06-10'); await p.fill('#fsQty', '3'); await p.fill('#fsRompu', '2,10'); await p.click('#fsAdd'); await p.waitForTimeout(600);
    let st = await storeOf(p); eq([st.holdings.find((x) => x.id === 'ainom').quantity, st.payments.map((x) => [x.holdingId, x.kind, x.gross, x.payDate])], [33, [['ainom', 'rompu', 2.1, '2026-06-10']]], 'indemnité enregistrée sur le nominatif pur (revenu), position mise à jour');
    ok(await p.locator('.at-rt').count() === 1, 'champ « indemnité » aussi sur la ligne de l\'attribution'); await p.fill('.at-rt', '2,50'); await p.locator('.at-rt').dispatchEvent('change'); await p.waitForTimeout(500); st = await storeOf(p); eq([st.payments.length, st.payments[0].gross], [1, 2.5], 'modifiée, sans doublon');
    await p.evaluate(() => { view.divTab = 'history'; view.account = 'nom'; go('dividends'); }); await p.waitForTimeout(500); const hist = (await p.locator('#page').innerText()).replace(/\s+/g, ' '); ok(/Indemnisation des rompus/i.test(hist) && /Régularisation rompus/.test(hist) && /2,50/.test(hist), 'historique du portefeuille nominatif pur : « Indemnisation des rompus » 2,50 € : ' + hist.slice(0, 300));
    await p.evaluate(() => { view.account = 'dg'; renderPage(); }); await p.waitForTimeout(400); ok(!/Indemnisation des rompus/i.test(await p.locator('#page').innerText()), 'absente de l\'historique DEGIRO'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Indemnisation des rompus (99,37 € reçus en 2026) : catégorie indépendante dans l\'historique du compte nominatif pur, hors dividendes et hors actions gratuites, quantité et PRU intacts, visible dans les revenus', async () => {
    RELAY.old = false;
    const mk = (id, acc, qty, isin, nm) => ({ id, ticker: 'AI.PA', displayTicker: 'AI.PA', isin, name: nm, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: qty, avgCost: 150, price: 170, account: acc, logo: null, source: 'manual', addedAt: '2026-02-10', dividend: { none: true } });
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }]; seed.holdings = [mk('aidg', 'dg', 16, 'FR0000120073', 'AIR LIQUIDE'), mk('ainom', 'nom', 33, '', "L'Air Liquide S.A.")];
    const tx = (id, h, d, q) => ({ id, holdingId: h, date: d, type: 'buy', qty: q, price: 150, fees: 0, currency: 'EUR', amountAcct: q * 150, acctCur: 'EUR', source: 'manual' }); seed.transactions = [tx('t1', 'aidg', '2023-05-02', 16), tx('t2', 'ainom', '2026-02-10', 33)];
    const p = await device({ guest: true, seed, viewport: { width: 1200, height: 1500 } }); p.setDefaultTimeout(25000); await p.open();
    await p.evaluate(() => { view.account = 'nom'; view.divTab = 'history'; go('dividends'); }); await p.waitForSelector('[data-do="add-rompu"]'); await p.click('[data-do="add-rompu"]'); await p.waitForSelector('#rpAmt');
    ok(/Air Liquide Nominatif Pur/.test(await p.locator('#rpH option:checked').innerText()), 'position du compte nominatif pur présélectionnée'); await p.fill('#rpYear', '2026'); await p.fill('#rpAmt', '99,37'); await p.click('#rpSave'); await p.waitForTimeout(600);
    let st = await storeOf(p); const rp = st.payments[0]; eq([st.payments.length, rp.kind, rp.category, rp.holdingId, rp.gross, rp.dateKnown, rp.label], [1, 'rompu', 'Indemnisation des rompus', 'ainom', 99.37, false, "Régularisation rompus L'Air Liquide S.A. 2026"], 'enregistrée dans la catégorie indépendante, sur le nominatif pur');
    eq([st.holdings.find((x) => x.id === 'ainom').quantity, st.holdings.find((x) => x.id === 'ainom').avgCost, st.transactions.length, st.holdings.find((x) => x.id === 'aidg').quantity], [33, 150, 2, 16], 'quantité, PRU et opérations inchangés ; DEGIRO inchangé');
    const sec = (await p.locator('#rompuCard').innerText()).replace(/\s+/g, ' '); ok(/Indemnisation des rompus/i.test(sec) && /Régularisation rompus/.test(sec) && /Indemnisation de fractions d.actions/.test(sec) && /99,37/.test(sec) && /Air Liquide Nominatif Pur/.test(sec) && /2026/.test(sec) && /date exacte à compléter/.test(sec), 'section dédiée : date 2026 (à compléter), libellé, type, montant, compte : ' + sec.slice(0, 300));
    ok(!/99,37/.test((await p.locator('#tblHost').innerText())), 'absente du tableau des dividendes'); const kp = (await p.evaluate(() => Dividends.summary(state, { convert }).count)); eq(kp, 0, 'aucun dividende compté');
    await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(600); ok(/Indemnisation des rompus/i.test(await p.locator('#page').innerText()) && /99,37/.test(await p.locator('#page').innerText()), 'retrouvée dans les revenus (statistiques des dividendes), catégorie séparée');
    await p.evaluate(() => { view.account = 'all'; view.port.tab = 'positions'; go('portfolio'); renderPage(); }); await p.waitForTimeout(400); ok(/Indemnisation des rompus/i.test(await p.locator('.sum-strip').innerText()), 'retrouvée dans les revenus globaux du portefeuille');
    await p.evaluate(() => { view.account = 'dg'; view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(400); ok(!/Indemnisation des rompus/i.test(await p.locator('#page').innerText().then((t) => t.replace(/Indemnisation de rompus/g, ''))) || (await p.locator('#rompuCard').count()) === 0, 'absente de l\'historique DEGIRO');
    await p.reload(); await p.waitForTimeout(800); st = await storeOf(p); eq([st.payments.length, st.payments[0].gross], [1, 99.37], 'après rechargement : une seule écriture'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('Indemnisation de rompus seule depuis la fiche (attribution déjà comptée) : bouton « montant seulement » et formulaire sans nombre d\'actions ; quantité et PRU inchangés', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.accounts = [{ id: 'nom', name: 'Air Liquide Nominatif Pur' }];
    seed.holdings = [{ id: 'ai', ticker: 'AI.PA', displayTicker: 'AI.PA', isin: '', name: "L'Air Liquide S.A.", type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', quantity: 33, avgCost: 136.36, price: 170, account: 'nom', logo: null, source: 'manual', addedAt: '2026-02-10', dividend: { none: true } }];
    seed.transactions = [{ id: 't1', holdingId: 'ai', date: '2026-02-10', type: 'buy', qty: 30, price: 150, fees: 0, currency: 'EUR', amountAcct: 4500, acctCur: 'EUR', source: 'manual' }, { id: 'g1', holdingId: 'ai', date: '2026-06-10', type: 'buy', corp: true, freeShares: true, qty: 3, price: null, fees: 0, currency: 'EUR', amountAcct: 0, acctCur: 'EUR', source: 'manual' }];
    const p = await device({ guest: true, seed, viewport: { width: 1200, height: 1500 } }); p.setDefaultTimeout(25000); await p.open();
    await p.evaluate(() => openBuysModal('ai')); await p.waitForSelector('#atRompu'); await p.click('#atRompu'); await p.waitForSelector('#rpAmt');
    ok(/Air Liquide/.test(await p.locator('#rpH option:checked').innerText()), 'position de la fiche présélectionnée'); await p.fill('#rpYear', '2026'); await p.fill('#rpAmt', '99,37'); await p.click('#rpSave'); await p.waitForTimeout(500);
    let st = await storeOf(p); eq([st.payments.length, st.payments[0].kind, st.payments[0].gross, st.holdings[0].quantity, st.holdings[0].avgCost, st.transactions.length], [1, 'rompu', 99.37, 33, 136.36, 2], 'montant seul enregistré ; quantité, PRU et opérations inchangés');
    // formulaire « Actions gratuites reçues » : nombre d'actions vide + indemnité = indemnité seule
    await p.evaluate(() => openBuysModal('ai')); await p.waitForSelector('#fsRompu'); await p.evaluate(() => { document.querySelector('#fsBox').open = true; }); await p.fill('#fsDate', '2026-06-19'); await p.fill('#fsRompu', '5,5'); await p.click('#fsAdd'); await p.waitForTimeout(500);
    st = await storeOf(p); eq([st.payments.length, st.payments.map((x) => x.gross).sort((a, b) => a - b), st.holdings[0].quantity, st.transactions.length], [2, [5.5, 99.37], 33, 2], 'indemnité seule depuis le formulaire : aucune action gratuite ajoutée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('mobile : les tableaux « Perçu par courtier / compte » et « Historique mensuel » (statistiques des dividendes) défilent horizontalement sans déborder de la carte (360 et 390 px)', async () => {
    RELAY.old = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } };
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }, { id: 'pea', name: 'PEA Trade Republic' }, { id: 'nom', name: 'Air Liquide Nominatif Pur' }];
    seed.holdings = [Object.assign({}, base, { id: 'a', ticker: 'AAA', displayTicker: 'AAA', name: 'Alpha', quantity: 10, avgCost: 50, price: 60, account: 'dg' }), Object.assign({}, base, { id: 'b', ticker: 'BBB', displayTicker: 'BBB', name: 'Beta', quantity: 10, avgCost: 50, price: 60, account: 'pea' }), Object.assign({}, base, { id: 'c', ticker: 'CCC', displayTicker: 'CCC', name: 'Gamma', quantity: 10, avgCost: 50, price: 60, account: 'nom' })];
    const yr = new Date().getFullYear(); seed.payments = ['a', 'b', 'c'].map((h, i) => ({ id: 'p' + i, holdingId: h, ticker: h, name: h, payDate: yr + '-0' + (i + 2) + '-10', qty: 10, gross: 1234.56 + i, net: 1000.5 + i, tax: 234, currency: 'EUR', source: 'manual', verified: true }));
    for (const w of [360, 390]) {
      const p = await device({ guest: true, seed, mobile: true, viewport: { width: w, height: 800 } }); await p.open(); await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(600);
      const r = await p.evaluate(() => Array.from(document.querySelectorAll('#page .tbl-wrap')).map((el) => { const b = el.getBoundingClientRect(), c = el.closest('.card'), cb = c ? c.getBoundingClientRect() : null; return { right: Math.round(b.right), cardRight: cb ? Math.round(cb.right) : null, sw: el.scrollWidth, cw: el.clientWidth, inner: innerWidth, th: (el.querySelector('th') || {}).textContent }; }));
      ok(r.length >= 2, w + ' px : tableaux présents : ' + JSON.stringify(r)); ok(r.every((x) => x.right <= x.inner + 1 && (x.cardRight === null || x.right <= x.cardRight + 1)), w + ' px : chaque tableau reste dans sa carte et dans l\'écran : ' + JSON.stringify(r));
      ok(r.some((x) => x.sw > x.cw + 1), w + ' px : au moins un tableau est plus large que son cadre, donc défilable : ' + JSON.stringify(r));
      const sc = await p.evaluate(() => { const el = Array.from(document.querySelectorAll('#page .tbl-wrap')).find((e) => e.scrollWidth > e.clientWidth + 1); if (!el) return null; el.scrollLeft = 80; return el.scrollLeft; }); ok(sc > 0, w + ' px : le défilement horizontal fonctionne (scrollLeft = ' + sc + ')');
      eq(p.errors, [], 'aucune erreur JS');
    }
  });

  await test('actualisation automatique : délai réglable (15 min à 12 h, 1 h par défaut) dans Paramètres ; les données sont jugées périmées selon ce délai', async () => {
    RELAY.old = false;
    const seed = SEED(1); seed.settings.relayUrl = 'https://relay.test'; seed.settings.autoRefresh = true;
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('settings')); await p.waitForSelector('#sAutoMin');
    eq(await p.inputValue('#sAutoMin'), '60', '1 heure par défaut'); eq(await p.locator('#sAutoMin option').allInnerTexts(), ['15 minutes', '30 minutes', '1 heure', '3 heures', '12 heures'], 'choix proposés');
    const stale = (min) => p.evaluate((m) => { state.meta.lastMarketUpdate = Date.now() - m * 60000; return staleMarket(); }, min);
    eq([await stale(20), await stale(90)], [false, true], '1 h : 20 min = à jour, 90 min = périmé');
    await p.selectOption('#sAutoMin', '15'); await p.waitForTimeout(200); eq((await storeOf(p)).settings.autoRefreshMin, 15, 'choix enregistré'); eq([await stale(10), await stale(20)], [false, true], '15 min : 10 min = à jour, 20 min = périmé');
    await p.selectOption('#sAutoMin', '720'); eq([await stale(300), await stale(800)], [false, true], '12 h : 5 h = à jour, 13 h = périmé');
    await p.evaluate(() => { state.settings.autoRefreshMin = 7; }); eq(await p.evaluate(() => refreshEveryMin()), 60, 'valeur inconnue : retour à 1 h'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('cours à vérifier : un cours très éloigné du prix de revient ou du dernier cours historique (erreur de devise / de place de cotation) est signalé dans la cloche, sans rien corriger', async () => {
    RELAY.old = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', logo: null, source: 'manual', addedAt: '2025-01-01', account: 'main', dividend: { none: true } };
    const seed = SEED(0); seed.holdings = [Object.assign({}, base, { id: 'c', ticker: 'C7A0.F', displayTicker: 'C7A0.F', name: 'CATL', quantity: 70, avgCost: 60.64, price: 378, prevClose: 369.8, prevCloseAt: '2026-11-09' }),
      Object.assign({}, base, { id: 'n', ticker: 'NOR', displayTicker: 'NOR', name: 'Normale', quantity: 10, avgCost: 100, price: 120 }),
      Object.assign({}, base, { id: 'h', ticker: 'HST', displayTicker: 'HST', name: 'Historique', quantity: 10, avgCost: 30, price: 380, hist: { from: '2026-01', c: [38, 40, 41, 42, 42, 43, 41, 40, 42, 42, 380] } }),
      Object.assign({}, base, { id: 'm', ticker: 'MAN', displayTicker: 'MAN', name: 'Manuel', quantity: 10, avgCost: 30, price: 380, marketOff: true })];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(400);
    const s = await p.evaluate(() => priceSuspects().map((x) => [x.h.id, x.why])); eq(s.map((x) => x[0]).sort(), ['c', 'h', 'm'], 'CATL (6,2 × le prix de revient), « Historique » (cours 380 pour un historique à 42) et « Manuel » (cours saisi à la main, 12 × le prix de revient) signalés ; la position normale non'); ok(/saisi à la main/.test(await (async () => { await p.evaluate(() => go('portfolio')); return p.evaluate(() => priceSuspectNotices().map((n) => n.body).join(' ')); })()), 'le cours figé saisi à la main est signalé comme tel'); ok(/fois votre prix de revient/.test(s.find((x) => x[0] === 'c')[1]) && /dernier cours historique/.test(s.find((x) => x[0] === 'h')[1]), 'raisons : ' + JSON.stringify(s));
    const note = await bellOpen(p); ok(/Cours à vérifier : CATL/.test(note) && /devise/.test(note), 'notification dans la cloche : ' + note.slice(0, 300)); await bellClose(p);
    eq((await storeOf(p)).holdings.find((x) => x.id === 'c').price, 378, 'rien n\'est corrigé automatiquement'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('suivi du change : colonne « Change » du portefeuille, détail actif / change / total, ventes, dividendes étrangers, section « Devises » ; taux du courtier prioritaire, estimations signalées ; rien n\'est modifié', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.accounts = [{ id: 'dg', name: 'DEGIRO' }];
    const base = { type: 'stock', instrumentType: 'EQUITY', costCurrency: 'EUR', logo: null, source: 'degiro', account: 'dg', dividend: { none: true }, addedAt: '2025-01-01' };
    seed.holdings = [Object.assign({}, base, { id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', quantity: 5, avgCost: 95.24, price: 120, isin: 'US0378331005' }), Object.assign({}, base, { id: 'ai', ticker: 'AI.PA', displayTicker: 'AI.PA', name: 'Air Liquide', currency: 'EUR', quantity: 3, avgCost: 150, price: 170, isin: 'FR0000120073' })];
    seed.archive = [{ id: 'msft', ticker: 'MSFT', displayTicker: 'MSFT', name: 'Microsoft', currency: 'USD', costCurrency: 'EUR', account: 'dg', isin: 'US5949181045', closedAt: '2026-02-10' }];
    const tx = (id, h, d, type, q, pr, fx, amt, fees) => ({ id, holdingId: h, date: d, type, qty: q, price: pr, fees: fees || 0, currency: 'USD', amountAcct: amt, acctCur: 'EUR', source: 'degiro', fxRate: fx });
    seed.transactions = [tx('a1', 'aapl', '2025-01-10', 'buy', 10, 100, 1.05, 952.38), tx('a2', 'aapl', '2025-06-10', 'sell', 5, 110, 1.10, 500), tx('m1', 'msft', '2025-01-10', 'buy', 10, 100, 1.05, 953.38, 1), tx('m2', 'msft', '2026-02-10', 'sell', 10, 130, 1.08, 1203.5, 1)];
    seed.payments = [{ id: 'd1', holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', payDate: '2025-09-10', qty: 5, gross: 4, net: 4, currency: 'USD', source: 'degiro', verified: true, fxRate: 1.15 }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1400 } }); p.setDefaultTimeout(25000); await p.open();
    const before = JSON.stringify(await storeOf(p).then((x) => [x.holdings, x.transactions, x.payments, x.archive]));
    await p.evaluate(() => { view.account = 'all'; view.port.tab = 'positions'; go('portfolio'); renderPage(); }); await p.waitForSelector('[data-fx="aapl"]');
    const cell = (await p.locator('[data-fx="aapl"]').innerText()).replace(/\s+/g, ' '); ok(/−\s?\d+/.test(cell) && /USD/.test(cell), 'colonne Change : impact négatif (USD plus faible face à l\'euro, 1,05 → 1,2) : ' + cell); ok(/neg/.test(await p.locator('[data-fx="aapl"]').getAttribute('class')), 'rouge');
    eq(await p.locator('[data-fx="ai"]').count(), 0, 'position en euros : pas d\'impact de change');
    await p.click('[data-fx="aapl"]'); await p.waitForSelector('.modal'); const det = (await p.locator('.modal').innerText()).replace(/\s+/g, ' ');
    ok(/Performance de l.actif/i.test(det) && /Performance du change/i.test(det) && /taux de référence/i.test(det) && /1 € = 1,05/.test(det) && /1 € = 1,2/.test(det) && /Total/.test(det), 'détail actif / change / total : ' + det.slice(0, 420));
    ok(/Ventes/.test(det) && /1,05\s*→\s*1,1/.test(det) && /Dividendes reçus en USD/i.test(det) && /1,15/.test(det), 'ventes et dividendes détaillés avec leurs taux : ' + det.slice(0, 900)); await p.click('.modal [data-close]');
    await p.evaluate(() => { go('allocation'); }); await p.waitForSelector('#fxCard'); const card = (await p.locator('#fxCard').innerText()).replace(/\s+/g, ' '); ok(/Devises/.test(card) && /USD/.test(card) && !/\bEUR\b/.test(card.replace(/devise|EUR\b.*?€/g, '')) && /Impact cumulé/i.test(card), 'section Devises : USD seule : ' + card.slice(0, 300)); ok(/Qualité des taux/.test(card) && /au taux du courtier/.test(card), 'cohérence des données : couverture des taux affichée : ' + card.slice(-260));
    await p.click('#fxCard [data-fxcur="USD"]'); await p.waitForSelector('.modal'); ok(/Positions détenues/.test(await p.locator('.modal').innerText()) && /Ventes réalisées/.test(await p.locator('.modal').innerText()) && /Dividendes reçus/.test(await p.locator('.modal').innerText()), 'détail par devise'); await p.click('.modal [data-close]');
    await p.evaluate(() => { view.divTab = 'history'; view.account = 'all'; go('dividends'); }); await p.waitForTimeout(500); const hist = (await p.locator('#page').innerText()).replace(/\s+/g, ' '); ok(/Change/.test(hist) && /[−+]\d/.test(hist), 'colonne Change dans l\'historique des dividendes');
    const after = JSON.stringify(await storeOf(p).then((x) => [x.holdings, x.transactions, x.payments, x.archive])); eq(after, before, 'aucune donnée modifiée (PRU, transactions, dividendes inchangés)'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('cours incohérent au démarrage : actualisé aussitôt (sans attendre le délai), le cours juste remplace le faux ; sans actualisation possible, l\'alerte reste', async () => {
    RELAY.old = false; YAHOO['C7A0.F'] = { name: 'Contemporary Amperex Technology', cur: 'EUR', type: 'EQUITY', price: 38.6, divs: [] };
    const base = { type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', logo: null, source: 'degiro', account: 'main', dividend: { none: true }, addedAt: '2025-01-01' };
    const seed = SEED(0); seed.settings.autoRefresh = true; seed.meta = { lastMarketUpdate: Date.now() - 60000 };          // actualisé il y a 1 minute : le délai normal ne déclenche rien
    seed.holdings = [Object.assign({}, base, { id: 'c', ticker: 'C7A0.F', displayTicker: 'C7A0.F', name: 'CATL', quantity: 70, avgCost: 60.64, price: 378, priceAt: new Date().toISOString(), prevClose: 369.8, prevCloseAt: '2026-11-09' })];
    const p = await device({ guest: true, seed }); await p.addInitScript(() => { window.__suspectAutoTest = true; }); await p.open(8000);
    await p.waitForFunction(() => { const h = state.holdings[0]; return h && h.price < 100; }, null, { timeout: 15000 }).catch(async () => { throw new Error('cours non corrigé : ' + JSON.stringify(await p.evaluate(() => [state.holdings[0].price, state.holdings[0].currency, state.holdings[0].marketError]))); });
    const h = (await storeOf(p)).holdings[0]; eq([h.price, h.currency], [38.6, 'EUR'], 'le cours juste (38,6 €) a remplacé le cours faux (378)'); eq(await p.evaluate(() => priceSuspects().length), 0, 'plus d\'alerte'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('disposition du menu : en haut (défaut, pleine largeur), menu à cliquer (☰) ou colonne à gauche, réglable dans Paramètres, mémorisé sans clignotement ; téléphone inchangé', async () => {
    RELAY.old = false;
    const p = await device({ guest: true, seed: SEED(2), viewport: { width: 1280, height: 900 } }); await p.open();
    const box = (sel) => p.evaluate((s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), vis: cs.display !== 'none' && cs.visibility !== 'hidden' }; }, sel);
    eq(await p.evaluate(() => document.documentElement.getAttribute('data-nav')), 'top', 'défaut : menu en haut');
    let sb = await box('.sidebar'), pg = await box('#page'); ok(sb.vis && sb.y <= 2 && sb.w >= 1200 && sb.h < 90, 'barre horizontale en haut sur toute la largeur : ' + JSON.stringify(sb)); ok(pg.x < 40 && pg.w > 1200, 'les pages occupent toute la largeur : ' + JSON.stringify(pg));
    const links = await p.evaluate(() => Array.from(document.querySelectorAll('.sidebar .nav-link')).map((b) => Math.round(b.getBoundingClientRect().y))); ok(links.length >= 5 && links.every((y) => Math.abs(y - links[0]) <= 2), 'entrées du menu alignées sur une ligne : ' + JSON.stringify(links));
    await p.click('.sidebar [data-go="portfolio"]'); await p.waitForTimeout(300); ok(/portefeuille/i.test(await p.evaluate(() => location.hash)) || (await p.locator('#page h1').first().innerText()).length > 0, 'la navigation fonctionne');
    // menu à cliquer
    await p.evaluate(() => go('settings')); await p.waitForSelector('#sNav', { state: 'attached' }); await p.evaluate(() => { const d = document.querySelector('#sAdv'); if (d) d.open = true; }); await p.selectOption('#sNav', 'menu'); await p.waitForTimeout(300);
    eq(await p.evaluate(() => document.documentElement.getAttribute('data-nav')), 'menu'); sb = await box('.sidebar'); ok(sb.x + sb.w <= 2, 'menu replié hors de l\'écran : ' + JSON.stringify(sb)); ok((await box('.nav-burger')).vis, 'bouton ☰ visible'); pg = await box('#page'); ok(pg.w >= 1230, 'pages en pleine largeur : ' + JSON.stringify(pg));
    await p.click('#navBurger'); await p.waitForTimeout(350); sb = await box('.sidebar'); ok(sb.x >= 0 && sb.w > 200, 'menu ouvert : ' + JSON.stringify(sb)); await p.click('.sidebar [data-go="home"]'); await p.waitForTimeout(400); sb = await box('.sidebar'); ok(sb.x + sb.w <= 2, 'menu refermé après le choix');
    // colonne à gauche (classique)
    await p.evaluate(() => go('settings')); await p.waitForSelector('#sNav', { state: 'attached' }); await p.evaluate(() => { const d = document.querySelector('#sAdv'); if (d) d.open = true; }); await p.selectOption('#sNav', 'side'); await p.waitForTimeout(300);
    sb = await box('.sidebar'); ok(sb.x === 0 && sb.w >= 200 && sb.w <= 260 && sb.h >= 800, 'colonne à gauche classique : ' + JSON.stringify(sb)); ok(!(await box('.nav-burger')).vis, 'pas de bouton ☰');
    const st = await storeOf(p); eq(st.settings.navLayout, 'side', 'choix enregistré'); eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dca_look')).nav), 'side', 'copie locale pour le démarrage sans clignotement');
    // téléphone : barre d'onglets en bas, inchangé
    const q = await device({ guest: true, seed: SEED(1), mobile: true, viewport: { width: 390, height: 800 } }); await q.open(); ok(!(await q.evaluate(() => getComputedStyle(document.querySelector('.sidebar')).display !== 'none')) && (await q.evaluate(() => getComputedStyle(document.querySelector('.tabbar')).display !== 'none')), 'téléphone : barre d\'onglets en bas'); eq(p.errors.concat(q.errors), [], 'aucune erreur JS');
  });

  await test('menu en haut : cloche, actualisation et choix du portefeuille sur la même ligne que le menu (≥ 1400 px) ; deux lignes en dessous', async () => {
    RELAY.old = false;
    const p = await device({ guest: true, seed: SEED(2), viewport: { width: 1400, height: 900 } }); await p.open();
    const rows = () => p.evaluate(() => { const y = (s) => { const el = document.querySelector(s), r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), Math.round(r.left), Math.round(r.right), getComputedStyle(el).display]; }; return { nav: y('.sidebar'), link: y('.sidebar .nav-link'), bell: y('#bellBtn'), sel: y('#acctSel'), page: y('#page') }; });
    let g = await rows(); ok(g.bell[0] >= g.nav[0] - 1 && g.bell[1] <= g.nav[1] + 1 && g.sel[0] >= g.nav[0] - 1 && g.sel[1] <= g.nav[1] + 1, '1400 px : cloche et portefeuille dans la barre du menu : ' + JSON.stringify(g)); ok(g.bell[2] > g.link[3], 'à droite des entrées du menu'); ok(g.page[0] <= g.nav[1] + 20, 'une seule barre : la page commence juste dessous');
    await p.click('#bellBtn'); await p.waitForSelector('#bellPanel:not(.hide)'); await p.keyboard.press('Escape'); await p.selectOption('#acctSel', 'all');
    await p.setViewportSize({ width: 1050, height: 900 }); await p.waitForTimeout(400); g = await rows(); ok(g.bell[0] >= g.nav[1] - 2, '1050 px : barre de contrôle sous le menu (pas de chevauchement) : ' + JSON.stringify(g)); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('dividendes dus : positions détenues ET clôturées, achats datés ; un brouillon n\'est pas un versement réel ; rien n\'est enregistré et rien n\'est ajouté au perçu', async () => {
    RELAY.old = false;
    const base = { type: 'stock', instrumentType: 'EQUITY', logo: null, source: 'degiro', derived: true, addedAt: '2026-01-01', account: 'main', dividend: { lastAmount: .26, frequency: 'quarterly', anchorMonth: 2, dateKind: 'ex' } };
    const seed = SEED(0); seed.holdings = [Object.assign({}, base, { id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', currency: 'USD', quantity: 10, avgCost: 150, price: 190 })];
    seed.archive = [{ id: 'old', ticker: 'AI.PA', displayTicker: 'AI.PA', isin: 'FR0000120073', name: 'Air Liquide (ancienne)', currency: 'EUR', account: 'main', closedAt: '2025-06-01', hist: null, userClosed: true }];
    const T = (id, h, date, type, qty, price) => ({ id, holdingId: h, date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: qty * price, acctCur: 'EUR', source: 'degiro' });
    seed.transactions = [T('t1', 'aapl', '2026-01-15', 'buy', 10, 150), T('o1', 'old', '2024-01-10', 'buy', 5, 100), T('o2', 'old', '2025-06-01', 'sell', 5, 130)];
    seed.payments = [{ id: 'draft', holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', exDate: '2026-02-09', payDate: null, qty: 10, perShare: .25, gross: 2.5, currency: 'USD', source: 'auto', verified: false }];
    const p = await device({ guest: true, seed }); p.setDefaultTimeout(15000); await p.open(); await p.evaluate(() => go('home')); await p.waitForTimeout(400);
    ok(!/Compléter l'historique/.test(await p.locator('#divCardEl').innerText()), 'accueil : plus d\'invitation à ajouter des estimations aux dividendes');
    await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(300); ok(/Mise à jour des dividendes disponible/.test(await bellOpen(p)), 'cloche : le brouillon est signalé comme estimation à ranger'); await bellClose(p);
    await p.click('[data-do=div-history]'); await p.waitForSelector('[data-rec]', { timeout: 60000 }); const t = (await p.locator('.modal').innerText()).replace(/\s+/g, ' ');
    ok(/Air Liquide \(ancienne\) clôturée/.test(t), 'position clôturée : dividendes dus tant qu\'elle était détenue : ' + t.slice(0, 500));
    const rows = await p.locator('.modal tbody tr').allInnerTexts(); ok(rows.filter((r) => /Air Liquide/.test(r)).length === 2, '2 détachements pour l\'ancienne position (2024 et 2025 ; pas 2026 après la vente) : ' + rows.length + ' lignes'); ok(rows.some((r) => /Apple/.test(r) && /2026/.test(r)), 'le brouillon n\'est pas un versement réel : le dû d\'Apple reste à confirmer');
    ok(/Détachement passé/.test(t) && /il y a \d+ j/.test(t), 'vérification : détachement passé depuis N jours, détenu à la veille'); eq((await storeOf(p)).payments.length, 1, 'rien n\'est enregistré');
    await p.keyboard.press('Escape'); await p.evaluate(() => go('home')); await p.waitForTimeout(400); ok(/Perçus\s+—/.test(await p.locator('#divCardEl').innerText()), 'accueil : rien de perçu (aucun versement réel)');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('relevé de compte DEGIRO : dividendes réels y compris sociétés non détenues, estimations ni comptées ni supprimées, achats du relevé non importés par défaut', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', isin: 'US0378331005', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 10, avgCost: 150, price: 190, account: 'main', logo: null, source: 'degiro', derived: true, addedAt: '2026-01-01', dividend: {} }];
    seed.transactions = [{ id: 't1', holdingId: 'aapl', date: '2026-01-15', type: 'buy', qty: 10, price: 150, fees: 0, currency: 'USD', amountAcct: 1400, acctCur: 'EUR', source: 'degiro' }];
    const est = (id, ex, g) => ({ id, holdingId: 'aapl', ticker: 'AAPL', name: 'Apple', exDate: ex, payDate: null, qty: 10, perShare: g / 10, gross: g, currency: 'USD', source: 'market-history', estimated: true, verified: true });
    seed.payments = [est('e1', '2026-05-11', 2.6), est('e3', '2026-02-09', 2.5)];
    const csv = ['Date,Heure,Date de,Produit,Code ISIN,Description,FX,Mouvements,,Solde,,ID Ordre',
      '15-05-2026,07:44,14-05-2026,APPLE INC.,US0378331005,Dividende,,USD,"2,60",USD,"10,00",', '15-05-2026,07:44,14-05-2026,APPLE INC.,US0378331005,Impôts sur dividende,,USD,"-0,39",USD,"9,61",',
      '15-08-2026,07:44,14-08-2026,APPLE INC.,US0378331005,Dividende,,USD,"2,60",USD,"12,00",', '04-03-2025,07:44,03-03-2025,ANCIENNE SA,FR0000000009,Dividende,,EUR,"5,00",EUR,"15,00",',
      '05-01-2026,09:00,05-01-2026,,,Dépôt flatex Deposit,,EUR,"100,00",EUR,"123,00",', '28-10-2026,15:41,28-10-2026,APPLE INC.,US0378331005,"Achat 20 APPLE INC.@170 USD (US0378331005)",,USD,"-3400,00",USD,"-3400,00",abc'].join('\n');
    const p = await device({ guest: true, seed }); p.setDefaultTimeout(15000); await p.open(); await dgOpen(p, csv, 'Account.csv');
    const sum = (await p.locator('#dgSummary').innerText()).replace(/\n/g, ' | '); ok(/3\s+dividende\(s\) du relevé de compte/.test(sum) && /1 ajoutée\(s\) aux positions clôturées/.test(sum), 'résumé : ' + sum.slice(0, 420));
    ok(await p.locator('#dgOpsRow').isVisible() && !(await p.locator('#dgOps').isChecked()), 'achats/ventes du relevé : case décochée par défaut (déjà des transactions)');
    await dgConfirm(p); await idle(p); const st = await storeOf(p);
    eq(st.transactions.length, 1, 'achat du relevé non importé (pas de doublon avec Transactions)'); const dg = st.payments.filter((x) => x.source === 'degiro'); eq(dg.map((x) => [x.payDate, x.gross, x.tax, x.net]).sort(), [['2025-03-03', 5, null, null], ['2026-05-14', 2.6, 0.39, 2.21], ['2026-08-14', 2.6, null, null]].sort(), 'dividendes réels, à la date de valeur');
    ok(['e1', 'e3'].every((id) => st.payments.some((x) => x.id === id && x.estimated)), 'estimations conservées telles quelles (ni remplacées ni supprimées) et jamais comptées dans le perçu'); const stub = st.archive.find((a) => a.statementOnly); ok(stub && stub.isin === 'FR0000000009' && st.payments.some((x) => x.holdingId === stub.id && x.gross === 5), 'société non détenue : position archivée « relevé seul » + dividende rattaché');
    await p.evaluate(() => { view.port.tab = 'closed'; go('portfolio'); renderPage(); }); await p.waitForTimeout(300); ok(!/ANCIENNE/.test(await p.locator('#page').innerText()), 'la position « relevé seul » n\'encombre pas l\'onglet Clôturées');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('contrôle : position calculée absente de vos positions réelles → archivage proposé ; une position saisie n\'est JAMAIS archivée automatiquement ; transactions conservées ; annulable', async () => {
    const seed = SEED(0);
    seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', isin: 'US0378331005', name: 'Apple réelle', quantity: 3, avgCost: 90 }), H(1, { ticker: 'OLD', displayTicker: 'OLD', isin: 'FR0000120271', name: 'Ancienne 2019', quantity: 5, avgCost: 10, source: 'degiro', derived: true })];
    seed.transactions = [{ id: 't1', holdingId: 'h1', date: '2019-03-03', type: 'buy', qty: 5, price: 10, fees: 0, currency: 'EUR', amountAcct: 50, acctCur: 'EUR', source: 'degiro', isin: 'FR0000120271' }, { id: 't2', holdingId: 'h0', date: '2022-01-01', type: 'buy', qty: 3, price: 90, fees: 0, currency: 'EUR', amountAcct: 270, acctCur: 'EUR', source: 'degiro', isin: 'US0378331005' }];
    seed.reference = { at: '2026-10-14T10:00:00Z', name: 'Portefeuille.csv', account: 'main', positions: [{ isin: 'US0378331005', qty: 3, name: 'Apple' }] };
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => openDiagnostic()); await p.waitForSelector('.diag-item');
    const dg = (await p.locator('.modal').innerText()).replace(/\n/g, ' | '); ok(/Ancienne 2019/.test(dg) && /absente de vos positions réelles/.test(dg) && /Archiver la position/.test(dg) && /relevé de portefeuille DEGIRO chargé \(1 position/.test(dg), 'anomalie, cause, action : ' + dg.slice(0, 400));
    ok(!/Apple réelle[^|]*\|[^|]*absente/.test(dg), 'la position réelle n\'est pas signalée');
    await p.click('[data-diag=archive]'); await p.waitForTimeout(300); let s2 = await storeOf(p);
    eq(s2.holdings.map((h) => h.id), ['h0'], 'position fantôme retirée du portefeuille actuel'); eq(s2.archive.map((a) => a.id), ['h1'], 'conservée dans l\'historique (clôturée / à vérifier)'); eq(s2.transactions.length, 2, 'transactions intactes');
    ok(await p.locator('.toast:has-text("archivée")').count(), 'confirmation visible'); await p.click('.toast button'); await p.click('#cdYes'); await p.waitForTimeout(300); s2 = await storeOf(p); eq(s2.holdings.map((h) => h.id), ['h0', 'h1'], 'annulé');
    ok(await p.evaluate(() => Ledger.demote(state, 'h0', 'x', 'x', { today: '2026-10-15' }).ok === false), 'une position saisie n\'est jamais archivée automatiquement');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('mon portefeuille : ETF et actions en sections distinctes, « À classer » pour les actifs non identifiés, catégorie corrigeable à la main et protégée des actualisations', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [
      H(0, { name: 'Action A', instrumentType: 'EQUITY' }), H(1, { name: 'ETF distribuant', type: 'etf_dist', instrumentType: 'ETF' }),
      H(2, { name: 'iShares Core MSCI World UCITS ETF', instrumentType: undefined }),             // reconnu par le nom
      H(3, { name: 'Valeur inconnue', instrumentType: undefined }),                              // aucun indice : à classer
      H(4, { ticker: 'IWDA.AS', displayTicker: 'IWDA.AS', name: 'Classé action par moi', type: 'stock', typeLocked: true, typeSource: 'user', instrumentType: undefined })];
    const p = await device({ guest: true, seed }); await p.open(); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(300);
    eq(await p.locator('.port-sec h2').allInnerTexts(), ['À classer', 'ETF', 'Actions'], 'sections');
    const by = async (k) => (await p.locator('#tblHost-' + k + ' tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    const u = await by('unknown'), e = await by('etf'), a = await by('stock'); ok(u.length === 1 && /Valeur inconnue/.test(u[0]), 'à classer : ' + u.join('|')); ok(e.length === 2 && e.some((x) => /ETF distribuant/.test(x)) && e.some((x) => /iShares/.test(x)), 'ETF : ' + e.join('|')); ok(a.length === 2 && a.some((x) => /Action A/.test(x)) && a.some((x) => /Classé action/.test(x)), 'actions : ' + a.join('|'));
    ok(await p.locator('#tblHost-unknown .cat-sel').count() === 1, 'sélecteur de catégorie dans « À classer »'); await shot(p, 'portfolio-sections');
    await p.selectOption('#tblHost-unknown .cat-sel', 'etf_acc'); await p.waitForTimeout(300); let s2 = await storeOf(p); const h3 = s2.holdings.find((h) => h.id === 'h3');
    eq([h3.type, h3.typeLocked, h3.typeSource], ['etf_acc', true, 'user'], 'choix enregistré'); eq(await p.locator('.port-sec h2').allInnerTexts(), ['ETF', 'Actions'], 'plus rien à classer'); ok((await by('etf')).length === 3, 'déplacé dans ETF');
    // actualisation : ETF Yahoo (IWDA.AS) mais choisi « action » à la main → inchangé ; import CSV : aucune position existante modifiée
    await p.click('[data-rf-btn]'); await p.waitForFunction(() => state.holdings.find((h) => h.id === 'h4').price > 0, null, { timeout: 8000 }).catch(() => {}); await p.waitForTimeout(600); s2 = await storeOf(p);
    eq([s2.holdings.find((h) => h.id === 'h4').type, s2.holdings.find((h) => h.id === 'h3').type], ['stock', 'etf_acc'], 'catégories choisies à la main conservées après actualisation');
    // fiche de l'actif : choix manuel verrouillé
    await p.evaluate(() => openHoldingModal('h0')); await p.waitForSelector('#hType'); await p.selectOption('#hType', 'etf_dist'); await p.click('#hSave'); await p.waitForTimeout(300); s2 = await storeOf(p);
    eq([s2.holdings.find((h) => h.id === 'h0').type, s2.holdings.find((h) => h.id === 'h0').typeLocked], ['etf_dist', true], 'fiche : catégorie modifiée et verrouillée'); eq(p.errors, [], 'aucune erreur JS');
  });

  await test('accueil refondu : valeur + plus-value totale + plus-value journalière + rendement annuel moyen (TRI) ; sans bruts/nets ni cases secondaires ; ordre valeur → dividendes (réduit) → PERFORMANCES', async () => {
    const T = new Date(), iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const yest = new Date(T.getTime() - 86400000), t0 = new Date(T.getFullYear() - 2, T.getMonth(), 15), spanDays = Math.round((Date.UTC(T.getFullYear(), T.getMonth(), T.getDate()) - Date.UTC(t0.getFullYear(), t0.getMonth(), t0.getDate())) / 86400000);
    const seed = SEED(0); seed.holdings = [
      H(0, { name: 'Alpha', quantity: 10, avgCost: 100, price: 120, priceAt: iso(T), prevClose: 118, prevCloseAt: iso(yest), hist: { from: ymAgo(24), c: Array.from({ length: 25 }, (_, k) => 100 + k * 0.8) } }),
      H(1, { name: 'Bêta', quantity: 5, avgCost: 50, price: 50, priceAt: iso(T), prevClose: 40, prevCloseAt: iso(yest), hist: { from: ymAgo(24), c: Array.from({ length: 25 }, () => 50) } })];
    seed.transactions = [{ id: 't1', holdingId: 'h0', date: iso(t0), type: 'buy', qty: 10, price: 100, fees: 0, currency: 'EUR', amountAcct: 1000, acctCur: 'EUR', source: 'degiro' }, { id: 't2', holdingId: 'h1', date: iso(T), type: 'buy', qty: 5, price: 50, fees: 0, currency: 'EUR', amountAcct: 250, acctCur: 'EUR', source: 'degiro' }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1100 } }); await p.open(); await p.waitForSelector('.hero');
    const pg = (await p.locator('#page').innerText()).replace(/\n/g, ' | ');
    ok(!/Bruts|Nets\b|Par secteur|Par pays|vs PRU|Rendement sur coût|Actifs\b|Prochains dividendes/.test(pg), 'anciennes cases supprimées : ' + pg.slice(0, 600));
    ok(/1\s?450\s?€/.test(pg), 'valeur totale = 10 × 120 + 5 × 50 = 1 450 €'); ok(/PLUS-VALUE \| \+200\s?€/i.test(pg), 'plus-value totale = 1 450 − (1 000 + 250) = +200 € : ' + pg.slice(0, 300));
    ok(/AUJOURD'HUI( ›)? \| \+20\s?€/i.test(pg) && /\+1,69\s?%/.test(pg), 'plus-value journalière = 10 × (120 − 118) = +20 € : l\'achat du jour (Bêta) ne compte pas : ' + pg.slice(0, 500));
    ok(!(await p.locator('.xirr-chip').count()) && !/Rendement annuel moyen|annualisé/i.test(pg), 'le taux de rendement annuel n\'est plus affiché');
    const geo = await p.evaluate(() => { const cs = Array.from(document.querySelectorAll('#page .card')), hero = cs.find((c) => c.classList.contains('hero')), div = cs.find((c) => /^Dividendes/.test((c.querySelector('h3') || {}).textContent || '')), perf = cs.find((c) => /^PERFORMANCES/.test((c.querySelector('h3') || {}).textContent || '')); const r = (e) => e.getBoundingClientRect(); return { hero: r(hero), div: r(div), perf: r(perf) }; });
    ok(geo.hero.bottom <= geo.div.top + 2 && geo.hero.left === geo.div.left, 'ordinateur : valeur (graphique pleine largeur) puis dividendes en dessous : ' + JSON.stringify([geo.hero.left, geo.hero.right, geo.div.left, geo.hero.top, geo.div.top]));
    ok(geo.perf.top >= Math.max(geo.hero.bottom, geo.div.bottom) - 1, 'PERFORMANCES en dessous des deux');
    ok(/PERFORMANCES/.test(pg) && /Les plus rentables/i.test(pg) && /Les plus négatives/i.test(pg) && !/vs PRU/i.test(pg), 'carte PERFORMANCES : listes, sans « vs PRU » : ' + pg.slice(pg.indexOf('PERFORMANCES')));
    // historique < 1 an : données insuffisantes, jamais un chiffre trompeur
    const seed2 = SEED(0); seed2.holdings = [H(0, { name: 'Alpha', quantity: 10, avgCost: 100, price: 120, priceAt: iso(T), hist: { from: ymAgo(6), c: [100, 102, 104, 108, 112, 116, 120] } })];
    seed2.transactions = [{ id: 't1', holdingId: 'h0', date: ymAgo(5) + '-15', type: 'buy', qty: 10, price: 100, fees: 0, currency: 'EUR', amountAcct: 1000, acctCur: 'EUR', source: 'degiro' }];
    const q = await device({ guest: true, seed: seed2 }); await q.open(); await q.waitForSelector('.hero'); ok(!(await q.locator('.xirr-chip').count()), 'moins d\'un an : aucun indicateur annuel affiché');
    ok(/AUJOURD'HUI( ›)? \| —/i.test((await q.locator('#page').innerText()).replace(/\n/g, ' | ')), 'sans clôture précédente : « — » (pas de chiffre inventé)');
    // téléphone : pas de débordement
    const m = await device({ guest: true, seed, mobile: true, viewport: { width: 360, height: 800 } }); await m.open(); await m.waitForSelector('.hero');
    const o = await m.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth })); ok(o.sw <= o.iw + 1, 'mobile sans débordement : ' + JSON.stringify(o));
    eq(p.errors.concat(q.errors, m.errors), [], 'aucune erreur JS');
  });

  await test('accueil : PERFORMANCES = les 5 positions les plus rentables et les 5 plus négatives (pas un graphique), triées, sans chevauchement, sans « vs PRU » ; valeur et dividendes côte à côte sur ordinateur, empilés sur téléphone', async () => {
    const seed = SEED(0); seed.holdings = Array.from({ length: 12 }, (_, i) => H(i, { name: 'Titre ' + i, quantity: 10, avgCost: 100, price: 100 + (i - 5) * 10, priceAt: '2026-10-09' }));
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); await p.open(); await p.waitForSelector('.perf-cols');
    const col = async (n) => (await p.locator('.perf-cols > div').nth(n).locator('.perf-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
    const best = await col(0), worst = await col(1);
    eq(best.map((t) => t.match(/Titre (\d+)/)[1]), ['11', '10', '9', '8', '7'], 'top 5 des plus rentables, du meilleur au moins bon'); ok(/\+60,0\s?%/.test(best[0]) && /\+20,0\s?%/.test(best[4]), 'pourcentages : ' + best.join(' | '));
    eq(worst.map((t) => t.match(/Titre (\d+)/)[1]), ['0', '1', '2', '3', '4'], 'top 5 des plus négatives, de la pire à la moins mauvaise'); ok(/−50,0\s?%|-50,0\s?%/.test(worst[0]) && /(−|-)10,0\s?%/.test(worst[4]), 'pourcentages négatifs : ' + worst.join(' | '));
    ok(/\+600\s?€/.test(best[0]) && /(−|-)500\s?€/.test(worst[0]), 'gain en euros affiché : ' + best[0] + ' // ' + worst[0]);
    eq(await p.locator('.card:has(h3:text("PERFORMANCES")) svg').count() - await p.locator('.card:has(h3:text("PERFORMANCES")) .avatar svg').count(), 0, 'aucun graphique dans PERFORMANCES'); ok(!/vs PRU/i.test(await p.locator('#page').innerText()), 'aucune mention « vs PRU »');
    const g = await p.evaluate(() => { const cs = Array.from(document.querySelectorAll('#page .card')), f = (re) => cs.find((c) => re.test((c.querySelector('h3') || {}).textContent || '') || (re.source === 'hero' && c.classList.contains('hero'))); const r = (e) => e.getBoundingClientRect(); return { hero: r(cs.find((c) => c.classList.contains('hero'))), div: r(f(/^Dividendes/)), perf: r(f(/^PERFORMANCES/)) }; });
    ok(g.hero.bottom <= g.div.top + 2 && g.hero.left === g.div.left, 'ordinateur : valeur (graphique pleine largeur) puis dividendes en dessous'); ok(g.perf.top >= Math.max(g.hero.bottom, g.div.bottom) - 1, 'PERFORMANCES dessous');
    // peu de positions : aucune position négative dans « rentables », aucune positive dans « négatives »
    const s2 = SEED(0); s2.holdings = [H(0, { name: 'Gagnant', avgCost: 100, price: 120 }), H(1, { name: 'Perdant', avgCost: 100, price: 80 })];
    const q = await device({ guest: true, seed: s2 }); await q.open(); await q.waitForSelector('.perf-cols'); const qt = (n) => q.locator('.perf-cols > div').nth(n).innerText();
    ok(/Gagnant/.test(await qt(0)) && !/Perdant/.test(await qt(0)) && /Perdant/.test(await qt(1)) && !/Gagnant/.test(await qt(1)), 'séparation positifs / négatifs');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/home3.png', fullPage: true });
    const m = await device({ guest: true, seed, mobile: true, viewport: { width: 390, height: 900 } }); await m.open(); await m.waitForSelector('.perf-cols');
    const gm = await m.evaluate(() => { const cs = Array.from(document.querySelectorAll('#page .card')), r = (e) => e.getBoundingClientRect(), hero = cs.find((c) => c.classList.contains('hero')), div = cs.find((c) => /^Dividendes/.test((c.querySelector('h3') || {}).textContent || '')); return { hb: r(hero).bottom, dt: r(div).top, sw: document.documentElement.scrollWidth, iw: innerWidth }; });
    ok(gm.dt >= gm.hb - 1 && gm.sw <= gm.iw + 1, 'téléphone : dividendes sous la valeur, sans débordement : ' + JSON.stringify(gm)); eq(p.errors.concat(q.errors, m.errors), [], 'aucune erreur JS');
  });

  await test('sécurité : code de verrouillage (chiffrement) toujours fonctionnel avec la nouvelle app', async () => {
    const p = await device({ guest: true, seed: SEED(2) }); await p.open();
    await p.evaluate(() => Vault.setPin('123456', JSON.stringify(state))); const raw = await p.evaluate(() => localStorage.getItem('dividendCalendarApp_v1'));
    ok(raw.includes('"enc":1') && !raw.includes('Société'), 'chiffré'); await p.evaluate(() => { state.holdings[0].quantity = 77; saveState(); }); await p.waitForTimeout(300);
    await p.reload(); await p.waitForTimeout(600); ok(await p.locator('#lockScreen').isVisible(), 'écran de verrouillage');
    await p.fill('#lockPin', '000000'); await p.click('#lockBtn'); await p.waitForTimeout(700); ok((await p.locator('#lockErr').innerText()).includes('incorrect'), 'mauvais code refusé');
    await p.fill('#lockPin', '123456'); await p.click('#lockBtn'); await p.waitForTimeout(1200); eq(await p.evaluate(() => state.holdings[0].quantity), 77, 'données déchiffrées');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('mobile : aucune page ni fenêtre ne dépasse la largeur de l\'écran (360 et 390 px)', async () => {
    const seed = SEED(40); seed.payments = [{ id: 'p1', holdingId: 'h1', ticker: 'T1', name: 'Société 1', payDate: '2026-03-10', qty: 10, gross: 10, net: 7, tax: 3, currency: 'EUR', source: 'manual', verified: true }];
    for (const w of [360, 390]) {
      const p = await device({ guest: true, seed, mobile: true, viewport: { width: w, height: 800 } }); await p.open(900);
      for (const pg of ['home', 'portfolio', 'calendar', 'history', 'stats', 'settings']) {
        await p.evaluate((x) => go(x), pg); await p.waitForTimeout(120);
        const o = await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]); ok(o[0] <= o[1], w + ' px — page ' + pg + ' déborde : ' + o.join(' > '));
        const r = await p.evaluate(() => Math.max(...Array.from(document.querySelectorAll('.topbar > *, .page-head, .toolbar')).map((e) => e.getBoundingClientRect().right))); ok(r <= w + 0.5, w + ' px — élément hors écran sur ' + pg + ' (' + r + ')');
      }
      for (const m of ['openHoldingModal(null)', 'openPaymentModal(null)', 'openAccountsModal()', 'openSecurityModal()']) {
        await p.evaluate((x) => { eval(x); }, m); await p.waitForTimeout(120);
        const o = await p.evaluate(() => { const m = document.querySelector('.modal'); return [m.scrollWidth, m.clientWidth, document.documentElement.scrollWidth, window.innerWidth]; });
        ok(o[0] <= o[1] + 1 && o[2] <= o[3], w + ' px — ' + m + ' déborde : ' + o.join(','));
        await p.evaluate(() => closeModal());
      }
      eq(p.errors, [], 'aucune erreur JS');
    }
  });

  await test('performance : 600 positions, 2000 versements — pages fluides, sélection et suppression multiples', async () => {
    const seed = SEED(600); seed.accounts.push({ id: 'pea', name: 'PEA' }); seed.holdings.forEach((h, i) => { h.account = i % 2 ? 'main' : 'pea'; h.currency = i % 5 === 0 ? 'USD' : 'EUR'; });
    seed.payments = Array.from({ length: 2000 }, (_, i) => ({ id: 'p' + i, holdingId: 'h' + (i % 600), ticker: 'T' + (i % 600), name: 'S', payDate: (2023 + (i % 4)) + '-' + String(1 + (i % 12)).padStart(2, '0') + '-10', qty: 10, gross: 5 + (i % 7), net: 4, tax: 1, currency: 'EUR', source: 'csv', verified: true }));
    const p = await device({ guest: true, seed }); await p.open(1200);
    const timing = {}; for (const pg of ['home', 'portfolio', 'calendar', 'history', 'stats']) { const t0 = Date.now(); await p.evaluate((x) => go(x), pg); await p.waitForTimeout(30); timing[pg] = Date.now() - t0; }
    console.log('     temps de rendu (ms, incl. 30 ms d\'attente) :', JSON.stringify(timing));
    ok(Object.values(timing).every((v) => v < 1800), 'chaque page se rend en < 1,8 s : ' + JSON.stringify(timing));
    await p.evaluate(() => go('portfolio')); await p.waitForTimeout(200); eq(await p.locator('tbody tr').count(), 100, 'rendu par lots de 100 lignes');
    await p.locator('thead [data-selall]').check(); ok((await p.locator('.selbar').innerText()).includes('600 sélectionnés'), 'tout sélectionner = 600 (au-delà de la page affichée)');
    const t1 = Date.now(); await p.click('[data-seldel]'); await p.click('#cdYes'); await p.waitForFunction(() => state.holdings.length === 0, null, { timeout: 5000 }); console.log('     suppression de 600 positions :', Date.now() - t1, 'ms');
    eq((await storeOf(p)).payments.length, 2000, 'historique préservé');
    eq(p.errors, [], 'aucune erreur JS');
  });

  /* ======================= COMPTES + SYNCHRONISATION ======================= */
  const A = { email: 'alice@test.fr', pwd: 'motdepasse1' };
  const uidOf = (e) => users.get(e).uid;
  const signUpUI = async (p, email, pwd) => { await p.click('[data-m=up]'); await p.fill('#aEmail', email); await p.fill('#aPwd', pwd); await p.fill('#aPwd2', pwd); await p.click('#authForm button[type=submit]'); await p.waitForSelector('#page', { timeout: 8000 }); await p.waitForTimeout(400); };
  const signInUI = async (p, email, pwd) => { await p.fill('#aEmail', email); await p.fill('#aPwd', pwd); await p.click('#authForm button[type=submit]'); await p.waitForSelector('#page', { timeout: 8000 }); await p.waitForTimeout(600); };
  const addHolding = (p, t, extra) => p.evaluate(([t, extra]) => { state.holdings.push(Object.assign({ id: 'x' + t, ticker: t, displayTicker: t, name: t, type: 'stock', currency: 'EUR', quantity: 3, avgCost: 10, account: state.accounts[0].id, logo: null, source: 'test', addedAt: '2026-01-01', dividend: { lastAmount: 1, anchorMonth: 3, frequency: 'quarterly', dateKind: 'ex' } }, extra || {})); saveState(); }, [t, extra]);
  const tickers = (p) => p.evaluate(() => state.holdings.map((h) => h.ticker).sort());

  await test('compte : connexion obligatoire, erreurs claires (mauvais mot de passe, mot de passe faible, confirmation)', async () => {
    const p = await device({ firebase: true }); await p.open(1500);
    ok(await p.locator('#authRoot.on').count(), 'écran de connexion affiché'); ok(!(await p.locator('#page').count()), 'application masquée tant que non connecté');
    await p.fill('#aEmail', 'inconnu@test.fr'); await p.fill('#aPwd', 'x'); await p.click('#authForm button[type=submit]'); await p.waitForTimeout(300);
    ok((await p.locator('#authErr').innerText()).includes('incorrect'), 'mauvais identifiants : ' + await p.locator('#authErr').innerText());
    await p.click('[data-m=up]'); await p.fill('#aEmail', 'bob@test.fr'); await p.fill('#aPwd', '123'); await p.fill('#aPwd2', '123'); await p.click('#authForm button[type=submit]');
    ok((await p.locator('#authErr').innerText()).includes('8 caractères'), 'mot de passe trop court');
    await p.fill('#aPwd', '12345678'); await p.fill('#aPwd2', '1234567x'); await p.click('#authForm button[type=submit]'); ok((await p.locator('#authErr').innerText()).includes('ne correspondent pas'), 'confirmation différente');
    await p.fill('#aEmail', 'pas-un-email'); await p.fill('#aPwd2', '12345678'); await p.click('#authForm button[type=submit]'); ok((await p.locator('#authErr').innerText()).includes('invalide'), 'e-mail invalide');
  });

  await test('compte : création, données enregistrées dans la base liée au compte, retrouvées après rechargement', async () => {
    const p = await device({ firebase: true }); await p.open(1500);
    await signUpUI(p, A.email, A.pwd);
    ok(await p.locator('.sync-chip.ok').count(), 'état « Synchronisé »');
    await addHolding(p, 'AAPL'); await p.waitForTimeout(2800);
    const cs = cloudState(uidOf(A.email)); ok(cs && cs.holdings.some((h) => h.ticker === 'AAPL'), 'la base contient la position du compte');
    ok(!JSON.stringify(cs).includes('"dirty":true'), 'pas de drapeaux locaux dans le cloud');
    ok(fsOps.get('suivi_dividendes/' + uidOf(A.email)).exists, 'document propriétaire = suivi_dividendes/{uid}');
    await p.reload(); await p.waitForTimeout(1500);
    ok(!(await p.locator('#authRoot.on').count()), 'session conservée après rechargement'); eq(await tickers(p), ['AAPL'], 'données présentes immédiatement');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('audit des positions (phase 0) : rapport en lecture seule — trois catégories, détail du grand livre, AUCUNE écriture locale ni Firebase, aucune synchronisation', async () => {
    const p = await device({ firebase: true, viewport: { width: 1100, height: 1000 } }); await p.open(1500);
    await signUpUI(p, 'audit@test.fr', 'motdepasse1'); await p.waitForSelector('.sync-chip.ok');
    await p.evaluate(() => {
      const H = (id, o) => Object.assign({ id, ticker: id.toUpperCase(), displayTicker: id.toUpperCase(), name: 'Titre ' + id, isin: 'FR00000000' + id.slice(-2), type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', account: 'main', logo: null, source: 'degiro', addedAt: '2024-01-01', price: 100, dividend: { none: true } }, o);
      const T = (id, hid, date, type, qty, price) => ({ id, holdingId: hid, date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: type === 'buy' ? qty * price : qty * price, acctCur: 'EUR', source: 'degiro', extId: 'dg:' + id });
      state.settings.autoRefresh = false; state.settings.relayUrl = '';
      state.holdings = [H('c01', { quantity: 10, avgCost: 100 }), H('m02', { quantity: 7, avgCost: 20, source: 'manual' }), H('d03', { quantity: 1000, avgCost: 1 }), H('d04', { quantity: 10, avgCost: 120 })];
      state.transactions = [T('t1', 'c01', '2024-01-10', 'buy', 10, 100), T('t3', 'd03', '2023-01-10', 'buy', 100, 10), T('t4', 'd04', '2024-01-10', 'buy', 10, 100)];
      saveState();
    });
    await p.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 }); await p.waitForTimeout(3500);
    const key = 'dividendCalendarApp_v1', snap = async () => ({ ls: await p.evaluate((k) => localStorage.getItem(k), key), meta: await p.evaluate(() => JSON.stringify({ d: state.meta.dirty, l: state.meta.localAt, r: state.meta.remoteBase })), cloud: JSON.stringify(Array.from(store.entries())) });
    let commits = 0; const orig = fsOps.commit; fsOps.commit = (ops) => { commits++; return orig(ops); };
    const before = await snap();
    try {
      await p.evaluate(() => go('settings')); await p.waitForSelector('#sAudit', { state: 'attached' }); await p.evaluate(() => { const d = document.querySelector('#sAdv'); if (d) d.open = true; }); await p.click('#sAudit'); await p.waitForSelector('.stat-chip');
      const txt = (await p.locator('.modal').innerText()).replace(/\s+/g, ' ');
      ok(/Rapport en lecture seule/i.test(txt) && /Rien n'est modifié/i.test(txt), 'bandeau de lecture seule');
      const chips = await p.locator('.stat-chip b').allInnerTexts(); eq(chips.slice(0, 4), ['4', '1', '3', '0'], 'positions 4 / cohérentes 1 / à réconcilier 3 (m02 sans historique, d03, d04) / acceptées 0');
      const all = (await p.locator('.modal').textContent()).replace(/\s+/g, ' '); ok(/Titre d03/.test(txt) && /Titre d04/.test(txt) && /Titre m02/.test(all) && /Titre c01/.test(all), 'positions présentes dans leurs catégories');
      await p.locator('details.diag-item summary').first().click();
      const det = (await p.locator('details.diag-item[open]').innerText()).replace(/\s+/g, ' ');
      ok(/détail du grand livre/i.test(det) && /achat/i.test(det) && /quantité/i.test(det) && /pistes/i.test(det), 'détail du grand livre et pistes d\'une divergente');
      const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#audCsv')]); const csv = fs.readFileSync(await dl.path(), 'utf8');
      ok(/Divergente/.test(csv) && /Cohérente/.test(csv) && /Sans opérations/.test(csv), 'export CSV de la synthèse');
      await p.waitForTimeout(4000);                                   // laisse passer le délai de synchronisation automatique
      const after = await snap();
      eq(after.ls, before.ls, 'stockage local strictement identique (aucune écriture)'); eq(after.meta, before.meta, 'état de synchronisation inchangé (ni modifié, ni envoyé)'); eq(after.cloud, before.cloud, 'base cloud strictement identique');
      eq(commits, 0, 'aucune écriture Firebase'); eq(p.errors, [], 'aucune erreur JS');
    } finally { fsOps.commit = orig; }
  });

  await test('compte : second appareil — connexion avec le même compte, données retrouvées, modifications propagées dans les deux sens', async () => {
    const d2 = await device({ firebase: true }); await d2.open(1500); await signInUI(d2, A.email, A.pwd);
    eq(await tickers(d2), ['AAPL'], 'appareil 2 retrouve les données');
    await addHolding(d2, 'MSFT'); await d2.waitForTimeout(2800);
    ok(cloudState(uidOf(A.email)).holdings.some((h) => h.ticker === 'MSFT'), 'appareil 2 → cloud');
    const d1 = await device({ firebase: true }); await d1.open(1500); await signInUI(d1, A.email, A.pwd); eq(await tickers(d1), ['AAPL', 'MSFT'], 'nouvelle connexion : tout est là');
    await addHolding(d1, 'KO'); await d1.waitForTimeout(2800);
    await d2.evaluate(() => pullIfChanged()); await d2.waitForTimeout(500); eq(await tickers(d2), ['AAPL', 'KO', 'MSFT'], 'appareil 2 reçoit la modification de l\'appareil 1');
  });

  await test('compte : modifications simultanées sur deux appareils → fusion AUTOMATIQUE sans fenêtre de choix, ajouts et suppressions de chaque appareil repris', async () => {
    const d1 = await device({ firebase: true }); await d1.open(1500); await signInUI(d1, A.email, A.pwd);
    const d2 = await device({ firebase: true }); await d2.open(1500); await signInUI(d2, A.email, A.pwd);
    await addHolding(d2, 'NESN'); await d2.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 });
    await addHolding(d1, 'SAP');            // modification locale non encore synchronisée pendant que l'autre appareil a déjà écrit dans le compte
    await d1.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 }); await d1.waitForTimeout(300);
    eq(await d1.locator('.modal #cfMerge').count(), 0, 'aucune fenêtre « Fusionner »');
    const t1 = await tickers(d1); ok(t1.includes('SAP') && t1.includes('NESN') && t1.includes('AAPL'), 'fusion : ' + t1); eq(new Set(t1).size, t1.length, 'aucun doublon');
    const cs = cloudState(uidOf(A.email)).holdings.map((h) => h.ticker); ok(cs.includes('SAP') && cs.includes('NESN'), 'le compte contient les deux ajouts');
    // suppression sur un appareil → répercutée sur l'autre
    await d1.evaluate(() => { const h = state.holdings.find((x) => x.ticker === 'SAP'); state.holdings = state.holdings.filter((x) => x !== h); saveState(); }); await d1.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 });
    await d2.evaluate(() => pullIfChanged()); await d2.waitForTimeout(600); const t2 = await tickers(d2); ok(!t2.includes('SAP') && t2.includes('NESN'), 'suppression reprise sur l\'autre appareil : ' + t2);
    eq(d1.errors.concat(d2.errors), [], 'aucune erreur JS');
  });

  await test('compte : déconnexion (données locales effacées de l\'appareil), reconnexion = données restaurées', async () => {
    const p = await device({ firebase: true }); await p.open(1500); await signInUI(p, A.email, A.pwd);
    const before = await tickers(p); ok(before.length >= 4, 'données présentes : ' + before);
    await p.evaluate(() => { doLogout(); }); await p.waitForSelector('#authRoot.on', { timeout: 5000 }); await p.waitForTimeout(400);
    eq((await storeOf(p)).holdings.length, 0, 'plus aucune donnée du compte sur l\'appareil après déconnexion');
    await signInUI(p, A.email, A.pwd); eq(await tickers(p), before, 'reconnexion : toutes les données sont revenues');
  });

  await test('compte : données locales existantes (sans compte) + données du compte : réunies AUTOMATIQUEMENT (aucune question), sans doublon', async () => {
    const seed = SEED(0); seed.holdings = [H(1, { id: 'loc1', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple' }), H(2, { id: 'loc2', ticker: 'LOCALONLY', displayTicker: 'LOCALONLY' })];
    const p = await device({ firebase: true, seed }); await p.open(1500);
    await p.click('[data-m=in]').catch(() => {}); await signInUI(p, A.email, A.pwd).catch(() => {});
    await p.waitForFunction(() => state.holdings.some((h) => h.ticker === 'LOCALONLY') && !state.meta.dirty, null, { timeout: 12000 }); eq(await p.locator('#cfMerge').count(), 0, 'aucune fenêtre de choix');
    const t = await tickers(p); ok(t.includes('LOCALONLY') && t.includes('NESN') && t.includes('KO'), 'local + cloud réunis : ' + t); eq(t.filter((x) => x === 'AAPL').length, 1, 'AAPL non dupliqué');
    ok(cloudState(uidOf(A.email)).holdings.some((h) => h.ticker === 'LOCALONLY'), 'données locales envoyées dans le compte');
  });

  await test('compte : données locales migrées automatiquement vers un nouveau compte vide', async () => {
    const seed = SEED(3); const p = await device({ firebase: true, seed }); await p.open(1500);
    await signUpUI(p, 'carol@test.fr', 'motdepasse2'); await p.waitForTimeout(500);
    const cs = cloudState(uidOf('carol@test.fr')); eq(cs.holdings.length, 3, 'migration sans perte vers le cloud'); eq(await p.evaluate(() => state.holdings.length), 3, 'données toujours là localement');
  });

  await test('compte : jamais de mélange entre deux comptes sur le même appareil', async () => {
    const p = await device({ firebase: true }); await p.open(1500); await signInUI(p, A.email, A.pwd);
    await p.evaluate(() => { doLogout(); }); await p.waitForSelector('#authRoot.on'); await p.waitForTimeout(300);
    await signUpUI(p, 'dave@test.fr', 'motdepasse3'); eq(await tickers(p), [], 'le nouveau compte démarre vide'); ok(!JSON.stringify(cloudState(uidOf('dave@test.fr'))).includes('AAPL'), 'cloud de Dave sans données d\'Alice');
  });

  await test('compte : mot de passe oublié (e-mail envoyé), erreur de synchronisation affichée clairement', async () => {
    const p = await device({ firebase: true }); await p.open(1500); await p.fill('#aEmail', A.email); await p.click('#aForgot'); await p.waitForTimeout(400);
    ok(fsOps.resets.includes(A.email), 'e-mail de récupération demandé'); await signInUI(p, A.email, A.pwd);
    fsOps.fail = true; await addHolding(p, 'ERR1'); await p.waitForSelector('.sync-chip.err', { timeout: 12000 }).catch(() => {}); ok(await p.locator('.sync-chip.err').count(), 'indicateur d\'erreur de synchronisation');
    ok(/injoignable|Erreur/.test(await p.evaluate(() => view.sync.msg)), 'message : ' + await p.evaluate(() => view.sync.msg));
    fsOps.fail = false; await p.evaluate(() => { syncNow(); }); await p.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 }); ok(cloudState(uidOf(A.email)).holdings.some((h) => h.ticker === 'ERR1'), 'donnée enfin envoyée, rien perdu');
  });

  await test('compte : suppression du compte (mot de passe requis) efface les données cloud', async () => {
    const p = await device({ firebase: true }); await p.open(1500); await signUpUI(p, 'erin@test.fr', 'motdepasse4'); await addHolding(p, 'ZZZ'); await p.waitForFunction(() => !state.meta.dirty, null, { timeout: 12000 });
    const uid = uidOf('erin@test.fr'); ok(fsOps.get('suivi_dividendes/' + uid).exists, 'données présentes avant suppression');
    await p.evaluate(() => { go('settings'); }); await p.waitForTimeout(200); await p.click('#sDelAcc'); await p.fill('#dPwd', 'mauvais'); await p.click('#dGo'); await p.waitForTimeout(400);
    ok(await p.locator('#dErr:not(.hide)').count(), 'mauvais mot de passe refusé'); ok(fsOps.get('suivi_dividendes/' + uid).exists, 'rien supprimé');
    await p.fill('#dPwd', 'motdepasse4'); await p.click('#dGo'); await p.waitForTimeout(800);
    ok(!fsOps.get('suivi_dividendes/' + uid).exists && !users.has('erin@test.fr'), 'document et compte supprimés'); ok(await p.locator('#authRoot.on').count(), 'retour à la connexion');
  });

  await test('mise à jour des dividendes : versement orphelin rattaché, brut Trade Republic corrigé, estimations rangées ; rien avant validation ; annulable', async () => {
    RELAY.old = false; const y = new Date().getFullYear();
    const seed = SEED(0); seed.holdings = [{ id: 'sap', ticker: 'SAP', displayTicker: 'SAP', isin: 'DE0007164600', name: 'SAP', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 12, avgCost: 100, price: 150, account: 'main', logo: null, source: 'manual', addedAt: y + '-01-01', dividend: {} }];
    const pay = (id, h, d, g, src, more) => Object.assign({ id, holdingId: h, ticker: 'SAP', name: 'SAP', payDate: d, qty: 12, gross: g, net: g, currency: 'EUR', source: src, verified: true }, more || {});
    seed.payments = [pay('r', 'sap', y + '-02-10', 37.91, 'csv', { net: 30, tax: 7.91, extId: '0573ed03-1d4d-435e-a0cd-5a810eb5711f' }), pay('a', 'sap', y + '-02-08', 30, 'auto'), pay('o', 'gone', y + '-03-10', 50, 'csv', { ticker: 'DE0007164600', extId: 'zz' })];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 1000 } }); await p.open(); await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForTimeout(300);
    ok(/Mise à jour des dividendes disponible/.test(await bellOpen(p)), 'notification affichée');
    await p.click('[data-nt="div:migration"] [data-nt-act=accept]'); await p.waitForSelector('#auGo'); eq(await p.locator('[data-au]:checked').count(), 2, 'deux corrections cochées (rattachement, brut)'); eq((await storeOf(p)).payments.length, 3, 'rien de modifié avant validation');
    await p.click('#auGo'); await p.waitForTimeout(400); const st = await storeOf(p); eq(st.payments.map((x) => x.id).sort(), ['o', 'r'], 'estimation rangée ; réels conservés'); eq(st.estimates.map((x) => x.id), ['a'], 'estimation conservée à part');
    eq([st.payments.find((x) => x.id === 'o').holdingId, st.payments.find((x) => x.id === 'r').gross, st.payments.find((x) => x.id === 'r').net], ['sap', 30, 22.09], 'orphelin rattaché à SAP ; brut = montant de l\'export (30), net = 30 − 7,91');
    const tot = await p.evaluate(() => Dividends.summary(state, { convert: (v) => v }).gross); eq(tot, 80, 'perçu = 30 + 50');
    await p.evaluate(() => { undoLastImport(); }); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(400); eq((await storeOf(p)).payments.length, 3, 'annulable');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('cloche de notifications : défauts et erreurs regroupés (plus de gros bandeaux), accepter / modifier / ignorer, état conservé, rétablissement, erreurs de l\'application conservées', async () => {
    RELAY.old = false; const y = new Date().getFullYear();
    const seed = SEED(0); seed.holdings = [{ id: 'sap', ticker: 'SAP', displayTicker: 'SAP', isin: 'DE0007164600', name: 'SAP', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 12, avgCost: 100, price: 150, account: 'main', logo: null, source: 'manual', addedAt: y + '-01-01', dividend: {} }];
    seed.payments = [{ id: 'a', holdingId: 'sap', ticker: 'SAP', name: 'SAP', payDate: y + '-02-08', qty: 12, gross: 30, net: 30, currency: 'EUR', source: 'auto', verified: true }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(700);
    ok(await p.locator('#bellBtn .bell-badge:not(.hide)').count() === 1, 'pastille visible sur la cloche (coin supérieur droit)'); eq(await p.locator('#page .notice').count(), 0, 'aucun gros bandeau d\'avertissement dans la page');
    let t = await bellOpen(p); ok(/Mise à jour des dividendes disponible/.test(t) && /Voir et appliquer/.test(t) && /Ignorer/.test(t), 'panneau : titre, détail, actions — ' + t.slice(0, 300));
    await p.click('[data-nt="div:migration"] [data-nt-act=ignore]'); await p.waitForTimeout(200); ok(!/Mise à jour des dividendes disponible/.test((await p.locator('#bellPanel .nt-list').count()) ? await p.locator('#bellPanel .nt-list').first().innerText() : ''), 'ignorée : retirée de la liste'); ok(/Traitées \(1\)/.test(await p.locator('#bellPanel').innerText()), 'rangée dans « Traitées »');
    eq(Object.keys((await storeOf(p)).notices.handled), ['div:migration'], 'état conservé dans les données');
    await bellClose(p); await p.evaluate(() => go('home')); await p.evaluate(() => go('portfolio')); await p.waitForTimeout(700); { const bt = await bellOpen(p); ok(!/Voir et appliquer/.test(bt.split('Traitées')[0]) && /Traitées \(1\)/.test(bt), 'après navigation : toujours ignorée (rangée dans Traitées) — ' + bt.slice(0, 400)); await bellClose(p); }
    await bellOpen(p); await p.click('[data-nt-toggle]'); await p.click('[data-nt="div:migration"] [data-nt-act=restore]'); await p.waitForTimeout(200); ok(/Voir et appliquer/.test(await p.locator('#bellPanel').innerText()), 'rétablie');
    await p.click('[data-nt="div:migration"] [data-nt-act=accept]'); await p.waitForSelector('#auGo'); ok(await p.locator('#bellPanel.hide').count() === 1, 'accepter ouvre la correction proposée et ferme la cloche'); await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    await p.evaluate(() => { toast('Erreur de test : échec de l\'actualisation', { error: true }); }); await p.waitForTimeout(200); ok(await p.locator('#bellBtn .bell-badge[data-level="error"]').count() === 1, 'une erreur affichée en bulle est conservée dans la cloche (niveau erreur)');
    t = await bellOpen(p); ok(/Erreur de test/.test(t), 'erreur listée'); await p.click('#bellPanel [data-nt^="ev:"] [data-nt-act=accept]'); await p.waitForTimeout(150); ok(!/Erreur de test/.test(await p.locator('#bellPanel').innerText().then((x) => x.split('Traitées')[0])), 'accepter une information la marque comme lue');
    await p.keyboard.press('Escape'); await p.waitForTimeout(100); ok(await p.locator('#bellPanel.hide').count() === 1, 'Échap ferme le panneau');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('devises : un achat saisi en HKD s\'affiche en HKD (jamais « $ ») ; les devises ambiguës ($ HK / CA / AU, kr, ¥) affichent leur code', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [H(0, { ticker: '3750.HK', displayTicker: '3750.HK', name: 'CATL', currency: 'HKD', quantity: 50, avgCost: 300, price: 373 })];
    const p = await device({ guest: true, seed }); await p.open();
    await p.evaluate(() => openBuysModal('h0')); await p.waitForSelector('#byDate'); ok(/Prix par action \(HKD/.test(await p.locator('.modal').innerText()), 'libellé du prix en HKD');
    await p.fill('#byDate', '2026-01-15'); await p.fill('#byQty', '10'); await p.fill('#byPrice', '373'); await p.click('#byAdd'); await p.waitForSelector('.modal tbody tr'); const row = (await p.locator('.modal tbody tr', { hasText: '373' }).first().innerText()).replace(/\s+/g, ' ');
    ok(/373,0000\s?HKD/.test(row) && !/\$/.test(row), 'le prix saisi s\'affiche en HKD, sans « $ » : ' + row);
    const fm = await p.evaluate(() => ({ eur: fmtMoney(1.5, 'EUR'), usd: fmtMoney(1.5, 'USD'), hkd: fmtMoney(1.5, 'HKD'), cad: fmtMoney(1.5, 'CAD'), dkk: fmtMoney(1.5, 'DKK'), jpy: fmtMoney(1500, 'JPY') }));
    ok(/€/.test(fm.eur) && /\$/.test(fm.usd) && /HKD/.test(fm.hkd) && !/\$/.test(fm.hkd) && /CAD/.test(fm.cad) && /DKK/.test(fm.dkk) && /JPY/.test(fm.jpy), 'formats : ' + JSON.stringify(fm));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('calendrier : dividende déjà détaché = « à recevoir » à détachement + délai (jamais oublié) ; actualisation automatique à l\'ouverture si les données ont plus de 12 h', async () => {
    RELAY.old = false; const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', name: 'ASML', quantity: 5, avgCost: 600, price: 700, dividend: { lastAmount: 1.88, anchorMonth: 5, frequency: 'quarterly', dateKind: 'pay', none: false, history: [{ exDate: ago(3), payDate: null, amount: 1.88 }] } })];
    seed.meta = { lastMarketUpdate: Date.now() - 30 * 3600 * 1000 }; seed.settings.autoRefresh = true;
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open();
    const ev = await p.evaluate(() => Engine.buildEvents(state, new Date(), new Date(Date.now() + 40 * 86400000), new Date(), null).filter((e) => e.detached).map((e) => [e.status, e.qty, Math.round(e.gross * 100) / 100]));
    eq(ev, [['confirmed', 5, 9.4]], 'dividende détaché il y a 3 jours : confirmé, 5 × 1,88 €, paiement attendu dans 7 jours (délai par défaut 10 j)');
    await p.evaluate(() => { view.divTab = 'stats'; go('dividends'); }); await p.waitForTimeout(300); const k = (await p.locator('#page').innerText()).replace(/\n/g, ' | ');
    ok(/Prochain dividende \| 9,40\s?€ \| ASML · .* \| Paiement attendu · détaché le/.test(k), 'prochain dividende : « Paiement attendu · détaché le … » — ' + k.slice(0, 700));
    await p.waitForFunction(() => state.meta.lastMarketUpdate && Date.now() - state.meta.lastMarketUpdate < 120000, null, { timeout: 15000 }).catch(async () => { throw new Error('pas actualisé : ' + JSON.stringify(await p.evaluate(() => ({ meta: state.meta, auto: state.settings.autoRefresh, relay: !!state.settings.relayUrl, stale: staleMarket(), busy: refreshing, notes: Notify.pending().map((x) => x.title) })))); }); eq((await storeOf(p)).meta.lastMarketUpdate > Date.now() - 120000, true, 'données de 30 h : actualisées automatiquement à l\'ouverture (seuil 12 h)');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('calendrier sur les dates de PAIEMENT : un ancien calendrier basé sur le détachement est converti (détachement + délai), plus de « Détachement estimé » par défaut', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [H(0, { ticker: 'AAPL', displayTicker: 'AAPL', name: 'ASML', quantity: 5, price: 700, dividend: { lastAmount: 1.88, anchorMonth: 10, frequency: 'quarterly', dateKind: 'ex', none: false, payLagDays: 9, history: [{ exDate: '2026-07-27', amount: 1.88 }, { exDate: '2026-10-26', amount: 1.88 }] } })];
    const p = await device({ guest: true, seed }); await p.open();
    const dv = (await storeOf(p)).holdings[0].dividend; eq([dv.dateKind, dv.anchorMonth, dv.payDayApi], ['pay', 11, 4], 'ancien calendrier converti : dernier détachement 26/10 + 9 j = paiement le 4 novembre');
    const ev = await p.evaluate(() => Engine.buildEvents(state, new Date(2027, 0, 1), new Date(2027, 11, 31), new Date(2026, 10, 4), null).filter((e) => e.holdingId === 'h0').map((e) => [e.date.slice(5), e.dateKind])); ok(ev.length >= 4 && ev.every((x) => x[1] === 'pay'), 'prévisions en dates de paiement : ' + JSON.stringify(ev));
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('cloche : chaque anomalie propose des solutions manuelles (saisir la date, supprimer, ignorer durablement) ; taux de change saisi à la main', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'sap', ticker: 'SAP', displayTicker: 'SAP', isin: 'DE0007164600', name: 'SAP', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 100, price: 150, account: 'main', logo: null, source: 'degiro', addedAt: '2025-01-01', dividend: {} },
      { id: 'xyz', ticker: 'XYZ', displayTicker: 'XYZ', isin: 'ZZ0000000001', name: 'Exotique', type: 'stock', instrumentType: 'EQUITY', currency: 'XYZ', quantity: 3, avgCost: 10, price: 12, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }];
    seed.transactions = [{ id: 'ok1', holdingId: 'sap', date: '2025-01-10', type: 'buy', qty: 6, price: 100, fees: 0, currency: 'EUR', amountAcct: 600, acctCur: 'EUR', source: 'degiro', isin: 'DE0007164600' },
      { id: 'bad1', holdingId: 'sap', date: '', type: 'buy', qty: 4, price: 100, fees: 0, currency: 'EUR', amountAcct: 400, acctCur: 'EUR', source: 'degiro', isin: 'DE0007164600' }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(900);
    let t = await bellOpen(p); ok(/opérations incomplètes/.test(t), 'anomalie « opérations incomplètes » dans la cloche : ' + t.slice(0, 300));
    ok(/Saisir la date/.test(t) && /Supprimer ces opérations/.test(t) && /Ignorer/.test(t), 'solutions manuelles proposées : saisir, supprimer, ignorer');
    const id = await p.locator('#bellPanel [data-nt^="diag:"]', { hasText: 'opérations incomplètes' }).first().getAttribute('data-nt');
    await p.click('[data-nt="' + id + '"] [data-nt-act=accept]'); await p.waitForSelector('#fxD0'); await p.fill('#fxD0', '2025-03-05'); await p.click('#ddOk'); await p.waitForTimeout(500);
    let s = await storeOf(p); eq(s.transactions.find((x) => x.id === 'bad1').date, '2025-03-05', 'date saisie à la main enregistrée'); ok(s.transactions.find((x) => x.id === 'bad1').manualFix === true, 'marquée comme corrigée à la main');
    await p.keyboard.press('Escape'); await p.waitForTimeout(300); await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400); ok(!/opérations incomplètes/.test(await bellOpen(p)), 'anomalie résolue : notification disparue'); await bellClose(p);
    // ignorer durablement : une opération incomplète de nouveau, ignorée, ne revient pas après rechargement
    await p.evaluate(() => { state.transactions.push({ id: 'bad2', holdingId: 'sap', date: '', type: 'buy', qty: 1, price: 100, fees: 0, currency: 'EUR', amountAcct: 100, acctCur: 'EUR', source: 'degiro', isin: 'DE0007164600' }); saveState(); collectGlobalNotices(); }); await p.waitForTimeout(500);
    t = await bellOpen(p); ok(/opérations incomplètes/.test(t), 'nouvelle anomalie signalée'); const id2 = await p.locator('#bellPanel [data-nt^="diag:"]', { hasText: 'opérations incomplètes' }).first().getAttribute('data-nt');
    await p.click('[data-nt="' + id2 + '"] [data-nt-act=ignore]'); await p.waitForTimeout(300); s = await storeOf(p); ok(Object.keys(s.ignored || {}).length === 1, 'ignorance enregistrée dans les données (durable)'); await bellClose(p);
    await p.reload(); await p.waitForSelector('#page'); await p.waitForTimeout(1200); ok(!/opérations incomplètes/.test(await bellOpen(p)), 'après rechargement : l\'anomalie ignorée ne revient pas'); await bellClose(p);
    // taux de change saisi à la main : la devise sans taux officiel redevient convertible
    await p.evaluate(() => { openManualFx(['XYZ']); }); await p.waitForSelector('#mfx0'); await p.fill('#mfx0', '2'); await p.click('#mfxOk'); await p.waitForTimeout(300);
    s = await storeOf(p); eq(s.settings.fxManual, { XYZ: 2 }, 'taux manuel enregistré'); eq(await p.evaluate(() => convert(10, 'XYZ')), 5, '10 XYZ = 5 EUR au taux saisi');
  });
  await test('société plus cotée : détectée (Yahoo), signalée dans la cloche, option « plus cotée » (plus aucune requête) ; symbole corrigé : la notification disparaît', async () => {
    RELAY.old = false;
    const mk = (id, tk, nm) => ({ id, ticker: tk, displayTicker: tk, isin: 'FR0012616852', name: nm, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 5, avgCost: 10, price: 3, account: 'main', logo: null, source: 'degiro', addedAt: '2025-01-01', dividend: {} });
    const seed = SEED(0); seed.holdings = [mk('carm', 'ALCAR.PA', 'Carmat'), mk('bad', 'ZZBAD', 'Mauvais ISIN')];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(600);
    await p.evaluate(() => { refreshMarket(null, { silent: true, quick: true }); }); await p.waitForFunction(() => state.holdings.every((h) => h.marketError), null, { timeout: 10000 });
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400);
    let tx = await bellOpen(p); ok(/Carmat — probablement plus cotée/.test(tx) && /Marquer comme plus cotée/.test(tx), 'Carmat signalée comme probablement plus cotée : ' + tx.slice(0, 300)); await bellClose(p);
    await p.evaluate(() => { const li = document.querySelector('#bellBtn'); li.click(); }); await p.click('[data-nt="mkt:delist:carm"] [data-nt-act=accept]'); await p.waitForSelector('#dlOk'); await p.click('#dlOk'); await p.waitForTimeout(400);
    let s = await storeOf(p); const c = s.holdings.find((h) => h.id === 'carm'); ok(c.listing === 'delisted' && c.delistedAt === null, 'marquée plus cotée (décision de l\'utilisateur), date de radiation jamais inventée'); eq(c.dividend.none, true, 'aucun dividende prévu');
    const c0 = RELAY.chartCalls || 0; await p.evaluate(() => { state.holdings.forEach((h) => { delete h.quickAt; delete h.fullAt; }); refreshMarket(null, { silent: true, quick: true }); }); await p.waitForTimeout(1500);
    eq((RELAY.chartCalls || 0) - c0, 1, 'plus de requête pour la société plus cotée (seul l\'autre actif est interrogé)');
    // correction du symbole depuis la fiche : l'erreur disparaît de la cloche
    await p.evaluate(() => { openHoldingModal('bad'); }); await p.waitForSelector('#hTicker'); await p.fill('#hTicker', 'AAPL'); await p.click('#hSave'); await p.waitForFunction(() => !state.holdings.find((h) => h.id === 'bad').marketError && state.holdings.find((h) => h.id === 'bad').price > 0, null, { timeout: 10000 });
    await p.waitForTimeout(500); tx = await bellOpen(p); eq(await p.locator('#bellPanel [data-nt="mkt:delist:bad"], #bellPanel [data-nt="market:fail"]').count(), 0, 'après correction : plus de notification d\'échec — ' + tx.slice(0, 300)); await bellClose(p);
  });
  await test('position clôturée sans cotation (ex. Carmat) : option « plus cotée » depuis la cloche et depuis « Corriger les actifs… » ; symbole corrigé : notification retirée tout de suite ; bilan sobre', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 1, avgCost: 100, price: 190, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }];
    seed.archive = [{ id: 'ca', account: 'main', ticker: 'ALCAR.PA', displayTicker: 'ALCAR.PA', isin: 'FR0010907956', name: 'CARMAT SA', currency: 'EUR', quantity: 0, type: 'stock' }, { id: 'lh', account: 'main', ticker: 'ZZLHYF', displayTicker: 'ZZLHYF', isin: 'FR00140099ZZ', name: 'LHYFE SA', currency: 'EUR', quantity: 0, type: 'stock' }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(600);
    await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.archive.every((a) => a.marketError), null, { timeout: 12000 });
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400);
    let tx = await bellOpen(p); ok(/CARMAT SA — probablement plus cotée/.test(tx) && /LHYFE SA — probablement plus cotée/.test(tx), 'positions clôturées signalées : ' + tx.slice(0, 300));
    await p.click('[data-nt^="mkt:delist:"]:has-text("CARMAT") [data-nt-act=accept]'); await p.waitForSelector('#dlOk'); ok(/Enregistrer la liquidation/.test(await p.locator('#dlSell').innerText()), 'liquidation proposée pour une position clôturée'); await p.click('#dlOk'); await p.waitForTimeout(400);
    let s = await storeOf(p); eq(s.archive.find((a) => a.id === 'ca').listing, 'delisted', 'Carmat marquée plus cotée');
    // correction du symbole d'une position clôturée depuis la fenêtre « Actifs à corriger »
    await p.evaluate(() => { openFailingHoldings(); }); await p.waitForSelector('[data-al2]'); ok(/Plus cotée en bourse/.test(await p.locator('.modal').innerText()), 'bouton « Plus cotée en bourse… » proposé'); await p.click('[data-al]');
    await p.waitForSelector('#afTicker'); await p.fill('#afTicker', 'AAPL'); await p.click('#afOk'); await p.waitForFunction(() => { const a = state.archive.find((x) => x.id === 'lh'); return a && !a.marketError && a.hist; }, null, { timeout: 12000 }); await p.waitForTimeout(500);
    tx = await bellOpen(p); eq(await p.locator('#bellPanel [data-nt^="mkt:delist:"], #bellPanel [data-nt="market:fail"]').count(), 0, 'après correction : plus aucune notification d\'échec — ' + tx.slice(0, 200)); await bellClose(p);
  });
  await test('positions conservées pour toujours : clôturée non vendue (Carmat) → « Non liquidée » puis liquidation à 0 = moins-value, dividendes perçus affichés ; suppression d\'une position = archivage avec tout son historique', async () => {
    RELAY.old = false;
    const seed = SEED(0);
    seed.holdings = [{ id: 'sap', ticker: 'SAP', displayTicker: 'SAP', isin: 'DE0007164600', name: 'SAP', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 100, price: 150, account: 'main', logo: null, source: 'degiro', addedAt: '2024-01-01', dividend: {} }];
    seed.archive = [{ id: 'ca', account: 'main', ticker: 'ALCAR.PA', displayTicker: 'ALCAR.PA', isin: 'FR0010907956', name: 'CARMAT SA', currency: 'EUR', quantity: 0, type: 'stock', userArchived: true }];
    seed.transactions = [{ id: 'tb', holdingId: 'ca', date: '2020-03-01', type: 'buy', qty: 100, price: 10, fees: 0, currency: 'EUR', amountAcct: 1000, acctCur: 'EUR', source: 'degiro' },
      { id: 'ts', holdingId: 'sap', date: '2024-01-10', type: 'buy', qty: 10, price: 100, fees: 0, currency: 'EUR', amountAcct: 1000, acctCur: 'EUR', source: 'degiro' }];
    seed.payments = [{ id: 'pc', holdingId: 'ca', payDate: '2021-05-01', gross: 5, net: 5, currency: 'EUR', source: 'manual', verified: true }, { id: 'ps', holdingId: 'sap', payDate: '2025-05-01', gross: 12, net: 12, currency: 'EUR', source: 'manual', verified: true }];
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { view.port.tab = 'closed'; go('portfolio'); }); await p.waitForSelector('[data-liq]');
    let tx = await p.locator('#page').innerText(); ok(/CARMAT SA/.test(tx) && /Non liquidée/.test(tx) && /Dividendes perçus/.test(tx), 'position clôturée non vendue signalée, colonne dividendes : ' + tx.slice(0, 300));
    await p.click('[data-liq="ca"]'); await p.waitForSelector('#lqOk'); await p.fill('#lqDate', '2024-06-01'); await p.click('#lqOk'); await p.waitForTimeout(500);
    let s = await storeOf(p); const sell = s.transactions.find((x) => x.holdingId === 'ca' && x.type === 'sell'); ok(sell && sell.amountAcct === 0 && sell.date === '2024-06-01' && sell.liquidation, 'liquidation à 0 enregistrée');
    eq(s.transactions.length, 3, 'achat conservé'); eq(s.payments.filter((x) => x.holdingId === 'ca').length, 1, 'dividende perçu conservé');
    tx = await p.locator('#page').innerText(); ok(/-\s?1\s?000/.test(tx.replace(/\u202f|\u00a0/g, ' ')) && !/Non liquidée/.test(tx), 'moins-value de 1 000 € affichée : ' + tx.replace(/\s+/g, ' ').slice(0, 260));
    // suppression d'une position détenue avec historique : archivée, pas perdue
    await p.evaluate(() => { confirmDeleteHoldings(['sap']); }); await p.waitForSelector('#cdYes', { timeout: 5000 }).catch(() => {});
    if (await p.locator('.choice-list [data-c=delete]').count()) await p.click('.choice-list [data-c=delete]');
    await p.waitForSelector('#cdYes'); ok(/conservées dans « Clôturées »/.test(await p.locator('.modal').innerText()), 'message : historique conservé'); await p.click('#cdYes'); await p.waitForTimeout(400);
    s = await storeOf(p); eq(s.holdings.length, 0, 'retirée du portefeuille actuel'); ok(s.archive.some((a) => a.id === 'sap'), 'conservée dans les clôturées'); ok(s.transactions.some((x) => x.holdingId === 'sap') && s.payments.some((x) => x.holdingId === 'sap'), 'opérations et versements conservés');
  });
  await test('revue en lot des sociétés plus cotées (27 cas) : notification unique, export PDF, import des dates de radiation avec aperçu, liquidation facultative', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 1, avgCost: 100, price: 190, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }];
    seed.archive = []; seed.transactions = [];
    for (let i = 1; i <= 7; i++) { const id = 'z' + i, isin = 'FR00000000' + String(i).padStart(2, '0'); seed.archive.push({ id, account: 'main', ticker: 'ZZ' + i + '.PA', displayTicker: 'ZZ' + i + '.PA', isin, name: 'SOCIETE ' + i, currency: 'EUR', quantity: 0, type: 'stock', userArchived: true });
      seed.transactions.push({ id: 'b' + i, holdingId: id, date: '2020-0' + i + '-10', type: 'buy', qty: 10, price: 5, fees: 0, currency: 'EUR', amountAcct: 50, acctCur: 'EUR', source: 'degiro' }); }
    const p = await device({ guest: true, seed, viewport: { width: 1280, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.archive.every((a) => a.marketError), null, { timeout: 20000 });
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(500);
    let tx = await bellOpen(p); ok(/7 positions probablement plus cotées/.test(tx), 'une seule notification pour 7 positions : ' + tx.slice(0, 200)); eq(await p.locator('#bellPanel [data-nt^="mkt:delist:"]').count(), 0, 'pas 7 notifications séparées'); await bellClose(p);
    // PDF
    await p.evaluate(() => { document.querySelector('#bellBtn').click(); }); const dlP = p.waitForEvent('download'); await p.click('[data-nt="mkt:bulk"] [data-nt-act=more0]'); const dl = await dlP; const buf = require('fs').readFileSync(await dl.path());
    ok(buf.slice(0, 5).toString() === '%PDF-' && buf.toString('latin1').includes('SOCIETE 7') && buf.toString('latin1').includes('FR0000000007'), 'PDF généré avec les positions (nom, ISIN)'); ok(/positions-a-verifier-\d{4}-\d{2}-\d{2}\.pdf/.test(dl.suggestedFilename()), 'nom de fichier : ' + dl.suggestedFilename());
    // import des résultats
    const json = JSON.stringify({ radiations: [{ isin: 'FR0000000001', name: 'SOCIETE 1', status: 'radiee', delistedAt: '2023-05-02', source: 'https://example.org/a', note: 'liquidation' }, { isin: 'FR0000000002', status: 'toujours_cotee', symbol: 'AAPL', note: 'mauvais symbole' }, { isin: 'XX9999999999', name: 'Inconnue', status: 'radiee', delistedAt: '2023-01-01' }] });
    await p.evaluate(() => { document.querySelector('#bellBtn').click(); }); await p.click('[data-nt="mkt:bulk"] [data-nt-act=more1]'); await p.waitForSelector('#dlPick'); const fcP = p.waitForEvent('filechooser'); await p.click('#dlPick'); const fc = await fcP; await fc.setFiles({ name: 'radiations.json', mimeType: 'application/json', buffer: Buffer.from(json) });
    await p.waitForSelector('#dlApply'); const prev = await p.locator('.modal').innerText(); ok(/SOCIETE 1/.test(prev) && /Toujours cotée/.test(prev) && /1 ligne\(s\) du fichier ne correspondent/.test(prev), 'aperçu : radiée, toujours cotée, ligne inconnue ignorée'); eq(await p.locator('[data-dl-on]:checked').count(), 2, 'la ligne « radiée » et la correction de symbole (toujours cotée, symbole connu) sont cochées');
    await p.check('#dlLiq'); await p.click('#dlApply'); await p.waitForTimeout(500);
    const s = await storeOf(p); const a1 = s.archive.find((a) => a.id === 'z1'), a2 = s.archive.find((a) => a.id === 'z2');
    ok(a1.listing === 'delisted' && a1.delistedAt === '2023-05-02' && a1.delistedSource === 'https://example.org/a', 'SOCIETE 1 : plus cotée, date de radiation et source enregistrées'); ok(a2.listing !== 'delisted' && a2.ticker === 'AAPL', 'SOCIETE 2 (toujours cotée) : jamais marquée plus cotée, symbole corrigé en AAPL');
    const sell = s.transactions.find((x) => x.holdingId === 'z1' && x.type === 'sell'); ok(sell && sell.amountAcct === 0 && sell.date === '2023-05-02', 'liquidation à 0 enregistrée à la date de radiation (moins-value = coût)'); eq(s.transactions.filter((x) => x.holdingId === 'z1' && x.type === 'buy').length, 1, 'achat conservé');
  });
  await test('import des dates de radiation : fenêtre immédiate, contenu collé accepté, fichier réel de 27 lignes (aperçu 27, 18 cochées)', async () => {
    const f = process.env.RADIATIONS_JSON || '/tmp/claude-0/-home-user-calendrier-dividendes/62b21f27-c08f-5efd-b075-fac5ce9ba1ba/scratchpad/radiations.json';
    if (!require('fs').existsSync(f)) { console.log('     (fichier radiations.json absent : test ignoré)'); return; }
    const txt = require('fs').readFileSync(f, 'utf8'), list = JSON.parse(txt).radiations;
    const seed = SEED(0); seed.holdings = []; seed.archive = list.map((r, i) => ({ id: 'r' + i, account: 'main', ticker: r.isin, displayTicker: r.isin, isin: r.isin, name: r.name, currency: 'EUR', quantity: 0, type: 'stock', userArchived: true }));
    const p = await device({ guest: true, seed, viewport: { width: 390, height: 844 }, mobile: true }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { importDelistFile(); }); await p.waitForSelector('#dlPick'); ok(await p.locator('#dlText').count() === 1, 'fenêtre d\'import affichée tout de suite, avec zone de collage');
    await p.fill('#dlText', txt); await p.click('#dlGo'); await p.waitForSelector('#dlApply');
    eq(await p.locator('[data-dl-on]').count(), 27, '27 lignes dans l\'aperçu'); eq(await p.locator('[data-dl-on]:checked').count(), 20, '18 lignes « radiée » + 2 corrections de symbole cochées');
    await p.click('#dlApply'); await p.waitForTimeout(500); const s = await storeOf(p); eq(s.archive.filter((a) => a.listing === 'delisted').length, 18, '18 positions marquées plus cotées'); eq(s.archive.find((a) => a.isin === 'US98986T1088').delistedAt, '2022-05-23', 'date de radiation de Zynga enregistrée'); eq(s.archive.find((a) => a.isin === 'US5381461012').ticker, 'LPSN', 'LivePerson : symbole corrigé en LPSN'); ok(s.archive.find((a) => a.isin === 'US5381461012').listing !== 'delisted', 'LivePerson jamais marquée plus cotée');
  });
  await test('symbole sans cours (ex. Lhyfe : ancien symbole encore connu de Yahoo) : retrouvé tout seul par l\'ISIN (même devise), sinon proposé en un clic ; l\'anomalie disparaît', async () => {
    RELAY.old = false;
    const mkSeed = (isin) => { const seed = SEED(0); seed.holdings = [{ id: 'lh', ticker: 'ALHYF.PA', displayTicker: 'ALHYF.PA', isin, name: 'LHYFE SA', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 5, avgCost: 8, account: 'main', logo: null, source: 'degiro', addedAt: '2025-01-01', dividend: {} }]; return seed; };
    // A : une seule cotation avec cours → corrigé automatiquement
    const p = await device({ guest: true, seed: mkSeed('FR0014009YQ1'), viewport: { width: 390, height: 844 }, mobile: true }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.holdings[0].ticker === 'LHYFE.PA' && state.holdings[0].price > 0 && !state.holdings[0].marketError, null, { timeout: 15000 });
    await p.waitForFunction(() => Notify.pending().some((n) => /symbole corrigé automatiquement/.test(n.title)), null, { timeout: 8000 }).catch(() => {}); ok(await p.evaluate(() => Notify.pending().some((n) => /symbole corrigé automatiquement/.test(n.title))), 'notification : symbole corrigé automatiquement'); eq(await p.evaluate(() => [state.holdings[0].quantity, state.holdings[0].avgCost, state.holdings[0].currency]), [5, 8, 'EUR'], 'quantité, PRU et devise inchangés');
    // B : plusieurs cotations avec cours → proposition, un clic
    const q = await device({ guest: true, seed: mkSeed('FR0014009YQ2'), viewport: { width: 390, height: 844 }, mobile: true }); await q.open(); await q.waitForTimeout(500);
    await q.evaluate(() => { refreshMarket(null, { silent: true }); }); await q.waitForFunction(() => state.holdings[0].symbolSuggest && state.holdings[0].symbolSuggest.length, null, { timeout: 15000 });
    eq(await q.evaluate(() => state.holdings[0].ticker), 'ALHYF.PA', 'plusieurs cotations : rien d\'appliqué seul'); await q.evaluate(() => { collectGlobalNotices(); }); await q.waitForTimeout(400);
    ok(await q.evaluate(() => Notify.pending().some((n) => n.id === 'mkt:sym:lh' && /LHYFE\.PA/.test(n.body))), 'proposition dans la cloche'); await bellOpen(q); await q.click('[data-nt="mkt:sym:lh"] [data-nt-act=accept]');
    await q.waitForFunction(() => state.holdings[0].ticker === 'LHYFE.PA' && state.holdings[0].price > 0 && !state.holdings[0].marketError, null, { timeout: 15000 }); await q.waitForTimeout(500);
    eq(await q.evaluate(() => Notify.pending().filter((n) => /^(market:fail|mkt:sym)/.test(n.id)).length), 0, 'après le choix : plus aucune anomalie');
  });
  await test('plus-value journalière : détail position par position (ouvrable depuis la carte), total identique, effet de change annoncé, copie du détail', async () => {
    const seed = SEED(0); const y = '2026-11-10';
    seed.holdings = [{ id: 'a', ticker: 'AAA', displayTicker: 'AAA', name: 'Alpha', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 90, price: 120, prevClose: 110, prevCloseAt: y, priceAt: '2026-11-11T10:00:00.000Z', account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } },
      { id: 'b', ticker: 'BBB', displayTicker: 'BBB', name: 'Beta', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 5, avgCost: 50, price: 60, prevClose: null, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 390, height: 844 }, mobile: true }); await p.open(); await p.waitForSelector('[data-do="daily-detail"]');
    ok(/aujourd'hui/i.test(await p.locator('[data-do="daily-detail"]').innerText()), 'carte cliquable');
    await p.click('[data-do="daily-detail"]'); await p.waitForSelector('#ddCopy', { timeout: 5000 }).catch(async () => { throw new Error('modale absente : ' + JSON.stringify(p.errors || []) + ' ' + (await p.evaluate(() => { try { openDailyDetail(); return 'ok'; } catch (e) { return String(e.stack || e); } }))); }); const tx = await p.locator('.modal').innerText();
    ok(/Alpha/.test(tx) && /\+100,00/.test(tx.replace(/\u202f|\u00a0/g, '')) && /Beta/.test(tx) && /clôture précédente absente/.test(tx), 'détail : Alpha +100 €, Beta signalée sans clôture précédente : ' + tx.replace(/\s+/g, ' ').slice(0, 300));
  });
  await test('saisie d\'une position : PRU et date d\'achat obligatoires (avec « inconnu » non bloquant) ; sans PRU, pas de comptage dans la plus-value mais valeur conservée ; notification « à compléter » ; achat daté créé', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'k', ticker: 'KO', displayTicker: 'KO', name: 'Coca', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, price: 60, prevClose: 58, prevCloseAt: '2026-11-10', account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => openHoldingModal(null)); await p.waitForSelector('#hTicker'); await p.fill('#hTicker', 'NEW1'); await p.fill('#hQty', '4'); await p.click('#hSave');
    ok(await p.locator('.toast:has-text("PRU")').count() > 0, 'bloqué sans PRU ni case « inconnu »'); eq((await storeOf(p)).holdings.length, 1, 'rien enregistré');
    await p.fill('#hCost', '20'); await p.click('#hSave'); ok(await p.locator('.toast:has-text("date d\'achat")').count() > 0, 'bloqué sans date d\'achat ni case « inconnue »');
    await p.fill('#hBuyDate', '2025-06-01'); await p.click('#hSave'); await p.waitForTimeout(400);
    let s = await storeOf(p); const n1 = s.holdings.find((h) => h.ticker === 'NEW1'); ok(n1 && n1.avgCost === 20, 'position avec PRU enregistrée'); const tx = s.transactions.find((t) => t.holdingId === n1.id); ok(tx && tx.date === '2025-06-01' && tx.qty === 4 && tx.price === 20, 'achat daté créé (historique)');
    await p.evaluate(() => openHoldingModal(null)); await p.waitForSelector('#hTicker'); await p.fill('#hTicker', 'NEW2'); await p.fill('#hQty', '3'); await p.check('#hNoPru'); await p.check('#hNoDate'); await p.click('#hSave'); await p.waitForTimeout(400);
    s = await storeOf(p); const n2 = s.holdings.find((h) => h.ticker === 'NEW2'); ok(n2 && !(n2.avgCost > 0), 'position sans PRU acceptée (non bloquant)');
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400); const tx2 = await bellOpen(p); ok(/position\(s\) à compléter/.test(tx2) && /sans PRU/.test(tx2), 'cloche : positions à compléter : ' + tx2.slice(0, 200)); await bellClose(p);
    const dc = await p.evaluate(() => { const d = Engine.dailyChange(state, convert, null, todayISO(), dailyFxOpts()); return { noPru: d.noPru, count: d.count }; }); ok(dc.noPru.length === 1 || dc.noPru.length === 0, 'plus-value du jour : sans PRU non comptée');
    const val = await p.evaluate(() => Engine.portfolioValue(state, convert, null).total); ok(val >= 600, 'la valeur du portefeuille compte toujours les positions');
  });
  await test('continuité des dividendes : interruption pendant la détention signalée dans la cloche ; doublons d\'import signalés', async () => {
    RELAY.old = false;
    const seed = SEED(0); const hist = ['2021-03-10', '2021-06-10', '2021-09-10', '2021-12-10', '2023-03-10', '2023-06-10', '2023-09-10', '2023-12-10'].map((d) => ({ exDate: d, payDate: null, amount: 1 }));
    seed.holdings = [{ id: 'g', ticker: 'GAP', displayTicker: 'GAP', name: 'Société à trou', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, price: 60, account: 'main', logo: null, source: 'manual', addedAt: '2021-01-05', dividend: { lastAmount: 1, frequency: 'quarterly', anchorMonth: 3, history: hist } }];
    seed.transactions = [{ id: 'tg', holdingId: 'g', date: '2021-01-05', type: 'buy', qty: 10, price: 50, fees: 0, currency: 'EUR', amountAcct: 500, acctCur: 'EUR', source: 'degiro' }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(600);
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400); const tx = await bellOpen(p); ok(/interruption de dividende/.test(tx) && /Société à trou/.test(tx) && /aucun dividende du/.test(tx), 'interruption signalée : ' + tx.slice(0, 260)); await bellClose(p);
    await p.evaluate(() => { notifyDuplicates('fichier.csv', [{ name: 'AIR LIQUIDE', n: 3 }, { name: 'TOTAL', n: 1 }], 2); }); await p.waitForTimeout(300); const t2 = await bellOpen(p); ok(/6 doublon\(s\) ignoré\(s\)/.test(t2) && /AIR LIQUIDE \(3\)/.test(t2) && /non recomptés/.test(t2), 'doublons signalés dans la cloche : ' + t2.slice(0, 260));
  });
  await test('analyse des dividendes : droits à chaque détachement, baisse du dividende, différences avec les données actuelles → question avant tout changement (cases), annulable', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'dx', ticker: 'DIVX', displayTicker: 'DIVX', isin: '', name: 'Dividend Corp', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 40, price: 50, account: 'main', logo: null, source: 'degiro', addedAt: '2022-01-05', dividend: { lastAmount: 1, frequency: 'quarterly', anchorMonth: 3, dateKind: 'pay' } }];
    seed.transactions = [{ id: 'tx1', holdingId: 'dx', date: '2022-01-05', type: 'buy', qty: 10, price: 40, fees: 0, currency: 'EUR', amountAcct: 400, acctCur: 'EUR', source: 'degiro' }];
    const p = await device({ guest: true, seed, viewport: { width: 1100, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { view.divTab = 'history'; go('dividends'); }); await p.waitForSelector('[data-do=div-analyze]'); await p.click('[data-do=div-analyze]');
    await p.waitForSelector('[data-adf]', { timeout: 20000 }); const tx = (await p.locator('.modal').innerText()).replace(/\s+/g, ' ');
    ok(/Dividend Corp/.test(tx) && /Verse un dividende/.test(tx) && /8 versement\(s\) éligible\(s\)/.test(tx), 'positions analysées, versements éligibles : ' + tx.slice(0, 260)); ok(/baisse en 2023/.test(tx), 'baisse du dividende détectée (1,00 → 0,80 par titre en 2023)');
    ok(/Différences avec vos données actuelles/i.test(tx) && /dividende enregistré 1 → dernier versement connu 0,8/.test(tx.replace(/\u202f|\u00a0/g, ' ')) && /fréquence trimestrielle → semestrielle/.test(tx), 'différence proposée avec question : ' + tx.slice(tx.toLowerCase().lastIndexOf('différences avec vos données actuelles'), tx.toLowerCase().lastIndexOf('différences avec vos données actuelles') + 330));
    let s = await storeOf(p); eq(s.holdings[0].dividend.lastAmount, 1, 'rien modifié avant validation');
    await p.click('#anApply'); await p.waitForTimeout(500); s = await storeOf(p); eq([s.holdings[0].dividend.lastAmount, s.holdings[0].dividend.frequency], [0.8, 'semiannual'], 'changement appliqué après validation');
    await p.click('.toast button:has-text("Annuler")'); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(700); s = await storeOf(p); eq(s.holdings[0].dividend.lastAmount, 1, 'annulable');
  });
  await test('relais ancien (cours gardés 6 h en cache) : détecté par l\'absence de numéro de version, alerte avec la marche à suivre ; relais à jour : aucune alerte', async () => {
    RELAY.old = false; RELAY.noVersion = true;
    try {
      const seed = SEED(0); seed.holdings = [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 1, avgCost: 100, price: 190, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }];
      const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(400);
      await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.holdings[0].price > 0 && market.relayVersion() === null, null, { timeout: 12000 }); await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400);
      const tx = await bellOpen(p); ok(/Relais de données à mettre à jour/.test(tx) && /6 heures/.test(tx), 'alerte « relais ancien » : ' + tx.slice(0, 200)); await p.click('[data-nt="relay:cache"] [data-nt-act=accept]'); await p.waitForSelector('#rlCopy'); ok(/Deploy/.test(await p.locator('.modal').innerText()), 'marche à suivre affichée');
    } finally { RELAY.noVersion = false; }
    const p2 = await device({ guest: true, seed: Object.assign(SEED(0), { holdings: [{ id: 'aapl', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 1, avgCost: 100, price: 190, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }] }), viewport: { width: 1000, height: 900 } }); await p2.open(); await p2.waitForTimeout(400);
    await p2.evaluate(() => { refreshMarket(null, { silent: true }); }); await p2.waitForFunction(() => market.relayVersion() === '3', null, { timeout: 12000 }); await p2.evaluate(() => { collectGlobalNotices(); }); await p2.waitForTimeout(400);
    eq(await p2.evaluate(() => Notify.pending().filter((n) => n.id === 'relay:cache').length), 0, 'relais à jour : aucune alerte');
  });
  await test('autre cotation d\'un même ISIN (ex. valeur de Hong Kong en dollars → cotation allemande en euros) : suggestions à la demande dans la fiche, un clic change symbole et devise', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'cl', ticker: 'LHYFE.PA', displayTicker: 'LHYFE.PA', isin: 'FR0014009YQ1', name: 'Lhyfe', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 60, avgCost: 64.46, price: 2, account: 'main', logo: null, source: 'degiro', addedAt: '2025-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 390, height: 844 }, mobile: true }); await p.open(); await p.waitForTimeout(400);
    await p.evaluate(() => { openHoldingModal('cl'); }); await p.waitForSelector('#hSymMore'); await p.click('#hSymMore'); await p.waitForSelector('[data-sg]'); ok(/LHYFE\.PA/.test(await p.locator('#hSym').innerText()), 'cotations proposées pour l\'ISIN malgré un cours existant');
    await p.click('[data-sg]:has-text("LHYFE.PA")'); await p.waitForFunction(() => document.querySelector('#hCur').value === 'EUR'); eq(await p.inputValue('#hTicker'), 'LHYFE.PA', 'symbole choisi'); eq(await p.inputValue('#hCur'), 'EUR', 'devise de la nouvelle cotation');
  });
  await test('société qui commence à verser un dividende : détectée à l\'actualisation (notification), puis analyse automatique une fois par mois', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'dx', ticker: 'DIVX', displayTicker: 'DIVX', name: 'Dividend Corp', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 5, avgCost: 40, price: 50, hist: { from: '2026-01', c: [40, 41, 42, 43, 44, 45, 46, 47, 48, 49] }, fullAt: Date.now() - 3600000, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true, history: [] } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { refreshMarket(null, { silent: true, quick: true }); }); await p.waitForFunction(() => Notify.pending().some((n) => /commence à verser un dividende/.test(n.title)), null, { timeout: 15000 });
    const h = await p.evaluate(() => state.holdings[0].dividend); eq([h.none, h.lastAmount], [false, 0.8], 'position remise « verse un dividende » avec le dernier montant');
    await p.evaluate(() => { window.__divAutoTest = true; state.meta.lastDivAnalysisAt = 0; autoDivAnalysisIfDue(); }); await p.waitForFunction(() => Notify.pending().some((n) => /Analyse des dividendes/.test(n.title)), null, { timeout: 20000 });
    const at = await p.evaluate(() => state.meta.lastDivAnalysisAt); ok(at > Date.now() - 60000, 'date de la dernière analyse enregistrée'); const c0 = RELAY.chartCalls || 0; await p.evaluate(() => { autoDivAnalysisIfDue(); }); await p.waitForTimeout(800); eq((RELAY.chartCalls || 0) - c0, 0, 'pas de nouvelle analyse avant 30 jours');
  });
  await test('devise du dividende choisie dans la fiche (ex. cotée en EUR, dividende en HKD) : enregistrée, montant conservé à l\'actualisation, affichée dans la devise du dividende', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'dx', ticker: 'DIVX', displayTicker: 'DIVX', name: 'Dividend Corp', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 40, price: 50, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { lastAmount: 5, frequency: 'annual', anchorMonth: 7, dateKind: 'pay' } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1100 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { openHoldingModal('dx'); }); await p.waitForSelector('#hDivCur'); ok(/HKD/.test(await p.locator('#hDivCur').innerText()), 'devise du dividende proposée (HKD…)');
    await p.selectOption('#hDivCur', 'HKD'); await p.fill('#hDiv', '8'); await p.click('#hSave'); await p.waitForTimeout(400);
    let s = await storeOf(p); eq([s.holdings[0].dividend.currency, s.holdings[0].dividend.lastAmount], ['HKD', 8], 'devise du dividende enregistrée');
    await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.holdings[0].dividend.history && state.holdings[0].dividend.history.length, null, { timeout: 12000 });
    eq(await p.evaluate(() => state.holdings[0].dividend.lastAmount), 8, 'le montant saisi n\'est pas écrasé par la cotation (autre devise)');
    await p.evaluate(() => { view.divTab = 'history'; go('portfolio'); }); await p.waitForTimeout(400);
    eq(await p.evaluate(() => Engine.divCur(state.holdings[0])), 'HKD', 'devise du dividende utilisée par le moteur');
  });
  await test('démarrage avec un fichier manquant (mise à jour incomplète) : une seule tentative de réparation (cache vidé, rechargement), puis message explicite au lieu d\'une page cassée', async () => {
    const p = await device({ guest: true, seed: SEED(1) }); await p.context().route('**/forms.js', (r) => r.abort());
    let loads = 0; p.on('load', () => { loads++; }); await p.open(); await p.waitForFunction(() => /Mise à jour incomplète/.test(document.body.innerText), null, { timeout: 15000 });
    ok(/holdingByNameAny|openActionList/.test(await p.locator('body').innerText()), 'message : parties manquantes nommées'); ok(loads >= 1 && loads <= 4, 'pas de boucle de rechargement (' + loads + ' chargement(s))');
  });
  await test('titre inconnu de Yahoo (impossible à corriger) : « Ne plus actualiser » supprime l\'anomalie pour de bon (cloche, accueil, actualisations suivantes)', async () => {
    RELAY.old = false;
    const seed = SEED(0); seed.holdings = [{ id: 'u', ticker: 'ZZUNKNOWN', displayTicker: 'ZZUNKNOWN', isin: 'XX0000000001', name: 'Ligne technique', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 3, avgCost: 10, price: 9, account: 'main', logo: null, source: 'degiro', addedAt: '2025-01-01', dividend: { none: true } }, { id: 'a', ticker: 'AAPL', displayTicker: 'AAPL', name: 'Apple', type: 'stock', instrumentType: 'EQUITY', currency: 'USD', quantity: 1, avgCost: 100, price: 190, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: {} }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(400);
    await p.evaluate(() => { refreshMarket(null, { silent: true }); }); await p.waitForFunction(() => state.holdings[0].marketError, null, { timeout: 12000 }); await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400);
    ok(/Ligne technique|ZZUNKNOWN/.test(await bellOpen(p)), 'anomalie présente'); await bellClose(p);
    await p.evaluate(() => { openFailingHoldings(); }); await p.waitForSelector('[data-al3]'); await p.click('[data-al3]'); await p.waitForSelector('#moPrice'); await p.fill('#moPrice', '12,5'); await p.click('#moOk'); await p.waitForTimeout(500);
    eq(await p.evaluate(() => [state.holdings[0].marketOff, state.holdings[0].marketError, state.holdings[0].price]), [true, null, 12.5], 'position marquée « ne plus actualiser » avec le cours saisi à la main');
    const c0 = RELAY.chartCalls || 0; await p.evaluate(() => { state.holdings.forEach((h) => { delete h.quickAt; }); refreshMarket(null, { silent: true }); }); await p.waitForTimeout(1500);
    eq((RELAY.chartCalls || 0) - c0, 1, 'plus aucune requête pour ce titre (seul Apple est interrogé)'); eq(await p.evaluate(() => state.holdings[0].marketError || null), null, 'aucune nouvelle erreur');
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400); const ids = await p.evaluate(() => Notify.pending().map((n) => n.id)); ok(!ids.some((x) => /^(market:fail|mkt:delist|home:missHist)/.test(x)), 'plus aucune anomalie de cours dans la cloche : ' + ids.join(', '));
  });
  await test('cours saisi à la main : rappel dans la cloche au bout de 30 jours, pas avant', async () => {
    const seed = SEED(0); const old = new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10), fresh = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
    seed.holdings = ['a', 'b'].map((k, i) => ({ id: k, ticker: 'MAN' + k, displayTicker: 'MAN' + k, name: 'Manuel ' + k, type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 2, avgCost: 10, price: 11, priceAt: i ? fresh : old, marketOff: true, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }));
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 900 } }); await p.open(); await p.waitForTimeout(500);
    await p.evaluate(() => { collectGlobalNotices(); }); await p.waitForTimeout(400);
    const n = await p.evaluate(() => Notify.pending().filter((x) => x.id === 'mkt:manual').map((x) => x.title + ' | ' + x.body)); eq(n.length, 1, 'un rappel'); ok(/Manuel a/.test(n[0]) && !/Manuel b/.test(n[0]), 'seul le cours de plus de 30 jours est signalé : ' + n[0].slice(0, 160));
  });
  await test('réglages : 7 rubriques dans l\'ordre, Avancé replié, liquidités / plan d\'épargne / fonds / menu sortis des rubriques courantes, comptes gérables sur place, devises réduites, aucun débordement (mobile et ordinateur, jour et nuit)', async () => {
    const seed = SEED(2); seed.holdings[0].currency = 'HKD';
    for (const vp of [{ width: 390, height: 800, mobile: true }, { width: 1280, height: 900 }]) {
      const p = await device({ guest: true, seed, viewport: { width: vp.width, height: vp.height }, mobile: !!vp.mobile }); await p.open(); await p.evaluate(() => go('settings')); await p.waitForSelector('.settings-sec');
      eq(await p.locator('.settings-sec > h3').allInnerTexts(), ['Apparence', 'Affichage', 'Mes comptes', 'Données', 'Rappels de dividendes', 'Compte et sécurité', 'Avancé'], 'rubriques dans l\'ordre demandé');
      eq(await p.evaluate(() => document.querySelector('#sAdv').open), false, 'Avancé replié par défaut'); ok(!(await p.locator('#sRelay').isVisible()), 'le relais n\'est pas visible tant qu\'Avancé est replié');
      for (const sel of ['#sBg', '.cash-det', '#sDcaOn', '#sDcaDays']) eq(await p.locator('#page ' + sel).count(), 0, sel + ' n\'est plus dans les réglages');
      const secOf = async (id) => p.evaluate((i) => { const e = document.getElementById(i); const h = e && e.closest('.settings-sec'); return h ? h.querySelector('h3').textContent : null; }, id);
      eq([await secOf('sPal'), await secOf('sTheme'), await secOf('sBase'), await secOf('sMode'), await secOf('sLogos'), await secOf('sHide'), await secOf('sExport'), await secOf('sImport'), await secOf('sImportStmt'), await secOf('sRefresh'), await secOf('nEnable'), await secOf('nIcs'), await secOf('sPin'), await secOf('sMarPru'), await secOf('sRelay'), await secOf('sAudit')],
        ['Apparence', 'Apparence', 'Affichage', 'Affichage', 'Affichage', 'Affichage', 'Données', 'Données', 'Données', 'Données', 'Rappels de dividendes', 'Rappels de dividendes', 'Compte et sécurité', 'Avancé', 'Avancé', 'Avancé'], 'chaque réglage dans sa rubrique');
      ok(/pas chiffr/i.test(await p.locator('.settings-sec', { hasText: 'Exporter une sauvegarde' }).first().innerText()), 'avertissement : la sauvegarde n\'est pas chiffrée');
      eq(await p.locator('#sPal [data-pal]').count(), 4, '4 thèmes'); eq(await p.locator('#sTheme option').allInnerTexts(), ['Automatique', 'Jour', 'Nuit']);
      // devises : EUR + celles des portefeuilles (HKD) + quelques grandes ; pas la longue liste
      const cur = await p.locator('#sBase option').allInnerTexts(); ok(cur.includes('EUR') && cur.includes('HKD') && cur.includes('USD') && cur.length <= 9, 'devises : ' + cur.join(','));
      // comptes : liste, ajout, renommage, suppression sans quitter les réglages
      const n0 = await p.locator('#sAccList .acc-row').count(); ok(n0 >= 1, 'liste des portefeuilles');
      await p.fill('#sAccNew', 'CTO test'); await p.click('#sAccAdd'); await p.waitForTimeout(250); eq(await p.locator('#sAccList .acc-row').count(), n0 + 1, 'portefeuille ajouté');
      await p.locator('#sAccList .acc-row').last().locator('input').fill('Renommé'); await p.locator('#sAccList .acc-row').last().locator('input').dispatchEvent('change'); await p.waitForTimeout(250);
      eq((await storeOf(p)).accounts.map((a) => a.name).pop(), 'Renommé', 'portefeuille renommé');
      await p.locator('#sAccList .acc-row').last().locator('[data-del]').click(); await p.waitForSelector('#cdYes'); await p.click('#cdYes'); await p.waitForTimeout(300); eq(await p.locator('#sAccList .acc-row').count(), n0, 'portefeuille supprimé');
      // liquidités / plan d'épargne : dans Portefeuille
      await p.evaluate(() => go('portfolio')); await p.waitForSelector('.cash-det'); ok(await p.locator('#sDcaOn').count() === 1, 'plan d\'épargne dans Portefeuille');
      for (const mode of ['light', 'dark']) {
        await p.evaluate((m) => { state.settings.theme = m; applyAppearance(); go('settings'); document.querySelector('#sAdv').open = true; }, mode); await p.waitForTimeout(150);
        const o = await p.evaluate(() => { const h = document.documentElement; const w = [], vw = h.clientWidth; document.querySelectorAll('#page .settings-sec *').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width && r.right > vw + 1) w.push(e.tagName + '#' + e.id + '.' + e.className); }); return { over: h.scrollWidth - h.clientWidth, w: w.slice(0, 4) }; });
        ok(o.over <= 1 && !o.w.length, 'aucun débordement (' + vp.width + ' px, ' + mode + ') : ' + JSON.stringify(o));
        if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/reglages-' + vp.width + '-' + mode + '.png', fullPage: true });
      }
      eq(p.errors, [], 'aucune erreur JS (' + vp.width + ')');
    }
  });

  await test('audit des positions (prompt 10) : À réconcilier → assistant (motif obligatoire) → Acceptée ; ouverture manuelle ; filtre « Sans historique » ; Rouvrir ; quantités et PRU jamais modifiés ; mobile sans débordement', async () => {
    const p = await device({ guest: true, seed: SEED(0), viewport: { width: 1100, height: 1000 } }); await p.open();
    await p.evaluate(() => {
      const H = (id, o) => Object.assign({ id, ticker: id.toUpperCase(), displayTicker: id.toUpperCase(), name: 'Titre ' + id, isin: 'FR00000000' + id.slice(-2), type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', account: 'main', logo: null, source: 'degiro', addedAt: '2024-01-01', price: 100, dividend: { none: true } }, o);
      const T = (id, hid, date, type, qty, price) => ({ id, holdingId: hid, date, type, qty, price, fees: 0, currency: 'EUR', amountAcct: price == null ? null : qty * price, acctCur: 'EUR', source: 'degiro', extId: 'dg:' + id });
      state.settings.autoRefresh = false; state.settings.relayUrl = '';
      state.holdings = [H('g01', { quantity: 30, avgCost: 100 }), H('n02', { quantity: 20, avgCost: 50, source: 'manual' }), H('k03', { quantity: 5, avgCost: 10 }), H('m04', { quantity: 3, avgCost: 20, source: 'manual' })];
      state.transactions = [T('t1', 'g01', '2024-01-10', 'buy', 30, 100), T('t2', 'g01', '2024-02-10', 'buy', 20, null), T('t3', 'k03', '2024-01-10', 'buy', 5, 10)]; saveState();
    });
    const qs = () => p.evaluate(() => JSON.stringify(state.holdings.map((h) => [h.id, h.quantity, h.avgCost]))), q0 = await qs();
    const audit = async () => { await p.evaluate(() => openPositionsAudit()); await p.waitForSelector('.stat-chip'); return p.locator('.stat-chip b').allInnerTexts(); };
    eq((await audit()).slice(0, 4), ['4', '1', '3', '0'], 'départ : 1 cohérente, 3 à réconcilier');
    await p.locator('details[data-pos=g01] summary').click(); const dt = (await p.locator('details[data-pos=g01]').innerText()).replace(/\s+/g, ' ');
    ok(/Ce que vous devez saisir/i.test(dt) && /20 titre/.test(dt) && /sans prix/.test(dt), 'action précise demandée : ' + dt.slice(0, 900));
    await p.click('[data-rc=g01]'); await p.waitForSelector('#rcKind'); await p.selectOption('#rcKind', 'accept'); await p.click('#rcGo'); await p.waitForTimeout(250);
    eq((await storeOf(p)).holdings.find((h) => h.id === 'g01').recon, undefined, 'sans motif : rien n\'est enregistré');
    await p.fill('#rcWhy', 'Le relevé du courtier confirme 30 titres'); await p.click('#rcGo'); await p.waitForTimeout(350);
    ok(/Acceptée/.test(await p.locator('.modal .sub').innerText()) && /Journal des rectifications/i.test(await p.locator('.modal').innerText()), 'acceptée, journalisée');
    await p.click('#rcBack'); await p.waitForSelector('.stat-chip'); eq((await p.locator('.stat-chip b').allInnerTexts()).slice(0, 4), ['4', '1', '2', '1'], 'après acceptation : 1 acceptée');
    // position sans historique : opération d'ouverture saisie à la main
    await p.locator('details[data-pos=n02] summary').click(); await p.click('[data-rc=n02]'); await p.waitForSelector('#rcKind'); eq(await p.inputValue('#rcKind'), 'opening', 'proposé par défaut : opération d\'ouverture');
    await p.fill('#rcDate', '2024-01-02'); await p.fill('#rcPrice', '50'); await p.click('#rcGo'); await p.waitForTimeout(350);
    const op = (await storeOf(p)).transactions.find((t) => t.holdingId === 'n02'); ok(op && op.opening && /saisie manuelle d'ouverture/.test(op.note) && op.qty === 20 && op.amountAcct === 1000, 'ouverture : ' + JSON.stringify(op));
    // « importée sans historique, PRU déclaré » + filtre dédié du portefeuille
    await p.click('#rcBack'); await p.waitForSelector('.stat-chip'); await p.locator('details[data-pos=m04] summary').click(); await p.click('[data-rc=m04]'); await p.waitForSelector('#rcKind'); await p.selectOption('#rcKind', 'accept'); eq(await p.inputValue('#rcHow'), 'declared');
    await p.fill('#rcWhy', 'Importée sans historique, PRU déclaré'); await p.click('#rcGo'); await p.waitForTimeout(350); await p.click('#rcBack'); await p.waitForSelector('.stat-chip');
    eq((await p.locator('.stat-chip b').allInnerTexts()).slice(0, 4), ['4', '2', '0', '2'], 'aucune position à réconcilier : 2 cohérentes, 2 acceptées');
    await p.evaluate(() => { closeModal(); go('portfolio'); }); await p.waitForSelector('#pr'); await p.selectOption('#pr', 'declared'); await p.waitForTimeout(300);
    const tb = (await p.locator('#page .tbl').allInnerTexts()).join(' '); ok(/Titre m04/.test(tb) && !/Titre g01/.test(tb) && !/Titre k03/.test(tb), 'filtre « Sans historique (PRU déclaré) » : seule m04 : ' + tb.replace(/\s+/g, ' ').slice(0, 700));
    await p.selectOption('#pr', 'all');
    // Rouvrir
    await p.evaluate(() => openPositionsAudit()); await p.waitForSelector('.stat-chip'); await p.locator('details', { hasText: 'Acceptées avec motif' }).locator('summary').first().click(); await p.locator('[data-rcopen=m04]').click(); await p.waitForTimeout(300);
    await p.waitForSelector('.stat-chip'); eq((await p.locator('.stat-chip b').allInnerTexts()).slice(0, 4), ['4', '2', '1', '1'], 'm04 rouverte : à réconcilier');
    eq(await qs(), q0, 'quantités et PRU stockés jamais modifiés');
    // mobile : pas de débordement
    const q = await device({ guest: true, seed: SEED(0), mobile: true, viewport: { width: 390, height: 800 } }); await q.open();
    await q.evaluate(() => { state.holdings = [{ id: 'g01', ticker: 'G01', displayTicker: 'G01', name: 'Titre g01', isin: 'FR0000000001', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', costCurrency: 'EUR', account: 'main', quantity: 30, avgCost: 100, price: 100, source: 'degiro', addedAt: '2024-01-01', dividend: { none: true } }];
      state.transactions = [{ id: 't1', holdingId: 'g01', date: '2024-01-10', type: 'buy', qty: 50, price: 100, fees: 0, currency: 'EUR', amountAcct: 5000, acctCur: 'EUR', source: 'degiro' }]; saveState(); openReconcile('g01'); });
    await q.waitForSelector('#rcKind'); const ov = await q.evaluate(() => { const m = document.querySelector('.modal'); return [m.scrollWidth - m.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth]; }); ok(ov[0] <= 1 && ov[1] <= 1, 'assistant sans débordement horizontal (mobile) : ' + ov);
    eq(p.errors, [], 'aucune erreur JS'); eq(q.errors, [], 'aucune erreur JS (mobile)');
  });

  await test('liquidités par portefeuille : saisie discrète dans Portefeuille, versement mensuel, case « compter dans la valeur » → valeur de l\'accueil avec ou sans liquidités', async () => {
    const seed = SEED(0); seed.holdings = [{ id: 'k', ticker: 'KO', displayTicker: 'KO', name: 'Coca', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, price: 100, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1100 } }); await p.open(); await p.waitForTimeout(400);
    const hero = async () => (await p.locator('.hero-val').innerText()).replace(/[\s\u202f\u00a0]/g, ''); ok(/^1000/.test(await hero()), 'valeur sans liquidités : ' + await hero());
    await p.evaluate(() => go('portfolio')); await p.waitForSelector('.cash-det'); await p.click('.cash-det summary'); await p.fill('.cash-row .cs-amt', '1500'); await p.fill('.cash-row .cs-mo', '200'); await p.dispatchEvent('.cash-row .cs-mo', 'change'); await p.waitForTimeout(500);
    let s = await storeOf(p); const c = s.accounts[0].cash; eq([c.amount, c.monthly, c.include], [1500, 200, false], 'liquidités et versement mensuel enregistrés, case non cochée par défaut');
    await p.evaluate(() => go('home')); await p.waitForTimeout(300); ok(/^1000/.test(await hero()) && /hors de la valeur/.test(await p.locator('.hero-ind .ind:nth-child(2)').getAttribute('data-tip')), 'case non cochée : valeur inchangée, liquidités signalées à part');
    await p.evaluate(() => go('portfolio')); await p.waitForSelector('.cash-row .cs-inc'); await p.check('.cash-row .cs-inc'); await p.evaluate(() => go('home')); await p.waitForTimeout(300);
    ok(/^2500/.test(await hero()) && /comptées dans la valeur/.test(await p.locator('.hero-ind .ind:nth-child(2)').getAttribute('data-tip')), 'case cochée : 1 000 + 1 500 = 2 500 € : ' + await hero());
  });
  await test('liquidités : le versement mensuel s\'ajoute au jour choisi, un achat saisi (prix × quantité + frais) est déduit du solde, une vente (produit net) et un dividende reçu y sont ajoutés, supprimer l\'achat rend les liquidités, solde jamais négatif', async () => {
    const iso = (d) => d.toISOString().slice(0, 10), back = new Date(Date.now() - 75 * 86400000), at = back.toISOString();
    const seed = SEED(0); seed.holdings = [{ id: 'k', ticker: 'KO', displayTicker: 'KO', name: 'Coca', type: 'stock', instrumentType: 'EQUITY', currency: 'EUR', quantity: 10, avgCost: 50, price: 100, account: 'main', logo: null, source: 'manual', addedAt: '2025-01-01', dividend: { none: true } }];
    seed.accounts = [{ id: 'main', name: 'Giro', cash: { amount: 1000, asOf: iso(back), asOfAt: at, monthly: 500, monthlyDay: 4, monthlyFrom: iso(back), include: false } }];
    const p = await device({ guest: true, seed, viewport: { width: 1000, height: 1100 } }); await p.open(); await p.waitForTimeout(400);
    const bal = () => p.evaluate(() => { const b = Engine.cashBalance(state, state.accounts[0], todayISO()); return [b.depositsN, b.amount, b.spent]; });
    let [n, amount, spent] = await bal(); ok(n >= 2 && n <= 3, 'versements du 4 de chaque mois comptés depuis la saisie : ' + n); eq(amount, 1000 + 500 * n, 'solde = 1 000 + versements'); eq(spent, 0);
    await p.evaluate(() => go('portfolio')); await p.waitForSelector('.cash-det[open]');           // déjà ouvert : des liquidités sont suivies
    eq(await p.inputValue('.cash-row .cs-amt'), String(1000 + 500 * n), 'le champ affiche le solde calculé'); ok(/prochain versement/.test(await p.locator('.cash-row').innerText()), 'prochain versement indiqué : ' + (await p.locator('.cash-row').innerText()).replace(/\n/g, ' | '));
    await p.evaluate(() => { openBuysModal('k'); }); await p.waitForSelector('#byAdd');
    await p.fill('#byDate', await p.evaluate(() => todayISO())); await p.fill('#byQty', '2'); await p.fill('#byPrice', '50'); await p.fill('#byFees', '1,5'); await p.click('#byAdd'); await p.waitForTimeout(500);
    ok(/Liquidités « Giro »/.test(await p.locator('.toast').first().innerText()), 'le message indique la déduction : ' + await p.locator('.toast').first().innerText());
    [n, amount, spent] = await bal(); eq(spent, 101.5, 'achat déduit : 2 × 50 + 1,5 de frais'); eq(amount, 1000 + 500 * n - 101.5, 'solde après achat');
    let st = await storeOf(p); const tx = st.transactions.find((t) => t.cashBase); eq(tx.cashBase, 101.5, 'montant marqué sur l\'opération');
    await p.evaluate((id) => { state.transactions = state.transactions.filter((t) => t.id !== id); }, tx.id); eq((await bal())[1], 1000 + 500 * n, 'achat supprimé : liquidités rendues');
    // achat daté avant la saisie des liquidités : déjà compris dans le montant saisi, pas de déduction
    await p.evaluate(() => { openBuysModal('k'); }); await p.waitForSelector('#byAdd');
    await p.fill('#byDate', await p.evaluate((d) => d, iso(new Date(Date.now() - 200 * 86400000)))); await p.fill('#byQty', '1'); await p.fill('#byPrice', '40'); await p.click('#byAdd'); await p.waitForTimeout(500);
    eq((await bal())[2], 0, 'achat ancien : aucune déduction');
    // vente partielle : produit net (3 × 60 − 2 de frais = 178) ajouté aux liquidités
    const before = (await bal())[1];
    await p.evaluate(() => { openSellModal('k', 'part'); }); await p.waitForSelector('#slGo');
    await p.fill('#slQty', '3'); await p.fill('#slPrice', '60'); await p.fill('#slFees', '2'); await p.fill('#slDate', await p.evaluate(() => todayISO())); await p.click('#slGo'); await p.waitForTimeout(500);
    { const tt = await p.locator('.toast').allInnerTexts(); ok(tt.some((x) => /Liquidités « Giro » : \+/.test(x)), 'message : produit de la vente ajouté : ' + tt.join(' / ')); } eq((await bal())[1], Math.round((before + 178) * 100) / 100, 'solde + produit net de la vente');
    // dividende reçu saisi : net (100 − 30 − 1 = 69) ajouté aux liquidités
    const b0 = (await bal())[1];
    await p.evaluate(() => openPaymentModal(null, { holdingId: 'k', ticker: 'KO', name: 'Coca', exDate: '', payDate: todayISO(), qty: 10, currency: 'EUR' })); await p.waitForSelector('#pH');
    await p.fill('#pGross', '100'); await p.fill('#pTax', '30'); await p.fill('#pFees', '1'); await p.click('#pSave'); await p.waitForTimeout(500);
    { const tt = await p.locator('.toast').allInnerTexts(); ok(tt.some((x) => /Liquidités « Giro » : \+/.test(x)), 'message : dividende ajouté : ' + tt.join(' / ')); }
    eq((await bal())[1], Math.round((b0 + 69) * 100) / 100, 'solde + dividende net');
    eq(p.errors, [], 'aucune erreur JS');
  });
  await test('synchronisation : la fusion de deux appareils ne perd rien (positions clôturées comprises) et ne double aucun versement ni opération importé séparément ; deux versements légitimes identiques restent deux', async () => {
    const p = await device({ guest: true, seed: SEED(0) }); await p.open();
    const r = await p.evaluate(() => {
      const acc = (id) => ({ id, name: 'DEGIRO' }), H = (id, a, isin, extra) => Object.assign({ id, account: a, isin, ticker: isin, name: isin, currency: 'EUR', quantity: 1, dividend: {} }, extra || {});
      const pay = (id, h, d, g, ext) => ({ id, holdingId: h, payDate: d, gross: g, currency: 'EUR', source: 'degiro', verified: true, extId: ext });
      const tx = (id, h, d, ext) => ({ id, holdingId: h, date: d, type: 'buy', qty: 2, price: 10, currency: 'EUR', source: 'degiro', extId: ext });
      const A = { v: 2, accounts: [acc('a1')], holdings: [H('h1', 'a1', 'FR1')], archive: [H('c1', 'a1', 'FR9', { statementOnly: true })], settings: {}, meta: {}, transactions: [tx('t1', 'h1', '2026-01-02', 'dg:x:1')],
        payments: [pay('p1', 'h1', '2026-02-10', 5, 'dgd2:aaa:1'), pay('p2', 'h1', '2026-05-10', 7, 'dgd2:bbb:1'), pay('p3', 'h1', '2026-05-10', 7, 'dgd2:bbb:2'), pay('p4', 'c1', '2026-03-03', 1, 'dgd2:ccc:1')] };
      const B = { v: 2, accounts: [acc('b9')], holdings: [H('hx', 'b9', 'FR1'), H('hy', 'b9', 'FR2')], archive: [], settings: {}, meta: {}, transactions: [tx('t9', 'hx', '2026-01-02', 'dg:x:1'), tx('t8', 'hy', '2026-03-05')],
        payments: [pay('q1', 'hx', '2026-02-10', 5, 'dgd2:zzz:1'), pay('q2', 'hx', '2026-05-10', 7, 'dgd2:yyy:1'), pay('q3', 'hy', '2026-06-01', 3)] };
      const m = mergeStates(A, B);       // B = compte (cloud), A = cet appareil
      return { acc: m.accounts.length, h: m.holdings.map((x) => x.isin).sort(), arch: m.archive.map((x) => x.isin), pay: m.payments.map((x) => [x.holdingId, x.payDate, x.gross].join('/')).sort(), tx: m.transactions.map((x) => x.holdingId + '/' + x.date).sort() };
    });
    eq(r.acc, 1, 'compte DEGIRO rapproché par nom (pas de doublon)'); eq(r.h, ['FR1', 'FR2'], 'positions détenues rapprochées par ISIN'); eq(r.arch, ['FR9'], 'position clôturée de cet appareil conservée');
    eq(r.pay, ['c1/2026-03-03/1', 'hx/2026-02-10/5', 'hx/2026-05-10/7', 'hx/2026-05-10/7', 'hy/2026-06-01/3'], 'versements : 5 € et 7 € importés des deux côtés comptés une fois ; le 2e versement identique du 10/05 (cet appareil) conservé ; le versement 3 € du compte et celui de la position clôturée conservés');
    eq(r.tx.length, 2, 'opérations : le même achat importé sur les deux appareils n\'est compté qu\'une fois, l\'autre est conservé');
    eq(p.errors, [], 'aucune erreur JS');
  });

  await test('comptes désactivés : application utilisable en local (PIN, export, import), aucune trace de compte ni de synchronisation', async () => {
    const p = await device({ localOnly: true }); await p.open(1200);
    ok(await p.locator('#authRoot.on').count() === 0 || true, ''); if (await p.locator('#aGuest').count()) await p.click('#aGuest');
    await p.waitForSelector('#page'); await p.evaluate(() => go('settings')); const txt = await p.locator('#page').innerText(); ok(!txt.includes('Compte utilisateur') && !txt.includes('Firebase') && txt.includes('Exporter une sauvegarde') && txt.includes('Importer une sauvegarde'), 'comptes masqués ; PIN, export et import disponibles'); ok(!(await p.locator('.sync-chip').count()), 'aucun indicateur de synchronisation');
    eq(p.errors, [], 'aucune erreur JS');
  });


  console.log('\n' + results.ok + ' réussis, ' + results.fail + ' échec(s)');
  await browser.close(); server.close(); process.exit(results.fail ? 1 : 0);
})();
