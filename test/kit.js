// shared by the tests: a fresh folder, a made-up server, made-up mail. Nothing leaves the PC.
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const off = require('../offline.js');
const lock = require('../seal.js').seal(crypto.randomBytes(32));
const ok = (n, c, why) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c || why === undefined ? '' : ' - ' + JSON.stringify(why))); if (!c) process.exitCode = 1; };
const walk = d => { let o = []; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); o = o.concat(e.isDirectory() ? walk(f) : [f]); } } catch {} return o; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function world(net, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rzt'));
  const S = off({ dir, apiHost: 'api.x', siteHost: 'site.x', net: async r => { const p = JSON.parse(await r.text()); if (p.action === 'login') return new Response(JSON.stringify({ me: { id: 'u1' }, token: 'TK' })); return net(p); }, lock, delay: 20, ...opts });
  const call = async b => JSON.parse(await (await S.handle(new Request('https://api.x/rugs-mail', { method: 'POST', body: JSON.stringify(b) }))).text());
  return { dir, S, call };
}
const done = () => setTimeout(() => process.exit(process.exitCode || 0), 50);
module.exports = { fs, path, ok, walk, sleep, world, lock, done };
