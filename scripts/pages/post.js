// post.js — public post page (pages/post.html?id=<id>)
// Opened from shared post links. Works for logged-out visitors: posts and the
// author's public profile fields are readable without an account.
(async function () {
  const root = document.getElementById('postPage');
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const avatar = name => (typeof defaultAvatar === 'function' ? defaultAvatar(name || 'User') : '');
  const when = d => d ? new Date(d).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const id = new URLSearchParams(location.search).get('id');

  function notFound(msg) {
    root.innerHTML = `<div class="ap-empty"><h2>${esc(msg || 'This post isn\'t available')}</h2>
      <p>It may have been removed by its author, or the link is incomplete.</p>
      <a class="ap-btn primary" href="swipe.html">Go to BreedLink</a></div>`;
  }
  if (!id || !/^\d+$/.test(id)) return notFound('This link is incomplete');

  const sb = await window.waitForSupabase();
  if (!sb) return notFound('Could not connect. Please try again.');

  const { data: rows, error } = await sb.from('posts').select('*').eq('id', id);
  const p = Array.isArray(rows) ? rows[0] : null;
  if (error || !p) return notFound();

  const [{ data: authors }, { data: { user } }] = await Promise.all([
    sb.from('profiles').select('id,name,profile_picture,location,account_type,is_verified,is_deleted').eq('id', p.user_id),
    sb.auth.getUser().catch(() => ({ data: { user: null } })),
  ]);
  const author = Array.isArray(authors) ? authors[0] : null;
  if (author && author.is_deleted) return notFound();
  const me = user || null;
  const isMine = !!(me && me.id === p.user_id);

  const name = author ? author.name : 'BreedLink member';
  const pic = (author && author.profile_picture) || avatar(name);
  const text = p.text || '';
  document.title = `${name} on BreedLink`;
  const setMeta = (sel, val) => { const m = document.querySelector(sel); if (m) m.setAttribute('content', val); };
  setMeta('meta[name="description"]', text.slice(0, 150) || 'See this post on BreedLink');
  setMeta('meta[property="og:title"]', `${name} on BreedLink`);
  setMeta('meta[property="og:description"]', text.slice(0, 150) || 'See this post on BreedLink');
  const imgs = Array.isArray(p.images) ? p.images.filter(Boolean) : [];
  if (imgs[0]) setMeta('meta[property="og:image"]', imgs[0]);

  // Comments are stored on the post: [{ author, authorImg, text, time, replies: [...] }]
  const comments = Array.isArray(p.comments) ? p.comments : [];
  const countAll = list => list.reduce((n, c) => n + 1 + countAll(Array.isArray(c.replies) ? c.replies : []), 0);
  const commentHTML = (c, depth) => `
    <div class="pp-cmt" style="margin-left:${Math.min(depth, 3) * 28}px">
      <img src="${esc(c.authorImg || avatar(c.author))}" alt="" data-onerror="this.style.visibility='hidden'">
      <div class="pp-cmt-body">
        <div class="pp-cmt-head"><strong>${esc(c.author || 'Member')}</strong><span>${esc(when(c.created_at || c.time))}</span></div>
        <div class="pp-cmt-text">${esc(c.text)}</div>
      </div>
    </div>
    ${(Array.isArray(c.replies) ? c.replies : []).map(r => commentHTML(r, depth + 1)).join('')}`;

  const role = author && author.account_type === 'enthusiast' ? 'Pet Lover' : author && author.account_type === 'vet' ? 'Veterinarian' : 'Breeder';
  root.innerHTML = `
    <a class="ap-back" href="swipe.html">← Back to BreedLink</a>
    <article class="ap-card pp-post">
      <div class="pp-author">
        <img src="${esc(pic)}" alt="" data-onerror="this.style.visibility='hidden'">
        <div>
          <div class="ap-owner-name">${esc(name)}${author && author.is_verified ? ' <span class="vbadge vbadge-verified">✓ Verified</span>' : ''}</div>
          <div class="ap-muted">${esc(role)}${author && author.location ? ' · ' + esc(author.location) : ''} · ${esc(when(p.created_at))}</div>
        </div>
      </div>
      ${text ? `<p class="pp-text">${esc(text)}</p>` : ''}
      ${imgs.length ? `<div class="pp-imgs pp-n${Math.min(imgs.length, 4)}">${imgs.slice(0, 4).map((src, i) =>
          `<button type="button" data-i="${i}"><img src="${esc(src)}" alt="" loading="lazy">${i === 3 && imgs.length > 4 ? `<span>+${imgs.length - 4}</span>` : ''}</button>`).join('')}</div>` : ''}
      ${p.video_url ? `<video class="ap-video" src="${esc(p.video_url)}" controls preload="metadata"></video>` : ''}
      <div class="pp-stats">${Number(p.likes) || 0} like${Number(p.likes) === 1 ? '' : 's'} · ${countAll(comments)} comment${countAll(comments) === 1 ? '' : 's'}</div>
      <div class="ap-actions">
        ${isMine
          ? `<a class="ap-btn primary" href="profile.html">Open in your profile</a>`
          : `<button type="button" class="ap-btn primary" id="engageBtn">${me ? 'Like &amp; comment' : 'Sign in to like &amp; comment'}</button>`}
        <button type="button" class="ap-btn" id="shareBtn">Share</button>
        ${author && !isMine ? `<a class="ap-btn" href="profile.html?user=${esc(author.id)}">View profile</a>` : ''}
      </div>
    </article>
    ${comments.length ? `<section class="ap-card"><h2>Comments</h2>${comments.map(c => commentHTML(c, 0)).join('')}</section>` : ''}`;

  root.querySelector('.pp-imgs')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (typeof window.openLightbox === 'function') window.openLightbox(imgs[+b.dataset.i]);
    else window.open(imgs[+b.dataset.i], '_self');
  });
  document.getElementById('shareBtn').addEventListener('click', () => window.sharePostLink(p.id));
  document.getElementById('engageBtn')?.addEventListener('click', () => {
    if (!me) {
      sessionStorage.setItem('breedlink_return_url', 'post.html?id=' + encodeURIComponent(p.id));
      location.href = 'login.html';
      return;
    }
    location.href = 'swipe.html?openpost=' + encodeURIComponent(p.id);
  });
})();
