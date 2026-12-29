// animal.js — public animal page (pages/animal.html?id=<id>)
// Opened from shared links. Works for logged-out visitors: animals and the
// owner's public profile fields are readable without an account.
(async function () {
  const root = document.getElementById('animalPage');
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const FALLBACK = 'https://images.unsplash.com/photo-1543466835-00a7907e9de1?w=800';
  const id = new URLSearchParams(location.search).get('id');

  function notFound(msg) {
    root.innerHTML = `<div class="ap-empty"><h2>${esc(msg || 'This animal isn\'t available')}</h2>
      <p>It may have been removed by its owner, or the link is incomplete.</p>
      <a class="ap-btn primary" href="swipe.html">Browse animals</a></div>`;
  }
  if (!id || !/^\d+$/.test(id)) return notFound('This link is incomplete');

  const sb = await window.waitForSupabase();
  if (!sb) return notFound('Could not connect. Please try again.');

  const { data: rows, error } = await sb.from('animals').select('*').eq('id', id);
  const a = Array.isArray(rows) ? rows[0] : null;
  if (error || !a) return notFound();

  const [{ data: owners }, { data: { user } }] = await Promise.all([
    sb.from('profiles').select('id,name,username,profile_picture,location,account_type,is_verified,is_deleted').eq('id', a.user_id),
    sb.auth.getUser().catch(() => ({ data: { user: null } })),
  ]);
  const owner = Array.isArray(owners) ? owners[0] : null;
  if (owner && owner.is_deleted) return notFound();
  const me = user || null;
  const isOwner = !!(me && me.id === a.user_id);

  // ── Page title + share meta (helps apps that read the page after it loads)
  const breedLine = [a.breed, a.type || a.species].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(' · ');
  const summary = [breedLine, a.gender, a.age, owner && owner.location].filter(Boolean).join(' · ');
  document.title = `${a.name || 'Animal'} | BreedLink`;
  const setMeta = (sel, attr, val) => { const m = document.querySelector(sel); if (m) m.setAttribute(attr, val); };
  setMeta('meta[name="description"]', 'content', summary || 'See this animal on BreedLink');
  setMeta('meta[property="og:title"]', 'content', `${a.name || 'Animal'} on BreedLink`);
  setMeta('meta[property="og:description"]', 'content', summary || 'See this animal on BreedLink');
  if (a.image_url) setMeta('meta[property="og:image"]', 'content', a.image_url);

  // ── Gallery
  const imgs = [a.image_url, ...(Array.isArray(a.image_urls) ? a.image_urls : [])].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i);
  if (!imgs.length) imgs.push(FALLBACK);

  // ── Facts
  const yesNo = v => v ? '<span class="ap-yes">Yes</span>' : '<span class="ap-no">No</span>';
  const facts = [
    ['Breed', esc(a.breed)], ['Type', esc(a.type || a.species)], ['Category', esc(a.category)],
    ['Gender', esc(a.gender)], ['Age', esc(a.age)],
    a.birth_date ? ['Birth date', esc(new Date(a.birth_date).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' }))] : null,
    ['Color', esc(a.color)], a.weight ? ['Weight', esc(a.weight) + ' kg'] : null,
    ['Vaccinated', yesNo(a.is_vaccinated)], ['Dewormed', yesNo(a.is_dewormed)],
    a.last_vet_check ? ['Last vet check', esc(new Date(a.last_vet_check).toLocaleDateString())] : null,
  ].filter(f => f && f[1]);
  const lineage = [
    a.parent_sire ? ['Sire (father)', esc(a.parent_sire)] : null,
    a.parent_dam ? ['Dam (mother)', esc(a.parent_dam)] : null,
    a.litter_registration ? ['Litter registration', esc(a.litter_registration)] : null,
  ].filter(Boolean);
  const docs = Array.isArray(a.health_documents) ? a.health_documents : [];
  const verifiedBadge = window.VerifyUI ? VerifyUI.badge(a) : '';
  const status = a.status || 'Available';
  const ownerName = owner ? owner.name : 'BreedLink member';
  const ownerPic = owner && owner.profile_picture ? owner.profile_picture : (typeof defaultAvatar === 'function' ? defaultAvatar(ownerName) : '');
  const factRows = list => list.map(([k, v]) => `<div class="ap-fact"><span>${k}</span><strong>${v}</strong></div>`).join('');

  root.innerHTML = `
    <a class="ap-back" href="swipe.html">← Browse more animals</a>
    <div class="ap-layout">
      <section class="ap-media">
        <div class="ap-main-img"><img id="mainImg" src="${esc(imgs[0])}" alt="${esc(a.name)}" data-onerror="useImage(this,${jsArg(FALLBACK)})"></div>
        ${imgs.length > 1 ? `<div class="ap-thumbs">${imgs.map((src, i) => `<button type="button" class="${i ? '' : 'on'}" data-i="${i}" aria-label="Photo ${i + 1}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
        ${a.video_url ? `<video class="ap-video" src="${esc(a.video_url)}" controls preload="metadata"></video>` : ''}
      </section>

      <section class="ap-info">
        <div class="ap-card">
          <div class="ap-head">
            <div>
              <h1>${esc(a.name || 'Unnamed')}</h1>
              <div class="ap-sub">${esc(breedLine)}${owner && owner.location ? ' · ' + esc(owner.location) : ''}</div>
            </div>
            <span class="ap-status ${/avail/i.test(status) ? 'ok' : ''}">${esc(status)}</span>
          </div>
          ${a.price ? `<div class="ap-price">₱ ${Number(a.price).toLocaleString()}</div>` : ''}
          ${verifiedBadge ? `<div class="ap-verified">${verifiedBadge}${a.verified_at ? `<span> · ${esc(new Date(a.verified_at).toLocaleDateString())}</span>` : ''}</div>` : ''}
          <div class="ap-actions">
            ${isOwner
              ? `<a class="ap-btn primary" href="profile.html">Manage in your profile</a>`
              : `<button type="button" class="ap-btn primary" id="msgBtn">${me ? 'Message owner' : 'Sign in to message owner'}</button>`}
            <button type="button" class="ap-btn" id="shareBtn">Share</button>
          </div>
        </div>

        <div class="ap-card">
          <h2>Details</h2>
          <div class="ap-facts">${factRows(facts)}</div>
        </div>

        ${a.description ? `<div class="ap-card"><h2>About ${esc(a.name || '')}</h2><p class="ap-desc">${esc(a.description)}</p></div>` : ''}

        ${lineage.length ? `<div class="ap-card"><h2>Lineage</h2><div class="ap-facts">${factRows(lineage)}</div></div>` : ''}

        <div class="ap-card">
          <h2>Health records</h2>
          ${docs.length
            ? `<p class="ap-muted">${docs.length} document${docs.length > 1 ? 's' : ''} on file. Records are private: the owner and BreedLink vets can open them.</p>
               ${me ? `<div class="ap-docs">${docs.map((d, i) => `<button type="button" class="ap-doc" data-doc="${esc(d.url || d)}">${esc(d.name || 'Document ' + (i + 1))}</button>`).join('')}</div>` : ''}`
            : '<p class="ap-muted">No health documents uploaded yet.</p>'}
        </div>

        <div class="ap-card ap-owner">
          <img src="${esc(ownerPic)}" alt="" data-onerror="this.style.visibility='hidden'">
          <div class="ap-owner-info">
            <div class="ap-owner-name">${esc(ownerName)}${owner && owner.is_verified ? ' <span class="vbadge vbadge-verified">✓ Verified</span>' : ''}</div>
            <div class="ap-muted">${esc(owner && owner.account_type === 'enthusiast' ? 'Pet Lover' : owner && owner.account_type === 'vet' ? 'Veterinarian' : 'Breeder')}${owner && owner.location ? ' · ' + esc(owner.location) : ''}</div>
          </div>
          ${owner ? `<a class="ap-btn" href="profile.html?user=${esc(owner.id)}">View profile</a>` : ''}
        </div>
      </section>
    </div>`;

  // ── Interactions
  const main = document.getElementById('mainImg');
  root.querySelector('.ap-thumbs')?.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    main.src = imgs[+b.dataset.i];
    root.querySelectorAll('.ap-thumbs button').forEach(x => x.classList.toggle('on', x === b));
  });
  main.addEventListener('click', () => { if (typeof window.openLightbox === 'function') window.openLightbox(main.src); });

  document.getElementById('shareBtn').addEventListener('click', () => window.shareAnimal(a.id, a.name));

  const msgBtn = document.getElementById('msgBtn');
  if (msgBtn) msgBtn.addEventListener('click', () => {
    if (!me) {
      sessionStorage.setItem('breedlink_return_url', 'animal.html?id=' + encodeURIComponent(a.id));
      location.href = 'login.html';
      return;
    }
    const open = window.openMessengerGlobal || window.openMessagesModal;
    if (open) open({ id: a.user_id, name: ownerName, avatar: owner && owner.profile_picture || '' });
  });

  root.querySelector('.ap-docs')?.addEventListener('click', e => {
    const b = e.target.closest('[data-doc]'); if (b && window.openHealthDoc) window.openHealthDoc(b);
  });
})();
