'use strict';
/*
  WhatTheWhat server
  - Online games: people upload a .zip or .html game, everyone can play or download it
  - Popularity: plays and downloads are counted, the list is sorted by them
  - AI helper: answers questions and writes game code (uses your Anthropic API key)

  Settings are environment variables (see the list below). Only ANTHROPIC_API_KEY is
  needed for the AI page; everything else has a safe default.
*/
const express = require('express');
const multer = require('multer');
const AdmZip = require('adm-zip');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');          // where games are stored
const UPLOAD_PASSWORD = env.UPLOAD_PASSWORD || '';                       // empty = anyone can upload
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';                         // needed to delete games (empty = deleting is off)
const ALLOWED_ORIGIN = (env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
const MAX_UPLOAD_BYTES = (Number(env.MAX_UPLOAD_MB) || 60) * 1048576;
const MAX_UNPACKED_BYTES = (Number(env.MAX_UNPACKED_MB) || 300) * 1048576;
const MAX_FILES = 5000;
const MAX_GAMES = Number(env.MAX_GAMES) || 200;
const UPLOADS_PER_HOUR = Number(env.UPLOADS_PER_HOUR) || 6;              // per person (IP address)
const AI_KEY = env.ANTHROPIC_API_KEY || '';
const AI_MODEL = env.AI_MODEL || 'claude-sonnet-5-5';
const AI_URL = env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1/messages';
const AI_DAILY_LIMIT = Number(env.AI_DAILY_LIMIT) || 500;                // all people together, per day
const AI_PER_10_MIN = Number(env.AI_PER_10_MIN) || 15;                   // per person (IP address)

const GAMES = path.join(DATA_DIR, 'games');       // unpacked games: games/<id>/...
const ORIG = path.join(DATA_DIR, 'originals');    // the file as it was uploaded (used for Download)
const TMP = path.join(DATA_DIR, 'tmp');           // uploads being processed
const INDEX = path.join(DATA_DIR, 'index.json');  // the list of games and their counts
[GAMES, ORIG, TMP].forEach(d => fs.mkdirSync(d, { recursive: true }));
fs.readdirSync(TMP).forEach(f => fs.rmSync(path.join(TMP, f), { recursive: true, force: true }));

// ---- The list of games (kept in memory, saved to index.json) ----
let games = {};
try { games = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { games = {}; }
let saveTimer = null;
function saveIndexNow() {
  clearTimeout(saveTimer); saveTimer = null;
  const tmp = INDEX + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(games));
  fs.renameSync(tmp, INDEX);
}
function saveIndexSoon() { if (!saveTimer) saveTimer = setTimeout(saveIndexNow, 1500); }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { saveIndexNow(); } catch {} process.exit(0); });

// ---- Small helpers ----
const hash = s => crypto.createHash('sha256').update(String(s || '')).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));
const newId = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
const validId = id => /^[a-z0-9]{6,40}$/.test(String(id));

function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const cut = Date.now() - windowMs;
    for (const [k, v] of hits) { const f = v.filter(t => t > cut); if (f.length) hits.set(k, f); else hits.delete(k); }
  }, 60000).unref();
  return key => {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => t > now - windowMs);
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now); hits.set(key, arr); return true;
  };
}
const uploadLimit = limiter(UPLOADS_PER_HOUR, 60 * 60 * 1000);
const aiLimit = limiter(AI_PER_10_MIN, 10 * 60 * 1000);

// Count a play or download once per person per game per 10 minutes.
const counted = new Map();
setInterval(() => { const cut = Date.now() - 600000; for (const [k, t] of counted) if (t < cut) counted.delete(k); }, 60000).unref();
function countOnce(req, id, kind) {
  const key = req.ip + '|' + id + '|' + kind;
  if (counted.has(key)) return false;
  counted.set(key, Date.now());
  return true;
}

let aiDay = '', aiUsed = 0;
function aiBudgetLeft() {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== aiDay) { aiDay = day; aiUsed = 0; }
  return aiUsed < AI_DAILY_LIMIT;
}

// Unpack a zip, refusing paths that escape the folder and zips that are too big.
function extractZip(zipPath, dest) {
  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length > MAX_FILES) throw new Error('Too many files in the zip');
  const root = path.resolve(dest) + path.sep;
  let total = 0;
  for (const e of entries) {
    if (e.entryName.startsWith('__MACOSX/')) continue;
    const target = path.resolve(dest, e.entryName);
    if (!target.startsWith(root)) throw new Error('Zip contains an unsafe file path');
    if (e.isDirectory) { fs.mkdirSync(target, { recursive: true }); continue; }
    if (total + e.header.size > MAX_UNPACKED_BYTES) throw new Error('Zip is too big once unpacked');
    const data = e.getData();
    total += data.length;
    if (total > MAX_UNPACKED_BYTES) throw new Error('Zip is too big once unpacked');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

function listFiles(dir, base = '') {
  let out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + item.name : item.name;
    if (item.isDirectory()) out = out.concat(listFiles(path.join(dir, item.name), rel));
    else out.push(rel);
  }
  return out;
}

// Pick the page to open: the shallowest index.html, otherwise the shallowest .html file.
function findEntry(files) {
  const html = files.filter(f => /\.html?$/i.test(f));
  if (!html.length) return null;
  const depth = f => f.split('/').length;
  const byDepth = (a, b) => depth(a) - depth(b) || a.length - b.length;
  const indexes = html.filter(f => /(^|\/)index\.html?$/i.test(f)).sort(byDepth);
  return (indexes.length ? indexes : html.sort(byDepth))[0];
}

const cleanName = s => String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const score = g => g.plays + 2 * g.downloads;

// ---- The app ----
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // hosts like Render sit behind a proxy; this makes req.ip the visitor's address

// Lets your website (on another address) talk to this server.
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin) {
    const clean = origin.replace(/\/+$/, '');
    if (ALLOWED_ORIGIN.includes('*')) res.set('Access-Control-Allow-Origin', '*');
    else if (ALLOWED_ORIGIN.includes(clean)) { res.set('Access-Control-Allow-Origin', clean); res.set('Vary', 'Origin'); }
  }
  res.set('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'content-type,x-upload-password,x-admin-password');
  res.set('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/', (req, res) => res.type('text').send('WhatTheWhat server is running.'));
app.get('/api/health', (req, res) => res.json({ ok: true }));

app.get('/api/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    uploadPasswordRequired: !!UPLOAD_PASSWORD,
    aiEnabled: !!AI_KEY,
    maxUploadMb: Math.round(MAX_UPLOAD_BYTES / 1048576)
  });
});

// The list, most popular first.
app.get('/api/games', (req, res) => {
  const list = Object.values(games)
    .sort((a, b) => score(b) - score(a) || b.created - a.created)
    .map(g => ({
      id: g.id, name: g.name, kind: g.kind, plays: g.plays, downloads: g.downloads,
      size: g.size, files: g.files, created: g.created,
      play: '/play/' + g.id + '/' + g.entry.split('/').map(encodeURIComponent).join('/')
    }));
  res.set('Cache-Control', 'no-store');
  res.json(list);
});

// Upload a game.
function checkUploadPassword(req, res, next) {
  if (UPLOAD_PASSWORD && !safeEqual(req.get('x-upload-password'), UPLOAD_PASSWORD)) {
    return res.status(401).json({ error: 'Wrong upload password' });
  }
  next();
}
function checkUploadRate(req, res, next) {
  if (!uploadLimit(req.ip)) return res.status(429).json({ error: 'You uploaded a lot just now. Please wait a while and try again.' });
  if (Object.keys(games).length >= MAX_GAMES) return res.status(400).json({ error: 'The online library is full' });
  next();
}
const upload = multer({
  dest: TMP,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 },
  fileFilter: (req, file, cb) => {
    if (!/\.(zip|html?)$/i.test(file.originalname)) return cb(new Error('Only .zip and .html files can be uploaded'));
    cb(null, true);
  }
});

app.post('/api/games', checkUploadPassword, checkUploadRate, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const id = newId();
  const dest = path.join(GAMES, id);
  const isZip = /\.zip$/i.test(req.file.originalname);
  try {
    fs.mkdirSync(dest);
    if (isZip) extractZip(req.file.path, dest);
    else fs.copyFileSync(req.file.path, path.join(dest, 'index.html'));
    const files = listFiles(dest);
    const entry = findEntry(files);
    if (!entry) throw new Error('No .html page found inside the zip');
    fs.renameSync(req.file.path, path.join(ORIG, id + (isZip ? '.zip' : '.html')));
    games[id] = {
      id, kind: isZip ? 'zip' : 'html', entry, files: files.length, size: req.file.size,
      name: cleanName(req.body && req.body.name) || cleanName(path.basename(req.file.originalname, path.extname(req.file.originalname))) || 'Game',
      created: Date.now(), plays: 0, downloads: 0
    };
    saveIndexNow();
    res.json({ ok: true, id });
  } catch (err) {
    fs.rmSync(dest, { recursive: true, force: true });
    res.status(400).json({ error: err.message || 'Could not unpack that file' });
  } finally {
    fs.rm(req.file.path, { force: true }, () => {});
  }
});

// Count a play (the game itself is opened straight from /play/...).
app.post('/api/games/:id/play', (req, res) => {
  const g = validId(req.params.id) && games[req.params.id];
  if (!g) return res.status(404).json({ error: 'No such game' });
  if (countOnce(req, g.id, 'play')) { g.plays++; saveIndexSoon(); }
  res.json({ plays: g.plays });
});

// Download the original file (also counts as popularity).
app.get('/api/games/:id/download', (req, res) => {
  const g = validId(req.params.id) && games[req.params.id];
  if (!g) return res.status(404).json({ error: 'No such game' });
  const file = path.join(ORIG, g.id + (g.kind === 'zip' ? '.zip' : '.html'));
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'File is missing' });
  if (countOnce(req, g.id, 'download')) { g.downloads++; saveIndexSoon(); }
  const nice = g.name.replace(/[^\w .-]/g, '_') + (g.kind === 'zip' ? '.zip' : '.html');
  res.set('Cache-Control', 'no-store');
  res.download(file, nice);
});

// Remove a game (needs the admin password).
app.delete('/api/games/:id', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(403).json({ error: 'Deleting is turned off on this server' });
  if (!safeEqual(req.get('x-admin-password'), ADMIN_PASSWORD)) return res.status(403).json({ error: 'Wrong admin password' });
  const g = validId(req.params.id) && games[req.params.id];
  if (!g) return res.status(404).json({ error: 'No such game' });
  delete games[g.id];
  fs.rmSync(path.join(GAMES, g.id), { recursive: true, force: true });
  fs.rmSync(path.join(ORIG, g.id + (g.kind === 'zip' ? '.zip' : '.html')), { force: true });
  saveIndexNow();
  res.json({ ok: true });
});

// The unpacked games, played straight from here.
app.use('/play', (req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); },
  compression(), express.static(GAMES, { maxAge: '7d', immutable: true }));

// ---- The AI helper ----
const SYSTEM_PROMPT = `You are the helper on WhatTheWhat, a website where people keep browser games on their own device and can share them online. Talk simply and kindly (many users are young) and keep answers short unless you are writing code. Stay on topic: the website, its games, making simple web games, and basic web help.

How the site works (use this to troubleshoot):
- "Add a game" saves a .zip file, an .html file, or pasted HTML code into "My games". Games are saved on this device only (in the browser's storage). Nothing is uploaded unless the person presses Upload.
- A .zip must contain an .html page. index.html is best. Folders inside are fine. It must be a web game that works on its own: if it loads files from other websites, it may not work.
- Play opens the game in a new tab. If nothing opens: on an iPad go to Settings, Apps, Safari and turn off "Block Pop-ups".
- If Play says it can't play: the file sw.js must sit in the same folder as the site's index.html, and the site must use https. Private tabs don't work.
- Safari can erase saved website data if the site isn't visited for about a week. Clearing website data deletes My games.
- "Online games" are games other people uploaded, sorted by popularity. Play opens it online, Download saves a copy into My games. The first load can take up to a minute while the server wakes up.
- Edit (in My games) can rename a game, change the code of a one-file game, or delete it.

If someone asks for a game, reply with ONE complete game in a single \`\`\`html code block: one self-contained file, no external libraries or links, works with touch and keyboard, sized to fit a tablet screen. Make sure the code is complete and correct, and never say you tested it. After the code, add 2 or 3 short sentences: copy the code, open "Add a game", paste it, name it, press Save. If you don't know why something isn't working, say so and suggest the next thing to try.`;

function cleanMessages(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const m of input.slice(-20)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') return null;
    const text = m.content.trim().slice(0, 8000);
    if (!text) continue;
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += '\n\n' + text; // roles must alternate
    else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

app.post('/api/ai', express.json({ limit: '200kb' }), async (req, res) => {
  if (!AI_KEY) return res.status(503).json({ error: 'The AI helper is not set up yet.' });
  const messages = cleanMessages(req.body && req.body.messages);
  if (!messages) return res.status(400).json({ error: 'Send a message first.' });
  if (!aiLimit(req.ip)) return res.status(429).json({ error: 'You are asking a lot of questions. Please wait a few minutes and try again.' });
  if (!aiBudgetLeft()) return res.status(429).json({ error: "The AI helper has reached its limit for today. Try again tomorrow." });
  aiUsed++;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 90000);
  try {
    const r = await fetch(AI_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: AI_MODEL, max_tokens: 4096, system: SYSTEM_PROMPT, messages }),
      signal: abort.signal
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('AI error', r.status, JSON.stringify(data).slice(0, 300));
      return res.status(502).json({ error: 'The AI had a problem. Please try again in a minute.' });
    }
    const reply = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    if (!reply) return res.status(502).json({ error: 'The AI sent an empty answer. Please try again.' });
    res.json({ reply });
  } catch (err) {
    console.error('AI request failed', err && err.message);
    res.status(502).json({ error: err && err.name === 'AbortError' ? 'The AI took too long. Please try again.' : 'Could not reach the AI. Please try again.' });
  } finally {
    clearTimeout(timer);
  }
});

app.use((err, req, res, next) => {
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'That file is over ' + Math.round(MAX_UPLOAD_BYTES / 1048576) + ' MB'
    : err.type === 'entity.parse.failed' ? 'Bad request' : err.message || 'Request failed';
  if (req.file) fs.rm(req.file.path, { force: true }, () => {});
  res.status(err.status && err.status < 500 ? err.status : 400).json({ error: msg });
});

const server = app.listen(PORT, () => console.log('WhatTheWhat server running on port ' + PORT));
server.requestTimeout = 0;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
