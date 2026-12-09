// Saved mail on this PC is locked (AES-256-GCM). The key itself is locked by Windows for this Windows user (safeStorage, in main.js),
// so copying the Mail folder to another PC or user gives only unreadable files. 9 Dec 2026 (audit P0-5).
const crypto = require('crypto');
const MAGIC = Buffer.from('RZE1');
function seal(key) {
  if (!key) return { on: false, seal: b => (Buffer.isBuffer(b) ? b : Buffer.from(String(b))), open: b => b, locked: () => true };
  return {
    on: true,
    seal(b) {
      b = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
      const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const x = Buffer.concat([c.update(b), c.final()]);
      return Buffer.concat([MAGIC, iv, c.getAuthTag(), x]);
    },
    // Files written before 1.8.1 are plain: they are read as they are and locked the next time they are written.
    open(b) {
      if (b.length < 32 || !b.subarray(0, 4).equals(MAGIC)) return b;
      const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(4, 16)); d.setAuthTag(b.subarray(16, 32));
      return Buffer.concat([d.update(b.subarray(32)), d.final()]);
    },
    locked: b => b.length >= 4 && b.subarray(0, 4).equals(MAGIC)
  };
}
// The key: 32 random bytes, kept in mail-key.bin locked by Windows (DPAPI). Returns { key, fresh } or { key: null } if Windows cannot lock it.
function loadKey(file, safeStorage, fs = require('fs')) {
  try { if (!safeStorage || !safeStorage.isEncryptionAvailable()) return { key: null, why: 'Windows encryption not available' }; } catch (e) { return { key: null, why: e.message }; }
  try { if (fs.existsSync(file)) return { key: Buffer.from(safeStorage.decryptString(fs.readFileSync(file)), 'hex') }; }
  catch (e) { return { key: null, broken: true, why: 'key unreadable: ' + e.message }; }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, safeStorage.encryptString(key.toString('hex')));
  return { key, fresh: true };
}
module.exports = { seal, loadKey, MAGIC };
