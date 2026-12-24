// Bugs 86, 104: the Outlook export and saved files. The desktop app gets attachments as `att`. Run: node test/test-files.js
const { fs, path, ok, walk, sleep, world, lock, done } = require('./kit');
const at = d => new Date(Date.now() - d * 86400000).toISOString();
(async () => {
  let threads = [{ mailbox: 'a@x', gmail_thread_id: 't1', last_msg_at: at(5) }, { mailbox: 'a@x', gmail_thread_id: 't2', last_msg_at: at(3) }];
  const msg = (id, t, names) => ({ mailbox: 'a@x', gmail_id: id, gmail_thread_id: t, from_email: 'b@buyer.com', sent_at: at(4), att: names.map(n => ({ name: n, size: 100, mime: 'application/pdf' })) });
  const messages = [msg('m1', 't1', ['only.pdf', 'shared.pdf', 'gone.pdf']), msg('m2', 't2', ['shared.pdf'])];
  const body = n => Buffer.from((n.repeat(40)).slice(0, 100));
  const w = world(async p => {
    if (p.action === 'list') return new Response(JSON.stringify({ threads, messages: messages.filter(m => threads.some(t => t.gmail_thread_id === m.gmail_thread_id)), activity: [] }));
    if (p.action === 'attachment') return new Response(JSON.stringify({ name: p.name, mime: 'application/pdf', b64: body(p.name).toString('base64') }));
    return new Response(JSON.stringify({ messages: [] }));
  });
  await w.call({ action: 'login' }); await w.call({ action: 'list', token: 'TK' });
  for (const [id, n] of [['m1', 'only.pdf'], ['m1', 'shared.pdf'], ['m2', 'shared.pdf']]) await w.call({ action: 'attachment', token: 'TK', mailbox: 'a@x', gmailId: id, name: n });
  w.S.saveAllNow();
  const work = path.join(w.dir, '_work'); fs.mkdirSync(work);
  const pst = require('../pst.js');
  // the key is not passed as hex here, so hand pst.js a plain copy of what is saved
  const plain = path.join(w.dir, '_plain');
  for (const f of walk(w.dir)) { const to = path.join(plain, path.relative(w.dir, f)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, lock.open(fs.readFileSync(f))); }
  const r = pst.prepare(plain, 'TK', 'a@x', work, '');
  const items = JSON.parse(fs.readFileSync(path.join(work, 'manifest.json')));
  ok('86: saved files go into the export', items.reduce((n, i) => n + i.atts.length, 0) === 3, items.map(i => i.atts.length));
  ok('86: a file that is not saved is counted and reported', r.noFile === 1, r);
  const blobs = () => walk(w.dir).filter(f => f.includes('_blobs') && /[0-9a-f]{64}$/.test(f) && !f.includes('_plain')).length;
  ok('104: before removal two files are kept', blobs() === 2, blobs());
  threads = [threads[1], { mailbox: 'a@x', gmail_thread_id: 't3', last_msg_at: at(9) }];   // t1 is no longer this person's
  await w.call({ action: 'list', token: 'TK' }); await sleep(600);
  ok('104: the removed mail\'s own file leaves the PC', blobs() === 1, blobs());
  const kept = await w.call({ action: 'attachment', token: 'TK', mailbox: 'a@x', gmailId: 'm2', name: 'shared.pdf' });
  ok('104: a file another mail still has stays', !!kept.b64 && blobs() === 1, blobs());
  done();
})();
