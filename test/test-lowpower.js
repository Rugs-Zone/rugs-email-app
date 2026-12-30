// Low-power mode (30 Dec 2026): weak PCs (RAM 4.5 GB or less, or 2 cores or fewer) run light by themselves. Run: node test/test-lowpower.js
const { fs, path, ok, world, sleep, done } = require('./kit');
const LP = require('../lowpower'), GB = 1073741824, at = d => new Date(Date.now() - d * 86400000).toISOString();
const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
(async () => {
  /* 1. who counts as weak */
  ok('HP 15 (3.9 GB, 4 threads) is weak', LP.detect({ totalmem: 3.9 * GB, cpus: 4 }).low === true);
  ok('4 GB exactly is weak', LP.detect({ totalmem: 4 * GB, cpus: 8 }).low === true);
  ok('4.5 GB is the limit (weak)', LP.detect({ totalmem: 4.5 * GB, cpus: 8 }).low === true);
  ok('6 GB and 4 cores is NOT weak', LP.detect({ totalmem: 5.9 * GB, cpus: 4 }).low === false);
  ok('8 GB and 8 cores is NOT weak', LP.detect({ totalmem: 7.9 * GB, cpus: 8 }).low === false);
  ok('2 cores is weak even with 16 GB', LP.detect({ totalmem: 16 * GB, cpus: 2 }).low === true);
  ok('automatic is said to be automatic', LP.detect({ totalmem: 3.9 * GB, cpus: 4 }).auto === true && /RAM/.test(LP.detect({ totalmem: 3.9 * GB, cpus: 4 }).why));
  ok('the person can switch it off', LP.detect({ totalmem: 3.9 * GB, cpus: 2, mode: 'off' }).low === false);
  ok('the person can switch it on', LP.detect({ totalmem: 16 * GB, cpus: 8, mode: 'on' }).low === true);
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'lp'));
  ok('no file = automatic', LP.readMode(dir) === 'auto');
  LP.writeMode(dir, 'off'); ok('the choice is kept (off)', LP.readMode(dir) === 'off');
  LP.writeMode(dir, 'auto'); ok('back to automatic removes the choice', LP.readMode(dir) === 'auto' && !fs.existsSync(path.join(dir, 'low-power.json')));
  fs.writeFileSync(path.join(dir, 'low-power.json'), '{broken'); ok('a broken file means automatic', LP.readMode(dir) === 'auto');

  /* 2. saving mail ahead: paused while the person works, slow when idle, never lost */
  const make = async (low, busyRef) => { const seen = []; let now = 0, peak = 0;
    const w = world(async p => { if (p.action === 'list') return new Response(JSON.stringify({ threads: [1, 2, 3, 4].map(i => ({ mailbox: 'a@x', gmail_thread_id: 't' + i, last_msg_at: at(1) })), messages: [], activity: [] }));
      now++; peak = Math.max(peak, now); seen.push(p.action + ':' + p.threadId); await sleep(30); now--;
      return new Response(JSON.stringify({ messages: [{ gmail_id: 'm' + p.threadId, body_html: 'b' }] })); }, { busy: () => busyRef.v, low, resumeMs: 150 });
    await w.call({ action: 'login' }); await w.call({ action: 'list', token: 'TK' }); return { w, seen, peak: () => peak }; };
  let busy = { v: true };
  let c = await make(true, busy); await sleep(900);
  ok('low-power + person working: nothing is saved ahead', c.seen.length === 0, c.seen);
  ok('but the waiting list is kept', c.w.S.idle() === false);
  busy.v = false; await sleep(1500);
  ok('the PC is idle: saving starts again by itself', c.seen.length >= 1, c.seen);
  ok('and it is one at a time', c.peak() <= 1, c.peak());
  await sleep(4000);
  ok('every conversation is saved in the end (none lost, none twice)', c.seen.length === 4 && new Set(c.seen).size === 4, c.seen);
  busy = { v: true }; c = await make(false, busy); await sleep(900);
  ok('normal PC + person working: saving goes on (1 at a time)', c.seen.length >= 1 && c.peak() <= 1, [c.seen.length, c.peak()]);
  busy = { v: false }; c = await make(false, busy); await sleep(600);
  ok('normal PC idle: several at once (as before)', c.peak() >= 2, c.peak());
  busy = { v: false }; c = await make(true, busy); await sleep(1000);
  ok('low-power idle is slower than a normal idle PC', c.seen.length < 4, c.seen.length);
  await sleep(4000);
  c.w.S.setLow(false); ok('switching low-power off is live', c.w.S.isLow() === false);

  /* 3. the Windows app wires it up */
  const m = src('main.js'), p = src('preload.js'), o = src('offline.js');
  ok('app: automatic detection runs at start', /LP\.detect\(\{ mode: LP\.readMode\(/.test(m));
  ok('app: graphics acceleration off when low', /if \(LOW\.low\) \{ app\.disableHardwareAcceleration\(\)/.test(m));
  ok('app: renderer memory limit is set', LP.SWITCHES.some(s => s[0] === 'js-flags' && /max-old-space-size=\d+/.test(s[1])) && /LP\.SWITCHES/.test(m));
  ok('app: smooth scrolling off when low', LP.SWITCHES.some(s => s[0] === 'disable-smooth-scrolling'));
  ok('app: slow timers when low', /LOW\.low \? 60000 : 30000/.test(m) && /LOW\.low \? 10000 : 3000/.test(m) && /LOW\.low \? 300000 : 60000/.test(m));
  ok('app: only one pop-out window when low', /LOW\.low && popW && !popW\.isDestroyed\(\)\) popW\.close\(\)/.test(m));
  ok('app: window count did not grow (still one main window + outbox + pop-out)', (m.match(/new BrowserWindow\(/g) || []).length === 4);
  ok('app: the page can read and change it', /lowPower:/.test(p) && /setLowPower:/.test(p) && /version: 3/.test(p) && /what === 'lowmode'/.test(m));
  ok('app: saving ahead uses low settings', /LOW \? \(userBusy\(\) \? 0 : 1\)/.test(o) && /LOW \? 120000 : 30000/.test(o));
  done();
})();
