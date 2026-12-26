import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  db, tx, nowIso, dbStats, DATA_DIR, AUDIO_DIR, IMAGE_DIR, SOUNDFONT_DIR,
} from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8788);
const COOKIE = 'bl_session';
const SESSION_DAYS = 30;
const MAX_CLIP_BYTES = 80 * 1024 * 1024;

const GENRES = ['Hip Hop', 'Pop', 'Rock', 'Electronic', 'R&B', 'Lo-Fi', 'Jazz', 'Indie', 'Classical', 'Other'];
const COLORS = ['#f12c18', '#ff7a1a', '#f5b41a', '#22c55e', '#14b8a6', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#f43f5e'];
const RESERVED_USERNAMES = new Set(['discover', 'feed', 'library', 'studio', 'track', 'login', 'signup', 'explore', 'search', 'notifications', 'settings', 'api', 'uploads', 'u', 'admin', 'about', 'account', 'new', 'hot-now']);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

/* ------------------------------------------------------------------ */
/* Utilities                                                           */
/* ------------------------------------------------------------------ */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new HttpError(status, message); };

function parseCookies(header = '') {
  const out = {};
  header.split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  });
  return out;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  let actual;
  try { actual = crypto.scryptSync(password, salt, 64); } catch { return false; }
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

const colorFor = (seed = '') => {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
};

const publicUser = (u) => u ? ({
  id: u.id,
  username: u.username,
  displayName: u.display_name,
  bio: u.bio || '',
  location: u.location || '',
  avatarColor: u.avatar_color || '#3b82f6',
  avatarUrl: u.avatar_url || null,
  createdAt: u.created_at,
}) : null;

const isHexColor = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
const clampNum = (v, min, max, fallback = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const escapeLike = (s) => String(s).replace(/[\\%_]/g, '\\$&');
const timeAgoHours = (iso) => Math.max(0, (Date.now() - new Date(iso).getTime()) / 3600000);

function setSessionCookie(res, token) {
  const maxAge = SESSION_DAYS * 24 * 3600;
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}
function createSession(userId, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 24 * 3600 * 1000;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?,?,?,?)').run(token, userId, expires, nowIso());
  setSessionCookie(res, token);
  return token;
}

/* ------------------------------------------------------------------ */
/* Database-backed user preferences                                    */
/* ------------------------------------------------------------------ */

const DEFAULT_PREFERENCES = Object.freeze({ volume: 0.8, promoDismissed: false });

function getPreferences(userId) {
  const row = db.prepare('SELECT data FROM user_preferences WHERE user_id = ?').get(userId);
  let raw = {};
  try { raw = row ? JSON.parse(row.data) : {}; } catch { raw = {}; }
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const volume = Number(r.volume);
  return {
    volume: Number.isFinite(volume) ? Math.round(clampNum(volume, 0, 1, DEFAULT_PREFERENCES.volume) * 1000) / 1000 : DEFAULT_PREFERENCES.volume,
    promoDismissed: Boolean(r.promoDismissed),
  };
}

function savePreferences(userId, patch) {
  const b = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const next = { ...getPreferences(userId) };
  if (b.volume !== undefined) {
    const volume = Number(b.volume);
    if (!Number.isFinite(volume) || volume < 0 || volume > 1) fail(400, 'Volume must be a number between 0 and 1.');
    next.volume = Math.round(volume * 1000) / 1000;
  }
  if (b.promoDismissed !== undefined) {
    if (typeof b.promoDismissed !== 'boolean') fail(400, 'promoDismissed must be true or false.');
    next.promoDismissed = b.promoDismissed;
  }
  db.prepare(`INSERT INTO user_preferences (user_id, data, updated_at) VALUES (?,?,?)
              ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
    .run(userId, JSON.stringify(next), nowIso());
  return next;
}

const authResponse = (user) => ({ user: publicUser(user), preferences: getPreferences(user.id) });

/* ------------------------------------------------------------------ */
/* Request context                                                     */
/* ------------------------------------------------------------------ */

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  req.cookies = parseCookies(req.headers.cookie || '');
  req.user = null;
  const token = req.cookies[COOKIE];
  if (token) {
    const row = db.prepare(`
      SELECT s.token, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?
    `).get(token);
    if (row) {
      if (row.expires_at > Date.now()) req.user = row;
      else db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    }
  }
  req.viewerId = req.user ? req.user.id : '';
  next();
});

function requireAuth(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Please log in to continue.'));
  next();
}

app.get('/api/health', (req, res) => {
  try {
    const info = dbStats();
    res.json({
      ok: true,
      service: 'BandCraft',
      database: {
        engine: info.engine,
        schemaVersion: info.schemaVersion,
        tables: info.tables.length,
        sizeBytes: info.sizeBytes,
      },
      uptime: Math.round(process.uptime()),
    });
  } catch {
    res.status(503).json({ ok: false, service: 'BandCraft', database: { engine: 'sqlite', ok: false } });
  }
});

/* ------------------------------------------------------------------ */
/* Raw upload routes (must be mounted before JSON parser)              */
/* ------------------------------------------------------------------ */

const AUDIO_MIME_EXT = {
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/vnd.wave': 'wav',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
  'audio/flac': 'flac', 'audio/x-flac': 'flac', 'application/octet-stream': 'bin',
};
const EXT_MIME = {
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', webm: 'audio/webm',
  m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', bin: 'application/octet-stream',
};
const NAME_EXT = { wav: 'wav', wave: 'wav', mp3: 'mp3', ogg: 'ogg', oga: 'ogg', webm: 'webm', m4a: 'm4a', mp4: 'm4a', aac: 'aac', flac: 'flac' };

app.post('/api/audio', requireAuth, express.raw({ type: () => true, limit: MAX_CLIP_BYTES }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 32) fail(400, 'No audio data was received.');
  let mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'audio'));
  const nameExt = (rawName.split('.').pop() || '').toLowerCase();
  if (!AUDIO_MIME_EXT[mime]) {
    if (mime === '' || mime === 'binary/octet-stream') mime = 'application/octet-stream';
    else fail(415, 'Unsupported audio type.');
  }
  let ext = AUDIO_MIME_EXT[mime];
  if (ext === 'bin') ext = NAME_EXT[nameExt] || '';
  if (!ext) fail(415, 'Unsupported audio file type. Use WAV, MP3, OGG, M4A, AAC, FLAC or WebM.');
  const id = crypto.randomUUID();
  const filename = `${id}.${ext}`;
  fs.writeFileSync(path.join(AUDIO_DIR, filename), buf);
  const duration = clampNum(req.headers['x-duration'], 0, 3600, 0);
  const kind = ['clip', 'mix'].includes(String(req.headers['x-kind'])) ? String(req.headers['x-kind']) : 'clip';
  const url = `/uploads/audio/${filename}`;
  db.prepare(`INSERT INTO audio_assets (id, user_id, url, duration, mime, size, kind, original_name, created_at)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(id, req.user.id, url, duration, EXT_MIME[ext] || 'audio/wav', buf.length, kind, rawName.slice(0, 120), nowIso());
  res.status(201).json({ id, url, duration, size: buf.length, mime: EXT_MIME[ext] || 'audio/wav', kind });
});

app.post('/api/avatar', requireAuth, express.raw({ type: () => true, limit: '4mb' }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length < 12) fail(400, 'No image was received.');
  let ext = '';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) ext = 'jpg';
  else if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) ext = 'png';
  else if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
  else if (buf.subarray(0, 4).toString() === 'GIF8') ext = 'gif';
  if (!ext) fail(400, 'Please upload a JPEG, PNG, WebP or GIF image.');
  const filename = `${crypto.randomUUID()}.${ext}`;
  fs.writeFileSync(path.join(IMAGE_DIR, filename), buf);
  const url = `/uploads/images/${filename}`;
  db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(url, req.user.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.status(201).json({ avatarUrl: url, user: publicUser(fresh) });
});

/* SoundFont 2 (.sf2) banks — stored next to audio and served from /uploads/soundfonts. */
const MAX_SOUNDFONT_BYTES = 32 * 1024 * 1024;
app.post('/api/soundfonts', requireAuth, express.raw({ type: () => true, limit: MAX_SOUNDFONT_BYTES }), (req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || buf.length === 0) fail(400, 'No SoundFont data was received.');
  if (buf.length < 64 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'sfbk') {
    fail(415, 'That file is not a SoundFont 2 (.sf2) bank.');
  }
  let rawName = 'soundfont.sf2';
  try { rawName = decodeURIComponent(String(req.headers['x-file-name'] || 'soundfont.sf2')); } catch { rawName = 'soundfont.sf2'; }
  const name = (rawName.split(/[\\/]/).pop() || 'soundfont.sf2').replace(/\.sf2$/i, '').trim().slice(0, 80) || 'soundfont';
  const id = crypto.randomUUID();
  const filename = `${id}.sf2`;
  fs.writeFileSync(path.join(SOUNDFONT_DIR, filename), buf);
  const url = `/uploads/soundfonts/${filename}`;
  res.status(201).json({ id, url, name, size: buf.length, mime: 'audio/x-soundfont', createdAt: nowIso() });
});

app.use(express.json({ limit: '2mb' }));

/* ------------------------------------------------------------------ */
/* Serializers and shared queries                                      */
/* ------------------------------------------------------------------ */

const TRACK_BASE = `
  SELECT t.id, t.user_id, t.project_id, t.title, t.description, t.genre, t.tags, t.audio_url,
         t.duration, t.cover_color, t.plays, t.forked_from, t.published_at, t.created_at, t.updated_at,
         u.username, u.display_name, u.avatar_color, u.avatar_url,
         (SELECT COUNT(*) FROM likes l WHERE l.track_id = t.id) AS likes_count,
         (SELECT COUNT(*) FROM comments c WHERE c.track_id = t.id) AS comments_count,
         EXISTS(SELECT 1 FROM likes l2 WHERE l2.track_id = t.id AND l2.user_id = ?) AS liked,
         EXISTS(SELECT 1 FROM follows f WHERE f.following_id = t.user_id AND f.follower_id = ?) AS is_following
  FROM tracks t JOIN users u ON u.id = t.user_id
`;

function mapTrack(row) {
  if (!row) return null;
  let tags = [];
  try { tags = JSON.parse(row.tags || '[]'); } catch {}
  return {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    title: row.title,
    description: row.description || '',
    genre: row.genre || 'Other',
    tags: Array.isArray(tags) ? tags : [],
    audioUrl: row.audio_url,
    duration: Number(row.duration) || 0,
    coverColor: row.cover_color || null,
    plays: Number(row.plays) || 0,
    likesCount: Number(row.likes_count) || 0,
    commentsCount: Number(row.comments_count) || 0,
    liked: !!row.liked,
    isFollowing: !!row.is_following,
    forkedFrom: row.forked_from || null,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    artist: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      avatarColor: row.avatar_color || '#3b82f6',
      avatarUrl: row.avatar_url || null,
    },
  };
}

function getTrack(id, viewerId = '') {
  const row = db.prepare(`${TRACK_BASE} WHERE t.id = ?`).get(viewerId, viewerId, id);
  return mapTrack(row);
}

function hotScore(track) {
  const age = timeAgoHours(track.publishedAt);
  const engagement = track.likesCount * 5 + track.commentsCount * 4 + track.plays * 0.08;
  return (engagement + 1) / Math.pow(age + 2, 0.3);
}

function listTracks({ viewerId = '', where = [], params = [], sort = 'hot', limit = 24, offset = 0 } = {}) {
  const sql = `${TRACK_BASE} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
  const rows = db.prepare(sql).all(viewerId, viewerId, ...params);
  let tracks = rows.map(mapTrack);
  if (sort === 'new') tracks.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  else if (sort === 'top') tracks.sort((a, b) => b.plays - a.plays || b.likesCount - a.likesCount);
  else tracks.sort((a, b) => hotScore(b) - hotScore(a) || new Date(b.publishedAt) - new Date(a.publishedAt));
  const total = tracks.length;
  tracks = tracks.slice(offset, offset + limit);
  return { tracks, total };
}

function getComments(trackId) {
  return db.prepare(`
    SELECT c.id, c.body, c.created_at, c.user_id, u.username, u.display_name, u.avatar_color, u.avatar_url
    FROM comments c JOIN users u ON u.id = c.user_id
    WHERE c.track_id = ? ORDER BY c.created_at DESC
  `).all(trackId).map((c) => ({
    id: c.id,
    body: c.body,
    createdAt: c.created_at,
    userId: c.user_id,
    user: { id: c.user_id, username: c.username, displayName: c.display_name, avatarColor: c.avatar_color, avatarUrl: c.avatar_url },
  }));
}

function notify({ userId, actorId, type, trackId = null, postId = null, commentId = null }) {
  if (!userId || userId === actorId) return;
  db.prepare(`INSERT INTO notifications (id, user_id, actor_id, type, track_id, post_id, comment_id, read, created_at)
              VALUES (?,?,?,?,?,?,?,0,?)`).run(crypto.randomUUID(), userId, actorId, type, trackId, postId, commentId, nowIso());
}

function mapPost(row, viewerId) {
  const track = row.track_id ? getTrack(row.track_id, viewerId) : null;
  return {
    id: row.id,
    body: row.body || '',
    createdAt: row.created_at,
    userId: row.user_id,
    liked: !!row.liked,
    likesCount: Number(row.likes_count) || 0,
    author: {
      id: row.user_id,
      username: row.username,
      displayName: row.display_name,
      avatarColor: row.avatar_color || '#3b82f6',
      avatarUrl: row.avatar_url || null,
    },
    isFollowing: !!row.is_following,
    track,
  };
}
const POST_SELECT = `
  SELECT p.id, p.user_id, p.body, p.track_id, p.created_at, u.username, u.display_name, u.avatar_color, u.avatar_url,
         (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id) AS likes_count,
         EXISTS(SELECT 1 FROM post_likes pl2 WHERE pl2.post_id = p.id AND pl2.user_id = ?) AS liked,
         EXISTS(SELECT 1 FROM follows f WHERE f.following_id = p.user_id AND f.follower_id = ?) AS is_following
  FROM posts p JOIN users u ON u.id = p.user_id
`;
function getPost(id, viewerId = '') {
  return mapPost(db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(viewerId, viewerId, id), viewerId);
}

function getProfileCounts(userId, viewerId = '') {
  const one = (sql, ...a) => db.prepare(sql).get(...a)?.n || 0;
  return {
    followersCount: one('SELECT COUNT(*) AS n FROM follows WHERE following_id = ?', userId),
    followingCount: one('SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?', userId),
    tracksCount: one('SELECT COUNT(*) AS n FROM tracks WHERE user_id = ?', userId),
    playsTotal: one('SELECT COALESCE(SUM(plays),0) AS n FROM tracks WHERE user_id = ?', userId),
    likesTotal: one('SELECT COUNT(*) AS n FROM likes l JOIN tracks t ON t.id = l.track_id WHERE t.user_id = ?', userId),
    isFollowing: viewerId ? !!db.prepare('SELECT 1 AS x FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, userId) : false,
  };
}

function getUserRow(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').toLowerCase());
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/auth/me', (req, res) => {
  res.json({ user: publicUser(req.user), preferences: req.user ? getPreferences(req.user.id) : null });
});

app.post('/api/auth/register', (req, res) => {
  const displayName = clean(req.body?.displayName, 50);
  const username = clean(req.body?.username, 30).toLowerCase();
  const email = clean(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[a-z0-9_.]{3,24}$/.test(username)) fail(400, 'Username must be 3–24 characters using letters, numbers, dots or underscores.');
  if (RESERVED_USERNAMES.has(username)) fail(400, 'That username is reserved. Please choose another.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail(400, 'Please enter a valid email address.');
  if (password.length < 8) fail(400, 'Password must be at least 8 characters.');
  if (password.length > 128) fail(400, 'Password is too long.');
  if (displayName && displayName.length > 40) fail(400, 'Display name must be 40 characters or less.');
  if (db.prepare('SELECT 1 AS x FROM users WHERE username = ?').get(username)) fail(409, 'That username is already taken.');
  if (db.prepare('SELECT 1 AS x FROM users WHERE email = ?').get(email)) fail(409, 'An account with that email already exists.');
  const id = crypto.randomUUID();
  const createdAt = nowIso();
  db.prepare(`INSERT INTO users (id, username, email, password_hash, display_name, avatar_color, created_at)
              VALUES (?,?,?,?,?,?,?)`).run(id, username, email, hashPassword(password), displayName || username, colorFor(username), createdAt);
  createSession(id, res);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  res.status(201).json(authResponse(user));
});

app.post('/api/auth/login', (req, res) => {
  const login = clean(req.body?.login, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!login || !password) fail(400, 'Enter your username or email and password.');
  const user = db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(login, login);
  if (!user || !verifyPassword(password, user.password_hash)) fail(401, 'Incorrect username, email or password.');
  createSession(user.id, res);
  res.json(authResponse(user));
});

app.post('/api/auth/logout', (req, res) => {
  const token = req.cookies[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.patch('/api/auth/profile', requireAuth, (req, res) => {
  const b = req.body || {};
  const current = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const displayName = b.displayName !== undefined ? clean(b.displayName, 50) : current.display_name;
  const bio = b.bio !== undefined ? clean(b.bio, 300) : current.bio;
  const location = b.location !== undefined ? clean(b.location, 80) : current.location;
  const avatarColor = b.avatarColor !== undefined ? b.avatarColor : current.avatar_color;
  const avatarUrl = b.avatarUrl !== undefined ? b.avatarUrl : current.avatar_url;
  if (!displayName) fail(400, 'Display name cannot be empty.');
  if (typeof bio !== 'string' || bio.length > 300) fail(400, 'Bio must be 300 characters or less.');
  if (!isHexColor(avatarColor)) fail(400, 'Choose a valid avatar color.');
  if (avatarUrl !== null && (typeof avatarUrl !== 'string' || !/^\/uploads\/images\/[a-z0-9-]+\.(jpg|png|webp|gif)$/i.test(avatarUrl))) fail(400, 'Invalid avatar image.');
  db.prepare('UPDATE users SET display_name = ?, bio = ?, location = ?, avatar_color = ?, avatar_url = ? WHERE id = ?')
    .run(displayName, bio, location, avatarColor, avatarUrl, req.user.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(fresh) });
});

app.get('/api/me/preferences', requireAuth, (req, res) => {
  res.json({ preferences: getPreferences(req.user.id) });
});

app.patch('/api/me/preferences', requireAuth, (req, res) => {
  res.json({ preferences: savePreferences(req.user.id, req.body) });
});

/* ------------------------------------------------------------------ */
/* Tracks                                                              */
/* ------------------------------------------------------------------ */

app.get('/api/tracks', (req, res) => {
  const where = [];
  const params = [];
  const sort = ['hot', 'new', 'top'].includes(String(req.query.sort)) ? String(req.query.sort) : 'hot';
  const limit = clampNum(req.query.limit, 1, 50, 24);
  const offset = clampNum(req.query.offset, 0, 100000, 0);
  if (req.query.genre) { where.push('t.genre = ?'); params.push(clean(req.query.genre, 40)); }
  if (req.query.username) { where.push('u.username = ?'); params.push(clean(req.query.username, 30).toLowerCase()); }
  if (req.query.following === '1') {
    if (!req.viewerId) return res.json({ tracks: [], total: 0 });
    where.push('t.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?)');
    params.push(req.viewerId);
  }
  const q = clean(req.query.q, 80);
  if (q) {
    const like = `%${escapeLike(q.replace(/^[#@]/, ''))}%`;
    where.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR t.tags LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like, like);
  }
  res.json(listTracks({ viewerId: req.viewerId, where, params, sort, limit, offset }));
});

app.get('/api/tracks/:id', (req, res) => {
  const track = getTrack(req.params.id, req.viewerId);
  if (!track) fail(404, 'Track not found.');
  const comments = getComments(track.id);
  const related = listTracks({ viewerId: req.viewerId, where: ['t.genre = ?', 't.id != ?'], params: [track.genre, track.id], sort: 'hot', limit: 4 }).tracks;
  const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(track.userId);
  const counts = getProfileCounts(track.userId, req.viewerId);
  res.json({
    track,
    comments,
    related,
    artist: { ...publicUser(owner), followersCount: counts.followersCount, tracksCount: counts.tracksCount, isFollowing: counts.isFollowing },
  });
});

app.post('/api/tracks/:id/play', (req, res) => {
  const existing = db.prepare('SELECT id FROM tracks WHERE id = ?').get(req.params.id);
  if (!existing) fail(404, 'Track not found.');
  db.prepare('UPDATE tracks SET plays = plays + 1 WHERE id = ?').run(req.params.id);
  const row = db.prepare('SELECT plays FROM tracks WHERE id = ?').get(req.params.id);
  res.json({ plays: row.plays });
});

app.post('/api/tracks/:id/like', requireAuth, (req, res) => {
  const track = getTrack(req.params.id, req.viewerId);
  if (!track) fail(404, 'Track not found.');
  const info = db.prepare('INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?,?,?)').run(req.user.id, track.id, nowIso());
  if (info.changes > 0) notify({ userId: track.userId, actorId: req.user.id, type: 'track_like', trackId: track.id });
  const fresh = getTrack(track.id, req.viewerId);
  res.json({ liked: true, likesCount: fresh.likesCount });
});

app.delete('/api/tracks/:id/like', requireAuth, (req, res) => {
  const track = getTrack(req.params.id, req.viewerId);
  if (!track) fail(404, 'Track not found.');
  db.prepare('DELETE FROM likes WHERE user_id = ? AND track_id = ?').run(req.user.id, track.id);
  const fresh = getTrack(track.id, req.viewerId);
  res.json({ liked: false, likesCount: fresh.likesCount });
});

app.get('/api/tracks/:id/comments', (req, res) => {
  const existing = db.prepare('SELECT id FROM tracks WHERE id = ?').get(req.params.id);
  if (!existing) fail(404, 'Track not found.');
  res.json({ comments: getComments(req.params.id) });
});

app.post('/api/tracks/:id/comments', requireAuth, (req, res) => {
  const track = getTrack(req.params.id, req.viewerId);
  if (!track) fail(404, 'Track not found.');
  const body = clean(req.body?.body, 500);
  if (!body) fail(400, 'Write a comment first.');
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO comments (id, track_id, user_id, body, created_at) VALUES (?,?,?,?,?)').run(id, track.id, req.user.id, body, nowIso());
  notify({ userId: track.userId, actorId: req.user.id, type: 'comment', trackId: track.id, commentId: id });
  const fresh = getTrack(track.id, req.viewerId);
  const comment = getComments(track.id).find((c) => c.id === id);
  res.status(201).json({ comment, commentsCount: fresh.commentsCount });
});

app.delete('/api/comments/:id', requireAuth, (req, res) => {
  const comment = db.prepare('SELECT c.*, t.user_id AS track_owner FROM comments c JOIN tracks t ON t.id = c.track_id WHERE c.id = ?').get(req.params.id);
  if (!comment) fail(404, 'Comment not found.');
  if (comment.user_id !== req.user.id && comment.track_owner !== req.user.id) fail(403, 'You cannot delete this comment.');
  db.prepare('DELETE FROM comments WHERE id = ?').run(comment.id);
  res.json({ ok: true });
});

app.post('/api/tracks/:id/fork', requireAuth, (req, res) => {
  const track = getTrack(req.params.id, req.viewerId);
  if (!track) fail(404, 'Track not found.');
  if (!track.projectId) fail(409, 'This track cannot be forked because its studio project was removed.');
  const source = db.prepare('SELECT * FROM projects WHERE id = ?').get(track.projectId);
  if (!source) fail(409, 'This track cannot be forked because its studio project was removed.');
  try { JSON.parse(source.data); } catch { fail(409, 'The original project data is unavailable.'); }
  const id = crypto.randomUUID();
  const now = nowIso();
  const title = `${track.title} (Remix)`.slice(0, 80);
  db.prepare('INSERT INTO projects (id, user_id, title, data, forked_from, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, req.user.id, title, source.data, track.id, now, now);
  res.status(201).json({ project: { id, title, createdAt: now, updatedAt: now, forkedFrom: track.id } });
});

/* ------------------------------------------------------------------ */
/* Songtree — collaborative branches under a published track           */
/* ------------------------------------------------------------------ */

function listTreeNodes(trackId) {
  return db.prepare(`
    SELECT n.id, n.track_id, n.user_id, n.parent_id, n.body, n.audio_url, n.created_at,
           u.username, u.display_name, u.avatar_color, u.avatar_url
    FROM songtree_nodes n JOIN users u ON u.id = n.user_id
    WHERE n.track_id = ? ORDER BY n.created_at ASC
  `).all(trackId).map((n) => ({
    id: n.id,
    trackId: n.track_id,
    parentId: n.parent_id || null,
    body: n.body || '',
    audioUrl: n.audio_url || null,
    createdAt: n.created_at,
    userId: n.user_id,
    user: { id: n.user_id, username: n.username, displayName: n.display_name, avatarColor: n.avatar_color, avatarUrl: n.avatar_url },
  }));
}

app.get('/api/tracks/:id/tree', (req, res) => {
  const track = db.prepare('SELECT id FROM tracks WHERE id = ?').get(req.params.id);
  if (!track) fail(404, 'Track not found.');
  const nodes = listTreeNodes(track.id);
  res.json({ nodes, count: nodes.length });
});

app.post('/api/tracks/:id/tree', requireAuth, (req, res) => {
  const track = db.prepare('SELECT id, user_id, title FROM tracks WHERE id = ?').get(req.params.id);
  if (!track) fail(404, 'Track not found.');
  const body = clean(req.body?.body, 500);
  let audioUrl = null;
  if (req.body?.audioUrl !== undefined && req.body?.audioUrl !== null && req.body?.audioUrl !== '') {
    audioUrl = clean(req.body.audioUrl, 200);
    if (!/^\/uploads\/audio\/[a-z0-9-]+\.(wav|mp3|ogg|webm|m4a|aac|flac)$/i.test(audioUrl)) fail(400, 'Invalid branch audio.');
  }
  if (!body && !audioUrl) fail(400, 'Add a note or a recorded branch first.');
  let parentId = null;
  if (req.body?.parentId) {
    const parent = db.prepare('SELECT id FROM songtree_nodes WHERE id = ? AND track_id = ?').get(String(req.body.parentId), track.id);
    if (!parent) fail(400, 'That branch no longer exists.');
    parentId = parent.id;
  }
  const count = db.prepare('SELECT COUNT(*) AS n FROM songtree_nodes WHERE track_id = ?').get(track.id).n;
  if (count >= 200) fail(409, 'This Songtree is full (200 branches).');
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare('INSERT INTO songtree_nodes (id, track_id, user_id, parent_id, body, audio_url, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, track.id, req.user.id, parentId, body, audioUrl, now);
  notify({ userId: track.user_id, actorId: req.user.id, type: 'songtree', trackId: track.id });
  const node = listTreeNodes(track.id).find((n) => n.id === id);
  res.status(201).json({ node, count: count + 1 });
});

app.delete('/api/tree/:id', requireAuth, (req, res) => {
  const node = db.prepare(`
    SELECT n.id, n.user_id, t.id AS track_id, t.user_id AS track_owner
    FROM songtree_nodes n JOIN tracks t ON t.id = n.track_id WHERE n.id = ?
  `).get(req.params.id);
  if (!node) fail(404, 'Branch not found.');
  if (node.user_id !== req.user.id && node.track_owner !== req.user.id) fail(403, 'You cannot delete this branch.');
  db.prepare('DELETE FROM songtree_nodes WHERE id = ?').run(node.id);
  const nodes = listTreeNodes(node.track_id);
  res.json({ ok: true, nodes, count: nodes.length });
});

app.get('/api/songtree', (req, res) => {
  const trees = db.prepare(`
    SELECT t.id, t.title, t.genre, t.cover_color, t.audio_url, t.user_id,
           u.username, u.display_name, u.avatar_color, u.avatar_url,
           COUNT(n.id) AS branch_count, MAX(n.created_at) AS last_branch_at
    FROM tracks t JOIN users u ON u.id = t.user_id
    JOIN songtree_nodes n ON n.track_id = t.id
    GROUP BY t.id ORDER BY last_branch_at DESC LIMIT 24
  `).all().map((t) => ({
    trackId: t.id, title: t.title, genre: t.genre, coverColor: t.cover_color || '#f12c18', audioUrl: t.audio_url,
    branchCount: Number(t.branch_count) || 0, lastBranchAt: t.last_branch_at,
    owner: { id: t.user_id, username: t.username, displayName: t.display_name, avatarColor: t.avatar_color, avatarUrl: t.avatar_url },
  }));
  const recent = db.prepare(`
    SELECT n.id, n.track_id, n.body, n.audio_url, n.created_at, t.title AS track_title, t.cover_color,
           n.user_id, u.username, u.display_name, u.avatar_color, u.avatar_url
    FROM songtree_nodes n JOIN tracks t ON t.id = n.track_id JOIN users u ON u.id = n.user_id
    ORDER BY n.created_at DESC LIMIT 30
  `).all().map((n) => ({
    id: n.id, trackId: n.track_id, trackTitle: n.track_title, coverColor: n.cover_color || '#f12c18',
    body: n.body || '', audioUrl: n.audio_url || null, createdAt: n.created_at, userId: n.user_id,
    user: { id: n.user_id, username: n.username, displayName: n.display_name, avatarColor: n.avatar_color, avatarUrl: n.avatar_url },
  }));
  res.json({ trees, recent });
});

/* ------------------------------------------------------------------ */
/* Projects & publishing                                               */
/* ------------------------------------------------------------------ */

function summarizeProject(row) {
  return {
    id: row.id,
    title: row.title,
    forkedFrom: row.forked_from || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedTrack: row.track_id ? { id: row.track_id, title: row.track_title, plays: row.track_plays, likesCount: row.track_likes } : null,
  };
}

app.get('/api/projects', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT p.id, p.title, p.forked_from, p.created_at, p.updated_at, p.user_id,
           t.id AS track_id, t.title AS track_title, t.plays AS track_plays,
           (SELECT COUNT(*) FROM likes l WHERE l.track_id = t.id) AS track_likes
    FROM projects p LEFT JOIN tracks t ON t.project_id = p.id
    WHERE p.user_id = ? ORDER BY p.updated_at DESC
  `).all(req.user.id);
  res.json({ projects: rows.map(summarizeProject) });
});

function validateProjectData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Project data must be an object.');
  if (data.tracks !== undefined && !Array.isArray(data.tracks)) fail(400, 'Project tracks must be an array.');
  if (data.clips !== undefined && !Array.isArray(data.clips)) fail(400, 'Project clips must be an array.');
  if (data.groups !== undefined && !Array.isArray(data.groups)) fail(400, 'Project groups must be an array.');
  if (data.buses !== undefined && !Array.isArray(data.buses)) fail(400, 'Project buses must be an array.');
  if (data.tempoMap !== undefined && !Array.isArray(data.tempoMap)) fail(400, 'Project tempo map must be an array.');
  if (data.masterEffects !== undefined && !Array.isArray(data.masterEffects)) fail(400, 'Project master effects must be an array.');
  if (data.soundfonts !== undefined && !Array.isArray(data.soundfonts)) fail(400, 'Project SoundFonts must be an array.');
  if ((data.tracks || []).length > 128) fail(400, 'A project can contain up to 128 tracks.');
  if ((data.clips || []).length > 1200) fail(400, 'A project can contain up to 1200 clips.');
  const serialized = JSON.stringify(data);
  if (serialized.length > 1_800_000) fail(413, 'Project is too large to save.');
  return serialized;
}

app.post('/api/projects', requireAuth, (req, res) => {
  const title = clean(req.body?.title, 80) || 'Untitled project';
  const data = req.body?.data || { version: 1, bpm: 92, tracks: [] };
  const serialized = validateProjectData(data);
  const id = crypto.randomUUID();
  const now = nowIso();
  db.prepare('INSERT INTO projects (id, user_id, title, data, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(id, req.user.id, title, serialized, now, now);
  res.status(201).json({ project: { id, title, data: JSON.parse(serialized), createdAt: now, updatedAt: now, publishedTrack: null } });
});

app.get('/api/projects/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) fail(404, 'Project not found.');
  let data;
  try { data = JSON.parse(row.data); } catch { data = { version: 1, bpm: 92, tracks: [] }; }
  const track = db.prepare('SELECT id, title FROM tracks WHERE project_id = ?').get(row.id);
  res.json({
    project: {
      id: row.id, title: row.title, data, forkedFrom: row.forked_from || null,
      createdAt: row.created_at, updatedAt: row.updated_at,
      publishedTrack: track ? { id: track.id, title: track.title } : null,
    },
  });
});

app.patch('/api/projects/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) fail(404, 'Project not found.');
  let title = row.title;
  let data = row.data;
  if (req.body?.title !== undefined) {
    title = clean(req.body.title, 80);
    if (!title) fail(400, 'Project title cannot be empty.');
  }
  if (req.body?.data !== undefined) data = validateProjectData(req.body.data);
  const now = nowIso();
  db.prepare('UPDATE projects SET title = ?, data = ?, updated_at = ? WHERE id = ?').run(title, data, now, row.id);
  res.json({ project: { id: row.id, title, updatedAt: now } });
});

app.delete('/api/projects/:id', requireAuth, (req, res) => {
  const info = db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (info.changes === 0) fail(404, 'Project not found.');
  res.json({ ok: true });
});

app.post('/api/tracks', requireAuth, (req, res) => {
  const b = req.body || {};
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(String(b.projectId || ''), req.user.id);
  if (!project) fail(404, 'Studio project not found.');
  const title = clean(b.title, 80);
  if (!title) fail(400, 'Give your track a title.');
  const description = clean(b.description, 1000);
  const genre = GENRES.includes(b.genre) ? b.genre : 'Other';
  if (!Array.isArray(b.tags)) fail(400, 'Tags must be a list.');
  const tags = [...new Set(b.tags.map((t) => clean(String(t).replace(/^#/, '').toLowerCase(), 24)).filter((t) => /^[a-z0-9_]+$/.test(t)))].slice(0, 6);
  const duration = clampNum(b.duration, 0.1, 3600, 0);
  const audioUrl = String(b.audioUrl || '');
  const asset = db.prepare("SELECT * FROM audio_assets WHERE url = ? AND user_id = ? AND kind = 'mix'").get(audioUrl, req.user.id);
  if (!asset) fail(400, 'Render and upload the mix before publishing.');
  const coverColor = isHexColor(b.coverColor) ? b.coverColor : colorFor(title + project.id);
  const existing = db.prepare('SELECT * FROM tracks WHERE project_id = ?').get(project.id);
  const now = nowIso();
  let trackId;
  if (existing) {
    trackId = existing.id;
    db.prepare(`UPDATE tracks SET title = ?, description = ?, genre = ?, tags = ?, audio_url = ?, duration = ?, cover_color = ?, updated_at = ? WHERE id = ?`)
      .run(title, description, genre, JSON.stringify(tags), audioUrl, duration, coverColor, now, trackId);
  } else {
    trackId = crypto.randomUUID();
    db.prepare(`INSERT INTO tracks (id, user_id, project_id, title, description, genre, tags, audio_url, duration, cover_color, plays, forked_from, published_at, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`)
      .run(trackId, req.user.id, project.id, title, description, genre, JSON.stringify(tags), audioUrl, duration, coverColor, project.forked_from || null, now, now, now);
    const hashtags = tags.map((t) => `#${t}`).join(' ');
    let postBody = description || `Just dropped a new track — "${title}" 🎧`;
    if (hashtags && !/#\w+/.test(description)) postBody += `\n\n${hashtags}`;
    postBody = postBody.slice(0, 1000);
    const postId = crypto.randomUUID();
    db.prepare('INSERT INTO posts (id, user_id, body, track_id, created_at) VALUES (?,?,?,?,?)').run(postId, req.user.id, postBody, trackId, now);
    const followers = db.prepare('SELECT follower_id FROM follows WHERE following_id = ?').all(req.user.id);
    for (const f of followers) notify({ userId: f.follower_id, actorId: req.user.id, type: 'new_track', trackId });
  }
  const placeholders = tags.length ? tags.map(() => '?').join(',') : '';
  const fresh = getTrack(trackId, req.user.id);
  res.status(existing ? 200 : 201).json({ track: fresh, updated: !!existing, publishedNow: !existing });
});

app.delete('/api/tracks/:id', requireAuth, (req, res) => {
  const track = db.prepare('SELECT * FROM tracks WHERE id = ?').get(req.params.id);
  if (!track) fail(404, 'Track not found.');
  if (track.user_id !== req.user.id) fail(403, 'You can only delete your own tracks.');
  db.prepare('DELETE FROM tracks WHERE id = ?').run(track.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Posts & feed                                                        */
/* ------------------------------------------------------------------ */

app.get('/api/feed', (req, res) => {
  const tab = req.query.tab === 'following' ? 'following' : 'latest';
  const limit = clampNum(req.query.limit, 1, 50, 20);
  const offset = clampNum(req.query.offset, 0, 100000, 0);
  if (tab === 'following' && !req.viewerId) fail(401, 'Log in to see posts from people you follow.');
  let sql = `${POST_SELECT}`;
  const params = [req.viewerId, req.viewerId];
  if (tab === 'following') {
    // "Following" is strictly people you follow — your own posts live on your
    // profile and in the Latest feed, and a quiet tab shows the empty state.
    sql += ' WHERE p.user_id IN (SELECT following_id FROM follows WHERE follower_id = ?)';
    params.push(req.viewerId);
  }
  sql += ' ORDER BY p.created_at DESC LIMIT ? OFFSET ?';
  params.push(limit + 1, offset);
  const rows = db.prepare(sql).all(...params);
  const hasMore = rows.length > limit;
  const posts = rows.slice(0, limit).map((r) => mapPost(r, req.viewerId));
  res.json({ posts, hasMore, tab });
});

app.post('/api/posts', requireAuth, (req, res) => {
  const body = clean(req.body?.body, 1000);
  const trackId = req.body?.trackId ? String(req.body.trackId) : null;
  if (!body && !trackId) fail(400, 'Write something or attach a track to your post.');
  if (trackId) {
    const t = db.prepare('SELECT id, title, description FROM tracks WHERE id = ?').get(trackId);
    if (!t) fail(404, 'The attached track no longer exists.');
  }
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO posts (id, user_id, body, track_id, created_at) VALUES (?,?,?,?,?)').run(id, req.user.id, body, trackId, nowIso());
  res.status(201).json({ post: getPost(id, req.viewerId) });
});

app.delete('/api/posts/:id', requireAuth, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) fail(404, 'Post not found.');
  if (post.user_id !== req.user.id) fail(403, 'You can only delete your own posts.');
  db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
  res.json({ ok: true });
});

app.post('/api/posts/:id/like', requireAuth, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) fail(404, 'Post not found.');
  const info = db.prepare('INSERT OR IGNORE INTO post_likes (user_id, post_id, created_at) VALUES (?,?,?)').run(req.user.id, post.id, nowIso());
  if (info.changes > 0) notify({ userId: post.user_id, actorId: req.user.id, type: 'post_like', postId: post.id, trackId: post.track_id });
  const fresh = getPost(post.id, req.viewerId);
  res.json({ liked: true, likesCount: fresh.likesCount });
});

app.delete('/api/posts/:id/like', requireAuth, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) fail(404, 'Post not found.');
  db.prepare('DELETE FROM post_likes WHERE user_id = ? AND post_id = ?').run(req.user.id, post.id);
  const fresh = getPost(post.id, req.viewerId);
  res.json({ liked: false, likesCount: fresh.likesCount });
});

/* ------------------------------------------------------------------ */
/* Users & social graph                                                */
/* ------------------------------------------------------------------ */

function userCard(row, viewerId) {
  const counts = getProfileCounts(row.id, viewerId);
  return { ...publicUser(row), ...counts };
}

app.get('/api/me/likes', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT t.id FROM likes l JOIN tracks t ON t.id = l.track_id
    WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT 100
  `).all(req.user.id);
  const ids = rows.map((r) => r.id);
  if (!ids.length) return res.json({ tracks: [] });
  const placeholders = ids.map(() => '?').join(',');
  const { tracks } = listTracks({ viewerId: req.viewerId, where: [`t.id IN (${placeholders})`], params: ids, sort: 'new', limit: 100 });
  const order = new Map(ids.map((id, i) => [id, i]));
  tracks.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  res.json({ tracks });
});

app.get('/api/users/suggestions', (req, res) => {
  const rows = db.prepare(`
    SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.following_id = u.id) AS follower_count,
           (SELECT COUNT(*) FROM tracks t WHERE t.user_id = u.id) AS track_count
    FROM users u WHERE u.id != ?
    ORDER BY track_count DESC, follower_count DESC, u.created_at DESC LIMIT 5
  `).all(req.viewerId || '');
  res.json({ users: rows.map((r) => userCard(r, req.viewerId)) });
});

app.get('/api/users/:username', (req, res) => {
  const row = getUserRow(req.params.username);
  if (!row) fail(404, 'User not found.');
  const counts = getProfileCounts(row.id, req.viewerId);
  const { tracks } = listTracks({ viewerId: req.viewerId, where: ['t.user_id = ?'], params: [row.id], sort: 'new', limit: 50 });
  res.json({ user: { ...publicUser(row), ...counts }, tracks, isSelf: req.viewerId === row.id });
});

app.post('/api/users/:username/follow', requireAuth, (req, res) => {
  const target = getUserRow(req.params.username);
  if (!target) fail(404, 'User not found.');
  if (target.id === req.user.id) fail(400, 'You cannot follow yourself.');
  const info = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?,?,?)').run(req.user.id, target.id, nowIso());
  if (info.changes > 0) notify({ userId: target.id, actorId: req.user.id, type: 'follow' });
  const counts = getProfileCounts(target.id, req.viewerId);
  res.json({ isFollowing: true, followersCount: counts.followersCount });
});

app.delete('/api/users/:username/follow', requireAuth, (req, res) => {
  const target = getUserRow(req.params.username);
  if (!target) fail(404, 'User not found.');
  db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.user.id, target.id);
  const counts = getProfileCounts(target.id, req.viewerId);
  res.json({ isFollowing: false, followersCount: counts.followersCount });
});

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT n.*, u.username AS actor_username, u.display_name AS actor_display_name, u.avatar_color AS actor_avatar_color, u.avatar_url AS actor_avatar_url,
           t.title AS track_title, t.cover_color AS track_cover_color, c.body AS comment_body
    FROM notifications n
    LEFT JOIN users u ON u.id = n.actor_id
    LEFT JOIN tracks t ON t.id = n.track_id
    LEFT JOIN comments c ON c.id = n.comment_id
    WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 60
  `).all(req.user.id).map((r) => ({
    id: r.id, type: r.type, read: !!r.read, createdAt: r.created_at,
    trackId: r.track_id || null, postId: r.post_id || null, commentId: r.comment_id || null, commentBody: r.comment_body || null,
    actor: r.actor_id ? { username: r.actor_username, displayName: r.actor_display_name, avatarColor: r.actor_avatar_color, avatarUrl: r.actor_avatar_url } : null,
    track: r.track_id ? { id: r.track_id, title: r.track_title, coverColor: r.track_cover_color } : null,
  }));
  const unreadCount = rows.filter((r) => !r.read).length;
  res.json({ notifications: rows, unreadCount });
});

app.post('/api/notifications/read', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/* Search & meta                                                       */
/* ------------------------------------------------------------------ */

app.get('/api/search', (req, res) => {
  const rawQ = clean(req.query.q, 80);
  const q = rawQ.replace(/^[#@]/, '');
  const genre = clean(req.query.genre, 40);
  const where = [];
  const params = [];
  if (genre) { where.push('t.genre = ?'); params.push(genre); }
  if (q) {
    const like = `%${escapeLike(q)}%`;
    where.push("(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR t.tags LIKE ? ESCAPE '\\' OR t.genre LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like, like, like);
  }
  const { tracks, total } = listTracks({ viewerId: req.viewerId, where, params, sort: q ? 'hot' : 'hot', limit: 36 });
  const artists = q ? db.prepare(`
    SELECT u.*, (SELECT COUNT(*) FROM follows f WHERE f.following_id = u.id) AS follower_count,
           (SELECT COUNT(*) FROM tracks t WHERE t.user_id = u.id) AS track_count
    FROM users u WHERE u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'
    ORDER BY track_count DESC, follower_count DESC LIMIT 8
  `).all(`%${escapeLike(q)}%`, `%${escapeLike(q)}%`).map((r) => userCard(r, req.viewerId)) : [];
  res.json({ tracks, total, artists, query: q, genre });
});

app.get('/api/meta', (req, res) => {
  const stats = {
    artists: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    tracks: db.prepare('SELECT COUNT(*) AS n FROM tracks').get().n,
    plays: db.prepare('SELECT COALESCE(SUM(plays),0) AS n FROM tracks').get().n,
    likes: db.prepare('SELECT COUNT(*) AS n FROM likes').get().n,
  };
  const genreRows = db.prepare('SELECT genre, COUNT(*) AS count FROM tracks GROUP BY genre ORDER BY count DESC').all();
  const tagCounts = new Map();
  const allTracks = db.prepare('SELECT tags FROM tracks').all();
  for (const row of allTracks) {
    try {
      for (const tag of JSON.parse(row.tags || '[]')) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    } catch {}
  }
  const trendingTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tag, count]) => ({ tag, count }));
  const topTracks = listTracks({ viewerId: req.viewerId, sort: 'hot', limit: 8 }).tracks;
  res.json({ stats, genres: GENRES.map((name) => ({ name, count: genreRows.find((g) => g.genre === name)?.count || 0 })), trendingTags, topTracks });
});

/* ------------------------------------------------------------------ */
/* Static uploads, SPA and errors                                      */
/* ------------------------------------------------------------------ */

app.use('/uploads', express.static(path.join(DATA_DIR, 'uploads'), {
  fallthrough: false,
  index: false,
  dotfiles: 'deny',
  maxAge: '7d',
  setHeaders(res) { res.setHeader('X-Content-Type-Options', 'nosniff'); },
}));

const DIST = path.join(ROOT, 'dist');
const INDEX = path.join(DIST, 'index.html');
if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false, maxAge: '1h' }));
}
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
  if (fs.existsSync(INDEX)) return res.sendFile(INDEX);
  return res.status(404).send('Frontend is not built yet. Run "pnpm build" or use the Vite dev server on port 5173.');
});

app.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = err.status || err.statusCode || 500;
  let message = err.message || 'Something went wrong.';
  if (err.type === 'entity.too.large') { status = 413; message = 'That file is too large.'; }
  if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid request body.'; }
  if (err.code === 'ENOENT') { status = 404; message = 'File not found.'; }
  if (status >= 500) console.error(err);
  res.status(status).json({ error: message });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`BandCraft server listening on http://localhost:${PORT}`);
});

const cleanup = setInterval(() => {
  try { db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()); } catch {}
}, 3600 * 1000);
cleanup.unref();

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
