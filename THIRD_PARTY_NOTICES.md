# Third-party notices

BandCraft itself is licensed under the GNU Affero General Public License v3.0 or later
(AGPL-3.0-or-later). The full BandCraft license text is in [`LICENSE`](LICENSE).

## Flayr Tune

BandCraft's **Flayr Tune** pitch-correction integration is a JavaScript/Web Audio port of
[Flayr Tune](https://github.com/FlayrLabs/flayr-tune) by Flayr Labs (version 1.3.1).

- Source: https://github.com/FlayrLabs/flayr-tune
- License: GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)
- License text: [`licenses/FlayrTune-AGPL-3.0.txt`](licenses/FlayrTune-AGPL-3.0.txt)

Ported and adapted files in this repository:

| BandCraft file | Flayr Tune reference |
| --- | --- |
| `src/studio/fx/flayrTuneWorklet.js` | `Source/TuneEngine.h`, `Source/PluginProcessor.cpp` |
| `src/studio/flayrTuneCatalog.js` | `Source/PluginProcessor.cpp`, `Source/PluginEditor.cpp`, `Source/GraphEditor.cpp` |
| `src/studio/flayrTune.js` | `Source/PluginProcessor.cpp` (transport, graph/session state, MIDI target) |
| `src/studio/FlayrTuneEditor.jsx` | `Source/PluginEditor.cpp/.h` |
| `src/studio/FlayrGraphEditor.jsx` | `Source/GraphEditor.cpp/.h` |
| `src/styles/studio-flayrtune.css` | `Source/PluginEditor.cpp`, `Source/GraphEditor.cpp` layout constants/colours |
| `tests/flayr.test.mjs` | `tests/engine_test.cpp` |

Flayr Tune is licensed under the GNU Affero General Public License v3.0. The full license text is
included verbatim in `licenses/FlayrTune-AGPL-3.0.txt`. Flayr Tune itself is built with JUCE
(AGPLv3 / commercial), the Steinberg VST3 SDK (MIT) and LV2 (ISC); those build-time dependencies
are not vendored here. VST is a registered trademark of Steinberg Media Technologies GmbH. Audio
Units and Logic Pro are trademarks of Apple Inc. Auto-Tune and Flex-Tune are trademarks of Antares
Audio Technologies; Flayr Tune and BandCraft are not affiliated with Antares.

## Honeydew

The BandCraft audio engine also includes JavaScript/Web Audio ports of
[Honeydew](https://github.com/daijro/honeydew) (GPL-3.0-or-later), described in `README.md`.
