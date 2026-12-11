/* locked.js — opens a password-locked client page (zoeallgaier.com/<path>/).

   gate.json beside the page holds one sealed slot. The password is
   stretched with PBKDF2 and opens it; the slot names the encrypted page in
   /clients/d/ and its key. The page is decrypted here and swapped in for
   the sign-in, at the same address, so its own links and anchors work.
   Built by scripts/build-clients.mjs. */
(function () {
  'use strict';

  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const base = location.pathname.replace(/[^/]*$/, '');
  const STORE = 'za-page:' + base;
  const form = document.getElementById('cl-login');
  const msg = document.getElementById('cl-msg');
  const input = document.getElementById('cl-password');

  async function unlock(password) {
    const res = await fetch(base + 'gate.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('gate');
    const gate = await res.json();
    const raw = await crypto.subtle.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(gate.salt), iterations: gate.iterations },
      raw, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    for (const e of gate.entries) {
      try { return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(e.iv) }, key, fromB64(e.ct)))); }
      catch { /* not this slot */ }
    }
    return null;
  }

  async function open(s) {
    const res = await fetch(`/clients/d/${s.id}.bin`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('missing');
    const buf = new Uint8Array(await res.arrayBuffer());
    const key = await crypto.subtle.importKey('raw', fromB64(s.key), 'AES-GCM', false, ['decrypt']);
    const html = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12)));
    const hash = location.hash;
    document.open();
    document.write(html);
    document.close();
    // Land on the part the link pointed at.
    if (hash) requestAnimationFrame(() => { history.replaceState(null, '', hash); dispatchEvent(new HashChangeEvent('hashchange')); document.getElementById(hash.slice(1))?.scrollIntoView(); });
  }

  if (!window.crypto?.subtle) { msg.textContent = 'This browser can’t open the page. Try a current Safari, Chrome or Firefox.'; return; }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    msg.textContent = 'Checking…';
    try {
      const s = await unlock(input.value.trim());
      if (!s) { msg.textContent = 'Wrong password.'; input.select(); return; }
      (document.getElementById('cl-remember').checked ? localStorage : sessionStorage).setItem(STORE, JSON.stringify(s));
      msg.textContent = 'Opening…';
      await open(s);
    } catch {
      msg.textContent = 'Couldn’t reach the server. Try again in a moment.';
    } finally {
      button.disabled = false;
    }
  });

  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || sessionStorage.getItem(STORE) || 'null'); } catch { /* none */ }
  if (saved) open(saved).catch(() => {
    // The page was rebuilt with a new key: sign in again.
    localStorage.removeItem(STORE); sessionStorage.removeItem(STORE);
    msg.textContent = 'This page was updated. Enter the password again.';
    input.focus();
  });
  else input.focus();
}());
