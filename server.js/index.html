const express = require('express');
const multer = require('multer');
const AdmZip = require('adm-zip');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const compression = require('compression');

const app = express();

// ---- Settings (override with environment variables) ----
const PORT = process.env.PORT || 3000;
const UPLOAD_PASSWORD = process.env.UPLOAD_PASSWORD || '';            // empty = anyone can upload
const GAME_ORIGIN = (process.env.GAME_ORIGIN || '').replace(/\/$/, ''); // e.g. https://games.yoursite.com
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;    // upload size limit (zip or media file)
const MAX_UNZIPPED_BYTES = 600 * 1024 * 1024;  // total size after unpacking a zip
const MAX_FILES = 5000;
const MAX_ITEMS = 100;
const MEDIA_EXTS = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.mp4', '.webm', '.mov', '.m4v'];

const GAMES = path.join(__dirname, 'games'); // unpacked zips: games/<id>/...
const MEDIA = path.join(__dirname, 'media'); // audio/video files
const META = path.join(__dirname, 'meta');   // names and types: meta/<id>.json
const TMP = path.join(__dirname, 'tmp');     // uploads waiting to be processed
[GAMES, MEDIA, META, TMP].forEach(d => fs.mkdirSync(d, { recursive: true }));

// ---- Helpers ----
function passwordOk(given) {
  if (!UPLOAD_PASSWORD) return true;
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(UPLOAD_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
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
    if (total + e.header.size > MAX_UNZIPPED_BYTES) throw new Error('Zip is too big once unpacked');
    const data = e.getData();
    total += data.length;
    if (total > MAX_UNZIPPED_BYTES) throw new Error('Zip is too big once unpacked');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

function findHtmlFiles(dir, base = '') {
  let out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + item.name : item.name;
    if (item.isDirectory()) out = out.concat(findHtmlFiles(path.join(dir, item.name), rel));
    else if (/\.html?$/i.test(item.name)) out.push(rel);
  }
  return out;
}

// Pick the page to open: the shallowest index.html, otherwise the shallowest .html file.
function findEntry(dir) {
  const files = findHtmlFiles(dir);
  if (!files.length) return null;
  const depth = f => f.split('/').length;
  const byDepth = (a, b) => depth(a) - depth(b) || a.length - b.length;
  const indexes = files.filter(f => /(^|\/)index\.html?$/i.test(f)).sort(byDepth);
  return (indexes.length ? indexes : files.sort(byDepth))[0];
}

function cleanName(filename) {
  return path.basename(filename, path.extname(filename)).replace(/[^\w .\-]/g, '').trim().slice(0, 60) || 'Untitled';
}

// ---- Upload ----
function checkPassword(req, res, next) {
  if (!passwordOk(req.get('x-upload-password'))) return res.status(401).json({ error: 'Wrong upload password' });
  next();
}

const upload = multer({
  dest: TMP,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext !== '.zip' && !MEDIA_EXTS.includes(ext)) {
      return cb(new Error('Only .zip files and audio/video files (mp3, wav, ogg, m4a, aac, flac, mp4, webm, mov, m4v) are allowed'));
    }
    cb(null, true);
  }
});

// ---- Routes ----
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/api/config', (req, res) => res.json({ passwordRequired: !!UPLOAD_PASSWORD }));

app.post('/upload', checkPassword, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file received' });
  const id = Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const ext = path.extname(req.file.originalname).toLowerCase();
  const name = cleanName(req.file.originalname);
  try {
    if (fs.readdirSync(META).length >= MAX_ITEMS) throw new Error('The library is full');
    if (ext === '.zip') {
      const dest = path.join(GAMES, id);
      try {
        fs.mkdirSync(dest);
        extractZip(req.file.path, dest);
        const entry = findEntry(dest);
        if (!entry) throw new Error('No .html file found inside the zip');
        fs.writeFileSync(path.join(META, id + '.json'), JSON.stringify({ type: 'game', name, entry }));
      } catch (err) {
        fs.rmSync(dest, { recursive: true, force: true });
        throw err;
      }
    } else {
      const file = id + ext;
      fs.copyFileSync(req.file.path, path.join(MEDIA, file));
      fs.writeFileSync(path.join(META, id + '.json'), JSON.stringify({ type: 'media', name, file }));
    }
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not process that file' });
  } finally {
    fs.rm(req.file.path, { force: true }, () => {});
  }
});

app.get('/api/games', (req, res) => {
  const items = fs.readdirSync(META)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try {
        const id = f.slice(0, -5);
        const meta = JSON.parse(fs.readFileSync(path.join(META, f), 'utf8'));
        const t = fs.statSync(path.join(META, f)).mtimeMs;
        if (meta.type === 'media') {
          return { id, name: meta.name, type: 'media', url: '/media/' + encodeURIComponent(meta.file), t };
        }
        const entryPath = meta.entry.split('/').map(encodeURIComponent).join('/');
        return { id, name: meta.name, type: 'game', url: `${GAME_ORIGIN}/games/${id}/${entryPath}`, t };
      } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.t - a.t)
    .map(({ t, ...item }) => item);
  res.json(items);
});

// Audio/video files (only the allowed extensions are ever saved here).
app.use('/media', (req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); }, express.static(MEDIA, { maxAge: '7d', immutable: true }));

// The unpacked zip games. They run their own scripts, so see the note about GAME_ORIGIN.
app.use('/games', compression(), express.static(GAMES, { maxAge: '7d', immutable: true }));

app.use((err, req, res, next) => {
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 200 MB' : err.message;
  if (req.file) fs.rm(req.file.path, { force: true }, () => {});
  res.status(400).json({ error: msg });
});

const server = app.listen(PORT, () => console.log('Running on port ' + PORT));
server.requestTimeout = 0;      // don't cut off slow uploads of big files
server.headersTimeout = 65000;
server.keepAliveTimeout = 65000;
