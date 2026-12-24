// "My mail as an Outlook PST": gathers this person's saved mail, then classic Outlook writes the .pst (pst.ps1).
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), { spawn } = require('child_process');
const h = s => crypto.createHash('sha1').update(String(s)).digest('hex');
let lock = require('./seal').seal(null);   // 9 Dec 2026 (audit P0-5): saved mail is locked; the key comes from main.js
const read = f => { try { return JSON.parse(lock.open(fs.readFileSync(f)).toString('utf8')); } catch { return null; } };
const useKey = hex => { lock = require('./seal').seal(hex ? Buffer.from(hex, 'hex') : null); };
const key = (dir, user, action, rest) => path.join(dir, user, action, h(JSON.stringify(rest, Object.keys(rest).sort())) + '.json');
const safe = n => (path.basename(String(n).replace(/\\/g, '/')).replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'file').slice(-120);

// Writes manifest.json + attachment files into `work`. Only this person's own mailbox.
function prepare(dir, token, mailbox, work, keyHex) {
  if (keyHex !== undefined) useKey(keyHex);
  const user = (read(path.join(dir, 'sessions.json')) || {})[h(token)];
  const list = user && read(path.join(dir, user, 'list.json'));
  if (!list) throw new Error('No mail is saved on this PC yet. Wait for saving to finish, then try again.');
  const mine = String(mailbox).toLowerCase(), subject = {}, threads = {}, items = [];
  for (const t of Object.values(list.threads)) subject[t.mailbox + '|' + t.gmail_thread_id] = t.subject || '';
  let short = 0, noFile = 0, n = 0;
  for (const m of Object.values(list.messages)) {
    if (String(m.mailbox).toLowerCase() !== mine) continue;
    const k = m.mailbox + '|' + m.gmail_thread_id;
    if (!(k in threads)) threads[k] = (read(key(dir, user, 'thread', { mailbox: m.mailbox, threadId: m.gmail_thread_id })) || {}).messages || [];
    const full = threads[k].find(x => x.gmail_id === m.gmail_id && !x.light);
    if (!full) short++;
    const atts = [];
    const list86 = m.attachments || m.att || [];   /* bug 86: saved mail carries them as att */
    for (const a of list86) {
      if (!a || !a.name) continue;
      /* 9 Dec 2026 (audit P0-6): same name twice in one mail -> each file by its own size (as offline.js saves it) */
      const plain = { mailbox: m.mailbox, gmailId: m.gmail_id, name: a.name }, dup = a.size && list86.filter(x => x && x.name === a.name).length > 1;
      const got = (dup && read(key(dir, user, 'attachment', { ...plain, size: a.size }))) || read(key(dir, user, 'attachment', plain));
      /* 1.8.7: a saved attachment may be a pointer to the one shared copy (blobs.js) */
      if (got && got.v === 2) { const e = require('./blobs').expand(path.join(dir, user), got, b => lock.open(b)); if (e) Object.assign(got, e); }
      if (!got || !got.b64) { noFile++; continue; }
      const f = path.join(work, 'a', String(++n), safe(a.name));
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(got.b64, 'base64')); atts.push(f);
    }
    items.push({ folder: String(m.from_email).toLowerCase() === mine ? 'Sent' : 'Inbox', subject: subject[k] || '', from: m.from_name || m.from_email || '', email: m.from_email || '',
      to: m.to_text || '', cc: m.cc_text || '', date: m.sent_at, html: (full && full.body_html) || '', text: (full && full.body_text) || m.body_text || '', atts });
  }
  if (!items.length) throw new Error('No saved mail found for ' + mailbox + '.');
  fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(items));
  return { count: items.length, short, noFile };
}

let child = null;   /* 9 Dec 2026 (P1-10): the running export, so quitting the app can stop it */
function stop() { try { if (child) child.kill(); } catch {} child = null; }
function cleanOld() { try { for (const n of fs.readdirSync(os.tmpdir())) if (n.startsWith('rzpst-')) fs.rmSync(path.join(os.tmpdir(), n), { recursive: true, force: true }); } catch {} }
/* 9 Dec 2026 (audit P1-8): the heavy part (reading every saved mail and writing the attachment files) runs in a
   background thread, so the app never shows "Not responding"; free disk space is checked first. */
function freeBytes(p) { try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return Infinity; } }
function needBytes(dir, token, mailbox) {
  const user = (read(path.join(dir, 'sessions.json')) || {})[h(token)], list = user && read(path.join(dir, user, 'list.json'));
  if (!list) return 0; const mine = String(mailbox).toLowerCase(); let n = 0;
  for (const m of Object.values(list.messages)) if (String(m.mailbox).toLowerCase() === mine) { n += 20000; for (const a of m.attachments || m.att || []) n += Number(a && a.size) || 0; }
  return n * 2 + 200 * 1048576;   // attachments copied once for Outlook + the PST itself, plus 200 MB room
}
function prepareInBackground(dir, token, mailbox, work, keyHex) {
  const { Worker } = require('worker_threads');
  const code = `const { parentPort, workerData: w } = require('worker_threads');
    try { parentPort.postMessage({ ok: require(w.lib).prepare(w.dir, w.token, w.mailbox, w.work, w.keyHex) }); } catch (e) { parentPort.postMessage({ err: e.message }); }`;
  return new Promise((ok, no) => {
    let t; try { t = new Worker(code, { eval: true, workerData: { lib: __filename, dir, token, mailbox, work, keyHex } }); }
    catch { try { return ok(prepare(dir, token, mailbox, work, keyHex)); } catch (e) { return no(e); } }   // no thread available: do it here
    t.once('message', r => r.err ? no(new Error(r.err)) : ok(r.ok));
    t.once('error', no);
    t.once('exit', c => { if (c) no(new Error('Preparing the Outlook file stopped (code ' + c + ')')); });
  });
}
function make({ dir, token, mailbox, outDir, onProgress, keyHex = '' }) {
  useKey(keyHex);
  const need = needBytes(dir, token, mailbox), free = Math.min(freeBytes(os.tmpdir()), freeBytes(path.parse(outDir).root || outDir));
  if (free < need) return Promise.reject(new Error('Not enough free disk space for the Outlook file: about ' + Math.ceil(need / 1073741824) + ' GB is needed, ' + (free / 1073741824).toFixed(1) + ' GB is free. Free some space and try again.'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rzpst-'));
  const clean = () => fs.rmSync(work, { recursive: true, force: true });
  return prepareInBackground(dir, token, mailbox, work, keyHex).then(info => new Promise((ok, no) => {
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-');
    const pst = path.join(outDir, safe(`Rugs Email ${mailbox} ${stamp}.pst`));
    const script = path.join(work, 'pst.ps1');
    fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'pst.ps1')));   // PowerShell cannot read inside the app package
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Manifest', path.join(work, 'manifest.json'), '-Pst', pst], { windowsHide: true });
    child = p;
    let err = '', bad = 0;
    p.stdout.on('data', d => { for (const l of String(d).split('\n')) { const x = l.match(/^P (\d+)/); if (x) onProgress(+x[1], info.count); const f = l.match(/^F (\d+)/); if (f) bad = +f[1]; } });
    p.stderr.on('data', d => { err += d; });
    p.on('error', no);
    p.on('close', c => { child = null; }); p.on('close', c => c === 0 ? ok({ ...info, bad, pst }) : no(new Error('Classic Outlook could not make the file. ' + err.trim().slice(0, 300))));
  })).finally(clean);
}
module.exports = { make, prepare, stop, cleanOld };
