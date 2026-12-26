# BandCraft — full-stack music studio

![Status: unfinished work in progress](https://img.shields.io/badge/status-unfinished%20%C2%B7%20work%20in%20progress-orange)
![Release: v0.01.beta](https://img.shields.io/badge/release-v0.01.beta-red)
![Stack: React 19 · Vite 8 · Express 5 · SQLite](https://img.shields.io/badge/stack-React%2019%20%C2%B7%20Vite%208%20%C2%B7%20Express%205%20%C2%B7%20SQLite-blue)

BandCraft is a browser multitrack studio, a social music community and a real backend. It has its own brand and logo (`#f12c18` red, BandCraft Sans, dark Hot Now feed, white top bar, mobile bottom nav), and every button talks to this project's own API — there is no demo or seed data.

## Screenshots

### Desktop Studio

![BandCraft Studio desktop timeline with audio clip and clip actions](docs/screenshots/studio-desktop.jpg)

### Mobile Studio

<p align="center">
  <img src="docs/screenshots/studio-mobile.jpg" alt="BandCraft Studio mobile layout with compact toolbar and timeline" width="360" />
</p>

### Effects & presets

![BandCraft Add Effect picker with 124 effects](docs/screenshots/effects-picker.jpg)

### Virtual Instruments

![BandCraft Virtual Instruments panel with piano keys, Smart Chords and Arpeggiator](docs/screenshots/instruments.jpg)

### Flayr Tune

![Flayr Tune pitch correction editor inside BandCraft](docs/screenshots/flayr-tune.jpg)

## Project status — unfinished

**BandCraft is an unfinished work in progress.** It is a local-first, self-hosted prototype that already runs real music-production workflows end to end, but it is not production-hardened and several planned areas are still incomplete.

**Current release:** [`v0.01.beta`](https://github.com/kangleiamv/bandcraft/releases/tag/v0.01.beta) — the first beta snapshot.

**Working today**

- Full studio: multitrack timeline with real decoded waveforms, clip editing, undo/redo, autosave, and responsive mobile/desktop layouts.
- Real Web Audio DSP: effects, virtual instruments, SoundFonts, MIDI editing, AutoPitch, Vocal Tune Studio, Flayr Tune, WAV/AIFF/FLAC mixdowns and stems, project bundles and MIDI exchange.
- Own backend: Express 5 + `node:sqlite` auth, projects, uploads, publishing, community feed, Songtree branches, and health/backup tooling.
- Automated checks: API suite (856 assertions), Flayr Tune DSP suite (141 checks), plus standalone FLAC and key-detection checks.

**Unfinished / not yet done**

- **Production hardening:** no password reset or email verification, no rate limiting or abuse controls, no moderation/reporting tools, no managed migrations beyond the v1 schema bootstrap, and no CI/deployment configuration in this repository.
- **Collaboration:** Songtree is asynchronous branching; real-time multiplayer editing and live jam sessions are not implemented.
- **Audio gaps:** Neural Amp Modeler / TONE3000 inference, VST3/AU plug-ins, MP3/OGG mixdown encoding and server-side audio rendering are not bundled.
- **Mobile polish:** the studio and modals are responsive and tuned for phones, but deep editing (trim, fades, MIDI piano roll) is still easier with a pointer/keyboard, and OS drag-and-drop of audio files is mostly desktop-only.
- **UI and localization:** studio chrome supports 8 languages, while social pages and some modal copy are English-only; accessibility and touch targets still need a systematic pass.
- **Testing:** API/DSP checks are automated, but there is no committed browser E2E or visual-regression suite yet.

Treat the repository as an experimental build and back up anything important rather than relying on it as your only studio or data store.

## Quick start

```bash
pnpm install
pnpm build        # bundles the React app into dist/
pnpm start        # serves the app + API on http://localhost:8788
```

Open http://localhost:8788, press **Sign up free** and create an account. Everything (users, sessions, projects, uploads, SoundFonts, posts, Songtree branches) is stored on disk under `server/data/`, which is created on first run.

For development with hot reload:

```bash
pnpm dev:server   # API + production files on :8788
pnpm dev:web      # Vite dev server on :5173 (proxies /api and /uploads to :8788)
```

Run the API test suite (starts its own server on a free port with a throwaway data directory):

```bash
pnpm test:api
pnpm test:dsp   # Flayr Tune DSP suite (ported from Flayr Tune's engine tests)
```

Requirements: Node 26 + pnpm (uses the built-in `node:sqlite` module; no native builds, no ffmpeg).

## Configuration

| Variable      | Default            | Purpose                                            |
| ------------- | ------------------ | -------------------------------------------------- |
| `PORT`        | `8788`             | HTTP port for `server/index.js`                    |
| `BL_DATA_DIR` | `server/data`      | Where SQLite + uploaded audio, images and SoundFonts are written |

## Database

All persistent state lives in SQLite via Node's built-in `node:sqlite` (`server/data/bandlab.sqlite`, or `$BL_DATA_DIR/bandlab.sqlite`). The schema lives in `server/schema.sql` (version 1) and is applied idempotently on boot, so existing data directories upgrade in place without losing rows. WAL mode, foreign keys and a busy timeout are enabled. Tables: `users`, `sessions`, `user_preferences`, `projects`, `audio_assets`, `tracks`, `likes`, `comments`, `follows`, `posts`, `post_likes`, `notifications`, `songtree_nodes` and `schema_migrations`.

Account data, projects, published tracks, social graph, Songtree and per-user UI preferences (player volume, dismissed promo) are stored in SQLite; uploads live under `data/uploads`. Guests fall back to localStorage for UI preferences, and signed-in accounts sync them through `GET/PATCH /api/me/preferences`.

```bash
pnpm db:info      # schema version, file size, row count per table
pnpm db:check     # integrity_check + foreign_key_check
pnpm db:backup    # consistent online snapshot (VACUUM INTO) in data/backups/
```

Every command accepts `--data-dir <dir>` (or honours `BL_DATA_DIR`) and `--json`; `backup` accepts an optional destination file. `GET /api/health` reports database engine, schema version, table count and size.

## What is real

- **Accounts** — signup, login, logout, 30-day HTTP-only session cookie, scrypt-hashed passwords, profile editing (name, bio, location, avatar color, uploaded avatar image).
- **Studio shell** (`/studio`) — mobile-first full-screen studio with a header, transport, a horizontally scrollable toolbar, a **More tools** menu (Mixer, Tempo & Meter, Loop Browser, Live Performance, Analyzer & Tuner, Songtree, Export hub, Audio Settings, language picker) and an `Add track` chooser (**Record a take, Import audio, Virtual Instruments, Beat Maker, Empty audio track**). Project state is stored in the project `data` JSON, autosaved to SQLite, guarded by 1,000-step undo/redo history per project, and exported as real files.
- **Multitrack timeline** — up to **128 tracks**, **1,200 clips**, **4,096 MIDI notes per clip**, real audio and instrument lanes, clip drag, edge trim, split, duplicate, delete, **fade-in / fade-out handles** on the selected audio clip (with shaded fade regions on every clip), snap-to-grid, zoom (7 levels), ruler scrubbing, per-clip waveform peaks/roll preview, drop audio files anywhere, keyboard shortcuts and `Ctrl/Cmd+S`.
- **Clip Tools** — select any audio or MIDI clip and open **Clip Tools** from the floating clip bar:
  - **Level** — clip gain `0–4×` (`−∞…+12 dB`) and **Normalize audio** to a −1 dBFS peak (raises gain or re-encodes very quiet audio and uploads the normalized WAV).
  - **Fades** — per-clip **fade in** and **fade out** (`0 s … clip length`, 10 ms steps; Alt-drag for 1 ms on the timeline handles). Fade in + fade out share at most the whole clip; trims, stretch changes and splits keep the fades inside the window (outer fades stay on the first/last piece). Fades are shaded on the timeline, dragged by round handles on the selected clip's top edge (double-click a handle to reset), and rendered as exact gain ramps in live playback and mixdown/stems.
  - **Time & pitch** — **Time Stretch** (`0.25×–4×`, pitch preserved, clip resizes on the timeline) and **Pitch Shift** (`±24 st`) rendered in the transport and mixdown.
  - **Tempo** — **Follow project tempo** with an original BPM: clips stretch in real time whenever the base tempo or a tempo-map point changes.
  - **Auto Split** — onset detection slices a clip into separate clips at detected transients (one undo step).
- **Tempo, meter & transport** — **Tempo & Meter** dialog with base BPM (`40–240`), preset and custom time signatures (2/4, 3/4, 4/4, 5/4, 6/8, 7/8, 9/8, 12/8, 2/2, 3/8 and custom), and up to **64 tempo-map points** that are instant or **gradual ramps**. The transport, ruler, metronome click, Space-bar count and loop/project end all use the tempo map. **Audio Settings** persist **metronome** (audible click with accented beat 1), **count-in**, **loop playback**, **punch in/out** times, **input monitoring**, input/output device preferences, export defaults and language; a **Punch** toolbar button, count-in and monitoring are wired into the Record dialog.
- **Mixer, routing, automation & real-time effects control** —
  - **Channel strips** per track: volume (up to 120%), pan, mute/solo, **group** assignment, **output routing** (Master or any bus), **aux sends** to buses, and the track's effect count.
  - **Up to 32 groups** (rename, mute, delete) and **up to 24 aux buses** (rename, mute/solo, pan, volume, own effect chain, delete). Buses and master carry their own effect chains.
  - **Automation** per track: up to 24 lanes and 256 points per lane for volume, pan, or any float effect parameter. Each point carries the **shape of the segment that starts at it** — **Linear** (power curve, straight at 50% tension), **Square** (holds, then jumps at tension % of the segment), **Smooth** (normalised smoothstep whose steepness follows tension) or **Stairs** (2–16 equal steps set by tension) — with **Tension 0–100**. Volume/pan curves are scheduled natively on the Web Audio params (curved segments sampled into fine ramps; square/stairs placed as true stepped jumps), effect lanes are sampled on the offline render grid, and live playback follows the same `automationValueAt` curve. Shapes persist per point, coalesce in undo, and are rendered in mixdown WAV/AIFF/FLAC and stems; lanes can be added, edited and deleted.
  - **Advanced effect routing** on every pedal (track, bus or master): **Serial / Parallel**, parallel **Blend**, **Sidechain** key from the other tracks for ducking effects, and an **LFO** with target parameter, shape (sine/triangle/square/saw), rate or beat division, optional **tempo sync**, depth and on/off. All of it persists on the effect entry and runs in live playback and offline mixdown.
- **Virtual instruments & MIDI** — BandCraft's instrument tracks built on a real Web Audio synthesis engine:
  - **Catalog** — **514 playable instruments** across 12 families, including **39 drum kits**, 469 synth voices, 6 SoundFonts and the flagship **Evolution One** polysynth (five-voice unison, sub, FM bite, dual filter, morphing XY Smart Chords, Attack/Release/Tone/Glide). Search, family filter and recent-use sorting in the **Instruments** panel; every instrument has its own synthesis patch (multi-layer oscillators, additive harmonics, FM, wavetables, noise, filters, envelopes and drum voice recipes) and that full layer stack is honored by the audio engine — no sample mocks. Choosing an instrument converts an audio track to an instrument track.
  - **SoundFonts (SF2)** — a real SoundFont 2 parser (RIFF/sfbk, sdta/smpl + pdta phdr/pbag/pgen/inst/ibag/igen/shdr) with **6 built-in SF2 presets** and **upload for `.sf2` banks** (up to 32 MB, 24 per project). Presets are playable by the shared instrument scheduler; loaded banks are stored in `doc.soundfonts` and tracks keep their SoundFont preset reference.
  - **Playing** — computer keyboard **Musical Typing** (`A W S E D F T G Y H U J K O L P`, `Z/X` octave, `Shift` sustain), on-screen piano keys, **16 named drum pads**, MIDI recording, and real **Web MIDI** input device selection.
  - **Smart Chords & Arpeggiator** — key/scale Smart Chords with an XY voicing pad (3–5 note voicings), and an Arpeggiator (Up, Down, Up-Down, Down-Up, Random) with Latch, note rate incl. triplets, note length and swing.
  - **Live Performance** — dedicated performance modal with track selector (instrument track or preview bus), instrument picker, octave shift, velocity, sustain (hold), **Keys / Pads** surfaces, panic and computer-keyboard mapping. Notes run through the track's real instrument, volume, routing and effect chain.
  - **MIDI Editor** — record notes from keyboard/pads/MIDI, then edit in the piano roll: draw/select, double-click add/remove, drag, resize, multi-select, velocity mode + lane + Randomize, Quantize (incl. triplets), Humanize, Legato, Transpose ±1/±12, Fold, smart scale, Copy/Cut/Paste, Undo/Redo, preview playback, zoom. Clips persist as `clip.kind: 'midi'` with `clip.notes`.
- **AutoPitch** — per-audio-track vocal pitch correction rebuilt as a real AudioWorklet DSP chain (`bl-autopitch`): nearest-scale snapping, retune speed/amount, formant handling and stacked harmony voices. 24 presets, 4 categories, 12 keys, 14 scales, custom scale pad, 3 algorithms, Level, Harmony Mix and **AutoKey** detection. Configuration persists per track and runs in monitoring, playback and mixdown.
- **Vocal Tune Studio** — per-clip vocal and audio tuning with auto/manual pitch and timing correction for any material. Full editor with piano-roll pitch grid or timing lane, analysis (pitched notes or timing slices), auto key/scale snapping, manual semitones, drag/delete, per-note Retune Time (0–200 ms), Retune Amount, Volume, Formant corr., Vibrato (rate/depth) and Time offset; A/B preview, Undo/Redo, zoom and shortcuts. Runs a pure-JS PSOLA engine (`vocalTuneDSP.js`), and tuning is used by editor preview, transport and mixdown.
- **Flayr Tune** — per-audio-track pitch correction with the same UI and DSP logic as [Flayr Tune](https://github.com/FlayrLabs/flayr-tune) by Flayr Labs: the 1200×640 **STUDIO** effect stage with all 13 knobs (Retune Speed, Humanize, Expression, Natural Vibrato, Formant Shift, Transpose, Concert A, Tracking, Vibrato Rate/Depth/Delay, Mix, Output), Key and 13-scale selector, Input type, Formant and **MIDI** target toggles, **LIVE** low-latency mode, **GRAPH** hand-drawn pitch editor with captured input trace, note strip, wheel/zoom navigation and note editing, **LEARN KEY**, **STUDIO** / **LIVE** meter and readouts, all 8 factory presets, and Undo/Redo. The DSP is a JavaScript/Web Audio port of `TuneEngine.h` (`flayrTuneWorklet.js`, worklet `bl-flayr-tune`): YIN pitch detection, TD-PSOLA studio resynthesis, pitch-synchronous live delay-line shifter with LPC formant split, retune/humanize/expression/natural vibrato/transpose/graph target model and Krumhansl key learning. Config, graph edits and the compact captured input trace persist per audio track in `tracks[].flayrTune`, and correction runs live (monitoring, playback) and in offline mixdowns with latency compensation. Licensed AGPL-3.0-or-later, see [Third-party notices](THIRD_PARTY_NOTICES.md).
- **Audio effects** — real Web Audio processing:
  - **Catalog** — **124 visible effects** across 17 groups plus 5 hidden legacy effects kept for old projects/presets, and **245 factory presets** in 12 groups. 78 effects follow the reference engine's v10.2.35 catalog metadata, including **Denoiser, Dynamic EQ, Convolution Reverb, Sidechain Compressor**, amps/cabs (Guitar Amp, Multi Amp Pro with 29 amp models, Guitar/Multi Cab with IR-style speaker simulations), Multi-Band Comp, Noise Gate, DeEsser, Bitcrusher/Lo-Fi distortion, Auto-Wah/Auto-Filter, Gater, delays, modulation, pitch shifters, spring/univerb/hybrid reverbs, EQs and utility effects. The other **46 effects** are the **Honeydew** pack (its own picker group, 480 parameters, all unlocked).
  - **Honeydew effect pack** — a JavaScript/Web Audio port of the open-source [Honeydew](https://github.com/daijro/honeydew) studio effects (Rust, GPL-3.0-or-later): **39 Live DSP kernels** compiled into one `hd-fx` AudioWorklet managing their own state, delay lines, filters and envelopes — Equalizer, Graphic EQ, Tuned EQ, Filter, Leveler, Compressor, Limiter (new + legacy), Lemon Limiter (compressor/gate/limiter), Distortion, Multi FX, AutoDuck (new + legacy), Tremolo, Chorus, Phaser, Stereoizer, Spreader, Spacer, Gate, Tape Delay, Trance Delay, Flanger, Wow/Flutter, Reverb / Reverb 2 / legacy Reverb, Lemon Reverb, Multi-Band Compressor, Dynamic EQ, De-Esser, Denoiser, Comb Filter, Waveshaper, Tape Stop, Half-Time, Modulator (self-modulating envelope/LFO/random drive), Pitcher and Pitcher 2. **`Tuner` and `Analyzer`** are honest pass-through utility inserts (the app's live tuner and analyzer remain in their dedicated modal). **Five MIDI note effects** — Note Echo, Transpose, Randomizer, Scale and Arpeggiator (24 order modes, held-chord stepping, gate/swing/repeats/two layers) — transform notes offline in the scheduler for both playback and mixdown. Mode-dependent parameters are hidden like in Honeydew's panels, all values are stored in human units in the project doc, and every kernel runs live and in `OfflineAudioContext` mixdowns.
  - **Studio UI** — searchable preset library with group chips (Add/Replace), Add Effect picker with search across the catalog, stompbox-style pedal cards (knobs, faders, switches, selects, EQ response graph, compressor meters, amp/cab controls, one-knob pedals), bypass, remove, clear, reorder, info popovers, live `n/20` count. Every effect and preset is unlocked for all users.
  - **Engine rules** — up to **20 effects per track/bus/master**; chains, advanced routing, sidechain and LFO settings persist in the project doc, undo/redo, reload, publish and remix/fork. The transport wires clips → track automation/volume/pan → effect chain → group/aux/monitoring mix → bus chain → master chain and updates live while playing. Custom AudioWorklets handle sample-level algorithms (pitch shift, octave, bitcrusher, reverser, auto-wah, auto-filter, expander/gate, pumper, ducker, transient shaper, denoiser, dynamic EQ, sidechain compressor, LFO modulation, plus the 39 Honeydew kernels); reverbs/cabinets use procedural impulse responses.
- **Beat Maker** — step sequencer with 4 groove kits (Boom Bap, Trap, House, Lo-Fi), bars (1/2/4), **1/16, 1/8, 1/8T and 1/16T grids**, key, **swing 0–75%** (disabled on triplet grids), per-row custom sample upload, clear grid, preview and add to project. Each groove has its own real sound design — drum tuning, decay and drive, hat material, bass oscillator/filter, keys voicing (EP, bells, stabs, lo-fi), pluck timbre, delay character and master tone/compression — used by the renderer. Every hit is synthesized (or replaced by the uploaded sample) and rendered offline at project tempo to a real audio clip; each step starts on its beat, and the tail remains in the file.
- **Loop Browser** — 27 built-in stereo loops across 9 genres (Lo-Fi, Hip-Hop, House, Techno, Funk, Rock, Jazz, Latin, Ambient) with search, genre tabs, audition preview, and **Add to timeline**; inserted loops carry `followTempo` and stretch to the project BPM.
- **Analyzer & Tuner** — live **2D spectrum** (log-frequency bars) and **3D waterfall** canvas fed by a microphone/line source or by rendering the current project mix; plus a chromatic **tuner** (YIN-style pitch detection) showing note, Hz, cents and a needle. **Detect key** estimates the project mix's key and scale from a Krumhansl–Kessler pitch-class profile (Hann-windowed FFT peaks from C2 to B6, 24 turned major/minor profiles, Pearson correlation), reporting the key, fit %, runner-up and whether it is confident (r ≥ 0.7, ≥ 0.05 clear of the runner-up and a solid major/minor third; a bare fifth reads as unsure, silence as no key). Works on desktop and mobile.
- **Library import & project/MIDI exchange** — import audio via drag-drop, picker or the Export hub's Audio & sound library; loop browser shortcut there too. The **Export hub** handles:
  - **Mixdown** — WAV in **16/24/32-bit PCM or 32/64-bit float**, 16-bit **AIFF**, and lossless **FLAC 16/24-bit** at **44.1/48/96/192 kHz**, all encoded in-browser without ffmpeg. The FLAC encoder (`src/studio/flacEncoder.js`) is a pure-JS port of Honeydew's FLAC writer: 4096-sample frames, FIXED/LPC prediction, Rice coding with partition search and escape, stereo mid/side + left/side + right/side decorrelation, CRC-8/CRC-16 and Vorbis-comment tags.
  - **Stems ZIP** — master plus one stem per audible track, rendered with the same full mix engine and bundled in a STORE ZIP.
  - **Project bundle `.bcproj`** — ZIP with the project doc plus every uploaded audio file; importing uploads assets and restores the project as one undo step (legacy `.blproj` bundles still import).
  - **MIDI export/import** — Standard MIDI File with tempo/meter meta events and all MIDI clips as tracks; import creates instrument tracks at the playhead (format 0/1, running status, tempo changes, multi-track).
  - **Remember as default** — stores format, depth and sample rate in project settings.
- **Songtree** — branching collaboration on published tracks: start branches, threaded replies, delete, optional branch audio upload, community feed of active trees and latest branches. Persisted server-side with up to 200 branches per track; exposed in the Studio modal, the Songtree community tab and the **Songtree** panel on every published track page.
- **Localization** — Studio primary chrome/labels localized in **8 languages** (English, Español, Português, Français, Deutsch, 日本語, 한국어, 中文), selectable from More tools or Audio Settings and saved in project settings.
- **Recording & audio settings** — real microphone capture with MediaRecorder/Web Audio, live input level meter, input-device enumeration/refresh, monitoring, count-in (1+ bars), punch-in/punch-out with automatic stop, 3-minute limit, AutoPitch monitor path and upload of the take into the project. Physical USB/multi-channel interfaces and multi-track simultaneous capture depend on browser/OS Web Audio capabilities; device lists are real when exposed by the browser.
- **Publishing & community** — publish a mixdown with title, genre, tags, description, cover art and optional auto-post; update an existing published track; delete. Hot Now / Fresh Drops / Most Played discover feed, community feed (posts, hashtags, track attachments, likes, delete, Latest/Following), Explore search, track pages (play counts, likes, comments, remix/fork, Songtree), artist profiles, Library, Notifications and a global player dock.
- **Backend** — Express 5 + `node:sqlite`, file-backed uploads, WAV validation, SoundFont validation, SQLite foreign keys/cascades, schema-level migration tracking, database health/backup tooling, 856-assertion end-to-end API suite (`pnpm test:api`, including Honeydew catalog, encoding, kernel, note-effect and Flayr Tune persistence checks) plus the Flayr Tune DSP suite (`pnpm test:dsp`, 141 checks ported from Flayr Tune's `engine_test.cpp`).

### How audio works without ffmpeg

- Uploaded clips and mixdowns are PCM `.wav` files (`express.raw` → validated WAV header → stored under `data/uploads/audio/`); SoundFont `.sf2` banks are stored under `data/uploads/soundfonts/`.
- Decoding, waveform peaks, normalize, time stretch, pitch shift, auto-split, AIFF/WAV/FLAC encoding and offline mixdown all run in the browser with `AudioContext` / `OfflineAudioContext` / pure JS encoders (`src/studio/audioTools.js`, `src/studio/flacEncoder.js` + `src/studio/projectFile.js`).
- The mix engine (`src/studio/transport.js`) builds the same graph for live playback and `OfflineAudioContext` rendering: per-clip source buffers (with tuning, stretch, pitch, follow-tempo, gain and fade-in/out ramps), per-track automation (volume/pan/effect params with shaped segments), channel gain/pan, groups, aux sends, buses, parallel/sidechain/LFO effect routing, master chain and a master compressor/limiter. Tempo-map ramps and time signatures drive timing for both.
- Beat Maker patterns and the 514 instruments are synthesised by Web Audio voices (`src/studio/beatmaker.js`, `instruments.js`, `instrumentPatches.js`, `soundfont.js`, `soundfontRegistry.js`). The same scheduler drives preview, live performance, MIDI recording, playback and offline mixdown.
- AutoPitch (`autopitch.js` + `autopitchWorklet.js`), Vocal Tune Studio (`vocalTuneDSP.js`, `vocalTuneAnalysis.js`, `vocalTune.js`) and Flayr Tune (`flayrTuneCatalog.js`, `flayrTune.js`, `fx/flayrTuneWorklet.js`, `FlayrTuneEditor.jsx`, `FlayrGraphEditor.jsx`, `studio-flayrtune.css`) are shared by monitoring, preview, transport and mixdown. Flayr Tune's studio/live processors run inside the `bl-flayr-tune` AudioWorklet, and the same worklet source is evaluated in Node by `tests/flayr.test.mjs`.
- Effects use native Web Audio nodes plus bundled AudioWorklets (`src/studio/fx/worklet.js` and the combined Honeydew `hd-fx` worklet built from `src/studio/fx/hd/` sources in `src/studio/fx/honeydewWorklet.js`) and procedural impulse responses (`src/studio/fx/ir.js`); builders and human-unit parameter encoders in `src/studio/effects.js` / `src/studio/honeydewEffects.js` run live and offline. Honeydew's five MIDI note effects are applied by `src/studio/noteEffects.js` when scheduling MIDI clips and in offline mixdowns.
- Project bundles (`.bcproj`) and stems use a small pure-JS STORE ZIP writer/reader (`src/studio/zip.js`); MIDI uses a pure-JS SMF parser/writer (`src/studio/midiFile.js`).
- Key detection (`src/studio/keyDetect.js`) runs on the rendered mix buffer with a precomputed-twiddle FFT. Standalone checks: `node tests/flac.test.mjs` (FLAC encoder round-trip through an independent in-test decoder) and `node tests/keydetect.test.mjs` (C major / A minor progressions, scales, framed ranges, bare fifth, stereo and silence).

### Honest browser/hardware limits

- **NAM / TONE3000**: Neural Amp Modeler `.nam` inference and the TONE3000 online model library are not bundled (they require a neural inference runtime and a TONE3000 API key). The app does not fake them; the Audio Settings note explains that these and physical USB multichannel, 192 kHz live monitoring and VST3 plug-ins are outside this browser build. The amp/cab effects that are present (Guitar Amp, Multi Amp Pro, Guitar/Multi Cab) are real Web Audio models, and 192 kHz / float depths are real in offline exports.
- **Encoding formats**: mixdown supports WAV (PCM/float), AIFF (16-bit) and FLAC (16/24-bit lossless); MP3 and OGG encoding are not bundled. Audio **import** accepts WAV, MP3, M4A, OGG, WebM, AAC and FLAC and decoded via the browser.
- **Recording hardware**: microphone capture, device enumeration, monitoring, count-in and punch in/out work through standard Web APIs. Simultaneous multi-channel USB recording depends on the OS/browser exposing those inputs; no native driver is installed.
- **Instrument count**: 514 playable instruments = 508 built-in synthesis patches plus 6 built-in SoundFont presets; users can load their own SF2 banks on top. They run inside this Web Audio engine rather than as third-party VST3 binaries.
- **Limits** — 128 tracks, 1,200 clips, 64 tempo-map points, 32 groups, 24 buses, 24 automation lanes per track (256 points each), 20 effects per chain, 24 SoundFonts per project, 1,000 undo steps, 1.8 MB project JSON payload, 80 MB audio upload. These are documented app limits, not paywalls.

## Routes

| Path                | Page                                                        |
| ------------------- | ----------------------------------------------------------- |
| `/`                 | Marketing landing (redirects signed-in users to Hot Now)    |
| `/login`, `/signup` | Auth (supports `?next=` for protected-route redirects)      |
| `/discover/hot-now` | Dark vertical discover feed (also Fresh Drops, Most Played) |
| `/feed`             | Community feed — Latest / Following                         |
| `/explore`          | Search + genre browse (`?q=`, `?genre=`)                    |
| `/library` 🔒       | Projects, Published, Liked songs                            |
| `/track/:id`        | Track page — play, like, comment, remix, share, Songtree    |
| `/notifications` 🔒 | Activity list + unread badge                                |
| `/:username`        | Artist profile, follow, Edit profile (own)                  |
| `/services`         | Overview of every area, wired to live counts                |
| `/studio` 🔒        | Full-screen studio (`/studio?project=<id>`); no site chrome |
| anything else       | Standalone 404                                              |

## API map

All routes live in `server/index.js`; JSON in/out, auth via `bl_session` cookie.

- **Auth** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `PATCH /api/auth/profile`, `POST /api/avatar`, `GET/PATCH /api/me/preferences`
- **Uploads** `POST /api/audio` (raw WAV body; headers `X-File-Name`, `X-Kind: mix|clip`, `X-Duration`), `POST /api/soundfonts` (raw `.sf2` body, max 32 MB)
- **Projects** `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`
- **Tracks** `GET /api/tracks`, `GET /api/tracks/:id`, `POST /api/tracks`, `DELETE /api/tracks/:id`, `POST /api/tracks/:id/play|like|fork|comments`, `GET /api/tracks/:id/comments`, `DELETE /api/tracks/:id/like`, `DELETE /api/comments/:id`
- **Songtree** `GET /api/tracks/:id/tree`, `POST /api/tracks/:id/tree` (`{ body, parentId?, audioUrl? }`), `DELETE /api/tree/:id`, `GET /api/songtree`
- **Feed** `GET /api/feed?tab=latest|following`, `POST /api/posts`, `DELETE /api/posts/:id`, `POST/DELETE /api/posts/:id/like`
- **Social** `GET /api/users/suggestions`, `GET /api/users/:username`, `POST/DELETE /api/users/:username/follow`
- **Activity** `GET /api/notifications`, `POST /api/notifications/read`
- **Discovery** `GET /api/search?q=&genre=`, `GET /api/meta`, `GET /api/me/likes`, `GET /api/health`

## Project layout

```
server/
  index.js        Express app: validation, auth, uploads, Songtree, all API routes, SPA fallback
  schema.sql      SQLite schema (users, sessions, user_preferences, projects, assets, tracks,
                  likes, comments, follows, posts, post_likes, notifications, songtree_nodes)
  db.js           Opens SQLite, applies schema.sql, tracks schema version, dbStats helper
  data/           Created at runtime — SQLite DB + uploads (not shipped)
scripts/
  db.mjs          db:info / db:check / db:backup CLI (honours BL_DATA_DIR)
src/
  pages/          Landing, Auth, Discover, Feed, Explore, Library, Track, Profile,
                  Notifications, Services, StudioStart/StudioPage
  studio/         Studio engine and UI
    useStudioDoc.js       state, history (1,000 steps), autosave, import/export, beat, MIDI record, publish
    Timeline.jsx          timeline, ruler, clips, track headers, clip tools entry, selection bar
    StudioPage.jsx        studio shell, toolbar, More tools menu, all modal wiring
    fx / effects*.js      Web Audio effects builders, catalog (124 effects / 245 presets), model, worklets, IRs
    effectsCatalogHoneydew.js  Honeydew effect pack catalog (46 effects, 480 params, normalized human units)
    honeydewEffects.js    Honeydew human-unit param encoders (39 kernels), Web Audio builders, normalization
    noteEffects.js        Honeydew MIDI note effects (Note Echo, Transpose, Randomizer, Scale, Arpeggiator)
    fx/hd/*.js            Honeydew DSP primitives + 39 live kernel ports (combined by fx/honeydewWorklet.js)
    instruments*.js       instrument catalog (508 patches + SoundFonts), patches, note scheduler
    soundfont*.js         SF2 parser/runtime + registry (6 built-in presets, uploaded banks)
    beatmaker.js          Beat Maker grids, swing, custom samples, offline render
    loops.js              built-in follow-tempo loop bank (27 loops, 9 genres)
    tempo.js              tempo map, time signatures, metronome/bar-beat math
    automation.js         automation lanes/points, curve shapes (linear/square/smooth/stairs) + tension, AudioParam scheduling
    audioTools.js         WAV (PCM/float) + AIFF encoders, normalize, onset detect, slice/resample helpers
    flacEncoder.js        pure-JS FLAC 16/24-bit encoder (FIXED/LPC, Rice, stereo decorrelation, CRCs, Vorbis tags)
    keyDetect.js          Krumhansl–Kessler key/scale estimation from an FFT pitch-class profile
    transport.js          live + OfflineAudioContext mix engine (groups, buses, sends, automation, LFO, sidechain)
    projectFile.js        export option resolution, mixdown/stems encoding, .bcproj bundle encode/decode, remap
    midiFile.js           Standard MIDI File parser/writer
    zip.js                STORE ZIP writer/reader for .bcproj and stems
    i18n.js              8-language dictionary/helpers; I18nContext.jsx
    tuner.js              YIN-style pitch detection for the chromatic tuner
    autopitch*.js / vocalTune*.js  AutoPitch worklet chain + Vocal Tune PSOLA engine & analysis
    flayrTuneCatalog.js / flayrTune.js  Flayr Tune parameters, presets, graph codec + chain/transport helper
    fx/flayrTuneWorklet.js  Flayr Tune engine (TuneEngine.h port) + `bl-flayr-tune` AudioWorklet processor
    FlayrTuneEditor.jsx / FlayrGraphEditor.jsx / flayrCanvas.js  Flayr Tune stage UI, pitch graph editor, canvas helpers
    MixerModal.jsx, TempoMeterModal.jsx, SettingsModal.jsx, ExportModal.jsx,
    LoopBrowserModal.jsx, AnalyzerModal.jsx, LivePerformanceModal.jsx,
    ClipToolsModal.jsx, SongtreeModal.jsx, InstrumentsPanel.jsx, EffectsPanel.jsx,
    BeatMakerModal.jsx, RecordModal.jsx, MidiEditorModal.jsx, AutoPitchPanel.jsx,
    VocalTuneStudio.jsx, PublishModal.jsx, AddTrackModal.jsx, model.js, preview.js, audio.js
  components/     TopBar/MobileNav, GlobalPlayer, CommentsDrawer, TrackCard, CoverArt,
                  Avatar, Logo, Modal
  context/        AuthContext, PlayerContext, ToastContext
  hooks/          usePageTitle
  styles/         theme.css + social/studio/studio-effects/studio-instruments/studio-vocaltune/studio-flayrtune/studio-modals/studio-advanced/studio-mobile
tests/
  api.test.mjs        Isolated end-to-end API suite (856 assertions, `pnpm test:api`)
  flayr.test.mjs      Flayr Tune DSP suite ported from Flayr Tune's `engine_test.cpp` (141 checks, `pnpm test:dsp`)
  flac.test.mjs       FLAC encoder round-trip checks + in-test decoder (`node tests/flac.test.mjs`)
  keydetect.test.mjs  Key detection checks mirroring Honeydew's analysis::key tests (`node tests/keydetect.test.mjs`)
```

## Notes

- `server/data/` is intentionally clean in the delivered tree; the first run creates it. Delete it to reset the instance.
- The BandCraft name, logo, wordmark, backend, schema, studio engine and audio pipeline are original to this project; the layout, colours and interaction patterns follow the classic browser music-studio model. Several DSP/document features are JavaScript ports of [Honeydew](https://github.com/daijro/honeydew)'s Rust logic (Honeydew is GPL-3.0-or-later), rewritten for this codebase and Web Audio graph: the FLAC writer, automation curve shapes with tension, Krumhansl–Kessler key detection, the clip fade model, the 46-effect Honeydew effect pack (39 live AudioWorklet DSP kernels, 2 utility inserts, 5 offline MIDI note effects) and the note-effect scheduling logic. The Honeydew kernels, encoders and note effects were written from the reference behaviour and adapted to the document and processor model rather than copied verbatim.
- Effects follow the reference behaviour (per-track/bus/master chains, 20-effect limit, preset library, pedal UI) without the membership paywall: all 124 visible effects (78 catalog effects + 46 Honeydew effects), the advanced routing/LFO/sidechain controls and all 245 presets are available to every account. The five legacy effects are hidden from the picker but remain renderable in saved projects and presets.
- Flayr Tune (`flayrTuneCatalog.js`, `flayrTune.js`, `fx/flayrTuneWorklet.js`, `flayrCanvas.js`, `FlayrTuneEditor.jsx`, `FlayrGraphEditor.jsx`, `studio-flayrtune.css`) is a JavaScript/Web Audio port of [Flayr Tune](https://github.com/FlayrLabs/flayr-tune) by Flayr Labs (v1.3.1, AGPL-3.0-or-later). Its DSP engine is ported from `Source/TuneEngine.h` and its stage interface, graph editor, parameter model, presets, key learner and test expectations follow `PluginEditor.cpp`, `GraphEditor.cpp`, `PluginProcessor.cpp`, `TuneEngine.h` and `tests/engine_test.cpp`; the code was translated to JavaScript and adapted to BandCraft's document, AudioWorklet and transport model. The plug-in's AGPL-3.0 license text and attribution are in `THIRD_PARTY_NOTICES.md` and `licenses/FlayrTune-AGPL-3.0.txt`.
- Instruments, SoundFonts, AutoPitch, Vocal Tune Studio, Flayr Tune, Beat Maker grids/custom samples, Live Performance, Mixer routing/automation, Analyzer, Loop Browser, Songtree and its branches, all export formats and the 8 languages are unlocked for every account. New state lives in the existing project `data` JSON (`tempoMap`, `timeSignature`, `tracks[].automation`, `tracks[].groupId/output/sends`, `tracks[].flayrTune`, `groups`, `buses`, `masterEffects`, `soundfonts`, `settings`, clip `gain/timeStretch/pitchShift/followTempo/fadeIn/fadeOut`, automation point `shape { kind, tension }`, `clip.vocalTune`, `clip.notes`), so old projects keep loading and publish/fork round-trips preserve everything.
- Instruments and SoundFont presets are original Web Audio synthesis recipes / parsed SF2 data; no third-party sample libraries are bundled.
- Mobile is the primary reference viewport (the studio is tuned for phones first, desktop second); all new modals were checked at 381×632 and desktop widths.

## License

BandCraft is Copyright (C) 2026 CMAISNAM (BandCraft) and licensed under the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later).

- Full license text: [`LICENSE`](LICENSE)
- Third-party notices and attributions: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
- Flayr Tune port license copy (AGPL-3.0-or-later): [`licenses/FlayrTune-AGPL-3.0.txt`](licenses/FlayrTune-AGPL-3.0.txt)
- Honeydew-derived DSP is GPL-3.0-or-later, as described in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

If you modify BandCraft and make it available over a network, AGPL-3.0-or-later requires you to offer the corresponding source code to the users of that service. Review the third-party notices before distributing or publishing the code.
