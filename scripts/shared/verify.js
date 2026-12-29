// verify.js — Vet-Verified badge + owner request helper
window.VerifyUI = {
  _clinics: null,
  async loadClinics() {
    if (this._clinics) return this._clinics;
    const { data } = await window.supabase.from('clinics').select('name').eq('status', 'approved');
    const names = [...new Set((data || []).map(r => String(r.name || '').trim()).filter(Boolean))];
    names.sort((a, b) => a.localeCompare(b));
    this._clinics = names;
    return names;
  },
  async fillClinicSelect(id, selected, emptyLabel) {
    const el = document.getElementById(id);
    if (!el) return;
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const names = await this.loadClinics();
    const list = selected && !names.includes(selected) ? [...names, selected] : names;
    const label = names.length || selected ? (emptyLabel || 'No preferred clinic') : 'No approved clinics yet';
    el.innerHTML = `<option value="">${esc(label)}</option>` + list.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    el.value = selected || '';
  },
  badge(item) {
    const s = item && item.verification_status;
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    if (s === 'verified') return `<span class="vbadge vbadge-verified">✓ ${item.verified_clinic ? 'Verified by ' + esc(item.verified_clinic) : 'Vet-Verified'}</span>`;
    if (s === 'pending') return `<span class="vbadge vbadge-pending">Verification pending</span>`;
    if (s === 'rejected') return `<span class="vbadge vbadge-rejected" title="${esc(item.rejection_reason)}">Verification rejected${item.rejection_reason ? ': ' + esc(item.rejection_reason) : ''}</span>`;
    return '';
  },
  async request(type, id, btn) {
    if (btn) btn.disabled = true;
    const { error } = await window.supabase.rpc('request_verification', { _type: type, _id: String(id) });
    if (error) { await BLDialog.alert(error.message, { tone: 'error', title: 'Could not send' }); if (btn) btn.disabled = false; return false; }
    await BLDialog.alert('A vet will review the records and add the Vet-Verified badge once approved.', { tone: 'success', title: 'Sent to vets for review' });
    location.reload();
    return true;
  },
  button(type, item) {
    const s = item.verification_status;
    if (s === 'pending' || s === 'verified') return '';
    return `<button type="button" class="btn-primary vreq-btn" data-onclick="requestVerification(${jsArg(type)},${jsArg(item.id)},this)">${s === 'rejected' ? 'Resubmit for vet verification' : 'Request vet verification'}</button>`;
  },

  /**
   * Vet application form (used by the Vet Panel and Account Settings).
   * One step: clinic, license number, license/ID files. Files upload in
   * parallel to the private 'documents' bucket, then apply_as_vet runs.
   *   opts.classes  { input, label, btn } to match the host page's design
   *   opts.onSubmitted({ clinic, joining })  called after success
   */
  async vetApplicationForm(el, opts) {
    opts = opts || {};
    const cls = Object.assign({ input: 'vapp-input', label: 'vapp-label', btn: 'vapp-btn' }, opts.classes);
    const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    VerifyUI._ensureFormCss();
    const id = 'vapp' + Math.random().toString(36).slice(2, 8);
    el.innerHTML = `<div class="vapp-form">
      <label class="${cls.label}" for="${id}-clinic">Clinic</label>
      <input class="${cls.input}" id="${id}-clinic" list="${id}-list" placeholder="Search or type your clinic name" autocomplete="off" maxlength="120">
      <datalist id="${id}-list"></datalist>
      <div class="vapp-hint" id="${id}-mode">Pick your clinic to ask to join it, or type a new name to register a clinic.</div>
      <label class="${cls.label}" for="${id}-lic">License number</label>
      <input class="${cls.input}" id="${id}-lic" placeholder="PRC license number" maxlength="60" autocomplete="off">
      <label class="${cls.label}">License or ID (photo or PDF)</label>
      <label class="vapp-drop" id="${id}-drop" for="${id}-files" tabindex="0">
        <strong>+ Add photos or PDF</strong><span>Up to 5 files · 10 MB each · drag &amp; drop works too</span>
      </label>
      <input type="file" id="${id}-files" multiple accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
      <div class="vapp-files" id="${id}-chips"></div>
      <button type="button" class="${cls.btn}" id="${id}-go">Send application</button>
      <div class="vapp-status" id="${id}-status" role="status"></div>
    </div>`;
    const $ = s => el.querySelector('#' + id + '-' + s);
    const clinicIn = $('clinic'), licIn = $('lic'), filesIn = $('files'), chips = $('chips'), go = $('go'), mode = $('mode'), drop = $('drop');
    const status = (msg, type) => { const s = $('status'); s.textContent = msg || ''; s.className = 'vapp-status' + (msg ? ' ' + (type || 'info') : ''); };
    let files = [];
    let known = new Set();

    // Clinic list loads in the background so the form shows instantly.
    VerifyUI.loadClinics().then(names => {
      known = new Set(names.map(n => n.toLowerCase()));
      $('list').innerHTML = names.map(n => `<option value="${esc(n)}">`).join('');
      updateMode();
    }).catch(() => {});

    function updateMode() {
      const v = clinicIn.value.trim();
      if (!v) { mode.textContent = 'Pick your clinic to ask to join it, or type a new name to register a clinic.'; go.textContent = 'Send application'; return; }
      if (known.has(v.toLowerCase())) { mode.textContent = 'You\'ll join ' + v + '. Its owner or clinic admins will review you.'; go.textContent = 'Ask to join ' + v; }
      else { mode.textContent = 'New clinic: BreedLink admins will review it, and you\'ll be its owner.'; go.textContent = 'Register clinic & apply'; }
    }
    clinicIn.addEventListener('input', updateMode);

    const OK_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    function addFiles(list) {
      for (const f of list) {
        if (files.length >= 5) { status('You can attach up to 5 files.', 'error'); break; }
        if (!OK_TYPES.includes(f.type)) { status(f.name + ': only JPG, PNG, WebP or PDF.', 'error'); continue; }
        if (f.size > 10 * 1024 * 1024) { status(f.name + ' is over 10 MB.', 'error'); continue; }
        files.push({ file: f, preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : '' });
      }
      drawChips();
    }
    function drawChips() {
      chips.innerHTML = files.map((f, i) => `<div class="vapp-file" ${f.preview ? `style="background-image:url('${f.preview}')"` : ''} title="${esc(f.file.name)}">
        ${f.preview ? '' : '<span class="vapp-pdf">PDF</span>'}<span class="vapp-name">${esc(f.file.name)}</span>
        <button type="button" data-i="${i}" aria-label="Remove ${esc(f.file.name)}"><svg class="bl-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>`).join('');
    }
    chips.addEventListener('click', e => {
      const i = e.target.dataset.i; if (i == null) return;
      const [gone] = files.splice(+i, 1); if (gone && gone.preview) URL.revokeObjectURL(gone.preview);
      drawChips();
    });
    filesIn.addEventListener('change', () => { addFiles(filesIn.files); filesIn.value = ''; });
    drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); filesIn.click(); } });
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));

    go.addEventListener('click', async () => {
      const clinic = clinicIn.value.trim(), lic = licIn.value.trim();
      if (!clinic) { status('Enter your clinic name.', 'error'); clinicIn.focus(); return; }
      if (!lic) { status('Enter your license number.', 'error'); licIn.focus(); return; }
      if (!files.length) { status('Attach a photo or PDF of your license or ID.', 'error'); return; }
      if (!window.StorageAPI) { status('Uploads are not available on this page. Please open your profile page and try again.', 'error'); return; }
      const label = go.textContent;
      go.disabled = true;
      try {
        let done = 0;
        status('Uploading ' + files.length + ' file' + (files.length > 1 ? 's' : '') + '…');
        const docs = await Promise.all(files.map(f => StorageAPI.uploadDocument(f.file).then(d => {
          done++; status('Uploading… ' + done + ' of ' + files.length);
          return { url: d.url, name: d.name, type: d.type, size: d.size };
        })));
        status('Sending application…');
        const { error } = await window.supabase.rpc('apply_as_vet', { _clinic: clinic, _license: lic, _documents: docs });
        if (error) throw new Error(error.message || 'Could not send the application');
        const joining = known.has(clinic.toLowerCase());
        status(joining ? 'Sent! ' + clinic + ' will review your request.' : 'Sent! BreedLink admins will review your new clinic.', 'success');
        files.forEach(f => f.preview && URL.revokeObjectURL(f.preview));
        if (opts.onSubmitted) opts.onSubmitted({ clinic, joining });
      } catch (err) {
        status(err.message || 'Something went wrong. Please try again.', 'error');
        go.disabled = false; go.textContent = label;
      }
    });
  },

  _ensureFormCss() {
    if (document.getElementById('vapp-css')) return;
    const s = document.createElement('style');
    s.id = 'vapp-css';
    s.textContent = `
      .vapp-form{display:block}
      .vapp-label{display:block;font-size:12px;font-weight:600;color:#5a7a63;margin:12px 0 5px}
      .vapp-input{width:100%;box-sizing:border-box;padding:12px 14px;border:2px solid #dde8df;border-radius:10px;font:inherit;font-size:14px;background:#fff;color:#1a2e1f;outline:none;margin-bottom:6px;transition:border-color .2s,box-shadow .2s}
      .vapp-input:focus{border-color:var(--green-primary,#2e6b4e);box-shadow:0 0 0 3px rgba(46,107,78,.12)}
      .vapp-btn{width:100%;padding:12px;border-radius:50px;border:none;font:inherit;font-size:14px;font-weight:700;cursor:pointer;color:#fff;background:linear-gradient(135deg,#2e6b4e,#3a8c64);box-shadow:0 4px 12px rgba(46,107,78,.3);transition:transform .2s}
      .vapp-btn:hover{transform:translateY(-1px)} .vapp-btn:disabled,.vapp-form button:disabled{opacity:.55;cursor:not-allowed;transform:none}
      .vapp-hint{font-size:12px;color:#5a7a63;line-height:1.45;margin:0 0 10px}
      .vapp-drop{display:flex;flex-direction:column;align-items:center;gap:3px;padding:16px 12px;border:2px dashed #cfe0d4;border-radius:12px;background:#fff;cursor:pointer;text-align:center;font-size:13px;color:#2e6b4e;margin-bottom:10px;transition:border-color .2s,background .2s}
      .vapp-drop span{font-size:11px;color:#7a917f}
      .vapp-drop:hover,.vapp-drop.drag,.vapp-drop:focus-visible{border-color:#2e6b4e;background:#f0f7f2;outline:none}
      .vapp-files{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
      .vapp-files:empty{display:none}
      .vapp-file{position:relative;width:76px;height:76px;border-radius:10px;border:1px solid #dde8df;background:#f4f8f5 center/cover no-repeat;overflow:hidden}
      .vapp-pdf{position:absolute;inset:0 0 16px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;color:#c0392b}
      .vapp-name{position:absolute;left:0;right:0;bottom:0;font-size:9px;background:rgba(255,255,255,.92);color:#1a2e1f;padding:2px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .vapp-file button{position:absolute;top:3px;right:3px;width:20px;height:20px;border-radius:50%;border:0;background:rgba(0,0,0,.55);color:#fff;font-size:13px;line-height:20px;padding:0;cursor:pointer}
      .vapp-status{display:none;font-size:12px;margin-top:8px;padding:8px 12px;border-radius:8px}
      .vapp-status.info{display:block;background:#f0f7f2;color:#2e6b4e}
      .vapp-status.error{display:block;background:#fff1f0;color:#dc2626}
      .vapp-status.success{display:block;background:#ecfdf5;color:#166534}`;
    document.head.appendChild(s);
  }
};

// Adds a "Vet Panel" entry to the profile dropdown for vets and admins.
// The red count shows only requests that can still be acted on:
//  - pending verification requests whose animal/post still exists
//  - pending vet applications (admins only)
(function () {
  const base = location.pathname.indexOf('/pages/') !== -1 ? '' : 'pages/';
  let ctx = null; // { sb, me, canReview } once the user is known

  async function existingCount(sb, table, ids) {
    if (!ids.length) return 0;
    const { data } = await sb.from(table).select('id').in('id', ids);
    return (data || []).length;
  }

  async function pendingCount() {
    if (!ctx) return 0;
    const { sb, me, canReview } = ctx;
    let count = 0;
    if (canReview) {
      const { data: reqs } = await sb.from('verification_requests').select('id,target_type,target_id').eq('status', 'pending');
      const animals = [], posts = [];
      (reqs || []).forEach(r => (r.target_type === 'animal' ? animals : posts).push(String(r.target_id)));
      // Requests whose animal/post was deleted can never be reviewed, so they are not counted.
      count += (await existingCount(sb, 'animals', animals)) + (await existingCount(sb, 'posts', posts));
    }
    if (me.is_admin) {
      // New clinics only; vets joining a clinic are reviewed by that clinic.
      const q = await sb.from('profiles').select('id').eq('vet_status', 'pending').eq('clinic_role', 'owner');
      count += (q.data || []).length;
    }
    if (me.vet_status === 'approved' && me.clinic_id && (me.clinic_role === 'owner' || me.clinic_role === 'admin')) {
      const q = await sb.from('profiles').select('id').eq('clinic_id', me.clinic_id).eq('vet_status', 'pending').eq('clinic_role', 'vet');
      count += (q.data || []).length;
    }
    return count;
  }

  function paint(link, count) {
    const label = link.dataset.label;
    link.innerHTML = label + (count ? ' <span class="vbadge-count">' + count + '</span>' : '');
  }

  // Recalculate the count and update the dropdown. vet.js calls this after every approve/reject.
  window.VerifyUI.refreshCount = async function () {
    const link = document.querySelector('.vet-panel-link');
    if (!link || !ctx) return;
    paint(link, await pendingCount());
  };

  async function addPanelLink() {
    const dd = document.getElementById('profileDropdown');
    if (!dd) return console.warn('[VerifyUI] no #profileDropdown on this page');
    if (dd.querySelector('.vet-panel-link')) return window.VerifyUI.refreshCount();
    if (!window.waitForSupabase) return console.warn('[VerifyUI] waitForSupabase missing');
    const sb = await window.waitForSupabase();
    if (!sb) return console.warn('[VerifyUI] supabase not ready');
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return console.warn('[VerifyUI] not logged in');
    const { data: me, error: meErr } = await sb.from('profiles').select('account_type,vet_status,is_admin,clinic_id,clinic_role').eq('id', user.id).single();
    if (meErr || !me) return console.warn('[VerifyUI] profile lookup failed', meErr);
    const canReview = me.is_admin || me.vet_status === 'approved';
    if (!canReview && me.account_type !== 'vet') return console.warn('[VerifyUI] not a vet/admin', me);
    ctx = { sb, me, canReview };
    const a = document.createElement('a');
    a.className = 'profile-dropdown-item vet-panel-link';
    a.href = base + 'vet.html';
    a.dataset.label = canReview ? 'Vet Panel' : 'Apply as Vet';
    paint(a, await pendingCount());
    if (dd.querySelector('.vet-panel-link')) return; // added while we were waiting
    const anchor = dd.querySelector('.profile-dropdown-divider');
    dd.insertBefore(a, anchor || dd.firstChild);
  }
  // One attempt at a time: the 2.5s retry waits for a slow first attempt instead of racing it
  let inFlight = null;
  const run = () => inFlight || (inFlight = addPanelLink()
    .catch(e => console.warn('[VerifyUI] failed', e))
    .finally(() => { inFlight = null; }));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
  // second try in case login state settles after page load (now also refreshes the count)
  setTimeout(run, 2500);
})();
