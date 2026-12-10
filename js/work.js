/* work.js — the home page's projects arrive one by one as they scroll in.

   Without JS (or with reduced motion) the grid simply shows, held back as a
   whole by .work's own enterAfter animation in index.css. With it, .work is
   marked .is-staged, which parks every card below and transparent, and each
   card is let in (.is-in) as it enters the viewport. Cards that come into view
   together — the first row on load, or a fast scroll — still queue, STEP ms
   apart, so they never land as a block. The first ones wait for the hero to
   finish speaking (HOLD), the beat .work's enterAfter used to give them. */
(function () {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || !('IntersectionObserver' in window)) return;

  const HOLD = 1100;  // ms after wiring before the first card may land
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
    io = new IntersectionObserver(entries => {
      const now = performance.now();
      entries
        .filter(en => en.isIntersecting)
        // Top to bottom, then left to right, whatever order they were reported.
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top
                     || a.boundingClientRect.left - b.boundingClientRect.left)
        .forEach(en => {
          io.unobserve(en.target);
          next = Math.max(next, now);
          en.target.style.transitionDelay = `${Math.round(next - now)}ms`;
          en.target.classList.add('is-in');
          next += STEP;
        });
    }, { threshold: 0.15, rootMargin: '0px 0px -8% 0px' });

    items.forEach(el => io.observe(el));
  }

  wire(document);
  document.addEventListener('page:load', e => wire(e.detail.main));
}());
