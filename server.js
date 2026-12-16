const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const db = require('./db');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const UPLOADS = path.join(ROOT, 'uploads');
const PORT = process.env.PORT || 3000;
const MAX_UPLOAD = 200 * 1024 * 1024; // 200MB
const MAX_IMAGE = 10 * 1024 * 1024;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 5;
const SITE_URL = (process.env.SITE_URL || 'https://dangerzone.cyou').replace(/\/$/, '');

// ---- helpers ----
function nowIso() { return new Date().toISOString(); }
function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const buf = Buffer.from(hash, 'hex');
  if (buf.length !== derived.length) return false;
  return crypto.timingSafeEqual(buf, derived);
}
function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || ('app-' + Date.now());
}
async function uniqueSlug(base, ignoreId) {
  let slug = slugify(base);
  let n = 1;
  while (true) {
    const row = await db.get('SELECT id FROM apps WHERE slug = ?', [slug]);
    if (!row || (ignoreId && row.id === ignoreId)) return slug;
    slug = slugify(base) + '-' + (++n);
  }
}
function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function notFound(res) { json(res, 404, { error: 'Not found' }); }
function badRequest(res, msg) { json(res, 400, { error: msg || 'Bad request' }); }
function unauthorized(res) { json(res, 401, { error: 'Unauthorized' }); }
function forbidden(res, msg) { json(res, 403, { error: msg || 'Forbidden' }); }
function serverError(res, err) {
  console.error(err);
  json(res, 500, { error: 'Server error' });
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > -1) out[p.slice(0,i).trim()] = decodeURIComponent(p.slice(i+1).trim());
  });
  return out;
}
function getClientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
function getDeviceId(req, bodyDeviceId) {
  // Prefer client-provided stable device id, fall back to UA hash
  if (bodyDeviceId && typeof bodyDeviceId === 'string' && bodyDeviceId.length >= 8 && bodyDeviceId.length <= 128) {
    return bodyDeviceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0,128);
  }
  const ua = String(req.headers['user-agent'] || 'unknown');
  return 'ua-' + crypto.createHash('sha256').update(ua).digest('hex').slice(0, 32);
}

function dhakaDay(offsetDays) {
  const d = new Date(Date.now() + 6 * 3600 * 1000 + (offsetDays || 0) * 86400000);
  return d.toISOString().slice(0, 10);
}
async function recordVisit(req) {
  try {
    const ua = String(req.headers['user-agent'] || '');
    if (/bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram/i.test(ua)) return;
    const visitor = crypto.createHash('sha256').update(getClientIp(req) + '|' + ua).digest('hex').slice(0, 32);
    await db.run(`INSERT INTO visits (day, visitor, views) VALUES (?, ?, 1)
      ON CONFLICT (day, visitor) DO UPDATE SET views = visits.views + 1`, [dhakaDay(0), visitor]);
  } catch (e) { console.error('visit', e.message); }
}

async function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies.sid;
  if (!sid) return null;
  const row = await db.get(`
    SELECT s.id, s.admin_id, s.expires_at, a.username
    FROM sessions s JOIN admins a ON a.id = s.admin_id
    WHERE s.id = ?
  `, [sid]);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.run('DELETE FROM sessions WHERE id = ?', [sid]);
    return null;
  }
  return row;
}
async function requireAdmin(req, res) {
  const s = await getSession(req);
  if (!s) { unauthorized(res); return null; }
  return s;
}

async function readBody(req, limit = MAX_UPLOAD) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw new Error('Invalid JSON'); }
}

function contentTypeFor(file) {
  const ext = path.extname(file).toLowerCase();
  const map = {
    '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8',
    '.js':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8',
    '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif',
    '.webp':'image/webp', '.svg':'image/svg+xml', '.ico':'image/x-icon',
    '.apk':'application/vnd.android.package-archive', '.txt':'text/plain; charset=utf-8', '.xml':'application/xml; charset=utf-8',
    '.mp4':'video/mp4', '.webm':'video/webm'
  };
  return map[ext] || 'application/octet-stream';
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  // pretty routes
  if (rel === '/admin' || rel === '/admin/') rel = '/admin/index.html';
  const filePath = path.join(PUBLIC, path.normalize(rel));
  if (!filePath.startsWith(PUBLIC)) { notFound(res); return; }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { notFound(res); return; }
    const ct = contentTypeFor(filePath);
    res.writeHead(200, { 'Content-Type': ct, 'Content-Length': st.size, 'Cache-Control': filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=86400' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

async function serveUpload(req, res, urlPath) {
  // /uploads/icons/xxx.png — file database-এ থাকে (Render restart-এ মুছে না)
  const row = await db.get('SELECT content_type, data FROM files WHERE path = ?', [urlPath]);
  if (row) {
    const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    res.writeHead(200, { 'Content-Type': row.content_type || contentTypeFor(urlPath), 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400' });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(buf);
    return;
  }
  // পুরনো disk file থাকলে সেখান থেকে (local পুরনো data-র জন্য)
  const rel = urlPath.replace(/^\/uploads\//, '');
  const filePath = path.join(UPLOADS, path.normalize(rel));
  if (!filePath.startsWith(UPLOADS)) { notFound(res); return; }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { notFound(res); return; }
    res.writeHead(200, { 'Content-Type': contentTypeFor(filePath), 'Content-Length': st.size, 'Cache-Control': 'public, max-age=86400' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---- multipart parser (simple, for single-request uploads) ----
function parseMultipart(req, bodyBuf) {
  const ct = req.headers['content-type'] || '';
  const m = ct.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!m) throw new Error('Invalid multipart content-type');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const endBoundary = Buffer.from('--' + (m[1] || m[2]) + '--');
  const fields = {};
  const files = {};

  // split by boundary
  let pos = 0;
  function indexOf(buf, needle, start) { return buf.indexOf(needle, start); }
  pos = indexOf(bodyBuf, boundary, pos);
  if (pos === -1) return { fields, files };
  pos += boundary.length;

  while (pos < bodyBuf.length) {
    // skip CRLF after boundary
    if (bodyBuf[pos] === 13 && bodyBuf[pos+1] === 10) pos += 2;
    // check end
    if (bodyBuf[pos-2] === 45 && bodyBuf[pos-1] === 45) break; // already at --
    // find next boundary
    let next = indexOf(bodyBuf, boundary, pos);
    if (next === -1) break;
    // part is between pos and next-2 (strip trailing CRLF)
    let part = bodyBuf.slice(pos, next - 2);
    // split headers/body
    const headerEnd = indexOf(part, Buffer.from('\r\n\r\n'), 0);
    if (headerEnd === -1) { pos = next + boundary.length; continue; }
    const headerStr = part.slice(0, headerEnd).toString('utf8');
    const data = part.slice(headerEnd + 4);
    const nameM = headerStr.match(/name="([^"]+)"/);
    const fileM = headerStr.match(/filename="([^"]*)"/);
    const name = nameM ? nameM[1] : '';
    if (fileM && fileM[1]) {
      const filename = fileM[1];
      const typeM = headerStr.match(/Content-Type:\s*([^\r\n]+)/i);
      files[name] = { filename, contentType: typeM ? typeM[1].trim() : 'application/octet-stream', data };
    } else {
      fields[name] = data.toString('utf8');
    }
    // move past boundary
    pos = next + boundary.length;
    // if next is -- (end) break
    if (bodyBuf[pos] === 45 && bodyBuf[pos+1] === 45) break;
  }
  return { fields, files };
}

function safeExt(filename, fallback) {
  const ext = path.extname(filename || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
  const allowed = ['.png','.jpg','.jpeg','.webp','.gif','.svg','.apk','.mp4','.webm'];
  if (allowed.includes(ext)) return ext;
  return fallback || '';
}
async function saveUpload(file, subdir, prefix) {
  if (!file || !file.filename || !file.data || !file.data.length) return '';
  const ext = safeExt(file.filename, '');
  if (!ext) throw new Error('File type not allowed: ' + file.filename);
  const name = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  const urlPath = `/uploads/${subdir}/${name}`;
  await db.run('INSERT INTO files (path, content_type, data, created_at) VALUES (?, ?, ?, ?)',
    [urlPath, file.contentType || contentTypeFor(name), file.data, nowIso()]);
  return urlPath;
}
async function removeUploadFile(urlPath) {
  if (!urlPath || !urlPath.startsWith('/uploads/')) return;
  try { await db.run('DELETE FROM files WHERE path = ?', [urlPath]); } catch {}
  const rel = urlPath.replace(/^\/uploads\//, '');
  const full = path.join(UPLOADS, path.normalize(rel));
  if (full.startsWith(UPLOADS) && fs.existsSync(full)) {
    try { fs.unlinkSync(full); } catch {}
  }
}

async function ensureDefaultAdmin() {
  const row = await db.get('SELECT COUNT(*) as c FROM admins');
  if (row.c === 0) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const password = process.env.ADMIN_PASSWORD || 'admin123';
    await db.run('INSERT INTO admins (username, password_hash) VALUES (?, ?)', [username, hashPassword(password)]);
    console.log('Default admin created -> username: ' + username + ' (ADMIN_PASSWORD env না দিলে password: admin123, login করে বদলে নিন)');
  }
}

async function cleanExpiredSessions() {
  await db.run('DELETE FROM sessions WHERE expires_at < ?', [nowIso()]);
}
setInterval(cleanExpiredSessions, 60 * 60 * 1000).unref();

async function isBanned(ip, deviceId) {
  // Block if this exact pair, this IP, or this device is banned (per plan: device & IP permanently banned).
  return await db.get('SELECT id, reason FROM bans WHERE ip = ? OR device_id = ? LIMIT 1', [ip, deviceId]);
}
async function recordFailedAttempt(ip, deviceId) {
  const row = await db.get('SELECT id, attempts FROM login_attempts WHERE ip = ? AND device_id = ?', [ip, deviceId]);
  if (row) {
    const attempts = row.attempts + 1;
    await db.run('UPDATE login_attempts SET attempts = ?, last_attempt_at = ? WHERE id = ?', [attempts, nowIso(), row.id]);
    if (attempts >= MAX_LOGIN_ATTEMPTS) {
      try { await db.run('INSERT INTO bans (ip, device_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip, device_id) DO NOTHING', [ip, deviceId, 'Too many failed login attempts', nowIso()]); } catch {}
      try { await db.run('INSERT INTO bans (ip, device_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip, device_id) DO NOTHING', [ip, 'ip-ban', 'Too many failed login attempts (IP)', nowIso()]); } catch {}
    }
    return attempts;
  } else {
    // Count prior failures from same IP (prevents bypass by clearing device id)
    const ipRow = await db.get('SELECT COALESCE(SUM(attempts),0) as total FROM login_attempts WHERE ip = ?', [ip]);
    const prior = Number(ipRow.total || 0);
    await db.run('INSERT INTO login_attempts (ip, device_id, attempts, last_attempt_at) VALUES (?, ?, 1, ?)', [ip, deviceId, nowIso()]);
    const effective = prior + 1;
    if (effective >= MAX_LOGIN_ATTEMPTS) {
      try { await db.run('INSERT INTO bans (ip, device_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip, device_id) DO NOTHING', [ip, deviceId, 'Too many failed login attempts', nowIso()]); } catch {}
      try { await db.run('INSERT INTO bans (ip, device_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(ip, device_id) DO NOTHING', [ip, 'ip-ban', 'Too many failed login attempts (IP)', nowIso()]); } catch {}
    }
    return effective;
  }
}
async function clearAttempts(ip, deviceId) {
  // Clear attempts for this IP on successful login
  await db.run('DELETE FROM login_attempts WHERE ip = ?', [ip]);
}

function publicAppRow(a) {
  return {
    id: a.id,
    section_id: a.section_id,
    section_name: a.section_name || null,
    name: a.name,
    slug: a.slug,
    description: a.description,
    icon_url: a.icon_file || '',
    image_url: a.image_file || '',
    version: a.version || '',
    size_mb: a.size_mb || '',
    download_count: a.download_count || 0,
  };
}

async function getSetting(key, def='') {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : def;
}
async function setSetting(key, value) {
  await db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [key, String(value ?? '')]);
}

// ---- One-time catalog import (100 daily-life apps, 2026-12-15) ----
// Idempotent: existing slugs are skipped, and a settings flag stops re-runs.
// If a run is interrupted, the next startup resumes the missing apps only.
const APPS100_IMPORT_VERSION = '2026-12-15-v1';
const NEXT100_IMPORT_VERSION = '2026-12-15-v1';
const APPS18_IMPORT_VERSION = '2026-12-15-v1';
const BATCH500_1_IMPORT_VERSION = '2026-12-15-v1';
const BATCH500_2_IMPORT_VERSION = '2026-12-15-v1';
const BATCH500_3_IMPORT_VERSION = '2026-12-15-v1';
async function importCatalogFile(settingKey, version, fileName, iconPrefix, label, expectedCount = 100) {
  const done = await getSetting(settingKey, '');
  if (done === version) return;
  const catalogPath = path.join(ROOT, fileName);
  if (!fs.existsSync(catalogPath)) return;
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (!Array.isArray(catalog) || catalog.length !== expectedCount) {
    throw new Error(fileName + ' must contain exactly ' + expectedCount + ' apps');
  }
  let added = 0;
  let skipped = 0;
  for (const item of catalog) {
    const slug = slugify(item.slug || item.name);
    const existing = await db.get('SELECT id FROM apps WHERE slug = ?', [slug]);
    if (existing) { skipped++; continue; }

    const sectionName = String(item.section || '').trim();
    let sectionId = null;
    if (sectionName) {
      const section = await db.get(
        'SELECT id FROM sections WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1',
        [sectionName]
      );
      if (section) {
        sectionId = section.id;
      } else {
        const max = (await db.get('SELECT COALESCE(MAX(sort_order),0) as m FROM sections')).m || 0;
        const info = await db.run(
          'INSERT INTO sections (name, sort_order, visible, created_at) VALUES (?, ?, 1, ?)',
          [sectionName, Number(max) + 1, nowIso()]
        );
        sectionId = Number(info.lastInsertRowid);
      }
    }

    let iconUrl = '';
    if (item.icon_base64) {
      iconUrl = `/uploads/icons/${iconPrefix}-${slug}.jpg`;
      await db.run(
        `INSERT INTO files (path, content_type, data, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET content_type = excluded.content_type, data = excluded.data`,
        [iconUrl, 'image/jpeg', Buffer.from(item.icon_base64, 'base64'), nowIso()]
      );
    }

    await db.run(
      `INSERT INTO apps (section_id, name, slug, description, icon_file, image_file, apk_file, version, size_mb, visible, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, 1, ?, ?)`,
      [
        sectionId,
        String(item.name || '').trim(),
        slug,
        String(item.description || '').trim(),
        iconUrl,
        String(item.apk_url || '').trim(),
        String(item.version || '').trim(),
        String(item.size_mb ?? '').trim(),
        nowIso(),
        nowIso(),
      ]
    );
    added++;
  }
  await setSetting(settingKey, version);
  console.log(`${label} catalog import: added ${added}, skipped ${skipped}`);
}

async function importApps100Catalog() {
  await importCatalogFile('apps100_import_version', APPS100_IMPORT_VERSION, 'catalog-apps100.json', 'apps100', 'Apps100');
}
async function importNext100Catalog() {
  await importCatalogFile('apps_next100_import_version', NEXT100_IMPORT_VERSION, 'catalog-next100.json', 'next100', 'Next100');
}
async function importApps18Catalog() {
  await importCatalogFile('apps18_import_version', APPS18_IMPORT_VERSION, 'catalog-apps18.json', 'apps18', 'Apps18', 18);
}
async function importBatch5001Catalog() {
  await importCatalogFile('batch500_1_import_version', BATCH500_1_IMPORT_VERSION, 'catalog-batch500-1.json', 'batch5001', 'Batch500-1', 100);
}
async function importBatch5002Catalog() {
  await importCatalogFile('batch500_2_import_version', BATCH500_2_IMPORT_VERSION, 'catalog-batch500-2.json', 'batch5002', 'Batch500-2', 100);
}
async function importBatch5003Catalog() {
  await importCatalogFile('batch500_3_import_version', BATCH500_3_IMPORT_VERSION, 'catalog-batch500-3.json', 'batch5003', 'Batch500-3', 46);
}


// Server-side homepage content so search engines see app links without JavaScript.
async function serveHomePage(req, res) {
  const filePath = path.join(PUBLIC, 'index.html');
  let html = fs.readFileSync(filePath, 'utf8');
  try {
    const sections = await db.all('SELECT * FROM sections WHERE visible = 1 ORDER BY sort_order ASC, id ASC');
    const apps = await db.all(`SELECT a.*, s.name as section_name FROM apps a LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.visible = 1 AND (a.section_id IS NULL OR s.visible = 1)
      ORDER BY COALESCE(s.sort_order, 9999) ASC, a.id ASC`);
    const bySection = new Map();
    for (const a of apps) {
      const key = a.section_name || '';
      if (!bySection.has(key)) bySection.set(key, []);
      bySection.get(key).push(a);
    }
    const orderedNames = sections.map(x => x.name).filter(n => bySection.has(n));
    for (const n of bySection.keys()) if (!orderedNames.includes(n)) orderedNames.push(n);
    const blocks = orderedNames.map(name => {
      const cards = bySection.get(name).map(a => `
        <div class="app-card"><a class="app-card-main" href="/app/${encodeURIComponent(a.slug)}" title="${escapeHtml(a.name)}">
          <div class="app-icon-wrap">${a.icon_file ? `<img class="app-icon" src="${escapeHtml(a.icon_file)}" alt="${escapeHtml(a.name)}" loading="lazy">` : ''}</div>
          <div class="app-name">${escapeHtml(a.name)}</div>
        </a></div>`).join('');
      return `<section class="section-block">${name ? `<h2 class="section-title">${escapeHtml(name)}</h2>` : ''}<div class="app-grid">${cards}</div></section>`;
    }).join('');
    const intro = `<section class="section-block"><h2 class="section-title">Danger Zone থেকে ফ্রি অ্যাপ ডাউনলোড</h2><p>Danger Zone (dangerzone.cyou)-এ ${apps.length}টি কাজের Android app আছে official APK download link-সহ। Video editing, photo editing, VPN, AI tools, music, productivity, education, health ও daily life-এর app বাংলায় বিবরণসহ ফ্রি ডাউনলোড করুন।</p></section>`;
    html = html.replace('<div class="state-box" id="loadingState">Loading...</div>', intro + blocks);
  } catch (e) { console.error('Home SSR failed', e); }
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(buf);
}

// ---- SEO: robots.txt, sitemap.xml, app page meta ----
function escapeHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function escapeXml(str) { return escapeHtml(str).replace(/'/g,'&apos;'); }

function serveRobots(req, res) {
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin/',
    'Disallow: /api/',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    ''
  ].join('\n');
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'public, max-age=86400' });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}


async function serveLlms(req, res) {
  const apps = await db.all(`SELECT a.name, a.slug, s.name AS section_name FROM apps a LEFT JOIN sections s ON s.id = a.section_id WHERE a.visible = 1 ORDER BY s.sort_order, s.id, a.sort_order, a.id`);
  const sections = {};
  for (const a of apps) { const k = a.section_name || 'Apps'; (sections[k] = sections[k] || []).push(a); }
  const lines = [
    '# Danger Zone',
    '',
    '> Danger Zone (dangerzone.cyou) is a free Android app download website with 500 useful apps in 14 categories. Every app page has a detailed Bangla description and an official APK download link from the app developer. No mod or pirated APKs.',
    '',
    '## Main pages',
    `- [Home](${SITE_URL}/): all 500 free apps by category`,
    `- [Sitemap](${SITE_URL}/sitemap.xml): every app page URL`,
    ''
  ];
  for (const [name, list] of Object.entries(sections)) {
    lines.push(`## ${name}`);
    for (const a of list) lines.push(`- [${a.name}](${SITE_URL}/app/${encodeURIComponent(a.slug)})`);
    lines.push('');
  }
  const body = lines.join('\n');
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'public, max-age=3600' });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}

async function serveSitemap(req, res) {
  const apps = await db.all(`SELECT slug, updated_at, created_at FROM apps WHERE visible = 1 ORDER BY updated_at DESC, id DESC LIMIT 50000`);
  const urls = [`  <url><loc>${SITE_URL}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`];
  for (const a of apps) {
    const lastmod = String(a.updated_at || a.created_at || '').slice(0, 10);
    urls.push(`  <url><loc>${SITE_URL}/app/${escapeXml(encodeURIComponent(a.slug))}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}<changefreq>weekly</changefreq><priority>0.8</priority></url>`);
  }
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'public, max-age=3600' });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}

async function serveAppPage(req, res, slug) {
  const template = fs.readFileSync(path.join(PUBLIC, 'app.html'), 'utf8');
  const a = await db.get(`
    SELECT a.*, s.name as section_name
    FROM apps a LEFT JOIN sections s ON s.id = a.section_id
    WHERE a.slug = ? AND a.visible = 1
  `, [slug]);
  if (!a) {
    const body = template
      .replace(/<title>[\s\S]*?<\/title>/, '<title>App পাওয়া যায়নি – Danger Zone</title>')
      .replace('index, follow, max-image-preview:large', 'noindex, follow');
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(body);
    return;
  }
  const pageUrl = `${SITE_URL}/app/${encodeURIComponent(a.slug)}`;
  const versionText = a.version ? ` ${a.version}` : '';
  const title = `${a.name}${versionText} Free Download – Danger Zone`;
  const descRaw = String(a.description || '').replace(/\s+/g, ' ').trim();
  const description = (descRaw
    ? `${a.name}${versionText} – ${descRaw}`
    : `${a.name}${versionText} প্রিমিয়াম অ্যাপের ফ্রি ভার্সন Danger Zone (dangerzone.cyou) থেকে ডাউনলোড করুন কোনো ঝুঁকি ছাড়াই।`
  ).slice(0, 300);
  const image = a.image_file || a.icon_file || '';
  const imageUrl = image ? (/^https?:\/\//i.test(image) ? image : SITE_URL + image) : '';
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: a.name,
    url: pageUrl,
    description,
    applicationCategory: a.section_name || 'Application',
    operatingSystem: 'Android',
    ...(a.version ? { softwareVersion: a.version } : {}),
    ...(imageUrl ? { image: imageUrl } : {}),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
  };
  const headExtra = [
    `<link rel="canonical" href="${escapeHtml(pageUrl)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Danger Zone">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(pageUrl)}">`,
    imageUrl ? `<meta property="og:image" content="${escapeHtml(imageUrl)}">` : '',
    `<meta name="twitter:card" content="${imageUrl ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    imageUrl ? `<meta name="twitter:image" content="${escapeHtml(imageUrl)}">` : '',
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`
  ].filter(Boolean).join('\n  ');
  const iconPath = a.image_file || a.icon_file || '';
  const detailHtml = `<div class="detail-card">
      <div class="detail-media">${iconPath ? `<img class="detail-image" src="${escapeHtml(iconPath)}" alt="${escapeHtml(a.name)}">` : ''}</div>
      <div class="detail-info">
        <h1 class="detail-name">${escapeHtml(a.name)}</h1>
        <p class="detail-desc">${escapeHtml(a.description || '')}</p>
        <ul class="detail-meta">
          <li><b>Version:</b> ${escapeHtml(a.version || 'Latest')}</li>
          <li><b>Size:</b> ${a.size_mb ? escapeHtml(a.size_mb) + ' MB' : 'N/A'}</li>
          <li><b>Downloads:</b> ${Number(a.download_count || 0)}</li>
          ${a.section_name ? `<li><b>Section:</b> ${escapeHtml(a.section_name)}</li>` : ''}
        </ul>
        <div class="detail-actions">
          <a class="download-btn" href="/api/download/${encodeURIComponent(a.slug)}">ডাউনলোড করুন</a>
          <div class="download-note">বাটনে চাপ দিলেই সরাসরি ডাউনলোড শুরু হবে, অন্য কোনো ঝামেলা নেই।</div>
        </div>
      </div>
    </div>`;
  const body = template
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${escapeHtml(description)}">`)
    .replace('</head>', `  ${headExtra}\n</head>`)
    .replace('<span id="crumbName">App</span>', `<span id="crumbName">${escapeHtml(a.name)}</span>`)
    .replace('<div class="state-box">Loading...</div>', detailHtml);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(body);
}

// ---- routing ----
async function handleApi(req, res, urlObj) {
  const method = req.method;
  const p = urlObj.pathname;
  const ip = getClientIp(req);

  // Public: list sections with visible apps + notices + banner
  if (method === 'GET' && p === '/api/public/home') {
    const sections = await db.all(`SELECT id, name, sort_order FROM sections WHERE visible = 1 ORDER BY sort_order ASC, id ASC`);
    const apps = await db.all(`
      SELECT a.*, s.name as section_name
      FROM apps a LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.visible = 1 AND (a.section_id IS NULL OR s.visible = 1)
      ORDER BY a.created_at DESC, a.id DESC
    `);
    const grouped = sections.map(s => ({
      id: s.id, name: s.name, sort_order: s.sort_order,
      apps: apps.filter(a => a.section_id === s.id).map(publicAppRow)
    })).filter(s => s.apps.length > 0);
    const noSection = apps.filter(a => !a.section_id).map(publicAppRow);
    const notices = await db.all(`SELECT id, text FROM notices WHERE visible = 1 ORDER BY sort_order ASC, id ASC`);
    const banners = await db.all(`SELECT id, type, media_url, link_url, sort_order FROM banners WHERE visible = 1 AND media_url <> '' ORDER BY sort_order ASC, id ASC`);
    const first = banners[0];
    const banner = first
      ? { image_url: first.type === 'image' ? first.media_url : '', link_url: first.link_url || '', type: first.type, media_url: first.media_url }
      : { image_url: await getSetting('banner_image', ''), link_url: await getSetting('banner_link', '') };
    return json(res, 200, { sections: grouped, ungrouped: noSection, notices, banner, banners });
  }

  // Public: search
  if (method === 'GET' && p === '/api/public/search') {
    const q = String(urlObj.searchParams.get('q') || '').trim().toLowerCase();
    if (!q) return json(res, 200, { apps: [] });
    const like = `%${q}%`;
    const rows = await db.all(`
      SELECT a.*, s.name as section_name
      FROM apps a LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.visible = 1 AND (a.section_id IS NULL OR s.visible = 1)
        AND (LOWER(a.name) LIKE ? OR LOWER(a.description) LIKE ?)
      ORDER BY a.download_count DESC, a.id DESC LIMIT 100
    `, [like, like]);
    return json(res, 200, { apps: rows.map(publicAppRow) });
  }

  // Public: AI app suggestion (lightweight smart search over the live catalog only)
  if (method === 'GET' && p === '/api/public/suggest') {
    const rawQuery = String(urlObj.searchParams.get('q') || '').trim().slice(0, 300);
    if (!rawQuery) return json(res, 200, { query: rawQuery, suggestions: [] });

    const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').replace(/\s+/g, ' ').trim();
    const query = norm(rawQuery);
    const stop = new Set(['আমি','আমার','আমাকে','একটা','একটি','লাগবে','চাই','দরকার','জন্য','করে','করার','করতে','হবে','আছে','কি','কী','এবং','বা','the','a','an','i','me','my','need','want','for','to','app','apps','অ্যাপ','এপ','application','সকল','সব','এক','জায়গায়','সাজেশন','সাজেস্ট','করো','করুন','দাও','দিন','ভালো','সেরা','best','good','please','কোনটা','কোন','ধরনের','মতো','যাতে','পারি','পারব','হয়','হলে','থেকে','দিয়ে','নিয়ে','কাছে','উপর','মধ্যে','জন্যে','অনুযায়ী','একটা','একটি']);
    const tokens = query.split(' ').filter(t => t && !stop.has(t));

    const hasAny = (...words) => words.some(w => query.includes(norm(w)));
    const replyOnly = (message, choices) => json(res, 200, { query: rawQuery, message, choices: choices || [], suggestions: [] });

    // General conversation
    if (hasAny('আসসালামু আলাইকুম','সালাম','হ্যালো','hello','hi','হাই') && !hasAny('app','অ্যাপ','লাগবে','চাই')) {
      return replyOnly('ওয়ালাইকুম আসসালাম! আমি Mew। কেমন আছেন? কোন ধরনের app লাগবে বলুন, আমি বুঝে সাজেস্ট করব।');
    }
    if (hasAny('ধন্যবাদ','thank','thanks','শুকরিয়া')) {
      return replyOnly('আপনাকেও ধন্যবাদ! আর কোনো app দরকার হলে বলুন।');
    }
    if (hasAny('তুমি কে','তোমার নাম','who are you','your name','mew কে')) {
      return replyOnly('আমি Mew, Danger Zone-এর AI app সহকারী। আপনার দরকার শুনে আমাদের store-এ থাকা app থেকে ঠিকটা খুঁজে দিই।');
    }
    if (hasAny('কী করতে পারো','কি করতে পারো','what can you do','help','সাহায্য')) {
      return replyOnly('আমি আপনার দরকার বুঝে Danger Zone store-এর app সাজেস্ট করতে পারি। যেমন অফলাইন AI, পাসওয়ার্ড, খরচের হিসাব, PDF পড়া, ভিডিও কল—কোনটা লাগবে বলুন।');
    }
    if (hasAny('কেমন আছো','how are you')) {
      return replyOnly('আমি ভালো আছি, ধন্যবাদ! আপনি কেমন আছেন? কোনো app লাগলে বলুন।');
    }

    // Named apps that are not in this store
    const unavailableApps = ['whatsapp','telegram','imo','facebook','ফেসবুক','instagram','ইনস্টাগ্রাম','tiktok','টিকটক','youtube','ইউটিউব','google chrome','chrome browser','gmail','google drive','google photos','google maps','spotify','netflix','amazon','snapchat','twitter','linkedin','pinterest','reddit','discord','zoom','microsoft teams','outlook','pubg','free fire','canva','picsart','adobe','photoshop','lightroom','inshot','kinemaster','alight motion'];
    // Only say "not available" when the visitor is asking for that named app itself.
    // If they mention Facebook/YouTube/etc. as context for another need
    // (e.g. "আমার Facebook, YouTube সব আইডির পাসওয়ার্ড এক জায়গায় রাখব"),
    // understand the need and suggest a store app instead.
    const needWords = ['পাসওয়ার্ড','password','রাখব','রাখতে','রাখা','ভুলে','হিসাব','খরচ','বাজেট','নোট','ছবি','ভিডিও এডিট','অনুবাদ','বই','pdf','পিডিএফ','গান','ম্যাপ','আবহাওয়া','ব্রাউজার','vpn','ভিপিএন','ফাইল','কীবোর্ড','অভিধান','বাজার','স্বাস্থ্য','ব্যায়াম','অভ্যাস','সাজেস্ট','suggest','কাজের জন্য','জন্য একটা','এক জায়গায়','নিরাপদে','সুরক্ষিত'];
    const hasNeed = needWords.some(w => query.includes(norm(w)));
    const namedHit = unavailableApps.find(name => query.includes(norm(name)));
    if (namedHit && !hasNeed) {
      return replyOnly('দুঃখিত, এই appটি আমাদের store-এ এখন available নেই। একই ধরনের অন্য app লাগলে কী কাজের জন্য লাগবে বলুন, আমি store থেকে সাজেস্ট করব।');
    }

    // Clarifying questions: understand the exact type before suggesting.
    if (hasAny('পাসওয়ার্ড','password') && !hasAny('vault','ভল্ট','ম্যানেজার','manager','জমা','রাখা','রাখতে','রাখব','এক জায়গায়','ভুলে যাই','ভুলে যাচ্ছি','authenticator','otp','2fa','two factor','টু ফ্যাক্টর','কোড')) {
      return replyOnly('কী ধরনের পাসওয়ার্ড app চান?', [
        { label:'পাসওয়ার্ড জমা রাখার vault', query:'পাসওয়ার্ড জমা রাখার vault manager app লাগবে' },
        { label:'Two-factor authentication কোড', query:'two factor authentication otp authenticator app লাগবে' },
      ]);
    }
    if (hasAny('ছবি','photo','image') && !hasAny('বানানো','বানাতে','তৈরি','generate','এডিট','edit','গ্যালারি','gallery','ক্যামেরা','camera','ai','এআই')) {
      return replyOnly('ছবির কোন কাজের জন্য app চান?', [
        { label:'AI দিয়ে ছবি বানানো', query:'অফলাইনে AI ছবি বানানোর app লাগবে' },
        { label:'ছবি এডিট করা', query:'ছবি এডিট করার photo editor app লাগবে' },
        { label:'ছবি দেখা/গ্যালারি', query:'ছবি দেখার gallery app লাগবে' },
        { label:'ক্যামেরা', query:'ভালো camera app লাগবে' },
      ]);
    }
    if (hasAny('ভিডিও','video') && !hasAny('এডিট','edit','দেখা','player','কল','call','বানানো','youtube','ইউটিউব','মুভি','movie','টাইমল্যাপস','timelapse','রেকর্ড','record','তোলা','তুলতে','ক্যামেরা')) {
      return replyOnly('ভিডিওর কোন কাজের জন্য app চান?', [
        { label:'ভিডিও এডিট', query:'ভিডিও এডিট করার app লাগবে' },
        { label:'ভিডিও দেখা', query:'ভিডিও দেখার video player app লাগবে' },
        { label:'ভিডিও কল', query:'ভিডিও কল করার app লাগবে' },
      ]);
    }
    if ((hasAny('ai','এআই')) && !hasAny('ছবি','image','চ্যাট','chat','অনুবাদ','translate','ভয়েস','voice','লেখা','অফলাইন','offline')) {
      return replyOnly('কোন ধরনের AI app চান?', [
        { label:'AI চ্যাট', query:'অফলাইন AI চ্যাট app লাগবে' },
        { label:'AI ছবি বানানো', query:'অফলাইনে AI ছবি বানানোর app লাগবে' },
        { label:'AI অনুবাদ', query:'AI অনুবাদ translate app লাগবে' },
      ]);
    }
    if (hasAny('গান','music','মিউজিক','অডিও','audio') && !hasAny('podcast','পডকাস্ট','audiobook','অডিওবুক','player','শোনা')) {
      return replyOnly('কী শুনতে চান?', [
        { label:'গান শোনা', query:'গান শোনার music player app লাগবে' },
        { label:'Podcast', query:'podcast শোনার app লাগবে' },
        { label:'Audiobook', query:'audiobook শোনার app লাগবে' },
      ]);
    }
    if (hasAny('নোট','note') && !hasAny('todo','task','তালিকা','অফলাইন','sync','সিঙ্ক','লেখা','লিখতে','লেখার')) {
      return replyOnly('নোটের জন্য কী বেশি দরকার?', [
        { label:'সাধারণ নোট লেখা', query:'নোট লেখার note app লাগবে' },
        { label:'কাজের তালিকা/To-do', query:'কাজের তালিকা todo task app লাগবে' },
      ]);
    }

    // Bangla/English need -> catalog keywords + preferred sections.
    const intents = [
      { keys:['অফলাইন','offline','ইন্টারনেট ছাড়া','no internet','without internet','লোকাল','local'], words:['অফলাইন','ইন্টারনেট ছাড়া','লোকাল','local','offline','ডিভাইসেই','ফোনেই'], sections:[] },
      { keys:['ছবি বানানো','ছবি বানাতে','image generate','generate image','ai ছবি','ছবি তৈরি','drawing','আঁকা'], words:['ছবি তৈরি','ছবি বানানো','image','stable diffusion','প্রম্পট','আঁকা','drawing'], sections:['AI Tools','Photo Editing'] },
      { keys:['ai','এআই','কৃত্রিম বুদ্ধিমত্তা','chatbot','চ্যাটবট','মডেল'], words:['ai','এআই','মডেল','chatbot','চ্যাটবট','llm'], sections:['AI Tools'] },
      { keys:['ছবি','ফটো','photo','image','picture','gallery','গ্যালারি','ক্যামেরা','camera'], words:['ছবি','ফটো','photo','image','gallery','গ্যালারি','ক্যামেরা','camera'], sections:['Photo Editing'] },
      { keys:['ভিডিও এডিট','video edit','ভিডিও বানানো','reels','রিলস'], words:['ভিডিও এডিট','video editor','ভিডিও বানানো','reels'], sections:['Video Editing'] },
      { keys:['ভিডিও দেখা','video player','মুভি','movie','youtube','ইউটিউব'], words:['ভিডিও','video','player','মুভি','youtube'], sections:['Video Player'] },
      { keys:['গান','music','মিউজিক','podcast','পডকাস্ট','audiobook','অডিওবুক'], words:['গান','music','মিউজিক','podcast','পডকাস্ট','audiobook','অডিও'], sections:['Music & Podcast'] },
      { keys:['ভিডিও কল','video call','ভয়েস কল','voice call'], words:['ভিডিও কল','video call','ভয়েস কল','voice call','কল'], sections:['Messaging'], slugs:{'imo':35,'whatsapp-messenger':30,'viber':25,'telegram':20,'signal':15} },
      { keys:['চ্যাট','chat','মেসেজ','message','কল','call','messenger'], words:['চ্যাট','chat','মেসেজ','message','কল','call','messaging'], sections:['Messaging'] },
      { keys:['ব্রাউজার','browser','ওয়েব','website','ইন্টারনেট চালানো'], words:['ব্রাউজার','browser','ওয়েব','web'], sections:['Browser'] },
      { keys:['vpn','ভিপিএন','ip বদল','আইপি'], words:['vpn','ভিপিএন','ip'], sections:['VPN'] },
      { keys:['পাসওয়ার্ড রাখা','পাসওয়ার্ড রাখব','পাসওয়ার্ড নিরাপদে','password manager','পাসওয়ার্ড ম্যানেজার','vault','ভল্ট','পাসওয়ার্ড জমা','পাসওয়ার্ড এক জায়গায়','সকল আইডির পাসওয়ার্ড','সব পাসওয়ার্ড','পাসওয়ার্ড ভুলে','আইডির পাসওয়ার্ড','পাসওয়ার্ড এক'], words:['পাসওয়ার্ড ম্যানেজার','password manager','পাসওয়ার্ড রাখা','vault'], sections:['Tools'], slugs:{'bitwarden':1000,'keepassdx':990,'aegis-authenticator':980,'ente-auth':970} },
      { keys:['otp','2fa','authenticator','লগইন কোড','two factor','টু ফ্যাক্টর'], words:['otp','authenticator','2fa','two factor'], sections:['Tools'], slugs:{'aegis-authenticator':1000,'ente-auth':990} },
      { keys:['নোট','note','লেখালেখি','todo','কাজের তালিকা','task'], words:['নোট','note','লেখা','todo','task','তালিকা'], sections:['Productivity'] },
      { keys:['pdf','পিডিএফ','বই','book','ebook','পড়া','reader'], words:['pdf','পিডিএফ','বই','book','ebook','reader','পড়া'], sections:['Productivity','Education'] },
      { keys:['অফিস','office','word','excel','powerpoint','ডকুমেন্ট','document'], words:['অফিস','office','word','excel','powerpoint','document','ডকুমেন্ট'], sections:['Productivity'] },
      { keys:['ইমেইল','email','mail','মেইল'], words:['ইমেইল','email','mail','মেইল'], sections:['Productivity','Messaging'] },
      { keys:['আবহাওয়া','weather','বৃষ্টি','rain','তাপমাত্রা'], words:['আবহাওয়া','weather','বৃষ্টি','rain','forecast'], sections:['Travel & Weather'] },
      { keys:['ম্যাপ','map','রাস্তা','navigation','ভ্রমণ','travel','লোকেশন','location'], words:['ম্যাপ','map','রাস্তা','navigation','ভ্রমণ','travel','location'], sections:['Travel & Weather','Tools'] },
      { keys:['খরচ','expense','বাজেট','budget','টাকা হিসাব','money'], words:['খরচ','expense','বাজেট','budget','টাকা','money'], sections:['Finance & Shopping'] },
      { keys:['বাজার','grocery','shopping','কেনাকাটা','রেসিপি','recipe'], words:['বাজার','grocery','shopping','কেনাকাটা','রেসিপি','recipe'], sections:['Finance & Shopping'] },
      { keys:['স্বাস্থ্য','health','ফিটনেস','fitness','ব্যায়াম','workout','হাঁটা','step'], words:['স্বাস্থ্য','health','fitness','ব্যায়াম','workout','হাঁটা','step'], sections:['Health & Daily Life'] },
      { keys:['অভ্যাস','habit','routine','রুটিন'], words:['অভ্যাস','habit','routine','রুটিন'], sections:['Health & Daily Life','Productivity'] },
      { keys:['অনুবাদ','translate','translation','ভাষা'], words:['অনুবাদ','translate','translation','ভাষা'], sections:['AI Tools','Education','Tools'] },
      { keys:['অভিধান','dictionary','শব্দের অর্থ','word meaning'], words:['অভিধান','dictionary','শব্দ','অর্থ'], sections:['Education'] },
      { keys:['শেখা','learn','education','পড়াশোনা','study','স্কুল','বাচ্চাদের','kids'], words:['শেখা','learn','education','পড়াশোনা','study','বাচ্চা','kids'], sections:['Education'] },
      { keys:['ফাইল','file','folder','ফোল্ডার','zip','archive'], words:['ফাইল','file','folder','ফোল্ডার','zip','archive'], sections:['Productivity','Tools'] },
      { keys:['qr','কিউআর','barcode','বারকোড','scan','স্ক্যান'], words:['qr','কিউআর','barcode','বারকোড','scan','স্ক্যান'], sections:['Tools','Finance & Shopping'] },
      { keys:['কীবোর্ড','keyboard','টাইপিং','typing'], words:['কীবোর্ড','keyboard','টাইপিং','typing'], sections:['Tools'] },
      { keys:['প্রাইভেসি','privacy','গোপনীয়তা','নিরাপত্তা','security','tracker','ট্র্যাকার'], words:['প্রাইভেসি','privacy','গোপনীয়তা','নিরাপত্তা','security','tracker','ট্র্যাকার'], sections:['Browser','Messaging','VPN','Tools'] },
      { keys:['ফ্রি','free','বিনামূল্যে','টাকা ছাড়া'], words:['ফ্রি','free','বিনামূল্যে','ওপেন-সোর্স','open-source'], sections:[] },
      { keys:['অ্যাকাউন্ট ছাড়া','no account','without account','লগইন ছাড়া'], words:['অ্যাকাউন্ট ছাড়া','লগইন ছাড়া','no account'], sections:[] },
      { keys:['কুরআন','quran','হাদিস'], words:['কুরআন','quran','হাদিস','তিলাওয়াত'], sections:['Education'], slugs:{'quran-for-android':1000} },
      { keys:['স্ক্রিন রেকর্ড','screen record','স্ক্রিন ভিডিও'], words:['স্ক্রিন রেকর্ড','screen record','রেকর্ডিং'], sections:['Video Editing','Tools'], slugs:{'recordyou':1000} },
      { keys:['টাইমল্যাপস','timelapse'], words:['টাইমল্যাপস','timelapse'], sections:['Video Editing'], slugs:{'longlapse':1000} },
      { keys:['ফাইল পাঠানো','ফাইল পাঠাতে','file share','শেয়ার করা','পাঠানোর'], words:['ফাইল পাঠানো','শেয়ার','share','স্থানান্তর'], sections:['Tools'], slugs:{'localsend':1000} },
      { keys:['অ্যালার্ম','alarm','ঘড়ি','timer','টাইমার'], words:['অ্যালার্ম','alarm','ঘড়ি','টাইমার'], sections:['Productivity','Tools'], slugs:{'fossify-clock':150} },
      { keys:['নামাজ','prayer','আজান','কিবলা','qibla','রোজা'], words:['নামাজ','prayer','আজান','কিবলা','qibla'], sections:['Health & Daily Life','Education'], slugs:{'athan':1000} },
      { keys:['মুদ্রা','currency','ডলার','dollar','converter','কনভার্টার','unit'], words:['মুদ্রা','currency','converter','কনভার্টার','unit'], sections:['Travel & Weather','Finance & Shopping'] },
    ];

    const weighted = new Map();
    const preferredSections = new Map();
    const slugBoosts = new Map();
    const addWord = (w, weight) => {
      const key = norm(w);
      if (!key || stop.has(key)) return;
      weighted.set(key, Math.max(weighted.get(key) || 0, weight));
    };
    tokens.forEach(t => addWord(t, 3));
    for (const intent of intents) {
      const hit = intent.keys.some(k => query.includes(norm(k)));
      if (!hit) continue;
      intent.words.forEach(w => addWord(w, 5));
      intent.sections.forEach(s => preferredSections.set(s, (preferredSections.get(s) || 0) + 8));
      Object.entries(intent.slugs || {}).forEach(([slug, boost]) => slugBoosts.set(slug, Math.max(slugBoosts.get(slug) || 0, boost)));
    }

    const rows = await db.all(`
      SELECT a.*, s.name as section_name
      FROM apps a LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.visible = 1 AND (a.section_id IS NULL OR s.visible = 1)
    `);

    // Feature-aware scoring over all 500 apps: rare feature words count far
    // more than common words (IDF), and matches inside the 'মূল ফিচার:'
    // paragraph count double, so Mew recognises each app by what it does.
    const normRows = rows.map(a => {
      const paras = String(a.description || '').split(/\n\s*\n/);
      const featurePara = paras.find(x => x.includes('মূল ফিচার')) || '';
      return { a, name: norm(a.name), section: String(a.section_name || ''), desc: norm(a.description), feature: norm(featurePara), first: norm(paras[0] || '') };
    });
    const idf = new Map();
    for (const word of weighted.keys()) {
      let df = 0;
      for (const r of normRows) if (r.desc.includes(word) || r.name.includes(word)) df++;
      idf.set(word, Math.log(1 + normRows.length / (1 + df)));
    }
    const scored = normRows.map(({ a, name, section, desc, feature, first }) => {
      let score = (preferredSections.get(section) || 0) + (slugBoosts.get(a.slug) || 0);
      const reasons = [];
      if (name && query.includes(name)) { score += 200; reasons.push('নাম মিলেছে'); }
      for (const [word, weight] of weighted.entries()) {
        const w = weight * (idf.get(word) || 1);
        if (name.includes(word)) { score += w * 6; }
        else if (norm(section).includes(word)) { score += w * 2; }
        else if (desc.includes(word)) {
          const count = Math.min(3, desc.split(word).length - 1);
          score += w * count;
          if (feature.includes(word)) score += w * 2;
          if (first.includes(word)) score += w * 1.5;
        }
      }
      if (preferredSections.has(section)) reasons.push(section + ' বিভাগের app');
      if (query.includes('অফলাইন') || query.includes('offline')) {
        if (/অফলাইন|ইন্টারনেট ছাড়া|লোকাল|ফোনেই|ডিভাইসেই/.test(String(a.description || ''))) reasons.push('অফলাইন/ফোনে চলার সুবিধা আছে');
      }
      const firstPara = String(a.description || '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
      const summary = firstPara.length > 240 ? firstPara.slice(0, 237).trim() + '…' : firstPara;
      return { app: publicAppRow(a), score, reasons: [...new Set(reasons)].slice(0, 3), summary };
    }).filter(x => x.score >= 10)
      .sort((x, y) => y.score - x.score || (y.app.download_count || 0) - (x.app.download_count || 0))
      .slice(0, 3);

    // Confidence gate: never guess. If Mew is not sure what the visitor
    // needs, ask again politely instead of suggesting wrong apps.
    const topScore = scored.length ? scored[0].score : 0;
    const confident = slugBoosts.size > 0 || preferredSections.size > 0 || (scored.length && scored[0].reasons.includes('নাম মিলেছে'));
    if (!scored.length || !confident) {
      return replyOnly('দুঃখিত, আপনার কথাটা আমি ঠিক বুঝতে পারছি না। দয়া করে আবার একটু বলুন — কোন কাজের জন্য app লাগবে? যেমন: পাসওয়ার্ড রাখা, ছবি এডিট, খরচের হিসাব, ভিডিও দেখা, গান শোনা। তাহলে আমি নিশ্চিত হয়ে ঠিক appটাই সাজেস্ট করব।', [
        { label:'পাসওয়ার্ড রাখার app', query:'পাসওয়ার্ড জমা রাখার vault manager app লাগবে' },
        { label:'ছবি এডিটের app', query:'ছবি এডিট করার photo editor app লাগবে' },
        { label:'খরচের হিসাবের app', query:'খরচ আর বাজেট হিসাবের app লাগবে' },
        { label:'ভিডিও দেখার app', query:'ভিডিও দেখার video player app লাগবে' },
      ]);
    }

    let needMessage = 'আপনার দরকার অনুযায়ী আমাদের store থেকে এই appগুলো সবচেয়ে ভালো মিলেছে:';
    if (hasAny('পাসওয়ার্ড','password') && hasAny('রাখব','রাখতে','রাখা','এক জায়গায়','ভুলে','জমা','vault','ম্যানেজার')) {
      needMessage = 'বুঝেছি — আপনার প্রয়োজন হলো সব আইডির পাসওয়ার্ড এক জায়গায় সুরক্ষিতভাবে রাখা, যাতে ভুলে গেলেও বারবার নতুন পাসওয়ার্ড বদলানোর ঝামেলা না হয়। আপনার জন্য এই appগুলো সাজেস্ট করছি, এখানে সকল পাসওয়ার্ড নিরাপদে রাখতে পারবেন:';
    } else if (hasAny('খরচ','বাজেট','expense','budget')) {
      needMessage = 'বুঝেছি — আপনার প্রয়োজন হলো খরচ আর বাজেটের হিসাব সহজে রাখা। আপনার জন্য এই appগুলো সাজেস্ট করছি:';
    } else if (hasAny('ছবি বানানো','ছবি বানাতে','ai ছবি')) {
      needMessage = 'বুঝেছি — আপনার প্রয়োজন হলো AI দিয়ে ছবি বানানো। আপনার জন্য এই appগুলো সাজেস্ট করছি:';
    }
    return json(res, 200, {
      query: rawQuery,
      message: scored.length
        ? needMessage
        : 'দুঃখিত, এই appটি আমাদের store-এ এখন available নেই। একই ধরনের অন্য app লাগলে কী কাজের জন্য লাগবে বলুন, আমি store থেকে সাজেস্ট করব।',
      suggestions: scored,
    });
  }

  // Public: app detail
  if (method === 'GET' && p.startsWith('/api/public/apps/')) {
    const slug = decodeURIComponent(p.split('/').pop());
    const a = await db.get(`
      SELECT a.*, s.name as section_name
      FROM apps a LEFT JOIN sections s ON s.id = a.section_id
      WHERE a.slug = ? AND a.visible = 1
    `, [slug]);
    if (!a) return notFound(res);
    return json(res, 200, { app: publicAppRow(a) });
  }

  // Public: download (increments count)
  if (method === 'GET' && p.startsWith('/api/download/')) {
    const slug = decodeURIComponent(p.replace(/\/+$/, '').split('/').pop()).trim();
    const a = await db.get(`SELECT id, apk_file, name, visible FROM apps WHERE slug = ?`, [slug]);
    if (a) a.apk_file = String(a.apk_file || '').trim();
    if (!a || Number(a.visible) !== 1 || !a.apk_file) return json(res, 404, { error: 'Not found', reason: !a ? 'no_app' : (Number(a.visible) !== 1 ? 'hidden' : 'no_apk') });
    await db.run(`UPDATE apps SET download_count = download_count + 1 WHERE id = ?`, [a.id]);
    // বাইরের link হলে সেখানে পাঠিয়ে দাও (বড় APK-র জন্য)
    if (/^https?:\/\//i.test(a.apk_file)) {
      // Google Drive share link হলে সরাসরি download link-এ বদলে দাও (মাঝে কোনো page নয়)
      const drive = a.apk_file.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=)([A-Za-z0-9_-]+)/);
      const target = drive ? `https://drive.google.com/uc?export=download&id=${drive[1]}` : a.apk_file;
      res.writeHead(302, { Location: target, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    const row = await db.get('SELECT data FROM files WHERE path = ?', [a.apk_file]);
    if (row) {
      const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': buf.length,
        'Content-Disposition': `attachment; filename="${path.basename(a.apk_file)}"`,
        'Cache-Control': 'no-store'
      });
      res.end(buf);
      return;
    }
    // পুরনো disk file (local)
    const rel = a.apk_file.replace(/^\/uploads\//, '');
    const filePath = path.join(UPLOADS, path.normalize(rel));
    if (!filePath.startsWith(UPLOADS) || !fs.existsSync(filePath)) return notFound(res);
    const st = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': st.size,
      'Content-Disposition': `attachment; filename="${path.basename(filePath)}"`,
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // ---- Admin auth ----
  if (method === 'POST' && p === '/api/admin/login') {
    const body = await readJson(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const deviceId = getDeviceId(req, body.device_id);
    if (!username || !password) return badRequest(res, 'Username and password are required');

    const ban = await isBanned(ip, deviceId);
    if (ban) {
      return forbidden(res, 'This device/IP is permanently banned due to too many failed login attempts.');
    }

    const admin = await db.get('SELECT * FROM admins WHERE username = ?', [username]);
    if (!admin || !verifyPassword(password, admin.password_hash)) {
      const attempts = await recordFailedAttempt(ip, deviceId);
      const left = Math.max(0, MAX_LOGIN_ATTEMPTS - attempts);
      if (attempts >= MAX_LOGIN_ATTEMPTS) {
        return forbidden(res, 'Too many failed attempts. This device/IP is now permanently banned.');
      }
      return json(res, 401, { error: `Invalid credentials. Attempts left: ${left}` });
    }

    await clearAttempts(ip, deviceId);
    const sid = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await db.run('INSERT INTO sessions (id, admin_id, expires_at, created_at) VALUES (?, ?, ?, ?)', [sid, admin.id, expiresAt, nowIso()]);
    const cookie = `sid=${encodeURIComponent(sid)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS/1000)}`;
    res.setHeader('Set-Cookie', cookie);
    return json(res, 200, { ok: true, username: admin.username });
  }

  if (method === 'POST' && p === '/api/admin/logout') {
    const cookies = parseCookies(req);
    if (cookies.sid) await db.run('DELETE FROM sessions WHERE id = ?', [cookies.sid]);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }

  if (method === 'GET' && p === '/api/admin/me') {
    const s = await getSession(req);
    if (!s) return json(res, 200, { authenticated: false });
    return json(res, 200, { authenticated: true, username: s.username });
  }

  // ---- Admin: stats ----
  if (method === 'GET' && p === '/api/admin/stats') {
    const s = await requireAdmin(req, res); if (!s) return;
    const totalApps = (await db.get('SELECT COUNT(*) as c FROM apps')).c;
    const totalDownloads = (await db.get('SELECT COALESCE(SUM(download_count),0) as c FROM apps')).c;
    const totalSections = (await db.get('SELECT COUNT(*) as c FROM sections')).c;
    const recent = await db.all(`SELECT name, slug, download_count, created_at FROM apps ORDER BY created_at DESC LIMIT 5`);
    let visitorsToday = 0, visitorsWeek = 0, visitorsTotal = 0, viewsToday = 0;
    try {
      visitorsToday = (await db.get('SELECT COUNT(*) as c FROM visits WHERE day = ?', [dhakaDay(0)])).c;
      viewsToday = (await db.get('SELECT COALESCE(SUM(views),0) as c FROM visits WHERE day = ?', [dhakaDay(0)])).c;
      visitorsWeek = (await db.get('SELECT COUNT(*) as c FROM visits WHERE day >= ?', [dhakaDay(-6)])).c;
      visitorsTotal = (await db.get('SELECT COUNT(*) as c FROM visits')).c;
    } catch (e) {}
    return json(res, 200, { totalApps, totalDownloads, totalSections, recent, visitorsToday, viewsToday, visitorsWeek, visitorsTotal });
  }

  // ---- Admin: sections ----
  if (p === '/api/admin/sections' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    const rows = await db.all(`
      SELECT sec.id, sec.name, sec.sort_order, sec.visible, sec.created_at,
        COUNT(a.id) as app_count
      FROM sections sec LEFT JOIN apps a ON a.section_id = sec.id
      GROUP BY sec.id, sec.name, sec.sort_order, sec.visible, sec.created_at
      ORDER BY sec.sort_order ASC, sec.id ASC
    `);
    return json(res, 200, { sections: rows });
  }
  if (p === '/api/admin/sections' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const body = await readJson(req);
    const name = String(body.name || '').trim(); // empty allowed when "Not needed"
    const sort = Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : 0;
    const visible = body.visible ? 1 : 0;
    const info = await db.run('INSERT INTO sections (name, sort_order, visible, created_at) VALUES (?, ?, ?, ?)', [name, sort, visible, nowIso()]);
    return json(res, 200, { ok: true, id: info.lastInsertRowid });
  }
  if (p.startsWith('/api/admin/sections/') && method === 'PUT') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const body = await readJson(req);
    const existing = await db.get('SELECT * FROM sections WHERE id = ?', [id]);
    if (!existing) return notFound(res);
    const name = body.name !== undefined ? String(body.name).trim() : existing.name; // empty allowed
    const sort = body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order;
    const visible = body.visible !== undefined ? (body.visible ? 1 : 0) : existing.visible;
    await db.run('UPDATE sections SET name=?, sort_order=?, visible=? WHERE id=?', [name, sort, visible, id]);
    return json(res, 200, { ok: true });
  }
  if (p.startsWith('/api/admin/sections/') && method === 'DELETE') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    await db.run('DELETE FROM sections WHERE id = ?', [id]);
    return json(res, 200, { ok: true });
  }

  // ---- Admin: apps ----
  if (p === '/api/admin/apps' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    const rows = await db.all(`
      SELECT a.*, sec.name as section_name
      FROM apps a LEFT JOIN sections sec ON sec.id = a.section_id
      ORDER BY a.created_at DESC, a.id DESC
    `);
    return json(res, 200, { apps: rows });
  }

  async function resolveSectionId(fields) {
    // Prefer explicit section_name text (new UX). Empty means no section.
    if (fields.section_name !== undefined) {
      const n = String(fields.section_name || '').trim();
      if (!n) return null;
      const existing = await db.get('SELECT id FROM sections WHERE LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1', [n]);
      if (existing) return existing.id;
      const max = (await db.get('SELECT COALESCE(MAX(sort_order),0) as m FROM sections')).m || 0;
      const info = await db.run('INSERT INTO sections (name, sort_order, visible, created_at) VALUES (?, ?, 1, ?)', [n, Number(max) + 1, nowIso()]);
      return Number(info.lastInsertRowid);
    }
    // Backward compat
    if (fields.section_id !== undefined && fields.section_id !== '') return Number(fields.section_id);
    if (fields.section_id === '') return null;
    return undefined;
  }

  if (p === '/api/admin/apps' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const buf = await readBody(req, MAX_UPLOAD);
    const { fields, files } = parseMultipart(req, buf);
    const name = String(fields.name || '').trim();
    if (!name) return badRequest(res, 'Name is required');
    const resolved = await resolveSectionId(fields);
    const sectionId = resolved === undefined ? null : resolved;
    const description = String(fields.description || '').trim();
    const version = String(fields.version || '').trim();
    const visible = String(fields.visible || '1') === '1' ? 1 : 0;
    const slug = await uniqueSlug(fields.slug || name);

    let iconUrl = '';
    let imageUrl = '';
    let apkUrl = '';
    let sizeMb = String(fields.size_mb || '').trim();

    if (files.icon && files.icon.filename) {
      if (files.icon.data.length > MAX_IMAGE) return badRequest(res, 'Icon too large (max 10MB)');
      iconUrl = await saveUpload(files.icon, 'icons', 'icon');
    }
    if (files.image && files.image.filename) {
      if (files.image.data.length > MAX_IMAGE) return badRequest(res, 'Image too large (max 10MB)');
      imageUrl = await saveUpload(files.image, 'images', 'img');
    }
    if (files.apk && files.apk.filename) {
      const ext = path.extname(files.apk.filename).toLowerCase();
      if (ext !== '.apk') return badRequest(res, 'APK file must have .apk extension');
      apkUrl = await saveUpload(files.apk, 'apks', 'app');
      if (!sizeMb) sizeMb = (files.apk.data.length / (1024 * 1024)).toFixed(2);
    }
    if (!apkUrl && fields.apk_url && /^https?:\/\//i.test(String(fields.apk_url).trim())) apkUrl = String(fields.apk_url).trim();
    if (!sizeMb && apkUrl) sizeMb = '';

    const info = await db.run(`
      INSERT INTO apps (section_id, name, slug, description, icon_file, image_file, apk_file, version, size_mb, visible, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [sectionId || null, name, slug, description, iconUrl, imageUrl, apkUrl, version, sizeMb, visible, nowIso(), nowIso()]);
    return json(res, 200, { ok: true, id: info.lastInsertRowid, slug });
  }

  // update app (multipart)
  if (p.startsWith('/api/admin/apps/') && method === 'PUT') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const existing = await db.get('SELECT * FROM apps WHERE id = ?', [id]);
    if (!existing) return notFound(res);
    const buf = await readBody(req, MAX_UPLOAD);
    const { fields, files } = parseMultipart(req, buf);
    const name = String(fields.name ?? existing.name).trim();
    if (!name) return badRequest(res, 'Name is required');
    const resolved = await resolveSectionId(fields);
    const sectionId = resolved === undefined ? existing.section_id : resolved;
    const description = String(fields.description ?? existing.description).trim();
    const version = String(fields.version ?? existing.version).trim();
    const visible = fields.visible !== undefined ? (String(fields.visible) === '1' ? 1 : 0) : existing.visible;
    const slug = (fields.slug && String(fields.slug).trim()) ? await uniqueSlug(fields.slug, id) : (name !== existing.name ? await uniqueSlug(name, id) : existing.slug);

    let iconUrl = existing.icon_file;
    let imageUrl = existing.image_file;
    let apkUrl = existing.apk_file;
    let sizeMb = String(fields.size_mb ?? existing.size_mb).trim();

    if (files.icon && files.icon.filename) {
      if (files.icon.data.length > MAX_IMAGE) return badRequest(res, 'Icon too large');
      const newUrl = await saveUpload(files.icon, 'icons', 'icon');
      await removeUploadFile(iconUrl);
      iconUrl = newUrl;
    }
    if (files.image && files.image.filename) {
      if (files.image.data.length > MAX_IMAGE) return badRequest(res, 'Image too large');
      const newUrl = await saveUpload(files.image, 'images', 'img');
      await removeUploadFile(imageUrl);
      imageUrl = newUrl;
    }
    if (files.apk && files.apk.filename) {
      const ext = path.extname(files.apk.filename).toLowerCase();
      if (ext !== '.apk') return badRequest(res, 'APK file must have .apk extension');
      const newUrl = await saveUpload(files.apk, 'apks', 'app');
      await removeUploadFile(apkUrl);
      apkUrl = newUrl;
      if (!fields.size_mb) sizeMb = (files.apk.data.length / (1024 * 1024)).toFixed(2);
    }
    if (!(files.apk && files.apk.filename) && fields.apk_url && /^https?:\/\//i.test(String(fields.apk_url).trim())) {
      apkUrl = String(fields.apk_url).trim();
    }
    // explicit remove flags
    if (fields.remove_icon === '1') { await removeUploadFile(iconUrl); iconUrl = ''; }
    if (fields.remove_image === '1') { await removeUploadFile(imageUrl); imageUrl = ''; }

    await db.run(`
      UPDATE apps SET section_id=?, name=?, slug=?, description=?, icon_file=?, image_file=?, apk_file=?, version=?, size_mb=?, visible=?, updated_at=?
      WHERE id=?
    `, [sectionId || null, name, slug, description, iconUrl, imageUrl, apkUrl, version, sizeMb, visible, nowIso(), id]);
    return json(res, 200, { ok: true, slug });
  }

  if (p.startsWith('/api/admin/apps/') && method === 'DELETE') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const existing = await db.get('SELECT * FROM apps WHERE id = ?', [id]);
    if (!existing) return notFound(res);
    await removeUploadFile(existing.icon_file);
    await removeUploadFile(existing.image_file);
    await removeUploadFile(existing.apk_file);
    await db.run('DELETE FROM apps WHERE id = ?', [id]);
    return json(res, 200, { ok: true });
  }

  // ---- Admin: bans ----
  if (p === '/api/admin/bans' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    const rows = await db.all('SELECT * FROM bans ORDER BY created_at DESC');
    return json(res, 200, { bans: rows });
  }
  if (p.startsWith('/api/admin/bans/') && method === 'DELETE') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const ban = await db.get('SELECT * FROM bans WHERE id = ?', [id]);
    if (ban) {
      await db.run('DELETE FROM bans WHERE id = ?', [id]);
      await db.run('DELETE FROM login_attempts WHERE ip = ? AND device_id = ?', [ban.ip, ban.device_id]);
    }
    return json(res, 200, { ok: true });
  }

  // ---- Admin: notices ----
  if (p === '/api/admin/notices' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    const rows = await db.all('SELECT * FROM notices ORDER BY sort_order ASC, id ASC');
    return json(res, 200, { notices: rows });
  }
  if (p === '/api/admin/notices' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const body = await readJson(req);
    const text = String(body.text || '').trim();
    if (!text) return badRequest(res, 'Notice text is required');
    const sort = Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : 0;
    const visible = body.visible ? 1 : 0;
    const info = await db.run('INSERT INTO notices (text, sort_order, visible, created_at) VALUES (?, ?, ?, ?)', [text, sort, visible, nowIso()]);
    return json(res, 200, { ok: true, id: info.lastInsertRowid });
  }
  if (p.startsWith('/api/admin/notices/') && method === 'PUT') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const body = await readJson(req);
    const existing = await db.get('SELECT * FROM notices WHERE id = ?', [id]);
    if (!existing) return notFound(res);
    const text = body.text !== undefined ? String(body.text).trim() : existing.text;
    if (!text) return badRequest(res, 'Notice text is required');
    const sort = body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order;
    const visible = body.visible !== undefined ? (body.visible ? 1 : 0) : existing.visible;
    await db.run('UPDATE notices SET text=?, sort_order=?, visible=? WHERE id=?', [text, sort, visible, id]);
    return json(res, 200, { ok: true });
  }
  if (p.startsWith('/api/admin/notices/') && method === 'DELETE') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    await db.run('DELETE FROM notices WHERE id = ?', [id]);
    return json(res, 200, { ok: true });
  }


  // ---- Admin: banners (একাধিক, ছবি/video, database-এ স্থায়ী) ----
  if (p === '/api/admin/banners' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    const rows = await db.all('SELECT * FROM banners ORDER BY sort_order ASC, id ASC');
    return json(res, 200, { banners: rows });
  }
  if (p === '/api/admin/banners' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const buf = await readBody(req, MAX_UPLOAD);
    const { fields, files } = parseMultipart(req, buf);
    let type = String(fields.type || 'image').trim() === 'video' ? 'video' : 'image';
    let mediaUrl = String(fields.media_url || '').trim();
    const link = String(fields.link_url || '').trim();
    const sort = Number.isFinite(Number(fields.sort_order)) ? Number(fields.sort_order) : 0;
    const visible = String(fields.visible || '1') === '1' ? 1 : 0;
    if (files.banner && files.banner.filename) {
      const ext = safeExt(files.banner.filename, '');
      const isVideo = ['.mp4', '.webm'].includes(ext);
      if (!isVideo && !['.png','.jpg','.jpeg','.webp','.gif'].includes(ext)) return badRequest(res, 'Banner must be an image or MP4/WebM video');
      if (isVideo && files.banner.data.length > 20 * 1024 * 1024) return badRequest(res, 'Video banner too large (max 20MB). Boro video hole YouTube/link use korun.');
      if (!isVideo && files.banner.data.length > MAX_IMAGE * 2) return badRequest(res, 'Banner image too large (max 20MB)');
      type = isVideo ? 'video' : 'image';
      mediaUrl = await saveUpload(files.banner, 'banners', 'banner');
    }
    if (!mediaUrl) return badRequest(res, 'Banner image/video file ba link din');
    if (mediaUrl && !mediaUrl.startsWith('/uploads/') && !/^https?:\/\//i.test(mediaUrl)) return badRequest(res, 'Media link https:// diye shuru hote hobe');
    const info = await db.run('INSERT INTO banners (type, media_url, link_url, sort_order, visible, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [type, mediaUrl, link, sort, visible, nowIso()]);
    return json(res, 200, { ok: true, id: info.lastInsertRowid });
  }
  if (p.startsWith('/api/admin/banners/') && method === 'DELETE') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const row = await db.get('SELECT * FROM banners WHERE id = ?', [id]);
    if (row) { await removeUploadFile(row.media_url); await db.run('DELETE FROM banners WHERE id = ?', [id]); }
    return json(res, 200, { ok: true });
  }
  if (p.startsWith('/api/admin/banners/') && method === 'PUT') {
    const s = await requireAdmin(req, res); if (!s) return;
    const id = Number(p.split('/').pop());
    const body = await readJson(req);
    const row = await db.get('SELECT * FROM banners WHERE id = ?', [id]);
    if (!row) return notFound(res);
    const visible = body.visible !== undefined ? (body.visible ? 1 : 0) : row.visible;
    const sort = body.sort_order !== undefined ? Number(body.sort_order) : row.sort_order;
    const link = body.link_url !== undefined ? String(body.link_url).trim() : row.link_url;
    await db.run('UPDATE banners SET visible=?, sort_order=?, link_url=? WHERE id=?', [visible, sort, link, id]);
    return json(res, 200, { ok: true });
  }

  // ---- Admin: banner (purono single, compat) ----
  if (p === '/api/admin/banner' && method === 'GET') {
    const s = await requireAdmin(req, res); if (!s) return;
    return json(res, 200, { banner: { image_url: await getSetting('banner_image',''), link_url: await getSetting('banner_link','') } });
  }
  if (p === '/api/admin/banner' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const buf = await readBody(req, MAX_UPLOAD);
    const { fields, files } = parseMultipart(req, buf);
    const link = String(fields.link_url || '').trim();
    if (fields.link_url !== undefined) await setSetting('banner_link', link);
    if (files.banner && files.banner.filename) {
      if (files.banner.data.length > MAX_IMAGE * 2) return badRequest(res, 'Banner image too large (max 20MB)');
      const ext = safeExt(files.banner.filename, '');
      if (!['.png','.jpg','.jpeg','.webp','.gif'].includes(ext)) return badRequest(res, 'Banner must be an image');
      const old = await getSetting('banner_image','');
      const urlPath = await saveUpload(files.banner, 'banners', 'banner');
      if (old) await removeUploadFile(old);
      await setSetting('banner_image', urlPath);
    }
    if (fields.remove_banner === '1') {
      const old = await getSetting('banner_image','');
      if (old) await removeUploadFile(old);
      await setSetting('banner_image','');
    }
    return json(res, 200, { ok: true, banner: { image_url: await getSetting('banner_image',''), link_url: await getSetting('banner_link','') } });
  }

  // ---- Admin: change password ----
  if (p === '/api/admin/password' && method === 'POST') {
    const s = await requireAdmin(req, res); if (!s) return;
    const body = await readJson(req);
    const current = String(body.current_password || '');
    const next = String(body.new_password || '');
    if (next.length < 6) return badRequest(res, 'New password must be at least 6 characters');
    const admin = await db.get('SELECT * FROM admins WHERE id = ?', [s.admin_id]);
    if (!admin || !verifyPassword(current, admin.password_hash)) return badRequest(res, 'Current password is incorrect');
    await db.run('UPDATE admins SET password_hash = ? WHERE id = ?', [hashPassword(next), s.admin_id]);
    return json(res, 200, { ok: true });
  }

  return notFound(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = urlObj.pathname;

    // Canonical host: www -> apex, http -> https (Render proxy)
    const host = String(req.headers.host || '').toLowerCase();
    if (host.startsWith('www.')) {
      res.writeHead(301, { Location: SITE_URL + req.url });
      res.end();
      return;
    }
    if (req.headers['x-forwarded-proto'] === 'http' && !host.startsWith('localhost')) {
      res.writeHead(301, { Location: SITE_URL + req.url });
      res.end();
      return;
    }

    if (p === '/api/health') return json(res, 200, { ok: true, db: db.usePg ? 'postgres' : 'sqlite' });
    if (p === '/robots.txt') return serveRobots(req, res);
    if (p === '/sitemap.xml') return await serveSitemap(req, res);
    if (p === '/llms.txt') return await serveLlms(req, res);

    if (p.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }

    if (req.method === 'GET' && (p === '/' || p.startsWith('/app/'))) recordVisit(req);

    // App detail pretty URL: /app/:slug (server-side SEO meta)
    if (p.startsWith('/app/')) {
      const slug = decodeURIComponent(p.replace(/^\/app\//, '').replace(/\/$/, ''));
      if (slug && !slug.includes('/')) return await serveAppPage(req, res, slug);
      return serveStatic(req, res, '/app.html');
    }

    if (p === '/') return await serveHomePage(req, res);

    if (p.startsWith('/uploads/')) {
      return await serveUpload(req, res, p);
    }

    // static
    return serveStatic(req, res, p);
  } catch (err) {
    if (err && err.message === 'Payload too large') return json(res, 413, { error: 'File too large' });
    if (err && err.message === 'Invalid JSON') return badRequest(res, 'Invalid JSON');
    return serverError(res, err);
  }
});

(async () => {
  await db.initSchema();
  await ensureDefaultAdmin();
  await importApps100Catalog();
  await importNext100Catalog();
  await importApps18Catalog();
  await importBatch5001Catalog();
  await importBatch5002Catalog();
  await importBatch5003Catalog();
  server.listen(PORT, () => {
    console.log(`App download site running at http://localhost:${PORT}`);
    console.log(`Admin panel: http://localhost:${PORT}/admin/`);
  });
})().catch(err => { console.error('Startup failed:', err); process.exit(1); });
