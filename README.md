# zoeallgaier.com

Portfolio and **the Archive** (a personal feed of posts, finds, library entries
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
archive/           The feed: content.json (data) + main.js (renderer)
archive/posts/     Long-form written posts, one HTML file each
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

Anything the router can't take — an external link, a file, the Archive, a failed
fetch — falls through to an ordinary page load, so nothing depends on the JS
succeeding.

## Adding to the Archive

The feed renders from [`archive/content.json`](archive/content.json).
Add a new entry to the **top** of the array and push:

```jsonc
{ "type": "photo", "image": "/_projects/archive/my-photo.jpg",
  "note": "Caption goes here.", "date": "2026-08-28" }
```

`type` is one of `post`, `find`, `library`, or `photo`, each with its own
colour treatment. Any entry may carry an `image`; a bare image opens in the
lightbox, one paired with a `url` becomes a link instead.

Drop the image in `_projects/archive/` alongside it. Resize before committing
— nothing on the site needs to be wider than about 2400px.

A long-form piece gets its own file in `archive/posts/` (copy the nearest
existing post as a starting point) and a `post` entry pointing at it.

## Studio (password-locked)

`/clients/` is the private studio (linked as "Studio" in the footer): every
client, with time logged against each project. It's for Zoe only. On desktop
a client opens in a large panel on the right (`/clients/#/target-river`):
its contact, a description per project, its files, its client pages and its
notes. Docs lists only the official papers (contract, invoices); the outside
links in `client.json` `links` sit under Research, after the research files. On phones it unfolds in place. The project descriptions and notes are
written right there and sync across devices through the time inbox; a
description starts as the project's `summary` in `client.json`. Markdown files (research, notes) open as pages of the studio at
their own address, e.g. `/clients/#/target-river/research/<name>`, so a link
works on any signed-in device.

Client-facing pages are locked separately from the studio, so a client never
holds the studio password. List one in `client.json`:
`"pages": [{ "path": "targriv", "from": "Reports/web" }]` publishes that
folder at `zoeallgaier.com/targriv/`. Its password is `_keys.json`
`pages.targriv` (made on first build; change it there and rebuild). One
password per client: a client's second page takes its first page's password,
and the build warns if two of a client's pages differ.

A client page can list its files: put an empty `<div data-files></div>` where
they should go and the build fills it with cards (the page styles them): the
contract (marked draft, out for signature or signed, as it goes), each invoice in `Docs/` (any file named `Invoice…`,
e.g. `Invoice 001.pdf`), the whole page as a PDF, and the client's outside
links (`pages` entries with a real `url`; a `[placeholder]` stays off the
page). The PDF is printed from the page by headless
Chrome, through the page's own `@media print` styles, into `Reports/PDF/`
beside `Reports/web/`, and only again when the page changes. Each file is
sealed separately and fetched only when it's clicked.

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
Contracts: write `Docs/Contract.md`, then sign it through DocuSign with
`scripts/contract.mjs`. It renders the PDF (blanks highlighted), places the
signature fields itself, sends it (you sign first, then the client, each from
DocuSign's email), and once everyone has signed saves
`Docs/Contract (signed).pdf` and rebuilds. A real send rebuilds too, so the
client's page shows the contract as out for signature, then the signed copy.
Push after `send` and after `status`. Rebuild after `contract.mjs pdf` to
update the draft on the page. In the studio, the contract opens straight to
its PDF (the signed one once there is one).

```sh
node scripts/contract.mjs setup                       # one time: connect DocuSign (keys stay in _clients/)
node scripts/contract.mjs pdf    "Target River"       # just the PDF
node scripts/contract.mjs send   "Target River"       # refuses while any [blank] is left; --test sends only to you
node scripts/contract.mjs status "Target River"       # who has signed; fetches the signed copy when done
node scripts/contract.mjs void   "Target River" "why" # withdraw it to change something, then send again
```

Without API access (e.g. DocuSign's Personal plan), send from DocuSign's
website and tell the build by hand:

```sh
node scripts/contract.mjs pdf    "Target River"                 # upload Docs/Contract.pdf to DocuSign, add both signers, send
node scripts/contract.mjs sent   "Target River"                 # the page shows it as out for signature
node scripts/contract.mjs signed "Target River" ~/Downloads/x.pdf  # the completed PDF from DocuSign; the page offers it
```

Going live: DocuSign starts in its developer sandbox (watermarked, not
binding). For real contracts you need a paid DocuSign plan with API access,
then "Go live" on the app in Apps and Keys. In the production account's Apps
and Keys, add `_clients/_docusign.pub.pem` to the app again and note its User
ID (it differs from the sandbox one). Then put `"env": "production"`, that
User ID and the production account id in `_clients/_docusign.json`, and run
`setup` again.

Clients are managed in the studio itself. The blank "New client" title at the
foot of the board adds one: type a name, press Enter, and it shows at once with
the template's blanks; the next build copies `_clients/_Client` into a folder
named for it. A client's name at the head of its panel renames it (the folder
and slug stay). Archive is the tray icon beside an open client's close (a link at the foot of
the client on phones). Archived clients fold away under an Archive heading below
the board, in the same rows as the rest; open one to restore it or delete it.
Only an archived client can be deleted, which moves its folder to
`_clients/_deleted/`. All of it syncs through the same gist as time and notes.

New client by hand: copy `_clients/_Client`. The password is in `_clients/_keys.json`;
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
