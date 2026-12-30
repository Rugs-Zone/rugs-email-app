// Rugs Email for Windows: a window around the LIVE mail page. No mail logic lives here.
const { app, BrowserWindow, Tray, Menu, shell, nativeImage, session, protocol, net, screen, dialog, Notification, powerMonitor, ipcMain, safeStorage } = require('electron');
const path = require('path');
const LOOK = require('./ui').JS;
const TEST = k => !app.isPackaged && process.env[k];   // test addresses never work in the installed app
const URL_ = TEST('RUGS_URL') || 'https://www.rugserp.com/mail.html';
const ORIGIN = new URL(URL_).origin;
/* 30 Dec 2026 LOW-POWER MODE: on by itself when this PC has 4.5 GB RAM or less, or 2 cores or fewer (lowpower.js). The person can switch it off
   in Rugs Email (Speed booster). Chromium switches must be set before the app is ready, so they take effect at the next start. */
const LP = require('./lowpower');
let LOW = LP.detect({ mode: LP.readMode(app.getPath('userData')) });
if (LOW.low) { app.disableHardwareAcceleration(); for (const [k, v] of LP.SWITCHES) v === undefined ? app.commandLine.appendSwitch(k) : app.commandLine.appendSwitch(k, v); }
const ICON = path.join(__dirname, 'icon.png');
const API_HOST = TEST('RUGS_API_HOST') || 'mail-api.rugserp.com';
const DATA = () => path.join(app.getPath('userData'), 'Mail');
const receive = () => win.webContents.executeJavaScript("api('sync').then(() => loadList(false)).then(() => render())").catch(() => {});
let store, win, tray, quitting = false, last = -1, retryT, keyHex = '';
/* 9 Dec 2026 (audit P2-2): problems are written to desktop-log.txt (1 MB, one old copy kept) instead of being swallowed */
function log(text) { try { const fs = require('fs'), f = path.join(app.getPath('userData'), 'desktop-log.txt');
  try { if (fs.statSync(f).size > 1048576) fs.renameSync(f, f + '.old'); } catch {}
  fs.appendFileSync(f, new Date().toISOString() + ' ' + String(text).slice(0, 500) + '\n'); } catch {} }
const openFolder = () => { require('fs').mkdirSync(DATA(), { recursive: true }); shell.openPath(DATA()); };
const autoStart = () => app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
/* 9 Dec 2026 (audit P3-4): every menu (app menu, File / Send-Receive tabs, tray) takes its items from this one list */
const ITEM = {
  sendReceive: () => ({ label: 'Send / Receive all (F9)', click: () => { store.flush(note); receive(); } }),
  outbox: () => ({ label: 'Outbox', click: outboxWindow }),
  openFolder: () => ({ label: 'Open mail folder', click: openFolder }),
  startWithWindows: () => ({ label: 'Start with Windows', type: 'checkbox', checked: autoStart(), click: i => app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] }) }),
  exit: label => ({ label: label || 'Exit', click: () => app.quit() }),
  sep: () => ({ type: 'separator' })
};

const ours = u => { try { return new URL(u).origin === ORIGIN; } catch { return false; } };
const show = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); };

function create() {
  /* 9 Dec 2026 (audit P3-3): the window opens where it was left */
  const bf = path.join(app.getPath('userData'), 'window.json'); let bounds = null; try { bounds = JSON.parse(require('fs').readFileSync(bf, 'utf8')); } catch {}
  const onScreen = b => b && screen.getAllDisplays().some(d => b.x < d.bounds.x + d.bounds.width && b.x + b.width > d.bounds.x && b.y < d.bounds.y + d.bounds.height && b.y + b.height > d.bounds.y);
  if (!onScreen(bounds)) bounds = null;
  win = new BrowserWindow({ width: 1280, height: 800, ...(bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : {}), icon: ICON, autoHideMenuBar: true, titleBarStyle: 'hidden', titleBarOverlay: { color: '#f0f0f0', symbolColor: '#222222', height: 40 }, show: !process.argv.includes('--hidden'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: !LOW.low, preload: path.join(__dirname, 'preload.js') } });
  win.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'F9') receive(); });
  // Screen fit: full window, and slightly smaller text on small or scaled laptop screens. Ctrl +, Ctrl -, Ctrl 0 change it.
  const fs = require('fs'), zf = path.join(app.getPath('userData'), 'zoom.txt');
  const auto = () => { const w = screen.getPrimaryDisplay().workAreaSize.width; return w < 1400 ? 0.75 : w < 1700 ? 0.85 : 1; };
  let zoom = auto(); try { zoom = Number(fs.readFileSync(zf, 'utf8')) || zoom; } catch {}
  const startMax = !bounds || bounds.max;
  if (!process.argv.includes('--hidden')) { if (startMax) win.maximize(); } else win.once('show', () => { if (startMax) win.maximize(); });
  let bt; const keep = () => { clearTimeout(bt); bt = setTimeout(() => { try { require('fs').writeFileSync(bf, JSON.stringify({ ...win.getNormalBounds(), max: win.isMaximized() })); } catch {} }, 1000); };
  win.on('resize', keep); win.on('move', keep);
  /* 9 Dec 2026 (audit P2-8): moving to another screen re-picks the text size for that screen (unless the person chose one) */
  win.on('moved', () => { let mine = false; try { mine = !!Number(fs.readFileSync(zf, 'utf8')); } catch {} if (mine) return; const w = screen.getDisplayMatching(win.getBounds()).workAreaSize.width; zoom = w < 1400 ? 0.75 : w < 1700 ? 0.85 : 1; win.webContents.setZoomFactor(zoom); });
  win.webContents.on('did-finish-load', () => { win.webContents.setZoomFactor(zoom); });
  /* 9 Dec 2026 (audit P2-1): the desktop look, loader skip, unread badge and light/dark check are put into the page once
     and run only when the page changes - no more timers asking the page every 0.25 to 5 seconds */
  win.webContents.on('dom-ready', () => { if (ours(win.webContents.getURL())) win.webContents.executeJavaScript(BOOT).catch(e => log('boot: ' + e.message)); });
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown' || !i.control || !['+', '=', '-', '0'].includes(i.key)) return;
    e.preventDefault();
    zoom = i.key === '0' ? auto() : Math.min(1.5, Math.max(0.6, zoom + (i.key === '-' ? -0.05 : 0.05)));
    win.webContents.setZoomFactor(zoom); fs.writeFileSync(zf, String(zoom));
  });
  win.loadURL(URL_);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('about:blank#rz-')) { const w = url.split('#rz-')[1]; if (w === 'pop') popOut(); else ribbonMenu(w); return { action: 'deny' }; }
    if (url === 'about:blank' || url.startsWith('blob:') || ours(url)) return { action: 'allow' };
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!ours(url)) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); } });
  win.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    log('page did not load: ' + code + ' ' + desc);
    /* 9 Dec 2026 (audit P3-8): the offline page follows Windows light / dark */
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<meta name="color-scheme" content="light dark"><style>:root{color-scheme:light dark}body{font-family:Segoe UI,sans-serif;text-align:center;padding-top:30vh;background:Canvas;color:CanvasText}</style><body><h2>Rugs Email is offline</h2><p>Check the internet. Trying again...</p></body>'));
    clearTimeout(retryT); retryT = setTimeout(() => win.loadURL(URL_), 10000);
  });
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide();
    const nf = path.join(app.getPath('userData'), 'tray-told'); if (!fs.existsSync(nf)) { try { fs.writeFileSync(nf, '1'); } catch {} note('Rugs Email is still running in the tray (bottom right), so new mail keeps coming. Right-click its icon and choose Quit to close it fully.'); } } });
}

// Download progress (taskbar bar + small strip at the bottom).
let progressWas = null;
let upd = null;
function showUpd(text, frac) {
  upd = text ? { text, frac } : null;
  try { if (tray) tray.setToolTip(text ? 'Rugs Email - ' + text : 'Rugs Email'); } catch {}
  try { if (win && !win.isDestroyed()) { if (upd && frac != null) win.setProgressBar(Math.max(0, Math.min(1, frac))); else if (!upd) win.setProgressBar(-1);
    win.webContents.executeJavaScript(`(() => { let d = document.getElementById('rz-upd'); const t = ${JSON.stringify(text || '')};
      if (!t) { if (d) d.remove(); return; }
      if (!d) { d = document.createElement('div'); d.id = 'rz-upd'; d.setAttribute('role', 'status'); d.setAttribute('aria-live', 'polite');
        d.style.cssText = 'position:fixed;left:12px;bottom:34px;z-index:2147483000;background:#107c10;color:#fff;padding:4px 12px;border-radius:4px;font:12px Segoe UI,sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.25);pointer-events:none'; document.body.appendChild(d); }
      d.textContent = t; })()`).catch(() => {}); } } catch {}
}
function progress() {
  const p = store.progress();
  /* 1.8.5: Outlook-style - how many, MB of MB, time left (from the real speed of the last minute) */
  const mb = x => x >= 1024 ? (x / 1024).toFixed(1) + ' GB' : (x >= 10 ? Math.round(x) : x.toFixed(1)) + ' MB';
  const tl = m => m == null ? 'working out time left' : m < 1 ? 'less than a minute left' : m >= 60 ? 'about ' + Math.floor(m / 60) + ' h ' + (m % 60) + ' min left' : 'about ' + m + ' min left';
  const save = p && p.total ? `Saving mail on this PC: ${p.done.toLocaleString('en-IN')} of ${p.total.toLocaleString('en-IN')} · ${mb(p.mbDone)} of ${mb(p.mbTotal)} · ${tl(p.minutes)}${p.working ? ' (slower while you work)' : ''}` : '';
  /* 1.8.7: the one-time clean-up of old duplicate copies shows how far it is and how much space it gave back */
  const tidy = p && p.tidy && p.tidy.total ? `Making saved mail smaller: ${p.tidy.done.toLocaleString('en-IN')} of ${p.tidy.total.toLocaleString('en-IN')} · ${p.tidy.gbFreed.toFixed(1)} GB freed` : '';
  const text = [save, tidy].filter(Boolean).join('  |  ');
  if (text === progressWas) return; progressWas = text;   // audit P2-1: nothing sent to the page while nothing changes
  if (!upd) win.setProgressBar(p && p.total ? p.done / p.total : p && p.tidy && p.tidy.total ? p.tidy.done / p.tidy.total : -1);
  win.webContents.executeJavaScript(`(() => { let d = document.getElementById('rz-save'); const t = ${JSON.stringify(text)};
    if (!t) { if (d) d.remove(); return; }
    if (!d) { d = document.createElement('div'); d.id = 'rz-save'; d.style.cssText = 'position:fixed;right:12px;bottom:34px;z-index:9999;background:var(--brand,#0f6cbd);color:var(--onbrand,#fff);padding:3px 12px;border-radius:4px;font:12px Segoe UI,sans-serif;pointer-events:none;forced-color-adjust:auto'; document.body.appendChild(d); }
    d.textContent = t; })()`).catch(() => {});
}
// The mail page's "Getting your mail ready" box (#preload) is hidden and skipped; loading carries on behind the mail.
const SKIP = `(() => { const d = document.getElementById('preload'); if (!d) return; d.style.display = 'none'; const b = document.getElementById('preSkip'); if (b) b.click(); })()`;

// Outlook-style menu bar.
function makeMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [ITEM.openFolder(), ITEM.startWithWindows(), ITEM.sep(), ITEM.exit()] },
    { label: 'Send / Receive', submenu: [ITEM.sendReceive(), ITEM.outbox()] },
    { label: 'View', submenu: [{ label: 'Full screen', accelerator: 'F11', click: () => win.setFullScreen(!win.isFullScreen()) }, { label: 'Maximise', click: () => win.maximize() }, { label: 'Close window', accelerator: 'Ctrl+W', click: () => win.hide() }] },
    { label: 'Edit', role: 'editMenu' }
  ]));
}
let pstBusy = false;
async function savePst() {
  if (pstBusy) return; pstBusy = true;
  const say = message => dialog.showMessageBox(win, { title: 'Outlook file (PST)', message });
  try {
    /* 9 Dec 2026 (audit P1-11): only an Admin, or someone given the PST tick in Admin -> Users, may export the mailbox */
    const okPst = await win.webContents.executeJavaScript("typeof can === 'function' && can('pst')").catch(() => false);
    if (!okPst) { say('Saving the whole mailbox as an Outlook file is only for people the admin has allowed (Admin -> Users -> PST).'); pstBusy = false; return; }
    const who = await win.webContents.executeJavaScript('({ token: TOKEN, mailbox: mailOf(dept(who(ME).dept)) })');
    note('Making your Outlook file. Keep the app open.');
    const r = await require('./pst').make({ dir: DATA(), ...who, keyHex, outDir: path.join(app.getPath('documents'), 'Rugs Email'),
      onProgress: (n, all) => { win.setProgressBar(n / all); tray.setToolTip(`Making PST: ${n} of ${all}`); } });
    shell.showItemInFolder(r.pst);
    say(`Done: ${r.count - r.bad} mails saved.\n${r.pst}` + (r.short ? `\n${r.short} mails have only a short preview (still downloading).` : '') + (r.noFile ? `\n${r.noFile} attachments are not downloaded yet.` : '') + (r.bad ? `\n${r.bad} mails could not be written.` : ''));
  } catch (e) { say(e.message); }
  pstBusy = false; win.setProgressBar(-1); last = -1;
}
// One mail conversation in its own read-only window. Scripts are off in that window.
const READ = `(() => { const t = typeof openId !== 'undefined' && openId && T_(openId); if (!t) return null;
  const e = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  return { sub: t.sub || '(no subject)', html: t.msgs.map((m, i) => {
    const art = [...document.querySelectorAll('#read article.mail')].find(a => +String(a.id).split('-').pop() === i), fr = art && art.querySelector('iframe');
    const body = (fr && fr.srcdoc) || (m.raw && (typeof picHTML === 'function' ? picHTML(m, m.raw) : '')) || '<pre style="white-space:pre-wrap;font-family:inherit">' + e(m.body) + '</pre>';
    return '<section><b>' + e(m.from) + '</b> <small>' + e(m.email) + ' · ' + e(new Date(m.at).toLocaleString('en-IN')) + '</small><br><small>To: ' + e(m.to) + (m.cc ? ' · Cc: ' + e(m.cc) : '') + '</small>'
      + '<iframe sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcdoc="' + e('<base target="_blank"><style>body{font:14px Segoe UI,sans-serif}img{max-width:100%}</style>' + body) + '"></iframe></section>'; }).reverse().join('') }; })()`;
let popN = 0;
let popW = null;
async function popOut() {
  /* 9 Dec 2026 (P1-14): wait until the double-clicked mail is the open one (up to 4 s), not a fixed 900 ms */
  const id0 = await win.webContents.executeJavaScript('typeof openId !== "undefined" ? openId : null').catch(() => null);
  for (let i = 0; i < 27; i++) { await new Promise(r => setTimeout(r, 150)); const id = await win.webContents.executeJavaScript('typeof openId !== "undefined" && openId && document.querySelector("#read article.mail") ? openId : null').catch(() => null); if (id && (id !== id0 || i >= 3)) break; }
  const m = await win.webContents.executeJavaScript(READ).catch(() => null);
  if (!m) { win.webContents.executeJavaScript("toast('Open a mail first')").catch(() => {}); return; }
  const fs = require('fs'), f = path.join(app.getPath('temp'), `rugs-mail-${process.pid}-${++popN}.html`);
  const title = m.sub.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  fs.writeFileSync(f, `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:14px Segoe UI,sans-serif;margin:16px;color:#1b1b1b}h2{font-size:18px}section{border:1px solid #ddd;border-radius:8px;padding:12px;margin-bottom:12px}iframe{width:100%;height:60vh;border:0;margin-top:8px;resize:vertical}</style><h2>${title}</h2>${m.html}`);
  if (LOW.low && popW && !popW.isDestroyed()) popW.close();   // low-power: no extra windows piling up
  const w = popW = new BrowserWindow({ width: 820, height: 700, icon: ICON, autoHideMenuBar: true, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  const out = u => { if (/^(https?|mailto):/i.test(u)) shell.openExternal(u); };
  w.webContents.setWindowOpenHandler(({ url }) => { out(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, u) => { e.preventDefault(); out(u); });
  w.on('closed', () => fs.rm(f, () => {}));
  w.loadFile(f);
}
// Self repair: clears saved page files only. Mail, sign-in and outbox are not touched.
let repairs = [];
async function repair(auto) {
  if (!require('electron').net.isOnline()) { if (!auto) note('No internet. Repair needs internet.'); return; }
  if (auto) { repairs = repairs.filter(t => Date.now() - t < 600000); if (repairs.length >= 3) return; repairs.push(Date.now()); }
  await session.defaultSession.clearCache().catch(() => {});
  await session.defaultSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage', 'shadercache'] }).catch(() => {});
  if (!auto || repairs.length > 1) require('fs').rmSync(path.join(DATA(), '_app'), { recursive: true, force: true });
  win.loadURL(URL_);
}
function watch() {
  win.webContents.on('render-process-gone', () => repair(true));
  let hang; win.on('unresponsive', () => { clearTimeout(hang); hang = setTimeout(() => { win.webContents.forcefullyCrashRenderer(); }, 30000); });
  win.on('responsive', () => clearTimeout(hang));
  win.webContents.on('did-finish-load', () => setTimeout(async () => {
    if (!ours(win.webContents.getURL())) return;
    const ok = await win.webContents.executeJavaScript("!!document.body && document.body.innerText.trim().length > 20 || !!document.querySelector('input,iframe')").catch(() => true);
    if (!ok) repair(true);
  }, 45000));
}
async function speed() {
  const r = await win.webContents.executeJavaScript("(() => { const n = performance.getEntriesByType('navigation')[0] || {}; return { load: Math.round(n.loadEventEnd || 0), mem: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0, rows: document.querySelectorAll('.list .m[data-open], .row').length }; })()").catch(() => null);
  if (r) dialog.showMessageBox(win, { title: 'Speed check', message: `Version ${app.getVersion()}\nPage opened in ${(r.load / 1000).toFixed(1)} seconds\nMemory: ${r.mem} MB\nMails on screen: ${r.rows}` });
}
let asked = false;
async function checkUpdate() {
  if (!app.isPackaged) return;
  asked = true;
  const r = await require('electron-updater').autoUpdater.checkForUpdates().catch(() => null);
  if (!r) note('Could not check for a new version. Try again later.');
  else if (r.updateInfo.version === app.getVersion()) note('You have the latest version ' + app.getVersion());
  else note('Downloading version ' + r.updateInfo.version + ' - see the green bar at the bottom left');
}
// The File and Send / Receive tabs inside the page open these menus.
function ribbonMenu(which) {
  const js = c => () => win.webContents.executeJavaScript(c).catch(() => {});
  if (which === 'outbox') return outboxWindow();
  const items = which === 'io'
    ? [ITEM.sendReceive(), ITEM.outbox()]
    : [{ label: 'Account, signature, rules', click: js("document.getElementById('meBtn').click()") },
       { label: 'Admin and Switch ID', click: js("(document.querySelector('#rail [data-app=admin]')||{click(){toast('For admins only')}}).click()") },
       { label: 'Save my mail as Outlook file (PST)', click: savePst },
       ITEM.openFolder(), ITEM.startWithWindows(),
       ITEM.sep(), { label: 'Repair app', click: () => repair(false) }, { label: 'Check for new version (now ' + app.getVersion() + ')', click: checkUpdate }, { label: 'Speed check', click: speed },
       ITEM.sep(), ITEM.exit()];
  Menu.buildFromTemplate(items).popup({ window: win });
}
const note = body => new Notification({ title: 'Rugs Email', body }).show();

// Unread count, light/dark, desktop look and loader skip: one small script put into the page once (audit P2-1, P2-2).
// It runs when the page changes (at most every 0.3 s) and tells the app only what changed, through window.rzDesktop (preload.js).
const BOOT = `(() => { /* the mail page writes its document again after loading (same window, new page): run once per document, not per window */ if (window.__rzBoot === document.documentElement) return; window.__rzBoot = document.documentElement;
  const D = window.rzDesktop; if (!D) return;
  const bad = (w, e) => { try { D.log(w + ': ' + (e && e.message || e)); } catch {} };
  try { Object.defineProperty(window, '__rzAsk', { configurable: true, get: () => null, set: v => { if (v) D.ask(v); } }); } catch (e) { bad('ask', e); }
  let lastN = -1, lastDark = null, t = 0, fails = 0;
  const unread = () => { const seen = {}; document.querySelectorAll('.fi[data-f="inbox"]').forEach(b => { const c = b.querySelector('.c'); seen[b.dataset.box] = c ? parseInt(c.textContent, 10) || 0 : 0; });
    return Object.values(seen).reduce((a, v) => a + v, 0); };
  const badge = n => { if (!n) return ''; const k = document.createElement('canvas'); k.width = k.height = 32; const x = k.getContext('2d');
    x.fillStyle = '#c50f1f'; x.beginPath(); x.arc(16, 16, 16, 0, 7); x.fill(); x.fillStyle = '#fff'; x.font = 'bold 18px Segoe UI'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(n > 99 ? '99+' : n, 16, 17); return k.toDataURL(); };
  const dark = () => { const r = document.documentElement; return r.dataset.theme ? r.dataset.theme === 'dark' : (r.classList.contains('dark') || (document.body && document.body.classList.contains('dark')) || matchMedia('(prefers-color-scheme: dark)').matches); };
  const tick = () => { t = 0;
    try { ${LOOK}; } catch (e) { if (fails++ < 5) bad('look', e); }
    try { ${SKIP}; } catch (e) { bad('loader', e); }
    try { const n = unread(); if (n !== lastN) { lastN = n; D.unread(n, badge(n)); } } catch (e) { bad('unread', e); }
    try { const d = dark(); if (d !== lastDark) { lastDark = d; D.theme(d); } } catch (e) { bad('theme', e); } };
  const soon = () => { if (!t) t = setTimeout(tick, 300); };
  new MutationObserver(soon).observe(document.body || document.documentElement, { childList: true, subtree: true, characterData: true });
  new MutationObserver(soon).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  if (document.body) new MutationObserver(soon).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', soon); } catch {}
  /* 1.8.5: LIVE DESKTOP PARTS - desk/live.js on the Rugs Email site, loaded only by this app (the browser never loads it).
     Fixes to the desktop look and buttons reach every PC with an ordinary push - no new version, no restart. A copy is kept
     on this PC by the offline store, so it also runs without internet. Only a file that starts with the agreed first line is run. */
  try { window.RZ_DESK = '1.8.7'; fetch('/desk/live.js', { cache: 'no-store' }).then(r => r.ok ? r.text() : '').then(t => { if (!t || !t.startsWith('/* rugs-desk-live')) return;
    const s = document.createElement('script'); s.textContent = t; (document.head || document.documentElement).appendChild(s); }).catch(e => bad('live', e)); } catch (e) { bad('live', e); }
  tick(); })()`;
function onPage(e, what, a, b) {
  if (!win || e.sender !== win.webContents) return;
  if (what === 'ask') { if (a === 'pop') popOut(); else ribbonMenu(a); }
  else if (what === 'unread') { if (a === last) return; last = a;
    try { win.setOverlayIcon(a && b ? nativeImage.createFromDataURL(b) : null, a ? a + ' unread' : ''); tray.setToolTip(a ? `Rugs Email - ${a} unread` : 'Rugs Email'); } catch (x) { log('badge: ' + x.message); } }
  else if (what === 'theme') { try { win.setTitleBarOverlay(a ? { color: '#1f1f1f', symbolColor: '#eeeeee' } : { color: '#f0f0f0', symbolColor: '#222222' }); } catch {} }
  else if (what === 'lowmode') { const m = a === 'on' || a === 'off' ? a : 'auto'; LP.writeMode(app.getPath('userData'), m); LOW = LP.detect({ mode: m }); try { store.setLow(LOW.low); } catch {} log('low-power mode: ' + (LOW.low ? 'on' : 'off') + ' (' + LOW.why + ')'); }
  else if (what === 'log') log('page: ' + a);
}

// Outbox window: each waiting or failed mail with Open, Retry and Delete (audit P1-3).
let obWin = null;
function outboxWindow() {
  if (obWin && !obWin.isDestroyed()) { obWin.show(); obWin.focus(); return; }
  obWin = new BrowserWindow({ width: 640, height: 520, parent: win, icon: ICON, autoHideMenuBar: true, title: 'Outbox',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'outbox-preload.js') } });
  obWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  obWin.webContents.on('will-navigate', e => e.preventDefault());
  obWin.loadFile(path.join(__dirname, 'outbox.html'));
}
async function onOutbox(e, what, id) {
  if (!obWin || e.sender !== obWin.webContents) return null;
  if (what === 'list') return store.outboxItems().map(({ p, ...m }) => m);
  if (what === 'retry') { const ok = store.outboxRetry(id); if (ok) { if (!store.signedIn()) note('The mail goes as soon as you are signed in to Rugs Email.'); store.flush(note); } return ok; }
  if (what === 'del') { const r = await dialog.showMessageBox(obWin, { type: 'warning', title: 'Delete from Outbox', message: 'Delete this mail? It will not be sent.', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1 });
    return r.response === 0 ? store.outboxDelete(id) : false; }
  if (what === 'open') { const m = store.outboxItems().find(x => x.id === id); if (!m) return false;
    const e_ = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const body = m.p.html || m.p.body_html || '<pre style="white-space:pre-wrap;font-family:inherit">' + e_(m.p.body || m.p.text || '') + '</pre>';
    const page = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><title>' + e_(m.subject) + '</title><style>:root{color-scheme:light dark}body{font:14px Segoe UI,sans-serif;margin:16px}</style>'
      + '<h2 style="font-size:18px">' + e_(m.subject) + '</h2><p><b>To:</b> ' + e_(m.to) + (m.cc ? '<br><b>Cc:</b> ' + e_(m.cc) : '') + '</p><hr>' + body;
    // shown from memory, never from a temp file; scripts off
    const w = new BrowserWindow({ width: 760, height: 640, parent: obWin, icon: ICON, autoHideMenuBar: true, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    w.webContents.on('will-navigate', (ev, u) => { ev.preventDefault(); if (/^(https?|mailto):/i.test(u)) shell.openExternal(u); });
    w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page)); return true; }
  return null;
}

function makeTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Rugs Email');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Rugs Email', click: show },
    ITEM.sendReceive(), ITEM.outbox(), ITEM.openFolder(),
    { label: 'Reload', click: () => win.loadURL(URL_) },
    ITEM.startWithWindows(), ITEM.sep(), ITEM.exit('Quit')
  ]));
  tray.on('click', show);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId('com.rugscreation.email'); // needed for Windows notifications
  app.on('second-instance', show);
  app.on('before-quit', () => { quitting = true; require('./pst').stop(); if (store) store.saveAllNow(); });
  app.whenReady().then(() => {
    /* 9 Dec 2026 (audit P2-6): the mail page gets only notifications, copying and screen capture (Feedback); never camera, microphone or location */
    const ALLOW = new Set(['notifications', 'clipboard-sanitized-write', 'clipboard-read', 'display-capture', 'media', 'fullscreen']);
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, d) => { if (perm === 'media' && (d.mediaTypes || []).some(t => t !== 'video')) return cb(false); cb(ours(d.requestingUrl) && ALLOW.has(perm)); });
    session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => ours(origin) && ALLOW.has(perm));
    // first run only: turn on "start with Windows" (can be switched off from the tray)
    const flag = path.join(app.getPath('userData'), 'first-run-done');
    const fs = require('fs');
    /* 9 Dec 2026 (audit P3-1): asked once, not switched on silently */
    if (app.isPackaged && !fs.existsSync(flag)) { fs.writeFileSync(flag, '1'); setTimeout(async () => { const r = await dialog.showMessageBox({ title: 'Rugs Email', message: 'Start Rugs Email when Windows starts, so new mail reaches you straight away?', buttons: ['Yes', 'No'], cancelId: 1 }); app.setLoginItemSettings({ openAtLogin: r.response === 0, args: ['--hidden'] }); }, 4000); }
    /* 9 Dec 2026 (P1-10, P1-13): temp files left by a crash are removed at start */
    try { for (const n of fs.readdirSync(app.getPath('temp'))) if (/^rugs-mail-.*\.html$/.test(n)) fs.rmSync(path.join(app.getPath('temp'), n), { force: true }); } catch {}
    require('./pst').cleanOld();
    /* 9 Dec 2026 (audit P0-5): saved mail is locked with a key that only this Windows user can open */
    const S = require('./seal'); let k = S.loadKey(path.join(app.getPath('userData'), 'mail-key.bin'), safeStorage);
    if (k.broken) { log('mail key cannot be opened (' + k.why + '): saved mail is removed and saved again'); fs.rmSync(DATA(), { recursive: true, force: true }); fs.rmSync(path.join(app.getPath('userData'), 'mail-key.bin'), { force: true }); k = S.loadKey(path.join(app.getPath('userData'), 'mail-key.bin'), safeStorage); }
    if (!k.key) log('saved mail is NOT locked: ' + k.why);
    keyHex = k.key ? k.key.toString('hex') : '';
    const busyNow = () => { try { return !!(win && win.isVisible() && win.isFocused() && powerMonitor.getSystemIdleTime() < 60); } catch { return false; } };
    store = require('./offline')({ dir: DATA(), apiHost: API_HOST, siteHost: new URL(URL_).host, net: r => net.fetch(r, { bypassCustomProtocolHandlers: true, duplex: 'half' }),
      busy: busyNow, low: LOW.low, lock: S.seal(k.key), log });
    setTimeout(() => store.migrate().catch(e => log('lock old files: ' + e.message)), LOW.low ? 300000 : 60000);
    ipcMain.on('rz', onPage); ipcMain.on('rz-low', e => { e.returnValue = { on: !!LOW.low, auto: !!LOW.auto, why: LOW.why }; }); ipcMain.handle('outbox', onOutbox);
    for (const scheme of ['https', 'http']) protocol.handle(scheme, r => store.handle(r));
    create(); watch(); makeTray(); makeMenu();
    /* audit P1-22 (light/dark window buttons), the unread badge, the desktop look and the File / Send-Receive / New window
       buttons now arrive through BOOT + preload.js (audit P2-1, P2-2). Only the Outbox (file check) and saving progress keep a slow timer. */
    powerMonitor.on('resume', () => setTimeout(() => { store.flush(note); receive(); }, 5000));   /* 9 Dec 2026 (audit P2-7) */ setInterval(() => store.flush(note), LOW.low ? 60000 : 30000); setInterval(progress, LOW.low ? 10000 : 3000);
    if (app.isPackaged) { // new app versions: downloaded quietly, installed when the app is quit
      const { autoUpdater } = require('electron-updater');
      /* 1.8.6: show the download of a new version, like Outlook - in the status bar, on the taskbar button and in the tray */
      let upVer = '';
      autoUpdater.on('error', e => { if (upd) { log('update download stopped: ' + (e && e.message || e)); showUpd('New version download stopped - it will try again by itself', null); setTimeout(() => showUpd('', null), 60000); } });
      autoUpdater.on('update-available', i => { upVer = i.version; showUpd('New version ' + upVer + ' found - downloading...', 0); });
      autoUpdater.on('download-progress', p => {
        const mb = b => (b / 1048576).toFixed(b >= 10485760 ? 0 : 1);
        const sp = p.bytesPerSecond ? ' \u00b7 ' + (p.bytesPerSecond >= 1048576 ? (p.bytesPerSecond / 1048576).toFixed(1) + ' MB/s' : Math.round(p.bytesPerSecond / 1024) + ' KB/s') : '';
        const left = p.bytesPerSecond ? Math.ceil((p.total - p.transferred) / p.bytesPerSecond / 60) : null;
        showUpd('Downloading new version ' + (upVer || '') + ': ' + mb(p.transferred) + ' of ' + mb(p.total) + ' MB (' + Math.floor(p.percent) + '%)' + sp + (left != null ? ' \u00b7 about ' + (left < 1 ? 'a minute' : left + ' min') + ' left' : ''), p.percent / 100);
      });
      /* 9 Dec 2026: a new version downloads quietly, then installs and restarts BY ITSELF once nobody has touched the PC
         for 2 minutes and nothing is being written (no open compose/dialog, no text in quick reply, no PST export). */
      let ready = null, timer = null;
      const writing = () => win && !win.isDestroyed() ? win.webContents.executeJavaScript("(() => { const L = document.getElementById('layer'), q = document.getElementById('qr'); return !!(L && L.innerHTML.trim()) || !!(q && q.value.trim()) || !!document.querySelector('.cfview,#preload,.compose,.cmp'); })()").catch(() => false) : Promise.resolve(false);
      const tryInstall = async () => {
        if (!ready || pstBusy) return;
        if (powerMonitor.getSystemIdleTime() < 120) return;
        if (await writing()) return;
        log('update: installing ' + ready + ' after 2 min idle'); clearInterval(timer);
        quitting = true; try { if (store) store.saveAllNow(); } catch {} autoUpdater.quitAndInstall(true, true);
      };
      autoUpdater.on('update-downloaded', i => {
        if (ready) return; ready = i.version;
        showUpd('New version ' + i.version + ' downloaded - it installs by itself when the PC is not used for 2 minutes', 1);
        try { new Notification({ title: 'Rugs Email ' + i.version + ' is ready', body: 'It will restart by itself when the PC is not used for 2 minutes. Your mail is kept.' }).show(); } catch {}
        timer = setInterval(tryInstall, 15000);
      });
      const check = () => { if (!ready) autoUpdater.checkForUpdates().catch(() => {}); };
      check(); setInterval(check, 3600 * 1000);
    }
  });
}
