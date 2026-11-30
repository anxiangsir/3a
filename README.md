# 3a.js

[![Version][ver]][ver-url]
[![Docs][docs]][docs-url]

#### JavaScript game runtime library

A zero-bundler web runtime for 3D action combat, open-world traversal, 4-wheel offroad vehicles, and 2D FSM games built on Three.js and Canvas 2D.

[Docs](https://www.anxiangsir.com/3a/) &mdash;
[Combat 3D](./examples/combat-3d.html) &mdash;
[Vehicle 3D](./examples/vehicle-3d.html) &mdash;
[Boss 2D](./examples/boss-2d.html)

<table>
  <tr>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/wukong-tiger-engine/"><img src="./docs/media/thumb-tiger.jpg" alt="Black Myth: Wukong — Tiger Vanguard" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/wukong-tiger-engine/"><b>Black Myth: Wukong — Tiger Vanguard</b></a><br />
      <a href="https://github.com/anxiangsir/wukong-tiger-engine">Source ↗</a>
    </td>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/wukong-yin-tiger/"><img src="./docs/media/thumb-yin-tiger.jpg" alt="Black Myth: Wukong — Yin Tiger" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/wukong-yin-tiger/"><b>Black Myth: Wukong — Yin Tiger</b></a><br />
      <a href="https://github.com/anxiangsir/wukong-yin-tiger">Source ↗</a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/lego-batman-gotham/"><img src="./docs/media/thumb-gotham.jpg" alt="LEGO Open World" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/lego-batman-gotham/"><b>LEGO 开放世界 (LEGO Open World)</b></a>
    </td>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/wilderness-rally/"><img src="./docs/media/thumb-fh5.jpg" alt="Wilderness Rally" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/wilderness-rally/"><b>荒野大飞车 (Wilderness Rally)</b></a>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/silksong-beastfly-rebuild/"><img src="./docs/media/thumb-silksong.jpg" alt="Hollow Knight: Silksong" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/silksong-beastfly-rebuild/"><b>Hollow Knight: Silksong</b></a>
    </td>
    <td align="center" width="50%">
      <a href="https://www.anxiangsir.com/pvz-hybrid-edition/"><img src="./docs/media/thumb-pvz.jpg" alt="PvZ — Hybrid Edition" width="100%" /></a><br />
      <a href="https://www.anxiangsir.com/pvz-hybrid-edition/"><b>植物大战僵尸杂交版 (PvZ — Hybrid Edition)</b></a>
    </td>
  </tr>
</table>

### Usage

```html
<script type="importmap">
{
  "imports": {
    "three": "./vendor/three/build/three.module.js",
    "three-mesh-bvh": "./vendor/three-mesh-bvh/src/index.js",
    "3a/core": "./vendor/3a/build/3a.core.module.js",
    "3a/coach": "./vendor/3a/build/3a.coach.module.js",
    "3a/hud": "./vendor/3a/build/3a.hud.module.js",
    "3a/qa": "./vendor/3a/build/3a.qa.module.js",
    "3a/3d": "./vendor/3a/build/3a.3d.module.js",
    "3a/vehicle": "./vendor/3a/build/3a.vehicle.module.js",
    "3a/2d": "./vendor/3a/build/3a.2d.module.js"
  }
}
</script>
```

```javascript
import { Action3DEngine, Actor, Animator, PlayerBrain, CapsuleController } from '3a/3d';
import { CoachEngine, CoachOverlay } from '3a/coach';

const engine = new Action3DEngine( { container: document.querySelector( '#app' ) } );
const files = await engine.assets.loadManifest( MANIFEST );
const world = engine.createWorld( { arenaJson: files.arenaJson, arenaGltf: files.arenaGlb, collisionGeometry: files.collision } );

const hero = new Actor( world, {
	id: 'hero', team: 'player', isPlayer: true,
	animator: new Animator( files.heroGlb, files.heroAnims, 'hero' ),
	controller: new CapsuleController( world.collision, files.heroAnims.capsule ),
	data: files.heroData,
} );
hero.setBrain( new PlayerBrain() ).use( mySkillPlugin( world ) );
world.addActor( hero, { role: 'player' } );

const coach = new CoachEngine( coachConfig );
engine.attachCoach( coach, new CoachOverlay( coach ) );
engine.startLoop();
```

### Development

```sh
bun install
bun run build
bun run serve
bun run verify
bun run qa            # full build + unit/perf/replay + headless Chrome E2E
bun run qa:examples   # run 3a qa health checks across all 6 standalone games
bun run test:papers   # paper-technique acceptance tests + lab smoke test (headless Chrome, SwiftShader)
bun run test:fable    # modules ported from Fable 5.2 works
```

### Debugging

`bun run build` also writes `build/*.map`; `bun run serve` and `3a serve` send them through the `SourceMap` response header, so DevTools sets breakpoints on the original `packages/` files. `3a/3d` and `3a/vehicle` publish the same console contract on `window.__3A_DEBUG__` (2D pages create a `ThreeA.Kit2D.DebugBridge`):

```js
// examples/combat-3d.html?qa=1&seed=7   (?qa=1 holds the realtime loop, ?seed= makes Math.random reproducible)
__3A_DEBUG__.setKey("KeyW", true);
__3A_DEBUG__.step(1 / 60, 110);   // advance 110 fixed frames, returns state()
__3A_DEBUG__.reset(7);            // same seed + same inputs = same result
__3A_DEBUG__.resume();            // back to realtime
```

See [Debugging in the Browser](https://www.anxiangsir.com/3a/#/getting-started/debugging) for the full contract and how to wire your own game.

[ver]: https://img.shields.io/badge/version-0.5.0-76B900
[ver-url]: ./package.json
[docs]: https://img.shields.io/badge/docs-anxiangsir.com%2F3a-0ea5e9
[docs-url]: https://www.anxiangsir.com/3a/
