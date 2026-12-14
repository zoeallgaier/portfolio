#!/usr/bin/env node
/* contract.mjs: a client's Docs/Contract.md → a PDF → signed through DocuSign.

   Usage:
     node scripts/contract.mjs setup                     connect DocuSign (run until it says "Connected")
     node scripts/contract.mjs pdf    "Target River"     render Docs/Contract.pdf (works with blanks: they're highlighted)
     node scripts/contract.mjs send   "Target River"     render, then send for signature: you sign first, then the client
     node scripts/contract.mjs send   "Target River" --test    same, but every email goes to you
     node scripts/contract.mjs status "Target River"     check it; once both have signed, saves
                                                         Docs/Contract (signed).pdf and rebuilds the studio
     node scripts/contract.mjs void   "Target River" "reason"   withdraw it, to fix something and send again

   Sent from DocuSign's website instead (any plan, no API): upload Docs/Contract.pdf there, then
     node scripts/contract.mjs sent   "Target River"     the client's page shows it as out for signature
     node scripts/contract.mjs signed "Target River" ~/Downloads/<the completed PDF>
                                                         files it as Docs/Contract (signed).pdf and rebuilds

   The PDF carries invisible anchors (\s1\ \d1\ for you, \s2\ \d2\ for the client) beside
   "Signature:" and "Date:" in the signature table, so DocuSign places the fields itself.
   Uploading the PDF by hand works too: in DocuSign, drop a field, then use Auto-Place on \s2\.

   Credentials stay in _clients/ (gitignored): _docusign.json and _docusign.pem.
   The envelope for each client is tracked in its Docs/.docusign.json (dot files are never built).
   A real send rebuilds the studio, so the client's page lists the contract as out for signature;
   the signed copy replaces it there once status fetches it. Push after each. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createSign, generateKeyPairSync } from 'node:crypto';

const ROOT   = path.resolve(import.meta.dirname, '..');
const SRC    = path.join(ROOT, '_clients');
const CONFIG = path.join(SRC, '_docusign.json');
const KEY    = path.join(SRC, '_docusign.pem');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ANCHOR = { s1: '\\s1\\', d1: '\\d1\\', s2: '\\s2\\', d2: '\\d2\\' };

const die = msg => { console.error(msg); process.exit(1); };
const readJSON = (p, fallback) => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

function client(name) {
  if (!name) die('Name the client, e.g. "Target River".');
  const dir = path.join(SRC, name);
  if (!fs.existsSync(path.join(dir, 'client.json'))) die(`No client folder at _clients/${name}.`);
  const md = path.join(dir, 'Docs', 'Contract.md');
  if (!fs.existsSync(md)) die(`No contract yet: write _clients/${name}/Docs/Contract.md first.`);
  return { name, dir, md, manifest: readJSON(path.join(dir, 'client.json')), docs: path.join(dir, 'Docs'),
           state: path.join(dir, 'Docs', '.docusign.json') };
}

const blanks = text => [...new Set(text.match(/\[[^\]\n]+\](?!\()/g) || [])];

/* —— Markdown → print HTML (same dialect as the studio's reader) —— */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inline = s => esc(s)
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
  .replace(/\[([^\]\n]+)\](?!\()/g, '<mark>[$1]</mark>');

function markdownHTML(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  let out = '', list = null, para = [], i = 0;
  const flush = () => {
    if (para.length) { out += `<p>${inline(para.join(' '))}</p>`; para = []; }
    if (list) { out += `</${list}>`; list = null; }
  };
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      flush(); const rows = [];
      for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i]);
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const body = rows.filter(r => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      const head = cells(body[0]);
      const sig = head.join('|') === 'Designer|Client';   // the signature block gets lines and anchors
      const cell = (c, col) => {
        if (sig && /^(Signature|Date):$/.test(c)) {
          const a = ANCHOR[(c[0] === 'S' ? 's' : 'd') + (col + 1)];
          return `<td class="line">${esc(c)} <span class="anchor">${esc(a)}</span></td>`;
        }
        return `<td>${inline(c)}</td>`;
      };
      out += `<table${sig ? ' class="sig"' : ''}><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        body.slice(1).map(r => `<tr>${cells(r).map(cell).join('')}</tr>`).join('')}</tbody></table>`;
      continue;
    }
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)/))) { flush(); out += `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; }
    else if ((m = l.match(/^\s*([-*]|\d+\.)\s+(.*)/))) {
      if (para.length) { out += `<p>${inline(para.join(' '))}</p>`; para = []; }
      const kind = /\d/.test(m[1]) ? 'ol' : 'ul';
      if (list !== kind) { if (list) out += `</${list}>`; out += `<${kind}>`; list = kind; }
      out += `<li>${inline(m[2])}</li>`;
    }
    else if (/^\s*(---|\*\*\*)\s*$/.test(l)) { flush(); out += '<hr>'; }
    else if (!l.trim()) flush();
    else { if (list) { out += `</${list}>`; list = null; } para.push(l.trim()); }
    i++;
  }
  flush();
  return out;
}

const font = (family, file, weight, style = 'normal') =>
  `@font-face { font-family: '${family}'; font-weight: ${weight}; font-style: ${style}; src: url('file://${path.join(ROOT, 'fonts', file)}'); }`;

const page = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
${font('Instrument Serif', 'instrument-serif.woff2', 400)}
${font('Oxygen', 'oxygen-400.woff2', 400)}
${font('Oxygen', 'oxygen-700.woff2', 700)}
@page { size: Letter; margin: 0.85in 0.95in; }
body { font: 10pt/1.55 Oxygen, sans-serif; color: #1d1d1f; margin: 0; }
h1 { font: 400 30pt/1.1 'Instrument Serif', serif; margin: 0 0 4pt; }
h1 + p { color: #6e6e73; margin: 0 0 18pt; }
h2 { font: 400 15pt/1.2 'Instrument Serif', serif; margin: 18pt 0 5pt; break-after: avoid; }
p, ul, ol { margin: 0 0 7pt; }
ul, ol { padding-left: 16pt; }
li { margin-bottom: 3pt; }
table { width: 100%; border-collapse: collapse; margin: 4pt 0 9pt; break-inside: avoid; }
th, td { text-align: left; vertical-align: top; padding: 4pt 10pt 4pt 0; border-bottom: 0.5pt solid #d2d2d7; }
th { font-weight: 700; }
table.sig { margin: 10pt -14pt 0; width: calc(100% + 28pt); border-collapse: separate; border-spacing: 14pt 0; }
table.sig th, table.sig td { width: 50%; border: 0; padding-right: 0; }
table.sig td.line { padding-top: 34pt; border-bottom: 0.75pt solid #1d1d1f; }
.anchor { color: #fff; font-size: 1pt; }
mark { background: #fff3a8; }
</style></head><body>${body}</body></html>`;

function renderPDF(c) {
  if (!fs.existsSync(CHROME)) die('Google Chrome is needed to make the PDF.');
  const md = fs.readFileSync(c.md, 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'));
  const html = path.join(tmp, 'contract.html');
  fs.writeFileSync(html, page(`${c.name} contract`, markdownHTML(md)));
  const out = path.join(c.docs, 'Contract.pdf');
  execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer',
    `--print-to-pdf=${out}`, `file://${html}`], { stdio: 'ignore' });
  fs.rmSync(tmp, { recursive: true, force: true });
  const left = blanks(md);
  console.log(`Saved _clients/${c.name}/Docs/Contract.pdf`);
  if (left.length) console.log(`  Still blank (highlighted): ${left.join(', ')}`);
  return out;
}

/* —— DocuSign (JWT grant: no server, no browser after the one-time consent) —— */
function config() {
  const cfg = readJSON(CONFIG);
  if (!cfg?.integrationKey || !cfg?.userId || !fs.existsSync(KEY)) die('DocuSign isn\'t connected yet: run  node scripts/contract.mjs setup');
  return { ...cfg, host: cfg.env === 'production' ? 'account.docusign.com' : 'account-d.docusign.com' };
}

const b64url = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function token(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    iss: cfg.integrationKey, sub: cfg.userId, aud: cfg.host, iat: now, exp: now + 3600, scope: 'signature impersonation' })}`;
  const sig = createSign('RSA-SHA256').update(body).sign(fs.readFileSync(KEY, 'utf8')).toString('base64url');
  const res = await fetch(`https://${cfg.host}/oauth/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${body}.${sig}` }) });
  const json = await res.json();
  if (json.error === 'consent_required') {
    const url = `https://${cfg.host}/oauth/auth?response_type=code&scope=signature%20impersonation` +
      `&client_id=${cfg.integrationKey}&redirect_uri=${encodeURIComponent(cfg.redirectUri)}`;
    die(`DocuSign needs your okay once. Open this, sign in and accept (it then lands on your site; that's fine):\n\n  ${url}\n\nThen run setup again.`);
  }
  if (!res.ok) die(`DocuSign sign-in failed: ${json.error_description || json.error || res.status}`);
  return json.access_token;
}

async function session() {
  const cfg = config();
  const tok = await token(cfg);
  const me = await (await fetch(`https://${cfg.host}/oauth/userinfo`, { headers: { Authorization: `Bearer ${tok}` } })).json();
  const acct = me.accounts.find(a => cfg.accountId ? a.account_id === cfg.accountId : a.is_default) || me.accounts[0];
  const api = `${acct.base_uri}/restapi/v2.1/accounts/${acct.account_id}`;
  const call = async (method, url, body, raw = false) => {
    const res = await fetch(api + url, { method, headers: { Authorization: `Bearer ${tok}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    if (!res.ok) die(`DocuSign: ${(await res.json().catch(() => ({}))).message || res.status}`);
    return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
  };
  return { cfg, me, acct, call };
}

async function setup() {
  if (!fs.existsSync(CONFIG)) {
    writeJSON(CONFIG, { env: 'demo', integrationKey: '', userId: '', redirectUri: 'https://zoeallgaier.com/' });
  }
  if (!fs.existsSync(KEY)) {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
    fs.writeFileSync(KEY, privateKey, { mode: 0o600 });
    fs.writeFileSync(KEY.replace(/\.pem$/, '.pub.pem'), publicKey);
  }
  const cfg = readJSON(CONFIG);
  if (!cfg.integrationKey || !cfg.userId) {
    console.log(`One-time DocuSign setup. Start in the free developer sandbox (env "demo"):

  1. Make a developer account at developers.docusign.com and sign in.
  2. Settings → Apps and Keys. Note "User ID" at the top.
  3. Add App and Integration Key. Name it "Studio contracts".
     · Authentication: none of the secret keys are needed.
     · Service Integration → Upload RSA → paste _clients/_docusign.pub.pem
     · Additional settings → Redirect URIs → add ${cfg.redirectUri}
     · Save.
  4. Put the Integration Key and User ID into _clients/_docusign.json.
  5. Run  node scripts/contract.mjs setup  again.`);
    return;
  }
  const { me, acct, cfg: c } = await session();
  console.log(`Connected to DocuSign (${c.env}) as ${me.name} <${me.email}>, account "${acct.account_name}".`);
  if (c.env !== 'production') console.log('Sandbox envelopes are watermarked and not legally binding: send one with --test to try it.');
}

async function send(c, test) {
  const md = fs.readFileSync(c.md, 'utf8');
  const left = blanks(md);
  if (left.length && !test) die(`Fill these in Contract.md before sending: ${left.join(', ')}`);
  const prev = readJSON(c.state);
  if (prev && !prev.test && !['declined', 'voided'].includes(prev.status) && !test)
    die(`Already sent (${prev.status}, envelope ${prev.envelopeId}). Check it with: node scripts/contract.mjs status "${c.name}"\n` +
        `To change it and send again: node scripts/contract.mjs void "${c.name}" "reason"`);
  if (!c.manifest.contact?.email || c.manifest.contact.email.includes('[')) die('client.json needs contact.name and contact.email.');

  const pdf = renderPDF(c);
  const { me, call, cfg } = await session();
  const tabs = n => ({
    signHereTabs:   [{ anchorString: ANCHOR['s' + n], anchorUnits: 'pixels', anchorXOffset: '0', anchorYOffset: '-12', anchorMatchWholeWord: 'true' }],
    dateSignedTabs: [{ anchorString: ANCHOR['d' + n], anchorUnits: 'pixels', anchorXOffset: '0', anchorYOffset: '-4',  anchorMatchWholeWord: 'true' }],
  });
  const them = test ? { name: `${c.manifest.contact.name} (test)`, email: me.email } : c.manifest.contact;
  const project = c.manifest.projects?.[0]?.title;
  const env = await call('POST', '/envelopes', {
    emailSubject: `${test ? '[Test] ' : ''}Please sign: ${c.name} creative services agreement`,
    emailBlurb: `Hi ${them.name.split(' ')[0]}, here's our agreement${project ? ` for the ${project}` : ''}. It takes about a minute to sign. Thank you!`,
    documents: [{ documentId: '1', name: `${c.name} creative services agreement.pdf`, fileExtension: 'pdf',
                  documentBase64: fs.readFileSync(pdf).toString('base64') }],
    recipients: { signers: [
      { recipientId: '1', routingOrder: '1', name: me.name, email: me.email, tabs: tabs(1) },
      { recipientId: '2', routingOrder: '2', name: them.name, email: them.email, tabs: tabs(2) },
    ] },
    status: 'sent',
  });
  writeJSON(c.state, { envelopeId: env.envelopeId, env: cfg.env, test, sentAt: new Date().toISOString(), status: env.status });
  console.log(`Sent${test ? ' (test)' : ''}. DocuSign is emailing you first to sign; then it goes to ${them.name} <${them.email}>.`);
  console.log(`Check on it: node scripts/contract.mjs status "${c.name}"`);
  // The client's page lists the contract once it's really out (never a test).
  if (!test) execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-clients.mjs')], { stdio: 'inherit' });
}

async function voidIt(c, reason) {
  const st = readJSON(c.state);
  if (!st) die(`Nothing sent for ${c.name} yet.`);
  if (!reason) die(`Say why, for DocuSign's record: node scripts/contract.mjs void "${c.name}" "Dates changed"`);
  const { call } = await session();
  await call('PUT', `/envelopes/${st.envelopeId}`, { status: 'voided', voidedReason: reason });
  writeJSON(c.state, { ...st, status: 'voided' });
  console.log(`Withdrawn. Fix Contract.md, then send again. Rebuilding so the page shows the draft…`);
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-clients.mjs')], { stdio: 'inherit' });
}

async function status(c) {
  const st = readJSON(c.state);
  if (!st) die(`Nothing sent for ${c.name} yet.`);
  const { call } = await session();
  const env = await call('GET', `/envelopes/${st.envelopeId}`);
  const { signers } = await call('GET', `/envelopes/${st.envelopeId}/recipients`);
  for (const s of signers) console.log(`  ${s.name}: ${s.status}${s.signedDateTime ? ` ${s.signedDateTime.slice(0, 10)}` : ''}`);
  writeJSON(c.state, { ...st, status: env.status });
  if (env.status !== 'completed') return console.log(`Envelope: ${env.status}.`);

  const signed = await call('GET', `/envelopes/${st.envelopeId}/documents/combined?certificate=true`, null, true);
  fs.writeFileSync(path.join(c.docs, `Contract (signed${st.test ? ', test' : ''}).pdf`), signed);
  if (!st.test) {   // the unsigned copy moves to the archive so the studio shows the signed one
    const unsigned = path.join(c.docs, 'Contract.pdf');
    if (fs.existsSync(unsigned)) {
      fs.mkdirSync(path.join(c.docs, '_archive'), { recursive: true });
      fs.renameSync(unsigned, path.join(c.docs, '_archive', 'Contract.pdf'));
    }
  }
  console.log(`Signed by everyone. Saved Docs/Contract (signed${st.test ? ', test' : ''}).pdf with DocuSign's certificate. Rebuilding the studio…`);
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-clients.mjs')], { stdio: 'inherit' });
}

const [cmd, name, ...rest] = process.argv.slice(2);
/* —— Sent by hand, from DocuSign's website —— */
const rebuild = () => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-clients.mjs')], { stdio: 'inherit' });

function markSent(c) {
  if (blanks(fs.readFileSync(c.md, 'utf8')).length) die('Contract.md still has [blanks]: fill them, run pdf, and upload that PDF.');
  writeJSON(c.state, { manual: true, test: false, sentAt: new Date().toISOString(), status: 'sent' });
  console.log(`Marked as sent. ${c.name}'s page now shows the contract as out for signature. Rebuilding…`);
  rebuild();
}

function markSigned(c, file) {
  const from = file && path.resolve(file.replace(/^~(?=\/)/, os.homedir()));
  if (!from || !fs.existsSync(from)) die(`Give the completed PDF from DocuSign: node scripts/contract.mjs signed "${c.name}" ~/Downloads/<file>.pdf`);
  if (fs.readFileSync(from).subarray(0, 5).toString() !== '%PDF-') die(`${path.basename(from)} isn't a PDF.`);
  fs.copyFileSync(from, path.join(c.docs, 'Contract (signed).pdf'));
  const unsigned = path.join(c.docs, 'Contract.pdf');
  if (fs.existsSync(unsigned)) {
    fs.mkdirSync(path.join(c.docs, '_archive'), { recursive: true });
    fs.renameSync(unsigned, path.join(c.docs, '_archive', 'Contract.pdf'));
  }
  writeJSON(c.state, { ...(readJSON(c.state) || { manual: true }), status: 'completed', signedAt: new Date().toISOString() });
  console.log(`Saved Docs/Contract (signed).pdf. ${c.name}'s page and the studio now offer the signed copy. Rebuilding…`);
  rebuild();
}

const run = {
  setup: () => setup(),
  pdf: () => renderPDF(client(name)),
  send: () => send(client(name), rest.includes('--test')),
  status: () => status(client(name)),
  void: () => voidIt(client(name), rest[0]),
  sent: () => markSent(client(name)),
  signed: () => markSigned(client(name), rest[0]),
}[cmd];
if (!run) die('Usage: node scripts/contract.mjs setup | pdf "Client" | send "Client" [--test] | status "Client" | void "Client" "reason" | sent "Client" | signed "Client" file.pdf');
Promise.resolve(run()).catch(e => die(e.message));
