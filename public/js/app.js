function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function getSlug() {
  const parts = window.location.pathname.split('/').filter(Boolean);
  return parts.length >= 2 ? decodeURIComponent(parts[1]) : '';
}

function renderApp(app) {
  const icon = app.image_url || app.icon_url;
  const imageHtml = icon
    ? `<img class="detail-image" src="${esc(icon)}" alt="${esc(app.name)}">`
    : `<div class="detail-image placeholder" aria-hidden="true">${esc((app.name||'?').charAt(0).toUpperCase())}</div>`;

  const sizeText = app.size_mb ? `${esc(app.size_mb)} MB` : 'N/A';
  const versionText = app.version ? esc(app.version) : 'N/A';
  const downloads = Number(app.download_count || 0).toLocaleString('en-US');
  const desc = app.description ? esc(app.description) : 'No description provided.';

  return `
    <div class="detail-card">
      <div class="detail-media">
        ${imageHtml}
      </div>
      <div class="detail-info">
        <h1 class="detail-name">${esc(app.name)}</h1>
        <p class="detail-desc">${desc}</p>
        <ul class="detail-meta">
          <li><b>Version:</b> ${versionText}</li>
          <li><b>Size:</b> ${sizeText}</li>
          <li><b>Downloads:</b> ${downloads}</li>
          ${app.section_name ? `<li><b>Section:</b> ${esc(app.section_name)}</li>` : ''}
        </ul>
        <div class="detail-actions">
          <a class="download-btn" id="downloadBtn" href="/api/download/${encodeURIComponent(app.slug)}">
            <span aria-hidden="true">&#11015;</span> ডাউনলোড করুন
          </a>
          <div class="download-note">বাটনে চাপ দিলেই সরাসরি ডাউনলোড শুরু হবে, অন্য কোনো ঝামেলা নেই।</div>
        </div>
      </div>
    </div>
  `;
}

async function loadApp() {
  const wrap = document.getElementById('detailWrap');
  const slug = getSlug();
  if (!slug) {
    wrap.innerHTML = `<div class="state-box"><h3>App not found</h3><p><a href="/" style="color:var(--brand)">Go back home</a></p></div>`;
    return;
  }
  try {
    const res = await fetch('/api/public/apps/' + encodeURIComponent(slug));
    if (!res.ok) {
      wrap.innerHTML = `<div class="state-box"><h3>App not found</h3><p>This app may have been removed or hidden.</p><p><a href="/" style="color:var(--brand)">Go back home</a></p></div>`;
      return;
    }
    const data = await res.json();
    const app = data.app;
    document.title = app.name + ' - Download | Danger Zone';
    document.getElementById('crumbName').textContent = app.name;
    wrap.innerHTML = renderApp(app);
  } catch (e) {
    console.error(e);
    wrap.innerHTML = `<div class="state-box"><h3>Could not load</h3><p>Please try again later.</p></div>`;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  // Page already server-rendered with real content: keep it as-is
  // (prevents an empty/error state if the API is slow, which Google
  //  can misread as a soft 404).
  if (document.querySelector('.detail-name')) return;
  loadApp();
});
