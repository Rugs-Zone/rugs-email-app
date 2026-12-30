// Work offline: the page asks "from this PC only" (savedOnly). Saved files open; nothing is downloaded. Run: node test/test-workoffline.js
const { fs, path, ok, world, done } = require('./kit');
const at = d => new Date(Date.now() - d * 86400000).toISOString();
(async () => {
  let calls = [];
  const w = world(async p => { calls.push(p.action + (p.name ? ':' + p.name : ''));
    if (p.action === 'list') return new Response(JSON.stringify({ threads: [{ mailbox: 'a@x', gmail_thread_id: 't1', last_msg_at: at(1) }], messages: [], activity: [] }));
    if (p.action === 'attachment') return new Response(JSON.stringify({ name: p.name, mime: 'text/plain', b64: Buffer.from('hello ' + p.name).toString('base64') }));
    if (p.action === 'thread') return new Response(JSON.stringify({ messages: [{ gmail_id: 'm1', body_html: 'body' }] }));
    return new Response('{}'); });
  await w.call({ action: 'login' }); await w.call({ action: 'list', token: 'TK' });
  const file = { action: 'attachment', token: 'TK', mailbox: 'a@x', gmailId: 'm1', name: 'saved.txt' };
  const mail = { action: 'thread', token: 'TK', mailbox: 'a@x', threadId: 't1' };
  await w.call(file); await w.call(mail); await new Promise(r => setTimeout(r, 400)); calls = [];
  let r = await w.call({ ...file, savedOnly: 1 });
  ok('a saved file opens', !!r.b64, r);
  r = await w.call({ ...mail, savedOnly: 1 });
  ok('a saved mail opens', r.messages && r.messages[0].body_html === 'body', r);
  r = await w.call({ action: 'list', token: 'TK', savedOnly: 1 });
  ok('the saved list shows', (r.threads || []).length === 1, r);
  r = await w.call({ ...file, name: 'never.txt', savedOnly: 1 });
  ok('a file that is not saved says so', /not saved on this PC/.test(r.error || ''), r);
  ok('nothing went to the internet', calls.length === 0, calls);
  ok('the app tells the page it can do this', /version:\s*[2-9]\b/.test(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8')));
  done();
})();
