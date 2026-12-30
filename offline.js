// Offline copy of Rugs Email on this PC. No mail rules here: it only keeps what the server sent and replays it when there is no connection.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const YEAR = 365 * 86400000;
const KEEP_FIRST = new Set(['attachment', 'img', 'inlineImg']);            // never change, so the saved copy is used first
const KEEP = new Set(['boot', 'list', 'more', 'thread', 'getSetting', 'imList', 'dirUsers', 'scheduledList', ...KEEP_FIRST]);
const h = s => crypto.createHash('sha1').update(String(s)).digest('hex');
// "Never left this PC" errors only. Anything else may already have reached the server, so it is never resent by itself.
const NOT_SENT = /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_ADDRESS_UNREACHABLE|ERR_PROXY_CONNECTION_FAILED/;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };

const DAY = 86400000, CHECK_EVERY = 3 * DAY, FORGET_AFTER = 14 * DAY;
module.exports = function ({ dir, apiHost, siteHost, net, delay = 1500, busy: userBusy = () => false, low = false, resumeMs = 10000, lock = require('./seal').seal(null), log = () => {} }) {
  const file = (...p) => path.join(dir, ...p);
  /* 9 Dec 2026 (audit P0-5): every saved file is locked with this PC user's key (seal.js); old plain files still open */
  const raw = f => lock.open(fs.readFileSync(f)).toString('utf8');
  const read = f => { try { return JSON.parse(raw(f)); } catch (e) { if (e && e.code !== 'ENOENT') { log('unreadable ' + path.basename(f) + ': ' + e.message); try { fs.renameSync(f, f + '.corrupt'); } catch {} } return null; } };   /* 9 Dec 2026: a damaged file is kept as .corrupt, not overwritten */
  const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', lock.seal(Buffer.isBuffer(v) ? v : JSON.stringify(v))); fs.renameSync(f + '.tmp', f); };
  const reply = (text, status = 200) => new Response(text, { status, headers: { 'content-type': 'application/json', ...CORS } });
  const sessions = read(file('sessions.json')) || {};                      // sign-in (hashed) -> person's folder
  /* 9 Dec 2026 (audit P0-4): saved mail is shown only if the server said yes to this person in the last 3 days.
     A refused sign-in (401) only forgets that sign-in: the mail stays locked on disk until the person signs in again
     (an old key sent at start-up must not delete a year of saved mail). Mail of someone not let in for 14 days, or who signs out, is deleted. */
  const checked = read(file('checked.json')) || {};
  let checkedT = null; const saveChecked = () => { if (!checkedT) checkedT = setTimeout(() => { checkedT = null; try { write(file('checked.json'), checked); } catch {} }, 2000); };
  const ok = user => { const was = checked[user] || 0; checked[user] = Date.now(); if (Date.now() - was > 600000) saveChecked(); };
  const fresh3 = user => Date.now() - (checked[user] || 0) < CHECK_EVERY;
  const gone = new Set();                                                    // signed out during this run: late downloads are dropped
  const tokens = new Map();                                                  // person's folder -> newest sign-in seen (memory only, never on disk)
  const stores = new Map();
  const store = user => {
    if (!stores.has(user)) stores.set(user, read(file(user, 'list.json')) || { threads: {}, messages: {}, activity: {}, mailboxes: [], now: 0 });
    return stores.get(user);
  };
  const keyOf = (user, p) => { const { token, action, savedOnly, ...rest } = p; return file(user, action, h(JSON.stringify(rest, Object.keys(rest).sort())) + '.json'); };
  /* 1.8.7 (15 Dec 2026): attachments and pictures inside mails are kept ONCE per person (blobs.js). A mail's own file is
     only a pointer. Same file in 40 mails = 1 copy. Already-saved files are reused without downloading them again. */
  const B = require('./blobs');
  const BLOB_TYPES = new Set(['attachment', 'inlineImg']);
  const idxs = new Map();                                                     // person -> { map: {"name|bytes": [sha, mime]}, t }
  const idx = user => { if (!idxs.has(user)) idxs.set(user, { map: read(file(user, '_blobs', 'index.json')) || {}, t: null }); return idxs.get(user); };
  const idxSave = user => { const I = idx(user); if (!I.t) I.t = setTimeout(() => { I.t = null; try { write(file(user, '_blobs', 'index.json'), I.map); } catch {} }, 10000); };
  const blobBytes = new Map();                                                // person -> bytes in _blobs (counted at start, then kept up to date)
  /* save an answer for an attachment / picture: bytes once, pointer for the mail. Returns the NEW bytes put on disk. */
  function putBlob(user, f, text, mtime) {
    let j; try { j = JSON.parse(text); } catch { write(f, Buffer.from(text)); return Buffer.byteLength(text); }
    if (!j || typeof j.b64 !== 'string' || !j.b64) { write(f, Buffer.from(text)); return Buffer.byteLength(text); }
    const buf = Buffer.from(j.b64, 'base64'), s = B.sha(buf), bf = B.blobPath(file(user), s); recent.add(s);
    let added = 0;
    if (!fs.existsSync(bf)) { const packed = B.pack(buf, j.mime); write(bf, packed); added = packed.length; blobBytes.set(user, (blobBytes.get(user) || 0) + added); }
    if (mtime) { try { const st = fs.statSync(bf); if (st.mtimeMs < mtime) fs.utimesSync(bf, new Date(mtime), new Date(mtime)); } catch {} }
    write(f, { v: 2, sha: s, name: j.name, mime: j.mime, n: buf.length, ...(j.rebuilt ? { rebuilt: true } : {}) });   // write() turns it into JSON
    if (j.name && buf.length > 20000) { idx(user).map[j.name + '|' + buf.length] = [s, j.mime]; idxSave(user); }
    return added;
  }
  /* a saved file -> the text the page expects (a pointer is opened from its blob; null if the blob was cleared) */
  function savedText(user, f) {
    const t = raw(f);
    if (t.startsWith('{"v":2,')) { let j; try { j = JSON.parse(t); } catch { return null; } if (!B.isPtr(j)) return t; const e = B.expand(file(user), j, b => lock.open(b)); return e ? JSON.stringify(e) : null; }
    return t;
  }
  /* bug 104: a saved file leaves the PC when the last mail that had it is removed */
  const atts = m => m.attachments || m.att || [];                            // the desktop app gets them as att
  const doomed = new Map(), recent = new Set(); let sweepT = null;
  const forget = (user, f) => { try { if (fs.statSync(f).size < 1500) { const j = JSON.parse(raw(f)); if (B.isPtr(j)) { if (!doomed.has(user)) doomed.set(user, new Set()); doomed.get(user).add(j.sha); } } } catch {} fs.rmSync(f, { force: true }); };
  async function sweep() {
    sweepT = null; recent.clear();
    for (const [user, shas] of [...doomed]) { doomed.delete(user);
      for (const type of BLOB_TYPES) { let names = []; try { names = await fs.promises.readdir(file(user, type)); } catch {}
        for (const n of names) { if (!shas.size) break; const f = file(user, type, n);
          try { if ((await fs.promises.stat(f)).size < 1500) { const j = JSON.parse(raw(f)); if (B.isPtr(j)) shas.delete(j.sha); } } catch {} } }
      for (const s of shas) if (!recent.has(s)) try { const bf = B.blobPath(file(user), s), size = fs.statSync(bf).size; fs.rmSync(bf, { force: true }); blobBytes.set(user, Math.max(0, (blobBytes.get(user) || 0) - size)); } catch {} }
  }
  /* 9 Dec 2026 (P1-4): removing a conversation also removes its messages, activity, saved thread and attachment files */
  const drop = (user, s, k) => {
    const t = s.threads[k]; delete s.threads[k]; if (!t) return;
    const same = x => x.mailbox + '|' + x.gmail_thread_id === k;
    for (const [mk, m] of Object.entries(s.messages)) if (same(m)) {
      for (const a of atts(m)) if (a && a.name) { const ap = attP(m, a), { size, ...plain } = ap; for (const q of size ? [ap, plain] : [plain]) forget(user, keyOf(user, q)); }
      if (!sweepT) sweepT = setTimeout(() => sweep().catch(e => log('sweep: ' + e.message)), delay);
      delete s.messages[mk];
    }
    for (const [ak, a] of Object.entries(s.activity)) if (same(a)) delete s.activity[ak];
    try { fs.rmSync(keyOf(user, { action: 'thread', mailbox: t.mailbox, threadId: t.gmail_thread_id }), { force: true }); } catch {}
  };
  /* 9 Dec 2026 (audit P0-6): two files of the same name in one mail are saved apart, by size (the server picks by size too).
     A name used once keeps its old key, so nothing already saved is downloaded again. */
  const attP = (m, a) => { const p = { action: 'attachment', mailbox: m.mailbox, gmailId: m.gmail_id, name: a.name };
    if (a.size && atts(m).filter(x => x && x.name === a.name).length > 1) p.size = a.size; return p; };
  const merge = (user, j, full, check) => {   /* bug 75: only a normal check changes the sync details */
    const s = store(user);
    if (full && (j.threads || []).length) {   // a mail that moved away from this person must not stay on the PC list
      const got = new Set(j.threads.map(t => t.mailbox + '|' + t.gmail_thread_id)), oldest = Math.min(...j.threads.map(t => Date.parse(t.last_msg_at) || Date.now()));
      for (const [k, t] of Object.entries(s.threads)) if (!got.has(k) && Date.parse(t.last_msg_at) > oldest) drop(user, s, k);
    }
    /* 9 Dec 2026 (P1-5): mail older than 1 year leaves this PC */
    for (const [k, t] of Object.entries(s.threads)) if (Date.now() - (Date.parse(t.last_msg_at) || Date.now()) > YEAR) drop(user, s, k);
    for (const t of j.threads || []) s.threads[t.mailbox + '|' + t.gmail_thread_id] = t;
    for (const m of j.messages || []) s.messages[m.mailbox + '|' + m.gmail_id] = m;
    for (const a of j.activity || []) s.activity[[a.mailbox, a.gmail_thread_id, a.at, a.kind, a.user_id].join('|')] = a;
    if (check && j.mailboxes) s.mailboxes = j.mailboxes;
    if (check && j.history_days) s.history_days = j.history_days;
    if (check && j.now) s.now = j.now;
    saveLater(user);
  };
  /* 9 Dec 2026 (audit P1-7, step 1): the big list file is written in the background and at most once every 5 s,
     not in full on every check - so the window and tray no longer freeze while it is saved. */
  const dirty = new Set(); let saveT = null, saving = false;
  const saveLater = user => { dirty.add(user); if (!saveT) saveT = setTimeout(saveNow, LOW ? 120000 : 30000); };   /* 1.8.7: was 5 s - a 68 MB file rewritten that often wore the disk */
  async function saveNow() {
    saveT = null; if (saving) { saveT = setTimeout(saveNow, 1000); return; } saving = true;
    try { for (const u of [...dirty]) { dirty.delete(u); const s = stores.get(u); if (!s) continue; const f = file(u, 'list.json');
      await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f + '.tmp', lock.seal(JSON.stringify(s))); await fs.promises.rename(f + '.tmp', f); } }
    catch {} finally { saving = false; }
  }
  const saved = (user, p) => {
    if (p.action === 'list' || p.action === 'more') {
      const s = store(user); if (!Object.keys(s.threads).length) return null;
      let threads = Object.values(s.threads);
      if (p.action === 'more') {   /* bug 61: only the asked mailbox, one page, newest first */
        const box = String(p.box || '').toLowerCase();
        threads = threads.filter(t => Date.parse(t.last_msg_at) < p.before && (!box || String(t.mailbox).toLowerCase() === box))
          .sort((a, b) => Date.parse(b.last_msg_at) - Date.parse(a.last_msg_at)).slice(0, Number(p.limit) || 500);
      }
      const ids = new Set(threads.map(t => t.mailbox + '|' + t.gmail_thread_id)), of = o => Object.values(o).filter(x => ids.has(x.mailbox + '|' + x.gmail_thread_id));
      return JSON.stringify({ threads, messages: of(s.messages), activity: of(s.activity), mailboxes: s.mailboxes, history_days: s.history_days, now: s.now });
    }
    try { return savedText(user, keyOf(user, p)); } catch { return null; }
  };

  // Signed out or refused by the server: this person's saved mail is deleted from the PC.
  const wipe = u => { if (!u) return; gone.add(u); log('saved mail deleted for ' + u); dirty.delete(u); stores.delete(u); fs.rmSync(file(u), { recursive: true, force: true }); try { fs.rmSync(file('_img'), { recursive: true, force: true }); } catch {}   /* 1.8.5: saved pictures leave with the mail */
    for (const [k, v] of Object.entries(sessions)) if (v === u) delete sessions[k];
    delete checked[u]; tokens.delete(u); write(file('checked.json'), checked);
    write(file('sessions.json'), sessions); for (const L of [hot, cold]) for (let i = L.length - 1; i >= 0; i--) if (L[i].user === u) { waiting.delete(L[i].k); bytes.known -= L[i].est; L.splice(i, 1); } };
  // 401: only this sign-in is forgotten; the saved mail stays locked until the person signs in again.
  const refuse = (tk, u) => { if (sessions[tk]) { delete sessions[tk]; write(file('sessions.json'), sessions); log('sign-in refused for ' + (u || '?')); }
    if (u && tokens.get(u) && h(tokens.get(u)) === tk) tokens.delete(u); };
  // At start: people not let in for 14 days (removed or left) lose the mail saved on this PC.
  const forgetOld = () => { try { for (const n of fs.readdirSync(dir, { withFileTypes: true })) if (n.isDirectory() && /^[0-9a-f]{16}$/.test(n.name) && Date.now() - (checked[n.name] || 0) > FORGET_AFTER) {
    if (!checked[n.name]) { checked[n.name] = Date.now(); saveChecked(); continue; }   // folder from before 1.8.1: the clock starts now
    wipe(n.name); } } catch {} };

  async function api(req) {
    if (req.method === 'OPTIONS') return net(req).catch(() => new Response(null, { status: 204, headers: CORS }));
    const body = Buffer.from(await req.arrayBuffer());
    const send = () => net(new Request(req.url, { method: req.method, headers: req.headers, body: body.length ? body : undefined }));
    let p; try { p = JSON.parse(body.toString()); } catch { return send(); }
    const tk = p.token ? h(p.token) : '';
    let user = sessions[tk];
    if (user && p.token) tokens.set(user, p.token);
    if (p.action === 'logout') { wipe(user); delete sessions[tk]; write(file('sessions.json'), sessions); return send(); }
    const may = user && fresh3(user);   // saved copy may be shown
    if (may && KEEP_FIRST.has(p.action)) { const c = saved(user, p); if (c) return reply(c); }
    /* Work offline: only what is saved on this PC, never the internet */
    if (p.savedOnly) { const c = may && KEEP.has(p.action) ? saved(user, p) : null;
      return reply(c || JSON.stringify({ error: 'Working offline - this is not saved on this PC. Press Go online to get it.' })); }
    // Open from this PC straight away. The server is asked quietly; the app's next check brings the changes.
    if (may && p.action === 'list' && !p.since) {
      const c = saved(user, p);
      if (c) {
        send().then(async r => { if (r.status === 403 && /deactivated/i.test(await r.clone().text().catch(() => ''))) wipe(user); else if (r.status === 401) refuse(tk, user); else if (r.ok) { const j = await r.json(); if (!j.error) { ok(user); merge(user, j, true, true); download(user, new URL(req.url), p.token, j); } } }).catch(() => {});
        return reply(c);
      }
    }
    if (may && p.action === 'more') { const r = (store(user).reached || {})[p.box]; if (r && p.before > r) { const c = saved(user, p); if (c) return reply(c); } }
    let res, err;
    try { res = await send(); } catch (e) { err = e; }
    if (p.action === 'send' && err && user && NOT_SENT.test(String(err.message))) {
      const { token, ...mail } = p;
      /* 9 Dec 2026 (audit P0-5): the sign-in is never written in the Outbox; the newest one is added when it goes */
      write(file('outbox', h(user + JSON.stringify(mail)) + '.json'), { url: req.url, p: mail, user, at: Date.now() });   // same mail twice = one copy
      return reply(JSON.stringify({ error: 'No internet. Saved in Outbox, it will go by itself. Do not send it again' }));
    }
    if (res && res.status === 401 && tk) refuse(tk, user);
    /* 9 Dec 2026 (audit P0-4): the server says this person is deactivated (403) - their saved mail leaves this PC at once */
    if (res && res.status === 403 && user) { const t = await res.clone().text().catch(() => ''); if (/deactivated/i.test(t)) wipe(user); }
    if (res && res.ok && user) ok(user);
    if (!res || res.status >= 500) {                                        // no internet, or the office server is off
      const c = user && KEEP.has(p.action) ? (may ? saved(user, p) : null) : null;
      if (!c && user && !may && KEEP.has(p.action) && err) return reply(JSON.stringify({ error: 'No internet. Mail saved on this PC opens again after the app reaches the server once (checked every 3 days).' }));
      if (c) return reply(c);
      if (err) throw err;
      return res;
    }
    if (!res.ok || !(KEEP.has(p.action) || p.action === 'login')) return res;
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      if (j && !j.error) {
        const me = j.me || j.user;
        if (me && me.id) { user = h(me.id).slice(0, 16); gone.delete(user); ok(user); const t = j.token || p.token; if (t) { tokens.set(user, t); sessions[h(t)] = user; write(file('sessions.json'), sessions); } }
        if (user) {
          if (p.action === 'list' || p.action === 'more') {
            if (p.action === 'more') { const s = store(user); s.reached = s.reached || {}; s.reached[p.box] = Math.min(s.reached[p.box] || p.before, p.before); saveLater(user); }
            merge(user, j, p.action === 'list' && !p.since, p.action === 'list'); download(user, new URL(req.url), p.token, j, p.action === 'list' && !!p.since); }
          else if (KEEP.has(p.action) && !j.partial) { if (BLOB_TYPES.has(p.action)) putBlob(user, keyOf(user, p), text); else write(keyOf(user, p), Buffer.from(text)); }
        }
      }
    } catch {}
    return reply(text, res.status);
  }

  /* 1.8.5 (9 Dec 2026): saving mail on this PC is FAST and NEW MAIL GOES FIRST.
     - two lanes: mail of the last 2 days (and every new mail the app receives) is saved first, always, even while the person works;
       older mail follows, newest first.
     - several at a time: 4 when nobody is using the PC, 1 while somebody is working (it never stops completely any more -
       1.8.0-1.8.4 stopped while the app was in use, so on a busy PC it said 12, 14, 35 hours left).
     - progress like Outlook: how many, how many MB of how many, time left from the real speed. */
  const RECENT = 2 * DAY;
  const hot = [], cold = [], waiting = new Set(); let busy = false, running = 0, done = 0, failsRow = 0;
  const bytes = { done: 0, known: 0, threadAvg: 60000, startAt: 0, windowBytes: [], spent: 0 };
  const fresh = q => { try { const m = fs.statSync(keyOf(q.user, q.p)).mtimeMs; return !q.stamp || m >= Date.parse(q.stamp); } catch { return false; } };
  const add = (q, front) => { const k = keyOf(q.user, q.p); if (waiting.has(k) || fresh(q)) return; waiting.add(k); q.k = k;
    q.est = q.p.action === 'attachment' ? (+q.size || 0) : 0; bytes.known += q.est;
    q.front = !!front; if (front) hot.push(q); else cold.push(q); };
  const left = () => hot.length + cold.length;
  function download(user, url, token, j, isNew) {
    const api = url.origin + url.pathname.replace(/\/rugs-mail(-list)?$/, '/rugs-mail');
    const now = Date.now(), at = t => Date.parse(t.last_msg_at) || 0;
    const recent = new Map((j.threads || []).filter(t => now - at(t) < YEAR).map(t => [t.mailbox + '|' + t.gmail_thread_id, t]));
    const ord = [...recent.values()].sort((x, y) => at(y) - at(x));                               // newest first
    for (const t of ord) add({ user, api, token, stamp: t.last_msg_at, p: { action: 'thread', mailbox: t.mailbox, threadId: t.gmail_thread_id } }, isNew || now - at(t) < RECENT);
    for (const m of j.messages || []) { const t = recent.get(m.mailbox + '|' + m.gmail_thread_id); if (!t) continue;
      for (const a of m.attachments || []) if (a && a.name) add({ user, api, token, size: a.size, p: attP(m, a) }, isNew || now - at(t) < RECENT); }
    cold.sort((x, y) => (Date.parse(y.stamp || 0) || 0) - (Date.parse(x.stamp || 0) || 0));
    run();
  }
  /* 30 Dec 2026 LOW-POWER (weak PCs): while the person works nothing is saved ahead (0 workers); when the PC is idle only 1 worker, slowly.
     The normal PC keeps 1 while busy and 4 when idle. Nothing is dropped: the waiting list stays and starts again by itself. */
  let LOW = !!low;
  const width = () => LOW ? (userBusy() ? 0 : 1) : userBusy() ? 1 : 4;              // how many at once
  const gap = () => LOW ? (userBusy() ? 3000 : 400) : userBusy() ? 600 : 80;       // pause between two files of one worker (ms)
  setInterval(() => { if (LOW && left() && !running && !userBusy()) run(); }, resumeMs).unref();   // paused workers start again when the PC is free
  function run() {
    if (!bytes.startAt && left()) bytes.startAt = Date.now();
    busy = left() > 0 || running > 0;
    while (running < width() && left()) { running++; worker().finally(() => { running--; if (left()) run(); else if (!running) finish(); }); }
  }
  function finish() { waiting.clear(); done = 0; bytes.done = 0; bytes.known = 0; bytes.startAt = 0; bytes.windowBytes = []; failsRow = 0; busy = false; }
  async function worker() {
    while (left()) {
      if (running > width()) return;                     // the person started working: fewer workers
      const q = hot.length ? hot.shift() : cold.shift();
      waiting.delete(q.k); bytes.known -= q.est;
      if (fresh(q)) { done++; continue; }
      /* 1.8.7: a file this PC already has (same name and size, e.g. the same PDF in a reply) is not downloaded again */
      if (q.p.action === 'attachment' && q.size > 20000) { const hit = idx(q.user).map[q.p.name + '|' + q.size];
        if (hit && fs.existsSync(B.blobPath(file(q.user), hit[0]))) { recent.add(hit[0]); try { write(q.k, { v: 2, sha: hit[0], name: q.p.name, mime: hit[1], n: +q.size }); done++; continue; } catch {} } }
      /* 1.8.7: older mail's attachments stop being saved ahead when this person's saved files reach the limit (they still open online) */
      if (q.p.action === 'attachment' && !q.front && (blobBytes.get(q.user) || 0) >= budget()) { done++; continue; }
      try {
        const tok = tokens.get(q.user) || q.token;   // the newest sign-in, not the one from when the mail was queued
        const r = await net(new Request(q.api, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...q.p, token: tok }) }));
        if (r.status === 403 && /deactivated/i.test(await r.clone().text().catch(() => ''))) { wipe(q.user); continue; }
        if (r.status === 401) { refuse(h(tok), q.user); for (const L of [hot, cold]) for (let i = L.length - 1; i >= 0; i--) if (L[i].user === q.user) { waiting.delete(L[i].k); bytes.known -= L[i].est; L.splice(i, 1); } continue; }
        const text = await r.text();
        if (r.ok && !gone.has(q.user)) { const j = JSON.parse(text); if (!j.error && !j.partial) {
          if (q.p.action === 'attachment') { putBlob(q.user, q.k, text);
            if (q.p.size) { const { size, ...plain } = q.p, pf = keyOf(q.user, plain); if (!fs.existsSync(pf)) { try { fs.copyFileSync(q.k, pf); } catch {} } } }
          else write(q.k, Buffer.from(text)); }
          failsRow = 0;
          const n = Buffer.byteLength(text); bytes.done += n; bytes.windowBytes.push([Date.now(), n]);
          if (q.p.action === 'thread') bytes.threadAvg = Math.round(bytes.threadAvg * 0.9 + n * 0.1); }
        else if (r.status >= 500 || r.status === 429) failsRow++;
      } catch { failsRow++; }
      done++;
      if (failsRow >= 5) { for (const L of [hot, cold]) { for (const x of L) waiting.delete(x.k); L.length = 0; } bytes.known = 0; return; }   // server or internet is down: try again after the next receive
      if (running < width()) run();                   // the person stopped working: speed up again at once
      await new Promise(ok => setTimeout(ok, failsRow ? 3000 : gap()));
    }
  }
  /* what is left, in bytes: files we know the size of + mails at the average mail size seen so far */
  function progressNow() {
    const td = tidy.on ? { done: tidy.done, total: tidy.total, gbFreed: tidy.freed / 1073741824 } : null;
    const n = left() + running; if (!n) return td ? { tidy: td } : null;
    const threadsLeft = hot.concat(cold).filter(q => q.p.action === 'thread').length;
    const remain = bytes.known + threadsLeft * bytes.threadAvg;
    const cut = Date.now() - 60000; bytes.windowBytes = bytes.windowBytes.filter(x => x[0] >= cut);
    const recentB = bytes.windowBytes.reduce((s, x) => s + x[1], 0), span = Math.max(5, Math.min(60, (Date.now() - Math.max(bytes.startAt, cut)) / 1000));
    const rate = recentB / span;                                                 // bytes per second over the last minute
    const minutes = rate > 0 ? Math.ceil(remain / rate / 60) : null;
    return { tidy: td, done, total: done + n, newFirst: hot.length, mbDone: bytes.done / 1048576, mbTotal: (bytes.done + remain) / 1048576, minutes, working: userBusy() };
  }

  /* 9 Dec 2026 (audit P0-5): files saved before 1.8.1 are locked once, slowly in the background (one file at a time) */
  async function migrate(pause = () => new Promise(r => setTimeout(r, 20))) {
    if (!lock.on) return 0; let n = 0;
    const walk = async d => { let es; try { es = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) { const f = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== '_app') await walk(f); continue; }
        if (!/\.json$/.test(e.name)) continue;
        try { const b = await fs.promises.readFile(f); if (lock.locked(b)) continue; await fs.promises.writeFile(f + '.tmp', lock.seal(b)); await fs.promises.rename(f + '.tmp', f); n++; } catch {}
        while (userBusy()) await new Promise(r => setTimeout(r, 5000));
        await pause(); } };
    await walk(dir); if (n) log('locked ' + n + ' old saved files'); return n;
  }
  const list = d => { try { return fs.readdirSync(file(d)).filter(f => f.endsWith('.json')); } catch { return []; } };
  let flushing = false;
  async function flush(notify = () => {}) {
    if (flushing) return; flushing = true;
    try {   /* bug 37: whatever goes wrong, the next round must still run */
    /* 9 Dec 2026 (P1-2): a mail still marked .sending was cut off mid-send - it may have gone, so it is never sent again by itself */
    for (const n of (() => { try { return fs.readdirSync(file('outbox')).filter(x => x.endsWith('.sending')); } catch { return []; } })()) {
      try { const m = read(file('outbox', n)); if (m) { write(file('outbox-failed', n.replace(/\.sending$/, '')), { ...m, problem: 'sending was interrupted - check Sent before sending again' }); notify(`Outbox mail "${m.p.subject}": check Sent before sending again`); }
      fs.rmSync(file('outbox', n), { force: true }); } catch (e) { log('outbox: ' + e.message); }
    }
    for (const name of list('outbox')) { try {
      const f0 = file('outbox', name), m = read(f0); if (!m) continue;
      const token = (m.user && tokens.get(m.user)) || m.p.token;   // older Outbox files still carry one
      if (!token) continue;                                          // wait until the person has signed in on this run
      const f = f0 + '.sending'; try { fs.renameSync(f0, f); } catch { continue; }
      let problem;
      try {
        const r = await net(new Request(m.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...m.p, token }) }));
        /* 9 Dec 2026 (audit P1-3): sign-in ended - the mail stays in the Outbox and goes after the next sign-in */
        if (r.status === 401) { if (m.user) tokens.delete(m.user); try { fs.renameSync(f, f0); } catch {} continue; }
        /* bug 38: today's WhatsApp code not yet typed - the mail waits, it has not failed */
        if (r.status === 423) { try { fs.renameSync(f, f0); } catch {} continue; }
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) problem = j.error || 'server error ' + r.status;
        else if (!j.messageId) problem = 'the server answer could not be read - check Sent before sending again';   /* bug 36 */
      } catch (e) { if (NOT_SENT.test(String(e.message))) { try { fs.renameSync(f, f0); } catch {} break; } problem = 'connection broke, check Sent before sending again'; }
      if (problem) { write(file('outbox-failed', name), { ...m, problem }); notify(`Outbox mail "${m.p.subject}" not sent: ${problem}`); }
      else notify(`Outbox mail "${m.p.subject}" sent`);
      fs.rmSync(f, { force: true });
    } catch (e) { log('outbox: ' + e.message); } }
    } finally { flushing = false; }
  }
  const outbox = () => ['outbox', 'outbox-failed'].flatMap(d => list(d).map(n => read(file(d, n))).filter(Boolean)
    .map(m => `${d === 'outbox' ? 'Waiting' : 'NOT SENT'}: ${m.p.subject || '(no subject)'}  to  ${m.p.to}${m.problem ? '  (' + m.problem + ')' : ''}`));
  /* 9 Dec 2026 (audit P1-3): the Outbox window lists, opens, retries and deletes these */
  const okId = id => /^(outbox|outbox-failed)\/[0-9a-f]{40}\.json$/.test(String(id));
  const outboxItems = () => ['outbox', 'outbox-failed'].flatMap(d => list(d).map(n => { const m = read(file(d, n)); if (!m) return null; const { token, ...p } = m.p || {};
    return { id: d + '/' + n, waiting: d === 'outbox', subject: p.subject || '(no subject)', to: p.to || '', cc: p.cc || '', at: m.at || 0, problem: m.problem || '', p }; }).filter(Boolean));
  const outboxRetry = id => { if (!okId(id)) return false; const [d, n] = id.split('/'); const m = read(file(d, n)); if (!m) return false;
    const { problem, ...rest } = m; write(file('outbox', n), rest); if (d !== 'outbox') fs.rmSync(file(d, n), { force: true }); return true; };
  const outboxDelete = id => { if (!okId(id)) return false; const [d, n] = id.split('/'); fs.rmSync(file(d, n), { force: true }); return true; };

  // The app's own page files: newest from the internet, saved copy when offline.
  async function site(req) {
    const u = new URL(req.url), f = file('_app', h(u.pathname));
    try {
      const r = await net(req);
      if (r.status !== 200) return r;
      const buf = Buffer.from(await r.arrayBuffer());
      /* 9 Dec 2026 (audit P2-3): the page keeps the server's own headers (security policy, cache), online and offline */
      const head = {}; r.headers.forEach((v, k) => { if (!/^(content-encoding|content-length|transfer-encoding|connection|set-cookie)$/i.test(k)) head[k] = v; });
      if (!head['content-type']) head['content-type'] = 'text/html';
      try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); write(f + '.type', head); } catch (e) { log('page not saved: ' + e.message); }   /* 9 Dec 2026 (P2-4): disk full must not serve the old page */
      return new Response(buf, { headers: head });
    } catch (e) {
      try { const t = read(f + '.type'); return new Response(fs.readFileSync(f), { headers: typeof t === 'string' ? { 'content-type': t } : t }); } catch { throw e; }
    }
  }

  /* 1.8.5: PICTURES IN MAILS. A picture a mail has shown once is kept on this PC (locked like the rest), so on a weak or
     broken line the mail still shows it instead of a broken box (Shubham / Jatin, 9 Dec). The saved copy is used first
     (pictures in a sent mail do not change), up to 5 MB each; pictures not shown for 60 days are removed. Nothing is
     fetched for mails nobody opened (some pictures tell the sender that the mail was read). */
  const PIC_MAX = (low ? 2 : 5) * 1048576, PIC_DAYS = (low ? 14 : 60) * DAY;
  async function pic(req) {
    const f = file('_img', h(req.url));
    try { const b = lock.open(fs.readFileSync(f)); const t = read(f + '.type'); try { const n = new Date(); fs.utimesSync(f, n, n); } catch {}
      return new Response(b, { headers: { 'content-type': typeof t === 'string' ? t : 'image/png', 'cache-control': 'max-age=86400' } }); } catch {}
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 60000);
    try {
      const r = await net(new Request(req.url, { method: 'GET', headers: req.headers, signal: ctl.signal }));
      const type = r.headers.get('content-type') || '';
      if (r.status !== 200 || !/^image\//i.test(type)) return r;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length && buf.length <= PIC_MAX) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', lock.seal(buf)); fs.renameSync(f + '.tmp', f); write(f + '.type', type); } catch (e) { log('picture not saved: ' + e.message); } }
      return new Response(buf, { status: 200, headers: { 'content-type': type } });
    } finally { clearTimeout(to); }
  }
  const prunePics = () => { try { const d = file('_img'); for (const n of fs.readdirSync(d)) { const f = path.join(d, n); try { if (Date.now() - fs.statSync(f).mtimeMs > PIC_DAYS) fs.rmSync(f, { force: true }); } catch {} } } catch {} };

  /* 1.8.7: DISK LIMIT. Saved attachments of one person stop growing at 15 GB, and nothing more is saved ahead when the
     drive has less than 10 GB free. Over the limit, the files not opened for the longest time are removed first (they
     open again from the server when needed). New mail (last 2 days) is always saved. */
  const GB = 1073741824, LIMIT = 15 * GB, KEEP_FREE = 10 * GB;
  const freeBytes = () => { try { const f = fs.statfsSync(dir); return f.bavail * f.bsize; } catch { return Infinity; } };
  const budget = () => (freeBytes() < KEEP_FREE ? 0 : LIMIT);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const people = () => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && /^[0-9a-f]{16}$/.test(e.name)).map(e => e.name); } catch { return []; } };
  async function blobList(u) { const out = [], root = file(u, '_blobs');
    let ds; try { ds = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return out; }
    for (const d of ds) if (d.isDirectory()) { let fs2; try { fs2 = await fs.promises.readdir(path.join(root, d.name)); } catch { continue; }
      for (const n of fs2) { if (!/^[0-9a-f]{64}$/.test(n)) continue; try { const st = await fs.promises.stat(path.join(root, d.name, n)); out.push({ f: path.join(root, d.name, n), size: st.size, t: st.mtimeMs }); } catch {} } }
    return out; }
  async function evict(u) {
    const lim = Math.min(LIMIT, (blobBytes.get(u) || 0) + Math.max(0, freeBytes() - KEEP_FREE));
    if ((blobBytes.get(u) || 0) <= lim) return 0;
    const all = (await blobList(u)).sort((a, b) => a.t - b.t); let total = all.reduce((x, b) => x + b.size, 0), freed = 0;
    for (const b of all) { if (total <= lim * 0.9) break; try { await fs.promises.rm(b.f, { force: true }); total -= b.size; freed += b.size; } catch {} }
    blobBytes.set(u, total); if (freed) log('disk limit: removed ' + Math.round(freed / 1048576) + ' MB of least-used saved files for ' + u); return freed;
  }
  /* 1.8.7: one-time TIDY of what 1.8.6 and older saved: every old full copy is turned into one blob + pointer, the copies
     the same file had in other mails become pointers to that one blob, and left-over .tmp / .corrupt files are removed.
     Runs in the background, slower while the person works, safe to stop at any time (each file is swapped in one step). */
  const tidy = { on: false, done: 0, total: 0, freed: 0 };
  async function compact() {
    if (tidy.on) return; tidy.on = true; tidy.freed = 0; const t0 = Date.now();
    try {
      for (const u of people()) blobBytes.set(u, (await blobList(u)).reduce((x, b) => x + b.size, 0));
      const todo = [];
      for (const u of people()) for (const ty of BLOB_TYPES) { let ns; try { ns = await fs.promises.readdir(file(u, ty)); } catch { continue; }
        for (const n of ns) { const f = file(u, ty, n);
          if (/\.(tmp|corrupt)$/.test(n)) { try { const st = await fs.promises.stat(f); if (Date.now() - st.mtimeMs > DAY) { await fs.promises.rm(f, { force: true }); tidy.freed += st.size; } } catch {} continue; }
          if (n.endsWith('.json')) todo.push([u, f]); } }
      for (const u of people()) for (const n of ['list.json.corrupt', 'list.json.tmp']) { const f = file(u, n); try { const st = await fs.promises.stat(f); if (Date.now() - st.mtimeMs > DAY) { await fs.promises.rm(f, { force: true }); tidy.freed += st.size; } } catch {} }
      tidy.total = todo.length; tidy.done = 0;
      for (const [u, f] of todo) {
        if (gone.has(u)) { tidy.done++; continue; }
        try { const st = await fs.promises.stat(f);
          if (st.size > 1500) { const text = raw(f); if (!text.startsWith('{"v":2,')) { const added = putBlob(u, f, text, st.mtimeMs); const after = (await fs.promises.stat(f)).size; tidy.freed += st.size - after - added; } } } catch {}
        tidy.done++;
        await sleep(userBusy() ? 150 : 2);
      }
      for (const u of people()) tidy.freed += await evict(u);
      log('tidy done: ' + tidy.total + ' saved files checked, ' + (tidy.freed / GB).toFixed(1) + ' GB freed in ' + Math.round((Date.now() - t0) / 60000) + ' min');
    } catch (e) { log('tidy stopped: ' + (e && e.message || e)); }
    finally { tidy.on = false; }
  }
  setTimeout(() => { compact().catch(() => {}); }, low ? 300000 : 90000);                    // 1.5 min after start, every start (quick when nothing is left to do)
  setInterval(() => { for (const u of people()) evict(u).catch(() => {}); }, 6 * 3600000);

  forgetOld(); setTimeout(prunePics, low ? 600000 : 120000);
  return {
    handle(req) {
      const host = new URL(req.url).host;
      if (host === apiHost) return api(req);
      if (host === siteHost && req.method === 'GET') return site(req);
      if (req.method === 'GET' && /^https?:/.test(req.url) && (/\bimage\//.test(req.headers.get('accept') || '') && !/text\/html/.test(req.headers.get('accept') || ''))) return pic(req);
      return net(req);
    },
    flush, outbox, outboxItems, outboxRetry, outboxDelete, saveNow, migrate, compact, tidyNow: () => ({ ...tidy }),
    signedIn: () => tokens.size > 0,
    saveAllNow() { clearTimeout(saveT); saveT = null; clearTimeout(checkedT); checkedT = null; try { write(file('checked.json'), checked); } catch {} for (const u of [...dirty]) { dirty.delete(u); const s = stores.get(u); if (s) try { write(file(u, 'list.json'), s); } catch {} } },   // on quit: written before the app closes
    setLow: v => { LOW = !!v; if (!LOW) run(); }, isLow: () => LOW,
    idle: () => !busy,
    progress: progressNow
  };
};
