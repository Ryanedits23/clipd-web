// Post a clip: upload to YouTube from clipd (with your permission), or a ready kit for TikTok, Instagram and X,
// then save the post link to Earn and submit it on Content Rewards yourself.
import { h, icon, modal, toast } from './ui.js';
import { blobURL, state, saveProject } from './store.js';
import { exportEdit } from './render.js';
import { loadAnalysis } from './pipeline.js';
import { seoTitle } from './seo.js';
import { clipFolder } from './exportui.js';
import { earnData, saveEarn, requiredBits, savePost, submitOnCR, angleOf, platformOf, PLAT } from './campaigns.js';
import { startWindow, refreshAlerts } from './submitalert.js';

const KIT = {
  tiktok: { label: 'TikTok', url: 'https://www.tiktok.com/tiktokstudio/upload' },
  reels: { label: 'Instagram', url: 'https://www.instagram.com/' },
  x: { label: 'X', url: 'https://x.com/compose/post' },
};
const clean = (t) => String(t || '').replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim();
const fileSafe = (t) => clean(t).replace(/[<>:/\\|?*\x00-\x1f#]+/g, '').replace(/\s+/g, ' ').slice(0, 64).replace(/[. ]+$/, '') || 'clip';

// Render a clip once into its video's clips folder (high quality); every platform uses the same file
export async function renderClipFile(project, clip, onP) {
  if (!window.native?.writeClip) throw new Error('Posting needs the desktop app');
  const an = await loadAnalysis(project.id), url = await blobURL(project.mediaKey), edit = structuredClone(clip.edit);
  const track = edit.music && state.music.find((t) => t.id === edit.music.trackId);
  const musicURL = track ? await blobURL(track.blobKey) : null;
  const { blob, ext } = await exportEdit({ url, D: an?.D, edit, musicURL, includeMusic: !!track, quality: 'high', onP });
  const file = await window.native.writeClip(clipFolder(project), `${fileSafe(seoTitle(clip))}.${ext}`, new Uint8Array(await blob.arrayBuffer()));
  clip.exportedAt = Date.now(); await saveProject(project);
  return file;
}
export const postCaption = (clip, camp) => {
  if (!camp) return [seoTitle(clip), clip.seo?.description, (clip.seo?.picked || []).join(' ')].filter(Boolean).join('\n\n');
  return `${clean(seoTitle(clip))} ${requiredBits(camp.f).join(' ')}`.replace(/\s+/g, ' ').trim();
};
// Upload to YouTube, log the post in Earn and start its submit window (the countdown starts once the video is public)
export async function uploadToYouTube(project, clip, { camp = null, privacy = 'public', title, caption, file, onP, onStage, account } = {}) {
  const yt = window.native?.yt;
  if (!yt) throw new Error('YouTube upload needs the desktop app');
  const f = file || await renderClipFile(project, clip, onP);
  onStage?.('upload');
  const text = caption ?? postCaption(clip, camp);
  const tags = (text.match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 15);
  const desc = /#shorts/i.test(text) ? text : `${text}\n#Shorts`;
  // 'studio': upload private with everything filled in, then you press Publish in YouTube Studio
  const studio = privacy === 'studio';
  const r = await yt.upload({ file: f, title: (title || clean(seoTitle(clip))).slice(0, 100), description: desc, tags, privacy: studio ? 'private' : privacy, ...(account ? { account } : {}) });
  if (!r.ok) throw Object.assign(new Error(r.error), { quota: /upload limit/i.test(r.error || '') });
  const url = `https://youtube.com/shorts/${r.id}`;
  const post = await savePost({ campaignId: camp?.id, url, hook: clean(clip.edit?.title?.text || clip.llm?.hook || clip.title), angle: angleOf(clip), clipId: clip.id });
  Object.assign(post, { ytId: r.id, ytTitle: (title || clean(seoTitle(clip))).slice(0, 100), fromClipd: true, viaStudio: studio, ytAccount: r.account || account || null });
  const live = !studio && (r.privacy || privacy) === 'public';
  if (camp) await startWindow(post, { live, title: post.ytTitle, campName: camp.f.name, studio });
  if (studio) window.native?.openExternal?.(`https://studio.youtube.com/video/${r.id}/edit`);
  return { url, id: r.id, privacy: studio ? 'studio' : r.privacy || privacy, post, file: f };
}

// The Post button on a clip card: pick the account, press Post, and clipd publishes it.
// · a channel you signed in with Google: clipd uploads and publishes it (public by default) — nothing else to do
// · a channel added only by its @handle: clipd can't sign in as it, so it saves the clip, copies the caption and opens the upload page
// The account you used last is picked next time. Campaign is optional; with one, clipd catches the link for Earn.
const VIS = [['public', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private'], ['studio', 'Review in Studio']];
export async function quickPost(project, clip, btn) {
  if (btn?.classList.contains('loading')) return;
  const yt = window.native?.yt;
  const d = await earnData();
  const { channelList } = await import('./channel.js');
  const { socialAccounts } = await import('./social.js');
  const load = async () => {
    const st = yt ? await yt.status().catch(() => ({})) : {};
    const ytc = (await channelList().catch(() => [])).filter((a) => !a.oauth || yt?.upload)
      .map((a) => {
        const auto = !!a.oauth && !!(a.canUpload ?? st.canUpload);
        return { id: a.id, platform: 'youtube', oauth: !!a.oauth, auto, ch: a.ch, cid: a.cid, title: a.title || (a.oauth ? 'Your Google channel' : a.handle), thumb: a.thumb,
          sub: auto ? 'Posts automatically' : a.oauth ? 'Sign in again to allow uploads' : `${a.handle} · you upload it` };
      });
    // TikTok and Instagram accounts from the Channel page: clipd prepares the post, you upload it in their app
    const so = (await socialAccounts().catch(() => [])).map((a) => ({ id: `${a.platform}:${a.id}`, platform: a.platform, auto: false, title: a.name || a.handle, thumb: a.avatar,
      handle: a.handle, sub: `${a.platform === 'tiktok' ? 'TikTok' : 'Instagram'}${a.handle ? ` · @${a.handle}` : ''} · you upload it` }));
    return [...ytc, ...so].sort((x, y) => (y.auto ? 1 : 0) - (x.auto ? 1 : 0));
  };
  let chans = await load(), canAdd = !!yt?.connect && !!(yt ? (await yt.status().catch(() => ({}))).clientId : false);
  let chan = chans.find((c) => c.id === localStorage.getItem('clipd.postChan')) || chans.find((c) => c.auto) || chans[0] || null;
  const dedicated = (c) => (c && d.campaigns.find((x) => x.id === d.chanCamp?.[c.id])) || null;
  let camp = dedicated(chan) || d.campaigns.find((c) => c.chosen) || null;
  let vis = localStorage.getItem('clipd.postVis') || 'public';

  const rows = h('div', { class: 'pc-list', role: 'radiogroup', 'aria-label': 'Account' });
  const drawRows = () => rows.replaceChildren(
    ...chans.map((c) => h('button', {
      class: `pc-row${c === chan ? ' on' : ''}`, role: 'radio', 'aria-checked': String(c === chan),
      onclick: () => { chan = c; const dc = dedicated(c); if (dc) { camp = dc; pick.value = dc.id; } drawRows(); sync(); },
    }, c.thumb ? h('img', { src: c.thumb, alt: '' }) : h('span', { class: 'pc-dot' }, icon(c.platform || 'youtube', 14)),
    h('span', { class: 'grow' }, h('span', { class: 'pc-t ellipsis' }, c.title), h('span', { class: `small ellipsis ${c.auto ? 'pc-auto' : 'muted'}` }, dedicated(c) ? `${c.sub} · for ${dedicated(c).f.name}` : c.sub)),
    h('span', { class: 'pc-check' }, icon('check', 14)))),
    canAdd ? h('button', { class: 'pc-row pc-add', onclick: addAccount }, h('span', { class: 'pc-dot' }, icon('plus', 14)), h('span', { class: 'grow' }, h('span', { class: 'pc-t' }, 'Add another account'), h('span', { class: 'muted small' }, 'Sign in on Google’s page and pick the channel'))) : null,
    !chans.length && !canAdd ? h('div', { class: 'empty-s' }, 'No account yet. On the Channel page, open “Upload Shorts from clipd” and sign in with Google once — then every channel you sign in appears here.') : null);
  async function addAccount(e) {
    const b = e.currentTarget; b.classList.add('loading');
    const r = await yt.connect('', '');
    b.classList.remove('loading');
    if (!r.ok) return toast(r.error || 'Sign-in cancelled', 'error', 6000);
    chans = await load(); chan = chans.find((c) => c.ch && c.ch === r.ch) || chan; drawRows(); sync();
    toast(`${r.title || 'Account'} added`, 'ok');
  }
  const pick = h('select', { 'aria-label': 'Campaign', onchange: (e) => { camp = d.campaigns.find((c) => c.id === e.target.value) || null; } },
    h('option', { value: '' }, 'No campaign'),
    ...[...d.campaigns].sort((a, b) => (b.chosen ? 1 : 0) - (a.chosen ? 1 : 0)).map((c) => h('option', { value: c.id, selected: c === camp }, c.f.name)));
  const visSel = h('select', { 'aria-label': 'Visibility', onchange: (e) => { vis = e.target.value; sync(); } }, VIS.map(([v, l]) => h('option', { value: v, selected: v === vis }, l)));
  const visField = h('div', { class: 'field' }, h('label', {}, 'Visibility'), visSel);
  const note = h('div', { class: 'muted small' });
  let postBtn;
  function sync() {
    visField.hidden = !chan?.auto;
    note.textContent = !chan ? 'Add an account to post.'
      : chan.auto ? (vis === 'studio' ? 'clipd uploads it with everything filled in and opens YouTube Studio — you press Publish.' : `clipd renders the clip and posts it to ${chan.title}${vis === 'public' ? ' publicly' : ` as ${vis}`}. You can keep working while it uploads.`)
        : chan.platform !== 'youtube' ? `clipd saves the clip, copies the caption and opens ${chan.platform === 'tiktok' ? 'TikTok' : 'Instagram'} for you to upload it as ${chan.title}.`
        : `clipd can’t sign in as ${chan.title}, so it saves the clip, copies the caption and opens YouTube for you to upload. Sign that channel in with Google to post automatically.`;
    if (postBtn) postBtn.disabled = !chan;
  }
  drawRows(); sync();
  const m = modal(`Post “${clean(seoTitle(clip)).slice(0, 48)}”`, h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', {}, 'Account'), rows),
    h('div', { class: 'pq-opts' }, h('div', { class: 'field' }, h('label', {}, 'Campaign'), pick), visField),
    note),
  [{ label: 'More options', onClick: () => openPost(project, clip) }, { label: 'Post', primary: true, onClick: () => { if (chan) postTo(project, clip, btn, chan, camp, vis); } }]);
  postBtn = [...m.el.querySelectorAll('.modal button')].find((b) => b.textContent === 'Post'); sync();
}

async function postTo(project, clip, btn, chan, camp, vis = 'public') {
  localStorage.setItem('clipd.postChan', chan.id);
  if (chan.auto) localStorage.setItem('clipd.postVis', vis);
  const label = btn?.lastChild, was = label?.textContent;
  const say = (t) => { if (label?.nodeType === 3) label.textContent = t; };
  btn?.classList.add('loading');
  try {
    if (chan.auto) {
      await uploadToYouTube(project, clip, { camp, privacy: vis, account: chan.ch || undefined, onP: (p) => say(`${Math.round(p * 100)}%`), onStage: () => say('Posting') });
      if (vis === 'studio') toast(`Uploaded to ${chan.title} — press Publish in YouTube Studio${camp ? `. clipd then copies the link and opens ${camp.f.name}` : ''}`, 'ok', 8000);
      else toast(`Posted to ${chan.title}${vis === 'public' ? '' : ` (${vis})`}${camp ? ` — logged in Earn for ${camp.f.name}` : ''}`, 'ok', 8000);
    } else {
      const f = await renderClipFile(project, clip, (p) => say(`${Math.round(p * 100)}%`));
      const cap = postCaption(clip, camp);
      try { if (window.native?.copyText) await window.native.copyText(cap); else await navigator.clipboard.writeText(cap); } catch { /* caption is also passed to the share sheet */ }
      if (camp) {
        const d = await earnData();
        (d.pending ||= []).push({ id: `${clip.id}-${Date.now()}`, at: Date.now(), channel: chan.title, campaignId: camp.id, clipId: clip.id, title: clean(seoTitle(clip)) });
        await saveEarn(); refreshAlerts();
      }
      const pl = chan.platform === 'tiktok' ? 'TikTok' : chan.platform === 'instagram' ? 'Instagram' : 'YouTube';
      if (window.native?.shareClip) {
        toast(`Caption copied — choose ${pl}, switch to ${chan.title}, paste the caption and upload`, 'ok', 9000);
        await window.native.shareClip(f, cap);
      } else {
        await window.native.showClip?.(f);
        window.native?.openExternal?.(chan.platform === 'tiktok' ? 'https://www.tiktok.com/upload' : chan.platform === 'instagram' ? 'https://www.instagram.com/' : chan.cid ? `https://studio.youtube.com/channel/${chan.cid}/videos/upload?d=ud` : 'https://www.youtube.com/upload');
        toast(`Caption copied — ${chan.platform === 'instagram' ? 'press Create, choose the highlighted clip' : `drag the highlighted clip into ${pl}`} as ${chan.title}, paste the caption and publish`, 'ok', 9000);
      }
    }
  } catch (e) { toast(e.quota ? 'YouTube’s daily upload limit is used up — it resets at midnight Pacific time' : e.message, 'error', 7000); }
  btn?.classList.remove('loading'); say(was);
}

export async function openPost(project, clip) {
  const d = await earnData();
  const yt = window.native?.yt;
  const st = yt ? await yt.status().catch(() => ({})) : {};
  const camps = [...d.campaigns].sort((a, b) => (b.chosen ? 1 : 0) - (a.chosen ? 1 : 0));
  const hook = clean(clip.edit?.title?.text || clip.llm?.hook || clip.title);
  let camp = camps.find((c) => c.chosen) || null, file = null, rendering = null;

  const captionFor = () => postCaption(clip, camp);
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
    bar.classList.add('run');
    rendering = renderClipFile(project, clip, (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; status.textContent = `Rendering ${Math.round(p * 100)}%`; })
      .then((f) => { file = f; status.textContent = 'Clip saved in your clips folder'; return f; });
    try { return await rendering; } catch (e) { rendering = null; bar.classList.remove('run'); status.textContent = ''; throw e; }
  }

  const link = h('input', { type: 'url', placeholder: 'Paste the post link once it’s live (TikTok, Instagram, YouTube or X)' });
  const setLink = (u) => { link.value = u; };

  // YouTube: uploaded by clipd through your own connected channel
  let privacy = 'studio';
  const seg = h('div', { class: 'seg' }, [['studio', 'Publish in Studio'], ['public', 'Public'], ['unlisted', 'Unlisted'], ['private', 'Private']].map(([v, l]) =>
    h('button', { class: v === privacy ? 'on' : '', onclick: (e) => { privacy = v; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget)); } }, l)));
  const ytOut = h('div', { class: 'muted small' });
  const ytBtn = h('button', { class: 'btn primary sm', onclick: async () => {
    if (ytBtn.classList.contains('loading')) return;
    ytBtn.classList.add('loading'); ytOut.textContent = '';
    try {
      const f = await render();
      status.textContent = 'Uploading to YouTube…';
      const r = await uploadToYouTube(project, clip, { camp, privacy, title: title.value, caption: caption.value, file: f });
      const u = `https://youtube.com/shorts/${r.id}`;
      setLink(u); status.textContent = 'Uploaded';
      if (r.privacy === 'studio') {
        ytOut.replaceChildren(h('div', { class: 'note' }, icon('info', 16), h('span', {},
          'Uploaded with title, description and tags filled in. Press Publish in YouTube Studio — clipd then copies the link and opens the campaign page for you. ',
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.native.openExternal?.(`https://studio.youtube.com/video/${r.id}/edit`); } }, 'Reopen Studio'), '.')));
        toast(camp ? 'Opened YouTube Studio — press Publish there and clipd takes it from here' : 'Opened YouTube Studio — press Publish there', 'ok', 7000);
        ytBtn.classList.remove('loading'); return;
      }
      ytOut.replaceChildren(h('span', {}, 'Live at '), h('a', { href: u, onclick: (e) => { e.preventDefault(); window.native.openExternal?.(u); } }, u));
      if (privacy !== 'private' && r.privacy === 'private') {
        if (camp) toast('Make it public in YouTube Studio, then press “It’s public” on the submit alert to start your 30 minutes', 'info', 8000);
        ytOut.append(h('div', { class: 'note warn' }, icon('info', 16), h('span', {},
          'YouTube made this upload private: Google locks uploads from apps it hasn’t audited. Make it public in YouTube Studio — ',
          h('a', { href: '#', onclick: (e) => { e.preventDefault(); window.native.openExternal?.(`https://studio.youtube.com/video/${r.id}/edit`); } }, 'open it'), '.')));
      } else toast(camp ? 'Posted to YouTube — your 30-minute submit window has started' : 'Posted to YouTube', 'ok');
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
