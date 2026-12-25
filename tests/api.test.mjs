/**
 * End-to-end API test for the BandLab rebuild backend.
 * Starts an isolated server with a throwaway data directory, then exercises
 * auth, projects, real audio uploads, publishing, social actions and cleanup.
 * Run with: pnpm test:api
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EFFECTS, EFFECT_GROUPS, FX_CATALOG_STATS, MAX_EFFECTS_PER_TRACK, PRESETS, PRESET_GROUPS,
} from '../src/studio/effectsCatalog.js';
import {
  defaultParams, formatParamValue, getEffect, isParamVisible, normalizeEffects, paramDef, presetToEffects,
} from '../src/studio/effectsModel.js';
import {
  DEFAULT_INSTRUMENT_ID, INSTRUMENTS, INSTRUMENT_FAMILIES, INSTRUMENT_FAMILY_COUNTS, INSTRUMENT_STATS,
  drumPadLabel, drumPadsFor, getInstrument, instrumentExists, instrumentsByFamily, midiNoteName,
  normalizeInstrumentControls, searchInstruments,
} from '../src/studio/instrumentsCatalog.js';
import {
  AUTOPITCH_ALGORITHMS, AUTOPITCH_CATEGORIES, AUTOPITCH_KEYS, AUTOPITCH_PRESETS, AUTOPITCH_PRESET_LIST,
  AUTOPITCH_SCALES, AUTOPITCH_STATS, autopitchDSPParams, defaultAutoPitch, detectKeyFromBuffers,
  nearestScaleMidi, normalizeAutoPitch, scalePitchClasses,
} from '../src/studio/autopitchCatalog.js';
import {
  MAX_NOTES_PER_CLIP, MAX_NOTE_DURATION, midiClipEndNotes, normalizeDoc, normalizeMidiNotes,
  serializeSave, serializeTrack,
} from '../src/studio/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function makeWav(seconds = 0.25, sampleRate = 8000) {
  const samples = Math.floor(seconds * sampleRate);
  const buf = Buffer.alloc(44 + samples);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34);
  buf.write('data', 36); buf.writeUInt32LE(samples, 40);
  for (let i = 0; i < samples; i++) buf[44 + i] = Math.round(128 + 90 * Math.sin((i / sampleRate) * 2 * Math.PI * 220));
  return buf;
}

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, url, { json, raw, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookie) h.Cookie = this.cookie;
    let body;
    if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (raw !== undefined) body = raw;
    const res = await fetch(this.base + url, { method, headers: h, body });
    const setCookie = res.headers.getSetCookie?.() || [];
    for (const c of setCookie) {
      const pair = c.split(';')[0];
      if (pair.startsWith('bl_session=')) this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const ct = res.headers.get('content-type') || '';
    let data;
    if (ct.includes('application/json')) data = await res.json();
    else data = Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }
  get(url, o) { return this.req('GET', url, o); }
  post(url, json, o = {}) { return this.req('POST', url, { json, ...o }); }
  patch(url, json, o = {}) { return this.req('PATCH', url, { json, ...o }); }
  del(url, o) { return this.req('DELETE', url, o); }
  async audio(bytes, { filename = 'clip.wav', type = 'audio/wav', duration = 1, kind = 'clip' } = {}) {
    return this.req('POST', '/api/audio', {
      raw: bytes,
      headers: {
        'Content-Type': type,
        'X-File-Name': encodeURIComponent(filename),
        'X-Duration': String(duration),
        'X-Kind': kind,
      },
    });
  }
}

const port = await freePort();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-api-test-'));
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(port), BL_DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (d) => { serverLog += d; });
child.stderr.on('data', (d) => { serverLog += d; });

async function waitForServer() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/meta`);
      if (r.ok) return;
    } catch { /* not ready */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Server did not start.\n${serverLog}`);
}

let passed = 0;
function ok(label, condition, detail = '') {
  assert.ok(condition, detail || label);
  passed += 1;
  if (process.env.VERBOSE) console.log(`  ✓ ${label}`);
}
function eq(a, b, label = '') {
  assert.deepEqual(a, b, label);
  passed += 1;
  if (process.env.VERBOSE) console.log(`  ✓ ${label}`);
}

try {
  await waitForServer();
  console.log(`API test server on ${base} (data: ${dataDir})`);

  const anon = new Client(base);
  const maya = new Client(base);
  const leo = new Client(base);

  /* ---------------- meta + static ---------------- */
  {
    const r = await anon.get('/api/meta');
    eq(r.status, 200, 'meta 200');
    eq(r.data.stats, { artists: 0, tracks: 0, plays: 0, likes: 0 }, 'fresh stats are empty');
    ok('10 genres listed', r.data.genres.length === 10);
    const page = await fetch(`${base}/`);
    ok('SPA index served', page.status === 200 && (await page.text()).includes('id="root"'));
    const missing = await anon.get('/api/nope');
    eq(missing.status, 404, 'unknown API is 404 JSON');
  }

  /* ---------------- auth ---------------- */
  {
    let r = await maya.post('/api/auth/register', { displayName: 'Maya', username: 'x', email: 'bad', password: 'short' });
    eq(r.status, 400, 'weak registration rejected');
    r = await maya.post('/api/auth/register', { displayName: 'Maya Rivera', username: 'studio', email: 'maya@example.com', password: 'password123' });
    eq(r.status, 400, 'reserved username rejected');
    r = await maya.post('/api/auth/register', { displayName: 'Maya Rivera', username: 'ab', email: 'maya@example.com', password: 'password123' });
    eq(r.status, 400, 'too-short username rejected');
    r = await maya.post('/api/auth/register', { displayName: 'Maya Rivera', username: 'mayamakesbeats', email: 'maya@example.com', password: 'password123' });
    eq(r.status, 201, 'register maya');
    eq(r.data.user.username, 'mayamakesbeats', 'user returned without secrets');
    ok('no password hash leaked', !JSON.stringify(r.data).includes('password'));
    ok('session cookie set', maya.cookie.startsWith('bl_session='));

    r = await anon.get('/api/auth/me');
    eq(r.data.user, null, 'anonymous me is null');
    r = await maya.get('/api/auth/me');
    eq(r.data.user.username, 'mayamakesbeats', 'me returns current user');
    ok('email is kept private on public user payload', r.data.user.email === undefined);

    const dup = new Client(base);
    r = await dup.post('/api/auth/register', { displayName: 'Copy', username: 'MAYAMAKESBEATS', email: 'other@example.com', password: 'password123' });
    eq(r.status, 409, 'duplicate username (case-insensitive) rejected');

    const loginClient = new Client(base);
    r = await loginClient.post('/api/auth/login', { login: 'mayamakesbeats', password: 'wrong-password' });
    eq(r.status, 401, 'wrong password rejected');
    eq(loginClient.cookie, '', 'failed login sets no session cookie');
    r = await loginClient.post('/api/auth/login', { login: 'maya@example.com', password: 'password123' });
    eq(r.status, 200, 'login via email works');
    r = await loginClient.get('/api/auth/me');
    eq(r.data.user.username, 'mayamakesbeats', 'login session is usable');

    const tmp = new Client(base);
    r = await tmp.post('/api/auth/register', { displayName: 'Temp', username: 'tempuser', email: 'temp@example.com', password: 'password123' });
    eq(r.status, 201, 'temp user registered');
    r = await tmp.get('/api/auth/me');
    ok('temp session works', r.data.user?.username === 'tempuser');
    await tmp.post('/api/auth/logout');
    r = await tmp.get('/api/auth/me');
    eq(r.data.user, null, 'logout clears session');

    r = await leo.post('/api/auth/register', { displayName: 'Leo Chen', username: 'leobeats', email: 'leo@example.com', password: 'password123' });
    eq(r.status, 201, 'register leo');
  }

  /* ---------------- auth guards + profile ---------------- */
  {
    let r = await anon.get('/api/projects');
    eq(r.status, 401, 'projects require auth');
    r = await anon.post('/api/audio', { raw: makeWav(), headers: { 'Content-Type': 'audio/wav' } });
    eq(r.status, 401, 'audio upload requires auth');

    r = await maya.patch('/api/auth/profile', { displayName: 'Maya Rivera', bio: 'Making late-night beats.', location: 'Manila' });
    eq(r.status, 200, 'profile updated');
    eq(r.data.user.bio, 'Making late-night beats.', 'bio persisted');
    r = await maya.patch('/api/auth/profile', { displayName: '   ' });
    eq(r.status, 400, 'empty display name rejected');
    r = await maya.patch('/api/auth/profile', { avatarColor: 'red' });
    eq(r.status, 400, 'bad avatar color rejected');

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(24, 1)]);
    r = await maya.req('POST', '/api/avatar', { raw: png, headers: { 'Content-Type': 'image/png' } });
    eq(r.status, 201, 'avatar uploaded');
    ok('avatar URL is /uploads/images/*.png', /^\/uploads\/images\/.+\.png$/.test(r.data.avatarUrl));
    const img = await fetch(base + r.data.avatarUrl);
    eq(img.status, 200, 'avatar served');
    eq((await maya.patch('/api/auth/profile', { avatarUrl: '/etc/passwd' })).status, 400, 'unsafe avatar URL rejected');
    r = await maya.req('POST', '/api/avatar', { raw: Buffer.from('not an image at all'), headers: { 'Content-Type': 'image/png' } });
    eq(r.status, 400, 'non-image avatar rejected');
  }

  /* ---------------- projects + raw audio ---------------- */
  let projectId; let clipAsset; let mixAsset; let trackId;
  {
    let r = await maya.post('/api/projects', { title: 'Midnight Drive', data: { version: 1, bpm: 92, tracks: [], clips: [] } });
    eq(r.status, 201, 'project created');
    projectId = r.data.project.id;
    r = await maya.get('/api/projects');
    eq(r.data.projects.length, 1, 'project listed');
    r = await leo.get(`/api/projects/${projectId}`);
    eq(r.status, 404, 'other user cannot open project');

    const doc = {
      version: 1, bpm: 96,
      tracks: [{ id: 'trk_1', name: 'Boom Bap Beat', color: '#f12c18', volume: 0.85, muted: false, solo: false }],
      clips: [{ id: 'clip_1', trackId: 'trk_1', name: 'Beat', start: 0, offset: 0, duration: 1, audioUrl: '/uploads/audio/x.wav' }],
    };
    r = await maya.patch(`/api/projects/${projectId}`, { title: 'Midnight Drive (Rough)', data: doc });
    eq(r.status, 200, 'project patched');
    r = await maya.get(`/api/projects/${projectId}`);
    eq(r.data.project.data.clips[0].name, 'Beat', 'project data persisted');
    r = await maya.patch(`/api/projects/${projectId}`, { data: { tracks: 'nope' } });
    eq(r.status, 400, 'invalid project data rejected');
    r = await maya.patch(`/api/projects/${projectId}`, { title: '' });
    eq(r.status, 400, 'empty project title rejected');

    const wav = makeWav();
    r = await maya.audio(wav, { filename: 'vocal take.WAV', duration: 0.25, kind: 'clip' });
    eq(r.status, 201, 'clip audio uploaded');
    clipAsset = r.data;
    ok('clip asset is stored as wav', clipAsset.url.endsWith('.wav') && clipAsset.kind === 'clip');
    eq(clipAsset.size, wav.length, 'asset size recorded');
    const fetched = await fetch(base + clipAsset.url);
    eq(fetched.status, 200, 'uploaded audio is served');
    eq(Buffer.from(await fetched.arrayBuffer()).length, wav.length, 'uploaded bytes match');
    const ranged = await fetch(base + clipAsset.url, { headers: { Range: 'bytes=0-43' } });
    ok('audio supports range requests', ranged.status === 206 && ranged.headers.get('content-range')?.startsWith('bytes 0-43/'));

    r = await maya.audio(Buffer.from('tiny'), { filename: 'tiny.wav' });
    eq(r.status, 400, 'too-small audio rejected');
    r = await maya.audio(Buffer.alloc(64, 1), { filename: 'notes.txt', type: 'text/plain' });
    eq(r.status, 415, 'unsupported audio mime rejected');
    r = await maya.audio(Buffer.alloc(64, 1), { filename: 'loop.ogg', type: 'application/octet-stream', kind: 'clip' });
    eq(r.status, 201, 'octet-stream audio accepted when extension is known');
    r = await maya.audio(Buffer.alloc(64, 1), { filename: 'mystery.bin', type: 'application/octet-stream' });
    eq(r.status, 415, 'unknown binary rejected');
  }

  /* ---------------- audio effects catalog + persistence ---------------- */
  let savedFxCount = 0;
  {
    eq(FX_CATALOG_STATS, { effects: 74, groups: 16, presets: 245, presetGroups: 12, hiddenEffects: 5 }, 'effect catalog stats');
    const allFx = Object.values(EFFECTS);
    eq(allFx.length, 79, 'catalog has 79 effects (74 visible + 5 legacy)');
    eq(allFx.filter((e) => !e.hidden).length, 74, '74 user-facing effects');
    eq(allFx.filter((e) => e.hidden).map((e) => e.slug).sort(), ['fiveBandParamEQ', 'gain', 'multibandCompr', 'paramEQ', 'reverb'], 'legacy hidden effects');
    eq(EFFECT_GROUPS.length, 16, '16 effect groups');
    const grouped = EFFECT_GROUPS.flatMap((g) => g.effects);
    eq(new Set(grouped).size, 74, 'effect groups cover all 74 visible effects');
    ok('grouped effects are visible and exist', grouped.every((slug) => EFFECTS[slug] && !EFFECTS[slug].hidden));
    ok('every visible effect belongs to at least one group', allFx.filter((e) => !e.hidden).every((e) => grouped.includes(e.slug)));
    eq(PRESET_GROUPS.length, 12, '12 preset groups');
    const presetSlugs = Object.keys(PRESETS);
    eq(presetSlugs.length, 245, '245 factory presets');
    const fromGroups = PRESET_GROUPS.flatMap((g) => g.effects);
    eq(fromGroups.length, 245, 'preset groups reference 245 presets');
    ok('preset group references are unique and exist', new Set(fromGroups).size === 245 && fromGroups.every((s) => PRESETS[s]));
    ok('every preset chain uses real effects and fits the 20-effect limit', presetSlugs.every((s) => PRESETS[s].chain.length >= 1 && PRESETS[s].chain.length <= MAX_EFFECTS_PER_TRACK && PRESETS[s].chain.every((fx) => EFFECTS[fx.slug])));
    eq(MAX_EFFECTS_PER_TRACK, 20, 'engine limit is 20 effects per track');

    // normalization helpers
    eq(normalizeEffects('nope'), [], 'non-array effects become empty');
    eq(normalizeEffects([{ slug: 'not-an-effect' }, { slug: 'gain2' }, null, 5]).map((e) => e.slug), ['gain2'], 'unknown effect slugs dropped');
    eq(normalizeEffects(Array.from({ length: 34 }, () => ({ slug: 'oneKnobBrighter', params: { intensity: 5 } }))).length, 20, 'more than 20 effects clamped to 20');
    const legacy = normalizeEffects([{ slug: 'paramEQ', params: {} }, { slug: 'reverb' }]);
    eq(legacy.map((e) => e.slug), ['paramEQ', 'reverb'], 'legacy effects still load from saved projects');
    eq(legacy[0].params, defaultParams('paramEQ'), 'legacy params filled with defaults');

    const rawFx = [
      { slug: 'gain2', bypass: 'yes', params: { gain: 999, mystery: 1 } },
      { id: 'dup', slug: 'filter', bypass: true, params: { frequency: 999999, q: -4, gain: 'loud', filterType: 'bogus' } },
      { id: 'dup', slug: 'oneKnobBrighter', params: { intensity: 12.3456789 } },
      { id: 'keep', slug: 'cleanLimiter', params: { input: '3.5', threshold: -100, attack: 'slow', release: 'nope', type: 'hifreqEmph', truePeak: 'yes', junk: true } },
      { id: 42, slug: 'filter', params: null },
    ];
    const norm = normalizeEffects(rawFx);
    eq(norm.map((e) => e.slug), ['gain2', 'filter', 'oneKnobBrighter', 'cleanLimiter', 'filter'], 'valid effects kept in order');
    eq(norm[0].params, { gain: 60 }, 'float clamped to max; unknown params dropped');
    eq(norm[0].bypass, false, 'only boolean true bypasses an effect');
    eq(norm[1].params, { frequency: 12000, q: 0, gain: 0, filterType: 'lowpass' }, 'floats clamp and a bad enum falls back to default');
    eq(norm[1].bypass, true, 'boolean bypass preserved');
    eq(norm[2].params, { intensity: 12.345679 }, 'floats rounded to 6 decimals');
    eq(norm[3].params, { input: 3.5, threshold: -24, attack: 'slow', release: 'slow', type: 'hifreqEmph', truePeak: false }, 'numeric strings coerced; booleans validated');
    eq(norm[4].params, defaultParams('filter'), 'null params become defaults');
    ok('normalized effects have unique non-empty string ids', norm.every((e) => typeof e.id === 'string' && e.id.length > 0) && new Set(norm.map((e) => e.id)).size === norm.length);
    eq(normalizeEffects(JSON.parse(JSON.stringify(norm))), norm, 'normalization is idempotent across JSON');

    // preset → fresh chain (every preset is unlocked in this build)
    const a = presetToEffects('acidBass_v3'); const b = presetToEffects('acidBass_v3');
    eq(a.map((e) => e.slug), PRESETS.acidBass_v3.chain.map((c) => c.slug), 'preset converts to its effect chain');
    ok('preset instances get fresh ids', a.length === 4 && a.every((e, i) => e.id && e.id !== b[i].id));
    ok('preset params include every catalog param', a.every((e) => Object.keys(e.params).sort().join(',') === EFFECTS[e.slug].params.map((p) => p.slug).sort().join(',')));
    eq(presetToEffects('nope'), [], 'unknown preset yields no effects');
    eq([getEffect('nope'), paramDef('nope', 'gain'), paramDef('gain2', 'nope')], [null, null, null], 'unknown lookups are null');
    eq(formatParamValue(paramDef('gain2', 'gain'), 3.5), '3.5 dB', 'param display formatting');
    eq(isParamVisible('pingpongDelay', 'delayTimeSec', { delayUnitSelection: 'delayTimeBeats' }), false, 'inactive unit param is hidden');
    eq(isParamVisible('pingpongDelay', 'delayTimeBeats', { delayUnitSelection: 'delayTimeBeats' }), true, 'active unit param is shown');

    // save a full studio doc with normalized effects, read it back
    const doc = normalizeDoc({
      version: 1, bpm: 96,
      tracks: [{ id: 'trk_1', name: 'Boom Bap Beat', color: '#f12c18', volume: 0.85, effects: norm }],
      clips: [{ id: 'clip_1', trackId: 'trk_1', name: 'Beat', audioUrl: '/uploads/audio/x.wav', start: 0, offset: 0, duration: 1, peaks: [0, 0.2, 0.5, 0.1], kind: 'file' }],
    });
    eq(doc.tracks[0].effects, norm, 'normalizeDoc keeps normalized effects on tracks');
    savedFxCount = norm.length;
    const payload = JSON.parse(serializeSave({ ...doc, title: 'Midnight Drive (Rough)' }));
    let r = await leo.patch(`/api/projects/${projectId}`, payload);
    eq(r.status, 404, 'other users cannot save effects into a project');
    r = await maya.patch(`/api/projects/${projectId}`, payload);
    eq(r.status, 200, 'project with effects saved');
    r = await maya.get(`/api/projects/${projectId}`);
    eq(r.data.project.data.tracks[0].effects, norm, 'effects round-trip through the API unchanged');
    eq(normalizeDoc(r.data.project.data).tracks[0].effects, norm, 'loaded effects normalize back identically');

    // edit params, reorder, un-bypass, remove → save again
    const next = norm.map((e) => ({ ...e, params: { ...e.params } }));
    next[0].params.gain = -6.5;
    next[2].params.intensity = 100;
    next[1].bypass = false;
    const [moved] = next.splice(3, 1); next.unshift(moved);
    next.pop();
    savedFxCount = next.length;
    const payload2 = {
      title: 'Effects Lab',
      data: { ...r.data.project.data, bpm: 110, tracks: [{ ...r.data.project.data.tracks[0], effects: next }] },
    };
    r = await maya.patch(`/api/projects/${projectId}`, payload2);
    eq(r.status, 200, 'edited effects chain saved');
    r = await maya.get(`/api/projects/${projectId}`);
    eq(r.data.project.data.tracks[0].effects, next, 'edited chain persisted (params, bypass, order, removal)');
    eq(r.data.project.title, 'Effects Lab', 'project title updated with effects save');
    eq(r.data.project.data.bpm, 110, 'bpm saved alongside effects');

    // the engine maximum of 20 effects is accepted and persisted
    const full = normalizeEffects(Array.from({ length: 20 }, (_, i) => ({ id: `fx_${i}`, slug: ['gain2', 'filter', 'oneKnobBrighter'][i % 3], params: {} })));
    r = await maya.patch(`/api/projects/${projectId}`, { data: { ...payload2.data, tracks: [{ ...payload2.data.tracks[0], effects: full }] } });
    eq(r.status, 200, '20-effect chain saved');
    r = await maya.get(`/api/projects/${projectId}`);
    eq(r.data.project.data.tracks[0].effects, full, '20-effect chain persisted exactly');
    // restore the 5-effect chain for later tests (fork copies project data)
    r = await maya.patch(`/api/projects/${projectId}`, { title: 'Midnight Drive (Rough)', data: payload2.data });
    eq(r.status, 200, 'restored project payload after 20-effect check');
  }

  /* ---------------- publishing + track reads ---------------- */
  {
    let r = await maya.post('/api/tracks', {
      projectId, title: 'Midnight Drive', description: 'Late-night boom bap.', genre: 'Lo-Fi', tags: ['#Chill', 'lofi', 'lofi', 'bad tag!'],
      audioUrl: clipAsset.url, duration: 4, coverColor: '#3b82f6',
    });
    eq(r.status, 400, 'publishing with a clip-kind asset is rejected (mix required)');

    r = await maya.audio(makeWav(0.4), { filename: 'Midnight Drive-master.wav', duration: 4, kind: 'mix' });
    eq(r.status, 201, 'mix asset uploaded');
    mixAsset = r.data;
    r = await maya.post('/api/tracks', {
      projectId, title: 'Midnight Drive', description: 'Late-night boom bap.', genre: 'Lo-Fi',
      tags: ['#Chill', 'lofi', 'LOFI', 'Night_Drive', 'bad tag!'], audioUrl: mixAsset.url, duration: 4, coverColor: '#3b82f6',
    });
    eq(r.status, 201, 'track published');
    trackId = r.data.track.id;
    eq(r.data.publishedNow, true, 'first publish flagged');
    eq(r.data.track.tags, ['chill', 'lofi', 'night_drive'], 'tags normalized, deduped and clamped');
    eq(
      { title: r.data.track.title, genre: r.data.track.genre, artist: r.data.track.artist.username, cover: r.data.track.coverColor },
      { title: 'Midnight Drive', genre: 'Lo-Fi', artist: 'mayamakesbeats', cover: '#3b82f6' },
      'track serialization',
    );

    r = await maya.get('/api/projects');
    eq(r.data.projects[0].publishedTrack?.id, trackId, 'project summary includes published track');
    r = await maya.get(`/api/projects/${projectId}`);
    eq(r.data.project.publishedTrack?.id, trackId, 'project detail includes published track');

    let feed = await anon.get('/api/feed');
    eq(feed.data.posts.length, 1, 'publishing auto-creates one feed post');
    eq(feed.data.posts[0].track.id, trackId, 'feed post attaches track');
    ok('auto post body includes hashtags', feed.data.posts[0].body.includes('#lofi') && feed.data.posts[0].body.includes('#chill'));

    // Update the release: same track id, same post, new metadata.
    r = await maya.post('/api/tracks', {
      projectId, title: 'Midnight Drive (VIP)', description: 'New mix.', genre: 'Electronic', tags: [],
      audioUrl: mixAsset.url, duration: 4,
    });
    eq(r.status, 200, 'republish updates existing track');
    eq(r.data.updated, true, 'updated flag set');
    eq(r.data.track.id, trackId, 'track id is stable across updates');
    eq(r.data.track.genre, 'Electronic', 'genre updated');
    eq(r.data.track.description, 'New mix.', 'description updated');
    feed = await anon.get('/api/feed');
    eq(feed.data.posts.length, 1, 'republishing does not duplicate the feed post');
    eq(feed.data.posts[0].track.title, 'Midnight Drive (VIP)', 'feed post reflects updated track');
    await maya.post('/api/tracks', {
      projectId, title: 'Midnight Drive', description: 'Late-night boom bap.', genre: 'Lo-Fi', tags: ['lofi', 'chill'],
      audioUrl: mixAsset.url, duration: 4, coverColor: '#3b82f6',
    });

    r = await anon.post(`/api/tracks/${trackId}/play`);
    eq(r.data.plays, 1, 'anonymous play increments');
    await anon.post(`/api/tracks/${trackId}/play`);
    r = await anon.get(`/api/tracks/${trackId}`);
    eq(r.status, 200, 'track detail readable');
    eq(r.data.track.plays, 2, 'plays persisted');
    eq(r.data.track.liked, false, 'anon track liked false');
    eq(r.data.comments, [], 'no comments yet');
    eq(r.data.artist.username, 'mayamakesbeats', 'artist card included');
    eq(r.data.artist.tracksCount, 1, 'artist track count');

    r = await anon.get('/api/tracks?sort=new');
    eq(r.data.total, 1, 'tracks list total');
    r = await anon.get('/api/tracks?q=boom');
    eq(r.data.total, 1, 'search tracks endpoint matches description text');
  }

  /* ---------------- social: likes / comments / follow / notifications ---------------- */
  {
    let r = await anon.post(`/api/tracks/${trackId}/like`, {});
    eq(r.status, 401, 'liking requires auth');
    r = await maya.post(`/api/tracks/${trackId}/like`, {});
    eq(r.data, { liked: true, likesCount: 1 }, 'owner like works');
    let n = await maya.get('/api/notifications');
    eq(n.data.notifications.length, 0, 'self-like creates no notification');

    r = await leo.post(`/api/tracks/${trackId}/like`, {});
    eq(r.data, { liked: true, likesCount: 2 }, 'leo likes track');
    r = await leo.post(`/api/tracks/${trackId}/like`, {});
    eq(r.data.likesCount, 2, 'duplicate like is idempotent');
    r = await leo.get('/api/me/likes');
    eq(r.data.tracks.map((t) => t.id), [trackId], 'liked tracks listed for leo');
    r = await leo.get(`/api/tracks/${trackId}`);
    eq(r.data.track.liked, true, 'track reports liked for viewer');

    n = await maya.get('/api/notifications');
    eq(n.data.unreadCount, 1, 'owner has one unread like notification');
    eq(n.data.notifications[0].type, 'track_like', 'like notification type');
    eq(n.data.notifications[0].actor.username, 'leobeats', 'actor included');

    r = await leo.post(`/api/tracks/${trackId}/comments`, { body: '   ' });
    eq(r.status, 400, 'empty comment rejected');
    r = await leo.post(`/api/tracks/${trackId}/comments`, { body: 'This groove is unreal 🔥' });
    eq(r.status, 201, 'comment posted');
    const commentId = r.data.comment.id;
    eq(r.data.commentsCount, 1, 'comments count returned');
    r = await anon.get(`/api/tracks/${trackId}/comments`);
    eq(r.data.comments[0].body, 'This groove is unreal 🔥', 'comment readable anonymously');
    n = await maya.get('/api/notifications');
    eq(n.data.unreadCount, 2, 'owner has like + comment unread');
    const commentNotif = n.data.notifications.find((x) => x.type === 'comment');
    eq(commentNotif.commentBody, 'This groove is unreal 🔥', 'comment notification includes body');

    r = await leo.del(`/api/comments/${commentId}`);
    eq(r.status, 200, 'author can delete own comment');
    r = await leo.post(`/api/tracks/${trackId}/comments`, { body: 'Second take.' });
    const secondComment = r.data.comment.id;
    r = await leo.del(`/api/comments/${secondComment}`);
    eq(r.status, 200, 'cleanup second comment');
    r = await maya.post(`/api/tracks/${trackId}/comments`, { body: 'Thank you!' });
    const mayaComment = r.data.comment.id;
    r = await maya.del(`/api/comments/${mayaComment}`);
    eq(r.status, 200, 'track owner can delete any comment on their track');

    r = await leo.post(`/api/tracks/${trackId}/comments`, { body: 'One to keep.' });
    const keptComment = r.data.comment.id;
    r = await leo.del(`/api/comments/${keptComment}`);
    eq(r.status, 200, 'cleanup kept comment');

    // Follow graph
    r = await leo.post('/api/users/mayamakesbeats/follow', {});
    eq(r.data.isFollowing, true, 'leo follows maya');
    eq(r.data.followersCount, 1, 'follower count updated');
    r = await leo.post('/api/users/mayamakesbeats/follow', {});
    eq(r.data.followersCount, 1, 'follow is idempotent');
    r = await leo.post('/api/users/leobeats/follow', {});
    eq(r.status, 400, 'cannot follow yourself');
    r = await maya.get('/api/users/mayamakesbeats');
    eq(r.data.user.followersCount, 1, 'profile reports followers');
    eq(r.data.user.likesTotal, 2, 'profile reports likes across tracks');
    eq(r.data.tracks.length, 1, 'profile lists published tracks');
    eq(r.data.isSelf, true, 'profile isSelf true for owner');
    r = await maya.get('/api/auth/me');
    eq(r.data.user.username, 'mayamakesbeats', 'other clients logging in does not affect maya’s session');
  }

  /* ---------------- feed posts + following feed ---------------- */
  {
    let r = await leo.post('/api/posts', { body: '' });
    eq(r.status, 400, 'empty post rejected');
    r = await leo.post('/api/posts', { body: 'Working on a remix of Midnight Drive tonight 🎛️' });
    eq(r.status, 201, 'leo posts to feed');
    const postId = r.data.post.id;
    r = await anon.get('/api/feed');
    eq(r.data.posts.length, 2, 'feed has both posts');
    eq(r.data.posts[0].id, postId, 'newest post first');
    eq(r.data.posts[0].author.username, 'leobeats', 'post author included');

    r = await maya.post(`/api/posts/${postId}/like`, {});
    eq(r.data, { liked: true, likesCount: 1 }, 'maya likes leo post');
    r = await maya.post(`/api/posts/${postId}/like`, {});
    eq(r.data.likesCount, 1, 'post like idempotent');
    const leoNotifs = await leo.get('/api/notifications');
    ok('post like notified leo', leoNotifs.data.notifications.some((n) => n.type === 'post_like' && n.actor.username === 'mayamakesbeats'));

    r = await anon.get('/api/feed?tab=following');
    eq(r.status, 401, 'following feed requires login');
    r = await leo.get('/api/feed?tab=following');
    eq(r.data.posts.map((p) => p.author.username).join(','), 'mayamakesbeats', 'leo following feed shows only the artist he follows');
    ok('leo’s own post is not in his following feed', r.data.posts.every((p) => p.author.username !== 'leobeats'));
    r = await maya.get('/api/feed?tab=following');
    eq(r.data.posts.length, 0, 'maya following feed is empty while she follows nobody');
    r = await maya.post('/api/users/leobeats/follow', {});
    eq(r.status, 200, 'maya follows leo');
    r = await maya.get('/api/feed?tab=following');
    ok('maya following feed now shows leo’s posts', r.data.posts.length >= 1 && r.data.posts.every((p) => p.author.username === 'leobeats'));

    r = await anon.del(`/api/posts/${postId}`);
    eq(r.status, 401, 'deleting post requires auth');
    r = await maya.del(`/api/posts/${postId}`);
    eq(r.status, 403, 'cannot delete someone else’s post');
    r = await leo.del(`/api/posts/${postId}`);
    eq(r.status, 200, 'author can delete own post');

    r = await leo.post('/api/posts', { body: 'Attaching my favorite track.', trackId });
    eq(r.status, 201, 'post with attached track');
    eq(r.data.post.track.id, trackId, 'post includes attached track');
    r = await leo.post('/api/posts', { body: 'x', trackId: 'missing' });
    eq(r.status, 404, 'post with missing track rejected');
  }

  /* ---------------- notifications read ---------------- */
  {
    const r = await maya.post('/api/notifications/read', {});
    eq(r.status, 200, 'mark notifications read');
    const n = await maya.get('/api/notifications');
    eq(n.data.unreadCount, 0, 'unread count resets to zero');
    ok('read flags persisted', n.data.notifications.every((x) => x.read === true));
    ok('notifications include follow notification', n.data.notifications.some((x) => x.type === 'follow' && x.actor.username === 'leobeats'));
  }

  /* ---------------- fork / remix ---------------- */
  let forkedProjectId;
  {
    let r = await anon.post(`/api/tracks/${trackId}/fork`, {});
    eq(r.status, 401, 'forking requires auth');
    r = await leo.post(`/api/tracks/${trackId}/fork`, {});
    eq(r.status, 201, 'leo forks maya track');
    forkedProjectId = r.data.project.id;
    eq(r.data.project.forkedFrom, trackId, 'fork records source track');
    ok('fork title gets (Remix)', r.data.project.title.includes('(Remix)'));
    r = await leo.get(`/api/projects/${forkedProjectId}`);
    eq(r.data.project.forkedFrom, trackId, 'forked project keeps forkedFrom');
    eq(r.data.project.data.clips[0].name, 'Beat', 'fork copies project contents');
    ok('fork copies the track effect chain', savedFxCount === 4 && r.data.project.data.tracks[0].effects?.length === savedFxCount);
    r = await maya.get(`/api/projects/${forkedProjectId}`);
    eq(r.status, 404, 'fork belongs to leo only');
    r = await leo.post(`/api/tracks/${trackId}/fork`, {});
    eq(r.status, 201, 'forking same track twice gives independent projects');
    eq(r.data.project.id !== forkedProjectId, true, 'each fork gets a new id');
  }

  /* ---------------- search / explore / meta / suggestions ---------------- */
  {
    let r = await anon.get('/api/search?q=midnight');
    eq(r.status, 200, 'search works');
    eq(r.data.tracks.length, 1, 'search matches title');
    eq(r.data.artists.length, 0, 'title-only search returns no unrelated artists');
    r = await anon.get('/api/search?q=%23lofi');
    eq(r.data.tracks.length, 1, 'hashtag search works');
    r = await anon.get('/api/search?q=mayamakes');
    eq(r.data.artists.length, 1, 'search matches artist username');
    r = await anon.get('/api/search?q=zzzznothing');
    eq(r.data.total, 0, 'no-result search');
    r = await anon.get('/api/search?genre=Lo-Fi');
    eq(r.data.total, 1, 'genre filter search');
    r = await anon.get('/api/search?q=midnight&genre=Rock');
    eq(r.data.total, 0, 'combined q + genre filter');

    r = await anon.get('/api/meta');
    eq(r.data.stats.artists, 3, 'meta artist count');
    eq(r.data.stats.tracks, 1, 'meta track count');
    eq(r.data.stats.plays, 2, 'meta plays');
    eq(r.data.stats.likes, 2, 'meta likes');
    ok('trending tags from real tracks', r.data.trendingTags.some((t) => t.tag === 'lofi'));
    ok('genre counts reflect publishes', r.data.genres.find((g) => g.name === 'Lo-Fi').count === 1);
    eq(r.data.topTracks[0].id, trackId, 'top tracks includes published track');

    r = await anon.get('/api/users/suggestions');
    ok('suggestions exclude viewer-less current user only', Array.isArray(r.data.users));
    r = await leo.get('/api/users/suggestions');
    ok('suggestions for leo exclude leo', r.data.users.every((u) => u.username !== 'leobeats'));
    ok('suggestions include maya', r.data.users.some((u) => u.username === 'mayamakesbeats'));

    r = await anon.get('/api/users/doesnotexist');
    eq(r.status, 404, 'unknown profile is 404');
    r = await anon.post('/api/users/mayamakesbeats/follow', {});
    eq(r.status, 401, 'follow requires auth');
  }

  /* ---------------- delete flows ---------------- */
  {
    let r = await leo.del(`/api/projects/${projectId}`);
    eq(r.status, 404, 'leo cannot delete maya project');
    r = await leo.del(`/api/tracks/${trackId}`);
    eq(r.status, 403, 'non-owner cannot delete track');
    r = await leo.del(`/api/projects/${forkedProjectId}`);
    eq(r.status, 200, 'leo deletes own fork project');
    r = await leo.get(`/api/projects/${forkedProjectId}`);
    eq(r.status, 404, 'deleted project is gone');

    r = await anon.get('/api/meta');
    eq(r.data.stats.tracks, 1, 'track still exists before owner delete');
    r = await maya.del(`/api/projects/${projectId}`);
    eq(r.status, 200, 'owner deletes studio project');
    r = await anon.get(`/api/tracks/${trackId}`);
    eq(r.status, 200, 'track survives its project being deleted');
    eq(r.data.track.projectId, null, 'track projectId nulled (ON DELETE SET NULL)');
    r = await leo.post(`/api/tracks/${trackId}/fork`, {});
    eq(r.status, 409, 'cannot fork track whose project was removed');
    r = await maya.del(`/api/tracks/${trackId}`);
    eq(r.status, 200, 'owner deletes track');
    r = await anon.get(`/api/tracks/${trackId}`);
    eq(r.status, 404, 'deleted track is gone');
    r = await anon.get('/api/feed');
    ok('feed post survives track deletion without attached track', r.data.posts.length >= 1 && r.data.posts.every((p) => p.track === null));
    r = await anon.get('/api/meta');
    eq(r.data.stats.tracks, 0, 'meta tracks back to zero');
  }

  /* ---------------- virtual instruments, MIDI & AutoPitch ---------------- */
  {
    // Instrument catalog
    eq(INSTRUMENT_STATS, { total: 178, families: 11, drumKits: 17, synthVoices: 161 }, 'instrument catalog stats');
    eq(INSTRUMENT_FAMILY_COUNTS, { drums: 17, pianos: 21, synths: 24, bass: 14, guitars: 14, strings: 14, brass: 13, winds: 16, mallets: 17, world: 16, vocals: 12 }, 'instrument family counts');
    eq(INSTRUMENT_FAMILIES.map((f) => f.id), ['drums', 'pianos', 'synths', 'bass', 'guitars', 'strings', 'brass', 'winds', 'mallets', 'world', 'vocals'], 'instrument family ids');
    ok('every instrument has a real synthesis patch', INSTRUMENTS.length === 178 && INSTRUMENTS.every((i) => i.id && i.name && i.family && i.patch && ['drum', 'synth'].includes(i.engine) && typeof i.baseOctave === 'number' && i.controls && ['attack', 'release', 'tone', 'glide'].every((k) => Number.isFinite(i.controls[k]))));
    ok('instrument ids are unique', new Set(INSTRUMENTS.map((i) => i.id)).size === 178);
    eq(DEFAULT_INSTRUMENT_ID, 'grand-piano', 'default instrument');
    eq([getInstrument('does-not-exist').id, instrumentExists('grand-piano'), instrumentExists('nope')], ['grand-piano', true, false], 'instrument lookup and fallback');
    eq([instrumentsByFamily('drums').length, instrumentsByFamily('all').length], [17, 178], 'family filtering');
    ok('search finds kits by tag (808)', searchInstruments('808').some((i) => i.id === 'trap-kit'));
    ok('search finds voices', searchInstruments('choir', 'vocals').length >= 4 && searchInstruments('choir', 'vocals').every((i) => i.family === 'vocals'));
    eq(searchInstruments('zzzz-nope').length, 0, 'unknown instrument search is empty');
    const kit = getInstrument('studio-kit');
    const pads = drumPadsFor(kit);
    eq(pads.map((p) => p.note), Array.from({ length: 16 }, (_, i) => 36 + i), 'drum kit exposes 16 pads over MIDI 36–51');
    ok('drum pads have labels', pads.every((p) => p.label && drumPadLabel(kit, p.note) === p.label));
    eq(drumPadsFor(getInstrument('grand-piano')), [], 'pitched instruments have no drum pads');
    eq(normalizeInstrumentControls({ attack: 150, release: -20, tone: '50', glide: 'abc' }, getInstrument('grand-piano').controls), { attack: 100, release: 0, tone: 50, glide: 0 }, 'instrument controls clamp and fall back');
    eq(normalizeInstrumentControls(null, { attack: 10, release: 20, tone: 30, glide: 40 }), { attack: 10, release: 20, tone: 30, glide: 40 }, 'missing controls use instrument defaults');
    eq([midiNoteName(60), midiNoteName(69), midiNoteName(0), midiNoteName(127)], ['C4', 'A4', 'C-1', 'G9'], 'MIDI note naming');

    // AutoPitch catalog + key detection
    eq(AUTOPITCH_STATS, { presets: 24, categories: 4, keys: 12, scales: 14 }, 'AutoPitch catalog stats');
    eq(AUTOPITCH_PRESET_LIST.length, 24, '24 AutoPitch presets');
    ok('AutoPitch preset ids unique and categories all populated', new Set(AUTOPITCH_PRESET_LIST.map((p) => p.id)).size === 24 && AUTOPITCH_CATEGORIES.every((c) => AUTOPITCH_PRESET_LIST.filter((p) => p.category === c.id).length === 6));
    ok('AutoPitch presets carry tuning layers and fx', AUTOPITCH_PRESET_LIST.every((p) => p.name && p.desc && p.fx && Array.isArray(p.layers) && typeof p.main === 'number' && typeof p.raw === 'number'));
    ok('every AutoPitch preset resolves by id', AUTOPITCH_PRESET_LIST.every((p) => AUTOPITCH_PRESETS[p.id] === p));
    eq(AUTOPITCH_KEYS.map((k) => k.id), ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'], 'AutoPitch keys');
    eq(AUTOPITCH_SCALES.length, 14, '14 AutoPitch scales including custom');
    eq(AUTOPITCH_ALGORITHMS.map((a) => a.id), ['original', 'lowLatency', 'formant'], 'AutoPitch algorithms');
    const apDefault = defaultAutoPitch();
    eq(normalizeAutoPitch(null), apDefault, 'missing AutoPitch config falls back to defaults');
    eq(normalizeAutoPitch({ enabled: 'yes', presetId: 'nope', level: 500, key: 'H', scale: 'nope', customNotes: [12, 3, 3, -1, 'x', 7], algorithm: 'nope', harmonyMix: -20 }), { ...apDefault, level: 100, customNotes: [3, 7], harmonyMix: 0 }, 'invalid AutoPitch config normalized');
    const apValid = normalizeAutoPitch({ enabled: true, presetId: 'duet', level: '42', key: 'D', scale: 'major', algorithm: 'formant', harmonyMix: '55' });
    eq({ enabled: apValid.enabled, presetId: apValid.presetId, level: apValid.level, key: apValid.key, scale: apValid.scale, algorithm: apValid.algorithm, harmonyMix: apValid.harmonyMix, customNotes: apValid.customNotes }, { enabled: true, presetId: 'duet', level: 42, key: 'D', scale: 'major', algorithm: 'formant', harmonyMix: 55, customNotes: apDefault.customNotes }, 'valid AutoPitch config kept and coerced');
    eq(scalePitchClasses('C', 'major'), [0, 2, 4, 5, 7, 9, 11], 'C major pitch classes');
    eq(scalePitchClasses('D', 'major'), [1, 2, 4, 6, 7, 9, 11], 'D major pitch classes');
    eq(scalePitchClasses('C', 'custom', [7, 0, 4]), [0, 4, 7], 'custom scale pitch classes');
    eq(scalePitchClasses('C', 'custom', []), [0, 2, 3, 5, 7, 8, 10], 'empty custom scale falls back to minor');
    eq(nearestScaleMidi(61, [0, 2, 4, 5, 7, 9, 11]), 60, 'nearest scale midi snaps down on a tie');
    eq(nearestScaleMidi(64, [0, 2, 4, 5, 7, 9, 11]), 64, 'in-scale note stays put');
    const dsp = autopitchDSPParams({ enabled: true, presetId: 'classic', level: 80, key: 'D', scale: 'major', harmonyMix: 60, algorithm: 'lowLatency' });
    eq({ enabled: dsp.enabled, level: dsp.level, allowedPcs: dsp.allowedPcs, harmonyMix: dsp.harmonyMix, algorithm: dsp.algorithm, mainGain: dsp.mainGain, rawGain: dsp.rawGain }, { enabled: true, level: 0.8, allowedPcs: [1, 2, 4, 6, 7, 9, 11], harmonyMix: 0.6, algorithm: 'lowLatency', mainGain: 1, rawGain: 0.24 }, 'AutoPitch DSP params derived from config');
    ok('AutoPitch DSP params include fx and layers', dsp.fx && typeof dsp.fx.lp === 'number' && Array.isArray(dsp.layers));
    const sr = 11025; const toneLen = sr * 2;
    const tone = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) tone[i] = 0.45 * Math.sin((i / sr) * 2 * Math.PI * 220);
    const detected = detectKeyFromBuffers([{ sampleRate: sr, length: toneLen, numberOfChannels: 1, getChannelData: () => tone }]);
    eq(detected && detected.key, 'A', 'AutoKey detects an A tone');
    eq(detected && detected.scale, 'major', 'AutoKey picks a scale for an A tone');
    ok('AutoKey reports confidence 0..1', detected && detected.confidence > 0 && detected.confidence <= 1);
    eq(detectKeyFromBuffers([{ sampleRate: sr, length: 512, numberOfChannels: 1, getChannelData: () => new Float32Array(512) }]), null, 'AutoKey returns null for silence');

    // MIDI note normalization
    eq([MAX_NOTES_PER_CLIP, MAX_NOTE_DURATION], [4096, 32], 'MIDI note limits');
    eq(normalizeMidiNotes(null), [], 'non-array notes become empty');
    const rawNotes = [
      { id: 'b', midi: 200, start: 2, duration: 99, velocity: 999 },
      { id: 'a', midi: -4, start: 0.5, duration: 0.01, velocity: 0 },
      { id: 'a', midi: 60.4, start: -2, duration: 0.5, velocity: '80' },
      { midi: 'x', start: 1, duration: 0.25 },
      null,
      { id: 'late', midi: 64, start: 5, duration: 0.5, velocity: 90 },
    ];
    const normNotes = normalizeMidiNotes(rawNotes, 4);
    eq(normNotes.map((n) => [n.midi, n.start, n.duration, n.velocity]), [[60, 0, 0.5, 80], [0, 0.5, 0.02, 1], [60, 1, 0.25, 96], [127, 2, 2, 127]], 'MIDI notes clamp, sort and fall back');
    ok('normalized MIDI notes have unique non-empty string ids', normNotes.every((n) => typeof n.id === 'string' && n.id.length > 0) && new Set(normNotes.map((n) => n.id)).size === normNotes.length);
    eq(normalizeMidiNotes(Array.from({ length: 4100 }, (_, i) => ({ id: `n${i}`, midi: 60 + (i % 12), start: 0, duration: 0.05, velocity: 100 })), 10).length, 4096, 'MIDI notes capped per clip');

    // Full studio document normalization
    const rawDoc = {
      version: 7, bpm: 1000,
      tracks: [
        {
          id: 'trk_i', name: 'Lead Synth', type: 'instrument', color: '#f12c18', volume: 2, muted: 1, solo: 0,
          instrument: { id: 'dark-drone', controls: { attack: 200, release: -5, tone: '60', glide: 'x' } },
          autopitch: { enabled: true, presetId: 'duet', level: 90 }, effects: [{ slug: 'gain2', params: { gain: 3 } }],
        },
        {
          id: 'trk_a', name: 'Vocal', type: 'audio', volume: 0.7, instrument: { id: 'grand-piano' },
          autopitch: { enabled: true, presetId: 'duet', level: 88, key: 'D', scale: 'major', algorithm: 'formant', harmonyMix: 45 },
        },
        { id: 'trk_a', name: 'Duplicate id Track' },
        { id: '', name: '' },
        ...Array.from({ length: 20 }, (_, i) => ({ id: `extra_${i}`, name: `Extra ${i}` })),
      ],
      clips: [
        {
          id: 'mc1', trackId: 'trk_i', kind: 'midi', name: 'Hook', start: 1, duration: 0.5,
          notes: [
            { id: 'n1', midi: 60, start: 0.25, duration: 0.5, velocity: 100 },
            { id: 'n2', midi: 64, start: 1.2, duration: 0.4, velocity: 90 },
          ],
        },
        { id: 'audio-on-inst', trackId: 'trk_i', kind: 'file', audioUrl: '/uploads/audio/x.wav', start: 0, duration: 2 },
        { id: 'midi-on-audio', trackId: 'trk_a', kind: 'midi', notes: [] },
        { id: 'ac1', trackId: 'trk_a', kind: 'vocal', name: 'Take 1', audioUrl: '/uploads/audio/take.wav', start: 2, offset: 0.5, duration: 1.5, peaks: [0, 0.5, 2], sourceDuration: 3 },
        { id: 'bad-audio', trackId: 'trk_a', kind: 'file', audioUrl: 'https://evil.example/x.wav', start: 0, duration: 2 },
      ],
    };
    const doc = normalizeDoc(rawDoc);
    eq(doc.bpm, 240, 'bpm clamped to 240');
    eq(doc.tracks.length, 16, 'tracks capped at 16');
    ok('track ids unique', new Set(doc.tracks.map((t) => t.id)).size === 16);
    const ti = doc.tracks[0]; const ta = doc.tracks[1];
    eq({ type: ti.type, color: ti.color, volume: ti.volume, muted: ti.muted, solo: ti.solo }, { type: 'instrument', color: '#f12c18', volume: 1.5, muted: true, solo: false }, 'instrument track base fields normalized');
    ok('instrument track keeps valid instrument, clears AutoPitch', ti.instrument.id === 'dark-drone' && ti.instrument.controls.attack === 100 && ti.instrument.controls.release === 0 && ti.instrument.controls.tone === 60 && ti.instrument.controls.glide === 0 && ti.autopitch === null);
    eq(ti.effects.map((e) => e.slug), ['gain2'], 'instrument track keeps normalized effects');
    eq(ta.type, 'audio', 'audio track type');
    ok('audio track strips instrument, keeps normalized AutoPitch', !('instrument' in ta) && ta.autopitch.enabled === true && ta.autopitch.presetId === 'duet' && ta.autopitch.level === 88 && ta.autopitch.key === 'D' && ta.autopitch.scale === 'major' && ta.autopitch.algorithm === 'formant' && ta.autopitch.harmonyMix === 45);
    ok('instrument track serialization omits AutoPitch; audio track omits instrument', serializeTrack(ti).instrument.id === 'dark-drone' && serializeTrack(ti).autopitch === undefined && serializeTrack(ta).instrument === undefined && serializeTrack(ta).autopitch.presetId === 'duet');
    ok('instrument track only keeps MIDI clips; audio track only keeps audio clips', doc.clips.length === 2 && doc.clips[0].id === 'mc1' && doc.clips[1].id === 'ac1');
    const mc = doc.clips[0];
    eq({ kind: mc.kind, name: mc.name, start: mc.start, duration: mc.duration }, { kind: 'midi', name: 'Hook', start: 1, duration: 1.6 }, 'MIDI clip duration expands to fit notes');
    eq(mc.notes.map((n) => [n.id, n.midi, n.start, n.duration, n.velocity]), [['n1', 60, 0.25, 0.5, 100], ['n2', 64, 1.2, 0.4, 90]], 'MIDI notes normalized and sorted');
    ok('MIDI clips carry no audio fields', !('audioUrl' in mc) && !('offset' in mc));
    const ac = doc.clips[1];
    eq({ kind: ac.kind, name: ac.name, start: ac.start, offset: ac.offset, duration: ac.duration, sourceDuration: ac.sourceDuration }, { kind: 'vocal', name: 'Take 1', start: 2, offset: 0.5, duration: 1.5, sourceDuration: 3 }, 'audio clip normalized');
    eq(ac.peaks, [0, 0.5, 1], 'clip peaks clamped 0..1');
    eq(midiClipEndNotes(mc), 1.6, 'midiClipEndNotes computes note extent');
    eq(normalizeDoc(JSON.parse(JSON.stringify(doc))), doc, 'normalizeDoc is idempotent across JSON');

    // Persist the instrument/MIDI/AutoPitch project through the real API, then fork it.
    const saved = JSON.parse(serializeSave({ ...doc, title: 'Synth Sketch' }));
    let r = await maya.post('/api/projects', { title: 'Synth Sketch', data: saved.data });
    eq(r.status, 201, 'instrument/MIDI project created');
    const synthProjectId = r.data.project.id;
    r = await maya.get(`/api/projects/${synthProjectId}`);
    eq(r.status, 200, 'instrument/MIDI project readable');
    eq(normalizeDoc(r.data.project.data), doc, 'instrument, MIDI notes and AutoPitch round-trip through the API');
    ok('saved data omits AutoPitch from instrument tracks and instrument from audio tracks', r.data.project.data.tracks[0].autopitch === undefined && r.data.project.data.tracks[0].instrument.id === 'dark-drone' && r.data.project.data.tracks[1].instrument === undefined && r.data.project.data.tracks[1].autopitch.presetId === 'duet');
    eq(r.data.project.data.clips.find((c) => c.kind === 'midi').notes.map((n) => `${n.midi}@${n.start}+${n.duration}v${n.velocity}`), ['60@0.25+0.5v100', '64@1.2+0.4v90'], 'MIDI notes persisted with timing and velocity');

    const edited = JSON.parse(JSON.stringify(r.data.project.data));
    const emc = edited.clips.find((c) => c.kind === 'midi');
    emc.notes.push({ id: 'n3', midi: 67, start: 1.4, duration: 0.8, velocity: 120 });
    emc.duration = 2.2;
    edited.tracks[0].instrument.controls.attack = 12;
    edited.tracks[1].autopitch = { ...edited.tracks[1].autopitch, enabled: false, level: 30, scale: 'custom', customNotes: [0, 4, 7] };
    r = await maya.patch(`/api/projects/${synthProjectId}`, { title: 'Synth Sketch v2', data: edited });
    eq(r.status, 200, 'edited MIDI project saved');
    r = await maya.get(`/api/projects/${synthProjectId}`);
    const editedLoaded = normalizeDoc(r.data.project.data);
    ok('edited MIDI notes, instrument controls and AutoPitch persisted', editedLoaded.clips.find((c) => c.kind === 'midi').notes.length === 3 && editedLoaded.clips.find((c) => c.kind === 'midi').notes[2].midi === 67 && editedLoaded.tracks[0].instrument.controls.attack === 12 && editedLoaded.tracks[1].autopitch.enabled === false && editedLoaded.tracks[1].autopitch.level === 30 && editedLoaded.tracks[1].autopitch.scale === 'custom' && editedLoaded.tracks[1].autopitch.customNotes.join(',') === '0,4,7');
    r = await maya.patch(`/api/projects/${synthProjectId}`, { data: { tracks: 'nope', clips: [] } });
    eq(r.status, 400, 'invalid instrument/MIDI project data rejected');

    r = await maya.audio(makeWav(0.4), { filename: 'Synth Sketch-master.wav', duration: 6, kind: 'mix' });
    eq(r.status, 201, 'synth mix uploaded for publish');
    const synthMix = r.data;
    r = await maya.post('/api/tracks', { projectId: synthProjectId, title: 'Synth Sketch', description: 'Instruments and MIDI.', genre: 'Electronic', tags: ['synth', 'midi'], audioUrl: synthMix.url, duration: 6, coverColor: '#8b5cf6' });
    eq(r.status, 201, 'instrument project track published');
    const synthTrackId = r.data.track.id;
    r = await leo.post(`/api/tracks/${synthTrackId}/fork`, {});
    eq(r.status, 201, 'instrument project track forked');
    const forkId = r.data.project.id;
    r = await leo.get(`/api/projects/${forkId}`);
    eq(r.status, 200, 'forked instrument project readable');
    const forked = normalizeDoc(r.data.project.data);
    eq(forked, editedLoaded, 'fork clones instrument tracks, MIDI notes, AutoPitch and effects');
    ok('forked project keeps the upgraded MIDI clip', forked.clips.some((c) => c.kind === 'midi' && c.notes.length === 3));
    eq((await leo.del(`/api/projects/${forkId}`)).status, 200, 'forked instrument project cleaned up');
    eq((await maya.del(`/api/projects/${synthProjectId}`)).status, 200, 'instrument project cleaned up');
    eq((await maya.del(`/api/tracks/${synthTrackId}`)).status, 200, 'instrument track cleaned up');
  }

  console.log(`\n✅ API tests passed: ${passed} assertions`);
} catch (err) {
  console.error('\n❌ API test failed:', err?.stack || err);
  console.error(`\nServer output so far:\n${serverLog}`);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 250));
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* noop */ }
}
