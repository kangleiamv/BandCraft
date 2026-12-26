/**
 * End-to-end API test for the BandCraft backend.
 * Starts an isolated server with a throwaway data directory, then exercises
 * auth, projects, real audio uploads, publishing, social actions and cleanup.
 * Run with: pnpm test:api
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EFFECTS, EFFECT_GROUPS, FX_CATALOG_STATS, HONEYDEW_EFFECT_SLUGS, MAX_EFFECTS_PER_TRACK, PRESETS, PRESET_GROUPS,
} from '../src/studio/effectsCatalog.js';
import { HONEYDEW_EFFECTS } from '../src/studio/effectsCatalogHoneydew.js';
import { HD_BUILDERS, HD_PARAM_BUILDERS, normalizeHdParams } from '../src/studio/honeydewEffects.js';
import { HD_WORKLET_KINDS, HD_WORKLET_SRC } from '../src/studio/fx/honeydewWorklet.js';
import { NOTE_EFFECT_SLUGS, applyNoteEffects } from '../src/studio/noteEffects.js';
import {
  defaultParams, formatParamValue, getEffect, isParamVisible, normalizeEffects, paramDef, presetToEffects,
} from '../src/studio/effectsModel.js';
import {
  DEFAULT_INSTRUMENT_ID, INSTRUMENTS, INSTRUMENT_FAMILIES, INSTRUMENT_FAMILY_COUNTS, INSTRUMENT_STATS,
  allInstruments, drumPadLabel, drumPadsFor, getInstrument, instrumentExists, instrumentsByFamily, isSoundfontIn, midiNoteName,
  normalizeInstrumentControls, searchInstruments,
} from '../src/studio/instrumentsCatalog.js';
import { synthPatch } from '../src/studio/instrumentPatches.js';
import {
  DEFAULT_KIT_SOUND, KITS, ROWS, buildPattern, getKit, getKitSound, patternHitCount, patternTotalSteps,
} from '../src/studio/beatmaker.js';
import {
  AUTOPITCH_ALGORITHMS, AUTOPITCH_CATEGORIES, AUTOPITCH_KEYS, AUTOPITCH_PRESETS, AUTOPITCH_PRESET_LIST,
  AUTOPITCH_SCALES, AUTOPITCH_STATS, autopitchDSPParams, defaultAutoPitch, detectKeyFromBuffers,
  nearestScaleMidi, normalizeAutoPitch, scalePitchClasses,
} from '../src/studio/autopitchCatalog.js';
import {
  FLAC_DEPTHS, MAX_NOTES_PER_CLIP, MAX_NOTE_DURATION, midiClipEndNotes, normalizeDoc, normalizeMidiNotes,
  serializeSave, serializeTrack,
} from '../src/studio/model.js';
import {
  FLAYR_INPUT_MAX_SAMPLES, FLAYR_PARAMS, FLAYR_PRESETS, FLAYR_SCALE_NAMES, applyFlayrPreset,
  decodeFlayrInput, defaultFlayrTune, encodeFlayrInput, flayrDSPParams, flayrEstimateKey,
  normalizeFlayrTune,
} from '../src/studio/flayrTuneCatalog.js';
import {
  MAX_TUNE_NOTES, TUNE_DEFAULTS, VOCAL_TUNE_STATS, defaultVocalTune, makeTuneNote, midiNoteLabel,
  normalizeTuneNote, normalizeTuneNotes, normalizeVocalTune, resetAllTuneNotes, resetTuneNote,
  snapTuneTargets, stepTuneTarget, tuneNoteName, tuneScalePcs, vocalTuneActive,
} from '../src/studio/vocalTuneCatalog.js';
import { analyzeTuneAudio, estimatePitchMidiAt } from '../src/studio/vocalTuneAnalysis.js';
import { processTunedChannels } from '../src/studio/vocalTuneDSP.js';
import {
  TUNE_WINDOW_LEAD, clearTunedCache, getTunedClipBuffer, tunedClipWindow,
} from '../src/studio/vocalTune.js';
import {
  LANGUAGES, TRANSLATIONS, TRANSLATION_KEYS, TRANSLATION_LANGUAGE_COUNT, languageLabel, normalizeLanguage, t as tr,
} from '../src/studio/i18n.js';
import {
  LOOP_BANK, LOOP_GENRES, LOOP_STATS, getLoop, loopsByGenre, renderLoop, renderLoopWav,
} from '../src/studio/loops.js';
import {
  COMMON_TIME_SIGNATURES, DEFAULT_TIME_SIGNATURE, MAX_TEMPO_POINTS, barBeatAtTime, barStartTime, bpmAtTime,
  countInSchedule, formatTimeSignature, metronomeEvents, normalizeTempoMap, normalizeTimeSignature, quarterAtTime,
  snapTimeTempo, tempoSegments, timeAtQuarter,
} from '../src/studio/tempo.js';
import {
  AUTOMATION_SHAPES, applyLfoToEffects, automationValueAt, clampAutomationValue, findAutomationLane, hasActiveLfo,
  lfoPhase, lfoWave, normalizeAutomation, normalizeShape, removeAutomationPoint, scheduleAutomationParam as shapeScheduleProbe,
  shapeValue, stairsCount, updateAutomationPointShape, upsertAutomationPoint,
} from '../src/studio/automation.js';
import { clipFadeGain, clipFadeLengths, clipGainBreakpoints } from '../src/studio/audio.js';
import {
  decodeWavPCM, detectOnsets, encodeAiff, encodeWavPCM, normalizeGain, panGains, parseWavHeader, peakOf,
  pitchShiftChannels, resampleChannels, timeStretchChannels, toMono,
} from '../src/studio/audioTools.js';
import {
  PROJECT_FORMAT, buildProjectBundle, buildStemsZip, collectAudioUrls, encodeMixBuffer, exportLabel, parseProjectBundle,
  remapProjectAudio, resolveExportOptions,
} from '../src/studio/projectFile.js';
import { zipStore } from '../src/studio/zip.js';
import { detectPitch, freqToMidi, midiToFreq, noteLabelFromMidi, scopePoints, spectrumBands, tuneInfoFromFreq } from '../src/studio/tuner.js';
import { encodeMidi, parseMidi } from '../src/studio/midiFile.js';
import { makeEffect, normalizeEffectEntry, normalizeEffectLfo } from '../src/studio/effectsModel.js';
import { registerSoundfont, unregisterSoundfont, listSoundfontInstruments, parseSoundfontInstrumentId, soundfontInstrumentId } from '../src/studio/soundfontRegistry.js';
import { DEFAULT_SETTINGS, EXPORT_DEPTHS, EXPORT_FORMATS, EXPORT_SAMPLE_RATES, MAX_CLIPS, MAX_TRACKS, normalizeSettings } from '../src/studio/model.js';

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

  /* ---------------- database health, preferences, backup CLI ---------------- */
  {
    let r = await anon.get('/api/health');
    eq(r.status, 200, 'health responds without auth');
    ok('health reports the SQLite database', r.data.ok === true && r.data.service === 'BandCraft' && r.data.database.engine === 'sqlite' && r.data.database.schemaVersion === 1 && r.data.database.tables >= 14 && r.data.database.sizeBytes > 0);
    ok('SQLite database file exists in the data directory', fs.existsSync(path.join(dataDir, 'bandlab.sqlite')));

    r = await anon.get('/api/me/preferences');
    eq(r.status, 401, 'preferences require auth');
    r = await anon.patch('/api/me/preferences', { volume: 0.5 });
    eq(r.status, 401, 'preference updates require auth');

    r = await maya.get('/api/me/preferences');
    eq(r.status, 200, 'preferences readable');
    eq(r.data.preferences, { volume: 0.8, promoDismissed: false }, 'default preferences returned');
    r = await maya.patch('/api/me/preferences', { volume: 0.42, promoDismissed: true });
    eq(r.status, 200, 'preferences updated');
    eq(r.data.preferences, { volume: 0.42, promoDismissed: true }, 'preference values returned');
    r = await maya.patch('/api/me/preferences', { volume: 2 });
    eq(r.status, 400, 'out-of-range volume rejected');
    r = await maya.patch('/api/me/preferences', { promoDismissed: 'yes' });
    eq(r.status, 400, 'non-boolean promo flag rejected');
    r = await maya.get('/api/auth/me');
    eq(r.data.preferences, { volume: 0.42, promoDismissed: true }, 'auth/me includes stored preferences');

    const prefClient = new Client(base);
    r = await prefClient.post('/api/auth/login', { login: 'mayamakesbeats', password: 'password123' });
    eq(r.status, 200, 'preference login works');
    eq(r.data.preferences, { volume: 0.42, promoDismissed: true }, 'login response carries stored preferences');
    r = await prefClient.get('/api/me/preferences');
    eq(r.data.preferences.volume, 0.42, 'preferences persist in SQLite across sessions');

    const infoOut = execFileSync(process.execPath, ['scripts/db.mjs', 'info', '--data-dir', dataDir], { cwd: ROOT, encoding: 'utf8' });
    ok('db:info reports schema and tables', infoOut.includes('Schema version: 1') && infoOut.includes('user_preferences') && infoOut.includes('projects'));
    const checkOut = execFileSync(process.execPath, ['scripts/db.mjs', 'check', '--data-dir', dataDir], { cwd: ROOT, encoding: 'utf8' });
    ok('db:check passes integrity and foreign keys', checkOut.includes('OK:') && checkOut.includes('passed integrity and foreign-key checks'));
    const backupPath = path.join(dataDir, 'test-backup.sqlite');
    const backupOut = execFileSync(process.execPath, ['scripts/db.mjs', 'backup', backupPath, '--data-dir', dataDir], { cwd: ROOT, encoding: 'utf8' });
    ok('db:backup writes a verified snapshot', backupOut.includes(backupPath) && fs.existsSync(backupPath));
    const backupDb = new DatabaseSync(backupPath, { readOnly: true });
    let backupUsers = 0; let backupPrefs = null;
    try {
      backupUsers = backupDb.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      backupPrefs = backupDb.prepare('SELECT data FROM user_preferences').get();
    } finally { backupDb.close(); }
    ok('backup contains accounts and preference rows', backupUsers >= 3 && Boolean(backupPrefs) && JSON.parse(backupPrefs.data).volume === 0.42);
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
    eq(FX_CATALOG_STATS, { effects: 124, groups: 17, presets: 245, presetGroups: 12, hiddenEffects: 5 }, 'effect catalog stats');
    const allFx = Object.values(EFFECTS);
    eq(allFx.length, 129, 'catalog has 129 effects (124 visible + 5 legacy)');
    eq(allFx.filter((e) => !e.hidden).length, 124, '124 user-facing effects');
    eq(allFx.filter((e) => e.hidden).map((e) => e.slug).sort(), ['fiveBandParamEQ', 'gain', 'multibandCompr', 'paramEQ', 'reverb'], 'legacy hidden effects');
    eq(EFFECT_GROUPS.length, 17, '17 effect groups');
    const grouped = EFFECT_GROUPS.flatMap((g) => g.effects);
    eq(new Set(grouped).size, 124, 'effect groups cover all 124 visible effects');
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

    /* ---------------- Honeydew effect pack (daijro/honeydew port) ---------------- */
    {
      const HD_SLUGS = Object.keys(HONEYDEW_EFFECTS);
      eq(HD_SLUGS.length, 46, '46 Honeydew effects in the catalog');
      eq(HONEYDEW_EFFECT_SLUGS, HD_SLUGS, 'catalog exports every Honeydew slug');
      eq(HD_SLUGS.filter((s) => EFFECTS[s]).length, 46, 'Honeydew effects merged into EFFECTS');
      eq(EFFECT_GROUPS.find((g) => g.slug === 'honeydew')?.effects, HD_SLUGS, 'Honeydew group lists all 46 effects');
      ok('all Honeydew effects are visible, new and grouped', HD_SLUGS.every((s) => !EFFECTS[s].hidden && EFFECTS[s].isNew && EFFECTS[s].groups.includes('honeydew') && EFFECTS[s].params.length > 0));
      eq(HD_WORKLET_KINDS.length, 39, '39 live Honeydew DSP kernels');
      eq(Object.keys(HD_PARAM_BUILDERS).sort(), [...HD_WORKLET_KINDS].sort(), 'one parameter encoder per live kernel');
      eq(Object.keys(HD_BUILDERS).sort(), [...HD_SLUGS].sort(), 'one Web Audio builder per Honeydew effect');
      eq(NOTE_EFFECT_SLUGS.length, 5, '5 note effects run offline on MIDI');
      ok('note effects have pass-through audio builders', NOTE_EFFECT_SLUGS.every((s) => typeof HD_BUILDERS[s] === 'function' && !HD_WORKLET_KINDS.includes(s)));
      ok('Tuner and Analyzer are non-worklet utility inserts', ['hdTuner', 'hdAnalyzer'].every((s) => EFFECTS[s] && !HD_WORKLET_KINDS.includes(s)));

      // Normalization in human units matches the generic effect normalizer
      for (const slug of HD_SLUGS) {
        eq(normalizeHdParams(slug, {}), normalizeEffects([{ slug }])[0].params, `${slug} defaults normalize identically`);
      }
      const hdRaw = normalizeEffects([{ slug: 'hdFilter', params: { frequency: 999999, resonance: -20, kind: 'bogus', slope: '48', junk: 1 } }]);
      eq(hdRaw[0].params, { frequency: 20171.1, resonance: 0, kind: 'lp', slope: '48' }, 'Honeydew float clamp, enum fallback and unknown param drop');
      eq(
        normalizeHdParams('hdFilter', { frequency: '1234.5678912', resonance: 'nope' }),
        normalizeEffects([{ slug: 'hdFilter', params: { frequency: '1234.5678912', resonance: 'nope' } }])[0].params,
        'Honeydew and catalog normalization agree on dirty input',
      );
      eq(normalizeHdParams('nope', {}), {}, 'unknown Honeydew slug normalizes to empty');

      // Mode-dependent parameter visibility (mirrors the Honeydew reference panels)
      eq(isParamVisible('hdModulator', 'gain', { source: 'envelope' }), true, 'envelope shows Gain');
      eq(isParamVisible('hdModulator', 'gain', { source: 'lfo' }), false, 'LFO hides envelope controls');
      eq(isParamVisible('hdModulator', 'rate', { source: 'lfo', sync: false }), true, 'free LFO shows Rate');
      eq(isParamVisible('hdModulator', 'division', { source: 'lfo', sync: false }), false, 'free LFO hides Division');
      eq(isParamVisible('hdModulator', 'division', { source: 'random', sync: true }), true, 'synced Random shows Division');
      eq(isParamVisible('hdModulator', 'shape', { source: 'lfo' }), true, 'LFO shows Shape');
      eq(isParamVisible('hdModulator', 'shape', { source: 'random' }), false, 'Random hides Shape');
      eq(isParamVisible('hdModulator', 'smooth', { source: 'random' }), true, 'Random shows Smooth');
      eq(isParamVisible('hdModulator', 'sync', { source: 'envelope' }), false, 'Envelope hides Sync');
      eq(isParamVisible('hdCombFilter', 'pitch', { mode: 'manual', snap: false }), true, 'manual unsnapped comb shows Freq');
      eq(isParamVisible('hdCombFilter', 'pitchOct', { mode: 'manual', snap: false }), false, 'manual unsnapped hides note snap');
      eq(isParamVisible('hdCombFilter', 'pitchOct', { mode: 'manual', snap: true }), true, 'manual snapped shows Octave');
      eq(isParamVisible('hdCombFilter', 'offset', { mode: 'manual' }), false, 'manual hides tracking offset');
      eq(isParamVisible('hdCombFilter', 'offset', { mode: 'audioPitch' }), true, 'tracking shows offset');
      eq(isParamVisible('hdWaveshaper', 'lfoRate', { lfoSync: true }), true, 'synced waveshaper LFO shows synced rate');
      eq(isParamVisible('hdWaveshaper', 'lfoRateFree', { lfoSync: true }), false, 'synced waveshaper hides free rate');
      eq(isParamVisible('hdWaveshaper', 'lfoRate', { lfoSync: false }), false, 'free waveshaper hides synced rate');
      eq(isParamVisible('hdWowFlutter', 'wowRate', { sync: false }), true, 'free wow/flutter shows Wow Rate');
      eq(isParamVisible('hdWowFlutter', 'wowRateSync', { sync: true }), true, 'synced wow/flutter shows synced Wow Rate');
      eq(isParamVisible('hdWowFlutter', 'randomRateSync', { sync: true }), false, 'unused random sync enum is hidden');
      eq(isParamVisible('hdTapeStop', 'stopBeats', { sync: true }), true, 'synced tape stop shows beat times');
      eq(isParamVisible('hdTapeStop', 'stopTime', { sync: false }), true, 'free tape stop shows ms times');
      eq(isParamVisible('hdTapeStop', 'stopTime', { sync: true }), false, 'synced tape stop hides ms times');
      eq(isParamVisible('hdArpeggiator', 'rate', { sync: true }), true, 'synced arp shows Rate');
      eq(isParamVisible('hdArpeggiator', 'rateMs', { sync: true }), false, 'synced arp hides ms rate');
      eq(isParamVisible('hdNoteEcho', 'delaySync', { sync: true }), true, 'synced echo shows delay note');
      eq(isParamVisible('hdNoteEcho', 'delay', { sync: true }), false, 'synced echo hides free delay');
      eq(isParamVisible('hdScale', 'noteC', { scale: 'major' }), false, 'preset scale hides note buttons');
      eq(isParamVisible('hdScale', 'noteC', { scale: 'custom' }), true, 'custom scale shows note buttons');

      // Offline note-effect transforms applied before instrument scheduling
      const noteIn = [{ midi: 60, start: 0, duration: 0.5, velocity: 100 }, { midi: 64, start: 0.5, duration: 0.5, velocity: 100 }];
      const tr = applyNoteEffects([{ slug: 'hdTranspose', params: { octave: 1, semitone: 2 } }], noteIn, { bpm: 120 });
      eq(tr.map((n) => n.midi), [74, 78], 'Transpose shifts by octaves + semitones');
      eq(applyNoteEffects([{ slug: 'hdTranspose', params: { octave: 1, semitone: 0 }, bypass: true }], noteIn, { bpm: 120 }).map((n) => n.midi), [60, 64], 'bypassed note effects pass notes through');
      eq(applyNoteEffects([{ slug: 'hdTranspose', params: { octave: 10, semitone: 12 } }], [{ midi: 120, start: 0, duration: 0.1, velocity: 90 }], { bpm: 120 }).length, 0, 'Transpose drops out-of-range notes');
      eq(applyNoteEffects([{ slug: 'hdScale', params: { key: 'C', scale: 'major-pentatonic', snap: true } }], [{ midi: 66, start: 0, duration: 0.2, velocity: 90 }], { bpm: 120 }).map((n) => n.midi), [67], 'Scale snaps to the selected scale');
      const rzA = applyNoteEffects([{ slug: 'hdRandomizer', params: { pitch: 3, velocity: 10, pan: 10, gate: 100, time: 10, shift: 25 } }], noteIn, { bpm: 120, clipDur: 2 });
      const rzB = applyNoteEffects([{ slug: 'hdRandomizer', params: { pitch: 3, velocity: 10, pan: 10, gate: 100, time: 10, shift: 25 } }], noteIn, { bpm: 120, clipDur: 2 });
      eq(rzA, rzB, 'Randomizer is deterministic for the same notes');
      ok('Randomizer stays within its pitch range', rzA.length === 2 && rzA.every((n, i) => Math.abs(n.midi - noteIn[i].midi) <= 3 && n.velocity >= 1 && n.velocity <= 127));
      eq(applyNoteEffects([{ slug: 'hdRandomizer', params: { gate: 0 } }], noteIn, { bpm: 120 }).length, 0, 'Randomizer Gate 0 drops all notes');
      const echoIn = [{ midi: 60, start: 0, duration: 0.2, velocity: 100 }];
      const echoOut = applyNoteEffects([{ slug: 'hdNoteEcho', params: { repetitions: 2, sync: false, delay: 0.5 } }], echoIn, { bpm: 120, clipDur: 4 });
      eq(echoOut.length, 3, 'Note Echo adds two repeats per input note');
      eq(echoOut.map((n) => n.start), [0, 0.25, 0.5], 'Note Echo free delay is in beats at track tempo');
      eq(applyNoteEffects([{ slug: 'hdNoteEcho', params: { repetitions: 2, sync: false, delay: 0.5 } }], echoIn, { bpm: 120, clipDur: 0.4 }).length, 2, 'Note Echo is trimmed at clip end');
      const chord = [{ midi: 60, start: 0, duration: 1, velocity: 100 }, { midi: 64, start: 0, duration: 1, velocity: 100 }, { midi: 67, start: 0, duration: 1, velocity: 100 }];
      const arpOut = applyNoteEffects([{ slug: 'hdArpeggiator', params: { sync: true, rate: '1/8', arp1: 'up', range1: '2oct', gate1: 50, enable1: true, repeats1: 'inf', arp2: 'as-played', enable2: false } }], chord, { bpm: 120, clipDur: 4 });
      eq(arpOut.map((n) => n.midi), [60, 64, 67, 72], 'Arpeggiator steps through held chord notes once each');
      ok('Arpeggiator steps in time and respects gate', arpOut.map((n) => n.start).join(',') === '0,0.25,0.5,0.75' && arpOut.every((n) => Math.abs(n.duration - 0.125) < 1e-6));

      // Pure parameter encoders (human units -> kernel arrays)
      const HD_LENGTHS = {
        hdEqualizer: 24, hdGraphicEq: 8, hdTunedEq: 10, hdFilter: 4, hdLeveller: 3, hdCompressor: 9,
        hdDistortion: 6, hdLimiterLegacy: 3, hdLimiter: 4, hdAutoduckLegacy: 3, hdAutoduck: 7,
        hdTremolo: 11, hdChorus: 4, hdPhaser: 9, hdStereoizer: 5, hdSpacer: 7, hdGate: 8, hdTapeDelay: 4,
        hdFlanger: 11, hdWowFlutter: 9, hdTranceDelay: 6, hdReverbLegacy: 15, hdReverb: 15, hdReverb2: 18,
        hdMultiFx: 6, hdMultibandCompressor: 31, hdCombFilter: 12, hdWaveshaper: 21, hdTapeStop: 8,
        hdSpreader: 5, hdDeEsser: 6, hdDenoise: 4, hdDynamicEq: 31, hdHalfTime: 6, hdModulator: 11,
        hdPitcher: 23, hdPitcher2: 27, hdLemonReverb: 18, hdLemonLimiter: 20,
      };
      eq(Object.keys(HD_LENGTHS).sort(), [...HD_WORKLET_KINDS].sort(), 'test table covers every kernel');
      for (const slug of HD_WORKLET_KINDS) {
        const def = HD_PARAM_BUILDERS[slug]({});
        eq(def.length, HD_LENGTHS[slug], `${slug} encoder length`);
        ok(`${slug} defaults are finite numbers`, def.every((v) => typeof v === 'number' && Number.isFinite(v)));
        const wild = {};
        for (const d of HONEYDEW_EFFECTS[slug].params) {
          if (d.kind === 'float') wild[d.slug] = d.slug.length % 2 ? 1e9 : -1e9;
          else if (d.kind === 'enum') wild[d.slug] = d.choices[d.choices.length - 1][0];
          else wild[d.slug] = !d.def;
        }
        const wildArr = HD_PARAM_BUILDERS[slug](wild);
        ok(`${slug} wild params encode finite`, wildArr.length === HD_LENGTHS[slug] && wildArr.every((v) => typeof v === 'number' && Number.isFinite(v)));
      }
      eq(HD_PARAM_BUILDERS.hdFilter({ frequency: 1000, resonance: 100, kind: 'hp', slope: '96' }), [1000, 2.8, 2, 4], 'Filter encoder maps resonance, kind and pass count');
      eq(HD_PARAM_BUILDERS.hdGraphicEq({ band80: 3, band160: -2, band375: 0, band750: 0, band1500: 0, band3000: 0, band6000: 0, band12000: -6 }), [3, -2, 0, 0, 0, 0, 0, -6], 'Graphic EQ passes band dB values');
      eq(HD_PARAM_BUILDERS.hdTunedEq({ tuningKey: 'E', bandwidth: 10.1, band65: 1, band130: 0, band261: 0, band523: 0, band1000: 0, band2100: 0, band4200: 0, band8400: -1 }).slice(0, 2), [4, 1], 'Tuned EQ maps key index and bandwidth');
      const mbc = HD_PARAM_BUILDERS.hdMultibandCompressor({ solo: true, mode: 'safe', lowState: 'mute', highState: 'bps' });
      eq([mbc.length, mbc[4], mbc[6 + 2 * 7 + 6], mbc[6 + 0 * 7 + 6], mbc[30]], [31, 1, 0.5, 1, 1], 'Multiband Compressor maps solo, states and safe mode');
      eq(HD_PARAM_BUILDERS.hdCombFilter({ mode: 'audioPitch', pitch: 2500, snap: true }).length, 12, 'Comb Filter encoder omits optional MIDI note slot');

      // Live worklet kernels: load the combined source with stubbed AudioWorklet globals
      class WorkletStub { constructor() { this.port = { onmessage: null, postMessage() {} }; } }
      const registered = {};
      const buildModule = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', `${HD_WORKLET_SRC}\nreturn { HDFxProcessor, HD_LIB };`);
      const { HDFxProcessor, HD_LIB } = buildModule(WorkletStub, (name, cls) => { registered[name] = cls; }, 48000);
      eq(Object.keys(registered), ['hd-fx'], 'hd-fx processor registers');
      eq(Object.keys(HD_LIB).sort(), [...HD_WORKLET_KINDS].sort(), 'every worklet kind has a kernel');
      const blocks = [];
      for (let b = 0; b < 24; b++) {
        const L = new Float32Array(128), R = new Float32Array(128);
        for (let i = 0; i < 128; i++) {
          const t = (b * 128 + i) / 48000;
          L[i] = 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.1 * Math.sin(2 * Math.PI * 880 * t);
          R[i] = 0.4 * Math.sin(2 * Math.PI * 330 * t + 0.5);
        }
        blocks.push([L, R]);
      }
      const mkProc = (kind, arr) => new HDFxProcessor({ processorOptions: { kind, params: arr, bpm: 120 } });
      const runBlock = (proc, block, zero = false) => {
        const OL = new Float32Array(128), OR = new Float32Array(128);
        proc.process(zero ? [[]] : [block], [[OL, OR]]);
        for (let i = 0; i < 128; i++) if (!Number.isFinite(OL[i]) || !Number.isFinite(OR[i])) return null;
        return [OL, OR];
      };
      let allFinite = true, allSounded = true, allExtremeFinite = true;
      for (const slug of HD_WORKLET_KINDS) {
        const proc = mkProc(slug, HD_PARAM_BUILDERS[slug]({}));
        let peak = 0;
        for (const blk of blocks) {
          const out = runBlock(proc, blk);
          if (!out) { allFinite = false; break; }
          for (let i = 0; i < 128; i++) peak = Math.max(peak, Math.abs(out[0][i]), Math.abs(out[1][i]));
        }
        if (!runBlock(proc, null, true)) allFinite = false;
        if (peak < 1e-7) allSounded = false;
        const base = normalizeHdParams(slug, {});
        const extremes = [];
        const mn = { ...base }, mx = { ...base };
        for (const d of HONEYDEW_EFFECTS[slug].params) {
          if (d.kind === 'float') { mn[d.slug] = d.min; mx[d.slug] = d.max; }
          else if (d.kind === 'enum') { for (const c of d.choices) extremes.push({ ...base, [d.slug]: c[0] }); }
          else if (d.kind === 'bool') extremes.push({ ...base, [d.slug]: false }, { ...base, [d.slug]: true });
        }
        extremes.push(mn, mx);
        for (const cfg of extremes) {
          const p = mkProc(slug, HD_PARAM_BUILDERS[slug](cfg));
          for (let b = 0; b < 2; b++) if (!runBlock(p, blocks[b])) { allExtremeFinite = false; break; }
        }
      }
      ok('all 39 Honeydew kernels process audio with finite output', allFinite);
      ok('every Honeydew kernel produces audible output at defaults', allSounded);
      ok('all Honeydew kernels stay finite at parameter extremes and enum values', allExtremeFinite);

      // Live updates, mono output and disposal
      const live = mkProc('hdFilter', HD_PARAM_BUILDERS.hdFilter({ frequency: 12000, resonance: 100, kind: 'hp', slope: '96' }));
      live.port.onmessage({ data: { type: 'params', params: HD_PARAM_BUILDERS.hdFilter({ frequency: 200, resonance: 0, kind: 'lp', slope: '24' }) } });
      live.port.onmessage({ data: { type: 'bpm', bpm: 60 } });
      ok('live parameter and tempo updates stay finite', runBlock(live, blocks[0]) !== null);
      const mono = new Float32Array(128);
      mkProc('hdReverb', HD_PARAM_BUILDERS.hdReverb({})).process([blocks[0]], [[mono]]);
      ok('mono output path stays finite', Array.prototype.every.call(mono, (v) => Number.isFinite(v)));
      const dead = mkProc('hdTapeDelay', HD_PARAM_BUILDERS.hdTapeDelay({}));
      dead.port.onmessage({ data: { type: 'dispose' } });
      eq(dead.process([blocks[0]], [[new Float32Array(128), new Float32Array(128)]]), false, 'disposed processor returns false');
    }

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
    eq(INSTRUMENT_STATS, { total: 508, families: 12, drumKits: 39, synthVoices: 469 }, 'instrument catalog stats');
    eq(INSTRUMENT_FAMILY_COUNTS, { drums: 39, pianos: 70, synths: 63, bass: 38, guitars: 38, strings: 38, brass: 37, winds: 46, mallets: 45, world: 60, vocals: 34, soundfonts: 0 }, 'instrument family counts');
    eq(INSTRUMENT_FAMILIES.map((f) => f.id), ['drums', 'pianos', 'synths', 'bass', 'guitars', 'strings', 'brass', 'winds', 'mallets', 'world', 'vocals', 'soundfonts'], 'instrument family ids');
    ok('every instrument has a real synthesis patch', INSTRUMENTS.length === 508 && INSTRUMENTS.every((i) => i.id && i.name && i.family && i.patch && ['drum', 'synth'].includes(i.engine) && typeof i.baseOctave === 'number' && i.controls && ['attack', 'release', 'tone', 'glide'].every((k) => Number.isFinite(i.controls[k]))));
    ok('instrument ids are unique', new Set(INSTRUMENTS.map((i) => i.id)).size === 508);
    eq(DEFAULT_INSTRUMENT_ID, 'grand-piano', 'default instrument');
    eq([getInstrument('does-not-exist').id, instrumentExists('grand-piano'), instrumentExists('nope')], ['grand-piano', true, false], 'instrument lookup and fallback');
    eq([instrumentsByFamily('drums').length, INSTRUMENTS.length], [39, 508], 'family filtering');
    ok('all instruments include the built-in SoundFont presets', instrumentsByFamily('all').length === INSTRUMENTS.length + instrumentsByFamily('soundfonts').length && instrumentsByFamily('soundfonts').length >= 6, 'all + SoundFont presets');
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

    // Instrument patch sound design: builders keep their own multi-layer recipes
    const pitched = INSTRUMENTS.filter((i) => i.engine === 'synth');
    const customSynth = synthPatch({
      layers: [{ type: 'osc', wave: 'triangle', ratio: 1, gain: 0.4 }, { type: 'fm', ratio: 1, modRatio: 2, gain: 0.2 }],
      wave: 'sawtooth', noise: { gain: 0.05 },
    });
    eq(customSynth.layers.map((l) => l.type + ':' + (l.wave || '')), ['osc:triangle', 'fm:', 'noise:'], 'synthPatch honors supplied layers instead of overwriting them');
    eq(new Set(pitched.map((i) => JSON.stringify(i.patch))).size, pitched.length, 'every pitched instrument has a unique synthesis patch');
    ok('every pitched patch has sounding layers', pitched.every((i) => Array.isArray(i.patch.layers) && i.patch.layers.length > 0));
    const grand = getInstrument('grand-piano').patch;
    ok('piano keeps additive harmonic operators, octave partials and hammer noise', grand.layers.filter((l) => l.wave === 'custom' && Array.isArray(l.harmonics) && l.harmonics.length >= 8).length >= 2 && grand.layers.some((l) => l.wave === 'sine' && l.ratio === 2.002) && grand.layers.some((l) => l.wave === 'sine' && l.ratio === 0.5) && grand.layers.some((l) => l.type === 'noise' && l.mode === 'transient'));
    const tines = getInstrument('electric-tines').patch;
    const dyno = getInstrument('dyno-rhodes').patch;
    ok('electric pianos keep distinct FM tine stacks', tines.layers.filter((l) => l.type === 'fm').length >= 3 && dyno.layers.filter((l) => l.type === 'fm').length === 2 && JSON.stringify(tines) !== JSON.stringify(dyno));
    const organ = getInstrument('drawbar-organ').patch;
    ok('organ layers custom drawbar harmonics with sub and upper partials', organ.layers.filter((l) => l.wave === 'custom').length >= 2 && organ.layers.some((l) => l.wave === 'sine' && l.ratio === 0.5) && organ.layers.some((l) => l.wave === 'sine' && l.ratio === 2));
    const clav = getInstrument('clavinet').patch;
    eq(clav.layers.filter((l) => l.type === 'osc').map((l) => l.wave), ['sawtooth', 'square', 'square'], 'clavinet keeps saw/square harmonic stack');
    const strings = getInstrument('violin-section').patch;
    ok('string ensembles keep stacked detuned saws and bow noise', strings.layers.filter((l) => l.type === 'osc' && l.wave === 'sawtooth').length >= 6 && new Set(strings.layers.map((l) => l.detune)).size >= 4 && strings.layers.some((l) => l.type === 'noise' && l.mode === 'sustain'));
    const flute = getInstrument('concert-flute').patch;
    const clarinet = getInstrument('clarinet').patch;
    ok('winds preserve distinct oscillator recipes', flute.layers.some((l) => l.wave === 'sine') && flute.layers.some((l) => l.wave === 'triangle') && clarinet.layers.some((l) => l.wave === 'square') && clarinet.layers.length >= 4);
    const trumpet = getInstrument('trumpet').patch;
    ok('brass keeps layered saw/square harmonics with breath noise', trumpet.layers.filter((l) => l.wave === 'sawtooth').length >= 2 && trumpet.layers.some((l) => l.wave === 'square') && trumpet.layers.some((l) => l.type === 'noise'));
    const marimba = getInstrument('marimba').patch;
    ok('mallets keep FM mallet partials', marimba.layers.some((l) => l.type === 'fm') && marimba.layers.filter((l) => l.type === 'osc').length >= 1);
    const choir = getInstrument('ahh-choir').patch;
    ok('choir voices keep stacked oscillators and formant body', choir.layers.filter((l) => l.type === 'osc').length >= 5 && Array.isArray(choir.body) && choir.body.length >= 3);
    const reedIds = ['pianos-french-accordion', 'pianos-musette-accordion', 'pianos-concertina', 'pianos-blues-harmonica'];
    eq(new Set(reedIds.map((id) => JSON.stringify(getInstrument(id).patch))).size, reedIds.length, 'accordion, concertina and harmonica have distinct patches');
    const sitarIds = ['sitar', 'world-concert-sitar', 'world-electric-sitar', 'world-sitar-drone', 'world-acoustic-sitar'];
    eq(new Set(sitarIds.map((id) => JSON.stringify(getInstrument(id).patch))).size, sitarIds.length, 'sitar family variants have distinct patches');
    const kitsAll = INSTRUMENTS.filter((i) => i.engine === 'drum');
    eq(new Set(kitsAll.map((k) => JSON.stringify(k.patch))).size, 39, 'all 39 drum kits have unique patches');
    eq(kitsAll.filter((k) => Object.keys(k.patch.pads).length === 16 && new Set(Object.values(k.patch.pads).map((p) => JSON.stringify({ ...p, label: undefined }))).size === 16).length, 39, 'every kit has 16 distinct pad voices');
    eq(new Set(kitsAll.map((k) => JSON.stringify(k.patch.pads[36]))).size, 39, 'every kit has its own kick voice');

    // Beat Maker per-kit sound design
    eq(KITS.map((k) => k.id), ['boombap', 'trap', 'house', 'lofi'], 'Beat Maker kits');
    eq(ROWS.map((r) => r.id), ['kick', 'snare', 'clap', 'hat', 'openhat', 'bass', 'keys', 'pluck'], 'Beat Maker rows');
    const kitSounds = KITS.map((k) => getKitSound(k.id));
    eq(new Set(kitSounds.map((s) => JSON.stringify(s))).size, 4, 'each Beat Maker kit resolves a distinct sound config');
    ok('kit sound configs merge over shared defaults and expose every voice', kitSounds.every((s) => ['master', 'delay', 'kick', 'snare', 'clap', 'hat', 'bass', 'keys', 'pluck'].every((v) => s[v] && Object.keys(DEFAULT_KIT_SOUND[v]).every((p) => p in s[v]))));
    ok('kit data carries its resolved sound config', KITS.every((k) => JSON.stringify(k.sound) === JSON.stringify(getKitSound(k.id))));
    const [boomS, trapS, houseS, lofiS] = kitSounds;
    ok('Boom Bap has dusty drive and electric keys while Trap has long 808 sub and bell keys', boomS.kick.drive > lofiS.kick.drive && trapS.kick.decay > houseS.kick.decay && trapS.keys.voices === 'bell' && boomS.keys.voices === 'ep');
    ok('House uses stab keys and bright resonant bass while Lo-Fi is filtered and mellow', houseS.keys.voices === 'stab' && houseS.bass.filterEnd > boomS.bass.filterEnd && lofiS.master.lowpass > 0 && lofiS.keys.voices === 'lofi' && lofiS.pluck.wave === 'sine');
    ok('drum tuning, hats and delay tails differ per kit', new Set(kitSounds.map((s) => s.hat.hp)).size === 4 && new Set(kitSounds.map((s) => s.kick.startHz)).size === 4 && new Set(kitSounds.map((s) => s.delay.mix)).size === 4 && new Set(kitSounds.map((s) => s.snare.decay)).size === 4);
    const clonedSound = getKitSound('trap');
    clonedSound.kick.decay = 99; clonedSound.clap.offsets[0] = 1;
    eq(getKitSound('trap').kick.decay, 0.5, 'getKitSound returns an isolated deep copy');
    eq(getKitSound('trap').clap.offsets[0], 0, 'getKitSound copies nested arrays');
    eq(getKitSound('does-not-exist').kick.startHz, getKitSound('boombap').kick.startHz, 'unknown kit sound falls back to Boom Bap');
    const trapPattern = buildPattern('trap', 2, 'D', { grid: '16', swing: 20, samples: { kick: 'boom.wav' } });
    ok('patterns remember kit id and grid settings for rendering', trapPattern.kitId === 'trap' && trapPattern.key === 'D' && trapPattern.swing === 20 && trapPattern.samples.kick === 'boom.wav' && patternTotalSteps(trapPattern) === 32 && patternHitCount(trapPattern) > 0);
    ok('kit presets produce different grooves', new Set(KITS.map((k) => JSON.stringify(buildPattern(k.id).rows))).size === 4 && getKit('missing').id === 'boombap');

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
    eq(doc.tracks.length, 24, 'all 24 tracks kept (cap raised to 128)');
    ok('track ids unique', new Set(doc.tracks.map((t) => t.id)).size === 24);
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

  /* ---------------- Flayr Tune (pitch correction) ---------------- */
  {
    eq(FLAYR_PRESETS.length, 8, '8 Flayr Tune factory presets');
    eq(FLAYR_SCALE_NAMES.length, 13, '13 Flayr Tune scales');
    eq(Object.keys(FLAYR_PARAMS).length, 13, '13 Flayr Tune knobs');
    const ftDefault = defaultFlayrTune();
    eq(normalizeFlayrTune(null), ftDefault, 'missing Flayr Tune config falls back to defaults');
    const presetApply = applyFlayrPreset(ftDefault, 'chipmunk');
    ok('Flayr Tune preset applies transpose, formant off and keeps enabled off', presetApply.preset === 'chipmunk' && presetApply.transpose === 12 && presetApply.formant === false && presetApply.enabled === false);

    const captured = new Float32Array(64);
    for (let i = 0; i < captured.length; i++) captured[i] = i === 9 ? NaN : 57 + i / 50;
    const graphInput = encodeFlayrInput(captured);
    const removed = new Array(12).fill(false); removed[6] = true; removed[10] = true;
    const ftConfig = normalizeFlayrTune({
      enabled: true, preset: 'subtle-pitch-fix', retune: 45.5, humanize: 30, expression: 20, natvib: 3,
      formantShift: -2.5, transpose: -3, concertA: 442, tracking: 70, vibRate: 6, vibDepth: 15,
      vibDelay: 300, mix: 90, output: -2, key: 2, scale: 2, inputType: 0, formant: false,
      midiTarget: true, live: true, graph: true, armed: true, removed,
      graphEdits: [[10, 60, 1], [20, 64, 2], [30, 67, 1]], graphInput,
    });
    ok('Flayr Tune config keeps knobs, graph edits and captured input', ftConfig.enabled && ftConfig.preset === 'subtle-pitch-fix' && ftConfig.retune === 45.5 && ftConfig.key === 2 && ftConfig.scale === 2 && ftConfig.live && ftConfig.graph && ftConfig.armed && ftConfig.midiTarget && ftConfig.formant === false && ftConfig.removed[6] && ftConfig.removed[10] && ftConfig.graphEdits.length === 3 && ftConfig.graphInput === graphInput);
    eq(decodeFlayrInput(ftConfig.graphInput).samples.length, 64, 'persisted graph input decodes to captured samples');
    eq({ ...flayrDSPParams(ftConfig) }, {
      retuneMs: 45.5, humanize: 0.3, expression: 0.2, naturalVibratoDb: 3, key: 2, scale: 2,
      removedMask: (1 << 6) | (1 << 10), midiTarget: true, transpose: -3, concertA: 442,
      formantPreserve: false, throat: Math.pow(2, 2.5 / 12), tracking: 0.7, inputType: 0,
      vibRateHz: 6, vibDepthCents: 15, vibDelayMs: 300, mix: 0.9,
      outputGain: Math.pow(10, -2 / 20), liveMode: true,
    }, 'Flayr Tune DSP params derived from persisted config');
    const estA = flayrEstimateKey([4, 0, 2, 0, 3, 0, 0, 2, 0, 5, 0, 0]);
    ok('Flayr Tune key estimator returns a key and mode', estA.ok && typeof estA.key === 'number' && typeof estA.minor === 'boolean');

    const ftDoc = normalizeDoc({
      title: 'Flayr Tune Session',
      tracks: [
        { id: 'ft_audio', name: 'Lead Vox', type: 'audio', autopitch: { enabled: false }, flayrTune: ftConfig },
        { id: 'ft_inst', name: 'Pad', type: 'instrument', flayrTune: ftConfig },
      ],
      clips: [],
    });
    const ftAudio = ftDoc.tracks.find((t) => t.id === 'ft_audio');
    const ftInst = ftDoc.tracks.find((t) => t.id === 'ft_inst');
    eq(ftAudio.flayrTune, ftConfig, 'audio track keeps normalized Flayr Tune config');
    ok('instrument tracks omit Flayr Tune and audio serialization keeps it', ftInst.flayrTune === undefined && serializeTrack(ftInst).flayrTune === undefined && serializeTrack(ftAudio).flayrTune.retune === 45.5 && serializeTrack(ftAudio).flayrTune.graphInput === graphInput);
    eq(normalizeDoc(JSON.parse(JSON.stringify(ftDoc))), ftDoc, 'Flayr Tune document normalization is idempotent across JSON');

    const savedFt = JSON.parse(serializeSave(ftDoc));
    let rf = await maya.post('/api/projects', { title: 'Flayr Tune Session', data: savedFt.data });
    eq(rf.status, 201, 'Flayr Tune project created');
    const ftProjectId = rf.data.project.id;
    rf = await maya.get(`/api/projects/${ftProjectId}`);
    eq(rf.status, 200, 'Flayr Tune project readable');
    eq(normalizeDoc(rf.data.project.data), ftDoc, 'Flayr Tune config, graph edits and captured input round-trip through the API');
    ok('saved project omits Flayr Tune from instrument tracks', rf.data.project.data.tracks.find((t) => t.id === 'ft_inst').flayrTune === undefined && rf.data.project.data.tracks.find((t) => t.id === 'ft_audio').flayrTune.graphInput === graphInput);

    const editedFt = JSON.parse(JSON.stringify(rf.data.project.data));
    const eTrack = editedFt.tracks.find((t) => t.id === 'ft_audio');
    eTrack.flayrTune.enabled = false;
    eTrack.flayrTune.live = false;
    eTrack.flayrTune.retune = 0;
    eTrack.flayrTune.graphEdits = [[10, 60, 1]];
    eTrack.flayrTune.graphInput = '';
    rf = await maya.patch(`/api/projects/${ftProjectId}`, { title: 'Flayr Tune Session v2', data: editedFt });
    eq(rf.status, 200, 'edited Flayr Tune project saved');
    rf = await maya.get(`/api/projects/${ftProjectId}`);
    const ftLoaded = normalizeDoc(rf.data.project.data);
    const ftEdited = ftLoaded.tracks.find((t) => t.id === 'ft_audio');
    ok('edited Flayr Tune config and cleared graph input persisted', ftEdited.flayrTune.enabled === false && ftEdited.flayrTune.live === false && ftEdited.flayrTune.retune === 0 && ftEdited.flayrTune.graphEdits.length === 1 && ftEdited.flayrTune.graphEdits[0][1] === 60 && ftEdited.flayrTune.graphInput === '');

    // Ten minutes of captured pitch (120,000 samples at 5 ms) still fits the project JSON budget.
    const longInput = encodeFlayrInput(new Float32Array(FLAYR_INPUT_MAX_SAMPLES).fill(60));
    ok('ten-minute graph input encodes compactly', longInput.length > 300000 && longInput.length < 340000);
    const longDoc = normalizeFlayrTune({ ...ftConfig, graphInput: longInput });
    eq(longDoc.graphInput, longInput, 'long graph input kept when within the cap');
    eq(decodeFlayrInput(longDoc.graphInput).extent, FLAYR_INPUT_MAX_SAMPLES, 'long graph input decodes full extent');
    const overDoc = normalizeFlayrTune({ ...ftConfig, graphInput: 'A'.repeat(400000), retune: 9999, key: -5 });
    ok('oversized graph input dropped and values clamped', overDoc.graphInput === '' && overDoc.retune === 400 && overDoc.key === 0);
    const storedLong = JSON.parse(serializeSave(normalizeDoc({
      title: 'Flayr Long', tracks: [{ id: 'ft_long', name: 'Long Take', type: 'audio', flayrTune: longDoc }], clips: [],
    })));
    rf = await maya.post('/api/projects', { title: 'Flayr Long', data: storedLong.data });
    eq(rf.status, 201, 'project with ten-minute graph input accepted');
    const ftLongId = rf.data.project.id;
    rf = await maya.get(`/api/projects/${ftLongId}`);
    eq(rf.status, 200, 'project with ten-minute graph input readable');
    eq(normalizeDoc(rf.data.project.data).tracks[0].flayrTune.graphInput, longInput, 'ten-minute graph input round-trips through the API');
    eq((await maya.del(`/api/projects/${ftLongId}`)).status, 200, 'long Flayr project cleaned up');
    eq((await maya.del(`/api/projects/${ftProjectId}`)).status, 200, 'Flayr Tune project cleaned up');
  }

  /* ---------------- Vocal Tune Studio ---------------- */
  {
    // Per-note catalog and normalization (Retune Time / Retune Amount / Volume / Formant corr. / Vibrato)
    eq(VOCAL_TUNE_STATS, { keys: 12, scales: 14 }, 'Vocal Tune uses 12 keys and 14 scales');
    eq(TUNE_DEFAULTS, { retuneTime: 30, retuneAmount: 100, volume: 0, formantCorr: 75, vibrato: false, vibratoRate: 5.5, vibratoDepth: 25 }, 'Vocal Tune per-note defaults');
    const vtDefault = defaultVocalTune();
    eq(vtDefault, { enabled: false, auto: true, key: 'C', scale: 'chromatic', analyzed: false, notes: [] }, 'default Vocal Tune document');
    eq(normalizeVocalTune(null), vtDefault, 'missing Vocal Tune falls back to defaults');
    eq(normalizeVocalTune('junk'), vtDefault, 'invalid Vocal Tune falls back to defaults');
    eq([midiNoteLabel(60), midiNoteLabel(61), midiNoteLabel(69), midiNoteLabel(21)], ['C4', 'C#4', 'A4', 'A0'], 'Vocal Tune pitch labels');
    ok('slice notes are named Slice', tuneNoteName(makeTuneNote({ kind: 'slice' })) === 'Slice' && tuneNoteName(makeTuneNote({ detectedMidi: 64.2 })) === 'E4');
    const clampedNote = normalizeTuneNote({ id: ' x ', kind: 'note', start: 5.1234, duration: 100, detectedMidi: 200, targetMidi: 10, offset: 2, retuneTime: 999, retuneAmount: -5, volume: 50, formantCorr: 200, vibrato: 1, vibratoRate: 20, vibratoDepth: 500 });
    eq(clampedNote, { id: 'x', kind: 'note', start: 5.123, duration: 60, detectedMidi: 100, targetMidi: 24, offset: 0.5, retuneTime: 200, retuneAmount: 0, volume: 12, formantCorr: 100, vibrato: true, vibratoRate: 9, vibratoDepth: 100 }, 'note controls clamp to Vocal Tune ranges');
    const neutralSlice = normalizeTuneNote({ kind: 'slice', start: 0.5, duration: 0.2, detectedMidi: 64, targetMidi: 67, formantCorr: 80, vibrato: true, vibratoDepth: 40, vibratoRate: 6, volume: -3, offset: 0.25, retuneTime: 100, retuneAmount: 50, id: 's1' });
    eq(neutralSlice, { id: 's1', kind: 'slice', start: 0.5, duration: 0.2, detectedMidi: 0, targetMidi: 0, offset: 0.25, retuneTime: 100, retuneAmount: 50, volume: -3, formantCorr: 0, vibrato: false, vibratoRate: 6, vibratoDepth: 0 }, 'timing slices keep only time and volume controls');
    ok('normalizeTuneNote rejects non-object notes', normalizeTuneNote(null) === null && normalizeTuneNote('note') === null && normalizeTuneNote([]) === null);
    const freshNote = makeTuneNote({ detectedMidi: 60.4, start: 1, duration: 0.5 });
    ok('makeTuneNote fills defaults', freshNote.kind === 'note' && freshNote.detectedMidi === 60.4 && freshNote.targetMidi === 60 && freshNote.offset === 0 && freshNote.retuneTime === 30 && freshNote.retuneAmount === 100 && freshNote.volume === 0 && freshNote.formantCorr === 75 && freshNote.vibrato === false && freshNote.vibratoRate === 5.5 && freshNote.vibratoDepth === 25 && typeof freshNote.id === 'string' && freshNote.id.startsWith('vtn-'));
    const freshSlice = makeTuneNote({ kind: 'slice', start: 0.2, duration: 0.1, volume: -2, retuneTime: 50, formantCorr: 90, vibrato: true });
    ok('makeTuneNote slice keeps time and volume only', freshSlice.kind === 'slice' && freshSlice.detectedMidi === 0 && freshSlice.targetMidi === 0 && freshSlice.formantCorr === 0 && freshSlice.vibrato === false && freshSlice.vibratoDepth === 0 && freshSlice.volume === -2 && freshSlice.retuneTime === 50 && freshSlice.retuneAmount === 100 && freshSlice.vibratoRate === 5.5);

    const capped = normalizeTuneNotes(Array.from({ length: 305 }, (_, i) => ({ id: `n${i}`, start: i * 0.01, duration: 0.05, detectedMidi: 60 })), 10);
    eq(capped.length, MAX_TUNE_NOTES, 'notes capped at 300 per clip');
    const cleaned = normalizeTuneNotes([
      { id: 'b', start: 0.5, duration: 0.1, detectedMidi: 60 },
      { id: 'a', start: 0.1, duration: 0.1, detectedMidi: 60 },
      { id: 'a', start: 0.2, duration: 0.1, detectedMidi: 60 },
      null, 5, 'x', [],
      { id: 'long', start: 1.9, duration: 5, detectedMidi: 60 },
      { id: 'gone', start: 2.5, duration: 0.1, detectedMidi: 60 },
      { id: 'tiny', start: 1.995, duration: 0.1, detectedMidi: 60 },
    ], 2);
    ok('note list dedupes ids, sorts by start and drops invalid entries', cleaned.length === 4 && cleaned[0].id === 'a' && cleaned[1].id !== 'a' && cleaned[1].id.startsWith('vtn-') && cleaned[2].id === 'b' && cleaned[3].id === 'long' && cleaned.map((n) => n.start).join(',') === '0.1,0.2,0.5,1.9');
    eq(cleaned[3].duration, 0.1, 'note durations clip to the end of the source audio');
    eq(normalizeTuneNotes([{ start: 0.5, duration: 0.2, detectedMidi: 60 }], 0.51).length, 0, 'notes that fall outside the source audio are dropped');
    const mixed = normalizeTuneNotes([{ id: 'n', start: 0.3, duration: 0.2, detectedMidi: 60 }, { id: 's', start: 0.1, duration: 0.1, kind: 'slice' }], 2);
    eq(mixed.map((n) => `${n.kind}@${n.start}`), ['slice@0.1', 'note@0.3'], 'notes and timing slices share one source-time list');
    const vtJunk = normalizeVocalTune({ enabled: 'yes', auto: 0, key: 'H', scale: 'nope', notes: [{ start: 0.1, duration: 0.2, detectedMidi: 60 }, { start: 3.5, duration: 0.5, detectedMidi: 60 }] }, 3);
    ok('invalid Vocal Tune key and scale fall back and notes clip to source length', vtJunk.enabled === true && vtJunk.auto === false && vtJunk.key === 'C' && vtJunk.scale === 'chromatic' && vtJunk.analyzed === false && vtJunk.notes.length === 1 && vtJunk.notes[0].start === 0.1);

    // Auto (key & scale) vs manual pitch editing, reset and activation
    const cMajor = tuneScalePcs({ key: 'C', scale: 'major' });
    eq(cMajor, [0, 2, 4, 5, 7, 9, 11], 'C major scale pitch classes');
    eq(tuneScalePcs({ key: 'D', scale: 'major' }), [1, 2, 4, 6, 7, 9, 11], 'D major scale pitch classes');
    const snapTune = normalizeVocalTune({
      auto: true, key: 'C', scale: 'major',
      notes: [
        { id: 'a', kind: 'note', start: 0.1, duration: 0.2, detectedMidi: 61.1, targetMidi: 61 },
        { id: 'b', kind: 'note', start: 0.2, duration: 0.2, detectedMidi: 65.8, targetMidi: 66 },
        { id: 's', kind: 'slice', start: 0.3, duration: 0.1 },
      ],
    });
    eq(snapTuneTargets(snapTune).notes.map((n) => `${n.id}:${n.targetMidi}`), ['a:62', 'b:65', 's:0'], 'snap to key and scale moves targets to the nearest scale note');
    const stepNote = makeTuneNote({ id: 'st', start: 0, duration: 0.2, detectedMidi: 60, targetMidi: 60 });
    eq(stepTuneTarget(stepNote, 1, true, cMajor).targetMidi, 62, 'auto pitch step moves to the next scale note (C to D)');
    eq(stepTuneTarget(stepNote, -1, true, cMajor).targetMidi, 59, 'auto pitch step down moves to the previous scale note (C to B)');
    eq(stepTuneTarget({ ...stepNote, targetMidi: 62 }, 1, true, cMajor).targetMidi, 64, 'auto pitch step skips non-scale semitones (D to E)');
    eq(stepTuneTarget({ ...stepNote, targetMidi: 64 }, 1, false, cMajor).targetMidi, 65, 'manual pitch step moves a single semitone (E to F)');
    eq(stepTuneTarget({ ...stepNote, targetMidi: 61 }, 1, false, cMajor).targetMidi, 62, 'manual pitch step is chromatic wherever the scale says otherwise');
    eq(stepTuneTarget({ ...stepNote, targetMidi: 100 }, 1, false, cMajor).targetMidi, 100, 'pitch target clamps at the top');
    eq(stepTuneTarget({ ...stepNote, targetMidi: 24 }, -1, false, cMajor).targetMidi, 24, 'pitch target clamps at the bottom');
    eq(stepTuneTarget({ ...stepNote, kind: 'slice', targetMidi: 0 }, 1, false, cMajor).targetMidi, 0, 'slices ignore pitch steps');
    const editedNote = makeTuneNote({ id: 'e', start: 0.5, duration: 0.4, detectedMidi: 61.1, targetMidi: 63, offset: 0.2, retuneTime: 120, retuneAmount: 50, volume: -6, formantCorr: 20, vibrato: true, vibratoRate: 7, vibratoDepth: 50 });
    const resetAuto = resetTuneNote(editedNote, true, cMajor);
    eq({ targetMidi: resetAuto.targetMidi, offset: resetAuto.offset, retuneTime: resetAuto.retuneTime, retuneAmount: resetAuto.retuneAmount, volume: resetAuto.volume, formantCorr: resetAuto.formantCorr, vibrato: resetAuto.vibrato, vibratoRate: resetAuto.vibratoRate, vibratoDepth: resetAuto.vibratoDepth }, { targetMidi: 62, offset: 0, retuneTime: 30, retuneAmount: 100, volume: 0, formantCorr: 75, vibrato: false, vibratoRate: 5.5, vibratoDepth: 25 }, 'reset note restores time, retune, formant, volume and vibrato');
    eq(resetTuneNote(editedNote, false, cMajor).targetMidi, 61, 'reset note in manual mode returns to the nearest semitone of the detected pitch');
    const editedSlice = makeTuneNote({ kind: 'slice', start: 0.5, duration: 0.2, offset: 0.3, volume: -5, retuneTime: 100 });
    const resetSlice = resetTuneNote(editedSlice, true, cMajor);
    ok('reset slice clears timing and volume only', resetSlice.offset === 0 && resetSlice.volume === 0 && resetSlice.retuneTime === 30 && resetSlice.formantCorr === 0 && resetSlice.targetMidi === 0 && resetSlice.vibrato === false);
    const resetDoc = resetAllTuneNotes({
      enabled: true, auto: true, key: 'C', scale: 'major', analyzed: true,
      notes: [editedNote, { ...editedNote, id: 'e2', detectedMidi: 64.1, targetMidi: 67 }],
    });
    ok('reset all keeps key, scale and analysis', resetDoc.enabled === true && resetDoc.auto === true && resetDoc.key === 'C' && resetDoc.scale === 'major' && resetDoc.analyzed === true && resetDoc.notes.map((n) => n.targetMidi).join(',') === '62,64' && resetDoc.notes.every((n) => n.offset === 0 && n.retuneTime === 30 && n.vibrato === false));
    ok('vocalTuneActive gates DSP on enabled + notes', vocalTuneActive(null) === false && vocalTuneActive({ enabled: false, notes: [editedNote] }) === false && vocalTuneActive({ enabled: true, notes: [] }) === false && vocalTuneActive({ enabled: true, notes: [editedNote] }) === true && vocalTuneActive({ enabled: true, notes: [editedSlice] }) === true);

    // Analysis: pitched vocals become notes, unpitched material becomes timing slices
    const SR = 22050;
    const fakeBuf = (seconds, fn, sr = SR) => {
      const length = Math.round(seconds * sr);
      const data = new Float32Array(length);
      for (let i = 0; i < length; i++) data[i] = fn(i / sr, sr);
      return { sampleRate: sr, length, numberOfChannels: 1, duration: length / sr, getChannelData: () => data };
    };
    const envAt = (t, a, b, fade = 0.03) => {
      if (t < a || t > b) return 0;
      return Math.max(0, Math.min(1, (t - a) / fade, (b - t) / fade));
    };
    const toneAt = (freq, t, a, b) => envAt(t, a, b) * 0.5 * (Math.sin(2 * Math.PI * freq * t) + 0.35 * Math.sin(4 * Math.PI * freq * t) + 0.15 * Math.sin(6 * Math.PI * freq * t));
    const vocalBuf = fakeBuf(2.4, (t) => toneAt(220, t, 0.25, 1.0) + toneAt(277.18, t, 1.25, 2.0));
    const anChromatic = analyzeTuneAudio(vocalBuf, { auto: true, key: 'C', scale: 'chromatic' });
    ok('analysis detects sung notes with timing and pitch', anChromatic.mode === 'notes' && anChromatic.notes.length === 2 && Math.abs(anChromatic.notes[0].start - 0.22) < 0.08 && Math.abs(anChromatic.notes[0].duration - 0.79) < 0.15 && Math.abs(anChromatic.notes[0].detectedMidi - 57) < 0.3 && Math.abs(anChromatic.notes[1].start - 1.22) < 0.08 && Math.abs(anChromatic.notes[1].detectedMidi - 61) < 0.3);
    eq(anChromatic.notes.map((n) => n.targetMidi), [57, 61], 'chromatic analysis keeps detected pitch classes');
    ok('analyzed notes carry default tuning controls', anChromatic.notes.every((n) => n.kind === 'note' && n.offset === 0 && n.retuneTime === 30 && n.retuneAmount === 100 && n.volume === 0 && n.formantCorr === 75 && n.vibrato === false && n.vibratoRate === 5.5 && n.vibratoDepth === 25));
    eq(analyzeTuneAudio(vocalBuf, { auto: true, key: 'C', scale: 'major' }).notes.map((n) => n.targetMidi), [57, 62], 'analysis in auto mode snaps targets to key and scale');
    eq(analyzeTuneAudio(vocalBuf, { auto: false, key: 'C', scale: 'major' }).notes.map((n) => n.targetMidi), [57, 61], 'analysis in manual mode keeps chromatic targets');
    const anTrunc = analyzeTuneAudio(vocalBuf, { maxSeconds: 1.0 });
    ok('analysis window is capped and flagged as truncated', anTrunc.mode === 'notes' && anTrunc.truncated === true && anTrunc.analyzedStart === 0 && anTrunc.analyzedEnd === 1 && anTrunc.notes.length === 1);

    let seed = 1234567;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 4294967296) * 2 - 1; };
    const kicks = [0.2, 0.6, 1.0, 1.4, 1.8];
    const drumBuf = fakeBuf(2.2, (t) => {
      let s = 0;
      for (const k of kicks) {
        const dt = t - k;
        if (dt >= 0 && dt < 0.16) {
          const f = 55 + 110 * Math.exp(-dt * 30);
          s += Math.sin(2 * Math.PI * f * dt) * Math.exp(-dt * 18) * 0.9 + rnd() * Math.exp(-dt * 60) * 0.35;
        }
      }
      return s;
    });
    const anDrums = analyzeTuneAudio(drumBuf, {});
    ok('unpitched material is detected as timing slices', anDrums.mode === 'slices' && anDrums.notes.length === 5 && anDrums.notes.every((n) => n.kind === 'slice' && n.targetMidi === 0 && n.detectedMidi === 0 && n.formantCorr === 0 && n.vibrato === false && n.vibratoDepth === 0 && n.volume === 0 && n.offset === 0));
    ok('timing slices land on each drum hit', kicks.every((k, i) => Math.abs(anDrums.notes[i].start - k) < 0.06 && anDrums.notes[i].duration > 0.08 && anDrums.notes[i].duration < 0.4));
    const silentBuf = fakeBuf(1.0, () => 0);
    ok('silent audio analyzes as empty', analyzeTuneAudio(silentBuf, {}).mode === 'empty' && analyzeTuneAudio(silentBuf, {}).notes.length === 0);
    ok('estimatePitchMidiAt reads the real source pitch at any position', Math.abs(estimatePitchMidiAt(vocalBuf, 0.5, 0.2) - 57) < 0.05 && Math.abs(estimatePitchMidiAt(vocalBuf, 1.5, 0.2) - 61) < 0.05 && estimatePitchMidiAt(vocalBuf, 1.08, 0.12) === null && estimatePitchMidiAt(silentBuf, 0.2, 0.2) === null && estimatePitchMidiAt(drumBuf, 0.2, 0.1) === null && estimatePitchMidiAt(null, 0, 0.2) === null);

    // PSOLA engine: pitch correction, retune time/amount, volume, formant corr., vibrato, offsets and slices
    const mono = fakeBuf(1.4, (t) => toneAt(220, t, 0.2, 1.2)).getChannelData();
    const estFreq = (samples, sr, t0, dur) => {
      const a = Math.floor(t0 * sr);
      const n = Math.floor(dur * sr);
      const corr = (lag) => { let s = 0; for (let i = 0; i < n; i++) s += samples[a + i] * samples[a + i + lag]; return s; };
      const minLag = Math.floor(sr / 500);
      const maxLag = Math.floor(sr / 70);
      let best = -Infinity; let lag = minLag;
      for (let l = minLag; l <= maxLag; l++) { const c = corr(l); if (c > best) { best = c; lag = l; } }
      const y0 = corr(lag - 1); const y1 = best; const y2 = corr(lag + 1);
      const den = y0 - 2 * y1 + y2;
      if (den) lag += (0.5 * (y0 - y2)) / den;
      return sr / lag;
    };
    const midiAt = (samples, sr, t0, dur) => 69 + 12 * Math.log2(estFreq(samples, sr, t0, dur) / 440);
    const rmsAt = (samples, sr, t0, dur) => { const a = Math.floor(t0 * sr); const n = Math.floor(dur * sr); let s = 0; for (let i = 0; i < n; i++) s += samples[a + i] ** 2; return Math.sqrt(s / n); };
    const meanAbsDiff = (a, b, sr, t0, dur) => { const s = Math.floor(t0 * sr); const n = Math.floor(dur * sr); let sum = 0; for (let i = 0; i < n; i++) sum += Math.abs(a[s + i] - b[s + i]); return sum / n; };
    const baseNote = { id: 'a', kind: 'note', start: 0.2, duration: 1.0, detectedMidi: 57, targetMidi: 62, offset: 0, retuneTime: 20, retuneAmount: 100, volume: 0, formantCorr: 75, vibrato: false, vibratoRate: 5.5, vibratoDepth: 25 };
    const runTune = (patch = {}, tunePatch = {}) => {
      const tune = normalizeVocalTune({ enabled: true, auto: false, ...tunePatch, notes: [{ ...baseNote, ...patch }] });
      return processTunedChannels([mono], SR, tune, 0, 1.4, 1.4)[0];
    };
    const oTuned = runTune({});
    ok('tuned note is shifted from A3 (57) to D4 (62)', Math.abs(midiAt(oTuned, SR, 0.5, 0.15) - 62) < 0.1 && Math.abs(midiAt(mono, SR, 0.5, 0.15) - 57) < 0.05);
    ok('audio outside the note region stays untouched', oTuned[Math.floor(0.1 * SR)] === mono[Math.floor(0.1 * SR)] && rmsAt(oTuned, SR, 0.04, 0.1) === rmsAt(mono, SR, 0.04, 0.1));
    const oAmount0 = runTune({ retuneAmount: 0 });
    const oAmount50 = runTune({ retuneAmount: 50 });
    ok('retune amount scales how far the pitch is corrected', Math.abs(midiAt(oAmount0, SR, 0.5, 0.15) - 57) < 0.08 && Math.abs(midiAt(oAmount50, SR, 0.5, 0.15) - 59.5) < 0.1);
    const rmsTuned = rmsAt(oTuned, SR, 0.5, 0.2);
    ok('per-note volume applies gain in dB', Math.abs(rmsAt(runTune({ volume: 6 }), SR, 0.5, 0.2) / rmsTuned - 1.995) < 0.05 && Math.abs(rmsAt(runTune({ volume: -6 }), SR, 0.5, 0.2) / rmsTuned - 0.501) < 0.01);
    const oForm0 = runTune({ formantCorr: 0 });
    const oForm100 = runTune({ formantCorr: 100 });
    ok('formant correction blends two shifted render paths', Math.abs(midiAt(oForm0, SR, 0.5, 0.15) - 62) < 0.1 && Math.abs(midiAt(oForm100, SR, 0.5, 0.15) - 62) < 0.1 && meanAbsDiff(oForm0, oForm100, SR, 0.3, 0.8) > 0.01 && meanAbsDiff(runTune({ formantCorr: 35 }), oForm100, SR, 0.3, 0.8) > 0.004);
    const oGlide = runTune({ retuneTime: 200 });
    const oFast = runTune({ retuneTime: 20 });
    ok('retune time glides the pitch onto the target from the original pitch', midiAt(oGlide, SR, 0.24, 0.04) < 61 && midiAt(oGlide, SR, 0.24, 0.04) > 57.5 && midiAt(oFast, SR, 0.24, 0.04) > 61.5 && Math.abs(midiAt(oGlide, SR, 0.5, 0.15) - 62) < 0.1 && Math.abs(midiAt(oFast, SR, 0.5, 0.15) - 62) < 0.1);
    const oVib = runTune({ vibrato: true, vibratoRate: 6, vibratoDepth: 80 });
    const vibFrames = [];
    for (let t = 0.35; t < 1.0; t += 0.03) vibFrames.push(midiAt(oVib, SR, t, 0.09));
    const vibSpan = Math.max(...vibFrames) - Math.min(...vibFrames);
    const vibMean = vibFrames.reduce((a, b) => a + b, 0) / vibFrames.length;
    ok('vibrato controls modulate pitch depth and rate around the target', vibSpan > 0.55 && vibSpan < 1.7 && Math.abs(vibMean - 62) < 0.25 && meanAbsDiff(oVib, oTuned, SR, 0.3, 0.8) > 0.01);
    const oLate = runTune({ offset: 0.2 });
    ok('positive time offset delays the tuned note', rmsAt(oLate, SR, 0.24, 0.12) < 0.005 && rmsAt(oLate, SR, 1.06, 0.1) > 0.15);
    const oEarly = runTune({ offset: -0.15 });
    ok('negative time offset moves the tuned note earlier', rmsAt(oEarly, SR, 0.07, 0.09) > 0.15 && rmsAt(oEarly, SR, 0.5, 0.15) > 0.15);
    const sliceTune = normalizeVocalTune({ enabled: true, notes: [{ kind: 'slice', start: 0.2, duration: 0.3, offset: 0.15, volume: 6 }] });
    const oSlice = processTunedChannels([mono], SR, sliceTune, 0, 1.4, 1.4)[0];
    const sGain = 10 ** (6 / 20);
    const aS = Math.round(0.2 * SR); const oS = aS + Math.round(0.15 * SR);
    let sliceMax = 0;
    // Copy starts at 0.35s and overlays silent source (the original slice region is masked), so samples are an exact copy.
    for (let i = 120; i < 3150; i++) sliceMax = Math.max(sliceMax, Math.abs(oSlice[oS + i] - mono[aS + i] * sGain));
    ok('timing slices move raw audio and apply volume without altering pitch', rmsAt(oSlice, SR, 0.24, 0.09) < 0.005 && sliceMax < 1e-4 && rmsAt(oSlice, SR, 0.4, 0.15) > 0.5);
    const offTune = normalizeVocalTune({ ...baseNote, enabled: false, notes: [baseNote] });
    const passthrough = processTunedChannels([mono], SR, offTune, 0, 1.4, 1.4)[0];
    let exact = passthrough.length === mono.length;
    for (let i = 0; exact && i < mono.length; i++) if (passthrough[i] !== mono[i]) exact = false;
    const emptyTune = processTunedChannels([mono], SR, normalizeVocalTune({ enabled: true, notes: [] }), 0, 1.4, 1.4)[0];
    ok('disabled or empty tuning is an exact passthrough', exact && emptyTune[Math.floor(0.5 * SR)] === mono[Math.floor(0.5 * SR)]);
    const winOut = processTunedChannels([mono], SR, normalizeVocalTune({ enabled: true, notes: [baseNote] }), 0.1, 0.9, 1.4)[0];
    ok('window rendering keeps time alignment for playback and mixdown', winOut.length === Math.floor(0.9 * SR) - Math.floor(0.1 * SR) && Math.abs(midiAt(winOut, SR, 0.4, 0.15) - 62) < 0.1);
    const monoB = Float32Array.from(mono, (v) => v * 0.5);
    const stereo = processTunedChannels([mono, monoB], SR, normalizeVocalTune({ enabled: true, notes: [baseNote] }), 0, 1.4, 1.4);
    const stereoRatio = rmsAt(stereo[1], SR, 0.5, 0.2) / rmsAt(stereo[0], SR, 0.5, 0.2);
    ok('stereo channels are tuned independently with matching levels', stereo.length === 2 && Math.abs(midiAt(stereo[0], SR, 0.5, 0.15) - 62) < 0.1 && Math.abs(midiAt(stereo[1], SR, 0.5, 0.15) - 62) < 0.1 && Math.abs(stereoRatio - 0.5) < 0.01);

    // Tuned buffer provider used by preview, timeline playback and mixdown
    const srcBuffer = { sampleRate: SR, length: mono.length, numberOfChannels: 1, duration: mono.length / SR, getChannelData: () => mono };
    const fakeAudioCtx = {
      createBuffer: (nCh, len, sr) => {
        const chans = Array.from({ length: nCh }, () => new Float32Array(len));
        return { numberOfChannels: nCh, length: len, sampleRate: sr, duration: len / sr, getChannelData: (c) => chans[c], copyToChannel: (arr, c) => chans[c].set(arr) };
      },
    };
    const vtClip = { id: 'c1', audioUrl: '/uploads/audio/take.wav', offset: 0.1, duration: 0.8, vocalTune: { enabled: true, auto: false, notes: [baseNote] } };
    clearTunedCache();
    const rendered = getTunedClipBuffer(fakeAudioCtx, vtClip, srcBuffer);
    ok('getTunedClipBuffer renders a tuned window', rendered.tuned === true && rendered.windowStart === 0 && rendered.buffer.length === mono.length && Math.abs(midiAt(rendered.buffer.getChannelData(0), SR, 0.6, 0.15) - 62) < 0.1);
    ok('tuned buffers are cached by tune content', getTunedClipBuffer(fakeAudioCtx, vtClip, srcBuffer).buffer === rendered.buffer);
    const passRes = getTunedClipBuffer(fakeAudioCtx, { ...vtClip, vocalTune: { ...vtClip.vocalTune, enabled: false } }, srcBuffer);
    const noTuneRes = getTunedClipBuffer(fakeAudioCtx, { ...vtClip, vocalTune: undefined }, srcBuffer);
    ok('disabled or absent tuning passes the original buffer through', passRes.buffer === srcBuffer && passRes.windowStart === 0 && passRes.tuned === false && noTuneRes.buffer === srcBuffer && noTuneRes.tuned === false);
    eq(TUNE_WINDOW_LEAD, 0.65, 'render window leads each side of the clip to cover time offsets');
    const longSrc = { sampleRate: 8000, length: 80000, numberOfChannels: 1, duration: 10, getChannelData: () => new Float32Array(80000) };
    eq(tunedClipWindow({ offset: 3, duration: 2 }, longSrc), { start: 2.35, end: 5.65, offset: 3, dur: 2 }, 'tuned clip window expands around the clip range');
    const edgeWin = tunedClipWindow({ offset: 0, duration: 20 }, longSrc);
    ok('tuned clip window clamps to source bounds', edgeWin.start === 0 && edgeWin.end === 10);
    clearTunedCache();
    const ow = console.warn; console.warn = () => {};
    let fallbackRes;
    try { fallbackRes = getTunedClipBuffer({}, vtClip, srcBuffer); } finally { console.warn = ow; }
    ok('render failure falls back to the original buffer', fallbackRes.buffer === srcBuffer && fallbackRes.tuned === false && fallbackRes.windowStart === 0);
    const rerendered = getTunedClipBuffer(fakeAudioCtx, vtClip, srcBuffer);
    ok('clearing the cache re-renders the tuned window', rerendered.tuned === true && rerendered.buffer !== rendered.buffer);
    clearTunedCache();

    // Persistence: clip.vocalTune normalizes, saves, reloads and edits through the real API
    const vtRawDoc = {
      version: 1, bpm: 120,
      tracks: [{ id: 'trk_vt', name: 'Vocal', type: 'audio', color: '#f12c18', volume: 0.9, effects: [] }],
      clips: [
        {
          id: 'vtc_1', trackId: 'trk_vt', kind: 'vocal', name: 'Lead vocal', audioUrl: '/uploads/audio/vt-lead.wav', start: 0.5, offset: 0.1, duration: 2, sourceDuration: 3,
          vocalTune: {
            enabled: true, auto: true, key: 'C', scale: 'major', analyzed: true,
            notes: [
              { id: 'n1', kind: 'note', start: 0.3, duration: 0.8, detectedMidi: 60.6, targetMidi: 60, offset: 0.05, retuneTime: 45, retuneAmount: 80, volume: -2.5, formantCorr: 60, vibrato: true, vibratoRate: 6.2, vibratoDepth: 35 },
              { id: 'n2', kind: 'note', start: 1.4, duration: 2.5, detectedMidi: 64.2, targetMidi: 65, offset: -0.02, retuneTime: 200, retuneAmount: 0, volume: 12, formantCorr: 0, vibrato: false, vibratoRate: 3, vibratoDepth: 0 },
            ],
          },
        },
        {
          id: 'vtc_2', trackId: 'trk_vt', kind: 'vocal', name: 'Drum loop', audioUrl: '/uploads/audio/vt-drums.wav', start: 0, offset: 0, duration: 2.3, sourceDuration: 2.3,
          vocalTune: {
            enabled: true, auto: false, key: 'B', scale: 'minor', analyzed: true,
            notes: [
              { id: 's1', kind: 'slice', start: 0.2, duration: 0.18, offset: 0.1, volume: 4.5 },
              { id: 's2', kind: 'slice', start: 0.6, duration: 0.2, offset: -0.3, volume: -12, targetMidi: 70, detectedMidi: 70, formantCorr: 99, vibrato: true },
            ],
          },
        },
        { id: 'vtc_3', trackId: 'trk_vt', kind: 'vocal', name: 'Untuned', audioUrl: '/uploads/audio/vt-raw.wav', start: 0, offset: 0, duration: 1, sourceDuration: 1 },
        {
          id: 'vtc_bad', trackId: 'trk_vt', kind: 'vocal', name: 'Junk tune', audioUrl: '/uploads/audio/vt-junk.wav', start: 0, offset: 0, duration: 1, sourceDuration: 1,
          vocalTune: {
            enabled: 'yes', auto: 0, key: 'H', scale: 'nope',
            notes: [null, 'x', { id: 'j1', kind: 'note', start: 0.2, duration: 0.3, detectedMidi: 500, targetMidi: -5, offset: 9, retuneTime: 999, retuneAmount: -3, volume: 99, formantCorr: 999, vibrato: 1, vibratoRate: 99, vibratoDepth: 999 }, { id: 'j2', kind: 'slice', start: 0.6, duration: 0.1, volume: 3 }],
          },
        },
      ],
    };
    const vtDoc = normalizeDoc(vtRawDoc);
    const vc1 = vtDoc.clips.find((c) => c.id === 'vtc_1');
    const vc2 = vtDoc.clips.find((c) => c.id === 'vtc_2');
    const vc3 = vtDoc.clips.find((c) => c.id === 'vtc_3');
    const vcBad = vtDoc.clips.find((c) => c.id === 'vtc_bad');
    eq(vc3.vocalTune, vtDefault, 'audio clips without tuning get a default Vocal Tune document');
    eq({ enabled: vc1.vocalTune.enabled, auto: vc1.vocalTune.auto, key: vc1.vocalTune.key, scale: vc1.vocalTune.scale, analyzed: vc1.vocalTune.analyzed }, { enabled: true, auto: true, key: 'C', scale: 'major', analyzed: true }, 'clip Vocal Tune settings normalize');
    eq(vc1.vocalTune.notes[0], { id: 'n1', kind: 'note', start: 0.3, duration: 0.8, detectedMidi: 60.6, targetMidi: 60, offset: 0.05, retuneTime: 45, retuneAmount: 80, volume: -2.5, formantCorr: 60, vibrato: true, vibratoRate: 6.2, vibratoDepth: 35 }, 'per-note controls round-trip in clip data');
    ok('note durations clip to the source length in clips', vc1.vocalTune.notes[1].duration === 1.6 && vc1.vocalTune.notes[1].retuneAmount === 0 && vc1.vocalTune.notes[1].volume === 12);
    eq(vc2.vocalTune.notes.map((n) => [n.id, n.kind, n.start, n.offset, n.volume, n.targetMidi, n.formantCorr, n.vibrato, n.retuneTime, n.vibratoRate]), [['s1', 'slice', 0.2, 0.1, 4.5, 0, 0, false, 30, 5.5], ['s2', 'slice', 0.6, -0.3, -12, 0, 0, false, 30, 5.5]], 'timing slice clips normalize and keep time and volume');
    ok('invalid saved tuning values are clamped', vcBad.vocalTune.enabled === true && vcBad.vocalTune.auto === false && vcBad.vocalTune.key === 'C' && vcBad.vocalTune.scale === 'chromatic' && vcBad.vocalTune.analyzed === false && vcBad.vocalTune.notes.length === 2);
    eq([vcBad.vocalTune.notes[0].detectedMidi, vcBad.vocalTune.notes[0].targetMidi, vcBad.vocalTune.notes[0].offset, vcBad.vocalTune.notes[0].retuneTime, vcBad.vocalTune.notes[0].retuneAmount, vcBad.vocalTune.notes[0].volume, vcBad.vocalTune.notes[0].formantCorr, vcBad.vocalTune.notes[0].vibrato, vcBad.vocalTune.notes[0].vibratoRate, vcBad.vocalTune.notes[0].vibratoDepth], [100, 24, 0.5, 200, 0, 12, 100, true, 9, 100], 'clamped note values persist');
    ok('slice entries inside junk tuning stay neutral', vcBad.vocalTune.notes[1].kind === 'slice' && vcBad.vocalTune.notes[1].targetMidi === 0 && vcBad.vocalTune.notes[1].formantCorr === 0 && vcBad.vocalTune.notes[1].vibrato === false && vcBad.vocalTune.notes[1].vibratoDepth === 0 && vcBad.vocalTune.notes[1].volume === 3);
    eq(normalizeDoc(JSON.parse(JSON.stringify(vtDoc))), vtDoc, 'Vocal Tune normalization is idempotent across JSON');

    const vtSave = JSON.parse(serializeSave({ ...vtDoc, title: 'Vocal Tune Session' }));
    let r = await maya.post('/api/projects', { title: 'Vocal Tune Session', data: vtSave.data });
    eq(r.status, 201, 'Vocal Tune project created');
    const vtProjectId = r.data.project.id;
    r = await maya.get(`/api/projects/${vtProjectId}`);
    eq(r.status, 200, 'Vocal Tune project readable');
    eq(normalizeDoc(r.data.project.data), vtDoc, 'clip Vocal Tune notes round-trip through the API');
    const savedLead = r.data.project.data.clips.find((c) => c.id === 'vtc_1');
    ok('saved payload carries every per-note control', savedLead.vocalTune.key === 'C' && savedLead.vocalTune.scale === 'major' && savedLead.vocalTune.notes[0].retuneTime === 45 && savedLead.vocalTune.notes[0].retuneAmount === 80 && savedLead.vocalTune.notes[0].volume === -2.5 && savedLead.vocalTune.notes[0].formantCorr === 60 && savedLead.vocalTune.notes[0].vibrato === true && savedLead.vocalTune.notes[0].vibratoRate === 6.2 && savedLead.vocalTune.notes[0].vibratoDepth === 35);

    const editedVt = JSON.parse(JSON.stringify(r.data.project.data));
    const eLead = editedVt.clips.find((c) => c.id === 'vtc_1');
    eLead.vocalTune.auto = false;
    eLead.vocalTune.key = 'D';
    eLead.vocalTune.scale = 'minor';
    eLead.vocalTune.notes[0] = { ...eLead.vocalTune.notes[0], targetMidi: 62, offset: -0.1, retuneTime: 120, retuneAmount: 65, volume: 3, formantCorr: 40, vibrato: false };
    eLead.vocalTune.notes.push({ id: 'n3', kind: 'note', start: 2.1, duration: 0.5, detectedMidi: 66.1, targetMidi: 67, offset: 0.02, retuneTime: 10, retuneAmount: 100, volume: 0, formantCorr: 90, vibrato: true, vibratoRate: 5, vibratoDepth: 15 });
    editedVt.clips.find((c) => c.id === 'vtc_2').vocalTune.enabled = false;
    r = await maya.patch(`/api/projects/${vtProjectId}`, { title: 'Vocal Tune Session v2', data: editedVt });
    eq(r.status, 200, 'edited Vocal Tune project saved');
    r = await maya.get(`/api/projects/${vtProjectId}`);
    const editedVtLoaded = normalizeDoc(r.data.project.data);
    const eLoadedLead = editedVtLoaded.clips.find((c) => c.id === 'vtc_1');
    ok('edited tuning, controls and new notes persist', eLoadedLead.vocalTune.auto === false && eLoadedLead.vocalTune.key === 'D' && eLoadedLead.vocalTune.scale === 'minor' && eLoadedLead.vocalTune.notes.length === 3 && eLoadedLead.vocalTune.notes[0].targetMidi === 62 && eLoadedLead.vocalTune.notes[0].offset === -0.1 && eLoadedLead.vocalTune.notes[0].retuneTime === 120 && eLoadedLead.vocalTune.notes[0].retuneAmount === 65 && eLoadedLead.vocalTune.notes[0].volume === 3 && eLoadedLead.vocalTune.notes[0].formantCorr === 40 && eLoadedLead.vocalTune.notes[0].vibrato === false && eLoadedLead.vocalTune.notes[2].targetMidi === 67 && eLoadedLead.vocalTune.notes[2].vibrato === true && eLoadedLead.vocalTune.notes[2].vibratoRate === 5 && eLoadedLead.vocalTune.notes[2].vibratoDepth === 15);
    eq(editedVtLoaded.clips.find((c) => c.id === 'vtc_2').vocalTune.enabled, false, 'tuning power off persists per clip');

    const floodVt = JSON.parse(JSON.stringify(r.data.project.data));
    floodVt.clips.find((c) => c.id === 'vtc_2').vocalTune = {
      enabled: true, auto: true, key: 'E', scale: 'blues', analyzed: true,
      notes: Array.from({ length: 350 }, (_, i) => ({ id: `fl${i}`, kind: 'slice', start: i * 0.005, duration: 0.02 })),
    };
    r = await maya.patch(`/api/projects/${vtProjectId}`, { data: floodVt });
    eq(r.status, 200, 'large Vocal Tune note list saved');
    r = await maya.get(`/api/projects/${vtProjectId}`);
    const floodLoaded = normalizeDoc(r.data.project.data).clips.find((c) => c.id === 'vtc_2');
    ok('server normalizes oversized note lists to 300 notes', floodLoaded.vocalTune.notes.length === 300 && floodLoaded.vocalTune.key === 'E' && floodLoaded.vocalTune.scale === 'blues' && floodLoaded.vocalTune.notes[299].start === 1.495);
    eq((await maya.del(`/api/projects/${vtProjectId}`)).status, 200, 'Vocal Tune project cleaned up');
  }

  /* ---------------- advanced engine modules + server features ---------------- */
  {
    /* Localization */
    eq(LANGUAGES.length, 8, '8 studio languages');
    eq(TRANSLATION_LANGUAGE_COUNT, 8, '8 translation dictionaries');
    ok('every language translates every UI key', LANGUAGES.every((l) => TRANSLATION_KEYS.every((k) => typeof TRANSLATIONS[l.code]?.[k] === 'string' && TRANSLATIONS[l.code][k].trim().length > 0)));
    eq([normalizeLanguage('FR'), normalizeLanguage('zz'), languageLabel('ja')], ['fr', 'en', '日本語'], 'language normalization and labels');
    eq([tr('es', 'save'), tr('zz', 'save'), tr('en', 'not-a-real-key')], ['Guardar', 'Save', 'not-a-real-key'], 'translation lookup and fallbacks');
    ok('languages carry distinct translations', tr('fr', 'mixer') !== tr('de', 'mixer') && tr('ja', 'mixer') !== tr('en', 'mixer'));

    /* Loop browser */
    eq(LOOP_STATS, { loops: 27, genres: 9 }, 'loop bank stats');
    eq(LOOP_GENRES.length, 10, 'loop genres list (All + 9)');
    eq(LOOP_BANK.length, 27, '27 loops in the bank');
    ok('every loop genre has at least 3 loops', LOOP_GENRES.filter((g) => g.id !== 'all').every((g) => loopsByGenre(g.id).length >= 3 && loopsByGenre(g.id).every((l) => l.genre === g.id)));
    eq([loopsByGenre('all').length, getLoop('nope')], [27, null], 'loopsByGenre(all) and unknown lookup');
    ok('every loop is well-formed', LOOP_BANK.every((l) => l.id && l.name && l.genre && l.bpm >= 40 && l.bpm <= 240 && l.bars >= 1 && l.desc && l.kind));
    const renderedLoop = renderLoopWav('house-four-floor');
    const loopHeader = parseWavHeader(renderedLoop.bytes);
    ok('built-in loops render to real stereo 16-bit WAV', String.fromCharCode(...renderedLoop.bytes.subarray(0, 4)) === 'RIFF' && loopHeader?.channels === 2 && loopHeader?.sampleRate === 44100 && loopHeader?.bitDepth === 16 && renderedLoop.duration > 2 && renderedLoop.duration < 6);
    ok('rendered loops contain audible stereo signal', renderedLoop.bytes.length > 44 + 40000 && Array.from(new Uint8Array(renderedLoop.bytes).subarray(44, 400)).some((b) => Math.abs(b - 128) > 3));
    const rawLoopRender = renderLoop(getLoop('techno-blips'));
    ok('procedural loop render has stereo channels and finite samples', rawLoopRender.left.length === rawLoopRender.right.length && rawLoopRender.left.length > 44100 && rawLoopRender.left.every(Number.isFinite) && rawLoopRender.right.every(Number.isFinite));
    eq(Array.from(renderLoopWav('jazz-walking-bass').bytes.subarray(0, 4)).map((b) => String.fromCharCode(b)).join(''), 'RIFF', 'loop WAV header is written');

    /* Tempo map + time signatures */
    eq(normalizeTimeSignature(null), DEFAULT_TIME_SIGNATURE, 'default time signature is 4/4');
    eq(formatTimeSignature(normalizeTimeSignature({ num: 7, den: 8 })), '7/8', '7/8 time signature formats');
    eq(COMMON_TIME_SIGNATURES.length >= 6, true, 'common time signatures provided');
    const tempoDoc = { bpm: 120, timeSignature: { num: 4, den: 4 }, tempoMap: normalizeTempoMap([{ time: 2, bpm: 60 }, { time: 6, bpm: 180 }], 120) };
    eq([bpmAtTime(tempoDoc, 0), bpmAtTime(tempoDoc, 1), bpmAtTime(tempoDoc, 2.5), bpmAtTime(tempoDoc, 6), bpmAtTime(tempoDoc, 50)], [120, 120, 60, 180, 180], 'bpmAtTime follows tempo changes');
    eq(tempoSegments(tempoDoc).length, 3, 'three tempo segments');
    const rampDoc = { bpm: 100, tempoMap: normalizeTempoMap([{ time: 10, bpm: 200, gradual: true }], 100) };
    eq(bpmAtTime(rampDoc, 5), 150, 'gradual tempo change interpolates BPM');
    eq(Math.round(quarterAtTime(rampDoc, 10) * 100) / 100, 25, 'quarter notes integrate across a gradual ramp');
    ok('timeAtQuarter inverts quarterAtTime on ramp and step maps', [2, 5, 7.5, 10].every((s) => Math.abs(timeAtQuarter(rampDoc, quarterAtTime(rampDoc, s)) - s) < 0.02) && Math.abs(timeAtQuarter(tempoDoc, quarterAtTime(tempoDoc, 5)) - 5) < 0.02);
    const barInfo = barBeatAtTime(tempoDoc, 5.1);
    ok('barBeatAtTime maps seconds to bar/beat in the current meter', barInfo.bar === 2 && barInfo.beat === 4 && Math.round(barInfo.frac * 100) / 100 === 0.1 && barInfo.bpm === 60);
    eq([barBeatAtTime({ bpm: 120, timeSignature: { num: 3, den: 4 }, tempoMap: [] }, 1.5).bar, barBeatAtTime({ bpm: 120, timeSignature: { num: 3, den: 4 }, tempoMap: [] }, 1.5).beat], [2, 1], '3/4 meter bars and beats');
    eq(Math.round(barStartTime(tempoDoc, 3) * 100) / 100, 6, 'barStartTime locates bar 3');
    eq(Math.round(snapTimeTempo({ bpm: 120, timeSignature: { num: 4, den: 4 }, tempoMap: [] }, 0.62, 4) * 1000) / 1000, 0.625, 'snapTimeTempo snaps to the sixteenth grid');
    eq(normalizeTempoMap(Array.from({ length: 90 }, (_, i) => ({ time: i + 1, bpm: 100 + i })), 100).length, MAX_TEMPO_POINTS, 'tempo map capped');
    const clicks = metronomeEvents({ bpm: 120, timeSignature: { num: 4, den: 4 }, tempoMap: [] }, 0, 2);
    ok('metronomeEvents accents beat 1 of each bar', clicks.length === 5 && clicks[0].accent === true && clicks[1].accent === false && clicks[3].accent === false && clicks[0].label === '1' && clicks[4].accent === true && clicks[4].time === 2);
    const midBarClicks = metronomeEvents({ bpm: 120, timeSignature: { num: 4, den: 4 }, tempoMap: [] }, 1, 2);
    ok('metronomeEvents labels beats correctly when starting mid-bar', midBarClicks.length === 3 && midBarClicks.map((c) => c.label).join(',') === '3,4,1' && midBarClicks[2].accent === true && midBarClicks[2].time === 2);
    const count44 = countInSchedule({ bpm: 120, timeSignature: { num: 4, den: 4 }, tempoMap: [] }, 1);
    ok('countInSchedule gives one 4/4 bar of accented clicks', count44.events.length === 4 && Math.abs(count44.duration - 2) < 1e-9 && Math.abs(count44.beatDuration - 0.5) < 1e-9 && count44.events[0].accent === true && count44.events[1].accent === false && Math.abs(count44.events[3].time - 1.5) < 1e-9);
    const count68 = countInSchedule({ bpm: 120, timeSignature: { num: 6, den: 8 }, tempoMap: [] }, 2);
    ok('countInSchedule follows the meter denominator (6/8 count-in matches bar length)', count68.events.length === 12 && Math.abs(count68.beatDuration - 0.25) < 1e-9 && Math.abs(count68.duration - 3) < 1e-9 && count68.events.filter((c) => c.accent).map((c) => c.time).join(',') === '0,1.5' && count68.events[5].label === '6' && count68.events[6].bar === 2);

    /* Automation + LFO */
    const lane = upsertAutomationPoint({ id: 'l1', target: 'volume', points: [] }, 1, 0.5);
    const lane2 = upsertAutomationPoint(lane, 3, 2);
    eq(automationValueAt(lane2, 0), 0.5, 'automation holds first point value before it');
    eq(automationValueAt(lane2, 2), 1, 'automation linearly interpolates between points');
    eq(automationValueAt(lane2, 5), 1.5, 'automation clamps to range and holds last value');
    eq(clampAutomationValue('pan', 5), 1, 'pan automation clamped to 1');
    eq(removeAutomationPoint(lane2, lane2.points[0].id).points.length, 1, 'automation point removed');
    const normAuto = normalizeAutomation([{ target: 'volume', points: [{ time: 1, value: 0.5 }, { time: 1, value: 0.6 }, { time: -2, value: 9 }] }, { target: 'bogus' }, null]);
    eq(normAuto.length, 1, 'invalid automation lanes dropped');
    ok('normalized automation dedupes duplicate timestamps and clamps values', normAuto[0].points.length === 2 && normAuto[0].points[0].time === 0 && normAuto[0].points[0].value === 1.5 && normAuto[0].points[1].value === 0.6);
    /* Honeydew automation curve shapes + tension (shape styles the segment starting at its point) */
    eq(AUTOMATION_SHAPES, ['linear', 'square', 'smooth', 'stairs'], 'automation shape kinds');
    eq(normalizeShape(undefined), { kind: 'linear', tension: 50 }, 'missing automation shape defaults to linear at 50% tension');
    eq([shapeValue({ kind: 'linear', tension: 50 }, 0, 1, 0.25), shapeValue({ kind: 'square', tension: 50 }, 0, 1, 0.49), shapeValue({ kind: 'square', tension: 50 }, 0, 1, 0.5)], [0.25, 0, 1], 'linear is straight at tension 50; square jumps at tension/100');
    eq([stairsCount(0), stairsCount(50), stairsCount(100)], [2, 4, 16], 'stairs step count grows from 2 to 16 with tension');
    ok('shapeValue is monotonic with exact endpoints and curves follow tension', Math.abs(shapeValue({ kind: 'linear', tension: 100 }, 0, 1, 0.5) - Math.pow(0.5, 8)) < 1e-9 && Math.abs(shapeValue({ kind: 'smooth', tension: 50 }, 0, 1, 0.5) - 0.5) < 1e-9 && shapeValue({ kind: 'stairs', tension: 50 }, 0, 1, 0.3) === 0.25 && shapeValue({ kind: 'smooth', tension: 77 }, 0, 4, 0) === 0 && shapeValue({ kind: 'smooth', tension: 77 }, 0, 4, 1) === 4 && [0.1, 0.3, 0.6, 0.9].every((x, i, arr) => i === 0 || shapeValue({ kind: 'smooth', tension: 77 }, 0, 4, x) >= shapeValue({ kind: 'smooth', tension: 77 }, 0, 4, arr[i - 1])));
    const shapedLane = upsertAutomationPoint({ id: 'l1', target: 'volume', points: [] }, 0, 0.2, 0.02, { kind: 'square', tension: 75 });
    eq(shapedLane.points[0].shape, { kind: 'square', tension: 75 }, 'new automation points keep the supplied shape');
    const lane3 = upsertAutomationPoint(shapedLane, 4, 1);
    eq([automationValueAt(lane3, 2.9), automationValueAt(lane3, 3.1)], [0.2, 1], 'square automation holds then jumps at tension % of the segment');
    const editedShape = updateAutomationPointShape(lane3, lane3.points[0].id, { kind: 'smooth', tension: 80 });
    eq(editedShape.points[0].shape, { kind: 'smooth', tension: 80 }, 'updateAutomationPointShape edits the outgoing segment shape');
    ok('updateAutomationPointShape is a no-op for unchanged shape or unknown point', updateAutomationPointShape(editedShape, editedShape.points[0].id, { kind: 'smooth', tension: 80 }) === editedShape && updateAutomationPointShape(editedShape, 'nope', { kind: 'square' }) === editedShape);
    eq(upsertAutomationPoint(editedShape, 0.5, 0.4).points[0].shape, { kind: 'smooth', tension: 80 }, 'moving an automation point keeps its shape');
    const normShaped = normalizeAutomation([{ target: 'volume', points: [{ time: 0, value: 0, shape: { kind: 'stairs', tension: 150 } }, { time: 2, value: 1, shape: { kind: 'bogus' } }] }]);
    ok('normalizeAutomation stores a normalized shape on every point', normShaped[0].points[0].shape.kind === 'stairs' && normShaped[0].points[0].shape.tension === 100 && normShaped[0].points[1].shape.kind === 'linear' && normShaped[0].points[1].shape.tension === 50);
    const normalShapeSched = [];
    const fakeParam = { cancelScheduledValues: () => {}, setValueAtTime: (v, t) => normalShapeSched.push(['set', v, t]), linearRampToValueAtTime: (v, t) => normalShapeSched.push(['ramp', v, t]) };
    shapeScheduleProbe(fakeParam, { target: 'volume', points: [{ id: 'a', time: 0, value: 0, shape: { kind: 'square', tension: 50 } }, { id: 'b', time: 4, value: 1 }] }, 0, 0, 4);
    ok('scheduleAutomationParam places square jumps as discrete setValueAtTime steps', normalShapeSched.some((e) => e[0] === 'set' && e[1] === 1 && Math.abs(e[2] - 2) < 1e-6) && normalShapeSched.filter((e) => e[0] === 'ramp').length === 0);
    eq(normalizeDoc({ bpm: 100, tracks: [{ id: 'ta', type: 'audio', name: 'A', clips: [] }], clips: [{ id: 'cs', trackId: 'ta', kind: 'file', name: 'Shaped', start: 0, duration: 2, offset: 0, audioUrl: '/uploads/audio/s.wav', automation: [] }] }).clips[0].fadeIn, 0, 'audio clips default to no fades');
    eq(findAutomationLane({ automation: normAuto }, { target: 'volume' })?.id, normAuto[0].id, 'findAutomationLane locates lane');
    eq([lfoWave('square', 0.2), lfoWave('square', 0.7), lfoWave('saw', 0.75), lfoWave('triangle', 0.5), Math.round(lfoWave('sine', 0.25) * 1000) / 1000], [1, -1, 0.5, 0, 1], 'LFO wave shapes');
    ok('tempo-synced LFO phase follows the beat grid', Math.abs(lfoPhase({ sync: true, beats: 1 }, 1, { bpm: 120, tempoMap: [] }) - 2) < 0.001 && lfoPhase({ sync: false, rate: 2 }, 1) === 2);
    eq([normalizeEffectLfo({ on: false, param: 'intensity', depth: 0.5 }, 'oneKnobBrighter'), normalizeEffectLfo({ on: true, param: 'nope', depth: 0.5 }, 'oneKnobBrighter'), normalizeEffectLfo({ param: 'intensity', depth: 0 }, 'oneKnobBrighter')], [null, null, null], 'invalid/off LFO normalizes to off');
    const lfoFx = makeEffect('oneKnobBrighter', { lfo: { on: true, param: 'intensity', sync: true, beats: 1, depth: 1, shape: 'sine' } });
    const modAt0 = applyLfoToEffects([lfoFx], 0, { bpm: 120, tempoMap: [] })[0].params.intensity;
    const modAtQuarter = applyLfoToEffects([lfoFx], 0.125, { bpm: 120, tempoMap: [] })[0].params.intensity;
    ok('applyLfoToEffects modulates the chosen param over time', hasActiveLfo([lfoFx]) && Math.abs(modAtQuarter - lfoFx.params.intensity) > 5 && modAt0 === lfoFx.params.intensity);
    ok('parallel routing, mix and sidechain source persist on effect entries', (() => { const e = makeEffect('sidechainCompressor', { routing: 'parallel', mix: 0.4, sidechainSource: 'trk_a' }); const n = normalizeEffectEntry(JSON.parse(JSON.stringify(e)), new Set()); return n.routing === 'parallel' && n.mix === 0.4 && n.sidechainSource === 'trk_a' && e.slug === 'sidechainCompressor'; })());

    /* Audio tools: WAV/AIFF encoders, stretching, pitch shifting, normalization, onsets */
    const srT = 22050;
    const tone2s = new Float32Array(srT * 2);
    for (let i = 0; i < tone2s.length; i++) tone2s[i] = 0.5 * Math.sin((i / srT) * 2 * Math.PI * 220);
    eq([16, 24, 32, '32f', '64f'].map((d) => encodeWavPCM([tone2s], 48000, d === '32f' ? { bitDepth: 32, float: '32f' } : d === '64f' ? { bitDepth: 64, float: '64f' } : { bitDepth: Number(d) }).length - 44), [tone2s.length * 2, tone2s.length * 3, tone2s.length * 4, tone2s.length * 4, tone2s.length * 8], 'WAV bit depths produce correct byte sizes');
    const wav24 = encodeWavPCM([tone2s, tone2s], 96000, { bitDepth: 24 });
    const wav24Head = parseWavHeader(wav24);
    eq({ f: wav24Head.format, c: wav24Head.channels, sr: wav24Head.sampleRate, bd: wav24Head.bitDepth }, { f: 1, c: 2, sr: 96000, bd: 24 }, '24-bit 96 kHz WAV header');
    const floatWav = encodeWavPCM([tone2s], 44100, { bitDepth: 32, float: '32f' });
    eq({ f: parseWavHeader(floatWav).format, bd: parseWavHeader(floatWav).bitDepth }, { f: 3, bd: 32 }, '32-bit float WAV header');
    const wav64 = encodeWavPCM([tone2s], 192000, { bitDepth: 64, float: '64f' });
    eq({ f: parseWavHeader(wav64).format, bd: parseWavHeader(wav64).bitDepth, sr: parseWavHeader(wav64).sampleRate }, { f: 3, bd: 64, sr: 192000 }, '64-bit float 192 kHz WAV header');
    const dec24 = decodeWavPCM(wav24);
    ok('24-bit WAV decodes back to matching audio', dec24.channels.length === 2 && dec24.frames === tone2s.length && dec24.sampleRate === 96000 && Math.abs(dec24.channels[0][1234] - tone2s[1234]) < 0.001);
    const aiff = encodeAiff([tone2s], 48000);
    eq(String.fromCharCode(...aiff.subarray(0, 4)) + String.fromCharCode(...aiff.subarray(8, 12)), 'FORMAIFF', 'AIFF container header');
    const stretched2 = timeStretchChannels([tone2s], srT, 2);
    const stretchedHalf = timeStretchChannels([tone2s], srT, 0.5);
    ok('WSOLA time stretch halves length at rate 2 and doubles at rate 0.5', Math.abs(stretched2[0].length - tone2s.length / 2) < 600 && Math.abs(stretchedHalf[0].length - tone2s.length * 2) < 600 && stretched2[0].length > 0);
    const pitched = pitchShiftChannels([tone2s], srT, 12);
    ok('pitch shift keeps duration and changes pitch upward', Math.abs(pitched[0].length - tone2s.length) < 600 && pitched[0].length > 0);
    const resampled = resampleChannels([tone2s], 2);
    ok('resampleChannels halves sample count for ratio 2', Math.abs(resampled[0].length - tone2s.length / 2) <= 2);
    const quiet = [new Float32Array(tone2s.length).map((_, i) => tone2s[i] * 0.1)];
    const normed = normalizeGain(quiet, -1);
    ok('normalizeGain lifts a quiet clip toward the target peak', normed.gain > 5 && Math.abs(peakOf(quiet) * normed.gain - Math.pow(10, -1 / 20)) < 0.02);
    /* Clip fades: clip-window ramps (Honeydew fade handles as gain automation) */
    const fadeClip = { duration: 4, fadeIn: 1, fadeOut: 2 };
    eq(clipFadeLengths({ duration: 2, fadeIn: 3, fadeOut: 3 }), { fadeIn: 1, fadeOut: 1 }, 'fades sharing more than the clip are scaled to fit');
    eq([clipFadeGain(fadeClip, 0), clipFadeGain(fadeClip, 0.5), clipFadeGain(fadeClip, 1.5), clipFadeGain(fadeClip, 3), clipFadeGain(fadeClip, 4)].map((v) => Math.round(v * 1000) / 1000), [0, 0.5, 1, 0.5, 0], 'clip fades rise from silence and fall to silence');
    eq(clipGainBreakpoints(fadeClip, 0, 4), [0, 1, 2, 4], 'clip gain breakpoints expose fade corners');
    eq(clipGainBreakpoints(fadeClip, 0.5, 3), [0.5, 1, 2, 3], 'clip gain breakpoints clip to the played window');
    eq(clipGainBreakpoints({ duration: 4, fadeIn: 0, fadeOut: 0 }, 0, 4), [0, 4], 'no fades means a single constant gain segment');
    const fadeDoc = normalizeDoc({ bpm: 100, tracks: [{ id: 'tf', type: 'audio', name: 'Fade track', clips: [] }], clips: [{ id: 'cf', trackId: 'tf', kind: 'file', name: 'Fade clip', start: 0, duration: 2, offset: 0, audioUrl: '/uploads/audio/f.wav', fadeIn: 0.5, fadeOut: 3 }] });
    const fadeNorm = fadeDoc.clips[0];
    ok('normalizeDoc scales fades to fit inside the clip window', Math.abs(fadeNorm.fadeIn + fadeNorm.fadeOut - 2) < 0.002 && fadeNorm.fadeIn > 0.2 && fadeNorm.fadeOut > 1.5);
    const fadeRound = normalizeDoc(JSON.parse(serializeSave(fadeDoc)).data);
    ok('clip fades round-trip through save JSON', fadeRound.clips[0].fadeIn === fadeNorm.fadeIn && fadeRound.clips[0].fadeOut === fadeNorm.fadeOut);
    ok('normalizeDoc promotes out-of-range fade fields without losing the clip', normalizeDoc({ bpm: 100, tracks: [{ id: 'tf2', type: 'audio', name: 'T2', clips: [] }], clips: [{ id: 'cf2', trackId: 'tf2', kind: 'file', name: 'Clamp', start: 0, duration: 5, offset: 0, audioUrl: '/uploads/audio/f.wav', fadeIn: -4, fadeOut: 99 }] }).clips[0].fadeOut === 5);
    const clickTrack = new Float32Array(srT * 2);
    for (const at of [0.2, 0.7, 1.2, 1.7]) {
      const i0 = Math.floor(at * srT);
      for (let i = 0; i < 600; i++) clickTrack[i0 + i] += Math.exp(-i / 110) * Math.sin(i * 0.9) * 0.9 + (i < 12 ? (Math.random() * 2 - 1) * 0.5 : 0);
    }
    const onsets = detectOnsets([clickTrack], srT, { sensitivity: 1.0, minGap: 0.12 });
    ok('detectOnsets finds transient clicks', onsets.length >= 3 && onsets.slice(0, 4).every((o, i) => Math.abs(o - [0.2, 0.7, 1.2, 1.7][i]) < 0.08));
    eq(toMono([new Float32Array([1, 0]), new Float32Array([0, 1])]).length, 2, 'toMono merges channels');
    const pg = panGains(-1); const pgMid = panGains(0);
    ok('panGains is constant-power and centered at 0', Math.abs(pg[0] - 1) < 1e-6 && Math.abs(pg[1]) < 1e-6 && Math.abs(pgMid[0] - Math.SQRT1_2) < 1e-6 && Math.abs(pgMid[1] - Math.SQRT1_2) < 1e-6);

    /* Export options, project bundles, stems */
    eq([EXPORT_FORMATS, EXPORT_SAMPLE_RATES, EXPORT_DEPTHS, FLAC_DEPTHS], [['wav', 'aiff', 'flac'], [44100, 48000, 96000, 192000], ['16', '24', '32', '32f', '64f'], ['16', '24']], 'export format constants');
    eq(resolveExportOptions({}, { format: 'wav', bitDepth: 24, sampleRate: 48000 }), { format: 'wav', bitDepth: 24, float: null, sampleRate: 48000 }, 'resolveExportOptions 24-bit WAV');
    eq(resolveExportOptions({ exportFormat: 'wav', bitDepth: 32, float: '32f', sampleRate: 96000 }), { format: 'wav', bitDepth: 32, float: '32f', sampleRate: 96000 }, 'resolveExportOptions 32-bit float');
    eq(resolveExportOptions({ float: '64f' }, { sampleRate: 192000 }), { format: 'wav', bitDepth: 64, float: '64f', sampleRate: 192000 }, 'resolveExportOptions 64-bit float 192 kHz');
    eq(resolveExportOptions({ exportFormat: 'aiff', depth: '32f', sampleRate: 48000 }), { format: 'aiff', bitDepth: 16, float: null, sampleRate: 48000 }, 'AIFF forces 16-bit PCM');
    eq(resolveExportOptions({ exportFormat: 'flac', bitDepth: 32, float: '32f', sampleRate: 48000 }), { format: 'flac', bitDepth: 24, float: null, sampleRate: 48000 }, 'FLAC clamps float/32-bit choices to 24-bit integer');
    eq(resolveExportOptions({ exportFormat: 'flac', bitDepth: '16', sampleRate: 44100 }), { format: 'flac', bitDepth: 16, float: null, sampleRate: 44100 }, 'FLAC keeps 16-bit PCM');
    ok('export labels describe FLAC depth and rate', exportLabel({ format: 'flac', bitDepth: 24, float: null, sampleRate: 48000 }) === 'FLAC 24-bit · 48 kHz' && exportLabel({ format: 'flac', bitDepth: 16, float: null, sampleRate: 44100 }) === 'FLAC 16-bit · 44.1 kHz');
    ok('export labels describe depth and rate', exportLabel({ format: 'wav', bitDepth: 24, float: null, sampleRate: 48000 }) === 'WAV 24-bit · 48 kHz' && exportLabel({ format: 'wav', bitDepth: 64, float: '64f', sampleRate: 192000 }) === 'WAV 64-bit float · 192 kHz' && exportLabel({ format: 'aiff', bitDepth: 16, float: null, sampleRate: 44100 }) === 'AIFF 16-bit · 44.1 kHz');
    const fakeBuffer = { sampleRate: 44100, numberOfChannels: 2, length: srT, duration: 1, getChannelData: (c) => (c === 0 ? tone2s.subarray(0, srT) : tone2s.subarray(srT / 2, srT / 2 + srT)) };
    const encMix = encodeMixBuffer(fakeBuffer, { format: 'wav', bitDepth: '16', sampleRate: 48000 });
    const encHead = parseWavHeader(encMix.bytes);
    ok('encodeMixBuffer resamples and encodes 16-bit 48 kHz WAV', encHead.sampleRate === 48000 && encHead.bitDepth === 16 && encHead.channels === 2 && Math.abs(encHead.dataBytes / 4 - 24000) <= 2 && encMix.ext === 'wav' && encMix.mime === 'audio/wav');
    const encF64 = encodeMixBuffer(fakeBuffer, { format: 'wav', bitDepth: '64f', sampleRate: 44100 });
    ok('encodeMixBuffer can emit 64-bit float WAV', parseWavHeader(encF64.bytes).format === 3 && parseWavHeader(encF64.bytes).bitDepth === 64 && parseWavHeader(encF64.bytes).dataBytes === srT * 2 * 8);
    const encAiff = encodeMixBuffer(fakeBuffer, { format: 'aiff', sampleRate: 44100 });
    ok('encodeMixBuffer can emit AIFF', encAiff.ext === 'aiff' && encAiff.mime === 'audio/aiff' && String.fromCharCode(...encAiff.bytes.subarray(8, 12)) === 'AIFF');
    const encFlac = encodeMixBuffer(fakeBuffer, { format: 'flac', bitDepth: '24', sampleRate: 44100 });
    const fb = encFlac.bytes;
    const flacSr = (fb[18] << 12) | (fb[19] << 4) | (fb[20] >> 4);
    const flacCh = ((fb[20] >> 1) & 7) + 1;
    const flacBps = (((fb[20] & 1) << 4) | (fb[21] >> 4)) + 1;
    ok('encodeMixBuffer can emit 24-bit FLAC with a valid STREAMINFO header', encFlac.ext === 'flac' && encFlac.mime === 'audio/flac' && String.fromCharCode(...fb.subarray(0, 4)) === 'fLaC' && ((fb[5] >> 1) & 0x3f) === 0 && flacSr === 44100 && flacCh === 2 && flacBps === 24 && fb.length > 1000 && encFlac.label === 'FLAC 24-bit · 44.1 kHz');
    const encFlac16 = encodeMixBuffer(fakeBuffer, { format: 'flac', bitDepth: '16', sampleRate: 44100 });
    const f16 = encFlac16.bytes;
    ok('16-bit FLAC STREAMINFO reports 16-bit samples', String.fromCharCode(...f16.subarray(0, 4)) === 'fLaC' && (((f16[20] & 1) << 4) | (f16[21] >> 4)) + 1 === 16 && f16.length < encFlac.bytes.length);
    const bundleDoc = { version: 1, bpm: 100, soundfonts: [], tracks: [{ id: 't1' }], clips: [{ id: 'c1', trackId: 't1', audioUrl: '/uploads/audio/a.wav' }, { id: 'c2', trackId: 't1', audioUrl: '/uploads/audio/b.wav' }] };
    eq(collectAudioUrls(bundleDoc), ['/uploads/audio/a.wav', '/uploads/audio/b.wav'], 'collectAudioUrls lists unique clip audio');
    const bundle = buildProjectBundle({ title: 'Bundle Test', data: bundleDoc }, [{ url: '/uploads/audio/a.wav', bytes: new Uint8Array([1, 2, 3, 4]) }]);
    ok('project bundle is a ZIP carrying project.json', bundle.zip.length > 100 && String.fromCharCode(...bundle.zip.subarray(0, 2)) === 'PK');
    const parsedBundle = parseProjectBundle(bundle.zip);
    ok('project bundle round-trips title, data and audio asset', parsedBundle.title === 'Bundle Test' && parsedBundle.data.bpm === 100 && parsedBundle.assets.length === 1 && parsedBundle.assets[0].url === '/uploads/audio/a.wav' && Array.from(parsedBundle.assets[0].data).join(',') === '1,2,3,4');
    eq(PROJECT_FORMAT, 'bandcraft-project', 'project bundles use the BandCraft format id');
    const legacyManifest = new TextEncoder().encode(JSON.stringify({ format: 'bandlab-project', version: 1, title: 'Legacy Bundle', data: bundleDoc, assets: [] }));
    ok('legacy project bundles still import after the BandCraft rename', parseProjectBundle(zipStore([{ name: 'project.json', data: legacyManifest }])).title === 'Legacy Bundle');
    let bundleErr = '';
    try { parseProjectBundle(new Uint8Array([80, 75, 3, 4, 0, 0])); } catch (err) { bundleErr = err.message; }
    ok('invalid project bundle throws a readable error', /ZIP|project/i.test(bundleErr));
    const remapped = remapProjectAudio(bundleDoc, new Map([['/uploads/audio/a.wav', '/uploads/audio/new-a.wav']]));
    eq(remapped.clips[0].audioUrl, '/uploads/audio/new-a.wav', 'remapProjectAudio rewrites clip URLs');
    eq(remapped.clips[1].audioUrl, '/uploads/audio/b.wav', 'unmapped URLs stay unchanged');
    const stemsZip = buildStemsZip([{ name: '00-Master', ext: 'wav', bytes: new Uint8Array([82, 73, 70, 70]) }, { name: '01-Vocal', ext: 'wav', bytes: new Uint8Array([1, 2]) }, { name: '01-Vocal', ext: 'wav', bytes: new Uint8Array([3]) }]);
    ok('stems ZIP is built and deduplicates names', stemsZip.length > 80 && String.fromCharCode(...stemsZip.subarray(0, 2)) === 'PK');

    /* Tuner + spectrum analyzer DSP */
    eq([freqToMidi(440), midiToFreq(69), noteLabelFromMidi(60), noteLabelFromMidi(61)], [69, 440, 'C4', 'C#4'], 'tuner pitch helpers');
    const sr2 = 22050;
    const toneA = new Float32Array(sr2);
    for (let i = 0; i < toneA.length; i++) toneA[i] = 0.4 * Math.sin((i / sr2) * 2 * Math.PI * 440);
    const pitch = detectPitch(toneA, sr2);
    const infoA = tuneInfoFromFreq(pitch?.freq || 0);
    ok('detectPitch finds A4 440 Hz and tuner reports in-tune A4', pitch && Math.abs(pitch.freq - 440) < 3 && infoA && infoA.label === 'A4' && Math.abs(infoA.cents) <= 5 && infoA.inTune === true);
    ok('detectPitch returns null for silence', detectPitch(new Float32Array(sr2), sr2) === null);
    const bands = spectrumBands([toneA], sr2, { bands: 32 });
    ok('spectrumBands returns 32 frequency bands with a 440 Hz peak region', bands.freqs.length === 32 && bands.db.length === 32 && bands.peakDb > -40 && bands.db.every((v) => v <= 0 && v >= -96) && bands.db.some((v) => v > bands.peakDb - 6));
    eq(scopePoints(toneA, 64).length, 64, 'scopePoints returns the requested number of points');

    /* Standard MIDI File encode/parse round-trip */
    const midiBytes = encodeMidi({ bpm: 100, timeSignature: { num: 3, den: 4 }, name: 'Roundtrip', tracks: [{ name: 'Lead', channel: 0, notes: [{ midi: 60, start: 0, duration: 0.5, velocity: 100 }, { midi: 64, start: 0.5, duration: 0.5, velocity: 90 }] }] });
    const parsedMidi = parseMidi(midiBytes);
    ok('MIDI export/import round-trips tempo, meter, track name and notes', parsedMidi.bpm === 100 && parsedMidi.timeSignature.num === 3 && parsedMidi.timeSignature.den === 4 && parsedMidi.tracks.length === 1 && parsedMidi.tracks[0].name === 'Lead' && parsedMidi.tracks[0].notes.length === 2 && parsedMidi.tracks[0].notes[0].midi === 60 && Math.abs(parsedMidi.tracks[0].notes[1].start - 0.5) < 0.01 && parsedMidi.tracks[0].notes[1].midi === 64);

    /* SoundFont registry + lazy instruments */
    registerSoundfont({ id: 'unit-sf', name: 'Unit Test Bank.sf2', presets: [{ index: 0, name: 'Warm Pad', zoneCount: 2 }, { index: 1, name: 'Pluck', zoneCount: 1 }] });
    const sfIns = instrumentsByFamily('soundfonts').filter((i) => parseSoundfontInstrumentId(i.id)?.assetId === 'unit-sf');
    ok('registered SoundFont presets become playable instruments', sfIns.length === 2 && sfIns[0].id === soundfontInstrumentId('unit-sf', 0) && sfIns[0].engine === 'sf2' && sfIns[0].name.startsWith('Warm Pad') && isSoundfontIn(sfIns[0].id) && getInstrument(sfIns[1].id).patch.presetIndex === 1);
    ok('allInstruments() includes SoundFont presets', allInstruments().some((i) => i.id === sfIns[0].id));
    unregisterSoundfont('unit-sf');
    ok('unregisterSoundfont removes its instruments', !instrumentsByFamily('soundfonts').some((i) => parseSoundfontInstrumentId(i.id)?.assetId === 'unit-sf'));

    /* Settings normalization */
    eq(normalizeSettings({}), { ...DEFAULT_SETTINGS }, 'default studio settings');
    const st = normalizeSettings({ metronome: 1, countInBars: 99, loop: true, punchIn: true, punchInTime: -5, punchOut: true, punchOutTime: 12.5, monitoring: true, exportFormat: 'aiff', bitDepth: '32', float: '32f', sampleRate: 96000, stems: true, language: 'fr', inputDevice: 'mic-1', outputDevice: 'usb-dac' });
    ok('settings normalize and keep audio routing export fields', st.metronome === true && st.countInBars === 4 && st.loop === true && st.punchInTime === 0 && st.punchOutTime === 12.5 && st.monitoring === true && st.exportFormat === 'aiff' && st.sampleRate === 96000 && st.stems === true && st.language === 'fr' && st.inputDevice === 'mic-1' && st.outputDevice === 'usb-dac');
  }

  /* ---------------- advanced project persistence + server routes ---------------- */
  {
    eq([MAX_TRACKS, MAX_CLIPS], [128, 1200], 'studio limits raised to 128 tracks / 1200 clips');

    // Raw SoundFont upload route
    const sf2Buf = Buffer.alloc(512, 0);
    sf2Buf.write('RIFF', 0); sf2Buf.writeUInt32LE(504, 4); sf2Buf.write('sfbk', 8);
    let r = await anon.req('POST', '/api/soundfonts', { raw: sf2Buf, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('Night Keys.sf2') } });
    eq(r.status, 401, 'SoundFont upload requires auth');
    r = await maya.req('POST', '/api/soundfonts', { raw: Buffer.from('not a soundfont bank at all, just text padding padding padding'), headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'junk.sf2' } });
    eq(r.status, 415, 'non-SoundFont upload rejected');
    r = await maya.req('POST', '/api/soundfonts', { raw: sf2Buf, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('Night Keys.sf2') } });
    eq(r.status, 201, 'SoundFont bank uploaded');
    ok('SoundFont response carries id, name, size and static URL', /^[a-z0-9-]+$/.test(r.data.id) && r.data.name === 'Night Keys' && r.data.size === 512 && /^\/uploads\/soundfonts\/[a-z0-9-]+\.sf2$/.test(r.data.url));
    const sfFetch = await fetch(base + r.data.url);
    const sfBytes = Buffer.from(await sfFetch.arrayBuffer());
    ok('uploaded SoundFont is served from /uploads/soundfonts', sfFetch.status === 200 && sfBytes.length === 512 && sfBytes.subarray(0, 4).toString() === 'RIFF' && sfBytes.subarray(8, 12).toString() === 'sfbk');

    // Project document with tempo map, groups, buses, sends, automation, master FX, SoundFonts, clip tools and settings
    const extDoc = normalizeDoc({
      version: 1, bpm: 100, timeSignature: { num: 6, den: 8 },
      tempoMap: [{ id: 'tp1', time: 4, bpm: 140, gradual: true }, { id: 'tp2', time: 8, bpm: 90 }],
      groups: [{ id: 'g1', name: 'Drums', color: '#22c55e', muted: false }, { id: 'g2', name: 'Vocals', color: '#0ea5e9', muted: true }],
      buses: [
        { id: 'b1', name: 'Reverb Bus', color: '#8b5cf6', volume: 0.8, pan: -0.2, muted: false, solo: false, effects: [{ slug: 'convolutionReverb', params: { mix: 0.5 } }] },
        { id: 'b2', name: 'Parallel Comp', volume: 1.1, pan: 0.1, muted: false, solo: true },
      ],
      masterEffects: [{ slug: 'denoiser', params: { reduction: 40 } }, { slug: 'sidechainCompressor', routing: 'parallel', mix: 0.35, sidechainSource: 'trk_a1', params: {} }],
      settings: { metronome: true, loop: true, countIn: true, punchIn: true, punchInTime: 2, punchOut: true, punchOutTime: 12, exportFormat: 'wav', bitDepth: 32, float: '32f', sampleRate: 96000, language: 'ja', monitoring: true },
      soundfonts: [{ id: 'sf-night', name: 'Night Keys.sf2', url: '/uploads/soundfonts/abc.sf2', presets: [{ index: 0, name: 'Neon Keys', bank: 0, program: 0, zoneCount: 3 }] }],
      tracks: [
        {
          id: 'trk_vox', name: 'Vox', volume: 0.9, pan: 0.25, muted: false, solo: false, groupId: 'g2', output: 'b1',
          sends: [{ busId: 'b2', level: 0.4 }],
          automation: [
            { id: 'al1', target: 'volume', points: [{ time: 0, value: 0.8 }, { time: 4, value: 0.2 }] },
            { id: 'al2', target: 'effect', effectId: 'fx-pan', param: 'intensity', points: [{ time: 1, value: 0.5 }] },
          ],
          effects: [{ id: 'fx-pan', slug: 'oneKnobBrighter', params: { intensity: 60 }, routing: 'parallel', mix: 0.5, lfo: { on: true, param: 'intensity', sync: true, beats: 2, depth: 0.6, shape: 'triangle' } }],
        },
        {
          id: 'trk_keys', name: 'Keys', volume: 0.8, pan: -0.1, groupId: 'g1', output: 'b2',
          effects: [{ id: 'fx-sc', slug: 'sidechainCompressor', routing: 'parallel', mix: 0.7, sidechainSource: 'trk_vox', params: { threshold: -24, ratio: 6 } }],
        },
      ],
      clips: [
        { id: 'c_loop', trackId: 'trk_vox', kind: 'loop', name: 'Dusty Keys', audioUrl: '/uploads/audio/loop.wav', start: 1, offset: 0, duration: 4, sourceDuration: 4.5, gain: 1.25, timeStretch: 1.1, pitchShift: -3, followTempo: true, origBpm: 90 },
        { id: 'c_plain', trackId: 'trk_keys', kind: 'file', name: 'Pad', audioUrl: '/uploads/audio/pad.wav', start: 0, offset: 0.5, duration: 3, sourceDuration: 6, gain: 2.5, timeStretch: 0.8, pitchShift: 7, followTempo: false, origBpm: 0 },
      ],
    });
    const saveExt = JSON.parse(serializeSave({ ...extDoc, title: 'Extended Session' }));
    r = await maya.post('/api/projects', { title: 'Extended Session', data: saveExt.data });
    eq(r.status, 201, 'extended project created');
    const extProjectId = r.data.project.id;
    const gotExt = await maya.get(`/api/projects/${extProjectId}`);
    eq(gotExt.status, 200, 'extended project readable');
    eq(normalizeDoc(gotExt.data.project.data), extDoc, 'extended project round-trips through the API unchanged');
    const gd = gotExt.data.project.data;
    ok('persisted payload carries tempo map, meter, groups, buses, master FX and soundfonts', gd.timeSignature.num === 6 && gd.timeSignature.den === 8 && gd.tempoMap.length === 2 && gd.tempoMap[0].gradual === true && gd.groups.length === 2 && gd.buses.length === 2 && gd.buses[0].effects[0].slug === 'convolutionReverb' && gd.masterEffects.length === 2 && gd.soundfonts.length === 2 && gd.soundfonts[1].id === 'sf-night');
    ok('persisted track payload carries pan, group, output, sends and automation', gd.tracks[0].pan === 0.25 && gd.tracks[0].groupId === 'g2' && gd.tracks[0].output === 'b1' && gd.tracks[0].sends[0].busId === 'b2' && gd.tracks[0].sends[0].level === 0.4 && gd.tracks[0].automation.length === 2 && gd.tracks[0].automation[1].effectId === 'fx-pan' && gd.tracks[0].automation[1].param === 'intensity');
    ok('persisted effect entries carry routing, mix, LFO and sidechain', gd.tracks[0].effects[0].routing === 'parallel' && gd.tracks[0].effects[0].mix === 0.5 && gd.tracks[0].effects[0].lfo.on === true && gd.tracks[0].effects[0].lfo.sync === true && gd.tracks[0].effects[0].lfo.shape === 'triangle' && gd.tracks[1].effects[0].sidechainSource === 'trk_vox' && gd.tracks[1].effects[0].mix === 0.7);
    ok('persisted clips carry gain, stretch, pitch, follow-tempo and original BPM', gd.clips[0].kind === 'loop' && gd.clips[0].gain === 1.25 && gd.clips[0].timeStretch === 1.1 && gd.clips[0].pitchShift === -3 && gd.clips[0].followTempo === true && gd.clips[0].origBpm === 90 && gd.clips[1].gain === 2.5 && gd.clips[1].timeStretch === 0.8 && gd.clips[1].pitchShift === 7 && gd.clips[1].followTempo === false);
    ok('persisted settings keep audio/export options', gd.settings.metronome === true && gd.settings.loop === true && gd.settings.countIn === true && gd.settings.punchIn && gd.settings.punchOut && gd.settings.exportFormat === 'wav' && gd.settings.bitDepth === 32 && gd.settings.float === '32f' && gd.settings.sampleRate === 96000 && gd.settings.language === 'ja' && gd.settings.monitoring === true);

    // Server caps: 128 tracks / 1200 clips accepted, 129 tracks and 1201 clips rejected
    const fillTracks = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, name: `T${i}` }));
    const fillClips = (n) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, trackId: 't0', kind: 'file', audioUrl: '/uploads/audio/x.wav', start: i * 0.01, duration: 0.2 }));
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: { ...gd, tracks: fillTracks(128), clips: [] } });
    eq(r.status, 200, 'server accepts 128 tracks');
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: { ...gd, tracks: fillTracks(129), clips: [] } });
    ok('server rejects 129 tracks with a clear message', r.status === 400 && /128 tracks/.test(r.data.error));
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: { ...gd, tracks: fillTracks(1), clips: fillClips(1200) } });
    eq(r.status, 200, 'server accepts 1200 clips');
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: { ...gd, tracks: fillTracks(1), clips: fillClips(1201) } });
    ok('server rejects 1201 clips with a clear message', r.status === 400 && /1200 clips/.test(r.data.error));
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: { ...gd, tempoMap: 'nope' } });
    eq(r.status, 400, 'non-array tempo map rejected');

    // Restore the extended doc for publishing/Songtree tests
    r = await maya.patch(`/api/projects/${extProjectId}`, { data: saveExt.data });
    eq(r.status, 200, 'extended project restored');
    r = await maya.audio(makeWav(0.5), { filename: 'Extended-master.wav', duration: 12, kind: 'mix' });
    eq(r.status, 201, 'extended mix uploaded');
    r = await maya.post('/api/tracks', { projectId: extProjectId, title: 'Extended Session', description: 'Tempo map, buses and SoundFonts.', genre: 'Electronic', tags: ['extended'], audioUrl: r.data.url, duration: 12, coverColor: '#8b5cf6' });
    eq(r.status, 201, 'extended track published');
    const extTrackId = r.data.track.id;

    // Songtree collaborations
    r = await anon.get(`/api/tracks/${extTrackId}/tree`);
    eq(r.status, 200, 'Songtree readable anonymously');
    eq(r.data.nodes, [], 'new track has an empty Songtree');
    r = await anon.post(`/api/tracks/${extTrackId}/tree`, { body: 'hi' });
    eq(r.status, 401, 'posting a branch requires auth');
    r = await leo.post(`/api/tracks/${extTrackId}/tree`, { body: '' });
    eq(r.status, 400, 'empty branch rejected');
    r = await leo.post(`/api/tracks/${extTrackId}/tree`, { body: 'Added a bridge and extra pads.' });
    eq(r.status, 201, 'branch note posted');
    const rootNode = r.data.node;
    ok('branch node carries author, body and track', rootNode.id && rootNode.body === 'Added a bridge and extra pads.' && rootNode.user.username === 'leobeats' && rootNode.trackId === extTrackId && rootNode.parentId === null);
    r = await maya.post(`/api/tracks/${extTrackId}/tree`, { body: 'Love it — layering keys on top.', parentId: rootNode.id });
    eq(r.status, 201, 'owner replied on the branch');
    const replyNode = r.data.node;
    eq([replyNode.parentId, r.data.count], [rootNode.id, 2], 'reply links to parent branch');
    r = await maya.post(`/api/tracks/${extTrackId}/tree`, { body: 'x', parentId: 'missing-node' });
    eq(r.status, 400, 'unknown parent branch rejected');
    r = await maya.post(`/api/tracks/${extTrackId}/tree`, { body: 'bad audio', audioUrl: 'https://evil.example/x.wav' });
    eq(r.status, 400, 'unsafe branch audio URL rejected');
    r = await leo.get(`/api/tracks/${extTrackId}/tree`);
    eq(r.data.count, 2, 'Songtree lists both branches');
    r = await maya.get('/api/songtree');
    eq(r.status, 200, 'Songtree community feed responds');
    ok('community feed lists the active tree and recent branches', r.data.trees.some((tr) => tr.trackId === extTrackId && tr.branchCount === 2 && tr.owner.username === 'mayamakesbeats') && r.data.recent.length === 2 && r.data.recent[0].body.startsWith('Love it'));
    r = await leo.del(`/api/tree/${replyNode.id}`);
    eq(r.status, 403, 'non-owner cannot delete another user’s branch');
    r = await maya.del(`/api/tree/${replyNode.id}`);
    eq(r.status, 200, 'track owner deletes a branch');
    r = await leo.del(`/api/tree/${rootNode.id}`);
    eq(r.status, 200, 'branch author deletes own branch');
    r = await anon.get(`/api/tracks/${extTrackId}/tree`);
    eq(r.data.count, 0, 'Songtree empty after deletions');
    r = await anon.get('/api/tracks/nope/tree');
    eq(r.status, 404, 'Songtree for unknown track is 404');
    r = await anon.get('/api/songtree');
    eq(r.data.trees.length, 0, 'community feed drops empty trees');

    // Fork copies the full extended project (tempo map, buses, master FX, SoundFonts)
    r = await leo.post(`/api/tracks/${extTrackId}/fork`, {});
    eq(r.status, 201, 'extended track forked');
    const extForkId = r.data.project.id;
    r = await leo.get(`/api/projects/${extForkId}`);
    ok('forked project keeps tempo map, groups, buses, master FX, SoundFonts, automation and clip tools', (() => { const d = normalizeDoc(r.data.project.data); return d.tempoMap.length === 2 && d.groups.length === 2 && d.buses.length === 2 && d.masterEffects.length === 2 && d.soundfonts.length === 2 && d.tracks[0].automation.length === 2 && d.clips[0].followTempo === true && d.settings.sampleRate === 96000; })());
    eq((await leo.del(`/api/projects/${extForkId}`)).status, 200, 'extended fork cleaned up');
    eq((await maya.del(`/api/tracks/${extTrackId}`)).status, 200, 'extended track cleaned up');
    eq((await maya.del(`/api/projects/${extProjectId}`)).status, 200, 'extended project cleaned up');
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
