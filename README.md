# BandLab — rebuilt full-stack

A working rebuild of BandLab: a browser multitrack studio, a social music community and a real backend. The UI follows BandLab's layout and behaviour (logo, `#f12c18` red, BandLab Sans, dark Hot Now feed, white top bar, mobile bottom nav), and every button talks to this project's own API — there is no demo or seed data.

## Quick start

```bash
pnpm install
pnpm build        # bundles the React app into dist/
pnpm start        # serves the app + API on http://localhost:8788
```

Open http://localhost:8788, press **Sign up free** and create an account. Everything (users, sessions, projects, uploads, posts) is stored on disk under `server/data/`, which is created on first run.

For development with hot reload:

```bash
pnpm dev:server   # API + production files on :8788
pnpm dev:web      # Vite dev server on :5173 (proxies /api and /uploads to :8788)
```

Run the API test suite (starts its own server on a free port with a throwaway data directory):

```bash
pnpm test:api
```

Requirements: Node 26 + pnpm (uses the built-in `node:sqlite` module; no native builds, no ffmpeg).

## Configuration

| Variable      | Default            | Purpose                                            |
| ------------- | ------------------ | -------------------------------------------------- |
| `PORT`        | `8788`             | HTTP port for `server/index.js`                    |
| `BL_DATA_DIR` | `server/data`      | Where SQLite + uploaded audio/images are written   |

## What is real

- **Accounts** — signup, login, logout, 30-day HTTP-only session cookie, scrypt-hashed passwords, profile editing (name, bio, location, avatar color, uploaded avatar image).
- **Studio** (`/studio`) — multitrack timeline with audio and virtual-instrument tracks: add/rename/mute/solo/delete track, per-track volume, clip drag, right-edge trim, split, duplicate, delete, undo/redo history, keyboard shortcuts, autosave and `Ctrl/Cmd+S`, real `.wav` import (drag-drop, file picker, or demo-free "Import audio" button), real microphone recording when the browser grants mic access, per-track effects chains (see below), and mixdown to a real 16-bit WAV download. Every **Add track** control (toolbar Track, timeline + Track, Add track row) opens a BandLab-style chooser — **Record a take, Import audio, Virtual Instruments, Beat Maker** or **Empty audio track**. The timeline fills the whole workspace on desktop and mobile (no side Inspector): a **track tools bar** above the timeline keeps **Effects** and **Auto-tune** (AutoPitch) one tap away for the selected track (plus Instruments on instrument tracks), and selecting a clip shows a floating action bar with **MIDI Editor** (MIDI clips) or **Tune** (audio clips), **Split**, **Duplicate** and **Delete**.
- **Virtual instruments & MIDI** — BandLab's instrument tracks rebuilt as a real Web Audio synthesis engine:
  - **Catalog** — **178 playable instruments** across 11 families (17 drum kits, 21 pianos & keys, 24 synths, 14 bass, 14 guitars, 14 strings, 13 brass, 16 winds, 17 mallets & percussion, 16 world, 12 voices), searchable and filterable in the **Instruments** panel (`Add track` / toolbar button). Every instrument has its own synthesis patch (oscillators, wave tables, FM, noise, filters, envelopes, drum voice recipes) — no samples or mocks. Choosing an instrument for an audio track converts it to an instrument track; every track keeps its own instrument and `Attack / Release / Tone / Glide` controls.
  - **Playing** — computer keyboard **Musical Typing** (`A W S E D F T G Y H U J K O L P` for pads/notes, `Z/X` octave, `Shift` sustain), on-screen piano keys or **16 named drum pads** for kits, and real **Web MIDI** input device selection. Same engine as playback.
  - **Smart Chords & Arpeggiator** — Smart Chords locks playing into the chosen key & scale with an XY voicing pad (3-note triads → richer 4–5 note voicings), and the Arpeggiator turns held keys into patterns (Up, Down, Up-Down, Down-Up, Random) with Latch, Rate (`1/4`…`1/32` including triplets), Note Length and Swing.
  - **MIDI recording & editor** — record from the keyboard/pads/MIDI device onto the selected instrument track to create real MIDI clips (`notes: [{ id, midi, start, duration, velocity }]`), then edit them in the **MIDI Editor** piano roll: select/draw tools, double-click add/remove, drag, resize, multi-select, velocity mode + lane + Randomize, Quantize (incl. triplets), Humanize, Legato, Transpose ±1/±12, Fold and Smart scale view, Copy/Cut/Paste, Undo/Redo, and preview playback. Clips split at the playhead, duplicate, drag between instrument tracks, persist through autosave and survive publish/remix.
- **AutoPitch** — per-audio-track vocal pitch correction rebuilt as a real AudioWorklet DSP chain (`bl-autopitch`): nearest-scale pitch snapping, retune speed/amount, formant handling and stacked harmony voices. The AutoPitch panel (track badge or toolbar) includes the on/off toggle, 24 presets in 4 categories (Essentials, Hip Hop, Hyperpop, Sci-Fi), 12 keys, 14 scales (major/minor modes, pentatonics, blues, chromatic, custom scale and 7-note Custom Scale pad), 3 algorithms (Original, Low-Latency, Formant-Preserving Beta), Level and Harmony Mix knobs, and **AutoKey** key detection from the track's uploaded audio. It runs live during playback, while monitoring in the Record dialog and inside Mixdown WAV; configuration is stored per audio track (`track.autopitch`).
- **Vocal Tune Studio** — per-clip vocal and audio tuning with **auto or manual** pitch correction plus timing correction for vocal recordings and **any audio material**. Open it from the toolbar **Vocal Tune** button, the clip bar **Tune** button, or by double-clicking an audio clip. The full-screen editor shows a piano-roll pitch grid (or a timing lane when the material is unpitched): **Analyze audio** detects sung notes with their timing and pitch, or falls back to **timing slices** for drums/percussion; **Auto** snaps targets to the chosen key (12) & scale (14), **Manual** allows any semitone, with **Snap to key**, ± pitch steps, double-click to add a note or slice, drag notes up/down for pitch and left/right for time, and Delete. Every pitch note has **Retune Time** (0–200 ms glide into the target), **Retune Amount** (0–100%), **Volume** (−12…+12 dB), **Formant corr.** (0–100%), **Vibrato** toggle with Rate (3–9 Hz) and Depth (0–100 cents), and **Time offset** (±500 ms). Timing slices correct time offset and volume of unpitched material. The editor includes Preview with **A/B** compare against the original, per-note Reset, Reset all, Undo/Redo, keyboard shortcuts and zoom; tuning is persisted per clip (`clip.vocalTune`) and heard identically in the editor preview, timeline playback and Mixdown WAV.
- **Audio effects** — BandLab's audio-effects engine rebuilt with real Web Audio processing:
  - **Catalog** — 79 effects from BandLab Audio Engine metadata (v10.2.35): 74 user-facing effects across 16 groups (Recommended, One Knobs, Polish, Amps & Cabs, Pitch Shift, Compressors, Limiter, Rhythmic, EQ, Delay, Modulation, Distortion, Saturation, Reverb, Utility, Legacy) plus 5 hidden legacy effects kept so old projects and presets still load. **245 factory presets** in 12 groups (Vocals, Enhanced, Tones, Ambient, Modulated, Pushed, Amped, Vintage, Mastering, Video Mix, Experimental, Studio) with chain previews.
  - **Studio UI** — opens from the toolbar **Effects** button, a track header **Fx** button, or the **Effects** button in the track tools bar; includes a searchable preset library with group chips (Add to chain / Replace — append or swap the track chain), an Add Effect picker with group nav + search across all 74 visible effects, and BandLab-style pedal cards (Gain, Multi Filter, EQs, Boss GE-7 graphic faders with level, 3-band Visual EQ with an interactive response graph, 4-band Multi-Band Compressor, amp/cab controls, one-knob pedals, switches, selects, and per-effect themes from BandLab's metadata with group-colour fallbacks). Pedals support bypass, remove, Clear (two-step), reorder by drag or earlier/later buttons, info popovers, and a live count `n/20`.
  - **Engine rules** — up to **20 effects per track**, enforced in both the UI and the audio engine; chains are per-track and saved with the project (`track.effects = [{ id, slug, bypass, params }]`), autosaved, covered by undo/redo, and survive reload, publish and remix/fork. Members-only flags from BandLab's catalog are kept as metadata only — every effect and preset is unlocked here, with the 20-effect limit enforced for everyone.
  - **Live playback** — the transport wires each track as clips → track volume → effect chain (non-bypassed effects only) → master gain; adding, removing, reordering, bypassing or tweaking an effect updates the playing graph in place without restarting playback. A custom AudioWorklet handles sample-level algorithms (pitch shift, octave, bit crusher, reverser, auto-wah, auto-filter, expander/gate, pumper, ducker, transient shaper), and reverbs/cabinets use procedural impulse responses.
  - **Mixdown / publish** — offline `OfflineAudioContext` rendering runs every audible track as clips → track volume → non-bypassed effects → master gain → master bus compressor, with each clip's tuned buffer (AutoPitch per track and Vocal Tune per clip) applied first, so the exported WAV and published track include the effects and tuning.
- **Beat Maker** — a 16-step drum/synth sequencer (Boom Bap, Trap, House, Lo‑Fi kits) that synthesises audio with Web Audio, renders one or more bars at the project tempo and adds them as an editable clip on a kit-named track.
- **Publishing** — publish the mixdown as a track (title, genre, tags, description, cover colour, duration) with an optional auto-post; updating a published project updates the same track. Published tracks can be deleted.
- **Community** — Hot Now / Fresh Drops / Most Played vertical discover feed with genres, community feed (text posts, hashtag linking, track attachments, likes, post deletion, Latest/Following tabs), Explore search across tracks/artists/tags/genres, track pages (play counting, likes, comments, remix/fork into your studio, delete), user profiles (follow, tracks, stats), Library (projects, published releases, liked songs), Notifications (likes, comments, follows, new drops, unread badge, mark read), global player dock (queue, next/prev, seek, volume/mute).
- **Backend** — Express 5 + `node:sqlite`, file-backed uploads, real audio/image validation, SQLite foreign keys and cascades, 387-assertion end-to-end API test (including effects catalog integrity, instrument/AutoPitch catalogs, MIDI note normalization, Vocal Tune normalization/analysis/PSOLA DSP/tuned-buffer caching, per-track and per-clip persistence and publish/fork round-trips).

### How audio works without ffmpeg

- Uploaded clips and mixdowns are PCM `.wav` files (`express.raw` → validated WAV header → stored under `data/uploads/audio/`).
- Decoding, waveform peaks, reverse, fade/trim and offline mixdown run in the browser with `AudioContext` / `OfflineAudioContext`.
- Beat Maker patterns are synthesised with Web Audio oscillators/noise and rendered through `OfflineAudioContext`; clips span exact musical bars, and the rendered reverb tail beyond the loop length stays in the file so extending a clip reveals it.
- Effects are a pure Web Audio graph: native biquads, delays, convolvers, waveshapers and compressor nodes plus a bundled AudioWorklet module (`src/studio/fx/worklet.js`) and procedurally generated impulse responses (`src/studio/fx/ir.js`). The same builders (`src/studio/effects.js`) run in live playback and offline mixdown.
- Virtual instruments are synthesised by `scheduleInstrumentNote` (`src/studio/instruments.js`), a shared note scheduler that builds oscillators, wave tables, FM pairs, noise, filters and ADSR-style envelopes from per-instrument patches (`src/studio/instrumentPatches.js`). The same scheduler drives the Instruments panel preview bus, timeline playback, MIDI recording and the `OfflineAudioContext` mixdown, so MIDI clips render to real audio wherever they play.
- AutoPitch is an `AudioWorklet` (`src/studio/autopitchWorklet.js`) inserted per audio track with a detector → pitch-snap → formant/harmony voice graph (`src/studio/autopitch.js`); the live transport, Record modal monitor and offline mixdown all build it from the same per-track `autopitch` config.
- Vocal Tune Studio runs on a pure-JavaScript PSOLA engine (`src/studio/vocalTuneDSP.js`): analysis (`src/studio/vocalTuneAnalysis.js`) uses YIN-style pitch detection to find notes or an onset/energy detector to find timing slices, and `estimatePitchMidiAt` reads the source pitch where a note is added by hand. `processTunedChannels` phase-locks grains to the strongest waveform transition, renders two grain paths (pitch-shifted and formant-preserving) blended by Formant corr., applies the Retune Time glide, Retune Amount, per-note Volume and optional vibrato, shifts notes/slices by their time offset and copies slices raw with gain. `getTunedClipBuffer` (`src/studio/vocalTune.js`) caches rendered source windows and is shared by the editor Preview, timeline transport and `OfflineAudioContext` mixdown.
- Microphone recording uses `MediaRecorder`/Web Audio when permission is granted. In browsers or embedded WebViews that block `getUserMedia` (and where Web MIDI devices are absent), the Record and Instruments dialogs explain the limitation and remain usable with imported audio / computer-keyboard input.

## Routes

| Path                | Page                                                        |
| ------------------- | ----------------------------------------------------------- |
| `/`                 | Marketing landing (redirects signed-in users to Hot Now)    |
| `/login`, `/signup` | Auth (supports `?next=` for protected-route redirects)      |
| `/discover/hot-now` | Dark vertical discover feed (also Fresh Drops, Most Played) |
| `/feed`             | Community feed — Latest / Following                         |
| `/explore`          | Search + genre browse (`?q=`, `?genre=`)                    |
| `/library` 🔒       | Projects, Published, Liked songs                            |
| `/track/:id`        | Track page — play, like, comment, remix, share              |
| `/notifications` 🔒 | Activity list + unread badge                                |
| `/:username`        | Artist profile, follow, Edit profile (own)                  |
| `/services`         | Overview of every area, wired to live counts                |
| `/studio` 🔒        | Full-screen studio (`/studio?project=<id>`); no site chrome |
| anything else       | Standalone 404                                              |

## API map

All routes live in `server/index.js`; JSON in/out, auth via `bl_session` cookie.

- **Auth** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `PATCH /api/auth/profile`, `POST /api/avatar`
- **Uploads** `POST /api/audio` (raw WAV body; headers `X-File-Name`, `X-Kind: mix|clip`, `X-Duration`)
- **Projects** `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`
- **Tracks** `GET /api/tracks`, `GET /api/tracks/:id`, `POST /api/tracks`, `DELETE /api/tracks/:id`, `POST /api/tracks/:id/play|like|fork|comments`, `DELETE /api/tracks/:id/like`, `DELETE /api/comments/:id`
- **Feed** `GET /api/feed?tab=latest|following`, `POST /api/posts`, `DELETE /api/posts/:id`, `POST/DELETE /api/posts/:id/like`
- **Social** `GET /api/users/suggestions`, `GET /api/users/:username`, `POST/DELETE /api/users/:username/follow`
- **Activity** `GET /api/notifications`, `POST /api/notifications/read`
- **Discovery** `GET /api/search?q=&genre=`, `GET /api/meta`, `GET /api/me/likes`

## Project layout

```
server/
  index.js        Express app: validation, auth, uploads, all API routes, SPA fallback
  db.js           SQLite schema (users, sessions, projects, assets, tracks, likes,
                  comments, follows, posts, post_likes, notifications) + helpers
  data/           Created at runtime — SQLite DB + uploads (not shipped)
src/
  pages/          Landing, Auth, Discover, Feed, Explore, Library, Track, Profile,
                  Notifications, Services, StudioStart/StudioPage
  studio/         Studio engine: useStudioDoc (state/history/autosave/import/beat/MIDI record/publish),
                  Timeline, EffectsPanel, InstrumentsPanel, AutoPitchPanel, VocalTuneStudio,
                  MidiEditorModal, BeatMakerModal, RecordModal, PublishModal, transport.js,
                  model.js, preview.js, audio.js, beatmaker.js
    instrumentsCatalog.js 178-instrument catalog, families, drum pads, control normalization
    instrumentPatches.js  Per-instrument synthesis recipes (oscillators, FM, noise, filters, drums)
    instruments.js        scheduleInstrumentNote — shared live/offline instrument voice scheduler
    autopitchCatalog.js   24 presets, 4 categories, 12 keys, 14 scales, 3 algorithms, AutoKey
    autopitch.js          createAutoPitchChain — per-track AudioWorklet chain for live/offline
    autopitchWorklet.js   AutoPitch AudioWorklet processor source
    vocalTuneCatalog.js   Per-clip/per-note tuning model, clamping, snap/step/reset helpers
    vocalTuneAnalysis.js  Pitch note detection, timing-slice analysis, source pitch estimate
    vocalTuneDSP.js       PSOLA two-path tuning engine (retune, formant, volume, vibrato, timing)
    vocalTune.js          Tuned-buffer provider + LRU cache for preview, transport and mixdown
    effects.js            Web Audio builders for all 79 effects + createEffectChain
    effectsCatalog.js     Generated catalog: 79 effects, 16 groups, 245 presets, 12 preset groups
    effectsModel.js       Effect/param normalization, presets → chains, display formatting
    fx/                   AudioWorklet kernels (worklet.js) + procedural impulse responses (ir.js)
  components/     TopBar/MobileNav, GlobalPlayer, CommentsDrawer, TrackCard, CoverArt,
                  Avatar, Logo, Modal
  context/        AuthContext, PlayerContext, ToastContext
  hooks/          usePageTitle
  styles/         theme.css tokens + layout/pages/social/studio/studio-effects/studio-instruments/studio-vocaltune styles
tests/
  api.test.mjs    Isolated end-to-end API suite (`pnpm test:api`)
```

## Notes

- `server/data/` is intentionally empty in the delivered tree; the first run creates it. Delete it to reset the instance.
- The UI copy, icons, colours and layout are modelled on BandLab's public web app for this rebuild; the backend, schema, studio engine and audio pipeline are original to this project.
- Effects follow BandLab's behaviour (per-track chains, 20-effect limit, preset library, pedal UI) but not its membership paywall: all 74 picker effects and all 245 presets are available to every account, with `mem` flags kept only as catalog metadata. The five legacy effects are hidden from the picker but remain renderable in saved projects and presets.
- Instruments, AutoPitch and the MIDI Editor are likewise unlocked for every account: all 178 instruments, 24 AutoPitch presets, 14 scales and 3 algorithms are available without membership. MIDI clips and AutoPitch settings persist in the existing project `data` JSON (`track.type: 'instrument'`, `track.instrument`, `track.autopitch`, `clip.kind: 'midi'`, `clip.notes`), so old projects keep loading and publish/fork round-trips preserve everything. Audio tracks only hold audio clips; instrument tracks only hold MIDI clips.
- Vocal Tune Studio is unlocked for every account as well: all keys, scales, analysis, pitch/time editing, Retune Time/Amount, Volume, Formant corr. and Vibrato controls are available without membership. Tuning lives on each audio clip in the existing project `data` JSON (`clip.vocalTune = { enabled, auto, key, scale, analyzed, notes: [...] }`), so old projects keep loading and publish/fork round-trips preserve tuning. Pitched notes carry pitch and time plus retune/volume/formant/vibrato controls; timing slices carry time offset and volume for unpitched audio.
- The 178 instruments are original Web Audio synthesis recipes modelled on the character of each instrument family (e.g. Studio Kit, 808/Trap-style kits, Grand Piano, drawbar organs, analog-style synths, acoustic strings, world instruments, choirs) — no third-party sample libraries are bundled.
- Mobile is the primary reference viewport (the studio is tuned for phones first, desktop second).
