// Animated loading screen: progress follows real start-up work, then reveals Home.
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => document.documentElement.classList.contains('mobile');

export function startSplash() {
  const el = document.getElementById('splash');
  if (!el) return { step() {}, finish: async () => {} };
  const fill = el.querySelector('.sp-fill'), head = el.querySelector('.sp-head'), status = el.querySelector('.sp-status');
  const clips = [...el.querySelectorAll('.sp-clips i')].map((c) => ({ c, t: +c.style.getPropertyValue('--t'), on: false }));
  const track = el.querySelector('.sp-track');
  let w = track.offsetWidth;
  const onResize = () => { w = track.offsetWidth; };
  addEventListener('resize', onResize);
  const moveHead = (x) => { head.style.transform = `translate3d(${x * w}px,0,0)`; };
  const t0 = performance.now(), minMs = reduced() ? 350 : phone() ? 700 : 2600;
  let target = 0.08, shown = 0, raf;
  const tick = () => {
    // ease toward the real target, creeping slowly so it never stalls visually
    target = Math.min(0.97, target + 0.0006);
    shown += (target - shown) * 0.07;
    fill.style.transform = `scaleX(${shown})`;
    moveHead(shown);
    for (const k of clips) if (!k.on && shown >= k.t) { k.on = true; k.c.classList.add('cut'); }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  const say = (text) => {
    if (status.textContent === text) return;
    status.classList.remove('in'); void status.offsetWidth;
    status.textContent = text; status.classList.add('in');
  };
  return {
    step(p, text) { target = Math.max(target, p); if (text) say(text); },
    async finish() {
      const wait = minMs - (performance.now() - t0);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      target = 1; say('Ready');
      await new Promise((r) => setTimeout(r, reduced() || phone() ? 0 : 420));
      cancelAnimationFrame(raf);
      fill.style.transform = 'scaleX(1)'; moveHead(1); removeEventListener('resize', onResize);
      clips.forEach((k) => k.c.classList.add('cut'));
      document.body.classList.add('revealing');
      el.classList.add('out');
      await new Promise((r) => setTimeout(r, reduced() ? 200 : phone() ? 320 : 760));
      el.remove();
      document.body.classList.remove('revealing');
    },
  };
}
