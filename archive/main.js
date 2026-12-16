(function () {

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

  function openLightbox(src, alt, trigger, isVideo) {
    lightboxReturnFocus = trigger || null;
    if (!lightboxEl) {
      lightboxEl = document.createElement('div');
      lightboxEl.className = 'lightbox';
      lightboxEl.setAttribute('role', 'dialog');
      lightboxEl.setAttribute('aria-modal', 'true');
      lightboxEl.setAttribute('aria-label', 'Photo viewer');
      lightboxEl.tabIndex = -1;
      lightboxEl.innerHTML = '<img alt=""><video controls playsinline loop hidden></video>';
      // A click on the video works its controls; anywhere else closes.
      lightboxEl.addEventListener('click', e => { if (e.target.tagName !== 'VIDEO') closeLightbox(); });
      document.body.appendChild(lightboxEl);
    }
    // Hide the image until the new file is in, so the last photo opened
    // never flashes up first.
    const imgEl = lightboxEl.querySelector('img');
    const vidEl = lightboxEl.querySelector('video');
    imgEl.hidden = !!isVideo;
    vidEl.hidden = !isVideo;
    if (isVideo) {
      vidEl.setAttribute('aria-label', alt || '');
      vidEl.src = src;
      vidEl.classList.add('is-loaded');
      vidEl.play().catch(() => {});
    } else {
      imgEl.classList.remove('is-loaded');
      imgEl.onload = () => imgEl.classList.add('is-loaded');
      imgEl.alt = alt || '';
      imgEl.src = src;
      if (imgEl.complete && imgEl.naturalWidth) imgEl.classList.add('is-loaded');
    }
    lightboxEl.classList.add('is-open');
    lightboxEl.focus();
    document.addEventListener('keydown', onLightboxKey);
  }

  function closeLightbox() {
    if (!lightboxEl) return;
    lightboxEl.classList.remove('is-open');
    const vidEl = lightboxEl.querySelector('video');
    vidEl.pause();
    vidEl.removeAttribute('src');
    vidEl.load();
    document.removeEventListener('keydown', onLightboxKey);
    if (lightboxReturnFocus) lightboxReturnFocus.focus();
    lightboxReturnFocus = null;
  }

  function onLightboxKey(e) {
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'Tab') e.preventDefault();   // keep focus in the open viewer
  }

  // Click, Enter, or Space opens the image (or a larger file) in the lightbox.
  function makeZoomable(img, src, isVideo) {
    const open = () => openLightbox(src || img.src, img.alt || img.dataset.alt, img, isVideo);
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
    const phone = window.matchMedia('(max-width: 768px)');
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
      // A video ("video": true) plays silently in the grid over its thumb as
      // poster, and opens with sound and controls in the lightbox.
      const alt = p.alt || p.caption || '';
      let img;
      if (p.video) {
        img = document.createElement('video');
        img.poster = p.thumb;
        img.src = p.src;
        img.muted = img.loop = img.autoplay = img.playsInline = true;
        img.preload = 'metadata';
        img.dataset.alt = alt;
        img.setAttribute('aria-label', 'Play video' + (alt ? ': ' + alt : ''));
      } else {
        img = document.createElement('img');
        img.src = p.thumb || p.src;
        img.alt = alt;
        img.decoding = 'async';
        img.setAttribute('aria-label', 'Enlarge photo' + (alt ? ': ' + alt : ''));
      }
      img.className = 'frame-img';
      img.width = size.w;
      img.height = size.h;
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      makeZoomable(img, p.src, p.video);
      fig.appendChild(img);

      // Caption over date, on two lines (no dash between them).
      const stamp = [p.caption, p.date && fmtDate(p.date)].filter(Boolean).join('\n');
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
        // data-order="file" keeps the JSON's own order (Misc. Design);
        // otherwise newest first.
        if (grid.dataset.order !== 'file') photos.sort(newestFirst);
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

  /* —— Filtering by type —— A tab bar between the art projects and the feed
     narrows the feed to one type; each card's type icon is a link to the
     same ?filter=…, and tapping it again goes back to everything. The art
     grid stays put whatever the filter. The board switches in place (no
     reload, no white flash) while ?filter= stays a real deep link via
     pushState; the type icons on post pages simply navigate here. —— */
  const FILTERS = {            // ?filter= value → entry type + tab label
    posts:   { type: 'post',    label: 'Posts' },
    finds:   { type: 'find',    label: 'Finds' },
    library: { type: 'library', label: 'Library' },
  };
  const filterForType = type => Object.keys(FILTERS).find(f => FILTERS[f].type === type);
  const currentFilter = () => {
    const f = new URLSearchParams(location.search).get('filter');
    return FILTERS[f] ? f : null;
  };

  const feedEl = document.getElementById('feed');

  /* —— The entrance —— One clock for the whole page, counted from when the
     page was opened, so it plays in the same order however long
     content.json takes: the title speaks (reveal.js), its tagline follows
     (style.css), then the projects, the tabs and the feed. Anything that
     arrives after its moment enters straight away. */
  const ENTER = { work: 0.75, tabs: 0.95, feed: 1.05 };   // s
  const wait = at => Math.max(0, at - performance.now() / 1000);

  // Project cards get their own full-width grid above the feed, built like
  // the home page's work grid (.work in css/index.css): two up on desktop,
  // one up on phones, the same size as home's.
  feedEl.insertAdjacentHTML('beforebegin', '<section class="feed-work" aria-label="Projects" hidden></section>');
  const workEl = feedEl.previousElementSibling;

  // The tab bar, between the projects and the feed. Real links, so each tab
  // works without JS and opens in a new tab on a modified click. Hidden
  // until the entries arrive, so the projects never land above it and push
  // it down.
  const tab = (f, label, type) =>
    `<a class="feed-tab" href="${f ? `?filter=${f}` : location.pathname}"` +
      (type ? ` data-type="${type}"` : '') + ` data-filter="${f || ''}">${label}</a>`;
  feedEl.insertAdjacentHTML('beforebegin',
    // A div, not a nav: css/base.css styles every <nav> as the site menu.
    '<div class="feed-tabs" role="navigation" aria-label="Filter entries" hidden>' +
      tab(null, 'All') +
      Object.keys(FILTERS).map(f => tab(f, FILTERS[f].label, FILTERS[f].type)).join('') +
    '</div>');
  const tabsEl = feedEl.previousElementSibling;
  const tabEls = [...tabsEl.querySelectorAll('.feed-tab')];

  tabsEl.addEventListener('click', e => {
    const link = e.target.closest('a.feed-tab');
    if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setFilter(link.dataset.filter || null);
  });

  let activeFilter = currentFilter();

  function setFilter(f) {
    if (f === activeFilter) return;
    history.pushState({ filter: f }, '', f ? `?filter=${f}` : location.pathname);
    activeFilter = f;
    switchFeed(applyFilter);
    // From a type icon far down the feed, bring the tabs back into view.
    if (tabsEl.getBoundingClientRect().top < 0) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      tabsEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    }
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
    entryEls.forEach(entry => {
      entry.hidden = !!type && entry.dataset.type !== type &&
                     !entry.classList.contains('entry--project');   // the art stays
    });

    tabEls.forEach(t => {
      const on = (t.dataset.filter || null) === activeFilter;
      t.classList.toggle('is-active', on);
      if (on) t.setAttribute('aria-current', 'true');
      else t.removeAttribute('aria-current');
    });

    renderList();   // re-lay the list with only the now-visible entries
  }

  /* Cross-fade the feed on a filter change: fade out, re-flow,
     fade back — softer than an instant snap. Skipped under reduced motion.
     The art grid above the tabs never changes, so it holds still. */
  function switchFeed(mutate) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { mutate(); return; }
    feedEl.classList.add('is-switching');
    setTimeout(() => {
      mutate();
      requestAnimationFrame(() => feedEl.classList.remove('is-switching'));
    }, 160);
  }

  /* —— List —— One entry per line at every width. Only visible entries go
     in, so the sibling rules in style.css (hairlines, card spacing) see the
     filtered list. The blur-in staggers down the list, capped so a long
     list never leaves an entry waiting. */
  let entryEls = [];

  function renderList() {
    if (!entryEls.length) return;
    // The art grid is laid once: a filter never touches it, and re-adding
    // its cards would replay their blur-in.
    const firstRender = !workEl.children.length;
    const isProject = el => el.classList.contains('entry--project');
    // Each group staggers from its own moment on the page's clock (0 once
    // that's past, as on every filter change).
    const from = { work: wait(ENTER.work), feed: wait(ENTER.feed) };
    const n = { work: 0, feed: 0 };
    feedEl.textContent = '';
    entryEls.filter(el => !el.hidden && (firstRender || !isProject(el))).forEach(el => {
      const k = isProject(el) ? 'work' : 'feed';
      el.style.animationDelay = (from[k] + Math.min(n[k]++ * 0.06, 0.9)).toFixed(2) + 's';
      (k === 'work' ? workEl : feedEl).appendChild(el);
    });
    if (!firstRender) return;
    workEl.hidden = !workEl.children.length;
    // The projects turn into the curved reel, which arrives as one piece.
    workEl.style.animationDelay = from.work.toFixed(2) + 's';
    if (!workEl.hidden && window.marginaliaReel) window.marginaliaReel(workEl);
    tabsEl.style.animationDelay = wait(ENTER.tabs).toFixed(2) + 's';
    tabsEl.hidden = false;
  }

  /* Load entries */
  // An entry with "gallery" (path to a photos JSON) takes that gallery's newest
  // photo as its card image, so the pinned Gallery card always shows the latest
  // shot. Its size is checked first, so a missing file falls back to the
  // next-newest photo; if none load, the card renders as text.
  async function galleryCover(photos) {
    for (const p of photos.slice().sort(newestFirst)) {
      const src  = p.thumb || p.src;
      const size = await measure(src);
      if (size) return { image: src, imageAlt: p.alt, imageSize: size,
                         photoCount: photos.length, latest: p.date };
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
    // "hidden": true keeps an entry (and its page) but leaves it off the feed.
    .then(data => data.filter(item => !item.hidden))
    .then(withGalleryCovers)
    .then(data => {
      // Pinned entries always lead, in their content.json order; the book
      // being read ("reading": true) comes next; the rest run newest first.
      data.sort((a, b) => (b.pinned === true) - (a.pinned === true) ||
                          (a.pinned && b.pinned ? 0 :
                           (b.reading === true) - (a.reading === true) || newestFirst(a, b)));
      entryEls = data.map(makeEntry);
      applyFilter();   // sets visibility, then renders the list
    })
    .catch(() => {
      feedEl.innerHTML = '<p class="feed-error">The feed didn’t load. Refresh to try again.</p>';
    });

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

    // The card image: an entry's own image (a gallery's is its newest photo).
    // Its frame's shape comes from --thumb-ratio: the photo's own size when
    // known. Project and gallery cards take theirs from style.css instead.
    let thumbHtml = '';
    if (item.image) {
      const imgAttrs = `class="entry-image" loading="lazy" decoding="async" src="${escAttr(item.image)}"`;
      const ownRatio = item.imageSize && !item.gallery && !item.project;
      const ratio = ownRatio ? ` style="--thumb-ratio: ${item.imageSize.w} / ${item.imageSize.h}"` : '';
      // A linked image repeats the title link, so it stays out of the tab order
      // and the accessibility tree; a bare one zooms (lightbox wired below).
      thumbHtml = item.url
        ? `<a class="entry-thumb" href="${item.url}"${target}${ratio} tabindex="-1" aria-hidden="true">` +
            `<img ${imgAttrs} alt=""></a>`
        : `<div class="entry-thumb"${ratio}>` +
            `<img ${imgAttrs} alt="${escAttr(item.imageAlt || item.note || item.title || '')}" ` +
            `tabindex="0" role="button" aria-label="Enlarge photo"></div>`;
    }

    // Type reads as metadata, an icon in the type hue before the date (the
    // word stays for screen readers and the tooltip). Pinned cards (the
    // Gallery) carry the date alone.
    const typeLabel = item.pinned ? '' : item.reading ? 'now reading' : item.type;
    const typeClass = item.reading ? 'entry-type entry-type--reading' : 'entry-type';

    const metaHtml =
      `<div class="entry-meta">` +
        (typeLabel
          ? `<a class="${typeClass}" href="?filter=${filterForType(item.type)}" title="${typeLabel}">${typeLabel}</a>` +
            `<span class="meta-sep" aria-hidden="true">–</span>`
          : '') +
        `<span class="entry-date">${date}</span>` +
      `</div>`;

    if ((item.gallery || item.project) && thumbHtml) {
      // The Gallery, Misc. Design, Recursia and Metalheart read like a project on the home page
      // (.work-item in css/index.css): image on top, then title, role and
      // results: a count, then what kind of work it is (a project) or when it
      // was last updated (Misc. Design, from its gallery's newest photo). A
      // project's count is written in content.json.
      const count = item.gallery
        ? item.photoCount && `<b>${item.photoCount}</b> ${item.countLabel || 'photos'}`
        : item.count;
      const after = item.gallery
        ? `updated <b>${fmtDate(item.latest || item.date)}</b>`
        : item.kind;
      // A project's "years" (when its pieces were made) closes the row.
      const results = [count, after, !item.gallery && item.years]
        .filter(Boolean).map(r => `<li>${r}</li>`).join('');
      el.classList.add('entry--project');
      el.innerHTML =
        thumbHtml +
        `<div class="entry-body">` +
          titleEl +
          (item.note ? `<span class="entry-role">${item.note}</span>` : '') +
          (results ? `<ul class="entry-results">${results}</ul>` : '') +
        `</div>`;
    } else if (isLibrary) {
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
      // image sits on top on phones, to the left on desktop, in a card.
      const bodyHtml =
        (domain ? `<div class="entry-header"><span class="entry-domain">${domain}</span></div>` : '') +
        titleEl +
        (item.note ? `<p class="entry-note">${item.note}</p>` : '') +
        metaHtml;
      if (thumbHtml) {
        el.classList.add('entry--split');
        el.classList.add('entry--card');
        el.innerHTML = thumbHtml + `<div class="entry-body">${bodyHtml}</div>`;
      } else {
        el.innerHTML = bodyHtml;
      }
    }

    const img = el.querySelector('.entry-image');
    if (img) {
      // Fades up once it's in (style.css); a file that fails keeps the tint.
      const shown = () => img.classList.add('is-loaded');
      if (img.complete && img.naturalWidth) shown();
      else img.addEventListener('load', shown, { once: true });
      if (!img.closest('a')) makeZoomable(img);   // linked images navigate; only bare ones zoom
    }

    return el;
  }

}());
