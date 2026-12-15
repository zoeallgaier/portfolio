#!/usr/bin/env node
/* build-clients.mjs — turns the private _clients/ folder into the locked
   /clients/ area of the site.

   The repo is public and the deploy publishes all of it, so _clients/ never
   gets committed (it's gitignored). This script reads it and writes only
   ciphertext into clients/d/: every payload and file is AES-256-GCM encrypted
   with its own random key, and those keys are only reachable through
   clients/gate.json, which unlocks with the studio password (PBKDF2-SHA256,
   600k rounds). The area is studio-only.

   Client-facing pages: client.json "pages" lists folders to publish as a
   locked page of their own, e.g. { "path": "targriv", "from": "Reports/web" }
   → zoeallgaier.com/targriv/. Each has a password of its own (_keys.json
   "pages.<path>"), so a client never holds the studio password; a client's
   second page gets the same password as its first. The folder is bundled
   into one page, sealed into clients/d/, and <path>/ gets only a sign-in
   page and its gate.json.

   Usage:
     node scripts/build-clients.mjs                       build clients/
     node scripts/build-clients.mjs log "Target River" 1h30m "Folder structure" [--project id] [--date YYYY-MM-DD]
     node scripts/build-clients.mjs serve [port]          serve the site locally; the studio's
                                                          time forms save and rebuild
   Durations: 2h, .5h, 30m, 1h30m, 1:30 or a bare number of hours.

   The passwords live in _clients/_keys.json ("studio", "pages.<path>").
   Change one there and rebuild. Delete _clients/.build-cache.json to re-key everything.

   Clients can be added, renamed, archived and deleted from the studio
   (through the gist, or the local server); deleted ones move to
   _clients/_deleted/.

   Inside each client folder:
     client.json   the manifest (contact, billing, projects, links to client reports)
     PM/time.csv   time log: date,hours,project,task,invoice,id
                   (time logged on the live site lands here on the next build)
     Docs/ Reports/ Final/ PM/ Research/   encrypted and listed
     Reports/_archive/   superseded versions, listed under Archive
     a folder holding index.html is bundled into one self-contained page
     a client page with a [data-files] list gets its contract and PDF (see "Page files")
     Project/ is working material: listed and counted, never uploaded */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const { subtle } = globalThis.crypto;
const ROOT  = path.resolve(import.meta.dirname, '..');
const SRC   = path.join(ROOT, '_clients');
const OUT   = path.join(ROOT, 'clients');
const DATA  = path.join(OUT, 'd');
const KEYS  = path.join(SRC, '_keys.json');
const CACHE = path.join(SRC, '.build-cache.json');
const ITERATIONS = 600_000;
const MAX_FILE = 25 * 1024 * 1024;

const FOLDERS  = ['Docs', 'Reports', 'Final', 'PM', 'Research'];
const SECTION  = { Docs: 'docs', Reports: 'reports', Final: 'final', PM: 'notes', Research: 'research' };
const SKIP     = /^(\.|README|time\.csv$|client\.json$|~\$)/i;
const MIME = {
  pdf: 'application/pdf', html: 'text/html', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
  mp4: 'video/mp4', mov: 'video/quicktime', woff2: 'font/woff2', woff: 'font/woff',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
};

const b64   = buf => Buffer.from(buf).toString('base64');
const sha   = data => createHash('sha256').update(data).digest('hex');
const readJSON = (p, fallback) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
const ext   = p => path.extname(p).slice(1).toLowerCase();
const clientDirs = () => fs.readdirSync(SRC, { withFileTypes: true })
  .filter(d => d.isDirectory() && !/^[._]/.test(d.name))
  .map(d => d.name).sort();

/* —— CSV —— */
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(v => v.trim()) && !r[0].startsWith('#'));
}
const csvCell = v => /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;

/* —— Durations: "2h", ".5h", "30m", "1h30m", "1:30", "90 min", "1.5" → hours —— */
function parseDuration(input) {
  const s = String(input ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return NaN;
  let m;
  if ((m = s.match(/^(\d+):([0-5]?\d)$/))) return +m[1] + m[2] / 60;
  if (/^(\d*\.?\d+)$/.test(s)) return parseFloat(s);
  m = s.match(/^(?:(\d*\.?\d+)(?:h|hr|hrs|hour|hours))?(?:(\d*\.?\d+)(?:m|min|mins|minute|minutes))?$/);
  if (!m || (!m[1] && !m[2])) return NaN;
  return (parseFloat(m[1]) || 0) + (parseFloat(m[2]) || 0) / 60;
}
const roundHours = h => Math.round(h * 100) / 100;

/* —— Time log: PM/time.csv ——
   Every row carries an id, so the studio page can edit or delete it from any
   device. Rows added by hand get one on the next build. */
const TIME_COLS = ['date', 'hours', 'project', 'task', 'invoice', 'id'];
const newId = () => randomBytes(9).toString('base64url');

function loadTime(file) {
  if (!fs.existsSync(file)) return { cols: TIME_COLS, rows: [] };
  const [head = [], ...raw] = parseCSV(fs.readFileSync(file, 'utf8'));
  const found = head.map(h => h.trim().toLowerCase());
  const cols = [...TIME_COLS, ...found.filter(c => c && !TIME_COLS.includes(c))];
  const rows = raw.map(r => Object.fromEntries(found.map((c, j) => [c, (r[j] || '').trim()])));
  return { cols, rows };
}
function saveTime(file, { cols, rows }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [cols.join(','), ...rows.map(r => cols.map(c => csvCell(String(r[c] ?? ''))).join(','))].join('\n') + '\n');
}

function readTime(dir, client) {
  const file = path.join(dir, 'PM', 'time.csv');
  if (!fs.existsSync(file)) return [];
  const t = loadTime(file);
  if (t.rows.some(r => !r.id) || !fs.readFileSync(file, 'utf8').split('\n')[0].includes('id')) {
    t.rows.forEach(r => { r.id ||= newId(); });
    saveTime(file, t);
  }
  const out = [];
  t.rows.forEach((e, i) => {
    const hours = parseDuration(e.hours);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || !(hours > 0)) {
      console.warn(`  ! ${client}/PM/time.csv row ${i + 2} skipped (needs a YYYY-MM-DD date and hours)`);
      return;
    }
    out.push({ date: e.date, hours, project: e.project || '', task: e.task || '', invoice: e.invoice || '', id: e.id });
  });
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

const clientDir = client => {
  const dir = clientDirs().find(d => d.toLowerCase() === String(client || '').toLowerCase()
    || readJSON(path.join(SRC, d, 'client.json'), {}).slug === client);
  if (!dir) throw new Error(`No client "${client}". Clients: ${clientDirs().join(', ')}`);
  return dir;
};

// Appends one row to a client's PM/time.csv. Throws with a readable message.
function appendTime({ client, duration, task = '', project, date, id }) {
  const hours = roundHours(parseDuration(duration));
  const dir = clientDir(client);
  if (!(hours > 0)) throw new Error(`"${duration}" isn’t a duration. Try 2h, .5h, 30m, 1h30m or 1:30.`);
  date = date || new Date().toLocaleDateString('en-CA');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date needs to be YYYY-MM-DD.');
  const manifest = readJSON(path.join(SRC, dir, 'client.json'), { projects: [] });
  const ids = (manifest.projects || []).map(p => p.id);
  project = project || ids[0] || '';
  if (project && ids.length && !ids.includes(project)) throw new Error(`No project "${project}". Projects: ${ids.join(', ')}`);
  const file = path.join(SRC, dir, 'PM', 'time.csv');
  const t = loadTime(file);
  t.rows.forEach(r => { r.id ||= newId(); });
  t.rows.push({ date, hours: String(hours), project, task: String(task).trim(), invoice: '', id: id || newId() });
  saveTime(file, t);
  return { dir, hours, project, date };
}

// Changes or deletes the row with id `edit`. Throws with a readable message.
function editTime({ client, edit, deleted, duration, hours, task, date }) {
  const dir = clientDir(client);
  const file = path.join(SRC, dir, 'PM', 'time.csv');
  const t = loadTime(file);
  const row = t.rows.find(r => r.id === edit);
  if (!row) throw new Error(`No time entry ${edit} in ${dir}.`);
  if (deleted) t.rows.splice(t.rows.indexOf(row), 1);
  else {
    const h = roundHours(parseDuration(duration ?? String(hours)));
    if (!(h > 0)) throw new Error(`"${duration ?? hours}" isn’t a duration. Try 2h, .5h, 30m, 1h30m or 1:30.`);
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Date needs to be YYYY-MM-DD.');
    Object.assign(row, { hours: String(h), task: String(task ?? row.task).trim(), date: date || row.date });
  }
  saveTime(file, t);
  return { dir, deleted: !!deleted, date: row.date, hours: row.hours, project: row.project };
}

/* —— Clients added or renamed from the studio ——
   The studio's "New client" field and each client's name in the panel send
   { slug, name }. A slug already in _clients/ renames that client (its
   client.json "name"; the folder and slug stay, so links, notes and time
   keep). A new slug copies _clients/_Client into a folder named for it. */
const TEMPLATE = path.join(SRC, '_Client');
const slugOf = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function upsertClient({ slug, name }) {
  name = String(name || '').trim();
  slug = slugOf(slug || name);
  if (!name || !slug) throw new Error('A client needs a name.');
  const existing = clientDirs().find(d => readJSON(path.join(SRC, d, 'client.json'), {}).slug === slug);
  if (existing) {
    const file = path.join(SRC, existing, 'client.json');
    const m = readJSON(file, {});
    if (m.name === name) return { dir: existing, slug, name, made: false };
    m.name = name;
    fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
    return { dir: existing, slug, name, made: false };
  }
  const folder = name.replace(/[/\\:*?"<>|]/g, '').replace(/^[._\s]+/, '').trim();
  if (!folder) throw new Error(`"${name}" can't be a folder name.`);
  const dest = path.join(SRC, folder);
  if (fs.existsSync(dest)) throw new Error(`_clients/${folder} already exists with another slug.`);
  fs.cpSync(TEMPLATE, dest, { recursive: true, filter: src => path.basename(src) !== '.DS_Store' });
  const file = path.join(dest, 'client.json');
  const m = readJSON(file, {});
  fs.writeFileSync(file, JSON.stringify({ ...m, name, slug }, null, 2) + '\n');
  return { dir: folder, slug, name, made: true };
}

// Contact from the studio: { slug, op: 'contact', contact: { name, email } }.
// Sets those fields in client.json "contact"; an empty one is cleared.
function setContact(e) {
  const dir = clientDirs().find(d => readJSON(path.join(SRC, d, 'client.json'), {}).slug === e.slug);
  if (!dir) throw new Error(`No client "${e.slug}".`);
  const file = path.join(SRC, dir, 'client.json');
  const m = readJSON(file, {});
  m.contact = { ...(m.contact || {}) };
  for (const k of ['name', 'email']) {
    if (!(k in (e.contact || {}))) continue;
    const v = String(e.contact[k] || '').trim();
    if (v) m.contact[k] = v; else delete m.contact[k];
  }
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
  return { dir, slug: e.slug, op: 'contact' };
}

// Status from the studio: { slug, op: 'status', status }. One word in
// client.json "status": lead, active, waiting or done. Active is the
// default, so it's left out of the file.
const STATUSES = ['lead', 'active', 'waiting', 'done'];
function setStatus(e) {
  const dir = clientDirs().find(d => readJSON(path.join(SRC, d, 'client.json'), {}).slug === e.slug);
  if (!dir) throw new Error(`No client "${e.slug}".`);
  if (!STATUSES.includes(e.status)) throw new Error(`Unknown status "${e.status}".`);
  const file = path.join(SRC, dir, 'client.json');
  const m = readJSON(file, {});
  if (e.status === 'active') delete m.status; else m.status = e.status;
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
  return { dir, slug: e.slug, op: 'status' };
}

// Archive, restore or delete: { slug, op }. Archiving sets client.json
// "archived"; the studio lists it under Archive. Deleting moves the folder to
// _clients/_deleted/ (ignored by the build) rather than erasing it.
function clientOp(e) {
  if (e.op === 'contact') return setContact(e);
  if (e.op === 'status') return setStatus(e);
  if (!['archive', 'restore', 'delete'].includes(e.op)) return upsertClient(e);
  const dir = clientDirs().find(d => readJSON(path.join(SRC, d, 'client.json'), {}).slug === e.slug);
  if (!dir) throw new Error(`No client "${e.slug}".`);
  if (e.op === 'delete') {
    const bin = path.join(SRC, '_deleted');
    fs.mkdirSync(bin, { recursive: true });
    let to = path.join(bin, dir);
    if (fs.existsSync(to)) to += ' ' + new Date().toISOString().slice(0, 19).replace(/:/g, '-');
    fs.renameSync(path.join(SRC, dir), to);
    return { dir, slug: e.slug, op: 'delete' };
  }
  const file = path.join(SRC, dir, 'client.json');
  const m = readJSON(file, {});
  if (e.op === 'archive') m.archived = true; else delete m.archived;
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n');
  return { dir, slug: e.slug, op: e.op };
}
const opWord = r => ({ archive: '▣ archived', restore: '↺ restored', delete: '− deleted (in _clients/_deleted)', contact: '~ contact for', status: '~ status for' })[r.op] || (r.made ? '+ new client' : '~ renamed');

function logTime(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) if (args[i].startsWith('--')) { flags[args[i].slice(2)] = args[i + 1]; args.splice(i, 2); i--; }
  const [client, duration, ...task] = args;
  try {
    const r = appendTime({ client, duration, task: task.join(' '), project: flags.project, date: flags.date });
    console.log(`Logged ${r.hours}h to ${r.dir} (${r.project}) on ${r.date}. Run the build to publish it.`);
  } catch (e) {
    console.error(e.message);
    console.error('Usage: node scripts/build-clients.mjs log "<client folder or slug>" <2h|.5h|30m|1h30m> "<task>" [--project id] [--date YYYY-MM-DD]');
    process.exit(1);
  }
}

/* —— Local server: the site, plus a time endpoint the studio pages post to ——
   Bound to 127.0.0.1 only. The live site has no such endpoint, so there the
   studio's time form hands back the matching `log` command instead. */
async function serve(port = 8000) {
  const http = await import('node:http');
  const TYPES = { ...MIME, css: 'text/css', js: 'text/javascript', json: 'application/json', ico: 'image/x-icon',
    webmanifest: 'application/manifest+json', xml: 'application/xml', bin: 'application/octet-stream' };
  let queue = Promise.resolve();
  await build();
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(type === 'application/json' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
    };
    if (url.pathname === '/clients/api/time' || url.pathname === '/clients/api/client') {
      if (req.method !== 'POST') return send(405, { error: 'POST only' });
      const isClient = url.pathname.endsWith('/client');
      // Same-origin only: a page on another site can't log time here.
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return send(403, { error: 'Wrong origin' });
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 1e4) return send(413, { error: 'Too long' }); }
      // Writes and rebuilds run one at a time.
      const job = queue.then(async () => {
        const b = JSON.parse(body || '{}');
        const r = isClient ? clientOp(b) : b.edit ? editTime(b) : appendTime(b);
        await build();
        return r;
      });
      queue = job.catch(() => {});
      try {
        const r = await job;
        console.log(isClient ? `  ${opWord(r)} ${r.dir}` : `  ${r.deleted ? '−' : '+'} ${r.hours}h ${r.dir} (${r.project}) ${r.date}`);
        send(200, r);
      }
      catch (e) { send(400, { error: e.message }); }
      return;
    }
    let file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) return send(403, 'Forbidden', 'text/plain');
    if (/^(_clients|_source|_unused|\.)/.test(path.relative(ROOT, file))) return send(404, 'Not found', 'text/plain'); // never serve the private sources
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      if (fs.existsSync(file + '.html')) file += '.html';
      else return send(404, fs.readFileSync(path.join(ROOT, '404.html')), 'text/html');
    }
    send(200, fs.readFileSync(file), TYPES[ext(file)] || 'application/octet-stream');
  }).listen(port, '127.0.0.1', () => console.log(`\nServing http://localhost:${port}/clients/ (time entries save to _clients/ and rebuild)`));
}

/* —— Web report bundling: one folder with index.html → one self-contained page —— */
function bundleSite(dir) {
  let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const inline = ref => {
    if (/^(data:|https?:|#|\/\/|mailto:)/i.test(ref)) return null;
    const p = path.resolve(dir, decodeURIComponent(ref.split(/[?#]/)[0]));
    if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return null;
    return `data:${MIME[ext(p)] || 'application/octet-stream'};base64,${b64(fs.readFileSync(p))}`;
  };
  html = html.replace(/<link[^>]+rel=["']?preload["']?[^>]*>\s*/gi, '');
  html = html.replace(/\b(src|href|poster)=(["'])([^"']+)\2/gi, (m, a, q, ref) => {
    const d = inline(ref); return d ? `${a}=${q}${d}${q}` : m;
  });
  html = html.replace(/\bsrcset=(["'])([^"']+)\1/gi, (m, q, set) => `srcset=${q}${set.split(',').map(part => {
    const [ref, ...rest] = part.trim().split(/\s+/); const d = inline(ref); return [d || ref, ...rest].join(' ');
  }).join(', ')}${q}`);
  html = html.replace(/url\((["']?)([^"')]+)\1\)/g, (m, q, ref) => { const d = inline(ref); return d ? `url(${d})` : m; });
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1];
  return { buf: Buffer.from(html), title: title ? title.trim() : path.basename(dir) };
}

/* —— Collect a client's files —— */
function collectFiles(dir) {
  const files = [];
  const walk = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      if (SKIP.test(d.name)) continue;
      const a = path.join(abs, d.name), r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (fs.existsSync(path.join(a, 'index.html'))) files.push({ rel: r, abs: a, site: true });
        else walk(a, r);
      } else files.push({ rel: r, abs: a });
    }
  };
  for (const top of FOLDERS) {
    const abs = path.join(dir, top);
    if (fs.existsSync(abs)) walk(abs, top);
  }
  return files.map(f => {
    const segs = f.rel.split('/');
    return {
      ...f,
      section: SECTION[segs[0]],
      archived: segs.some(s => s === '_archive'),
    };
  });
}

function projectStats(dir) {
  const abs = path.join(dir, 'Project');
  if (!fs.existsSync(abs)) return null;
  const stats = { files: 0, bytes: 0, folders: [], top: [] };
  const count = p => {
    let n = 0;
    for (const d of fs.readdirSync(p, { withFileTypes: true })) {
      if (d.name.startsWith('.')) continue;
      const a = path.join(p, d.name);
      if (d.isDirectory()) { n += count(a); continue; }
      n++; stats.files++; stats.bytes += fs.statSync(a).size;
    }
    return n;
  };
  for (const d of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (d.name.startsWith('.') || SKIP.test(d.name)) continue;
    const a = path.join(abs, d.name);
    if (d.isDirectory()) stats.folders.push({ name: d.name, files: count(a) });
    else {
      const size = fs.statSync(a).size;
      stats.files++; stats.bytes += size;
      stats.top.push({ name: d.name, ext: ext(d.name), size });
    }
  }
  return stats;
}

/* —— Encryption —— */
const cache = readJSON(CACHE, { blobs: {}, gate: {} });
const used = new Set();

async function seal(cacheKey, plain) {
  const hash = sha(plain);
  let c = cache.blobs[cacheKey];
  if (!c) c = cache.blobs[cacheKey] = { id: randomBytes(9).toString('base64url'), key: b64(randomBytes(32)) };
  const file = path.join(DATA, `${c.id}.bin`);
  if (c.hash !== hash || !fs.existsSync(file)) {
    const iv = randomBytes(12);
    const key = await subtle.importKey('raw', Buffer.from(c.key, 'base64'), 'AES-GCM', false, ['encrypt']);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
    fs.writeFileSync(file, Buffer.concat([iv, Buffer.from(ct)]));
    c.hash = hash;
  }
  used.add(c.id);
  return { id: c.id, key: c.key };
}

async function passwordKey(password, salt) {
  const base = await subtle.importKey('raw', Buffer.from(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
}

async function writeGate(entries, gateFile = path.join(OUT, 'gate.json'), slot = 'fp') {
  const fp = sha(JSON.stringify(entries));
  if (cache.gate[slot] === fp && fs.existsSync(gateFile)) return false;
  fs.mkdirSync(path.dirname(gateFile), { recursive: true });
  const salt = randomBytes(16);
  const sealed = [];
  for (const { password, payload } of entries) {
    const iv = randomBytes(12);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, await passwordKey(password, salt), Buffer.from(JSON.stringify(payload)));
    sealed.push({ iv: b64(iv), ct: b64(ct) });
  }
  fs.writeFileSync(gateFile, JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: b64(salt), entries: sealed }) + '\n');
  cache.gate[slot] = fp;
  return true;
}

// ai_content_systems_without_slop.md → "AI content systems without slop"
const ACRONYMS = { ai: 'AI', ux: 'UX', ui: 'UI', k12: 'K-12', seo: 'SEO', sow: 'SOW', nda: 'NDA', msa: 'MSA' };
function prettify(file, clientName = '') {
  const base = file.replace(/\.[^.]+$/, '');
  if (!/_/.test(base) || /\s/.test(base)) return base;
  const words = base.split('_').filter(Boolean).map(w => ACRONYMS[w.toLowerCase()] || w);
  words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  let out = words.join(' ');
  // Keep the client's own name in its proper case: "Target River company…"
  if (clientName) out = out.replace(new RegExp(clientName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), clientName);
  return out;
}

function newPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  return Array.from({ length: 4 }, (_, g) => Array.from({ length: 4 }, (_, i) => abc[bytes[g * 4 + i] % abc.length]).join('')).join('-');
}

/* —— Locked client pages ——
   <path>/index.html is a sign-in page and nothing else; /clients/locked.js
   opens gate.json beside it with the page's password and swaps the
   decrypted page in. */
const PAGE_PATH = /^[a-z0-9][a-z0-9-]*$/;
const lockedPageShell = title => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="referrer" content="no-referrer" />
  <meta name="theme-color" content="#e1e1e8" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#0e0e15" media="(prefers-color-scheme: dark)" />
  <link rel="icon" href="/favicon.ico" sizes="48x48" />
  <link rel="icon" href="/icons/favicon.svg" type="image/svg+xml" />
  <title>${title.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</title>
  <link rel="stylesheet" href="/css/base.css" />
  <link rel="stylesheet" href="/css/index.css" />
  <link rel="stylesheet" href="/clients/clients.css" />
</head>
<body>
  <!-- Built by scripts/build-clients.mjs. The page itself is encrypted in
       /clients/d/; this holds only the sign-in. -->
  <main id="main-content" class="cl cl-locked"><div id="cl-app">
    <section class="cl-gate" aria-labelledby="gate-title">
      <h1 id="gate-title" class="cl-title">${title.replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</h1>
      <form id="cl-login" class="cl-form" autocomplete="on">
        <label for="cl-password" class="cl-label">Password</label>
        <div class="cl-form-row">
          <input id="cl-password" class="cl-input" name="password" type="password" autocomplete="current-password" required spellcheck="false" />
          <button type="submit" class="pill">
            <svg class="pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9.5" rx="2.5"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>
            <span>Open</span>
          </button>
        </div>
        <label class="cl-check"><input type="checkbox" id="cl-remember" checked /> Keep me signed in on this device</label>
        <p class="cl-msg" id="cl-msg" role="status" aria-live="polite"></p>
      </form>
    </section>
  </div></main>
  <script src="/clients/locked.js"></script>
</body>
</html>
`;

/* —— Page files: a client page's contract and PDF ——
   A page holding an empty element marked data-files gets a list filled into
   it here: the contract (a draft, out for signature, or signed), any
   invoices (Docs/Invoice….pdf) and the whole page as a PDF. The page styles the list; the
   build only fills it.

   The PDF is printed from the page itself, through its own print styles, by
   headless Chrome into a PDF folder beside the page's (Reports/web →
   Reports/PDF), so it sits in the client folder too. It's printed again only
   when the page changes. Each file is sealed on its own, as the same blob
   the studio lists, and fetched only when it's clicked: the page loads no
   heavier than before. */
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PRINT_REV = 2;                         // raise to reprint every page's PDF
const hasFiles = html => /\sdata-files[\s=>]/i.test(html);
const plain = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const attr = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fileName = s => s.replace(/[\\/:*?"<>|]+/g, '-').trim();
const fmtSize = b => b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1024 / 1024).toFixed(1) + ' MB';

// Where a page's PDF goes, named for the page's <title>.
function printPlan(from, html) {
  const title = plain((html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || path.basename(from));
  return { title, dir: path.join(path.dirname(from), 'PDF'), file: `${fileName(title)}.pdf` };
}

function printPDF(m, from, html) {
  const { dir, file } = printPlan(from, html);
  const key = path.relative(SRC, from);
  const hash = sha(`${PRINT_REV}\n${html}`);
  cache.prints ||= {};
  const prev = cache.prints[key];
  if (prev?.hash === hash && fs.existsSync(path.join(dir, file))) return;
  if (!fs.existsSync(CHROME)) { console.warn(`  ! ${m.name}: Google Chrome is needed to print ${key} as a PDF; the last one stays.`); return; }
  fs.mkdirSync(dir, { recursive: true });
  // One made under an old title (or an old version of this script) goes.
  for (const f of prev?.files || []) if (f !== file) fs.rmSync(path.join(dir, f), { force: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-pdf-'));
  try {
    const page = path.join(tmp, 'page.html');
    // On paper every collapsible part is open.
    fs.writeFileSync(page, html.replace(/<details\b(?![^>]*\sopen\b)/gi, '<details open'));
    execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer',
      `--print-to-pdf=${path.join(dir, file)}`, pathToFileURL(page).href], { stdio: 'ignore', timeout: 120_000 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  cache.prints[key] = { hash, files: [file] };
  console.log(`  ${m.name}: printed ${path.relative(SRC, path.join(dir, file))}`);
}

// The contract, at whatever stage it's at: signed, out for signature, or a
// draft. A test envelope (contract.mjs send --test) counts as a draft.
function contractFor(m, dir, files) {
  const at = rel => files.find(f => f.rel === rel && !f.archived);
  const signed = at('Docs/Contract (signed).pdf');
  if (signed) return { f: signed, name: `${m.name} creative services agreement (signed).pdf` };
  const unsigned = at('Docs/Contract.pdf');
  if (!unsigned) return null;
  const sent = readJSON(path.join(dir, 'Docs', '.docusign.json'), null);
  const out = sent && !sent.test && !['declined', 'voided', 'completed'].includes(sent.status);
  return { f: unsigned, name: `${m.name} creative services agreement${out ? '' : ' (draft)'}.pdf` };
}

// One card per file: the whole card downloads it, under its own name.
// Then the client's outside links (client.json pages with a url), once they're real.
function filesList(m, page, dir, from, html, files) {
  const card = (f, label, meta, name, cls) =>
    `<li class="files-card ${cls}" data-sealed="${f.id}" data-key="${f.key}" data-type="${attr(f.type)}" data-name="${attr(name)}">`
    + `<button type="button" class="files-name" data-download>${attr(label)}</button>`
    + (meta ? `<span class="files-meta">${attr(meta)}</span>` : '') + '</li>';
  // Every card alike: "Download <what>", then "PDF · 61 KB". A contract's stage
  // shows in its file's name (draft, signed).
  const kind = f => `${f.ext.toUpperCase()} · ${fmtSize(f.size)}`;
  const cards = [];
  // The estimate (client.json billing.estimate, in hours): a card to read, not a download.
  const est = Number(m.billing?.estimate), rate = Number(m.billing?.rate);
  if (est > 0) {
    const cost = rate > 0 ? `$${Math.round(est * rate).toLocaleString('en-US')} at $${rate} an hour` : '';
    cards.push(`<li class="files-card files-estimate"><span class="files-name">Estimate: ${est} hours</span>`
      + (cost ? `<span class="files-meta">${attr(cost)}</span>` : '') + '</li>');
  }
  const contract = contractFor(m, dir, files);
  if (contract) cards.push(card(contract.f, 'Download contract', kind(contract.f), contract.name, 'files-contract'));
  // Invoices: every file in Docs/ named "Invoice…", oldest first.
  for (const f of files.filter(x => /^Docs\/invoice[^/]*\.(pdf|docx|xlsx)$/i.test(x.rel) && !x.archived).sort((a, b) => a.rel.localeCompare(b.rel, 'en', { numeric: true }))) {
    const base = path.basename(f.rel).replace(/\.[^.]+$/, '');
    cards.push(card(f, `Download ${base.replace(/^invoice/i, 'invoice')}`, kind(f), `${m.name} ${base}${path.extname(f.rel)}`, 'files-invoice'));
  }
  const { title, dir: pdfDir, file } = printPlan(from, html);
  const pdf = files.find(x => x.rel === `${path.relative(dir, pdfDir).split(path.sep).join('/')}/${file}`);
  const what = page.title || title;
  if (pdf) cards.push(card(pdf, `Download ${what[0].toLowerCase() + what.slice(1)}`, kind(pdf), file, 'files-whole'));
  for (const l of (m.pages || []).filter(p => /^https?:\/\//i.test(p.url || ''))) {
    cards.push(`<li class="files-card files-link"><a class="files-name" href="${attr(l.url)}" target="_blank" rel="noopener">${attr(l.title || l.url)}</a>`
      + `<span class="files-meta">Opens ${attr(new URL(l.url).host.replace(/^www\./, ''))}</span></li>`);
  }
  return `<ul class="files-list">${cards.join('')}</ul>`;
}

// Downloads a sealed file under its own name (or, for a plain button, opens it in a new tab).
const FILES_SCRIPT = `<script>
/* Files: filled in by scripts/build-clients.mjs. Each is sealed on its own in
   /clients/d/ and opened only when it's clicked. */
{
  const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function open(li) {
    const res = await fetch(new URL('/clients/d/' + li.dataset.sealed + '.bin', location.origin), { cache: 'no-cache' });
    if (!res.ok) throw new Error('missing');
    const buf = new Uint8Array(await res.arrayBuffer());
    const key = await crypto.subtle.importKey('raw', b64(li.dataset.key), 'AES-GCM', false, ['decrypt']);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-sealed] button');
    if (!b) return;
    const li = b.closest('[data-sealed]');
    const download = b.hasAttribute('data-download');
    // The tab opens now, while the click still counts as one.
    const win = download ? null : window.open('', '_blank');
    if (win) { win.opener = null; win.document.title = 'Opening…'; }
    try {
      const url = URL.createObjectURL(new Blob([await open(li)], { type: li.dataset.type }));
      if (win) win.location.href = url;
      else { const a = document.createElement('a'); a.href = url; a.download = li.dataset.name; document.body.append(a); a.click(); a.remove(); }
      setTimeout(() => URL.revokeObjectURL(url), 600000);
    } catch {
      if (win) win.close();
      alert('That file couldn\\u2019t be opened. Reload the page and try again.');
    }
  });
}
</script>`;

function fillFiles(html, list) {
  let n = 0;
  html = html.replace(/(<([a-z][\w-]*)\b[^>]*\sdata-files\b[^>]*>)\s*(<\/\2>)/gi, (all, open, tag, close) => { n++; return open + list + close; });
  if (!n) return html;
  const end = html.lastIndexOf('</body>');
  return end < 0 ? html + FILES_SCRIPT : html.slice(0, end) + FILES_SCRIPT + html.slice(end);
}

async function buildPage(keys, m, slug, dir, page, fresh, files) {
  const where = String(page.path || '');
  if (!PAGE_PATH.test(where) || fs.existsSync(path.join(ROOT, where + '.html'))
    || ['clients', 'css', 'js', 'fonts', 'icons', 'archive', 'reports', 'scripts'].includes(where)) {
    console.warn(`  ! ${m.name}: page path "${where}" isn't free, skipped`); return null;
  }
  const from = path.join(dir, page.from || '');
  if (!fs.existsSync(path.join(from, 'index.html'))) { console.warn(`  ! ${m.name}: ${page.from}/index.html not found, page skipped`); return null; }
  keys.pages ||= {};
  if (!keys.pages[where]) {
    // One password per client: a new page takes the one its other pages already have.
    const shared = (m.pages || []).map(p => keys.pages[p.path]).find(Boolean);
    keys.pages[where] = shared || newPassword();
    if (!shared) fresh.push([`/${where}/`, keys.pages[where]]);
  }
  const others = (m.pages || []).filter(p => p.path && p.path !== where && keys.pages[p.path] && keys.pages[p.path] !== keys.pages[where]);
  if (others.length) console.warn(`  ! ${m.name}: /${where}/ and /${others[0].path}/ have different passwords in _keys.json`);
  let { buf, title } = bundleSite(from);
  const html = buf.toString();
  if (hasFiles(html)) buf = Buffer.from(fillFiles(html, filesList(m, page, dir, from, html, files)));
  const ref = await seal(`page:${where}`, buf);
  const out = path.join(ROOT, where);
  fs.mkdirSync(out, { recursive: true });
  const name = page.title || title;
  fs.writeFileSync(path.join(out, 'index.html'), lockedPageShell(name));
  await writeGate([{ password: keys.pages[where], payload: { kind: 'page', path: where, ...ref } }], path.join(out, 'gate.json'), `page:${where}`);
  console.log(`  ${m.name}: locked page /${where}/ (${fmtMB(buf.length)})`);
  return { path: where, title: name, url: `/${where}/` };
}
const fmtMB = b => (b / 1024 / 1024).toFixed(1) + ' MB';

/* —— Time inbox: logging from the live site, on any device ——
   GitHub Pages can't write, so time logged on the site goes to a secret gist.
   The gist only ever holds ciphertext (AES-GCM, key in _keys.json "inbox.key"),
   and the token that writes it can touch gists and nothing else. Both reach
   the page sealed inside the studio payload, behind the password.

   Every build pulls the gist and appends anything new to the client's
   PM/time.csv (or, for an edit, changes the row it names); the ids it has
   taken are kept in _clients/_inbox.json, so editing or deleting a row in
   time.csv afterwards sticks. */
const INBOX_FILE = 'time.json';
const CLIENTS_FILE = 'clients.json';   // clients added or renamed in the studio
const INBOX_SEEN = path.join(SRC, '_inbox.json');

async function gist(token, method, url, body) {
  const res = await fetch('https://api.github.com' + url, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub said ${res.status} ${res.statusText}`);
  return res.json();
}

async function inboxSeal(keyB64, entries) {
  const iv = randomBytes(12);
  const key = await subtle.importKey('raw', Buffer.from(keyB64, 'base64'), 'AES-GCM', false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, Buffer.from(JSON.stringify(entries)));
  return JSON.stringify({ v: 1, iv: b64(iv), ct: b64(ct) });
}

async function inboxOpen(keyB64, text) {
  const box = JSON.parse(text || '{}');
  if (!box.ct) return [];
  const key = await subtle.importKey('raw', Buffer.from(keyB64, 'base64'), 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(box.iv, 'base64') }, key, Buffer.from(box.ct, 'base64'));
  return JSON.parse(Buffer.from(pt).toString('utf8'));
}

// Returns what the page needs ({ token, gist, key } or null) and the ids
// already in time.csv. Never fails the build: a network problem just means
// this run doesn't pull.
async function syncInbox(keys) {
  keys.inbox = { token: '', gist: '', key: '', ...(keys.inbox || {}) };
  const ib = keys.inbox;
  if (!ib.key) ib.key = b64(randomBytes(32));
  const seen = new Set(readJSON(INBOX_SEEN, { ingested: [] }).ingested);
  if (!ib.token) {
    console.log('  Time inbox off: add a gist-only GitHub token to _clients/_keys.json "inbox.token" to log time from the live site.');
    return { inbox: null, seen };
  }
  try {
    if (!ib.gist) {
      const g = await gist(ib.token, 'POST', '/gists', {
        description: 'Studio time log (encrypted)', public: false,
        files: { [INBOX_FILE]: { content: await inboxSeal(ib.key, []) } },
      });
      ib.gist = g.id;
      console.log(`  Time inbox: made a secret gist (${g.id}).`);
    }
    const g = await gist(ib.token, 'GET', `/gists/${ib.gist}`);
    const read = async name => {
      const f = g.files?.[name];
      return inboxOpen(ib.key, f?.truncated ? await (await fetch(f.raw_url)).text() : f?.content);
    };
    // Clients first, so time logged to a new client has its folder to land in.
    const newClients = (await read(CLIENTS_FILE)).filter(e => e.id && !seen.has(e.id));
    for (const e of newClients) {
      try {
        const r = clientOp(e);
        console.log(`  ${opWord(r)} ${r.dir}, from the site`);
      } catch (err) { console.warn(`  ! client "${e.name}" skipped: ${err.message}`); }
      seen.add(e.id);
    }
    const fresh = (await read(INBOX_FILE)).filter(e => e.id && !seen.has(e.id));
    for (const e of fresh) {
      try {
        if (e.edit) {
          const r = editTime({ client: e.client, edit: e.edit, deleted: e.deleted, hours: e.hours, task: e.task, date: e.date });
          console.log(`  ${r.deleted ? '− deleted' : '~ edited'} ${r.hours}h ${r.dir} (${r.project}) ${r.date}, from the site`);
        } else {
          const r = appendTime({ client: e.client, duration: String(e.hours), task: e.task, project: e.project, date: e.date, id: e.id });
          console.log(`  + ${r.hours}h ${r.dir} (${r.project}) ${r.date}, from the site`);
        }
      } catch (err) { console.warn(`  ! time entry ${e.id} skipped: ${err.message}`); }
      seen.add(e.id);
    }
    if (fresh.length || newClients.length) fs.writeFileSync(INBOX_SEEN, JSON.stringify({ ingested: [...seen] }, null, 2) + '\n');
  } catch (err) {
    console.warn(`  ! Time inbox not pulled: ${err.message}`);
    if (!ib.gist) return { inbox: null, seen };
  }
  return { inbox: { token: ib.token, gist: ib.gist, key: ib.key }, seen };
}

/* —— Build —— */
async function build() {
  used.clear();
  fs.mkdirSync(DATA, { recursive: true });
  const keys = readJSON(KEYS, { studio: '' });
  delete keys.clients;
  const fresh = [];
  if (!keys.studio) { keys.studio = newPassword(); fresh.push(['studio', keys.studio]); }
  const { inbox, seen } = await syncInbox(keys);

  // The template rides along so a client added in the studio shows its blanks
  // before the next build makes its folder.
  const template = readJSON(path.join(TEMPLATE, 'client.json'), {});
  const studio = { kind: 'studio', clients: [], inbox, ingested: [...seen], template };
  const gate = [];

  for (const folder of clientDirs()) {
    const dir = path.join(SRC, folder);
    const m = readJSON(path.join(dir, 'client.json'), null);
    if (!m) { console.warn(`  ! ${folder}: no client.json, skipped`); continue; }
    const slug = m.slug || folder.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    // A page with a Files list is printed to PDF first, so its PDF is among the files.
    for (const page of m.pages || []) {
      const from = path.join(dir, page.from || '');
      if (page.url || !fs.existsSync(path.join(from, 'index.html'))) continue;
      const html = bundleSite(from).buf.toString();
      if (hasFiles(html)) printPDF(m, from, html);
    }

    const files = [];
    for (const f of collectFiles(dir)) {
      let buf, name = path.basename(f.rel), type, title;
      if (f.site) { ({ buf, title } = bundleSite(f.abs)); name = title; type = 'text/html'; }
      else {
        const size = fs.statSync(f.abs).size;
        if (size > MAX_FILE) { console.warn(`  ! ${folder}/${f.rel} is over 25MB, skipped`); continue; }
        buf = fs.readFileSync(f.abs); type = MIME[ext(f.abs)] || 'application/octet-stream';
      }
      const { id, key } = await seal(`${slug}/${f.rel}`, buf);
      files.push({
        name: f.site ? name : prettify(name, m.name), filename: f.site ? `${slug}-${path.basename(f.rel)}.html` : name,
        ext: f.site ? 'page' : ext(f.abs), type, size: buf.length, rel: f.rel,
        section: f.section, archived: f.archived,
        updated: fs.statSync(f.site ? path.join(f.abs, 'index.html') : f.abs).mtime.toLocaleDateString('en-CA'),
        id, key,
      });
    }

    const pages = [];
    for (const page of m.pages || []) {
      // An entry with "url" is an outside link (a shared folder, say): listed as is, nothing built.
      if (page.url) { pages.push({ title: page.title || page.url, url: page.url, external: true }); continue; }
      const p = await buildPage(keys, m, slug, dir, page, fresh, files); if (p) pages.push(p);
    }

    const time = readTime(dir, folder);
    const projects = (m.projects || []).map(p => ({ ...p, hours: time.filter(t => t.project === p.id || (!t.project && m.projects.length === 1)).reduce((s, t) => s + t.hours, 0) }));
    studio.clients.push({
      name: m.name, slug, folder, archived: !!m.archived, status: m.status || 'active', contact: m.contact || {}, billing: m.billing || {},
      projects, files, time, docsExpected: m.docs?.expected || [],
      links: m.links || [], pages, projectStats: projectStats(dir),
    });
    console.log(`  ${m.name}: ${projects.length} project(s), ${files.length} file(s), ${time.length} time entr${time.length === 1 ? 'y' : 'ies'}`);
  }

  const studioRef = await seal('payload:studio', Buffer.from(JSON.stringify(studio)));
  gate.push({ password: keys.studio, payload: { kind: 'studio', ...studioRef } });
  const regated = await writeGate(gate);

  for (const f of fs.readdirSync(DATA)) if (f.endsWith('.bin') && !used.has(f.slice(0, -4))) fs.unlinkSync(path.join(DATA, f));
  for (const k of Object.keys(cache.blobs)) if (!used.has(cache.blobs[k].id)) delete cache.blobs[k];

  fs.writeFileSync(KEYS, JSON.stringify(keys, null, 2) + '\n');
  fs.writeFileSync(CACHE, JSON.stringify(cache) + '\n');

  console.log(`Built clients/ (${used.size} encrypted blobs${regated ? ', new gate' : ''}).`);
  if (fresh.length) {
    console.log('\nNew passwords (saved in _clients/_keys.json):');
    for (const [who, pw] of fresh) console.log(`  ${who.padEnd(16)} ${pw}`);
  }
}

if (process.argv[2] === 'log') logTime(process.argv.slice(3));
else if (process.argv[2] === 'serve') serve(Number(process.argv[3]) || 8000).catch(e => { console.error(e); process.exit(1); });
else build().catch(e => { console.error(e); process.exit(1); });
