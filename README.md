# zoeallgaier.com

Portfolio and **marginalia** (a personal feed of posts, finds, library entries
and photos) for Zoe Allgaier.

Hand-written HTML, CSS and vanilla JS — no framework, no build step, no
dependencies. The repo *is* the site: what's on `main` is what's live.

## How it's hosted

GitHub Pages, deployed by [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)
on every push to `main`. The custom domain lives in [`CNAME`](CNAME).

The workflow does one thing beyond uploading: it appends the commit SHA to
every local `.css`/`.js` reference (`style.css?v=1a2b3c4d`) so a design change
is never hidden behind a browser's cached copy of the old stylesheet.

`.nojekyll` matters more than it looks — without it GitHub Pages runs Jekyll,
which silently drops every folder starting with an underscore, and all of the
site's imagery lives in `_projects/`.

## Layout

```
index.html            Work grid (the numbered project cards)
about.html            Bio
<project>.html        One page per project — elysium, tria, psb25, psb26, …
css/base.css          Shared chrome + design tokens — edit shared styles HERE
css/*.css             Page-specific styles layered on top of base
js/chrome.js          Injects the shared nav/footer into portfolio pages
js/app.js             Swaps <main> between pages instead of reloading
js/backdrop.js        The one fixed glow behind every page (+ dot grid on the home hero)
marginalia/           The feed: content.json (data) + main.js (renderer)
marginalia/posts/     Long-form written posts, one HTML file each
_projects/            All imagery, grouped by project (working files are gitignored)
fonts/                Self-hosted Instrument Serif + Oxygen (woff2)
scripts/              optimize-images.py — run after adding imagery
```

Shared chrome is defined once in `css/base.css` and `js/chrome.js` rather than
copy-pasted per page, so nav and footer changes only need making in one place.

## The portfolio as an app

Every portfolio page is a complete HTML document — open any of them directly
and it works. On top of that, `js/app.js` takes over internal links: it fetches
the next page, swaps its `<main>` into the current document and updates the
URL, so the nav, the footer and the background are never rebuilt. Content
blurs out and back in around the swap; the background eases across to the new
page's palette at the same time.

That background is `js/backdrop.js` — one fixed layer for the whole site,
replacing the per-page hero canvas and gradient. A page says which palette it
wants on its `<main>`:

```html
<main id="main-content" data-backdrop="project"
      data-g1="rgba(236, 120, 160, 0.22)" data-g2="rgba(120, 150, 240, 0.2)">
```

`data-backdrop` is `home`, `about`, `project` or `quiet` (the reading pages).
Project pages give their two colours, and the `.next-project` link at the foot
carries the colours of the page it leads to, so the background starts drifting
towards the next project as you scroll into it.

Anything the router can't take — an external link, a file, marginalia, a failed
fetch — falls through to an ordinary page load, so nothing depends on the JS
succeeding.

## Adding to marginalia

The feed renders from [`marginalia/content.json`](marginalia/content.json).
Add a new entry to the **top** of the array and push:

```jsonc
{ "type": "photo", "image": "/_projects/marginalia/my-photo.jpg",
  "note": "Caption goes here.", "date": "2026-08-28" }
```

`type` is one of `post`, `find`, `library`, or `photo`, each with its own
colour treatment. Any entry may carry an `image`; a bare image opens in the
lightbox, one paired with a `url` becomes a link instead.

Drop the image in `_projects/marginalia/` alongside it. Resize before committing
— nothing on the site needs to be wider than about 2400px.

A long-form piece gets its own file in `marginalia/posts/` (copy the nearest
existing post as a starting point) and a `post` entry pointing at it.

## Studio (password-locked)

`/clients/` is the private studio (linked as "Studio" in the footer): every
client and their projects, and for each client a page laid out like its
`_clients/` folder (Docs, Reports, Final, PM, Research, Project). It's for
Zoe only. Markdown files (research, notes) open as pages of the studio at
their own address, e.g. `/clients/#/target-river/research/<name>`, so a link
works on any signed-in device.

Client-facing pages are locked separately, each with its own password, so a
client never holds the studio password. List one in `client.json`:
`"pages": [{ "path": "targriv", "from": "Reports/web" }]` publishes that
folder at `zoeallgaier.com/targriv/`. Its password is `_keys.json`
`pages.targriv` (made on first build; change it there and rebuild).

The source is `_clients/`, one folder per client, **gitignored**. The repo is
public, so it never gets committed. `scripts/build-clients.mjs` encrypts what
the site needs into `clients/d/` (AES-256-GCM, a key per file) and writes
`clients/gate.json`, which unlocks with a password (PBKDF2, 600k rounds).
Only ciphertext is committed.

```sh
node scripts/build-clients.mjs                              # rebuild clients/
node scripts/build-clients.mjs log "Target River" 1h30m "Task"  # log time (2h, .5h, 30m…)
node scripts/build-clients.mjs serve                         # run the site locally; the studio time forms save + rebuild
```

Per client folder: `client.json` (status, phases, results, billing),
`PM/time.csv`, and `Docs/` `Reports/` `Final/` `PM/` `Research/`, all
encrypted and listed. `Reports/_archive/` holds superseded versions. A folder with an
`index.html` is bundled into one page. `Project/` (working files) is counted,
never uploaded. Bracketed values like `"[email]"` show as placeholders.
New client: copy `_clients/_Client`. The password is in `_clients/_keys.json`;
change it and rebuild. Delete `_clients/.build-cache.json` to re-key everything.

## Working locally

Any static server will do; paths are absolute, so open the site at the server
root rather than as `file://`:

```sh
python3 -m http.server 8000
# → http://localhost:8000
```

## Images

The pages never make a visitor download an original. Every image on the home
grid and in a project gallery has WebP copies at display sizes beside it
(`name-800.webp`, `name-1400.webp`, `name-2000.webp`) and a `srcset` pointing
at them, so a phone pulls an 800px WebP instead of a multi-megabyte JPEG.

After adding or replacing an image in a page's `.work` grid or `.gallery`,
just put the plain `<img src="/_projects/…">` in the HTML and run:

```sh
python3 scripts/optimize-images.py
```

It shrinks the original to 2400px / JPEG 82 if it's bigger, writes the WebPs,
and fills in `srcset`/`sizes` for you. Re-running is safe.

Gallery videos should be short, silent, and re-encoded before committing — a
1080px H.264 loop is ~1–2MB, where an export straight from After Effects or
Premiere is often 5–10MB. With ffmpeg:

```sh
ffmpeg -i in.mp4 -an -vf "scale='if(lte(iw,ih),min(1080,iw),-2)':'if(lte(iw,ih),-2,min(1080,ih))'" \
  -c:v libx264 -preset slow -crf 26 -pix_fmt yuv420p -movflags +faststart out.mp4
ffmpeg -i out.mp4 -frames:v 1 -c:v libwebp -quality 78 out-poster.webp
```

…then embed it like this (no `autoplay` — that makes the browser download
every clip on page load; `js/media.js` plays each one as it scrolls into view):

```html
<video src="/_projects/…/out.mp4" poster="/_projects/…/out-poster.webp" muted loop playsinline preload="none" data-autoplay aria-hidden="true"></video>
```

Add `class="gallery-wide"` for 16:9 pieces or `class="gallery-tall"` for 9:16
social clips, so they aren't cropped to a square. Keep the 4K masters in
`_source/` (gitignored); GitHub rejects files over 100MB anyway.

## Fonts

Instrument Serif and Oxygen are served from `/fonts` (declared at the top of
`css/base.css`), not Google Fonts — one less connection to open before the
first screen can paint. Each page preloads the two faces that screen uses.
