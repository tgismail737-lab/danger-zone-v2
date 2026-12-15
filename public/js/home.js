function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;" }[c]));
}

function iconHtml(app) {
  if (app.icon_url) {
    return `<img class="app-icon" src="${esc(app.icon_url)}" alt="${esc(app.name)}" loading="lazy">`;
  }
  const letter = (app.name || "?").trim().charAt(0).toUpperCase() || "?";
  return `<div class="app-icon placeholder" aria-hidden="true">${esc(letter)}</div>`;
}

function appCard(app) {
  return `
    <div class="app-card">
      <a class="app-card-main" href="/app/${encodeURIComponent(app.slug)}" title="${esc(app.name)}">
        <div class="app-icon-wrap">
          ${iconHtml(app)}
        </div>
        <div class="app-name">${esc(app.name)}</div>
      </a>
    </div>
  `;
}

function sectionBlock(section) {
  const title = (section.name || "").trim();
  const heading = title ? `<h2 class="section-title">${esc(title)}</h2>` : "";
  return `
    <section class="section-block">
      ${heading}
      <div class="app-grid">
        ${section.apps.map(appCard).join("")}
      </div>
    </section>
  `;
}

function renderNotices(notices) {
  const bar = document.getElementById("noticeBar");
  const mq = document.getElementById("noticeMarquee");
  const items = (notices || []).map(n => String(n.text || "").trim()).filter(Boolean);
  if (!items.length) {
    bar.style.display = "none";
    mq.innerHTML = "";
    mq.style.animation = "none";
    return;
  }
  bar.style.display = "block";
  const group = items.map(t => `<span class="notice-item">${esc(t)}</span>`).join('<span class="notice-sep" aria-hidden="true"> &nbsp;&bull;&nbsp; </span>');
  // two copies for seamless loop
  mq.innerHTML = `<span class="notice-copy">${group}</span><span class="notice-copy" aria-hidden="true">${group}</span>`;
  // adjust duration based on content length
  const duration = Math.max(14, Math.min(60, items.join(" ").length * 0.22));
  mq.style.animationDuration = duration + "s";
}

function youtubeEmbed(url) {
  const m = String(url || "").match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? "https://www.youtube.com/embed/" + m[1] + "?autoplay=1&mute=1&loop=1&playlist=" + m[1] : "";
}
let bannerTimer = null;
function renderBanner(banner, banners) {
  const wrap = document.getElementById("bannerWrap");
  let items = Array.isArray(banners) && banners.length ? banners.slice() : [];
  if (!items.length && banner && banner.image_url) items = [{ type: "image", media_url: banner.image_url, link_url: banner.link_url || "" }];
  if (!items.length) { wrap.style.display = "none"; return; }
  wrap.style.display = "block";
  let idx = 0;
  function show() {
    const b = items[idx % items.length];
    const href = b.link_url ? String(b.link_url).trim() : "";
    let media = "";
    if (b.type === "video") {
      const yt = youtubeEmbed(b.media_url);
      if (yt) media = `<iframe src="${yt}" style="width:100%;height:100%;border:0;display:block" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
      else media = `<video src="${esc(b.media_url)}" style="width:100%;height:100%;object-fit:cover;display:block" autoplay muted loop playsinline></video>`;
    } else {
      media = `<img class="banner-image" src="${esc(b.media_url)}" alt="Banner">`;
    }
    wrap.innerHTML = href && b.type !== "video"
      ? `<a class="banner-link" href="${esc(href)}" ${/^https?:\/\//i.test(href) ? 'target="_blank" rel="noopener"' : ""}>${media}</a>`
      : `<div class="banner-link">${media}</div>`;
    idx++;
  }
  show();
  if (bannerTimer) clearInterval(bannerTimer);
  if (items.length > 1) bannerTimer = setInterval(show, 5000);
}

function mergeSections(sections) {
  const out = [];
  for (const s of (sections || [])) {
    const name = String(s.name || "").trim();
    const apps = (s.apps || []).slice();
    if (!apps.length) continue;
    if (!name && out.length > 0) {
      // No title: merge into previous section so apps sit next to previous apps.
      out[out.length - 1].apps = out[out.length - 1].apps.concat(apps);
    } else {
      out.push({ name, apps });
    }
  }
  return out;
}

async function loadHome() {
  const container = document.getElementById("sectionsContainer");
  try {
    const res = await fetch("/api/public/home");
    const data = await res.json();
    renderNotices(data.notices || []);
    renderBanner(data.banner || {}, data.banners || []);

    const sections = mergeSections(data.sections || []);
    const ungrouped = (data.ungrouped || []).slice();

    if (sections.length === 0 && ungrouped.length === 0) {
      container.innerHTML = `
        <div class="state-box">
          <h3>No apps yet</h3>
          <p>Apps added from the admin panel will appear here.</p>
        </div>`;
      return;
    }

    // Ungrouped apps (no section assigned): if there is already a section, keep them as their own block
    // only when needed; but they have no title. Merge into last block to keep flow continuous.
    if (ungrouped.length > 0) {
      if (sections.length > 0) {
        sections[sections.length - 1].apps = sections[sections.length - 1].apps.concat(ungrouped);
      } else {
        sections.push({ name: "", apps: ungrouped });
      }
    }

    const html = sections.map(sectionBlock).join("");
    container.innerHTML = html;
  } catch (e) {
    console.error(e);
    container.innerHTML = `<div class="state-box"><h3>Could not load</h3><p>Please try again later.</p></div>`;
  }
}

async function doSearch(q) {
  const container = document.getElementById("sectionsContainer");
  const query = q.trim();
  if (!query) {
    loadHome();
    return;
  }
  container.innerHTML = `<div class="state-box">Searching...</div>`;
  try {
    const res = await fetch("/api/public/search?q=" + encodeURIComponent(query));
    const data = await res.json();
    const apps = data.apps || [];
    const unavailableNames = ["whatsapp","telegram","imo","facebook","ফেসবুক","instagram","ইনস্টাগ্রাম","tiktok","টিকটক","youtube","ইউটিউব","google chrome","gmail","google drive","google photos","google maps","spotify","netflix","amazon","snapchat","twitter","linkedin","pinterest","reddit","discord","zoom","microsoft teams","outlook","pubg","free fire","canva","picsart","adobe","photoshop","lightroom","inshot","kinemaster","alight motion"];
    const qLower = query.toLowerCase();
    const exactName = apps.some(app => String(app.name || "").toLowerCase().includes(qLower));
    if (apps.length === 0 || (!exactName && unavailableNames.some(name => qLower.includes(name)))) {
      container.innerHTML = `
        <div class="state-box">
          <h3>দুঃখিত</h3>
          <p>এই appটি আমাদের store-এ এখন available নেই।</p>
        </div>`;
      return;
    }
    container.innerHTML = `
      <section class="section-block">
        <h2 class="section-title">Search results (${apps.length})</h2>
        <div class="app-grid">
          ${apps.map(appCard).join("")}
        </div>
      </section>`;
  } catch (e) {
    console.error(e);
    container.innerHTML = `<div class="state-box"><h3>Search failed</h3><p>Please try again later.</p></div>`;
  }
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}


function setupVoiceButton(button, input, onFinalText) {
  if (!button || !input) return;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  button.addEventListener("click", () => {
    if (!SpeechRecognition) {
      input.value = "";
      input.placeholder = "এই browser-এ ভয়েস সাপোর্ট নেই, লিখে পাঠান";
      input.focus();
      return;
    }
    const originalPlaceholder = input.placeholder;
    const recognition = new SpeechRecognition();
    recognition.lang = "bn-BD";
    recognition.interimResults = true;
    recognition.continuous = false;
    let finalText = "";
    button.classList.add("listening");
    input.placeholder = originalPlaceholder;
    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalText += text;
        else interim += text;
      }
      input.value = (finalText || interim).trim();
    };
    recognition.onerror = () => {
      input.placeholder = originalPlaceholder;
    };
    recognition.onend = () => {
      button.classList.remove("listening");
      input.placeholder = originalPlaceholder;
      const text = (finalText || input.value || "").trim();
      if (text && onFinalText) onFinalText(text);
    };
    try { recognition.start(); } catch (e) { button.classList.remove("listening"); }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  loadHome();
  const input = document.getElementById("searchInput");
  if (!input) return;
  const onSearch = debounce((e) => doSearch(e.target.value), 300);
  input.addEventListener("input", onSearch);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { input.value = ""; loadHome(); }
  });
});

function assistantItem(item) {
  const app = item.app || {};
  const icon = app.icon_url
    ? `<img src="${esc(app.icon_url)}" alt="${esc(app.name)}" loading="lazy">`
    : `<div class="assistant-placeholder" aria-hidden="true">${esc((app.name || "?").trim().charAt(0).toUpperCase() || "?")}</div>`;
  const meta = [
    app.section_name,
    app.version ? "Version " + app.version : "",
    app.size_mb ? app.size_mb + " MB" : "",
    ...(item.reasons || []),
  ].filter(Boolean);
  return `
    <article class="assistant-item">
      ${icon}
      <div>
        <h3>${esc(app.name)}</h3>
        <p>${esc(item.summary || "")}</p>
        <div class="assistant-meta">${meta.map(m => `<span>${esc(m)}</span>`).join("")}</div>
        <a class="assistant-link" href="/app/${encodeURIComponent(app.slug)}">অ্যাপটি দেখুন</a>
      </div>
    </article>`;
}

function addMiuMessage(text, who) {
  const box = document.getElementById("miuMessages");
  if (!box) return null;
  const div = document.createElement("div");
  div.className = "miu-message " + (who === "user" ? "miu-message-user" : "miu-message-bot");
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

async function askAssistant(query) {
  const button = document.getElementById("assistantButton");
  const q = String(query || "").trim();
  if (!q) return;
  addMiuMessage(q, "user");
  const waiting = addMiuMessage("Mew ভাবছে…", "bot");
  if (button) button.disabled = true;
  try {
    const res = await fetch("/api/public/suggest?q=" + encodeURIComponent(q));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Suggest failed");
    const suggestions = data.suggestions || [];
    if (waiting) {
      const choices = data.choices || [];
      waiting.innerHTML = `
        <div>${esc(data.message || "দুঃখিত, ঠিক বুঝতে পারিনি। আরেকটু বিস্তারিত বলুন।")}</div>
        ${choices.length ? `<div class="miu-choices">${choices.map(c => `<button type="button" data-miu-choice="${esc(c.query)}">${esc(c.label)}</button>`).join("")}</div>` : ""}
        ${suggestions.length ? `<div class="assistant-list">${suggestions.map(assistantItem).join("")}</div>` : ""}`;
      waiting.querySelectorAll("[data-miu-choice]").forEach(btn => {
        btn.addEventListener("click", () => askAssistant(btn.getAttribute("data-miu-choice") || ""));
      });
    }
  } catch (e) {
    console.error(e);
    if (waiting) waiting.textContent = "দুঃখিত, এখন সাজেস্ট করা যাচ্ছে না। একটু পরে আবার চেষ্টা করুন।";
  } finally {
    if (button) button.disabled = false;
    const box = document.getElementById("miuMessages");
    if (box) box.scrollTop = box.scrollHeight;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("assistantForm");
  const input = document.getElementById("assistantInput");
  const miuButton = document.getElementById("miuButton");
  const miuChat = document.getElementById("miuChat");
  const miuBackdrop = document.getElementById("miuBackdrop");
  const miuClose = document.getElementById("miuClose");

  function setMiuOpen(open) {
    if (!miuChat || !miuBackdrop || !miuButton) return;
    miuChat.hidden = !open;
    miuBackdrop.hidden = !open;
    miuButton.setAttribute("aria-expanded", open ? "true" : "false");
    if (open && input) setTimeout(() => input.focus(), 50);
  }

  setupVoiceButton(document.getElementById("searchVoiceButton"), document.getElementById("searchInput"), (text) => {
    const searchInput = document.getElementById("searchInput");
    if (searchInput) {
      searchInput.value = text;
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
      searchInput.focus();
    }
  });
  setupVoiceButton(document.getElementById("chatVoiceButton"), input, (text) => {
    if (input) input.value = "";
    askAssistant(text);
  });

  if (miuButton) miuButton.addEventListener("click", () => setMiuOpen(true));
  if (miuClose) miuClose.addEventListener("click", () => setMiuOpen(false));
  if (miuBackdrop) miuBackdrop.addEventListener("click", () => setMiuOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && miuChat && !miuChat.hidden) setMiuOpen(false);
  });

  if (form && input) {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = input.value;
      input.value = "";
      askAssistant(q);
    });
  }
  document.querySelectorAll("[data-assistant-example]").forEach(btn => {
    btn.addEventListener("click", () => {
      askAssistant(btn.getAttribute("data-assistant-example") || "");
    });
  });
});
