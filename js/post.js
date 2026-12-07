// Post a clip: upload to YouTube from clipd (with your permission), or a ready kit for TikTok, Instagram and X,
// then save the post link to Earn and submit it on Content Rewards yourself.
import { h, icon, modal, toast } from './ui.js';
import { blobURL, state, saveProject } from './store.js';
import { exportEdit } from './render.js';
import { loadAnalysis } from './pipeline.js';
import { seoTitle } from './seo.js';
import { clipFolder } from './exportui.js';
import { earnData, requiredBits, savePost, submitOnCR, angleOf, platformOf, PLAT } from './campaigns.js';

const KIT = {
  tiktok: { label: 'TikTok', url: 'https://www.tiktok.com/tiktokstudio/upload' },
  reels: { label: 'Instagram', url: 'https://www.instagram.com/' },
  x: { label: 'X', url: 'https://x.com/compose/post' },
};
const clean = (t) => String(t || '').replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
const fileSafe = (t) => clean(t).replace(/[<>:/\\|?*\x00-\x1f#]+/g, '').replace(/\s+/g, ' ').slice(0, 64).replace(/[. ]+$/, '') || 'clip';

export async function openPost(project, clip) {
  const d = await earnData();
  const yt = window.native?.yt;
  const st = yt ? await yt.status().catch(() => ({})) : {};
  const camps = [...d.campaigns].sort((a, b) => (b.chosen ? 1 : 0) - (a.chosen ? 1 : 0));
  const hook = clean(clip.edit?.title?.text || clip.llm?.hook || clip.title);
  let camp = camps.find((c) => c.chosen) || null, file = null, rendering = null;

  const captionFor = () => {
    const tags = (clip.seo?.picked || []).join(' ');
    if (!camp) return [seoTitle(clip), clip.seo?.description, tags].filter(Boolean).join('\n\n');
    return `${clean(seoTitle(clip))} ${requiredBits(camp.f).join(' ')}`.replace(/\s+/g, ' ').trim();
  };
  const title = h('input', { type: 'text', maxlength: 100, value: clean(seoTitle(clip)).slice(0, 100) });
  const caption = h('textarea', { rows: 4 }); caption.value = captionFor();
  const rules = h('div', { class: 'muted small' });
  const showRules = () => {
    if (!camp) { rules.textContent = ''; return; }
    const f = camp.f, bits = [];
    if (f.platforms.length) bits.push(`Allowed: ${f.platforms.map((p) => PLAT[p]).join(', ')}`);
    if (f.minLen || f.maxLen) bits.push(`Length ${f.minLen ?? '?'}–${f.maxLen ?? '?'} s (this clip ${Math.round(clip.end - clip.start)} s)`);
    if (f.lockedRules) bits.push(`${f.lockedRules} rule${f.lockedRules === 1 ? '' : 's'} shown only after you join — check the campaign page`);
    rules.textContent = bits.join(' · ') || 'Check the campaign page for its rules.';
  };
  const pick = h('select', { onchange: (e) => { camp = camps.find((c) => c.id === e.target.value) || null; caption.value = captionFor(); showRules(); } },
    h('option', { value: '' }, 'No campaign'), camps.map((c) => h('option', { value: c.id, selected: c === camp }, c.f.name)));
  showRules();

  const bar = h('div', { class: 'progress' }, h('i'));
  const status = h('div', { class: 'muted small' });
  // Render once into your clips folder; every platform uses the same file
  async function render() {
    if (file) return file;
    if (rendering) return rendering;
    rendering = (async () => {
      if (!window.native?.writeClip) throw new Error('Posting needs the desktop app');
      const an = await loadAnalysis(project.id), url = await blobURL(project.mediaKey), edit = structuredClone(clip.edit);
      const track = edit.music && state.music.find((t) => t.id === edit.music.trackId);
      const musicURL = track ? await blobURL(track.blobKey) : null;
      bar.classList.add('run');
      const { blob, ext } = await exportEdit({ url, D: an?.D, edit, musicURL, includeMusic: !!track, quality: 'high', onP: (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; status.textContent = `Rendering ${Math.round(p * 100)}%`; } });
      file = await window.native.writeClip(clipFolder(project), `${fileSafe(seoTitle(clip))}.${ext}`, new Uint8Array(await blob.arrayBuffer()));
      status.textContent = 'Clip saved in your clips folder';
      clip.exportedAt = Date.now(); await saveProject(project);
      return file;
    })();
    try { return await rendering; } catch (e) { rendering = null; bar.classList.remove('run'); status.textContent = ''; throw e; }
  }

  const link = h('input', { type: 'url', placeholder: 'Paste the post link once it’s live (TikTok, Instagram, YouTube or X)' });
  const setLink = (u) => { link.value = u; };

  // YouTube: uploaded by clipd through your own connected channel
  let privacy = 'public';
  const seg = h('div', { class: 'seg' }, [['public', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private']].map(([v, l]) =>
    h('button', { class: v === privacy ? 'on' : '', onclick: (e) => { privacy = v; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } }, l)));
  const ytOut = h('div', { class: 'muted small' });
  const ytBtn = h('button', { class: 'btn primary sm', onclick: async () => {
    if (ytBtn.classList.contains('loading')) return;
    ytBtn.classList.add('loading'); ytOut.textContent = '';
    try {
      const f = await render();
      status.textContent = 'Uploading to YouTube…';
      const tags = (caption.value.match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 15);
      const desc = /#shorts/i.test(caption.value) ? caption.value : `${caption.value}\n#Shorts`;
      const r = await yt.upload({ file: f, title: title.value || clean(seoTitle(clip)), description: desc, tags, privacy });
      if (!r.ok) throw new Error(r.error);
      const u = `https://youtube.com/shorts/${r.id}`;
      setLink(u); status.textContent = 'Uploaded';
      ytOut.replaceChildren(h('span', {}, 'Live at '), h('a', { href: u, onclick: (e) => { e.preventDefault(); window.native.openExternal?.(u); } }, u));
      if (privacy !== 'private' && r.privacy === 'private') {
        ytOut.append(h('div', { class: 'note warn' }, icon('info', 16), h('span', {},
          'YouTube made this upload private: Google locks uploads from apps it hasn’t audited. Make it public in YouTube Studio — ',
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.native.openExternal?.(`https://studio.youtube.com/video/${r.id}/edit`); } }, 'open it'), '.')));
      } else toast('Posted to YouTube', 'ok');
    } catch (e) { status.textContent = ''; toast(e.message, 'error', 6000); }
    ytBtn.classList.remove('loading');
  } }, icon('upload', 14), 'Upload to YouTube');
  const ytBody = !yt ? h('div', { class: 'muted small' }, 'YouTube upload needs the desktop app.')
    : !st.connected ? h('div', { class: 'muted small' }, 'Connect your channel on the Channel page to upload from clipd.')
      : !st.canUpload ? h('div', { class: 'note' }, icon('info', 16), h('span', {}, 'Reconnect your channel on the Channel page to allow uploads — clipd only asked to read stats before.'))
        : h('div', { class: 'stack' }, h('div', { class: 'earn-row' }, seg, ytBtn), ytOut,
          h('div', { class: 'muted small' }, 'Your Google app can upload about 6 videos a day on YouTube’s default quota.'));

  // TikTok, Instagram, X: no public posting for personal apps — copy the caption, show the file, open the upload page
  const kit = h('div', { class: 'earn-row' }, Object.entries(KIT).map(([k, p]) => h('button', { class: 'btn sm ghost', onclick: async (e) => {
    const b = e.currentTarget; b.classList.add('loading');
    try {
      const f = await render();
      try { await navigator.clipboard.writeText(caption.value); } catch { /* caption stays on screen */ }
      // phone: the share sheet hands the clip straight to the app
      if (window.native.shareClip) { toast(`Caption copied — choose ${p.label} in the share sheet`, 'ok', 6000); await window.native.shareClip(f, caption.value); }
      else {
        await window.native.showClip(f);
        window.native.openExternal ? window.native.openExternal(p.url) : window.open(p.url, '_blank');
        toast(`Caption copied — drag the highlighted clip into ${p.label}`, 'ok', 6000);
      }
    } catch (err) { toast(err.message, 'error', 6000); }
    b.classList.remove('loading');
  } }, `Post on ${p.label}`)));

  const body = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', {}, 'Campaign'), pick, rules),
    h('div', { class: 'field' }, h('label', {}, 'Title (YouTube)'), title),
    h('div', { class: 'field' }, h('label', {}, 'Caption'), caption),
    h('div', { class: 'field' }, h('label', {}, 'YouTube Shorts'), ytBody),
    h('div', { class: 'field' }, h('label', {}, 'TikTok, Instagram, X'), kit,
      h('div', { class: 'muted small' }, 'These apps don’t let personal tools post for you: clipd copies the caption, shows the clip and opens the upload page.')),
    bar, status,
    h('div', { class: 'field' }, h('label', {}, 'Post link'), link,
      h('div', { class: 'earn-row' },
        h('button', { class: 'btn sm ghost', onclick: async () => {
          const u = link.value.trim();
          if (!/^https:\/\//.test(u) || !platformOf(u)) { link.focus(); return toast('Paste the live post link first', 'error'); }
          await savePost({ campaignId: camp?.id, url: u, hook, angle: angleOf(clip), clipId: clip.id });
          toast('Saved to Earn › Daily review', 'ok');
        } }, 'Save to Earn'),
        h('button', { class: 'btn sm primary', onclick: async () => {
          const u = link.value.trim();
          if (u && /^https:\/\//.test(u) && platformOf(u)) await savePost({ campaignId: camp?.id, url: u, hook, angle: angleOf(clip), clipId: clip.id });
          await submitOnCR(camp, u || null);
        } }, icon('external', 14), 'Submit on Content Rewards')),
      h('div', { class: 'muted small' }, 'Content Rewards opens in a clipd window: sign in there, press Submit and paste the link. clipd never sees your login.')));
  return modal(`Post “${clean(clip.title)}”`, body, [{ label: 'Done' }]);
}
