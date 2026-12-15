/* clients.js — the studio's locked client dashboard. Studio only: client-
   facing pages are locked separately (see clients/locked.js) and linked
   from here.

   gate.json holds the sealed slot for the studio password. The password is
   stretched with PBKDF2 and opens it; the slot gives the payload's id and key.
   Every payload and file in /clients/d/ is AES-GCM encrypted with its own key,
   so the server only ever hands out ciphertext. Built by
   scripts/build-clients.mjs.

   Routes (hash): #/                 every client
                  #/<slug>           that client open: a large panel on the
                                     right on desktop, unfolded on phones
                  #/<slug>/<section>/<name>
                                     a markdown file (research, notes) read
                                     as a page of the studio, so its link
                                     works on any signed-in device */
(function () {
  'use strict';

  const main    = document.getElementById('main-content');
  const app     = document.getElementById('cl-app');
  // The title stands outside the view, so a redraw never replays it.
  const title   = document.getElementById('cl-title');
  const view    = document.getElementById('cl-view');
  const STORE   = 'za-clients';
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  let session = null;           // { kind, id, key }
  let studio  = null;           // decrypted payload
  let boardUp = false;          // the board is on screen (not a doc page)
  let panelSlug = null;         // the client open in the panel, on desktop
  // Desktop opens a client in a panel on the right; phones unfold it in place.
  const wide = matchMedia('(min-width: 900px)');

  /* —— Crypto —— */
  async function openBlob(id, keyB64) {
    const res = await fetch(`/clients/d/${id}.bin`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('missing ' + id);
    const buf = new Uint8Array(await res.arrayBuffer());
    const key = await crypto.subtle.importKey('raw', fromB64(keyB64), 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12)));
  }
  const openJSON = async (id, key) => JSON.parse(dec.decode(await openBlob(id, key)));

  async function unlock(password) {
    const res = await fetch('/clients/gate.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('gate');
    const gate = await res.json();
    const base = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(gate.salt), iterations: gate.iterations },
      base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    for (const e of gate.entries) {
      try {
        return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(e.iv) }, key, fromB64(e.ct))));
      } catch { /* not this slot */ }
    }
    return null;
  }

  /* —— Icons: one hairline, the close's ——
     An open tray (archive), the tray with an arrow lifting out (restore),
     a bin with two ribs (delete) and a slim pencil (edit). */
  const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ARCHIVE_ICON = icon('<path d="M4.5 13.5l2-7h11l2 7v5h-15z"/><path d="M4.5 13.5h4.5l1 2h4l1-2h4.5"/>');
  const RESTORE_ICON = icon('<path d="M4.5 13.5l2-7h11l2 7v5h-15z"/><path d="M12 15.5V9M9.5 11.5L12 9l2.5 2.5"/>');
  const BIN_ICON = icon('<path d="M5 7h14"/><path d="M9.5 7V5h5v2"/><path d="M6.5 7l1 12h9l1-12"/><path d="M10.25 10.5v5.5M13.75 10.5v5.5"/>');
  const PENCIL_ICON = icon('<path d="M15.5 5.5l3 3L8.5 18.5l-4 1 1-4z"/><path d="M13.5 7.5l3 3"/>');
  // Beside a client's labels: a person (contact), stacked pages (docs),
  // a magnifier (research) and a ringed pad with two lines (notes).
  const CONTACT_ICON = icon('<circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5"/>');
  const DOCS_ICON = icon('<path d="M8.5 3.5h6.5l3.5 3.5v11h-10z"/><path d="M15 3.5V7h3.5"/><path d="M5.5 7v13.5h9.5"/>');
  const RESEARCH_ICON = icon('<circle cx="10.5" cy="10.5" r="5.5"/><path d="M14.5 14.5l5 5"/>');
  const NOTES_ICON = icon('<rect x="5.5" y="4.5" width="13" height="16" rx="1"/><path d="M8.5 3v3M12 3v3M15.5 3v3"/><path d="M8.5 11.5h7M8.5 15.5h7"/>');
  const withIcon = (svg, html) => `<span class="cl-ico">${svg}</span>${html}`;

  /* —— Formatting —— */
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Square brackets mark content that hasn't been supplied yet.
  const txt = s => esc(s).replace(/\[([^\]]*)\]/g, '<span class="ph">$1</span>');
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const toDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDate = s => !s ? '' : isDate(s) ? toDate(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : txt(s);
  const round = n => (Math.round(n * 100) / 100).toLocaleString('en-US');
  // 1.5 → "1h 30m", 0.25 → "15m": how ClickUp shows a duration.
  const fmtHours = n => round(n) + 'h';
  const fmtDur = h => { const m = Math.round(h * 60), hh = Math.floor(m / 60), mm = m % 60; return [hh ? hh + 'h' : '', mm ? mm + 'm' : ''].filter(Boolean).join(' ') || '0m'; };
  const fmtSize = b => b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1024 / 1024).toFixed(1) + ' MB';
  const sum = (list, f = x => x.hours) => list.reduce((s, x) => s + f(x), 0);
  const isUrl = s => /^https?:\/\//.test(s || '');
  // Joins a meta line. The dot keeps to the item after it, so a line that
  // wraps never ends on a dangling dot.
  const dots = bits => bits.filter(Boolean).join(' ·\u00a0');
  const unbilled = c => c.time.filter(t => !t.invoice);
  const rateOf = c => c.billing.type === 'hourly' ? (c.billing.rate || 0) : 0;
  const today = () => new Date().toLocaleDateString('en-CA');

  // "2h", ".5h", "30m", "1h30m", "1:30", "90 min", "1.5" → hours. Same rules
  // as parseDuration in scripts/build-clients.mjs.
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

  // A figure: the number set large, its unit small beside it.
  const stat = (label, value, unit = '') =>
    `<div><dt>${label}</dt><dd>${unit === '$' ? '<span class="cl-unit">$</span>' : ''}${value}${unit && unit !== '$' ? `<span class="cl-unit">${unit}</span>` : ''}</dd></div>`;

  /* —— Session —— */
  function saveSession(s, remember) {
    const v = JSON.stringify(s);
    sessionStorage.setItem(STORE, v);
    if (remember) localStorage.setItem(STORE, v);
  }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(STORE) || sessionStorage.getItem(STORE) || 'null'); } catch { return null; }
  }

  /* —— Gate —— */
  const gateMarkup = view.innerHTML;
  function showGate(message) {
    view.innerHTML = gateMarkup;
    title.hidden = false;
    document.title = 'Zoe Allgaier – Studio';
    const form = document.getElementById('cl-login');
    const msg = document.getElementById('cl-msg');
    const input = document.getElementById('cl-password');
    if (message) msg.textContent = message;
    input.focus();
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      msg.textContent = 'Checking…';
      try {
        const s = await unlock(input.value.trim());
        if (!s || s.kind !== 'studio') { msg.textContent = 'Wrong password.'; input.select(); return; }
        saveSession(s, document.getElementById('cl-remember').checked);
        session = s;
        await start();
      } catch {
        msg.textContent = 'Couldn’t reach the server. Try again in a moment.';
      } finally {
        button.disabled = false;
      }
    });
  }

  async function start() {
    try {
      studio = await openJSON(session.id, session.key);
    } catch {
      // A rebuild re-keyed the data, or the session is stale.
      localStorage.removeItem(STORE); sessionStorage.removeItem(STORE);
      showGate('Your session expired. Sign in again.');
      return;
    }
    keepBase();
    route();
    // Time logged and notes written on any device since the last build.
    pullAll();
  }

  /* —— Routing —— */
  // keepScroll is a refresh of the same view (time logged, an edit, the
  // inbox arriving): it redraws in place, with no entrance animation and
  // the caret left where it was.
  // A hash change on the board only opens, swaps or closes the panel; the
  // board itself is drawn once.
  function route(keepScroll = false) {
    const doc = docFromHash();
    if (doc) { boardUp = false; panelSlug = null; renderDoc(doc); return; }
    if (boardUp && !keepScroll) { syncPanel(); return; }
    const y = window.scrollY;
    const a = document.activeElement;
    const caret = keepScroll && a?.id && app.contains(a) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
    const panelY = app.querySelector('.cl-panel-scroll')?.scrollTop || 0;
    renderBoard();
    boardUp = true;
    app.classList.toggle('is-still', keepScroll);
    // The entrance runs on the page's clock (clients.css).
    if (!keepScroll) app.style.setProperty('--since', (performance.now() / 1000).toFixed(2) + 's');
    wireQuickLog();
    wireDrops();
    wireNotes();
    wireNewClient();
    wireTitle(app);
    wireContact(app);
    // The site's own page hooks: reveal.js splits the new title, chrome.js
    // re-syncs the nav.
    document.dispatchEvent(new CustomEvent('page:load', { detail: { main } }));
    window.scrollTo(0, keepScroll ? y : 0);
    const scroller = app.querySelector('.cl-panel-scroll');
    if (scroller && keepScroll) scroller.scrollTop = panelY;
    if (!keepScroll) main.focus({ preventScroll: true });
    else if (caret) {
      const el = document.getElementById(caret.id);
      if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(caret.s, caret.e); } catch { /* not a text field */ } }
    }
    // On a phone, a link to a client (back from one of its docs) lands on it.
    const open = hashSlug();
    if (open && !wide.matches && !keepScroll) app.querySelector(`#cl-drop-${CSS.escape(open)}`)?.closest('.cl-client').scrollIntoView();
  }
  window.addEventListener('hashchange', () => studio && route());
  // Crossing the breakpoint swaps the panel for folds, or back.
  wide.addEventListener('change', () => { if (studio && boardUp) route(true); });

  /* —— The client panel (desktop) ——
     A tall glass panel on the right, the mirror of the site's menu on the
     left, that opens one client: its projects, files, pages and notes. The
     board makes room for it rather than sitting under it, so time can still
     be logged against any client while one is open. It lives at the
     client's own address, so the back button and links work. */
  const hashSlug = () => {
    const m = location.hash.match(/^#\/([^/]+)\/?$/);
    const slug = m && decodeURIComponent(m[1]);
    return studio.clients.some(c => c.slug === slug) ? slug : null;
  };
  let focusPanel = false, returnTo = null;

  function openPanel(slug) {
    focusPanel = true;
    // Switching clients replaces the entry, so Back closes the panel rather
    // than stepping through every client looked at.
    if (panelSlug) location.replace('#/' + slug); else location.hash = '#/' + slug;
  }
  function closePanel() {
    if (!panelSlug) return;
    returnTo = panelSlug;
    location.replace('#/');
  }

  function syncPanel() {
    const slug = hashSlug();
    if (!wide.matches) {
      if (slug) app.querySelector(`.cl-drop-toggle[data-slug="${CSS.escape(slug)}"][aria-expanded="false"]`)?.click();
      return;
    }
    const panel = document.getElementById('cl-panel');
    const c = studio.clients.find(x => x.slug === slug);
    const was = panelSlug;
    panelSlug = c ? c.slug : null;
    app.querySelectorAll('.cl-drop-toggle').forEach(t => {
      const on = t.dataset.slug === panelSlug;
      t.setAttribute('aria-expanded', on);
      t.closest('.cl-client').classList.toggle('is-active', on);
    });
    if (!c) {
      panel.classList.remove('is-open');
      if (returnTo) app.querySelector(`.cl-drop-toggle[data-slug="${CSS.escape(returnTo)}"]`)?.focus({ preventScroll: true });
      returnTo = null;
      return;
    }
    if (was !== c.slug) {
      const scroller = panel.querySelector('.cl-panel-scroll');
      scroller.innerHTML = panelBody(c);
      scroller.scrollTop = 0;
      // Swapping one client for another: the new one settles in.
      if (was) { scroller.classList.remove('is-new'); void scroller.offsetWidth; scroller.classList.add('is-new'); }
      wireNotes(scroller);
      wireTitle(scroller);
      wireContact(scroller);
      wireFiles(c.files, scroller);
      panel.setAttribute('aria-label', c.name);
      panel.querySelector('.cl-panel-acts').innerHTML = panelActs(c);
    }
    panel.classList.add('is-open');
    if (focusPanel) document.getElementById('cl-panel-title')?.focus({ preventScroll: true });
    focusPanel = false;
  }

  app.addEventListener('click', e => { if (e.target.closest('.cl-panel-close')) closePanel(); });
  document.addEventListener('keydown', e => {
    // The time field and its entries handle their own Escape.
    if (e.key !== 'Escape' || !panelSlug || !boardUp || e.target.closest?.('.cl-log')) return;
    closePanel();
  });

  /* —— Pieces —— */
  const bar = left => `<p class="cl-bar"><span>${left}</span></p>`;

  // Markdown opens as a page of the studio, at its own address.
  const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\.[^./]+$/, '').replace(/[^a-z0-9/]+/g, '-').replace(/(^|\/)-+|-+($|\/)/g, '$1$2');
  const isDoc = f => f.type === 'text/markdown';
  const docHref = (c, f) => `#/${c.slug}/${slugify(f.rel)}`;
  function docFromHash() {
    const m = location.hash.match(/^#\/([^/]+)\/(.+)$/);
    if (!m) return null;
    const c = studio.clients.find(x => x.slug === decodeURIComponent(m[1]));
    const f = c?.files.find(x => isDoc(x) && slugify(x.rel) === decodeURIComponent(m[2]));
    return f ? { c, f } : null;
  }

  function fileRow(f) {
    const meta = [f.ext === 'page' ? 'Web page, local copy' : isDoc(f) ? 'Page' : f.signed ? 'Signed PDF' : f.ext.toUpperCase(), fmtSize(f.size), fmtDate(f.updated)];
    const c = studio.clients.find(x => x.files.includes(f));
    return `<li class="cl-row">
      ${isDoc(f) && c
        ? `<a class="cl-row-name" href="${esc(docHref(c, f))}">${esc(f.name)}</a>`
        : `<button type="button" class="cl-row-name" data-file="${esc(f.id)}">${esc(f.name)}</button>`}
      <span class="cl-row-meta">${dots(meta)}</span>
      <button type="button" class="cl-row-act" data-file="${esc(f.id)}" data-download aria-label="Download ${esc(f.name)}">Download</button>
    </li>`;
  }

  // Up-right "opens elsewhere" arrow, drawn: a typed ↗ shows as an emoji on phones.
  const OUT_ARROW = '<svg class="cl-out" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>';

  function linkRow(l) {
    return `<li class="cl-row">
      ${isUrl(l.url)
        ? `<a class="cl-row-name" href="${esc(l.url)}" target="_blank" rel="noopener">${txt(l.label)} ${OUT_ARROW}</a>`
        : `<span class="cl-row-name">${txt(l.label)}</span>`}
      <span class="cl-row-meta">${dots([l.note ? txt(l.note) : '', isUrl(l.url) ? esc(l.url.replace(/^https?:\/\//, '').replace(/\/$/, '')) : txt(l.url)])}</span>
    </li>`;
  }

  // A client-facing locked page, built from client.json "pages".
  // A card, not a row: it's what the client sees, so it sits above the notes.
  // An outside link whose url is still a [placeholder] shows as a dashed card, not a link.
  const pageRow = p => `<li class="cl-card">
      ${p.external && !isUrl(p.url)
        ? `<span class="cl-card-ph"><span>${txt(p.title)}</span><span class="cl-card-arrow">${txt(p.url)}</span></span>`
        : `<a href="${esc(p.url)}" target="_blank" rel="noopener"><span>${txt(p.title)}</span><span class="cl-card-arrow" aria-hidden="true">${OUT_ARROW}</span></a>`}
    </li>`;

  const rows = items => `<ul class="cl-rows">${items.join('')}</ul>`;

  // A markdown doc's PDF (Contract.md → Contract.pdf, Contract (signed).pdf) downloads
  // from the doc's own page, so it isn't listed separately.
  const mdBase = f => f.rel.replace(/\.md$/i, '');
  const isPdfOf = (p, base) => p.ext === 'pdf' && p.rel.startsWith(base) && /^( \([^)/]*\))?\.pdf$/i.test(p.rel.slice(base.length));
  function pdfIn(files, base) {
    const pdfs = files.filter(p => !p.archived && isPdfOf(p, base));
    return pdfs.find(p => p.rel === `${base} (signed).pdf`) || pdfs.find(p => p.rel === `${base}.pdf`) || pdfs[0];
  }
  const pdfFor = (c, f) => pdfIn(c.files, mdBase(f));

  // In Docs, a markdown doc with a PDF (the contract) is listed as its PDF, under
  // the doc's name: it opens straight to what was sent or signed.
  function docsRows(expected, files) {
    const all = files.filter(f => f.section === 'docs' && !f.archived);
    const bases = all.filter(f => f.ext === 'md').map(mdBase);
    const docs = all.filter(f => !bases.some(b => isPdfOf(f, b))).map(f => {
      const pdf = f.ext === 'md' && pdfIn(all, mdBase(f));
      return pdf ? { ...pdf, name: f.name, signed: pdf.rel.endsWith(' (signed).pdf') } : f;
    });
    const matched = new Set();
    const out = expected.map(label => {
      const hits = docs.filter(f => f.name.toLowerCase().startsWith(label.toLowerCase()));
      hits.forEach(f => matched.add(f));
      return hits.length ? hits.map(fileRow).join('') :
        `<li class="cl-row is-missing"><span class="cl-row-name"><span class="ph">${esc(label)}</span></span>
         <span class="cl-row-meta">Not added yet</span></li>`;
    });
    return out.concat(docs.filter(f => !matched.has(f)).map(fileRow));
  }

  // The contact's name and email are written in place, like the client's
  // name. A [stand-in] from the template reads as an empty field.
  const filled = s => (s && !/^\[.*\]$/.test(String(s).trim()) ? String(s) : '');
  const mailOf = c => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(filled(c.contact?.email)) ? c.contact.email : '';
  function contactLine(c) {
    const field = (k, label) => {
      const v = filled(c.contact?.[k]);
      return `<input class="cl-contact-input" ${k === 'email' ? 'type="email" inputmode="email"' : 'type="text"'} data-slug="${esc(c.slug)}" data-key="${k}"
        value="${esc(v)}" placeholder="${label}" aria-label="Contact’s ${label.toLowerCase()}" size="${Math.max(v.length, label.length) + 1}"
        spellcheck="false" autocomplete="off" enterkeyhint="done" />`;
    };
    const bits = [field('name', 'Name')];
    if (c.contact?.role) bits.push(txt(c.contact.role));
    bits.push(field('email', 'Email'));
    // The fields are boxes a line can break around, so each dot is held to
    // the item after it. On phones the email takes a line of its own, and
    // its dot goes (clients.css).
    const last = bits.length - 1;
    return bits.map((b, i) => i ? `<span class="cl-nw${i === last ? ' cl-contact-email' : ''}"><span class="cl-sep">·\u00a0</span>${b}</span>` : b).join(' ');
  }
  // The person icon, which writes to the contact once there's an email.
  const contactIcon = c => {
    const mail = mailOf(c);
    return `<a class="cl-ico cl-contact-mail" data-slug="${esc(c.slug)}" ${mail ? `href="mailto:${esc(mail)}"` : 'aria-disabled="true"'} aria-label="Email the contact" title="Email">${CONTACT_ICON}</a>`;
  };
  const contactRow = (c, cls) => `<p class="cl-meta ${cls} cl-iconed">${contactIcon(c)}<span>${contactLine(c)}</span></p>`;

  // A client's line on the board: its status alone, changeable in place.
  // Hours and money are totalled in the figures above and listed under the
  // time button.
  const timeLine = c => statusPick(c, 'board');

  /* —— Status ——
     Where a client stands, in one word: a lead not yet signed, active work,
     waiting on the client, or done (finished, still on the board until it's
     archived). A pill beside the time on the board and at the head of the
     open client; either one sets it, and every copy follows. */
  const STATUS = { lead: 'Lead', active: 'Active', waiting: 'Waiting', done: 'Done' };
  const statusOf = c => STATUS[c.status] ? c.status : 'active';
  // The colour rides on data-status (clients.css), on the pill and on each
  // row of its menu alike. The pill is a button; its id (where it sits, and
  // whose it is) lets a redraw hand focus back to it.
  const statusLabel = (c, s) => `Status of ${c.name}: ${STATUS[s]}`;
  const statusPick = (c, where) => `<button type="button" class="cl-status" id="cl-st-${where}-${esc(c.slug)}" data-slug="${esc(c.slug)}" data-status="${statusOf(c)}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(statusLabel(c, statusOf(c)))}"><span class="cl-status-word">${STATUS[statusOf(c)]}</span>${CHEVRON}</button>`;

  /* One menu serves every pill. It lives on <body>, outside the board, so
     a redraw never takes it away, and opens in the top layer (the Popover
     API), so no scrolling panel clips it. The popover brings its own light
     dismiss and Escape; the rest of the keys are below. */
  const CHECK = '<svg class="cl-status-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 12.5l4 4 9-9"/></svg>';
  const statusMenu = document.createElement('div');
  statusMenu.className = 'cl-status-menu';
  statusMenu.popover = 'auto';
  statusMenu.setAttribute('role', 'menu');
  statusMenu.innerHTML = Object.entries(STATUS).map(([k, v]) =>
    `<button type="button" class="cl-status-opt" role="menuitemradio" data-status="${k}" aria-checked="false" tabindex="-1"><span class="cl-status-dot" aria-hidden="true"></span><span>${v}</span>${CHECK}</button>`).join('');
  document.body.append(statusMenu);
  const statusOpts = [...statusMenu.querySelectorAll('.cl-status-opt')];
  let statusFrom = null, statusShut = { pill: null, at: 0 };
  const statusOpen = () => statusMenu.matches(':popover-open');

  // Under the pill, its left edge on the pill's; above it when the window
  // has no room below; never past the window's sides.
  function placeStatus() {
    const r = statusFrom.getBoundingClientRect(), m = statusMenu.getBoundingClientRect();
    const gap = 6, edge = 8;
    const up = r.bottom + gap + m.height > innerHeight - edge && r.top - gap - m.height >= edge;
    statusMenu.classList.toggle('is-up', up);
    statusMenu.style.top = (up ? r.top - gap - m.height : r.bottom + gap) + 'px';
    statusMenu.style.left = Math.max(edge, Math.min(r.left, innerWidth - m.width - edge)) + 'px';
  }

  function openStatus(pill, at) {
    const cur = pill.dataset.status;
    statusFrom = pill;
    statusMenu.setAttribute('aria-label', pill.getAttribute('aria-label').replace(/:.*/, ''));
    statusOpts.forEach(o => o.setAttribute('aria-checked', o.dataset.status === cur));
    statusMenu.showPopover();
    pill.setAttribute('aria-expanded', 'true');
    placeStatus();
    const i = at === 'first' ? 0 : at === 'last' ? statusOpts.length - 1 : statusOpts.findIndex(o => o.dataset.status === cur);
    statusOpts[Math.max(0, i)].focus({ preventScroll: true });
  }

  // Closing by a choice, Escape or Tab hands focus back to the pill (or its
  // redrawn twin); a tap elsewhere leaves focus where the tap put it.
  statusMenu.addEventListener('beforetoggle', e => {
    if (e.newState !== 'closed' || !statusFrom) return;
    const pill = statusFrom.isConnected ? statusFrom : document.getElementById(statusFrom.id);
    statusFrom.setAttribute('aria-expanded', 'false');
    pill?.setAttribute('aria-expanded', 'false');
    statusShut = { pill: statusFrom.id, at: performance.now() };
    if (statusMenu.contains(document.activeElement)) requestAnimationFrame(() => pill?.focus({ preventScroll: true }));
  });
  const closeStatus = () => { if (statusOpen()) statusMenu.hidePopover(); };
  addEventListener('resize', closeStatus);
  addEventListener('scroll', closeStatus, { capture: true, passive: true });

  app.addEventListener('click', e => {
    const pill = e.target.closest('.cl-status');
    if (!pill || pill.getAttribute('aria-busy') === 'true') return;
    // A tap on the open pill closes the menu (the light dismiss, a moment
    // before this click) and shouldn't open it again.
    if (statusShut.pill === pill.id && performance.now() - statusShut.at < 300) return;
    openStatus(pill);
  });
  app.addEventListener('keydown', e => {
    const pill = e.target.closest('.cl-status');
    if (!pill || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    if (pill.getAttribute('aria-busy') !== 'true') openStatus(pill, e.key === 'ArrowUp' ? 'last' : null);
  });

  statusMenu.addEventListener('keydown', e => {
    const i = statusOpts.indexOf(document.activeElement), n = statusOpts.length;
    let to = null;
    if (e.key === 'ArrowDown') to = (i + 1) % n;
    else if (e.key === 'ArrowUp') to = (i - 1 + n) % n;
    else if (e.key === 'Home' || e.key === 'PageUp') to = 0;
    else if (e.key === 'End' || e.key === 'PageDown') to = n - 1;
    else if (e.key === 'Tab') { e.preventDefault(); statusMenu.hidePopover(); return; }
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      // A letter jumps to the status it starts.
      const k = e.key.toLowerCase();
      to = statusOpts.findIndex(o => o.textContent.trim().toLowerCase().startsWith(k));
      if (to < 0) to = null;
    }
    if (to === null) return;
    e.preventDefault();
    statusOpts[to].focus({ preventScroll: true });
  });
  statusMenu.addEventListener('pointermove', e => {
    // The pointer and the keys share one highlight: the row under the pointer
    // takes focus, so the arrows carry on from it.
    const o = e.target.closest('.cl-status-opt');
    if (o && document.activeElement !== o) o.focus({ preventScroll: true });
  });
  statusMenu.addEventListener('click', e => {
    const o = e.target.closest('.cl-status-opt');
    if (!o || !statusFrom) return;
    const { slug } = statusFrom.dataset;
    statusMenu.hidePopover();
    setStatus(slug, o.dataset.status);
  });

  async function setStatus(slug, status) {
    const c = studio.clients.find(x => x.slug === slug);
    if (!c || !STATUS[status]) return;
    const was = statusOf(c);
    if (status === was) return;
    const pills = () => app.querySelectorAll(`.cl-status[data-slug="${CSS.escape(slug)}"]`);
    const show = s => pills().forEach(p => {
      p.dataset.status = s;
      p.querySelector('.cl-status-word').textContent = STATUS[s];
      p.setAttribute('aria-label', statusLabel(c, s));
    });
    show(status);
    pills().forEach(p => { p.setAttribute('aria-busy', 'true'); p.removeAttribute('title'); });
    try {
      await saveClient({ slug, op: 'status', status });
    } catch { show(was); pills().forEach(p => { p.title = 'Couldn’t save. Try again'; }); }
    finally { pills().forEach(p => p.removeAttribute('aria-busy')); }
  }

  /* —— Time inbox ——
     The site is static, so time logged here goes to a secret gist that
     every device reads: the laptop sees what the phone logged. The gist
     holds only ciphertext; its key and a gists-only token come sealed in
     the studio payload. The next build moves new entries into PM/time.csv
     and lists their ids in studio.ingested, so nothing counts twice. */
  let inboxEntries = [];
  const toB64 = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
  const INBOX_FILE = 'time.json';

  async function inboxCall(method, body) {
    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(studio.inbox.gist)}`, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${studio.inbox.token}`, Accept: 'application/vnd.github+json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error('GitHub ' + res.status);
    return res.json();
  }
  const inboxKey = () => crypto.subtle.importKey('raw', fromB64(studio.inbox.key), 'AES-GCM', false, ['encrypt', 'decrypt']);

  // One sealed file from the gist, opened; `fallback` if it isn't there yet.
  async function sealedFile(gist, name, fallback) {
    const f = gist.files?.[name];
    if (!f) return fallback;
    const box = JSON.parse((f.truncated ? await (await fetch(f.raw_url, { cache: 'no-store' })).text() : f.content) || '{}');
    if (!box.ct) return fallback;
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, await inboxKey(), fromB64(box.ct))));
  }
  const inboxRead = async (gist) => sealedFile(gist || await inboxCall('GET'), INBOX_FILE, []);

  // Takes time other devices logged. Redraws only if something changed and
  // nothing is mid-edit; otherwise the next redraw shows it.
  async function pullTime(gist) {
    let list;
    try { list = await inboxRead(gist); } catch (err) { console.warn('Time inbox:', err.message); return; }
    if (JSON.stringify(list) === JSON.stringify(inboxEntries)) return;
    inboxEntries = list;
    applyInbox();
    if (!app.querySelector('.cl-status[aria-expanded="true"], .cl-log.is-open, .cl-log-input:focus, .cl-pop-edit, .cl-contact-input:focus')) route(true);
  }

  async function inboxAdd(entry) {
    const list = await inboxRead();          // the latest, from every device
    list.push(entry);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await inboxKey(), enc.encode(JSON.stringify(list))));
    await inboxCall('PATCH', { files: { [INBOX_FILE]: { content: JSON.stringify({ v: 1, iv: toB64(iv), ct: toB64(ct) }) } } });
    inboxEntries = list;
  }

  // The time and names as built, before the inbox is laid over them.
  let baseTime = new Map(), baseNames = new Map();
  const keepBase = () => {
    baseTime = new Map(studio.clients.map(c => [c.slug, c.time.map(t => ({ ...t }))]));
    baseNames = new Map(studio.clients.map(c => [c.slug, { name: c.name, archived: !!c.archived, status: c.status || 'active', contact: { ...(c.contact || {}) } }]));
    applyClients();
  };

  /* —— Clients added or renamed here ——
     Sealed into clients.json in the same gist: { id, slug, name }. A slug
     that's already a client renames it; a new one is a client from the
     _Client template, shown at once with its blanks and given its folder
     by the next build. { id, slug, op } archives, restores or deletes one:
     archived clients sit in the Archive under the board, and only there
     can one be deleted (the build moves its folder to _clients/_deleted/).
     { id, slug, op: 'contact', contact: { name } or { email } } changes the
     contact, which the build writes into client.json. { id, slug, op: 'status',
     status } sets where the client stands (see STATUS). */
  const CLIENTS_FILE = 'clients.json';
  let clientEntries = [];
  const slugOf = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  function newClient(e) {
    const t = studio.template || {};
    return {
      name: e.name, slug: e.slug, folder: e.name, pending: true, status: 'active',
      contact: { ...(t.contact || {}) }, billing: { ...(t.billing || {}) },
      projects: (t.projects || []).map(p => ({ ...p, hours: 0 })),
      files: [], time: [], docsExpected: t.docs?.expected || [],
      links: (t.links || []).map(l => ({ ...l })), pages: [],
    };
  }

  function applyClients() {
    const skip = new Set(studio.ingested || []);
    studio.clients = studio.clients.filter(c => !c.pending);
    studio.clients.forEach(c => { const b = baseNames.get(c.slug); if (b) { c.name = b.name; c.archived = b.archived; c.status = b.status; c.contact = { ...b.contact }; } });
    for (const e of clientEntries) {
      if (skip.has(e.id)) continue;
      const c = studio.clients.find(x => x.slug === e.slug);
      if (e.op === 'delete') studio.clients = studio.clients.filter(x => x !== c);
      else if (e.op === 'archive' || e.op === 'restore') { if (c) c.archived = e.op === 'archive'; }
      else if (e.op === 'contact') { if (c) c.contact = { ...c.contact, ...e.contact }; }
      else if (e.op === 'status') { if (c && STATUS[e.status]) c.status = e.status; }
      else if (c) c.name = e.name;
      else studio.clients.push(newClient(e));
    }
  }

  async function pullClients(gist) {
    let list;
    try { list = await sealedFile(gist, CLIENTS_FILE, []); } catch (err) { console.warn('Clients:', err.message); return false; }
    if (JSON.stringify(list) === JSON.stringify(clientEntries)) return false;
    clientEntries = list;
    applyClients();
    return true;
  }

  // Adds or renames a client: through the gist, or the local server.
  async function saveClient(fields) {
    const entry = { id: crypto.randomUUID(), ...fields };
    if (studio.inbox) {
      const gist = await inboxCall('GET');
      const list = await sealedFile(gist, CLIENTS_FILE, []);
      list.push(entry);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await inboxKey(), enc.encode(JSON.stringify(list))));
      await inboxCall('PATCH', { files: { [CLIENTS_FILE]: { content: JSON.stringify({ v: 1, iv: toB64(iv), ct: toB64(ct) }) } } });
      clientEntries = list;
      applyClients();
      applyInbox();
      return;
    }
    let res;
    try { res = await fetch('/clients/api/client', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry) }); }
    catch { throw new Error('Can’t save here. Copy _clients/_Client and rebuild.'); }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || 'Can’t save here. Copy _clients/_Client and rebuild.');
    studio = await openJSON(session.id, session.key);
    keepBase();
  }

  // The blank client at the foot of the board: its name is the field.
  const newClientRow = () => `
        <section class="cl-section cl-client cl-new">
          <form class="cl-new-head" autocomplete="off">
            <h2 class="cl-h2 cl-new-title"><label class="cl-new-plus" for="cl-new-name" aria-hidden="true">+</label><input class="cl-title-input" id="cl-new-name" name="name" placeholder="New client"
              aria-label="New client’s name. Press Enter to add it" spellcheck="false" enterkeyhint="done" /></h2>
            <span class="cl-meta cl-new-msg" role="status" aria-live="polite"></span>
          </form>
        </section>`;

  function wireNewClient() {
    const form = app.querySelector('.cl-new-head');
    if (!form) return;
    const input = form.querySelector('input'), msg = form.querySelector('.cl-new-msg');
    input.addEventListener('input', () => { msg.textContent = input.value.trim() ? 'Enter to add' : ''; });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const name = input.value.trim(), slug = slugOf(name);
      if (!slug) return;
      if (studio.clients.some(c => c.slug === slug)) { msg.textContent = 'Already a client'; return; }
      input.disabled = true; msg.textContent = 'Adding…';
      try {
        await saveClient({ slug, name });
        // Phones unfold it; desktop opens it in the panel.
        if (!wide.matches) localStorage.setItem(OPEN, JSON.stringify([...new Set([...openClients(), slug])]));
        boardUp = false;
        location.hash = '#/' + slug;
        route();
        if (wide.matches) { focusPanel = true; syncPanel(); }
      } catch (err) {
        input.disabled = false; msg.textContent = err.message || 'Couldn’t add it. Try again.';
      }
    });
  }

  /* —— Archive ——
     Under the board, folded until opened (remembered on this device):
     archived clients in the same rows as the rest. Open one to restore it,
     or to delete it, which asks once more before it goes. Delete is only
     offered to an archived client. */
  const ARCHIVE_OPEN = 'za-clients-archive';
  const archiveBlock = (row, linked) => {
    const gone = studio.clients.filter(c => c.archived);
    if (!gone.length) return '';
    const open = localStorage.getItem(ARCHIVE_OPEN) === '1' || gone.some(c => c.slug === linked);
    return `<div class="cl-archive">
        <h3 class="cl-h3 cl-archive-head"><button type="button" class="cl-archive-toggle" aria-expanded="${open}" aria-controls="cl-archive-list">
          Archive <span class="cl-archive-count">${gone.length}</span>${CHEVRON}</button></h3>
        <div class="cl-archive-list" id="cl-archive-list" ${open ? '' : 'hidden'}>${gone.map(row).join('')}</div>
      </div>`;
  };
  const CHEVRON = '<svg class="cl-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10l4 4 4-4"/></svg>';

  app.addEventListener('click', e => {
    const t = e.target.closest('.cl-archive-toggle');
    if (!t) return;
    const show = t.getAttribute('aria-expanded') !== 'true';
    t.setAttribute('aria-expanded', show);
    localStorage.setItem(ARCHIVE_OPEN, show ? '1' : '0');
    slide(document.getElementById('cl-archive-list'), show);
  });

  // The buttons beside the panel's close: archive, or for an archived
  // client restore and delete.
  const panelActs = c => !c ? '' : c.archived
    ? `<button type="button" class="cl-panel-icon" data-client-op="restore" data-slug="${esc(c.slug)}" aria-label="Restore ${esc(c.name)}" title="Restore">${RESTORE_ICON}</button>
       <button type="button" class="cl-panel-icon" data-client-op="delete" data-slug="${esc(c.slug)}" aria-label="Delete ${esc(c.name)}" title="Delete">${BIN_ICON}</button>`
    : `<button type="button" class="cl-panel-icon" data-client-op="archive" data-slug="${esc(c.slug)}" aria-label="Archive ${esc(c.name)}" title="Archive">${ARCHIVE_ICON}</button>`;

  app.addEventListener('click', async e => {
    const btn = e.target.closest('[data-client-op]');
    if (!btn || btn.disabled) return;
    const { clientOp: op, slug } = btn.dataset;
    const c = studio.clients.find(x => x.slug === slug);
    if (!c) return;
    // Delete takes a second tap, and only for an archived client.
    if (op === 'delete') {
      if (!c.archived) return;
      if (!confirmTap(btn, 'Delete for good?')) return;
    }
    btn.disabled = true;
    try {
      await saveClient({ slug, op });
      if (op !== 'restore' && panelSlug === slug) { returnTo = null; location.replace('#/'); }
      route(true);
    } catch (err) {
      btn.disabled = false;
      btn.title = 'Couldn’t save. Try again';
    }
  });

  // A delete asks once more: the button turns into its question, in full
  // ink, for a few seconds. True on the second tap.
  function confirmTap(btn, ask) {
    if (btn.classList.contains('is-confirm')) return true;
    const was = btn.innerHTML;
    btn.classList.add('is-confirm'); btn.textContent = ask;
    setTimeout(() => { if (btn.isConnected && !btn.disabled) { btn.classList.remove('is-confirm'); btn.innerHTML = was; } }, 4000);
    return false;
  }

  // A field as wide as what's in it (or its placeholder): the character
  // count the size attribute goes by leaves a gap after a name in this face.
  // Exactly the text's width, so the space before the dot after it matches
  // the others; the 1px the caret needs at the end hangs into that space
  // (clients.css pulls the next word back by it).
  const ruler = document.createElement('canvas').getContext('2d');
  function fitField(input) {
    const cs = getComputedStyle(input);
    ruler.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const text = input.value || input.placeholder;
    input.style.width = (ruler.measureText(text).width + 1).toFixed(2) + 'px';
  }
  const refitFields = () => app.querySelectorAll('.cl-contact-input').forEach(fitField);
  document.fonts?.ready.then(refitFields);
  document.fonts?.addEventListener('loadingdone', refitFields);

  // A client's name, at the head of its panel, is written in place too.
  function wireTitle(root) {
    const input = root.querySelector('.cl-panel-title .cl-title-input');
    if (!input) return;
    const slug = input.dataset.slug;
    const commit = async () => {
      const c = studio.clients.find(x => x.slug === slug);
      const name = input.value.trim();
      if (!c || !name) { input.value = c?.name || ''; return; }
      if (name === c.name) return;
      try {
        await saveClient({ slug, name });
        const t = app.querySelector(`.cl-drop-toggle[data-slug="${CSS.escape(slug)}"]`);
        if (t) t.textContent = name;
        document.getElementById('cl-panel')?.setAttribute('aria-label', name);
      } catch { input.value = c.name; }
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { e.stopPropagation(); input.value = studio.clients.find(x => x.slug === slug)?.name || ''; input.blur(); }
    });
    input.addEventListener('change', commit);
  }
  // The contact's name and email: saved when the field is left (or Enter),
  // through the same entries as a rename. Escape puts it back.
  function wireContact(root) {
    root.querySelectorAll('.cl-contact-input').forEach(input => {
      const { slug, key } = input.dataset;
      const now = () => filled(studio.clients.find(x => x.slug === slug)?.contact?.[key]);
      const size = () => fitField(input);
      size();
      input.addEventListener('input', size);
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
        if (e.key === 'Escape') { e.stopPropagation(); input.value = now(); size(); input.blur(); }
      });
      input.addEventListener('change', async () => {
        const value = input.value.trim(), was = now();
        input.value = value; size();
        if (value === was) return;
        if (key === 'email' && value && !input.checkValidity()) { input.title = 'That doesn’t look like an email'; return; }
        input.title = '';
        try {
          await saveClient({ slug, op: 'contact', contact: { [key]: value } });
          const c = studio.clients.find(x => x.slug === slug);
          // Other copies of the same field (board and panel), and the mail link.
          app.querySelectorAll(`.cl-contact-input[data-slug="${CSS.escape(slug)}"][data-key="${key}"]`).forEach(o => { if (o !== input) { o.value = value; fitField(o); } });
          app.querySelectorAll(`.cl-contact-mail[data-slug="${CSS.escape(slug)}"]`).forEach(a => {
            const mail = c && mailOf(c);
            if (mail) { a.href = 'mailto:' + mail; a.removeAttribute('aria-disabled'); }
            else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); }
          });
        } catch { input.value = was; size(); input.title = 'Couldn’t save. Try again'; }
      });
    });
  }
  const ofProject = (c, p) => t => t.project === p.id || (!t.project && c.projects.length === 1);

  // Lays inbox entries the build hasn't taken yet over the built time, in
  // order: new entries are added; an entry with `edit` changes or deletes
  // the entry it names.
  function applyInbox() {
    const skip = new Set(studio.ingested || []);
    for (const c of studio.clients) {
      let list = (baseTime.get(c.slug) || []).map(t => ({ ...t }));
      for (const e of inboxEntries) {
        if (e.client !== c.slug || skip.has(e.id)) continue;
        if (e.edit) {
          const t = list.find(x => x.id === e.edit);
          if (!t) continue;
          if (e.deleted) list = list.filter(x => x !== t);
          else Object.assign(t, { date: e.date || t.date, hours: e.hours, task: e.task ?? t.task });
        } else if (!list.some(t => t.id === e.id)) {
          list.push({ date: e.date, hours: e.hours, project: e.project, task: e.task || '', invoice: '', id: e.id });
        }
      }
      c.time = list.sort((a, b) => b.date.localeCompare(a.date));
      c.projects.forEach(p => { p.hours = sum(c.time.filter(ofProject(c, p))); });
    }
  }

  /* —— Notes ——
     One running note per client, beside its files on the board. It saves
     itself a moment after you stop typing, sealed into notes.json in the
     same secret gist as the time inbox, so every device sees the same
     text. Without the inbox it keeps to this browser. Coming back to the
     tab pulls what other devices wrote, unless you're mid-edit. */
  const NOTES_FILE = 'notes.json';
  const NOTES_LOCAL = 'za-clients-notes';
  let notes = (() => { try { return JSON.parse(localStorage.getItem(NOTES_LOCAL) || '{}'); } catch { return {}; } })();
  const noteTimers = {};

  const notesRead = async (gist) => sealedFile(gist || await inboxCall('GET'), NOTES_FILE, {});

  async function notesWrite(slug) {
    const mine = notes[slug];
    if (!studio.inbox) return;
    const all = await notesRead();           // keep other clients' notes from other devices
    all[slug] = mine;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await inboxKey(), enc.encode(JSON.stringify(all))));
    await inboxCall('PATCH', { files: { [NOTES_FILE]: { content: JSON.stringify({ v: 1, iv: toB64(iv), ct: toB64(ct) }) } } });
    notes = { ...all, ...notes, [slug]: mine };
  }

  // A client's notes are one text. They used to be two: a description per
  // project ("bio:<client>:<project>", the client.json summary until
  // edited) and the running notes (under the client). Until the one text is
  // first saved (marked merged), it's put together from those, descriptions
  // first; those entries are left as they were, never written over.
  function noteText(c) {
    const own = notes[c.slug];
    if (own?.merged) return own.text || '';
    const many = c.projects.length > 1;
    const bios = c.projects.map(p => {
      // An emptied description falls back to the summary: the old box saved
      // a blank when it was cleared, which hid the summary for good.
      const text = (notes[`bio:${c.slug}:${p.id}`]?.text?.trim() || filled(p.summary) || '').trim();
      const name = p.title.replace(/\[|\]/g, '');
      return text && many ? `${name}: ${text}` : text;
    });
    return [...bios, (own?.text || '').trim()].filter(Boolean).join('\n\n');
  }

  const keepNotesLocal = () => localStorage.setItem(NOTES_LOCAL, JSON.stringify(notes));
  const savedAt = n => n?.updated ? 'Saved ' + new Date(n.updated).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';


  // Grows the box to fit what's written.
  // Measuring collapses it for a moment, so hold the page where it was.
  const fit = t => { const y = scrollY; t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; if (scrollY !== y) scrollTo(0, y); };

  function wireNotes(root = app) {
    root.querySelectorAll('.cl-notes-text').forEach(t => {
      const slug = t.dataset.slug;
      const msg = t.closest('.cl-notes').querySelector('.cl-notes-msg');
      requestAnimationFrame(() => fit(t));
      t.addEventListener('input', () => {
        fit(t);
        notes[slug] = { text: t.value, updated: Date.now(), merged: true };
        keepNotesLocal();
        msg.textContent = 'Editing…';
        clearTimeout(noteTimers[slug]);
        noteTimers[slug] = setTimeout(async () => {
          if (!studio.inbox) { msg.textContent = savedAt(notes[slug]); delete noteTimers[slug]; return; }
          msg.textContent = 'Saving…';
          try { await notesWrite(slug); keepNotesLocal(); msg.textContent = savedAt(notes[slug]); delete noteTimers[slug]; }
          catch { msg.textContent = 'Not synced yet. Saved here, will retry'; noteTimers[slug] = setTimeout(() => t.dispatchEvent(new Event('input')), 15000); }
        }, 900);
      });
    });
  }

  // Takes notes from other devices, newest wins, and fills any box not being edited.
  async function pullNotes(gist) {
    if (!studio.inbox) return;
    let all;
    try { all = await notesRead(gist); } catch (err) { console.warn('Notes:', err.message); return; }
    for (const [slug, n] of Object.entries(all)) {
      if (noteTimers[slug] && notes[slug] && notes[slug].updated >= (n?.updated || 0)) continue;
      if ((n?.updated || 0) <= (notes[slug]?.updated || 0)) continue;
      notes[slug] = n;
    }
    keepNotesLocal();
    // Refill every box not being written in.
    app.querySelectorAll('.cl-notes-text').forEach(t => {
      const c = studio.clients.find(x => x.slug === t.dataset.slug);
      if (!c || document.activeElement === t || noteTimers[c.slug]) return;
      const text = noteText(c);
      if (t.value !== text) { t.value = text; fit(t); }
      t.closest('.cl-notes').querySelector('.cl-notes-msg').textContent = savedAt(notes[c.slug]);
    });
  }
  // Everything other devices wrote, from one read of the gist: on sign-in,
  // and whenever this tab comes back into view.
  async function pullAll() {
    if (!studio?.inbox) return;
    let gist;
    try { gist = await inboxCall('GET'); } catch (err) { console.warn('Inbox:', err.message); return; }
    if (await pullClients(gist)) {
      applyInbox();
      if (!app.querySelector('.cl-status[aria-expanded="true"], .cl-log.is-open, .cl-log-input:focus, .cl-pop-edit, .cl-title-input:focus, .cl-contact-input:focus')) route(true);
    }
    await pullTime(gist);
    await pullNotes(gist);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pullAll(); });

  /* —— Logging time ——
     One small field per project: "30m", or "30m copy edits" with a note.
     Enter saves to the time inbox, from any device. Without one (no token
     in _keys.json yet) it posts to the local server
     (node scripts/build-clients.mjs serve), and failing that copies the
     `log` command. */
  // "1h 30m copy edits" → { duration: "1h30m", hours: 1.5, task: "copy edits" }
  function splitEntry(value) {
    const words = value.trim().split(/\s+/);
    for (let k = Math.min(3, words.length); k > 0; k--) {
      const duration = words.slice(0, k).join('');
      const hours = parseDuration(duration);
      if (hours > 0 && hours <= 24) return { duration, hours, task: words.slice(k).join(' ') };
    }
    return null;
  }

  // A clock with a small plus at its shoulder: add time.
  const LOG_ICON = '<svg class="cl-log-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.9 10.6A7.5 7.5 0 1 0 13.4 19.4"/><path d="M11 8v4l2.5 1.5"/><path d="M18 14.5v5M15.5 17h5"/></svg>';
  // On the board a client with several projects gets one field each, so the
  // field names its project; elsewhere a label above it does.
  const quickLog = (c, p, named = false) => `<form class="cl-log" data-client="${esc(c.slug)}" data-project="${esc(p.id)}" autocomplete="off">
      <span class="cl-log-field"><input class="cl-log-input" name="entry" placeholder="${named ? esc(p.title.replace(/\[|\]/g, '')) + ': ' : ''}30m, then a note" title="Log time${named ? ' to ' + esc(p.title.replace(/\[|\]/g, '')) : ''}" spellcheck="false" enterkeyhint="done"
        aria-label="Log time to ${esc(p.title.replace(/\[|\]/g, ''))}, like 30m or 1h30m, with an optional note after it" />${LOG_ICON}</span>
      <span class="cl-log-msg" role="status" aria-live="polite"></span>
      <div class="cl-pop" hidden></div>
    </form>`;

  /* —— Past entries ——
     Tapping "+ time" opens the project's entries under the field, like
     ClickUp: newest first, each with a pencil to change its date, length or
     note and a bin to delete it (asking once more). Billed entries are
     locked. */
  function entryRow(t) {
    const locked = t.invoice || !t.id;
    return `<li class="cl-pop-row" data-id="${esc(t.id || '')}">
      <span class="cl-pop-date">${esc(isDate(t.date) ? toDate(t.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : t.date)}</span>
      <span class="cl-pop-task">${t.task ? esc(t.task) : '<span class="cl-muted">No note</span>'}${t.invoice ? ` <span class="cl-muted">– ${esc(t.invoice)}</span>` : ''}</span>
      <span class="cl-pop-dur">${fmtDur(t.hours)}</span>
      <span class="cl-pop-icons">${locked ? '' : `
        <button type="button" class="cl-pop-icon" data-act="edit" aria-label="Edit this entry" title="Edit">${PENCIL_ICON}</button>
        <button type="button" class="cl-pop-icon" data-act="delete" aria-label="Delete this entry" title="Delete">${BIN_ICON}</button>`}</span>
    </li>`;
  }

  function entryEditor(t) {
    return `<li class="cl-pop-edit" data-id="${esc(t.id)}">
      <div class="cl-pop-fields">
        <input type="date" name="date" value="${esc(t.date)}" aria-label="Date" />
        <input name="dur" value="${esc(fmtDur(t.hours))}" aria-label="Time, like 30m or 1h30m" spellcheck="false" />
      </div>
      <input name="task" value="${esc(t.task)}" placeholder="Note" aria-label="Note" />
      <div class="cl-pop-acts">
        <span><button type="button" data-act="cancel" class="cl-link">Cancel</button>
        <button type="button" data-act="save" class="cl-pop-save">Save</button></span>
      </div>
      <p class="cl-pop-msg" role="status" aria-live="polite"></p>
    </li>`;
  }

  function fillPop(form, editing = '') {
    const pop = form.querySelector('.cl-pop');
    const c = studio.clients.find(x => x.slug === form.dataset.client);
    const p = c.projects.find(x => x.id === form.dataset.project);
    const list = c.time.filter(ofProject(c, p));
    pop.innerHTML = list.length
      ? `<p class="cl-pop-head"><span>Time entries</span><span>${fmtDur(sum(list))}</span></p>
         <ul class="cl-pop-list">${list.map(t => t.id && t.id === editing ? entryEditor(t) : entryRow(t)).join('')}</ul>`
      : '<p class="cl-pop-head"><span>No time logged yet</span></p>';
    pop.hidden = false;
    form.classList.add('is-open');
    // Keep the sheet on screen.
    pop.style.left = '';
    const r = pop.getBoundingClientRect(), over = r.right - (document.documentElement.clientWidth - 16);
    if (over > 0) pop.style.left = `${pop.offsetLeft - over}px`;
    const ed = pop.querySelector('.cl-pop-edit input[name="dur"]');
    if (ed) ed.focus();
  }

  function closePops(except) {
    app.querySelectorAll('.cl-log.is-open').forEach(f => {
      if (f === except) return;
      f.classList.remove('is-open');
      f.querySelector('.cl-pop').hidden = true;
    });
  }
  document.addEventListener('pointerdown', e => {
    if (!e.target.closest?.('.cl-log')) closePops();
  });

  // Sends an edit or delete through the inbox, or the local server.
  async function saveEdit(op) {
    if (studio.inbox) {
      await inboxAdd({ id: crypto.randomUUID(), ...op });
      applyInbox();
      return;
    }
    let res;
    try { res = await fetch('/clients/api/time', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(op) }); }
    catch { throw new Error('Can’t edit here. Change the row in PM/time.csv.'); }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || 'Can’t edit here. Change the row in PM/time.csv.');
    studio = await openJSON(session.id, session.key);
    keepBase();
  }

  // Re-renders, then opens the same project's entries again.
  function reopen(slug, project, note) {
    route(true);
    const form = app.querySelector(`.cl-log[data-client="${CSS.escape(slug)}"][data-project="${CSS.escape(project)}"]`);
    if (!form) return;
    form.querySelector('.cl-pop').style.animation = 'none';   // it never closed, so it shouldn't arrive again
    fillPop(form);
    if (note) form.querySelector('.cl-log-msg').textContent = note;
  }

  function wirePop(form) {
    const pop = form.querySelector('.cl-pop');
    const { client, project } = form.dataset;
    pop.addEventListener('click', async ev => {
      const btn = ev.target.closest('[data-act]');
      const act = btn?.dataset.act;
      if (!act) return;
      const row = btn.closest('.cl-pop-row');
      if (row) {
        if (act === 'edit') { fillPop(form, row.dataset.id); return; }
        if (!confirmTap(btn, 'Delete?')) return;
        btn.disabled = true;
        try { await saveEdit({ client, edit: row.dataset.id, deleted: true }); reopen(client, project, 'Deleted'); }
        catch (err) { btn.disabled = false; btn.title = err.message.startsWith('Can’t') ? err.message : 'Couldn’t delete. Try again'; }
        return;
      }
      const li = ev.target.closest('.cl-pop-edit');
      const msg = li.querySelector('.cl-pop-msg');
      if (act === 'cancel') { fillPop(form); return; }
      let op;
      if (act === 'delete') op = { client, edit: li.dataset.id, deleted: true };
      else {
        const hours = parseDuration(li.querySelector('[name="dur"]').value);
        const date = li.querySelector('[name="date"]').value;
        if (!(hours > 0 && hours <= 24)) { msg.textContent = 'Time like 2h, .5h, 30m or 1h30m'; return; }
        if (!isDate(date)) { msg.textContent = 'Pick a date'; return; }
        op = { client, edit: li.dataset.id, date, hours: Math.round(hours * 100) / 100, task: li.querySelector('[name="task"]').value.trim() };
      }
      li.querySelectorAll('input, button').forEach(x => { x.disabled = true; });
      msg.textContent = 'Saving…';
      try {
        await saveEdit(op);
        reopen(client, project, act === 'delete' ? 'Deleted' : 'Saved');
      } catch (err) {
        li.querySelectorAll('input, button').forEach(x => { x.disabled = false; });
        msg.textContent = err.message.startsWith('Can’t') ? err.message : 'Couldn’t save. Check the connection and try again.';
      }
    });
    pop.addEventListener('keydown', ev => {
      const li = ev.target.closest('.cl-pop-edit');
      if (!li) return;
      if (ev.key === 'Enter') { ev.preventDefault(); li.querySelector('[data-act="save"]').click(); }
      if (ev.key === 'Escape') { ev.stopPropagation(); fillPop(form); }
    });
  }

  function wireQuickLog() {
    app.querySelectorAll('.cl-log').forEach(form => {
      const input = form.elements.entry;
      const msg = form.querySelector('.cl-log-msg');
      const say = t => { msg.textContent = t; };
      wirePop(form);
      // Tabbing past the field and its entries closes them. A pointer
      // outside is handled by the document listener.
      form.addEventListener('focusout', e => { if (e.relatedTarget && !form.contains(e.relatedTarget)) closePops(); });
      input.addEventListener('focus', () => { closePops(form); if (!form.classList.contains('is-open')) fillPop(form); });
      input.addEventListener('input', () => {
        const e = input.value.trim() && splitEntry(input.value);
        say(!input.value.trim() ? '' : e ? `= ${fmtHours(e.hours)}` : '2h, .5h, 30m…');
      });
      input.addEventListener('keydown', e => { if (e.key === 'Escape') { input.value = ''; say(''); closePops(); input.blur(); } });
      form.addEventListener('submit', async ev => {
        ev.preventDefault();
        const e = splitEntry(input.value);
        if (!e) { say('2h, .5h, 30m…'); return; }
        const c = studio.clients.find(x => x.slug === form.dataset.client);
        const entry = { client: c.slug, project: form.dataset.project, duration: e.duration, task: e.task };
        input.disabled = true;
        say('Saving…');
        const done = () => reopen(c.slug, entry.project, `Logged ${fmtDur(e.hours)}`);
        if (studio.inbox) {
          try {
            await inboxAdd({
              id: crypto.randomUUID(), date: new Date().toLocaleDateString('en-CA'),
              client: c.slug, project: entry.project, hours: Math.round(e.hours * 100) / 100, task: e.task || '',
            });
            applyInbox();
            done();
          } catch {
            say('Couldn’t save. Check the connection and try again.');
          } finally {
            input.disabled = false;
          }
          return;
        }
        let res = null;
        try {
          res = await fetch('/clients/api/time', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry) });
        } catch { /* no local server */ }
        try {
          if (res && res.ok) {
            studio = await openJSON(session.id, session.key);
            keepBase();
            done();
            return;
          }
          const body = res ? await res.json().catch(() => null) : null;
          if (res && res.status === 400 && body?.error) { say(body.error); return; }
          // The live site: hand over the command instead.
          const q = s => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
          const cmd = `node scripts/build-clients.mjs log ${q(c.slug)} ${e.duration} ${q(e.task || 'Time')}`
            + (c.projects.length > 1 ? ` --project ${entry.project}` : '');
          try { await navigator.clipboard.writeText(cmd); say('Can’t save here. Log command copied'); input.value = ''; }
          catch { say(`Can’t save here. Run: ${cmd}`); }
        } finally {
          input.disabled = false;
        }
      });
    });
  }

  function wireFiles(files, root = app) {
    const byId = Object.fromEntries(files.map(f => [f.id, f]));
    root.querySelectorAll('[data-file]').forEach(b => b.addEventListener('click', () =>
      openFile(byId[b.dataset.file], b.hasAttribute('data-download'), b)));
  }

  // A file that won't open says so in place, in its row's meta line (or on
  // the button itself), for a few seconds, and to screen readers through one
  // status line that outlives every redraw. The usual cause is a rebuild
  // since this page loaded, which a reload fixes.
  const announce = document.createElement('p');
  announce.className = 'sr-only';
  announce.setAttribute('role', 'status');
  main.append(announce);
  const fileNotes = new WeakMap();   // element → { was: its own text, timer }
  function fileError(btn) {
    const msg = 'Couldn’t open that. Reload the page and try again.';
    announce.textContent = msg;
    const el = btn?.closest('.cl-row')?.querySelector('.cl-row-meta') || btn;
    if (!el) return;
    const note = fileNotes.get(el) || { was: el.textContent };
    clearTimeout(note.timer);
    note.timer = setTimeout(() => {
      el.textContent = note.was;
      el.classList.remove('cl-error');
      fileNotes.delete(el);
      announce.textContent = '';
    }, 6000);
    fileNotes.set(el, note);
    el.textContent = msg;
    el.classList.add('cl-error');
  }

  async function openFile(f, download, btn) {
    if (!f) return;
    const viewable = !download && /^(application\/pdf|text\/(html|markdown|plain|csv)|image\/|video\/)/.test(f.type);
    // Open the tab now, while the click still counts as a user gesture.
    const win = viewable ? window.open('', '_blank') : null;
    if (win) { win.opener = null; win.document.title = 'Opening…'; }
    try {
      const bytes = await openBlob(f.id, f.key);
      const type = f.type;
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      if (win) win.location.href = url;
      else {
        const a = document.createElement('a');
        a.href = url; a.download = f.filename;
        document.body.append(a); a.click(); a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    } catch {
      if (win) win.close();
      fileError(btn);
    }
  }

  /* —— Every client ——
     Each client folds to its name and time; which ones are open is
     remembered on this device. */
  const OPEN = 'za-clients-open';
  const openClients = () => { try { return JSON.parse(localStorage.getItem(OPEN) || '[]'); } catch { return []; } };
  // Opens or folds a client's body: it eases to its height and back, then
  // is properly hidden. A second tap mid-way turns it around.
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || !Element.prototype.animate;
  // An opened name unwraps to its whole length (phones), and folds back to
  // its one faded line on close: its height moves on slide()'s clock and
  // curves. Folding, it stays wrapped (.is-folding) until the line is one
  // tall, then takes its fade back.
  function unfoldName(t, from, show) {
    t.getAnimations().forEach(a => a.cancel());
    t.classList.toggle('is-folding', !show);
    if (still()) { t.classList.remove('is-folding'); markLong(t); return; }
    const to = show ? t.getBoundingClientRect().height : (() => {
      t.classList.remove('is-folding');
      const h = t.getBoundingClientRect().height;
      t.classList.add('is-folding');
      return h;
    })();
    if (Math.abs(to - from) < 1) { t.classList.remove('is-folding'); markLong(t); return; }
    const a = t.animate(
      [{ height: from + 'px', overflow: 'clip' }, { height: to + 'px', overflow: 'clip' }],
      { duration: show ? 380 : 260, easing: show ? 'cubic-bezier(0.25, 0.8, 0.25, 1)' : 'cubic-bezier(0.4, 0, 1, 1)' });
    a.onfinish = () => { t.classList.remove('is-folding'); markLong(t); };
  }
  function slide(body, show) {
    const from = body.hidden ? 0 : body.getBoundingClientRect().height;   // mid-way, if it's moving
    body.getAnimations().forEach(a => a.cancel());
    body.hidden = false;
    // A note sized while folded measured nothing: size it now.
    body.querySelectorAll('.cl-notes-text').forEach(fit);
    if (still()) { body.hidden = !show; return; }
    const to = show ? body.scrollHeight : 0;
    const a = body.animate(
      // clip, not hidden: hidden makes the body a scroll box, and the sticky
      // notes would sit 2rem low inside it until the end, then jump.
      [{ height: from + 'px', opacity: show ? 0 : 1, overflow: 'clip' }, { height: to + 'px', opacity: show ? 1 : 0, overflow: 'clip' }],
      { duration: show ? 380 : 260, easing: show ? 'cubic-bezier(0.25, 0.8, 0.25, 1)' : 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
    a.onfinish = () => { body.hidden = !show; a.cancel(); };
  }

  // A client name too long for its line fades at the end: marked here, and
  // again whenever its line changes width (the panel opening, a resize).
  const markLong = t => t.classList.toggle('is-long', t.scrollWidth > t.clientWidth + 1);
  const longNames = new ResizeObserver(list => list.forEach(({ target }) => markLong(target)));
  // The serif arriving lengthens a name without resizing its box (on a
  // phone the box is already the full line), so measure again once it lands.
  const remarkLong = () => app.querySelectorAll('.cl-drop-toggle').forEach(markLong);
  document.fonts?.ready.then(remarkLong);
  document.fonts?.addEventListener('loadingdone', remarkLong);

  function wireDrops() {
    longNames.disconnect();
    app.querySelectorAll('.cl-drop-toggle').forEach(t => longNames.observe(t));
    // The whole header opens and closes it, apart from the time field, the
    // status and links.
    app.querySelectorAll('.cl-drop-head').forEach(h => h.addEventListener('click', e => {
      if (e.target.closest('.cl-log, .cl-status, .cl-drop-toggle, a')) return;
      h.querySelector('.cl-drop-toggle').click();
    }));
    app.querySelectorAll('.cl-drop-toggle').forEach(t => t.addEventListener('click', () => {
      // Desktop: the client opens in the panel; its open row closes it.
      if (wide.matches) {
        if (panelSlug === t.dataset.slug) closePanel(); else openPanel(t.dataset.slug);
        return;
      }
      const show = t.getAttribute('aria-expanded') !== 'true';
      const nameFrom = t.getBoundingClientRect().height;
      t.setAttribute('aria-expanded', show);
      unfoldName(t, nameFrom, show);
      slide(document.getElementById(t.getAttribute('aria-controls')), show);
      const open = new Set(openClients());
      if (show) open.add(t.dataset.slug); else open.delete(t.dataset.slug);
      localStorage.setItem(OPEN, JSON.stringify([...open]));
    }));
  }

  const filesIn = (c, k) => c.files.filter(f => f.section === k && !f.archived);
  // Empty groups are left out here; the folder view shows every folder.
  const dropGroup = (title, items, svg) => items.length ? `<h3 class="cl-h3${svg ? ' cl-iconed' : ''}">${svg ? withIcon(svg, title) : title}</h3>${rows(items)}` : '';

  // What a client opens to, the same in the panel (desktop) and its fold
  // (phones). First where it stands and who to talk to; then its pages (what
  // the client sees); then its notes. Then the files: Docs (the official
  // papers: contract, invoices), Final, then Research with the client.json
  // links after it.
  const clientTop = c => `<div class="cl-top">
      <div class="cl-client-meta">${statusPick(c, 'panel')}<p class="cl-panel-contact cl-iconed">${contactIcon(c)}<span>${contactLine(c)}</span></p></div>
      ${c.pages?.length ? `<ul class="cl-cards">${c.pages.map(pageRow).join('')}</ul>` : ''}
      <div class="cl-notes">
        <p class="cl-notes-head"><label class="cl-iconed" for="cl-notes-${esc(c.slug)}">${withIcon(NOTES_ICON, 'Notes')}</label><span class="cl-notes-msg" role="status" aria-live="polite">${savedAt(notes[c.slug])}</span></p>
        <textarea class="cl-notes-text" id="cl-notes-${esc(c.slug)}" data-slug="${esc(c.slug)}" rows="4" placeholder="What ${esc(c.name)} is, and anything to remember" spellcheck="true">${esc(noteText(c))}</textarea>
        ${studio.inbox ? '' : '<p class="cl-fine">Saves in this browser only until the time inbox is set up.</p>'}
      </div>
    </div>`;

  const clientBody = c => `
            <div class="cl-drop-files">
              ${dropGroup('Docs', docsRows(c.docsExpected, c.files), DOCS_ICON)}
              ${dropGroup('Final', filesIn(c, 'final').map(fileRow))}
              ${dropGroup('Research', filesIn(c, 'research').map(fileRow).concat(c.links.map(linkRow)), RESEARCH_ICON)}
            </div>`;

  const panelBody = c => `
      <h2 class="cl-panel-title" id="cl-panel-title" tabindex="-1"><input class="cl-title-input" data-slug="${esc(c.slug)}"
        value="${esc(c.name)}" aria-label="Client name" spellcheck="false" enterkeyhint="done" /></h2>
      ${clientTop(c)}
      <div class="cl-drop-body">${clientBody(c)}</div>`;

  // Two hairlines crossed, like the site menu's close.
  const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';

  function renderBoard() {
    document.title = 'Zoe Allgaier – Studio';
    const owedHours = sum(studio.clients.flatMap(unbilled));
    const owed = sum(studio.clients, c => sum(unbilled(c)) * rateOf(c));
    // Hours logged since Monday, across every client.
    const monday = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.toLocaleDateString('en-CA'); })();
    const week = sum(studio.clients.flatMap(c => c.time.filter(t => isDate(t.date) && t.date >= monday)));
    const linked = hashSlug();
    const inPanel = wide.matches ? studio.clients.find(c => c.slug === linked) : null;
    panelSlug = inPanel ? inPanel.slug : null;
    // Folds (phones): the ones left open on this device, and the one linked to.
    const folded = c => !(openClients().includes(c.slug) || c.slug === linked);

    // One client on the board: its name, its time and the field to add time.
    const row = c => `
        <section class="cl-section cl-client${c === inPanel ? ' is-active' : ''}" data-slug="${esc(c.slug)}">
          <div class="cl-drop-head">
            <div class="cl-drop-title">
              <h2 class="cl-h2"><button type="button" class="cl-drop-toggle" data-slug="${esc(c.slug)}"
                aria-expanded="${wide.matches ? c === inPanel : !folded(c)}" aria-controls="${wide.matches ? 'cl-panel' : `cl-drop-${esc(c.slug)}`}">${esc(c.name)}</button></h2>
            </div>
            <div class="cl-drop-log">
              ${c.projects.map(p => quickLog(c, p, c.projects.length > 1)).join('')}
              <p class="cl-meta cl-time-line">${timeLine(c)}</p>
              ${wide.matches ? '' : `<div class="cl-drop-acts">${panelActs(c)}</div>`}
            </div>
          </div>
          ${wide.matches ? '' : `<div class="cl-drop-fold" id="cl-drop-${esc(c.slug)}" ${folded(c) ? 'hidden' : ''}>${clientTop(c)}<div class="cl-drop-body">${clientBody(c)}</div></div>`}
        </section>`;

    title.hidden = false;
    view.innerHTML = `
      <section class="cl-head">
        <dl class="cl-stats">
          ${stat('This week', round(week), 'h')}
          ${stat('Unbilled', round(owedHours), 'h')}
          ${owed ? stat('Unbilled value', Math.round(owed).toLocaleString('en-US'), '$') : ''}
        </dl>
      </section>

      ${studio.clients.filter(c => !c.archived).map(row).join('')}
      ${newClientRow()}
      ${archiveBlock(row, linked)}
      ${wide.matches ? `
        <aside class="cl-panel${inPanel ? ' is-open' : ''}" id="cl-panel" aria-label="${inPanel ? esc(inPanel.name) : 'Client'}">
          <div class="cl-panel-acts">${panelActs(inPanel)}</div>
          <button type="button" class="cl-panel-close" aria-label="Close">${CLOSE_ICON}</button>
          <div class="cl-panel-scroll">${inPanel ? panelBody(inPanel) : ''}</div>
        </aside>` : ''}`;
    wireFiles(studio.clients.flatMap(c => c.files));
  }

  /* —— Markdown → HTML, for research and notes read in the studio —— */
  function markdownHTML(md) {
    const inline = s => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const lines = md.replace(/\r/g, '').split('\n');
    let out = '', list = null, para = [], i = 0;
    const flush = () => {
      if (para.length) { out += `<p>${inline(para.join(' '))}</p>`; para = []; }
      if (list) { out += `</${list}>`; list = null; }
    };
    while (i < lines.length) {
      const l = lines[i];
      if (/^```/.test(l)) {
        flush(); const code = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
        out += `<pre><code>${esc(code.join('\n'))}</code></pre>`; i++; continue;
      }
      if (/^\s*\|/.test(l)) {
        flush(); const rows = [];
        for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i]);
        const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        const body = rows.filter(r => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
        out += `<table><thead><tr>${cells(body[0]).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
          body.slice(1).map(r => `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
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
      else if ((m = l.match(/^>\s?(.*)/))) { flush(); out += `<blockquote>${inline(m[1])}</blockquote>`; }
      else if (/^\s*(---|\*\*\*)\s*$/.test(l)) { flush(); out += '<hr>'; }
      else if (!l.trim()) flush();
      else { if (list) { out += `</${list}>`; list = null; } para.push(l.trim()); }
      i++;
    }
    flush();
    return out;
  }

  async function renderDoc({ c, f }) {
    document.title = `${f.name} – Studio`;
    app.classList.add('is-still');
    // Back goes to the client it came from, open.
    title.hidden = true;                           // the doc's own h1 is the title
    view.innerHTML = `${bar(`<a href="#/${esc(c.slug)}" class="cl-link">← ${esc(c.name)}</a>`)}
      <article class="cl-doc"><p class="cl-meta">${esc(c.name)} · Opening…</p></article>`;
    window.scrollTo(0, 0);
    let html;
    try { html = markdownHTML(dec.decode(await openBlob(f.id, f.key))); }
    catch { html = '<p class="cl-msg">That page couldn’t be opened. Try reloading.</p>'; }
    if (docFromHash()?.f !== f) return;            // moved on while it was opening
    const article = app.querySelector('.cl-doc');
    // Its own first heading is the title; otherwise the file's name is.
    const head = /^<h1>/.test(html) ? '' : `<h1>${esc(f.name)}</h1>`;
    // Its PDF, if it has one, sits under the title as the same row the studio lists files with.
    const pdf = pdfFor(c, f);
    const pdfRow = pdf ? `<ul class="cl-rows cl-doc-files">${fileRow(pdf)}</ul>` : '';
    const body = !pdf ? head + html : head ? head + pdfRow + html : html.replace('</h1>', `</h1>${pdfRow}`);
    article.innerHTML = `<p class="cl-meta">${esc(c.name)} · ${fmtDate(f.updated)}</p>${body}
      <p class="cl-doc-foot"><button type="button" class="cl-link" data-file="${esc(f.id)}" data-download>Download the markdown</button></p>`;
    wireFiles(pdf ? [f, pdf] : [f]);
    main.focus({ preventScroll: true });
  }

  /* —— Boot —— */
  if (!window.crypto?.subtle) {
    document.getElementById('cl-msg').textContent = 'This browser can’t open the studio. Try a current Safari, Chrome or Firefox.';
    return;
  }
  session = loadSession();
  if (session && session.kind === 'studio') {
    // Signed in already: no password field flashing up while it opens.
    view.querySelector('.cl-gate').hidden = true;
    start();
  } else showGate();
}());
