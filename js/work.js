/* work.js — the home page's projects arrive one by one as they scroll in.

   Without JS (or with reduced motion) the grid simply shows, held back as a
   whole by .work's own enterAfter animation in index.css. With it, CSS parks
   every card below and transparent from the first paint, this marks .work
   .is-staged (retiring the grid's own animation and the failsafe), and each
   card is let in (.is-in) as it enters the viewport. Cards that come into view
   together on a fast scroll still queue, STEP ms apart, so they never land
   as a block. The top row is part of the load sequence instead: it lands
   right after the figures whether or not it has scrolled in yet, so the
   cards peeking under the hero are never blank. Nothing lands before HOLD,
   the beat after the hero finishes speaking and the figures start. */
(function () {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('IntersectionObserver' in window)) return;

  const HOLD = 1300;  // ms after wiring before the first card may land (one beat after the figures' 1.15s)
  const STEP = 160;   // ms between consecutive cards

  // Run against whatever <main> is on screen: js/app.js swaps in a fresh one
  // on every route, so the old page's observer is let go first.
  let io = null;

  function wire(root) {
    if (io) io.disconnect();
    io = null;
    const work = root.querySelector('.work');
    if (!work) return;

    const items = [...work.querySelectorAll('.work-item')];
    work.classList.add('is-staged');

    let next = performance.now() + HOLD;
    const letIn = (el, now) => {
      next = Math.max(next, now);
      el.style.transitionDelay = `${Math.round(next - now)}ms`;
      el.classList.add('is-in');
      next += STEP;
    };

    // The top row: every card level with the first (two side by side, one on
    // a phone), let in now on the load timeline rather than on scroll.
    const top = items.length ? items[0].offsetTop : 0;
    const firstRow = items.filter(el => el.offsetTop === top);
    const now = performance.now();
    firstRow.forEach(el => letIn(el, now));

    io = new IntersectionObserver(entries => {
      const now = performance.now();
      entries
        .filter(en => en.isIntersecting)
        // Top to bottom, then left to right, whatever order they were reported.
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top
                     || a.boundingClientRect.left - b.boundingClientRect.left)
        .forEach(en => {
          io.unobserve(en.target);
          letIn(en.target, now);
        });
    }, { threshold: 0.15, rootMargin: '0px 0px -8% 0px' });

    items.filter(el => !firstRow.includes(el)).forEach(el => io.observe(el));
  }

  wire(document);
  document.addEventListener('page:load', e => wire(e.detail.main));
}());
