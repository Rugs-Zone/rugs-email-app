// Low-power mode for weak PCs (30 Dec 2026). Decides, once at start, whether this PC is weak, and keeps the person's own choice.
// No mail logic and no data leaves the PC: it only reads the PC's RAM and core count and one small file (low-power.json).
const os = require('os'), fs = require('fs'), path = require('path');
const GB = 1073741824;
const RAM_LIMIT = 4.5 * GB;   // a "4 GB" PC reports about 3.9 GB, a "6 GB" one about 5.9 GB
const CORE_LIMIT = 2;         // logical cores

function detect(o = {}) {
  const totalmem = o.totalmem == null ? os.totalmem() : o.totalmem, cpus = o.cpus == null ? os.cpus().length : o.cpus, mode = o.mode || 'auto';
  const gb = (totalmem / GB).toFixed(1);
  if (mode === 'off') return { low: false, auto: false, mode, why: 'switched off by the person (this PC: ' + gb + ' GB, ' + cpus + ' cores)' };
  if (mode === 'on') return { low: true, auto: false, mode, why: 'switched on by the person' };
  const ram = totalmem <= RAM_LIMIT, cores = cpus <= CORE_LIMIT;
  return { low: ram || cores, auto: true, mode, why: ram && cores ? gb + ' GB RAM and ' + cpus + ' cores' : ram ? gb + ' GB RAM' : cores ? cpus + ' cores' : gb + ' GB RAM, ' + cpus + ' cores: normal' };
}
const file = dir => path.join(dir, 'low-power.json');
function readMode(dir) { try { const m = JSON.parse(fs.readFileSync(file(dir), 'utf8')).mode; return m === 'on' || m === 'off' ? m : 'auto'; } catch { return 'auto'; } }
function writeMode(dir, mode) { try { fs.mkdirSync(dir, { recursive: true }); if (mode === 'on' || mode === 'off') fs.writeFileSync(file(dir), JSON.stringify({ mode })); else fs.rmSync(file(dir), { force: true }); return true; } catch { return false; } }

/* what low-power mode changes in the Windows app (main.js uses this list, so the test and the app agree) */
const SWITCHES = [['js-flags', '--max-old-space-size=512'], ['disk-cache-size', String(50 * 1048576)], ['disable-smooth-scrolling'], ['disable-gpu-shader-disk-cache']];
module.exports = { detect, readMode, writeMode, SWITCHES, RAM_LIMIT, CORE_LIMIT };
