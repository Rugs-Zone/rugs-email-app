// Bugs 61, 75: loading older mail. Run: node test/test-older.js
const { ok, world, done } = require('./kit');
const at = d => new Date(Date.now() - d * 86400000).toISOString();
const th = (mailbox, id, d) => ({ mailbox, gmail_thread_id: id, last_msg_at: at(d) });
(async () => {
  let down = false;
  const w = world(async p => {
    if (down) return new Response('{}', { status: 503 });
    if (p.action === 'list') return new Response(JSON.stringify({ threads: [th('a@x', 'a1', 1)], messages: [], activity: [], mailboxes: ['a@x', 'b@x'], history_days: 365, now: 5000 }));
    if (p.action === 'more') return new Response(JSON.stringify({ threads: [th('a@x', 'a2', 40), th('a@x', 'a3', 50), th('a@x', 'a4', 60)], messages: [], activity: [], mailboxes: ['a@x'], history_days: 30, now: 9999 }));
    return new Response('{}');
  });
  await w.call({ action: 'login' });
  await w.call({ action: 'list', token: 'TK' });
  await w.call({ action: 'more', token: 'TK', box: 'a@x', before: Date.now() - 30 * 86400000, limit: 500 });
  down = true;
  let r = await w.call({ action: 'list', token: 'TK', since: 1 });
  ok('75: older mail does not change the time of the last check', r.now === 5000, r.now);
  ok('75: nor the mailbox list or history length', r.mailboxes.length === 2 && r.history_days === 365, [r.mailboxes, r.history_days]);
  // a second mailbox on this PC
  down = false;
  const w2 = world(async p => { if (down) return new Response('{}', { status: 503 }); return new Response(JSON.stringify({ threads: [th('a@x', 'a1', 40), th('b@x', 'b1', 41), th('a@x', 'a2', 42), th('a@x', 'a3', 43)], messages: [], activity: [] })); });
  await w2.call({ action: 'login' }); await w2.call({ action: 'list', token: 'TK' });
  down = true;
  r = await w2.call({ action: 'more', token: 'TK', box: 'a@x', before: Date.now(), limit: 2 });
  ok('61: only the asked mailbox', r.threads.every(t => t.mailbox === 'a@x'), r.threads.map(t => t.gmail_thread_id));
  ok('61: one page, newest first', r.threads.map(t => t.gmail_thread_id).join() === 'a1,a2', r.threads.map(t => t.gmail_thread_id));
  done();
})();
