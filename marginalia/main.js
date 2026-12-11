(function () {

  /* —— App chrome —— Mobile top bar: monogram (→ portfolio) at top-left, level
     with the Menu toggle (js/chrome.js builds the shared nav). Shown on phones
     only (style.css); runs on feed + posts. */
  (function injectChrome() {
    const main = document.querySelector('main');
    if (main && !document.querySelector('.app-topbar')) {
      main.insertAdjacentHTML('beforebegin',
        '<header class="app-topbar">' +
          '<a class="nav-logo" href="/" aria-label="Zoe Allgaier — Home">' +
            '<img src="/icons/mono-dark.png" alt=""></a>' +
        '</header>');
    }
  }());

  /* —— Post body: blur-in the whole post on load, cascading in after the title.
     One pass (no scroll observer) to stay light on small devices. —— */
  (function revealPostBody() {
    const body = document.querySelector('.post-body');
    if (!body) return;
    const items   = [...body.children];
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    items.forEach((el, i) => {
      // Start after the header cascade (~0.5s), then stagger — capped so a long
      // post never leaves a block waiting too long.
      if (!reduced) el.style.animationDelay = Math.min(0.5 + i * 0.08, 1.5).toFixed(2) + 's';
      el.classList.add('is-revealed');
    });
  }());

  /* —— Shared helpers (feed + Gallery) —— */
  // Cache-bust: SiteGround serves JSON with a long browser cache, so a fixed
  // URL would show returning visitors stale entries. A per-load timestamp makes
  // every fetch a fresh URL.
  const getJSON = url => fetch(url + '?t=' + Date.now())
    .then(r => { if (!r.ok) throw r.status; return r.json(); });

  // Noon, so the date never slips a day across time zones.
  const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric'
  });

  const newestFirst = (a, b) => new Date(b.date) - new Date(a.date);

  const escAttr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  // Natural size of an image, or null if the file is missing.
  const measure = src => new Promise(res => {
    const im = new Image();
    im.onload  = () => res(im.naturalWidth ? { w: im.naturalWidth, h: im.naturalHeight } : null);
    im.onerror = () => res(null);
    im.src = src;
  });

  /* —— Lightbox (photo zoom) —— */
  let lightboxEl = null;
  let lightboxReturnFocus = null;

  function openLightbox(src, alt, trigger) {
    lightboxReturnFocus = trigger || null;
    if (!lightboxEl) {
      lightboxEl = document.createElement('div');
      lightboxEl.className = 'lightbox';
      lightboxEl.setAttribute('role', 'dialog');
      lightboxEl.setAttribute('aria-modal', 'true');
      lightboxEl.setAttribute('aria-label', 'Photo viewer');
      lightboxEl.tabIndex = -1;
      lightboxEl.innerHTML = '<img alt="">';
      lightboxEl.addEventListener('click', closeLightbox);
      document.body.appendChild(lightboxEl);
    }
    // Hide the image until the new file is in, so the last photo opened
    // never flashes up first.
    const imgEl = lightboxEl.querySelector('img');
    imgEl.classList.remove('is-loaded');
    imgEl.onload = () => imgEl.classList.add('is-loaded');
    imgEl.alt = alt || '';
    imgEl.src = src;
    if (imgEl.complete && imgEl.naturalWidth) imgEl.classList.add('is-loaded');
    lightboxEl.classList.add('is-open');
    lightboxEl.focus();
    document.addEventListener('keydown', onLightboxKey);
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.classList.remove('is-open');
    document.removeEventListener('keydown', onLightboxKey);
    if (lightboxReturnFocus) lightboxReturnFocus.focus();
    lightboxReturnFocus = null;
  }

  function onLightboxKey(e) {
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'Tab') e.preventDefault();   // keep focus in the open viewer
  }

  // Click, Enter, or Space opens the image (or a larger file) in the lightbox.
  function makeZoomable(img, src) {
    const open = () => openLightbox(src || img.src, img.alt, img);
    img.addEventListener('click', open);
    img.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
  }

  /* —— Photo gallery (Gallery page) —— Frames come from the JSON file named
     in #gallery's data-src, newest first, packed into three columns (each
     frame drops into the shortest one) so photos keep their own shape with no
     gaps. The date sits on the photo. Each frame zooms in the lightbox. A
     photo whose file is missing is skipped. —— */
  (function gallery() {
    const grid = document.getElementById('gallery');
    if (!grid) return;
    // Three columns, two on phones (same breakpoint as style.css). Crossing the
    // breakpoint re-packs the same frames.
    const phone = window.matchMedia('(max-width: 680px)');
    let frames = [];
    phone.addEventListener('change', () => pack(frames));

    function pack(list) {   // list: [{ el, ratio }]
      frames = list;
      grid.textContent = '';
      const cols = Array.from({ length: phone.matches ? 2 : 3 }, () => {
        const c = document.createElement('div');
        c.className = 'gallery-col';
        grid.appendChild(c);
        return { el: c, h: 0 };
      });
      frames.forEach(f => {
        const col = cols.reduce((min, c) => c.h < min.h ? c : min);
        col.el.appendChild(f.el);
        col.h += f.ratio;
      });
    }

    // No photos (or the JSON failed): blank frames keep the sheet's shape.
    function placeholders(n) {
      pack(Array.from({ length: n }, () => {
        const el = document.createElement('figure');
        el.className = 'frame frame--blank';
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = '<div class="frame-img"></div>';
        return { el, ratio: 0.75 };
      }));
    }

    function makeFrame(p, size, i) {
      const fig = document.createElement('figure');
      fig.className = 'frame';
      fig.style.animationDelay = Math.min(i * 0.05, 1).toFixed(2) + 's';

      // The grid shows the small thumb; the lightbox opens the full-size file.
      const img = document.createElement('img');
      img.className = 'frame-img';
      img.src = p.thumb || p.src;
      img.width = size.w;
      img.height = size.h;
      img.alt = p.alt || p.caption || '';
      img.decoding = 'async';
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', 'Enlarge photo' + (img.alt ? ': ' + img.alt : ''));
      makeZoomable(img, p.src);
      fig.appendChild(img);

      const stamp = [p.caption, p.date && fmtDate(p.date)].filter(Boolean).join(' – ');
      if (stamp) {
        const cap = document.createElement('figcaption');
        cap.className = 'frame-date';
        cap.textContent = stamp;
        fig.appendChild(cap);
      }
      return fig;
    }

    getJSON(grid.dataset.src)
      .then(photos => {
        photos.sort(newestFirst);
        // Read each thumb's size first so the columns balance before anything shows.
        return Promise.all(photos.map(p => measure(p.thumb || p.src))).then(sizes => {
          const shown = photos.map((p, i) => ({ p, size: sizes[i] })).filter(x => x.size);
          if (!shown.length) return placeholders(9);
          pack(shown.map(({ p, size }, i) => ({ el: makeFrame(p, size, i), ratio: size.h / size.w })));
        });
      })
      .catch(() => placeholders(9));
  }());

  /* —— Feed (index only) —— */
  if (!document.getElementById('feed')) return;

  /* —— Filtering by type —— Each card's type word ("post", "find", …) is a
     link to ?filter=…, so tapping it narrows the board to that type, and a
     chip over the board names the filter and clears it. The board switches in
     place (no reload, no white flash) while ?filter= stays a real deep link
     via pushState; the type words on post pages simply navigate here. —— */
  const FILTERS = {            // ?filter= value → entry type + chip label
    posts:   { type: 'post',    label: 'Posts' },
    finds:   { type: 'find',    label: 'Finds' },
    library: { type: 'library', label: 'Library' },
    photos:  { type: 'photo',   label: 'Photos' },
  };
  const filterForType = type => Object.keys(FILTERS).find(f => FILTERS[f].type === type);
  const currentFilter = () => {
    const f = new URLSearchParams(location.search).get('filter');
    return FILTERS[f] ? f : null;
  };

  const feedEl = document.getElementById('feed');
  feedEl.insertAdjacentHTML('beforebegin',
    '<div class="feed-filter" hidden>' +
      '<button type="button" class="feed-filter-clear">' +
        '<span class="feed-filter-label"></span>' +
        '<span class="feed-filter-x" aria-hidden="true"></span>' +
      '</button>' +
    '</div>');
  const chip      = feedEl.previousElementSibling;
  const chipLabel = chip.querySelector('.feed-filter-label');
  chip.querySelector('button').addEventListener('click', () => setFilter(null));

  let activeFilter = currentFilter();

  function setFilter(f) {
    if (f === activeFilter) return;
    history.pushState({ filter: f }, '', f ? `?filter=${f}` : location.pathname);
    activeFilter = f;
    switchFeed(applyFilter);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Tapping the type of the filter you're already in goes back to everything.
  feedEl.addEventListener('click', e => {
    const link = e.target.closest('a.entry-type');
    if (!link) return;
    e.preventDefault();
    const f = new URL(link.href).searchParams.get('filter');
    setFilter(f === activeFilter ? null : f);
  });

  window.addEventListener('popstate', () => {
    activeFilter = currentFilter();
    switchFeed(applyFilter);
  });

  function applyFilter() {
    const type = activeFilter && FILTERS[activeFilter].type;
    entryEls.forEach(entry => { entry.hidden = !!type && entry.dataset.type !== type; });

    chip.hidden = !activeFilter;
    if (activeFilter) {
      chip.dataset.type = type;
      chipLabel.textContent = FILTERS[activeFilter].label;
      chip.querySelector('button').setAttribute('aria-label', `Showing ${FILTERS[activeFilter].label.toLowerCase()} — show all entries`);
    }

    renderList();   // re-lay the list with only the now-visible entries
  }

  /* Cross-fade the board on a filter change: fade out, re-flow,
     fade back — softer than an instant snap. Skipped under reduced motion. */
  function switchFeed(mutate) {
    const feed    = document.getElementById('feed');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!feed || reduced) { mutate(); return; }
    feed.classList.add('is-switching');
    setTimeout(() => {
      mutate();
      requestAnimationFrame(() => feed.classList.remove('is-switching'));
    }, 160);
  }

  /* —— List —— One entry per line at every width. Only visible entries go
     in, so the sibling rules in style.css (hairlines, card spacing) see the
     filtered list. The blur-in staggers down the list, capped so a long
     list never leaves an entry waiting. */
  let entryEls = [];

  function renderList() {
    const feed = document.getElementById('feed');
    if (!feed || !entryEls.length) return;
    feed.textContent = '';
    entryEls.filter(el => !el.hidden).forEach((el, i) => {
      el.style.animationDelay = Math.min(i * 0.06, 0.9).toFixed(2) + 's';
      feed.appendChild(el);
    });
  }

  /* Load entries */
  // An entry with "gallery" (path to a photos JSON) takes that gallery's newest
  // photo as its card image, so the pinned Gallery card always shows the latest
  // shot. Its size is read first so the card holds its height from the start
  // (the masonry measures cards as soon as they're placed). A missing file falls
  // back to the next-newest photo; if none load, the card renders as text.
  async function galleryCover(photos) {
    for (const p of photos.slice().sort(newestFirst)) {
      const src  = p.thumb || p.src;
      const size = await measure(src);
      if (size) return { image: src, imageAlt: p.alt, imageSize: size };
    }
    return null;
  }

  function withGalleryCovers(data) {
    return Promise.all(data.map(item => !item.gallery ? item :
      getJSON(item.gallery)
        .then(galleryCover)
        .then(cover => cover ? { ...item, ...cover } : item)
        .catch(() => item)
    ));
  }

  getJSON('./content.json')
    .then(withGalleryCovers)
    .then(data => {
      // Pinned entries (the Gallery) always lead; the rest run newest first.
      data.sort((a, b) => (b.pinned === true) - (a.pinned === true) || newestFirst(a, b));
      entryEls = data.map(makeEntry);
      applyFilter();   // sets visibility, then renders the list
    })
    .catch(() => {
      document.getElementById('feed').innerHTML =
        '<p class="feed-error">Could not load entries. If opening as a local file in Firefox, run via a local server instead.</p>';
    });

  // The video ID from a youtube.com/watch or youtu.be link, else ''.
  function youTubeId(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.replace(/^(www\.|m\.)/, '');
      if (host === 'youtu.be') return u.pathname.slice(1);
      if (host === 'youtube.com') return u.searchParams.get('v') || '';
    } catch {}
    return '';
  }

  function makeEntry(item) {
    const isFind    = item.type === 'find';
    const isLibrary = item.type === 'library';
    const external  = /^https?:\/\//.test(item.url || '');
    let domain = '';
    if (isFind && item.url) {
      try { domain = new URL(item.url).hostname.replace(/^www\./, ''); } catch {}
    }

    const date = fmtDate(item.date);

    const el = document.createElement('article');
    el.className     = `entry entry--${item.type}`;
    el.dataset.type  = item.type;

    const target = external ? ` target="_blank" rel="noopener noreferrer"` : '';

    // Title is optional (e.g. an image-only entry that just links out).
    const titleEl = !item.title ? ''
      : item.url
        ? `<a class="entry-title" href="${item.url}"${target}>${item.title}</a>`
        : `<span class="entry-title entry-title--text">${item.title}</span>`;

    // The card image: an entry's own image (the Archive's is its gallery's
    // newest photo), or a YouTube find's video thumbnail. Its frame's shape
    // comes from --thumb-ratio: the photo's own size when known, overridden in
    // style.css for the Archive (2:3) and videos (16:9).
    const ytId = isFind && youTubeId(item.url);
    let thumbHtml = '';
    if (item.image || ytId) {
      const src = item.image
        ? `src="${escAttr(item.image)}"`
        : `src="https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg" ` +
          `data-fallback="https://i.ytimg.com/vi/${ytId}/hqdefault.jpg"`;
      const imgAttrs = `class="entry-image" loading="lazy" decoding="async" ${src}`;
      const ratio = item.imageSize ? ` style="--thumb-ratio: ${item.imageSize.w} / ${item.imageSize.h}"` : '';
      // A linked image repeats the title link, so it stays out of the tab order
      // and the accessibility tree; a bare one zooms (lightbox wired below).
      thumbHtml = item.url
        ? `<a class="entry-thumb" href="${item.url}"${target}${ratio} tabindex="-1" aria-hidden="true">` +
            `<img ${imgAttrs} alt=""></a>`
        : `<div class="entry-thumb"${ratio}>` +
            `<img ${imgAttrs} alt="${escAttr(item.imageAlt || item.note || item.title || '')}" ` +
            `tabindex="0" role="button" aria-label="Enlarge photo"></div>`;
    }

    // Type reads as metadata, set in the date's line: "post – Nov 16, 2026".
    // Pinned cards (the Gallery) carry the date alone, no type word.
    const typeLabel = item.pinned ? '' : item.reading ? 'now reading' : item.type;

    const metaHtml =
      `<div class="entry-meta">` +
        (typeLabel
          ? `<a class="entry-type" href="?filter=${filterForType(item.type)}">${typeLabel}</a>` +
            `<span class="meta-sep" aria-hidden="true">–</span>`
          : '') +
        `<span class="entry-date">${date}</span>` +
      `</div>`;

    if (isLibrary) {
      // Caption-only: italic book title (proper convention for a title) + author.
      const cap = (item.title ? `<i class="entry-cap-title">${item.title}</i>` : '') +
                  (item.title && item.note ? ', ' : '') +
                  (item.note || '');
      const capHtml = item.url
        ? `<a class="entry-caption" href="${item.url}"${target}>${cap}</a>`
        : `<p class="entry-caption">${cap}</p>`;
      el.innerHTML =
        capHtml +
        metaHtml;
    } else {
      // Post / find: source domain (finds) above the title. With an image the
      // image sits on top on phones, to the left on desktop. A video find stays
      // a row like the rest; an entry's own image (the Archive) makes a card.
      const bodyHtml =
        (domain ? `<div class="entry-header"><span class="entry-domain">${domain}</span></div>` : '') +
        titleEl +
        (item.note ? `<p class="entry-note">${item.note}</p>` : '') +
        metaHtml;
      if (thumbHtml) {
        el.classList.add('entry--split');
        if (item.image) el.classList.add('entry--card');
        if (item.gallery) el.classList.add('entry--gallery');
        if (ytId) el.classList.add('entry--video');
        el.innerHTML = thumbHtml + `<div class="entry-body">${bodyHtml}</div>`;
      } else {
        el.innerHTML = bodyHtml;
      }
    }

    const img = el.querySelector('.entry-image');
    if (img && !img.closest('a')) makeZoomable(img);   // linked images navigate; only bare ones zoom

    // Not every video has a full-size thumbnail: YouTube answers a missing one
    // with an error or a 120px grey placeholder. Either way, drop to hqdefault.
    if (img && img.dataset.fallback) {
      const fallBack = () => {
        if (img.src !== img.dataset.fallback) img.src = img.dataset.fallback;
      };
      img.addEventListener('error', fallBack);
      img.addEventListener('load', () => { if (img.naturalWidth <= 120) fallBack(); });
    }

    return el;
  }

}());
