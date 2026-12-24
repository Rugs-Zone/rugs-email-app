// Bugs 36, 37, 38: the Outbox. Run: node test/test-outbox.js
const { fs, path, ok, world, lock, done } = require('./kit');
const files = (d, n) => { try { return fs.readdirSync(path.join(d, n)); } catch { return []; } };
const offline = () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
async function queued(answer, subjects = ['A']) {
  let mode = 'off'; const sent = [];
  const w = world(async p => { if (mode === 'off') offline(); sent.push(p.subject); return answer(p); });
  mode = 'on'; const real = answer; answer = () => new Response('{}'); await w.call({ action: 'login' }); answer = real; mode = 'off';
  for (const s of subjects) await w.call({ action: 'send', token: 'TK', subject: s, to: 'b@buyer.com' });
  mode = 'on'; const notes = []; return { ...w, sent, notes, flush: () => w.S.flush(m => notes.push(m)) };
}
(async () => {
  let w = await queued(() => new Response('<html>proxy page</html>'));
  await w.flush();
  ok('36: an unreadable answer is not called sent', !w.notes.some(m => / sent$/.test(m)) && files(w.dir, 'outbox-failed').length === 1, w.notes);
  w = await queued(() => new Response(JSON.stringify({ messageId: 'm1', threadId: 't1' })));
  await w.flush();
  ok('36: a real answer with a message ID is sent', w.notes.some(m => / sent$/.test(m)) && !files(w.dir, 'outbox').length && !files(w.dir, 'outbox-failed').length, w.notes);

  w = await queued(() => new Response(JSON.stringify({ error: 'refused' }), { status: 400 }), ['A', 'B']);
  const real = fs.writeFileSync; let full = true;
  fs.writeFileSync = (f, ...a) => { if (full && String(f).includes('outbox-failed')) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }); return real(f, ...a); };
  let threw = ''; try { await w.flush(); } catch (e) { threw = e.message; }
  ok('37: a disk error does not escape the Outbox', !threw, threw);
  ok('37: the other mail is still tried', w.sent.length === 2, w.sent);
  full = false; fs.writeFileSync = real;
  try { await w.flush(); } catch {}
  ok('37: the next round runs again and nothing is lost', files(w.dir, 'outbox-failed').length === 2 && !files(w.dir, 'outbox').length, [files(w.dir, 'outbox'), files(w.dir, 'outbox-failed')]);

  let locked = true;
  w = await queued(() => locked ? new Response(JSON.stringify({ otp: true, error: "today's code needed" }), { status: 423 }) : new Response(JSON.stringify({ messageId: 'm1' })));
  await w.flush();
  ok('38: during the WhatsApp lock the mail keeps waiting', files(w.dir, 'outbox').length === 1 && !files(w.dir, 'outbox-failed').length, w.notes);
  locked = false; await w.flush();
  ok('38: and goes after the unlock', !files(w.dir, 'outbox').length && w.notes.some(m => / sent$/.test(m)), w.notes);
  done();
})();
