# Third-party notices

3a.js includes code ported from the open-source projects listed below, all of them works built with Claude Fable 5.2 (see [awesome-fable-5.2](https://github.com/fengyiqicoder/awesome-fable-5.2)). Every ported file names its sources in its header comment. The MIT License text at the end of this file applies to each MIT entry, together with that entry's copyright line.

## Ported code

| Project | Copyright | License | Ported into |
|---|---|---|---|
| [Leonxlnx/unsung-vale](https://github.com/Leonxlnx/unsung-vale) | Copyright (c) 2026 The Unsung Vale contributors | MIT | `packages/action-3d/LimbIK.js`, `packages/action-3d/ProceduralGait.js`, `packages/core/ResolutionGovernor.js` |
| [Leonxlnx/walking-block](https://github.com/Leonxlnx/walking-block) | Copyright (c) 2026 Leonxlnx | MIT | `packages/action-3d/LimbIK.js`, `packages/action-3d/ProceduralGait.js` |
| [Leonxlnx/valle-morta](https://github.com/Leonxlnx/valle-morta) | Copyright (c) 2026 Valle Morta contributors | MIT | `packages/action-3d/FlowFieldNav.js`, `packages/core/ResolutionGovernor.js` |
| [pixijs/open-games](https://github.com/pixijs/open-games) | Copyright 2025 PixiJS | MIT | `packages/core/ShaderCompileMonitor.js`, `packages/action-3d/Stage.js` (warm-up settle frames, texture upload budget) |
| [kevintngo/procedural-rpg](https://github.com/kevintngo/procedural-rpg) | Copyright (c) 2026 kevintngo | MIT | `packages/core/ResolutionGovernor.js`, `packages/core/ShaderCompileMonitor.js`, `packages/core/SynthAudio.js`, `packages/action-3d/StylizePasses.js` |
| [kevintngo/cinderwatch](https://github.com/kevintngo/cinderwatch) | Copyright (c) 2026 kevintngo | MIT | `packages/action-3d/StylizePasses.js` |
| [yaoderek/littlecity.io](https://github.com/yaoderek/littlecity.io) | Copyright (c) 2026 Derek Yao and contributors | MIT | `packages/action-3d/StylizePasses.js` |
| [coding-nanami/davinci-mechanics](https://github.com/coding-nanami/davinci-mechanics) | Copyright (c) 2026 Coding Nanami | MIT | `packages/action-3d/StylizePasses.js` |
| [amirmushichge/worm-rider](https://github.com/amirmushichge/worm-rider) | Copyright (c) 2026 Amir Mušić | MIT | `packages/action-3d/SpineDeform.js` |
| [0xCodez/thousand-peaks](https://github.com/0xCodez/thousand-peaks) | Copyright (c) 2026 Beyond Dev | MIT | `packages/action-3d/SpineDeform.js`, `packages/core/SynthAudio.js` |
| [ChetasLua/the-last-good-pelican-fable-5.2](https://github.com/ChetasLua/the-last-good-pelican-fable-5.2) | Copyright (c) 2026 ChetasLua | MIT | `packages/core/SynthAudio.js` |
| [ChetasLua/godzilla-nights](https://github.com/ChetasLua/godzilla-nights) | Copyright (c) 2026 ChetasLua | MIT | `packages/fsm-2d/platformer/sakuga-fx-2d.js` |
| [lauramionel/cayley-flight-simulator](https://github.com/lauramionel/cayley-flight-simulator) | Copyright (c) 2026 Lionel Mora | MIT | `packages/core/SynthWorklet.js`, `packages/vehicle-3d/AircraftPhysics.js`, `packages/vehicle-3d/WindField.js` |
| [mikenevermiss/midnight-grid](https://github.com/mikenevermiss/midnight-grid) | Copyright (c) 2026 mikenevermiss | MIT | `packages/vehicle-3d/TrafficSystem.js` |
| [noclipepe/red-clay-chase](https://github.com/noclipepe/red-clay-chase) | Copyright (c) 2026 noclipepe | MIT | `packages/vehicle-3d/TrafficSystem.js` |
| [wquguru/fable52-fps-repro](https://github.com/wquguru/fable52-fps-repro) | Copyright (c) 2026 wquguru | MIT | `packages/action-3d/FirstPersonRig.js` |
| [finktheartist/sakuga-vfx](https://github.com/finktheartist/sakuga-vfx) | Copyright (c) 2026 Justin Finkelman | MIT | `packages/fsm-2d/platformer/sakuga-fx-2d.js` |
| [finktheartist/rubber-hose-ui](https://github.com/finktheartist/rubber-hose-ui) | Copyright (c) 2026 Justin Finkelman | MIT | `packages/fsm-2d/platformer/sakuga-fx-2d.js` |
| [xikhar/papertrails](https://github.com/xikhar/papertrails) | Copyright (c) 2026 Shikhar | MIT | `packages/action-3d/WfcChunkGen.js` |
| [anstapnever/blackout](https://github.com/anstapnever/blackout) | Copyright (c) 2026 Blackout | MIT | `packages/action-3d/CutsceneDirector.js` |
| [anstapnever/one-sweep](https://github.com/anstapnever/one-sweep) | Copyright (c) 2026 One Sweep | MIT | `packages/action-3d/CutsceneDirector.js`, `packages/action-3d/CinematicGradePass.js` |
| [Florencvv/kagami](https://github.com/Florencvv/kagami) | Copyright (c) 2026 the authors | MIT | `packages/action-3d/CutsceneDirector.js`, `packages/action-3d/CinematicGradePass.js` |
| [seeconever/ryu](https://github.com/seeconever/ryu) | Copyright (c) 2026 seeconever | MIT | `packages/action-3d/CutsceneDirector.js` |

## Techniques reimplemented from the idea only

These projects have no license, a copyleft license, or a non-commercial license. 3a.js copies no code, comments, identifiers or project-specific constants from them; the listed modules are independent implementations of the technique.

| Project | License | Technique | Module |
|---|---|---|---|
| [satyam-fp/race](https://github.com/satyam-fp/race) | none | cause-typed dual-motor rumble | `packages/core/GamepadBridge.js` |
| [emollick/ai-portals](https://github.com/emollick/ai-portals) | CC BY-NC-SA 4.0 | revert ineffective resolution drops; ambient noise layers; NaN guard before bloom | `packages/core/ResolutionGovernor.js`, `packages/core/SynthAudio.js`, `packages/action-3d/StylizePasses.js` |
| [ChetasLua/pelican-riding-a-bicycle](https://github.com/ChetasLua/pelican-riding-a-bicycle) | none | modal synthesis, filtered-noise foley | `packages/core/SynthAudio.js` |
| [ChetasLua/crimson-loong](https://github.com/ChetasLua/crimson-loong) | none | monotone crane, weighted look-at, beat pulses, kick / aberration / shockwave grade | `packages/action-3d/CutsceneDirector.js`, `packages/action-3d/CinematicGradePass.js` |
| [op7418/guizang-game-skill](https://github.com/op7418/guizang-game-skill) | AGPL-3.0 | melee attack magnetism | `packages/action-3d/FirstPersonRig.js` |
| [Raynos/showcase-zone-clean-room](https://github.com/Raynos/showcase-zone-clean-room) | none | touch aim assist (slowdown + capped pull) | `packages/action-3d/FirstPersonRig.js` |
| [loktar00/llm-test-pages](https://github.com/loktar00/llm-test-pages) (`fable52-hang-glider`) | none | thermals, ridge lift, sink | `packages/vehicle-3d/WindField.js` |
| [Leonxlnx/beautiful-wonderland](https://github.com/Leonxlnx/beautiful-wonderland) | none | anisotropic Kuwahara (implemented from Kyprianidis et al.) | `packages/action-3d/StylizePasses.js` |
| [cola5939/pixel-dioramas](https://github.com/cola5939/pixel-dioramas), [loktar00/sled-free-exact](https://github.com/loktar00/sled-free-exact) | none | palette quantization with Bayer dithering | `packages/action-3d/StylizePasses.js` |

## MIT License

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
