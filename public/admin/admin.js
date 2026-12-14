
// দুইবার click করে confirm (browser popup নয়): প্রথম click-এ বাটন "Sure?" হবে, আবার click করলেই delete হবে।
function armConfirm(btn) {
  if (!btn) return true;
  if (btn.dataset.armed === '1') return true;
  btn.dataset.armed = '1';
  const old = btn.textContent;
  btn.textContent = 'Sure? Click again';
  setTimeout(() => { btn.dataset.armed = ''; btn.textContent = old; }, 4000);
  return false;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmtDate(s) {
  if (!s) return '-';
  // sqlite datetime('now') is UTC like "2026-..."; handle gently
  const d = new Date(s.replace(' ', 'T') + (s.endsWith('Z') ? '' : 'Z'));
  if (isNaN(d.getTime())) return s;
  return d.toLocaleString('bn-BD');
}
function getDeviceId() {
  const key = 'admin_device_id';
  let id = localStorage.getItem(key);
  if (!id) {
    const bytes = new Uint8Array(16);
    (crypto || window.crypto).getRandomValues(bytes);
    id = Array.from(bytes).map(b => b.toString(16).padStart(2,'0')).join('');
    localStorage.setItem(key, id);
  }
  return id;
}

async function api(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || ('Request failed: ' + res.status);
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let sectionsCache = [];
let appsCache = [];

function showLogin() {
  document.getElementById('loginView').style.display = 'flex';
  document.getElementById('adminShell').style.display = 'none';
}
function showShell() {
  document.getElementById('loginView').style.display = 'none';
  document.getElementById('adminShell').style.display = 'flex';
}

function setActiveView(name) {
  document.querySelectorAll('.view').forEach(v => v.style.display = 'none');
  const el = document.getElementById('view-' + name);
  if (el) el.style.display = 'block';
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  const titles = { dashboard:'Dashboard', sections:'Sections', apps:'Apps', notices:'Notices', banner:'Banner', bans:'Ban List', password:'Change Password' };
  document.getElementById('pageTitle').textContent = titles[name] || 'Admin';
  document.querySelector('.sidebar').classList.remove('open');
  if (name === 'dashboard') loadDashboard();
  if (name === 'sections') loadSections();
  if (name === 'apps') loadApps();
  if (name === 'notices') loadNotices();
  if (name === 'banner') loadBanner();
  if (name === 'bans') loadBans();
}

async function loadMe() {
  const data = await api('/api/admin/me');
  if (!data.authenticated) { showLogin(); return false; }
  document.getElementById('adminUsername').textContent = data.username || 'admin';
  showShell();
  return true;
}

// ---- Dashboard ----
async function loadDashboard() {
  try {
    const data = await api('/api/admin/stats');
    document.getElementById('statApps').textContent = Number(data.totalApps || 0).toLocaleString('bn-BD');
    document.getElementById('statDownloads').textContent = Number(data.totalDownloads || 0).toLocaleString('bn-BD');
    document.getElementById('statSections').textContent = Number(data.totalSections || 0).toLocaleString('bn-BD');
    const vt = document.getElementById('statVisitorsToday'); if (vt) vt.textContent = Number(data.visitorsToday || 0).toLocaleString('bn-BD');
    const vw = document.getElementById('statVisitorsWeek'); if (vw) vw.textContent = Number(data.visitorsWeek || 0).toLocaleString('bn-BD');
    const vall = document.getElementById('statVisitorsTotal'); if (vall) vall.textContent = Number(data.visitorsTotal || 0).toLocaleString('bn-BD');
    const body = document.getElementById('recentAppsBody');
    const rows = data.recent || [];
    if (!rows.length) { body.innerHTML = '<tr><td colspan="4" class="muted">No apps yet.</td></tr>'; return; }
    body.innerHTML = rows.map(r => `
      <tr>
        <td>${esc(r.name)}</td>
        <td>${esc(r.slug)}</td>
        <td>${Number(r.download_count||0).toLocaleString('bn-BD')}</td>
        <td>${esc(fmtDate(r.created_at))}</td>
      </tr>`).join('');
  } catch (e) {
    console.error(e);
  }
}

// ---- Sections ----
async function loadSections() {
  const body = document.getElementById('sectionsBody');
  body.innerHTML = '<tr><td colspan="5" class="muted">Loading...</td></tr>';
  try {
    const data = await api('/api/admin/sections');
    sectionsCache = data.sections || [];
    if (!sectionsCache.length) {
      body.innerHTML = '<tr><td colspan="5" class="muted">No sections yet. You can add one if needed.</td></tr>';
      return;
    }
    body.innerHTML = sectionsCache.map(s => `
      <tr>
        <td>${esc(s.sort_order)}</td>
        <td><b>${esc(s.name || '(No title)')}</b></td>
        <td>${Number(s.app_count||0).toLocaleString('bn-BD')}</td>
        <td>${s.visible ? '<span class="badge ok">Visible</span>' : '<span class="badge off">Hidden</span>'}</td>
        <td>
          <div class="actions">
            <button class="btn btn-ghost btn-sm" data-edit-section="${s.id}">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-section="${s.id}">Delete</button>
          </div>
        </td>
      </tr>`).join('');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="muted">Could not load: ${esc(e.message)}</td></tr>`;
  }
}

function openSectionModal(section) {
  document.getElementById('sectionModalTitle').textContent = section ? 'Edit Section' : 'New Section';
  document.getElementById('sectionId').value = section ? section.id : '';
  document.getElementById('sectionName').value = section ? (section.name || '') : '';
  document.getElementById('sectionOrder').value = section ? section.sort_order : 0;
  document.getElementById('sectionVisible').checked = section ? !!section.visible : true;
  document.getElementById('sectionFormError').style.display = 'none';
  document.getElementById('sectionModal').style.display = 'flex';
}
function closeModal(id) { document.getElementById(id).style.display = 'none'; }

async function saveSection(e) {
  e.preventDefault();
  const err = document.getElementById('sectionFormError');
  err.style.display = 'none';
  const id = document.getElementById('sectionId').value;
  const payload = {
    name: document.getElementById('sectionName').value.trim(),
    sort_order: Number(document.getElementById('sectionOrder').value || 0),
    visible: document.getElementById('sectionVisible').checked
  };
  try {
    if (id) await api('/api/admin/sections/' + id, { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    else await api('/api/admin/sections', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    closeModal('sectionModal');
    loadSections();
    loadDashboard();
  } catch (e2) {
    err.textContent = e2.message;
    err.style.display = 'block';
  }
}

async function deleteSection(id, btn) {
  if (!armConfirm(btn)) return;
  try { await api('/api/admin/sections/' + id, { method:'DELETE' }); loadSections(); loadDashboard(); }
  catch (e) { alert(e.message); }
}
// ---- Apps ----
async function loadApps() {
  const body = document.getElementById('appsBody');
  body.innerHTML = '<tr><td colspan="7" class="muted">Loading...</td></tr>';
  try {
    // ensure sections cache exists for names/select
    if (!sectionsCache.length) {
      try { const sd = await api('/api/admin/sections'); sectionsCache = sd.sections || []; } catch {}
    }
    const data = await api('/api/admin/apps');
    appsCache = data.apps || [];
    if (!appsCache.length) {
      body.innerHTML = '<tr><td colspan="7" class="muted">No apps yet. Click "New App" to add one.</td></tr>';
      return;
    }
    body.innerHTML = appsCache.map(a => {
      const thumb = a.icon_file
        ? `<img class="app-thumb" src="${esc(a.icon_file)}" alt="">`
        : `<div class="app-thumb ph">${esc((a.name||'?').charAt(0).toUpperCase())}</div>`;
      const status = a.visible ? '<span class="badge ok">Visible</span>' : '<span class="badge off">Hidden</span>';
      return `
        <tr>
          <td>
            <div class="app-cell">
              ${thumb}
              <div style="min-width:0">
                <div class="app-cell-name">${esc(a.name)}</div>
                <div class="app-cell-slug">${esc(a.slug)}</div>
              </div>
            </div>
          </td>
          <td>${esc(a.section_name || '-')}</td>
          <td>${esc(a.version || '-')}</td>
          <td>${a.size_mb ? esc(a.size_mb) + ' MB' : '-'}</td>
          <td>${Number(a.download_count||0).toLocaleString('bn-BD')}</td>
          <td>${status}</td>
          <td>
            <div class="actions">
              <button class="btn btn-ghost btn-sm" data-edit-app="${a.id}">Edit</button>
              <button class="btn btn-danger btn-sm" data-del-app="${a.id}">Delete</button>
            </div>
          </td>
        </tr>`;
    }).join('');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="7" class="muted">Could not load: ${esc(e.message)}</td></tr>`;
  }
}

function openAppModal(app) {
  document.getElementById('appModalTitle').textContent = app ? 'Edit App' : 'New App';
  document.getElementById('appId').value = app ? app.id : '';
  document.getElementById('appName').value = app ? app.name : '';
  document.getElementById('appDescription').value = app ? (app.description || '') : '';
  document.getElementById('appVersion').value = app ? (app.version || '') : '';
  document.getElementById('appSize').value = app ? (app.size_mb || '') : '';
  document.getElementById('appVisible').checked = app ? !!app.visible : true;
  document.getElementById('appIcon').value = '';
  document.getElementById('appImage').value = '';
  document.getElementById('appApk').value = '';
  document.getElementById('appApkUrl').value = app && /^https?:\/\//i.test(app.apk_file || '') ? app.apk_file : '';
  document.getElementById('appIconHint').textContent = app && app.icon_file ? 'Current: ' + app.icon_file.split('/').pop() : '';
  document.getElementById('appImageHint').textContent = app && app.image_file ? 'Current: ' + app.image_file.split('/').pop() : '';
  document.getElementById('appApkHint').textContent = app && app.apk_file ? 'Current APK: ' + app.apk_file.split('/').pop() + ' (upload a new one to replace)' : 'Only .apk files. Large files may take a while to upload.';
  document.getElementById('appSectionName').value = app ? (app.section_name || '') : '';
  document.getElementById('appFormError').style.display = 'none';
  document.getElementById('appModal').style.display = 'flex';
}

async function saveApp(e) {
  e.preventDefault();
  const err = document.getElementById('appFormError');
  const btn = document.getElementById('appSaveBtn');
  err.style.display = 'none';
  err.className = 'form-error';

  const id = document.getElementById('appId').value;
  const name = document.getElementById('appName').value.trim();
  if (!name) { err.textContent = 'App name is required.'; err.style.display = 'block'; return; }

  const fd = new FormData();
  fd.append('name', name);
  fd.append('section_name', document.getElementById('appSectionName').value.trim());
  fd.append('description', document.getElementById('appDescription').value.trim());
  fd.append('version', document.getElementById('appVersion').value.trim());
  fd.append('size_mb', document.getElementById('appSize').value.trim());
  fd.append('visible', document.getElementById('appVisible').checked ? '1' : '0');

  const icon = document.getElementById('appIcon').files[0];
  const image = document.getElementById('appImage').files[0];
  const apk = document.getElementById('appApk').files[0];
  if (icon) fd.append('icon', icon);
  if (image) fd.append('image', image);
  if (apk) fd.append('apk', apk);
  const apkUrl = document.getElementById('appApkUrl').value.trim();
  if (apkUrl) fd.append('apk_url', apkUrl);

  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    if (id) {
      await api('/api/admin/apps/' + id, { method: 'PUT', body: fd });
    } else {
      await api('/api/admin/apps', { method: 'POST', body: fd });
    }
    closeModal('appModal');
    await loadApps();
    await loadDashboard();
  } catch (e2) {
    err.textContent = e2.message || 'Could not save.';
    err.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save';
  }
}

async function deleteApp(id, btn) {
  const app = appsCache.find(a => String(a.id) === String(id));
  const name = app ? app.name : 'this app';
  if (!armConfirm(btn)) return;
  try { await api('/api/admin/apps/' + id, { method:'DELETE' }); loadApps(); loadDashboard(); }
  catch (e) { alert(e.message); }
}

// ---- Notices ----
let noticesCache = [];
async function loadNotices() {
  const body = document.getElementById('noticesBody');
  body.innerHTML = '<tr><td colspan="4" class="muted">Loading...</td></tr>';
  try {
    const data = await api('/api/admin/notices');
    noticesCache = data.notices || [];
    if (!noticesCache.length) { body.innerHTML = '<tr><td colspan="4" class="muted">No notices yet.</td></tr>'; return; }
    body.innerHTML = noticesCache.map(n => `
      <tr>
        <td>${esc(n.sort_order)}</td>
        <td>${esc(n.text)}</td>
        <td>${n.visible ? '<span class="badge ok">Visible</span>' : '<span class="badge off">Hidden</span>'}</td>
        <td>
          <div class="actions">
            <button class="btn btn-ghost btn-sm" data-edit-notice="${n.id}">Edit</button>
            <button class="btn btn-danger btn-sm" data-del-notice="${n.id}">Delete</button>
          </div>
        </td>
      </tr>`).join('');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="4" class="muted">Could not load: ${esc(e.message)}</td></tr>`;
  }
}
function openNoticeModal(notice) {
  document.getElementById('noticeModalTitle').textContent = notice ? 'Edit Notice' : 'New Notice';
  document.getElementById('noticeId').value = notice ? notice.id : '';
  document.getElementById('noticeText').value = notice ? (notice.text || '') : '';
  document.getElementById('noticeOrder').value = notice ? notice.sort_order : 0;
  document.getElementById('noticeVisible').checked = notice ? !!notice.visible : true;
  document.getElementById('noticeFormError').style.display = 'none';
  document.getElementById('noticeModal').style.display = 'flex';
}
async function saveNotice(e) {
  e.preventDefault();
  const err = document.getElementById('noticeFormError'); err.style.display='none';
  const id = document.getElementById('noticeId').value;
  const payload = {
    text: document.getElementById('noticeText').value.trim(),
    sort_order: Number(document.getElementById('noticeOrder').value || 0),
    visible: document.getElementById('noticeVisible').checked
  };
  if (!payload.text) { err.textContent='Notice text is required.'; err.style.display='block'; return; }
  try {
    if (id) await api('/api/admin/notices/' + id, { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    else await api('/api/admin/notices', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload) });
    closeModal('noticeModal');
    loadNotices();
  } catch (e2) { err.textContent = e2.message; err.style.display='block'; }
}
async function deleteNotice(id, btn) {
  if (!armConfirm(btn)) return;
  try { await api('/api/admin/notices/' + id, { method:'DELETE' }); loadNotices(); } catch(e){ alert(e.message); }
}

// ---- Banner (একাধিক, ছবি/video) ----
async function loadBanner() {
  const msg = document.getElementById('bannerMsg'); msg.style.display='none'; msg.className='form-error';
  const list = document.getElementById('bannerList');
  try {
    const data = await api('/api/admin/banners');
    const rows = data.banners || [];
    if (!rows.length) { list.innerHTML = '<p class="muted">No banners yet. Niche theke add korun.</p>'; return; }
    list.innerHTML = rows.map(b => `
      <div style="display:flex;gap:12px;align-items:center;border:1px solid #e3e8f2;border-radius:12px;padding:10px;margin-bottom:10px">
        ${b.type==='video'
          ? (String(b.media_url).startsWith('/uploads/') ? `<video src="${b.media_url}" style="width:140px;height:70px;object-fit:cover;border-radius:8px" muted></video>` : '<div style="width:140px;height:70px;background:#111;color:#fff;display:flex;align-items:center;justify-content:center;border-radius:8px">▶ Video</div>')
          : `<img src="${b.media_url}" style="width:140px;height:70px;object-fit:cover;border-radius:8px">`}
        <div style="flex:1;min-width:0">
          <div><b>${b.type}</b> · sort ${b.sort_order} · ${b.visible ? 'visible' : 'hidden'}</div>
          <div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${b.media_url}</div>
          ${b.link_url ? `<div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Link: ${b.link_url}</div>` : ''}
        </div>
        <button class="btn" onclick="toggleBanner(${b.id}, ${b.visible ? 0 : 1})">${b.visible ? 'Hide' : 'Show'}</button>
        <button class="btn" onclick="deleteBanner(${b.id}, this)">Delete</button>
      </div>`).join('');
  } catch(e) { msg.textContent = e.message; msg.style.display='block'; }
}
async function toggleBanner(id, visible) {
  try { await api('/api/admin/banners/' + id, { method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify({visible}) }); loadBanner(); }
  catch(e){ alert(e.message); }
}
async function deleteBanner(id, btn) {
  if (!armConfirm(btn)) return;
  try { await api('/api/admin/banners/' + id, { method:'DELETE' }); loadBanner(); } catch(e){ alert(e.message); }
}
async function saveBanner(e) {
  e.preventDefault();
  const msg = document.getElementById('bannerMsg'); msg.style.display='none'; msg.className='form-error';
  const btn = document.getElementById('bannerSaveBtn');
  const fd = new FormData();
  fd.append('type', document.getElementById('bannerType').value);
  fd.append('media_url', document.getElementById('bannerMediaUrl').value.trim());
  fd.append('link_url', document.getElementById('bannerLinkInput').value.trim());
  fd.append('sort_order', document.getElementById('bannerSort').value || '0');
  fd.append('visible', '1');
  const file = document.getElementById('bannerImageInput').files[0];
  if (file) fd.append('banner', file);
  btn.disabled = true; btn.textContent = 'Saving...';
  try {
    await api('/api/admin/banners', { method:'POST', body: fd });
    msg.textContent = 'Banner added.'; msg.className='form-error success'; msg.style.display='block';
    document.getElementById('bannerImageInput').value='';
    document.getElementById('bannerMediaUrl').value='';
    await loadBanner();
  } catch(e2) { msg.textContent = e2.message; msg.style.display='block'; }
  finally { btn.disabled = false; btn.textContent = 'Add Banner'; }
}

// ---- Bans ----
async function loadBans() {
  const body = document.getElementById('bansBody');
  body.innerHTML = '<tr><td colspan="5" class="muted">Loading...</td></tr>';
  try {
    const data = await api('/api/admin/bans');
    const rows = data.bans || [];
    if (!rows.length) { body.innerHTML = '<tr><td colspan="5" class="muted">No bans.</td></tr>'; return; }
    body.innerHTML = rows.map(b => `
      <tr>
        <td>${esc(b.ip)}</td>
        <td style="font-size:12px;color:#555;max-width:220px;word-break:break-all">${esc(b.device_id)}</td>
        <td>${esc(b.reason || '')}</td>
        <td>${esc(fmtDate(b.created_at))}</td>
        <td><button class="btn btn-ghost btn-sm" data-unban="${b.id}">Unban</button></td>
      </tr>`).join('');
  } catch (e) {
    body.innerHTML = `<tr><td colspan="5" class="muted">Could not load: ${esc(e.message)}</td></tr>`;
  }
}
async function unban(id, btn) {
  if (!armConfirm(btn)) return;
  try { await api('/api/admin/bans/' + id, { method:'DELETE' }); loadBans(); }
  catch (e) { alert(e.message); }
}

// ---- Password ----
async function changePassword(e) {
  e.preventDefault();
  const msg = document.getElementById('passwordMsg');
  msg.style.display = 'none';
  msg.className = 'form-error';
  const current = document.getElementById('currentPassword').value;
  const next = document.getElementById('newPassword').value;
  const confirm = document.getElementById('confirmPassword').value;
  if (next.length < 6) { msg.textContent = 'New password must be at least 6 characters.'; msg.style.display='block'; return; }
  if (next !== confirm) { msg.textContent = 'New passwords do not match.'; msg.style.display='block'; return; }
  try {
    await api('/api/admin/password', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ current_password: current, new_password: next }) });
    msg.textContent = 'Password updated successfully.';
    msg.className = 'form-error success';
    msg.style.display = 'block';
    document.getElementById('passwordForm').reset();
  } catch (e2) {
    msg.textContent = e2.message;
    msg.style.display = 'block';
  }
}

// ---- Login / Logout ----
async function handleLogin(e) {
  e.preventDefault();
  const err = document.getElementById('loginError');
  const btn = document.getElementById('loginBtn');
  err.style.display = 'none';
  btn.disabled = true;
  btn.textContent = 'Logging in...';
  try {
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    const device_id = getDeviceId();
    const data = await api('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, device_id })
    });
    document.getElementById('adminUsername').textContent = data.username || username;
    document.getElementById('loginPassword').value = '';
    showShell();
    setActiveView('dashboard');
  } catch (e2) {
    err.textContent = e2.message || 'Login failed.';
    err.style.display = 'block';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Login';
  }
}

async function handleLogout() {
  try { await api('/api/admin/logout', { method:'POST' }); } catch {}
  showLogin();
}

// ---- Wiring ----
document.addEventListener('DOMContentLoaded', async () => {
  // Login
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.getElementById('logoutBtn').addEventListener('click', handleLogout);

  // Nav
  document.querySelectorAll('.nav-item[data-view]').forEach(btn => {
    btn.addEventListener('click', () => setActiveView(btn.dataset.view));
  });
  document.getElementById('mobileMenuBtn').addEventListener('click', () => {
    document.querySelector('.sidebar').classList.toggle('open');
  });

  // Sections
  document.getElementById('addSectionBtn').addEventListener('click', () => openSectionModal(null));
  document.getElementById('sectionForm').addEventListener('submit', saveSection);
  document.getElementById('sectionsBody').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-section]');
    const del = e.target.closest('[data-del-section]');
    if (edit) {
      const s = sectionsCache.find(x => String(x.id) === String(edit.dataset.editSection));
      if (s) openSectionModal(s);
    }
    if (del) deleteSection(del.dataset.delSection, del);
  });

  // Apps
  document.getElementById('addAppBtn').addEventListener('click', async () => {
    if (!sectionsCache.length) { try { const sd = await api('/api/admin/sections'); sectionsCache = sd.sections || []; } catch {} }
    openAppModal(null);
  });
  document.getElementById('appForm').addEventListener('submit', saveApp);
  document.getElementById('appsBody').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-app]');
    const del = e.target.closest('[data-del-app]');
    if (edit) {
      const a = appsCache.find(x => String(x.id) === String(edit.dataset.editApp));
      if (a) openAppModal(a);
    }
    if (del) deleteApp(del.dataset.delApp, del);
  });

  // Bans
  document.getElementById('refreshBansBtn').addEventListener('click', loadBans);
  document.getElementById('bansBody').addEventListener('click', (e) => {
    const u = e.target.closest('[data-unban]');
    if (u) unban(u.dataset.unban, u);
  });

  // Notices
  document.getElementById('addNoticeBtn').addEventListener('click', () => openNoticeModal(null));
  document.getElementById('noticeForm').addEventListener('submit', saveNotice);
  document.getElementById('noticesBody').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit-notice]');
    const del = e.target.closest('[data-del-notice]');
    if (edit) { const n = noticesCache.find(x => String(x.id) === String(edit.dataset.editNotice)); if (n) openNoticeModal(n); }
    if (del) deleteNotice(del.dataset.delNotice, del);
  });

  // Banner
  document.getElementById('bannerForm').addEventListener('submit', saveBanner);

  // Password
  document.getElementById('passwordForm').addEventListener('submit', changePassword);

  // Modal close
  document.querySelectorAll('[data-close]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });
  });

  // Initial auth check
  try {
    const ok = await loadMe();
    if (ok) setActiveView('dashboard');
  } catch (e) {
    console.error(e);
    showLogin();
  }
});
