// Music packs: ZIP archives or folders full of audio, imported in one go.
import { AUDIO_EXT } from './music.js';

const SKIP = /(^|\/)(__MACOSX|\.)/;
const LICENSE = /(licen[cs]e|readme|terms|eula|credits?)[^/]*\.(txt|md|rtf|html?)$/i;
const td = new TextDecoder('utf-8'), strict = new TextDecoder('utf-8', { fatal: true }), tl = new TextDecoder('latin1');
const decodeName = (b, flags) => { if (flags & 0x800) return td.decode(b); try { return strict.decode(b); } catch { return tl.decode(b); } };

// Minimal ZIP reader (stored + deflate, ZIP64), reading only what it needs from disk.
export async function readZip(file) {
  const tailLen = Math.min(file.size, 65557);
  const tailOff = file.size - tailLen;
  const tail = new DataView(await file.slice(tailOff).arrayBuffer());
  let e = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('This isn’t a ZIP file (or it’s damaged)');
  let count = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
  if ((cdOff === 0xffffffff || count === 0xffff) && e >= 20 && tail.getUint32(e - 20, true) === 0x07064b50) {
    const z = Number(tail.getBigUint64(e - 12, true));
    const r = new DataView(await file.slice(z, z + 56).arrayBuffer());
    count = Number(r.getBigUint64(32, true)); cdSize = Number(r.getBigUint64(40, true)); cdOff = Number(r.getBigUint64(48, true));
  }
  const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const out = [];
  for (let i = 0, p = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true);
    let csize = cd.getUint32(p + 20, true), usize = cd.getUint32(p + 24, true), loff = cd.getUint32(p + 42, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    const nb = new Uint8Array(cd.buffer, p + 46, nl);
    const name = decodeName(nb, flags);
    // ZIP64 sizes/offsets live in extra field 0x0001
    for (let x = p + 46 + nl; x + 4 <= p + 46 + nl + xl;) {
      const id = cd.getUint16(x, true), sz = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (usize === 0xffffffff) { usize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (loff === 0xffffffff) loff = Number(cd.getBigUint64(q, true));
      }
      x += 4 + sz;
    }
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    out.push({
      path: name, size: usize, encrypted: !!(flags & 1), method,
      async blob() {
        const lh = new DataView(await file.slice(loff, loff + 30).arrayBuffer());
        const start = loff + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = file.slice(start, start + csize);
        if (method === 0) return raw;
        if (method === 8) return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        throw new Error('Unsupported compression');
      },
    });
  }
  return out;
}

const base = (p) => p.split('/').pop();
const stripExt = (n) => n.replace(/\.[^.]+$/, '');

// Normalises a ZIP, a picked folder or dropped items into one pack description.
export async function packFromZip(file) {
  const all = (await readZip(file)).filter((e) => !SKIP.test(e.path));
  return describe(stripExt(file.name), all.map((e) => ({ path: e.path, size: e.size, encrypted: e.encrypted, get: async () => new File([await e.blob()], base(e.path)) })));
}
export function packFromFiles(files, name) {
  const items = files.filter((f) => !SKIP.test(f.path)).map((f) => ({ path: f.path, size: f.file.size, get: async () => f.file }));
  return describe(name, items);
}
async function describe(name, items) {
  // drop a single shared top folder ("Pack Name/…")
  const tops = new Set(items.map((i) => i.path.split('/')[0]));
  if (tops.size === 1 && items.every((i) => i.path.includes('/'))) { const t = [...tops][0]; items.forEach((i) => (i.path = i.path.slice(t.length + 1))); if (!name) name = t; }
  const audio = items.filter((i) => AUDIO_EXT.test(i.path) && !i.encrypted);
  let license = '';
  const lic = items.find((i) => LICENSE.test(i.path));
  if (lic && lic.size < 512 * 1024) { try { license = (await (await lic.get()).text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200); } catch { /* unreadable licence file */ } }
  return { name: name || 'Music pack', audio, license, licenseFile: lic ? base(lic.path) : null, skipped: items.length - audio.length - (lic ? 1 : 0), locked: items.filter((i) => i.encrypted).length };
}

// Walks dropped folders (DataTransferItem entries) into [{ file, path }]
export async function filesFromDrop(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return { files: [...dt.files].map((f) => ({ file: f, path: f.name })), folders: [] };
  const files = [], folders = [];
  const walk = async (en, pre) => {
    if (en.isFile) { const f = await new Promise((r, j) => en.file(r, j)); files.push({ file: f, path: pre + f.name, root: pre.split('/')[0] }); return; }
    const rd = en.createReader(); let batch;
    do { batch = await new Promise((r, j) => rd.readEntries(r, j)); for (const c of batch) await walk(c, `${pre}${en.name}/`); } while (batch.length);
  };
  for (const en of entries) { if (en.isDirectory) folders.push(en.name); await walk(en, ''); }
  return { files, folders };
}

// Sub-folder inside the pack → a tag ("Drums/Kick 01.wav" → "drums")
export const subTag = (path) => { const parts = path.split('/'); return parts.length > 1 ? parts[parts.length - 2].toLowerCase().replace(/[^\w\- ]+/g, '').trim() : ''; };
export const looksLikeSfx = (path, dur) => /\b(sfx|fx|foley|whoosh|riser|impact|hit|swoosh|transition|sound ?effects?)\b/i.test(path) || dur < 3.5;
