// 1.8.7 (15 Dec 2026): ATTACHMENTS ARE KEPT ONCE. Until 1.8.6 every mail kept its own full copy of each attachment, as
// base64 text inside JSON - so the same PDF in a reply chain of 40 mails was on disk 40 times, a third bigger each time
// (one PC reached 70 GB). Now the file's bytes are stored once per person, named by their SHA-256 ("blob"), compressed when
// that helps, and each mail keeps only a tiny pointer {v:2, sha, name, mime, n}. The page still receives exactly the same
// answer as before ({name, mime, b64}). Used by offline.js (saving / showing) and pst.js (Outlook export).
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');

// already-compressed kinds: compressing them again only costs time (docx/xlsx/pptx are zip files)
const NOZIP = /^(image\/(jpe?g|png|gif|webp|heic|heif)|video\/|audio\/|application\/(zip|x-zip|x-zip-compressed|x-rar|vnd\.rar|x-7z|gzip|x-gzip|pdf|vnd\.openxmlformats|vnd\.ms-excel\.sheet\.macroenabled))/i;

const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
const blobPath = (udir, s) => path.join(udir, '_blobs', s.slice(0, 2), s);
const isPtr = j => !!(j && j.v === 2 && typeof j.sha === 'string' && /^[0-9a-f]{64}$/.test(j.sha));

// first byte: 0 = stored as is, 1 = deflate
function pack(buf, mime) {
  if (buf.length > 2048 && !NOZIP.test(mime || '')) {
    const c = zlib.deflateRawSync(buf, { level: 6 });
    if (c.length < buf.length * 0.9) return Buffer.concat([Buffer.from([1]), c]);
  }
  return Buffer.concat([Buffer.from([0]), buf]);
}
function unpack(b) { return b[0] === 1 ? zlib.inflateRawSync(b.subarray(1)) : b.subarray(1); }

// pointer -> the answer the page expects; null when the blob is gone (the app then asks the server again)
function expand(udir, ptr, open = b => b) {
  const bf = blobPath(udir, ptr.sha);
  let b; try { b = open(fs.readFileSync(bf)); } catch { return null; }
  try { const n = new Date(); fs.utimesSync(bf, n, n); } catch {}          // used: newest, kept longest
  let buf; try { buf = unpack(b); } catch { return null; }
  if (sha(buf) !== ptr.sha) return null;                                   // damaged on disk: never show a wrong file
  return { name: ptr.name, mime: ptr.mime, b64: buf.toString('base64'), ...(ptr.rebuilt ? { rebuilt: true } : {}) };
}

module.exports = { NOZIP, sha, blobPath, isPtr, pack, unpack, expand };
