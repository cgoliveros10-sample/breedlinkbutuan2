// vet.js — vet application, vet review queue, admin approvals
(async function () {
  const sb = await window.waitForSupabase();
  const view = document.getElementById('view'), tabs = document.getElementById('tabs');
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const { data: { user } } = await sb.auth.getUser();
  if (!user) { location.href = 'login.html'; return; }
  const { data: me } = await sb.from('profiles').select('id,name,account_type,vet_status,clinic_name,clinic_id,clinic_role,is_admin').eq('id', user.id).single();
  const canReview = me.vet_status === 'approved' || me.is_admin;
  const inClinic = me.vet_status === 'approved' && !!me.clinic_id;
  const tabList = [];
  if (canReview) tabList.push(['queue', 'Review queue']);
  if (inClinic) tabList.push(['clinic', 'My clinic']);
  if (me.is_admin) tabList.push(['admin', 'New clinics']);
  if (me.account_type === 'vet' || me.vet_status === 'pending' || me.vet_status === 'rejected') tabList.push(['apply', 'My vet status']);
  if (!tabList.length) { view.innerHTML = '<div class="vet-empty"><strong>This panel is for vets and admins</strong>Choose the Veterinarian account type when you sign up to apply.</div>'; return; }
  tabs.innerHTML = '<div class="vet-tabs-inner">' + tabList.map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('') + '</div>';
  tabs.onclick = e => e.target.dataset.k && show(e.target.dataset.k);
  const act = async (fn, args, btn) => {
    if (btn) { btn.disabled = true; btn.closest('.vet-actions')?.querySelectorAll('button').forEach(b => b.disabled = true); }
    const { error } = await sb.rpc(fn, args);
    if (error) { if (btn) btn.closest('.vet-actions')?.querySelectorAll('button').forEach(b => b.disabled = false); return void BLDialog.alert(error.message, { tone: 'error', title: 'Something went wrong' }); }
    await show(current);
    if (window.VerifyUI && VerifyUI.refreshCount) VerifyUI.refreshCount();
  };
  let current;

  // ── Applicant card: photo, profile link, details and license documents ──
  const APPLICANT_COLS = 'id,name,profile_picture,location,bio,license_no,vet_documents,vet_applied_at,created_at,clinic_name,clinic_role,vet_status';
  const initials = n => String(n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const ago = ts => {
    if (!ts) return '';
    const m = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
    if (m < 1) return 'just now'; if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
    const d = Math.round(h / 24); return d < 30 ? d + ' day' + (d > 1 ? 's' : '') + ' ago' : new Date(ts).toLocaleDateString();
  };
  function applicantCard(p, opts) {
    const docs = Array.isArray(p.vet_documents) ? p.vet_documents : [];
    const avatar = p.profile_picture
      ? `<img class="vet-avatar" src="${esc(p.profile_picture)}" alt="" data-onerror="this.style.visibility='hidden'">`
      : `<div class="vet-avatar vet-avatar-i">${esc(initials(p.name))}</div>`;
    const docHtml = docs.length
      ? `<div class="vet-docs">${docs.map((d, i) => {
          const isImg = /^image\//.test(d.type || '') || /\.(jpe?g|png|webp)$/i.test(d.url || '');
          return `<button type="button" class="vet-doc${isImg ? ' is-img' : ''}" data-doc="${esc(d.url)}" title="Open ${esc(d.name || 'document')}">
            ${isImg ? '' : '<span class="vet-doc-pdf">PDF</span>'}<span class="vet-doc-name">${esc(d.name || 'Document ' + (i + 1))}</span></button>`;
        }).join('')}</div>`
      : '<div class="vet-meta">No documents attached</div>';
    return `<div class="vet-card vet-applicant">
      <div class="vet-row">${avatar}<div style="flex:1;min-width:0;">
        <div class="vet-title">${opts.title || esc(p.name)}</div>
        <div class="vet-meta">${opts.subtitle || ''}</div>
        <div class="vet-meta"><a href="profile.html?user=${esc(p.id)}">View ${esc(p.name)}'s profile</a>${p.location ? ' · ' + esc(p.location) : ''}</div>
        <div class="vet-meta">License: <strong>${esc(p.license_no || 'not given')}</strong>${p.vet_applied_at ? ' · Applied ' + ago(p.vet_applied_at) : ''} · Member since ${new Date(p.created_at).toLocaleDateString([], { month: 'short', year: 'numeric' })}</div>
        ${p.bio ? `<div class="vet-meta vet-bio">${esc(p.bio).slice(0, 220)}</div>` : ''}
      </div></div>
      ${docHtml}
      <div class="vet-actions">${opts.buttons}</div></div>`;
  }
  // Load image thumbnails for license documents (private bucket → signed URLs).
  async function hydrateDocs() {
    if (!window.StorageAPI) return;
    await Promise.all([...view.querySelectorAll('.vet-doc.is-img')].map(async b => {
      try { const url = await StorageAPI.getSignedUrl('documents', b.dataset.doc, 3600); b.style.backgroundImage = `url("${url}")`; } catch (_) {}
    }));
  }
  function openDoc(btn) {
    StorageAPI.openFile('documents', btn.dataset.doc).catch(() => BLDialog.alert('Could not open this document.', { tone: 'error' }));
  }

  async function show(k) {
    current = k;
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === k));
    if (k === 'queue') return queue();
    if (k === 'clinic') return clinic();
    if (k === 'admin') return admin();
    return apply();
  }

  // ── My clinic: only members of this clinic see it. The owner and clinic
  //    admins accept or decline vets who ask to join, and manage members.
  async function clinic() {
    const [{ data: c }, { data: people }] = await Promise.all([
      sb.from('clinics').select('id,name,owner_id,status').eq('id', me.clinic_id).single(),
      sb.from('profiles').select(APPLICANT_COLS).eq('clinic_id', me.clinic_id),
    ]);
    // My role may have changed since the page loaded.
    const mine = (people || []).find(p => p.id === me.id);
    const role = mine ? mine.clinic_role : me.clinic_role;
    const canManage = role === 'owner' || role === 'admin' || me.is_admin;
    const roleLabel = { owner: 'Owner', admin: 'Clinic admin', vet: 'Vet' };
    const pending = (people || []).filter(p => p.vet_status === 'pending' && p.clinic_role !== 'owner');
    const members = (people || []).filter(p => p.vet_status === 'approved')
      .sort((a, b) => ['owner', 'admin', 'vet'].indexOf(a.clinic_role) - ['owner', 'admin', 'vet'].indexOf(b.clinic_role) || String(a.name).localeCompare(String(b.name)));

    let html = `<div class="vet-card"><div class="vet-title">${esc(c ? c.name : me.clinic_name)}</div>
      <div class="vet-meta">You are ${roleLabel[role] ? 'the ' + roleLabel[role].toLowerCase() : 'a member'} of this clinic · ${members.length} vet${members.length === 1 ? '' : 's'}</div>
      <div class="vet-meta">Listings your clinic approves show “✓ Verified by ${esc(c ? c.name : me.clinic_name)}”.</div></div>`;

    if (canManage) {
      html += '<h3 class="vet-section">Requests to join</h3>';
      html += pending.length ? pending.map(p => applicantCard(p, {
          subtitle: '<span class="vet-tag">Wants to join</span>' + esc(c ? c.name : me.clinic_name),
          buttons: `<button class="vet-approve" data-accept="${p.id}">Accept</button><button class="vet-reject" data-decline="${p.id}">Decline</button>`,
        })).join('')
        : '<div class="vet-empty"><strong>No requests</strong>Vets who apply under your clinic name will show up here.</div>';
    }

    html += '<h3 class="vet-section">Members</h3>';
    html += members.map(p => {
      const btns = [];
      if (p.id !== me.id && p.clinic_role !== 'owner') {
        if (role === 'owner' || me.is_admin) {
          btns.push(p.clinic_role === 'admin'
            ? `<button class="vet-reject" data-role="vet" data-user="${p.id}">Make regular vet</button>`
            : `<button class="vet-approve" data-role="admin" data-user="${p.id}">Make clinic admin</button>`);
        }
        if (role === 'owner' || me.is_admin || (role === 'admin' && p.clinic_role === 'vet')) {
          btns.push(`<button class="vet-reject" data-remove="${p.id}" data-name="${esc(p.name)}">Remove</button>`);
        }
      }
      const avatar = p.profile_picture
        ? `<img class="vet-avatar vet-avatar-sm" src="${esc(p.profile_picture)}" alt="">`
        : `<div class="vet-avatar vet-avatar-sm vet-avatar-i">${esc(initials(p.name))}</div>`;
      return `<div class="vet-card"><div class="vet-row">${avatar}<div>
        <div class="vet-title"><a class="vet-name-link" href="profile.html?user=${esc(p.id)}">${esc(p.name)}</a>${p.id === me.id ? ' (you)' : ''}</div>
        <div class="vet-meta"><span class="vet-tag">${roleLabel[p.clinic_role] || 'Vet'}</span>License: ${esc(p.license_no || 'not given')}</div></div></div>
        ${btns.length ? `<div class="vet-actions">${btns.join('')}</div>` : ''}</div>`;
    }).join('');

    view.innerHTML = html;
    hydrateDocs();
    view.onclick = e => {
      const t = e.target.closest('button'); if (!t) return;
      const d = t.dataset;
      if (d.doc) openDoc(t);
      else if (d.accept) act('review_clinic_vet', { _user: d.accept, _approve: true }, t);
      else if (d.decline) { BLDialog.confirm('Decline this vet\'s request to join?', { danger: true, okText: 'Decline' }).then(ok => ok && act('review_clinic_vet', { _user: d.decline, _approve: false }, t)); }
      else if (d.role) act('set_clinic_role', { _user: d.user, _role: d.role }, t);
      else if (d.remove) { BLDialog.confirm('Remove ' + d.name + ' from your clinic? They will no longer be able to verify listings.', { danger: true, okText: 'Remove' }).then(ok => ok && act('remove_clinic_vet', { _user: d.remove }, t)); }
    };
  }

  // ── Review queue: each card shows the owner (photo + profile), the
  //    listing's photos, its details and its health documents.
  const EMPTY_QUEUE = '<div class="vet-empty"><strong>No requests waiting</strong>New verification requests will show up here.</div>';
  const docList = v => (Array.isArray(v) ? v : []).filter(Boolean).map((d, i) => typeof d === 'string'
    ? { url: d, name: 'Document ' + (i + 1), type: '' } : d);
  function docButtons(docs) {
    return `<div class="vet-docs">${docs.map((d, i) => {
      const isImg = /^image\//.test(d.type || '') || /\.(jpe?g|png|webp)$/i.test(d.url || '');
      return `<button type="button" class="vet-doc${isImg ? ' is-img' : ''}" data-doc="${esc(d.url)}" title="Open ${esc(d.name || 'document')}">
        ${isImg ? '' : '<span class="vet-doc-pdf">PDF</span>'}<span class="vet-doc-name">${esc(d.name || 'Document ' + (i + 1))}</span></button>`;
    }).join('')}</div>`;
  }

  async function queue() {
    const { data: reqs } = await sb.from('verification_requests').select('*').eq('status', 'pending').order('created_at');
    if (!reqs || !reqs.length) { view.innerHTML = EMPTY_QUEUE; return; }

    // Load everything in parallel (one query per table, not one per request).
    const ids = type => [...new Set(reqs.filter(r => r.target_type === type).map(r => r.target_id))];
    const animalIds = ids('animal'), postIds = ids('post');
    const ownerIds = [...new Set(reqs.map(r => r.owner_id).filter(Boolean))];
    const [{ data: animals }, { data: posts }, { data: owners }] = await Promise.all([
      animalIds.length ? sb.from('animals').select('*').in('id', animalIds) : { data: [] },
      postIds.length ? sb.from('posts').select('*').in('id', postIds) : { data: [] },
      ownerIds.length ? sb.from('profiles').select('id,name,profile_picture,location,account_type,is_verified,created_at').in('id', ownerIds) : { data: [] },
    ]);
    const byId = list => new Map((list || []).map(x => [String(x.id), x]));
    const A = byId(animals), P = byId(posts), O = byId(owners);
    const typeLabel = { breeder: 'Breeder', enthusiast: 'Pet Lover', vet: 'Veterinarian' };

    const html = reqs.map(r => {
      const isAnimal = r.target_type === 'animal';
      const t = (isAnimal ? A : P).get(String(r.target_id));
      if (!t) return '';
      const o = O.get(String(r.owner_id)) || { id: r.owner_id, name: 'Unknown owner' };

      const avatar = o.profile_picture
        ? `<img class="vet-avatar" src="${esc(o.profile_picture)}" alt="" data-onerror="this.style.visibility='hidden'">`
        : `<div class="vet-avatar vet-avatar-i">${esc(initials(o.name))}</div>`;
      const photos = (isAnimal ? [t.image_url, ...(Array.isArray(t.image_urls) ? t.image_urls : [])] : (Array.isArray(t.images) ? t.images : []))
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 8);
      const title = isAnimal ? esc(t.name || 'Unnamed animal') : esc((t.text || 'Post').split('\n')[0].slice(0, 80));
      const link = isAnimal ? `animal.html?id=${encodeURIComponent(t.id)}` : `profile.html?user=${encodeURIComponent(o.id)}`;
      const yn = v => v ? '<strong class="vet-yes">Yes</strong>' : '<strong class="vet-no">No</strong>';
      const facts = isAnimal ? [
        [t.breed, 'Breed'], [t.gender, 'Gender'], [t.age, 'Age'], [t.color, 'Color'],
      ].filter(f => f[0]).map(([v, k]) => `<span><em>${k}</em> ${esc(v)}</span>`).join('')
        + `<span><em>Vaccinated</em> ${yn(t.is_vaccinated)}</span><span><em>Dewormed</em> ${yn(t.is_dewormed)}</span>`
        + (t.last_vet_check ? `<span><em>Last vet check</em> ${esc(new Date(t.last_vet_check).toLocaleDateString())}</span>` : '')
        + (t.parent_sire ? `<span><em>Sire</em> ${esc(t.parent_sire)}</span>` : '')
        + (t.parent_dam ? `<span><em>Dam</em> ${esc(t.parent_dam)}</span>` : '')
        : '';
      const docs = docList(t.health_documents);

      return `<div class="vet-card vet-applicant" data-card="${r.id}">
        <div class="vet-row">${avatar}<div style="flex:1;min-width:0;">
          <div class="vet-title">${title}</div>
          <div class="vet-meta"><span class="vet-tag">${isAnimal ? 'animal' : 'post'}</span>Requested ${ago(r.created_at)} · <a href="${link}">Open ${isAnimal ? 'listing' : 'post'}</a></div>
          <div class="vet-meta">Owner: <a class="vet-name-link" href="profile.html?user=${esc(o.id)}">${esc(o.name)}</a>${o.is_verified ? ' ✓' : ''}
            ${o.account_type ? ' · ' + esc(typeLabel[o.account_type] || o.account_type) : ''}${o.location ? ' · ' + esc(o.location) : ''}${o.created_at ? ' · Member since ' + new Date(o.created_at).toLocaleDateString([], { month: 'short', year: 'numeric' }) : ''}</div>
        </div></div>
        ${photos.length ? `<div class="vet-photos">${photos.map(src => `<img src="${esc(src)}" alt="" loading="lazy" data-photo="${esc(src)}">`).join('')}</div>` : ''}
        ${facts ? `<div class="vet-facts">${facts}</div>` : ''}
        ${!isAnimal && t.text ? `<div class="vet-meta vet-bio">${esc(t.text).slice(0, 500)}</div>` : ''}
        ${isAnimal && t.description ? `<div class="vet-meta vet-bio">${esc(t.description).slice(0, 300)}</div>` : ''}
        ${isAnimal ? `<h4 class="vet-subhead">Health documents</h4>${docs.length ? docButtons(docs) : '<div class="vet-meta">No documents attached</div>'}` : ''}
        <input id="why-${r.id}" placeholder="Reason (required to reject)">
        <div class="vet-actions"><button class="vet-approve" data-a="${r.id}">Approve</button><button class="vet-reject" data-r="${r.id}">Reject</button></div></div>`;
    }).join('');

    view.innerHTML = html || EMPTY_QUEUE;
    hydrateDocs();
    view.onclick = e => {
      const ph = e.target.closest('[data-photo]');
      if (ph) { if (typeof window.openLightbox === 'function') window.openLightbox(ph.dataset.photo); return; }
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.doc) return openDoc(t);
      if (t.dataset.a) return act('review_verification', { _req: t.dataset.a, _approve: true, _reason: null }, t);
      if (t.dataset.r) {
        const input = document.getElementById('why-' + t.dataset.r);
        const why = input.value.trim();
        if (!why) {
          input.classList.add('vet-need'); input.placeholder = 'Please enter a reason to reject';
          input.addEventListener('input', () => input.classList.remove('vet-need'), { once: true });
          input.focus(); return;
        }
        act('review_verification', { _req: t.dataset.r, _approve: false, _reason: why }, t);
      }
    };
  }

  async function admin() {
    // Only vets registering a NEW clinic come here; vets joining an existing
    // clinic are reviewed by that clinic in its own panel.
    const { data } = await sb.from('profiles').select(APPLICANT_COLS).eq('vet_status', 'pending').eq('clinic_role', 'owner');
    view.innerHTML = (data && data.length) ? data.map(v => applicantCard(v, {
        title: esc(v.clinic_name),
        subtitle: '<span class="vet-tag">New clinic</span>Owner: ' + esc(v.name),
        buttons: `<button class="vet-approve" data-a="${v.id}">Approve clinic</button><button class="vet-reject" data-r="${v.id}">Reject</button>`,
      })).join('')
      : '<div class="vet-empty"><strong>No new clinics waiting</strong>New clinic applications will show up here.</div>';
    hydrateDocs();
    view.onclick = e => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.doc) openDoc(t);
      else if (t.dataset.a) act('admin_review_vet', { _user: t.dataset.a, _approve: true }, t);
      else if (t.dataset.r) { BLDialog.confirm('Reject this clinic application?', { danger: true, okText: 'Reject' }).then(ok => ok && act('admin_review_vet', { _user: t.dataset.r, _approve: false }, t)); }
    };
  }

  async function apply() {
    const s = me.vet_status;
    if (s === 'approved') { view.innerHTML = `<div class="vet-card">Approved vet at <strong>${esc(me.clinic_name)}</strong>.</div>`; return; }
    if (s === 'pending') {
      view.innerHTML = me.clinic_role === 'owner'
        ? `<div class="vet-card">Your new clinic <strong>${esc(me.clinic_name)}</strong> is waiting for BreedLink admin approval.</div>`
        : `<div class="vet-card">Your request to join <strong>${esc(me.clinic_name)}</strong> is waiting for the clinic to accept you.</div>`;
      return;
    }
    view.innerHTML = `<div class="vet-card"><div class="vet-title">Apply as a vet</div>
      ${s === 'rejected' ? '<div class="vet-meta">Your last application was not accepted. You can apply again.</div>' : ''}
      <div id="vetAppForm"></div></div>`;
    view.onclick = null;
    VerifyUI.vetApplicationForm(document.getElementById('vetAppForm'), {
      onSubmitted: ({ clinic, joining }) => {
        Object.assign(me, { vet_status: 'pending', clinic_name: clinic, clinic_role: joining ? 'vet' : 'owner' });
        setTimeout(apply, 1200);
      },
    });
  }
  show(tabList[0][0]);
})();
