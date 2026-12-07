/* global AudioDecoder, EncodedAudioChunk */
// Streams the audio track of a long MP4/MOV into 16 kHz mono without loading the file into memory:
// the MP4 sample table says where every audio packet is, packets are read in small slices,
// decoded with WebCodecs and resampled block by block. Returns null when the file isn't a
// supported MP4 (the caller falls back to the older paths).

const td = new TextDecoder('latin1');
const fourcc = (dv, o) => td.decode(new Uint8Array(dv.buffer, dv.byteOffset + o, 4));
const u64 = (dv, o) => dv.getUint32(o) * 2 ** 32 + dv.getUint32(o + 4);

async function bytes(blob, a, b) { return new DataView(await blob.slice(a, b).arrayBuffer()); }

// Top-level boxes: find moov without reading the (huge) mdat
async function findMoov(blob) {
  let off = 0;
  while (off + 8 <= blob.size) {
    const h = await bytes(blob, off, off + 16);
    let size = h.getUint32(0); const type = fourcc(h, 4);
    if (size === 1) size = u64(h, 8); else if (size === 0) size = blob.size - off;
    if (size < 8) return null;
    if (type === 'moov') return bytes(blob, off, off + size);
    off += size;
  }
  return null;
}

function children(dv, start, end) {
  const out = [];
  for (let o = start; o + 8 <= end;) {
    let size = dv.getUint32(o), hdr = 8; const type = fourcc(dv, o + 4);
    if (size === 1) { size = u64(dv, o + 8); hdr = 16; } else if (size === 0) size = end - o;
    if (size < 8 || o + size > end) break;
    out.push({ type, start: o + hdr, end: o + size });
    o += size;
  }
  return out;
}
const child = (dv, box, type) => children(dv, box.start, box.end).find((b) => b.type === type);
const path = (dv, box, ...types) => types.reduce((b, t) => b && child(dv, b, t), box);

function descLen(dv, o) { let n = 0, i = 0, c; do { c = dv.getUint8(o + i); n = (n << 7) | (c & 0x7f); i++; } while (c & 0x80 && i < 4); return [n, o + i]; }

// AudioSpecificConfig from an esds box found anywhere inside the sample entry
function esdsConfig(dv, a, b) {
  for (let o = a; o + 8 < b; o++) {
    if (fourcc(dv, o + 4) !== 'esds') continue;
    let p = o + 12; // box header + version/flags
    if (dv.getUint8(p) !== 3) return null;
    let [, q] = descLen(dv, p + 1); const fl = dv.getUint8(q + 2); q += 3;
    if (fl & 0x80) q += 2; if (fl & 0x40) q += 1 + dv.getUint8(q); if (fl & 0x20) q += 2;
    if (dv.getUint8(q) !== 4) return null;
    [, q] = descLen(dv, q + 1); const oti = dv.getUint8(q); q += 13;
    if (dv.getUint8(q) !== 5) return { oti, asc: null };
    const [n, r] = descLen(dv, q + 1);
    return { oti, asc: new Uint8Array(dv.buffer.slice(dv.byteOffset + r, dv.byteOffset + r + n)) };
  }
  return null;
}

function audioTrack(moov) {
  const root = { start: 0, end: moov.byteLength };
  const mvhd = path(moov, root, 'moov', 'mvhd');
  const movieScale = mvhd ? moov.getUint32(mvhd.start + (moov.getUint8(mvhd.start) === 1 ? 20 : 12)) : 1000;
  for (const trak of children(moov, path(moov, root, 'moov').start, path(moov, root, 'moov').end).filter((b) => b.type === 'trak')) {
    const mdia = child(moov, trak, 'mdia'), hdlr = mdia && child(moov, mdia, 'hdlr');
    if (!hdlr || fourcc(moov, hdlr.start + 8) !== 'soun') continue;
    const mdhd = child(moov, mdia, 'mdhd'), v1 = moov.getUint8(mdhd.start) === 1;
    const scale = moov.getUint32(mdhd.start + (v1 ? 20 : 12));
    const stbl = path(moov, mdia, 'minf', 'stbl'); if (!stbl) continue;
    const stsd = child(moov, stbl, 'stsd'), e = stsd.start + 8, eSize = moov.getUint32(e), eType = fourcc(moov, e + 4);
    if (eType !== 'mp4a') return { unsupported: eType };
    const ver = moov.getUint16(e + 16), channels = moov.getUint16(e + 24), rate = moov.getUint32(e + 32) / 65536;
    const cfg = esdsConfig(moov, e + 36 + (ver === 1 ? 16 : ver === 2 ? 36 : 0), e + eSize);
    if (!cfg) return { unsupported: 'mp4a without esds' };
    let codec;
    if (cfg.oti === 0x40 || cfg.oti === 0x66 || cfg.oti === 0x67) { let aot = cfg.asc ? cfg.asc[0] >> 3 : 2; if (aot === 31 && cfg.asc) aot = 32 + (((cfg.asc[0] & 7) << 3) | (cfg.asc[1] >> 5)); codec = `mp4a.40.${aot}`; }
    else if (cfg.oti === 0x69 || cfg.oti === 0x6b) codec = 'mp3';
    else return { unsupported: `audio object 0x${cfg.oti.toString(16)}` };
    // sample table
    const stsz = child(moov, stbl, 'stsz'), fixed = moov.getUint32(stsz.start + 4), count = moov.getUint32(stsz.start + 8);
    if (!count) return { unsupported: 'fragmented' };
    const sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || moov.getUint32(stsz.start + 12 + i * 4);
    const co = child(moov, stbl, 'stco') || child(moov, stbl, 'co64'), wide = co.type === 'co64', nc = moov.getUint32(co.start + 4);
    const chunkOff = new Float64Array(nc);
    for (let i = 0; i < nc; i++) chunkOff[i] = wide ? u64(moov, co.start + 8 + i * 8) : moov.getUint32(co.start + 8 + i * 4);
    const stsc = child(moov, stbl, 'stsc'), ns = moov.getUint32(stsc.start + 4), runs = [];
    for (let i = 0; i < ns; i++) runs.push([moov.getUint32(stsc.start + 8 + i * 12) - 1, moov.getUint32(stsc.start + 12 + i * 12)]);
    const stts = child(moov, stbl, 'stts'), nt = moov.getUint32(stts.start + 4), times = new Float64Array(count);
    for (let i = 0, k = 0, t = 0; i < nt; i++) { const n = moov.getUint32(stts.start + 8 + i * 8), d = moov.getUint32(stts.start + 12 + i * 8); for (let j = 0; j < n && k < count; j++, k++) { times[k] = t; t += d; } }
    // edit list: initial empty edit delays the track; a media_time skips priming samples
    let shift = 0;
    const elst = path(moov, trak, 'edts', 'elst');
    if (elst) {
      const lv = moov.getUint8(elst.start), n = moov.getUint32(elst.start + 4);
      for (let i = 0, o = elst.start + 8; i < n; i++, o += lv ? 20 : 12) {
        const dur = lv ? u64(moov, o) : moov.getUint32(o), mt = lv ? Number(moov.getBigInt64(o + 8)) : moov.getInt32(o + 4);
        if (mt === -1) shift += dur / movieScale; else { shift -= mt / scale; break; }
      }
    }
    return { codec, channels, rate, scale, asc: cfg.asc, sizes, chunkOff, runs, times, shift };
  }
  return null;
}

// Sample offsets in file order, one chunk (contiguous run of packets) at a time
function* chunks(t) {
  let s = 0;
  for (let c = 0; c < t.chunkOff.length && s < t.sizes.length; c++) {
    let per = 0; for (const [first, n] of t.runs) { if (first <= c) per = n; else break; }
    const first = s; let len = 0;
    for (let k = 0; k < per && s < t.sizes.length; k++, s++) len += t.sizes[s];
    yield { off: t.chunkOff[c], first, n: s - first, len };
  }
}

export async function mp4Audio16k(blob, duration, onP, signal) {
  if (!('AudioDecoder' in window)) return null;
  const moov = await findMoov(blob); if (!moov) return null;
  const t = audioTrack(moov);
  if (!t || t.unsupported) return null;
  const config = { codec: t.codec, sampleRate: t.rate, numberOfChannels: t.channels, ...(t.asc ? { description: t.asc } : {}) };
  if (!(await AudioDecoder.isConfigSupported(config)).supported) return null;

  const OUT = 16000, out = new Float32Array(Math.ceil((duration + 2) * OUT));
  // native-rate block [B - PAD, B + BLK + PAD) resampled to 16 kHz each time it fills
  let sr = 0, BLK = 0, PAD = 0, buf = null, B = 0, maxW = 0;
  const flush = async (last) => {
    const n = buf.length, ab = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: 1 });
    ab.copyToChannel(buf, 0);
    const len = Math.round((n * OUT) / sr), oc = new OfflineAudioContext(1, len, OUT), src = oc.createBufferSource();
    src.buffer = ab; src.connect(oc.destination); src.start();
    const r = (await oc.startRendering()).getChannelData(0);
    const p0 = Math.round((PAD * OUT) / sr), take = Math.round(((last ? n - PAD : BLK) * OUT) / sr), at = Math.round((B * OUT) / sr);
    for (let i = 0; i < take && at + i < out.length; i++) if (at + i >= 0) out[at + i] = r[p0 + i];
    const keep = buf.subarray(BLK, BLK + 2 * PAD); buf = new Float32Array(BLK + 2 * PAD); buf.set(keep); B += BLK;
  };
  // The decoder renumbers timestamps, so each output (one per packet) is placed with its input packet's
  // real time and trimmed to its real duration (priming packets at joins are only a few samples long)
  const pending = [], meta = [];
  const write = (ad) => {
    if (!sr) { sr = ad.sampleRate; BLK = sr * 30; PAD = Math.round(sr * 0.25); buf = new Float32Array(BLK + 2 * PAD); }
    const m = meta.shift() || { t: ad.timestamp / 1e6, d: ad.numberOfFrames / ad.sampleRate };
    const n = Math.min(ad.numberOfFrames, Math.max(1, Math.round(m.d * sr))), ch = ad.numberOfChannels, plane = new Float32Array(ad.numberOfFrames), mono = new Float32Array(n);
    for (let c = 0; c < ch; c++) { ad.copyTo(plane, { planeIndex: c, format: 'f32-planar' }); for (let i = 0; i < n; i++) mono[i] += plane[i] / ch; }
    ad.close();
    pending.push([Math.round(m.t * sr), mono]);
  };
  const drain = async () => {
    while (pending.length) {
      const [start, mono] = pending.shift();
      for (let i = 0; i < mono.length;) {
        const pos = start + i - (B - PAD);
        if (pos < 0) { i++; continue; }
        if (pos >= buf.length) { await flush(false); continue; }
        const k = Math.min(mono.length - i, buf.length - pos);
        buf.set(mono.subarray(i, i + k), pos); i += k; maxW = Math.max(maxW, start + i);
      }
    }
  };
  let err = null;
  const dec = new AudioDecoder({ output: write, error: (e) => { err = e; } });
  dec.configure(config);
  const total = t.sizes.length; let done = 0, lastP = 0;
  // nearby chunks are read together (one slice per ~8 MB of file) — far fewer reads than one per chunk
  const groups = function* () {
    let g = [];
    for (const c of chunks(t)) {
      if (g.length && (c.off < g[0].off || c.off + c.len - g[0].off > 8 * 1048576)) { yield g; g = []; }
      g.push(c);
    }
    if (g.length) yield g;
  };
  for (const g of groups()) {
    if (signal?.aborted) { dec.close(); throw new DOMException('Cancelled', 'AbortError'); }
    if (err) throw err;
    const base = g[0].off, last = g[g.length - 1];
    const all = new Uint8Array(await blob.slice(base, last.off + last.len).arrayBuffer());
    for (const c of g) {
      const data = all.subarray(c.off - base, c.off - base + c.len);
      for (let k = 0, o = 0; k < c.n; k++) {
        const s = c.first + k, size = t.sizes[s];
        const ts = t.times[s] / t.scale + t.shift, d = s + 1 < t.times.length ? (t.times[s + 1] - t.times[s]) / t.scale : 1;
        meta.push({ t: ts, d });
        dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(ts * 1e6), data: data.subarray(o, o + size) }));
        o += size;
      }
      done += c.n;
      if (dec.decodeQueueSize > 64) await new Promise((r) => dec.addEventListener('dequeue', r, { once: true }));
      if (pending.length > 32) await drain();
    }
    if (done - lastP > total / 200) { lastP = done; onP?.(done / total); }
  }
  await dec.flush(); dec.close();
  if (err) throw err;
  await drain();
  if (sr) await flush(true);
  return { pcm: out.subarray(0, Math.min(out.length, Math.ceil((maxW / (sr || 1)) * OUT) + OUT)), sampleRate: OUT };
}
