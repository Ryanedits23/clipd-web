// Animated loading screen: progress follows real start-up work, then reveals Home.
// Smoothness rules: nothing animates until the first frame is painted and the font is ready;
// every moving part is transform/opacity (runs on the GPU, keeps going while start-up work blocks JS);
// heavy work (drawing Home) waits until the intro has played (settled()).
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => document.documentElement.classList.contains('mobile');
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INTRO_MS = 1650; // last intro move (logo, word, progress bar) has landed by then

export function startSplash() {
  const el = document.getElementById('splash');
  if (!el) return { step() {}, settled: async () => {}, finish: async () => {} };
  const fill = el.querySelector('.sp-fill'), head = el.querySelector('.sp-head'), status = el.querySelector('.sp-status');
  const track = el.querySelector('.sp-track');
  const clips = [...el.querySelectorAll('.sp-clips i')].map((c) => ({ c, t: +c.style.getPropertyValue('--t'), on: false }));
  const t0 = performance.now(), minMs = reduced() ? 350 : phone() ? 700 : 2600;
  const quick = reduced() || phone();
  let target = 0, w = track.offsetWidth, creep, goAt = Infinity;
  document.body.classList.add('splashing');

  // Progress moves by CSS transitions, so the compositor animates it even while JS is busy.
  const show = (p, ms) => {
    fill.style.transitionDuration = head.style.transitionDuration = `${ms}ms`;
    fill.style.transform = `scaleX(${p})`;
    head.style.transform = `translate3d(${p * w}px,0,0)`;
    for (const k of clips) if (!k.on && p >= k.t) { k.on = true; setTimeout(() => k.c.classList.add('cut'), ms * 0.6); }
  };
  const to = (p, ms = 900) => { p = Math.min(1, Math.max(target, p)); if (p === target) return; target = p; show(p, ms); };
  const onResize = () => { w = track.offsetWidth; show(target, 0); };
  addEventListener('resize', onResize);

  // Start the intro on a painted frame with the word's font ready, never mid-load.
  const started = (async () => {
    await Promise.race([document.fonts?.load?.('780 46px Inter').catch(() => {}), wait(400)]);
    await frame(); await frame();
    el.classList.add('go'); goAt = performance.now();
    to(0.08, 600);
    // slow creep so the bar never looks stalled between real steps
    creep = setInterval(() => to(Math.min(0.9, target + 0.03), 1200), 1100);
  })();

  const say = (text) => {
    if (status.textContent === text) return;
    // before the status line has faded in with the intro, just swap the words
    if (performance.now() - goAt < 1700 || goAt === Infinity) { status.textContent = text; return; }
    status.classList.remove('in'); void status.offsetWidth;
    status.textContent = text; status.classList.add('in');
  };
  return {
    step(p, text) { started.then(() => to(p)); if (text) say(text); },
    // resolves once the intro has played, so heavy rendering doesn't interrupt it
    async settled() { await started; if (!quick) await wait(Math.max(0, INTRO_MS - (performance.now() - t0))); },
    async finish() {
      await started;
      const left = minMs - (performance.now() - t0);
      if (left > 0) await wait(left);
      clearInterval(creep);
      to(1, 400); say('Ready');
      await wait(quick ? 0 : 460);
      removeEventListener('resize', onResize);
      clips.forEach((k) => k.c.classList.add('cut'));
      // show the app under the still-opaque splash and let it paint before the fade starts
      document.body.classList.remove('splashing');
      await frame(); await frame();
      document.body.classList.add('revealing');
      el.classList.add('out');
      await wait(reduced() ? 200 : phone() ? 320 : 760);
      el.remove();
      document.body.classList.remove('revealing');
    },
  };
}
