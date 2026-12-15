// 1.8.7 test: attachments are kept ONCE (blobs), old duplicate copies are turned into pointers, the page gets the same answer.
// Run: node test/test-blobs.js   (from the desktop repo)
const off = require('../offline.js'), B = require('../blobs.js'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rzb'));
const lock = require('../seal.js').seal(crypto.randomBytes(32));
const DAYm = 86400000, now = Date.now();
let attCalls = 0;
const pdf = crypto.randomBytes(300000), csv = Buffer.from('PO,qty,colour\n'.repeat(20000));
const answer = (name, buf, mime) => JSON.stringify({ name, mime, b64: buf.toString('base64') });
const threads = [], messages = [];
for (let i = 0; i < 6; i++) {
  threads.push({ mailbox: 'tp@x', gmail_thread_id: 't' + i, last_msg_at: new Date(now - (5 + i) * DAYm).toISOString() });
  messages.push({ mailbox: 'tp@x', gmail_id: 'm' + i, gmail_thread_id: 't' + i, attachments: [{ name: 'Catalogue SS27.pdf', size: pdf.length, mime: 'application/pdf' }] });
}
messages[0].attachments.push({ name: 'order.csv', size: csv.length, mime: 'text/csv' });
const net = async r => {
  const p = JSON.parse(await r.text());
  if (p.action === 'login') return new Response(JSON.stringify({ me: { id: 'u1' }, token: 'TK' }));
  if (p.action === 'list') return new Response(JSON.stringify({ threads, messages, activity: [] }));
  if (p.action === 'attachment') { attCalls++; await new Promise(o => setTimeout(o, 20)); return new Response(p.name.endsWith('.csv') ? answer(p.name, csv, 'text/csv') : answer(p.name, pdf, 'application/pdf')); }
  return new Response(JSON.stringify({ ok: 1, messages: [] }));
};
const ok = (n, c, why = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' - ' + why)); if (!c) process.exitCode = 1; };
const S = off({ dir, apiHost: 'api.x', siteHost: 'site.x', net, lock });
const call = b => S.handle(new Request('https://api.x/rugs-mail', { method: 'POST', body: JSON.stringify(b) }));
const walk = d => { let o = []; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); o = o.concat(e.isDirectory() ? walk(f) : [f]); } } catch {} return o; };
const du = d => walk(d).reduce((s, f) => s + fs.statSync(f).size, 0);

(async () => {
  await (await call({ action: 'login' })).text();
  await (await call({ action: 'list', token: 'TK' })).text();
  for (let i = 0; i < 100 && S.progress(); i++) await new Promise(o => setTimeout(o, 100));
  const user = fs.readdirSync(dir).find(n => /^[0-9a-f]{16}$/.test(n));
  const blobs = walk(path.join(dir, user, '_blobs')).filter(f => /[0-9a-f]{64}$/.test(f));
  ok('same PDF in 6 mails is stored ONCE (+1 csv)', blobs.length === 2, blobs.length + ' blobs');
  ok('the PDF was downloaded fewer than 6 times', attCalls <= 5, attCalls + ' downloads (4 run at once)');
  const pointers = walk(path.join(dir, user, 'attachment'));
  ok('every mail still has its own (tiny) entry', pointers.length === 7 && pointers.every(f => fs.statSync(f).size < 1000), pointers.map(f => fs.statSync(f).size).join(','));
  const got = await (await call({ action: 'attachment', mailbox: 'tp@x', gmailId: 'm3', name: 'Catalogue SS27.pdf', token: 'TK' })).text();
  ok('the page gets exactly the same answer as before', got === answer('Catalogue SS27.pdf', pdf, 'application/pdf'), got.slice(0, 160));
  const csvGot = JSON.parse(await (await call({ action: 'attachment', mailbox: 'tp@x', gmailId: 'm0', name: 'order.csv', token: 'TK' })).text());
  ok('text files come back byte-for-byte', Buffer.from(csvGot.b64, 'base64').equals(csv));
  const csvBlob = blobs.map(f => fs.statSync(f).size).sort((a, b) => a - b)[0];
  ok('text files are compressed on disk', csvBlob < csv.length / 5, csvBlob + ' bytes for ' + csv.length);
  ok('blobs are locked (not readable as plain)', !fs.readFileSync(blobs[0]).includes(pdf.subarray(0, 64)));
  ok('total attachment space ~1 copy, not 6', du(path.join(dir, user)) < pdf.length * 2, (du(path.join(dir, user)) / 1e6).toFixed(2) + ' MB');

  // a damaged blob is never shown: the app asks the server again
  const pdfBlob = blobs.find(f => fs.statSync(f).size > 200000); const keep = fs.readFileSync(pdfBlob);
  const bad = Buffer.from(keep); bad[bad.length - 5] ^= 0xff; fs.writeFileSync(pdfBlob, bad);
  attCalls = 0; const again = await (await call({ action: 'attachment', mailbox: 'tp@x', gmailId: 'm4', name: 'Catalogue SS27.pdf', token: 'TK' })).text();
  ok('damaged saved file -> fetched again, correct file shown', again === answer('Catalogue SS27.pdf', pdf, 'application/pdf') && attCalls === 1, 'calls ' + attCalls);
  fs.writeFileSync(pdfBlob, keep);

  // TIDY: old 1.8.6-style full copies (base64 JSON, one per mail) become pointers to one blob
  const oldDir = path.join(dir, user, 'attachment'); const big = crypto.randomBytes(400000);
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(oldDir, 'old' + i + '.json'), lock.seal(Buffer.from(answer('Price list.xlsx', big, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))));
  fs.writeFileSync(path.join(dir, user, 'list.json.corrupt'), Buffer.alloc(1000)); const old = new Date(now - 3 * DAYm); fs.utimesSync(path.join(dir, user, 'list.json.corrupt'), old, old);
  const before = du(path.join(dir, user));
  await S.compact();
  const after = du(path.join(dir, user)), t = S.tidyNow();
  ok('tidy: 8 old copies of one file -> about 1 copy', before - after > big.length * 8 * 1.33 * 0.8, ((before - after) / 1e6).toFixed(2) + ' MB freed');
  ok('tidy reports what it freed', t.freed > big.length * 6, String(t.freed));
  ok('tidy removed old .corrupt leftovers', !fs.existsSync(path.join(dir, user, 'list.json.corrupt')));
  const conv = JSON.parse(lock.open(fs.readFileSync(path.join(oldDir, 'old5.json'))).toString());
  ok('old entries are now pointers', conv.v === 2 && /^[0-9a-f]{64}$/.test(conv.sha));
  const e = B.expand(path.join(dir, user), conv, b => lock.open(b));
  ok('pointer opens to the original file (PST export path)', e && Buffer.from(e.b64, 'base64').equals(big));
  await S.compact(); ok('second tidy changes nothing more', S.tidyNow().freed === 0);
  process.exit(process.exitCode || 0);
})().catch(e => { console.log('FAIL crashed', e); process.exit(1); });
