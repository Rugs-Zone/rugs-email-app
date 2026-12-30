// Every local require() of the packaged files must exist INSIDE the app (package.json build.files, and the built app.asar when there is one).
// 30 Dec 2026: 1.8.10 crashed at start ("Cannot find module './lowpower'") because lowpower.js was not in build.files. Run: node test/test-packaged.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), pkg = require('../package.json');
const ok = (n, c, why) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c || why === undefined ? '' : ' - ' + JSON.stringify(why))); if (!c) process.exitCode = 1; };
const BS = String.fromCharCode(92);
const norm = f => path.posix.normalize(String(f).split(BS).join('/')).replace(/^(\.\/|\/)+/, '');
const packed = pkg.build.files.filter(f => /\.(js|html|ps1|png)$/.test(f));
ok('every file in build.files exists', packed.every(f => fs.existsSync(path.join(root, f))), packed.filter(f => !fs.existsSync(path.join(root, f))));
const need = new Map();   // file needed -> who asks
for (const f of packed.filter(x => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of src.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    let t = norm(path.posix.join(path.posix.dirname(f), m[1])); if (!/\.\w+$/.test(t)) t += '.js'; need.set(t, f); }
}
ok('the app has local requires to check', need.size >= 5, [...need.keys()]);
ok('every local require() is listed in build.files', [...need.keys()].every(t => packed.includes(t)), [...need].filter(([t]) => !packed.includes(t)));
const asar = path.join(root, 'dist', 'win-unpacked', 'resources', 'app.asar');
if (fs.existsSync(asar)) {
  const A = require('@electron/asar'), inside = new Set(A.listPackage(asar).map(norm));
  ok('built app.asar: every local require() is inside it', [...need.keys()].every(t => inside.has(t)), [...need].filter(([t]) => !inside.has(t)));
  ok('built app.asar: every file of build.files is inside it', packed.every(f => inside.has(f)), packed.filter(f => !inside.has(f)));
} else console.log('SKIP built app.asar not found (build first to check it)');
