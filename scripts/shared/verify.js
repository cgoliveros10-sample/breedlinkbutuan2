// verify.js — Vet-Verified badge + owner request helper
window.VerifyUI = {
  _clinics: null,
  async loadClinics() {
    if (this._clinics) return this._clinics;
    const { data } = await window.supabase.from('profiles').select('clinic_name').eq('vet_status', 'approved');
    const names = [...new Set((data || []).map(r => String(r.clinic_name || '').trim()).filter(Boolean))];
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
    if (s === 'verified') return `<span class="vbadge vbadge-verified">✓ Vet-Verified${item.verified_clinic ? ' by ' + esc(item.verified_clinic) : ''}</span>`;
    if (s === 'pending') return `<span class="vbadge vbadge-pending">Verification pending</span>`;
    if (s === 'rejected') return `<span class="vbadge vbadge-rejected" title="${esc(item.rejection_reason)}">Verification rejected${item.rejection_reason ? ': ' + esc(item.rejection_reason) : ''}</span>`;
    return '';
  },
  async request(type, id, btn) {
    if (btn) btn.disabled = true;
    const { error } = await window.supabase.rpc('request_verification', { _type: type, _id: String(id) });
    if (error) { alert(error.message); if (btn) btn.disabled = false; return false; }
    alert('Sent to vets for review.');
    location.reload();
    return true;
  },
  button(type, item) {
    const s = item.verification_status;
    if (s === 'pending' || s === 'verified') return '';
    return `<button type="button" class="btn-primary vreq-btn" onclick="VerifyUI.request('${type}','${item.id}',this)">${s === 'rejected' ? 'Resubmit for vet verification' : 'Request vet verification'}</button>`;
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
      const q = await sb.from('profiles').select('id').eq('vet_status', 'pending');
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
    const { data: me, error: meErr } = await sb.from('profiles').select('account_type,vet_status,is_admin').eq('id', user.id).single();
    if (meErr || !me) return console.warn('[VerifyUI] profile lookup failed', meErr);
    const canReview = me.is_admin || me.vet_status === 'approved';
    if (!canReview && me.account_type !== 'vet') return console.warn('[VerifyUI] not a vet/admin', me);
    ctx = { sb, me, canReview };
    const a = document.createElement('a');
    a.className = 'profile-dropdown-item vet-panel-link';
    a.href = base + 'vet.html';
    a.dataset.label = canReview ? 'Vet Panel' : 'Apply as Vet';
    paint(a, await pendingCount());
    const anchor = dd.querySelector('.profile-dropdown-divider');
    dd.insertBefore(a, anchor || dd.firstChild);
  }
  const run = () => addPanelLink().catch(e => console.warn('[VerifyUI] failed', e));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
  // second try in case login state settles after page load (now also refreshes the count)
  setTimeout(run, 2500);
})();
