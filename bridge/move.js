// Forwarding page for the OLD web address. It packs this game's saved data
// (accounts, tokens, stats, keybinds, settings) into the link's #fragment and
// sends the player to the new address, where js/core/migrate.js merges it in.
// The fragment never leaves the browser: it isn't sent to GitHub or anyone else.
//
// The address below is the ONLY place the data can go. It is written here on
// purpose and can't be changed from the link, so nobody can make this page
// send someone's data elsewhere.
const NEW_SITE = 'https://puckbros.github.io/';

// left behind: the admin's remembered key (the admin types the passphrase again)
const SKIP = new Set(['puckbros.admin.key.v1', 'puckbros.admin.session.v2']);

(async () => {
  // keep the page the player asked for: /PuckBros/admin.html -> NEW_SITE/admin.html
  const m = location.pathname.match(/\/puckbros\/(.*)$/i);
  const target = NEW_SITE + ((m && m[1]) || '') + location.search;
  let hash = '';
  try {
    const items = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('puckbros') && !SKIP.has(k)) items[k] = localStorage.getItem(k);
    }
    if (Object.keys(items).length) {
      let bytes = new TextEncoder().encode(JSON.stringify({ v: 1, at: Date.now(), items }));
      let flag = 0;
      if (window.CompressionStream) {
        const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        bytes = new Uint8Array(await new Response(s).arrayBuffer());
        flag = 1;
      }
      const all = new Uint8Array(bytes.length + 1);
      all[0] = flag;
      all.set(bytes, 1);
      let bin = '';
      for (let i = 0; i < all.length; i += 0x8000) bin += String.fromCharCode(...all.subarray(i, i + 0x8000));
      const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (b64.length < 1500000) hash = '#move=' + b64;
    }
  } catch {}
  location.replace(target + hash);
})();
