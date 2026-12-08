// Fast frame access. Reading frames in order by playing the video quickly decodes each frame once;
// seeking to every sample re-decodes from the previous keyframe each time (≈5× slower).

// Seeks and resolves when the frame is ready; never hangs (gives up after `ms`).
export function seek(v, t, ms = 5000) {
  return new Promise((r) => {
    const end = () => { clearTimeout(to); v.removeEventListener('seeked', end); r(); };
    const to = setTimeout(end, ms);
    v.addEventListener('seeked', end);
    v.currentTime = t;
  });
}

export async function openVideo(url) {
  const v = document.createElement('video');
  v.src = url; v.muted = true; v.preload = 'auto'; v.playsInline = true;
  await new Promise((r, j) => {
    const to = setTimeout(() => j(new Error('Video took too long to open')), 30000);
    v.onloadeddata = () => { clearTimeout(to); r(); };
    v.onerror = () => { clearTimeout(to); j(new Error('Cannot read video frames')); };
  });
  return v;
}
export function closeVideo(v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* already closed */ } }

async function seekLoop(v, t, t1, step, onFrame) {
  for (; t < t1; t += step) { await seek(v, t); await onFrame(v.currentTime); }
}

// Calls onFrame(t) for a frame about every `step` seconds in [t0, t1). The frame is on `v` during the call.
// If onFrame is async, playback pauses until it finishes, so no sample is lost; it must draw the frame
// before its first await.
export async function sampleFrames(v, t0, t1, step, onFrame, { rate = 16 } = {}) {
  t0 = Math.max(0, t0); t1 = Math.min(t1, v.duration || t1);
  if (t1 <= t0) return;
  await seek(v, t0);
  // Short ranges, or no frame callbacks: seeking is as quick
  if (!('requestVideoFrameCallback' in v) || (t1 - t0) / step < 6) return seekLoop(v, t0, t1, step, onFrame);
  let next = t0;
  await new Promise((resolve, reject) => {
    let finished = false, timer = 0;
    const finish = (err) => { if (finished) return; finished = true; clearTimeout(timer); v.onended = null; v.pause(); v.playbackRate = 1; err ? reject(err) : resolve(); };
    // playback stalled (hidden window, decoder trouble): finish the range by seeking
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (finished) return; finished = true; v.pause(); v.playbackRate = 1; seekLoop(v, next, t1, step, onFrame).then(resolve, reject); }, 4000); };
    const play = () => { arm(); v.play().catch(() => {}); };
    const cb = async (_, m) => {
      if (finished) return;
      const t = m.mediaTime;
      if (t >= t1) return finish();
      if (t >= next - step * 0.3) {
        while (next <= t + step * 0.3) next += step;
        let r;
        try { r = onFrame(t); } catch (e) { return finish(e); }
        if (r && typeof r.then === 'function') {
          v.pause(); clearTimeout(timer);
          try { await r; } catch (e) { return finish(e); }
          if (finished) return;
          v.requestVideoFrameCallback(cb); return play();
        }
      }
      arm(); v.requestVideoFrameCallback(cb);
    };
    v.onended = () => finish();
    v.playbackRate = rate;
    v.requestVideoFrameCallback(cb);
    play();
  });
}
