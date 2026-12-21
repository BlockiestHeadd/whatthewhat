// Serves saved games from this browser's own storage so they run like normal web pages.
// Addresses look like  .../play/<game id>/<file path>
const DB_NAME = 'game-library';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('games')) db.createObjectStore('games', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getFile(db, key) {
  return new Promise((resolve, reject) => {
    const req = db.transaction('files').objectStore('files').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbPromise = null;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const base = new URL('play/', self.registration.scope);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  event.respondWith(serve(event.request, url, base));
});

async function serve(request, url, base) {
  let rel;
  try { rel = decodeURIComponent(url.pathname.slice(base.pathname.length)); }
  catch { return new Response('Bad address', { status: 400 }); }
  const slash = rel.indexOf('/');
  if (slash < 1) return new Response('Not found', { status: 404 });
  const id = rel.slice(0, slash);
  const path = rel.slice(slash + 1);
  try {
    dbPromise = dbPromise || openDb();
    const db = await dbPromise;
    let rec = path && !path.endsWith('/') ? await getFile(db, id + '/' + path) : undefined;
    if (!rec) {
      const dir = path === '' || path.endsWith('/') ? path : path + '/';
      rec = await getFile(db, id + '/' + dir + 'index.html'); // folder address -> its index.html
    }
    if (!rec) return new Response('Not found', { status: 404 });
    return respond(request, rec);
  } catch (err) {
    dbPromise = null;
    return new Response('Could not read the saved game: ' + (err && err.message), { status: 500 });
  }
}

function respond(request, rec) {
  const data = rec.data instanceof Uint8Array ? rec.data : new Uint8Array(rec.data);
  const headers = {
    'Content-Type': rec.type || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes'
  };
  // Audio and video need "partial content" answers to play and seek, especially in Safari.
  const range = request.headers.get('range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m && (m[1] || m[2])) {
    const size = data.length;
    let start, end;
    if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    }
    return new Response(data.subarray(start, end + 1), {
      status: 206,
      headers: Object.assign({}, headers, {
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Content-Length': String(end - start + 1)
      })
    });
  }
  return new Response(data, { status: 200, headers: Object.assign({}, headers, { 'Content-Length': String(data.length) }) });
}
