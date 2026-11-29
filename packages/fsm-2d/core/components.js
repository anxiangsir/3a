// ============================================================================
// 3a/fsm-2d runtime: Unity and TeamCherry component behaviours (ported from decomp/acs and TeamCherry.TK2D):
// tk2dSprite / tk2dSpriteAnimator, MeshRenderer / SpriteRenderer, HealthManager, DamageHero, Recoil, SpriteFlash,
// EnemyHitEffectsRegular, EnemyDeathEffectsRegular, AudioSource, ParticleSystem, AlertRange, ConstrainPosition,
// DeactivateAfterDelay, KeepWorldScalePositive and the inert proxies. Platform services through rt.api (bossApi) and
// rt.hooks (installed by the boss factory, bosses/_unity/boss.js). API: local://unity-runtime-api.md §8.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const P = UR.physics;

  // ---------------------------------------------------------------- shared helpers
  const U = UR.unity = UR.unity || {};

  // An asset of the export: { asset: key } | key | an already resolved data.assets entry (a.get(): non-enumerable
  // `.key`) -> data.assets[key] (or null).
  U.asset = function (rt, ref) {
    if (!ref) return null;
    const key = U.assetKey(ref);
    return key ? (rt.data.assets && rt.data.assets[key]) || null : null;
  };
  U.assetKey = function (ref) {
    if (!ref) return null;
    return typeof ref === 'string' ? ref : ref.asset || ref.key || null;
  };
  // Vector fields: [x, y(, z)] or { x, y, z }.
  U.v3 = function (v, d = [0, 0, 0]) {
    if (!v) return d.slice();
    if (Array.isArray(v)) return [v[0] || 0, v[1] || 0, v[2] || 0];
    return [v.x || 0, v.y || 0, v.z || 0];
  };
  U.color = function (v, d = [1, 1, 1, 1]) {
    if (!v) return d.slice();
    if (Array.isArray(v)) return [v[0], v[1], v[2], v[3] === undefined ? 1 : v[3]];
    return [v.r, v.g, v.b, v.a === undefined ? 1 : v.a];
  };
  U.field = function (f, ...names) {
    for (const n of names) if (f[n] !== undefined) return f[n];
    return undefined;
  };
  U.pos = go => go.transform.getPosition();
  // Unity Mathf.RoundToInt (banker's rounding on .5).
  U.roundToInt = function (x) {
    const r = Math.round(x);
    return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
  };
  // DirectionUtils.GetCardinalDirection (0 right, 1 up, 2 left, 3 down).
  U.cardinal = function (degrees) {
    return ((U.roundToInt(degrees / 90) % 4) + 4) % 4;
  };
  U.hero = rt => (rt.hooks.hero ? rt.hooks.hero() : null);
  U.api = rt => rt.api;
  // An AudioClip ref -> the platform clip key (the factory registers every AudioClip asset under its key).
  U.clipKey = ref => U.assetKey(ref);
  // AudioEvent / AudioEventRandom-like { Clip | Clips, PitchMin, PitchMax, Volume } -> a played voice (2D).
  U.playAudioEvent = function (rt, ev, extraVolume = 1) {
    if (!ev || !rt.api) return null;
    const clips = ev.Clips || ev.clips;
    const clip = clips && clips.length ? clips[rt.rangeInt(0, clips.length)] : ev.Clip || ev.clip;
    const key = U.clipKey(clip);
    if (!key) return null;
    const lo = ev.PitchMin ?? ev.pitchMin ?? 1;
    const hi = ev.PitchMax ?? ev.pitchMax ?? 1;
    const volume = (ev.Volume ?? ev.volume ?? 1) * extraVolume;
    return rt.api.audio.playClip(key, volume, rt.range(lo, hi));
  };

  // ---------------------------------------------------------------- tk2d
  // A tk2d sprite definition: the collection asset's sprites[id] ({ name, colliderType, box, image… }).
  U.tk2dDef = function (rt, collectionRef, id) {
    const col = U.asset(rt, collectionRef);
    if (!col || !col.sprites) return null;
    return col.sprites[id] || col.sprites[String(id)] || null;
  };

  // tk2dBaseSprite / tk2dSprite (tk2dBaseSprite.cs: SetSprite, spriteId, UpdateCollider for Physics2D).
  UR.component('tk2dSprite', {
    extends: ['tk2dBaseSprite', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.collection = f.collection || null;
      c.spriteId = U.field(f, '_spriteId', 'spriteId') ?? 0;
      c.color = U.color(U.field(f, '_color', 'color'));
      c.scale = U.v3(U.field(f, '_scale', 'scale'), [1, 1, 1]);
      c.renderLayer = f.renderLayer || 0;
      c.def = c.def; // component def (runtime)
      c.currentSprite = () => U.tk2dDef(c.rt, c.collection, c.spriteId);
      c.setSprite = (collection, id) => setTk2dSprite(c, collection, id);
      c.setSpriteId = id => setTk2dSprite(c, c.collection, id);
    },
    // tk2dBaseSprite.Awake (renderer sortingOrder = renderLayer) + tk2dSprite.Awake (Build: UpdateCollider).
    awake(c) {
      const mr = c.go.getComponent('MeshRenderer');
      if (mr && c.renderLayer) mr.sortingOrder = c.renderLayer;
      updateTk2dCollider(c);
    }
  });

  function setTk2dSprite(c, collection, id) {
    const changedCollection = U.assetKey(collection) !== U.assetKey(c.collection);
    if (changedCollection) {
      c.collection = collection;
      c.spriteId = -1;
    }
    if (id === c.spriteId) return;
    c.spriteId = id;
    updateTk2dCollider(c);
  }

  // tk2dBaseSprite.UpdateCollider, Physics2D branch: Box -> the object's BoxCollider2D (added once, re-enabled on every
  // sprite change) sized from colliderVertices x _scale; Mesh -> PolygonCollider2D paths; None -> colliders disabled;
  // Unset -> unchanged.
  function updateTk2dCollider(c) {
    const d = c.currentSprite();
    if (!d) return;
    const type = d.colliderType;
    const go = c.go;
    if (type === 'Box' && d.box) {
      let box = c.boxCollider2D || go.getComponent('BoxCollider2D');
      if (!box) box = go.addComponent('BoxCollider2D', { offset: [0, 0], size: [0, 0], tk2d: true });
      c.boxCollider2D = box;
      for (const pc of go.getComponents('PolygonCollider2D')) if (pc.fields.tk2d && pc.enabled) pc.setEnabled(false);
      if (!box.enabled) box.setEnabled(true);
      box.offset = [d.box.center[0] * c.scale[0], d.box.center[1] * c.scale[1]];
      box.size = [Math.abs(d.box.size[0] * c.scale[0]), Math.abs(d.box.size[1] * c.scale[1])];
    } else if (type === 'Mesh' && d.polygonCollider2D) {
      const box = c.boxCollider2D;
      if (box && box.enabled) box.setEnabled(false);
      let pc = go.getComponents('PolygonCollider2D').find(p => p.fields.tk2d);
      if (!pc) pc = go.addComponent('PolygonCollider2D', { paths: [], tk2d: true });
      if (!pc.enabled) pc.setEnabled(true);
      const paths = d.polygonCollider2D.map(p => (p.points || p.m_Points || p).map(q => [
        (Array.isArray(q) ? q[0] : q.x) * c.scale[0], (Array.isArray(q) ? q[1] : q.y) * c.scale[1]]));
      pc.setPaths(paths);
    } else if (type === 'None') {
      const box = c.boxCollider2D;
      if (box && box.enabled) box.setEnabled(false);
      for (const pc of go.getComponents('PolygonCollider2D')) if (pc.fields.tk2d && pc.enabled) pc.setEnabled(false);
    }
  }

  // The animation library: { clips: [{ name, fps, loopStart, wrapMode, collection, frames: [{ spriteId, collection?,
  // event?: { info, int, float } }] }] }; frames get their clip's collection and triggerEvent once.
  function tk2dLibrary(rt, ref) {
    const lib = U.asset(rt, ref);
    if (lib && !lib._byName) {
      lib._byName = new Map();
      (lib.clips || []).forEach((clip, i) => {
        clip.index = i;
        for (const fr of clip.frames || []) {
          if (!fr.collection) fr.collection = clip.collection;
          if (fr.triggerEvent === undefined) fr.triggerEvent = !!fr.event;
        }
        if (!lib._byName.has(clip.name)) lib._byName.set(clip.name, clip);
      });
    }
    return lib;
  }

  // tk2dSpriteAnimator (TeamCherry.TK2D tk2dSpriteAnimator.cs): state flags, clipTime in frames, Play / PlayFrom /
  // PlayFromFrame, WarpClipToLocalTime (frame-0 event on Play), UpdateAnimation in LateUpdate
  // (tk2dSpriteAnimatorCallbackHooks), ProcessEvents, OnAnimationCompleted.
  const PLAYING = 1;
  const PAUSED = 2;
  UR.component('tk2dSpriteAnimator', {
    extends: ['MonoBehaviour', 'Behaviour'],
    order: 100, // the callback hooks' LateUpdate runs after the scene's PlayMakerFSMs
    create(c) {
      const f = c.fields;
      c.library = f.library || null;
      c.defaultClipId = f.defaultClipId || 0;
      c.playAutomatically = !!f.playAutomatically;
      c.playAutomaticallyOnEnable = !!f.playAutomaticallyOnEnable;
      c.isRealtime = !!f.isRealtime;
      c.state = 0;
      c.currentClip = null;
      c.clipTime = 0;
      c.clipFps = -1;
      c.previousFrame = -1;
      c.hasStarted = false;
      c.started = false;
      c.animationEventTriggered = null;
      c.animationCompleted = null;
      c.frameChanged = null;
      const lib = () => tk2dLibrary(c.rt, c.library);
      const clipOf = x => (typeof x === 'string' ? c.getClipByName(x) : x);
      c.getClipByName = name => {
        const l = lib();
        return (l && l._byName.get(name)) || null;
      };
      c.getClipById = id => {
        const l = lib();
        return (l && l.clips && l.clips[id]) || null;
      };
      Object.defineProperty(c, 'defaultClip', { get: () => c.getClipById(c.defaultClipId) });
      Object.defineProperty(c, 'playing', { get: () => (c.state & PLAYING) !== 0 });
      Object.defineProperty(c, 'paused', {
        get: () => (c.state & PAUSED) !== 0,
        set: v => { c.state = v ? c.state | PAUSED : c.state & ~PAUSED; }
      });
      Object.defineProperty(c, 'clipTimeSeconds', {
        get: () => (c.clipFps > 0 ? c.clipTime / c.clipFps : c.clipTime / c.currentClip.fps)
      });
      Object.defineProperty(c, 'currentFrame', { get: () => currentFrame(c) });
      c.isPlaying = x => {
        const clip = typeof x === 'string' ? null : x;
        if (!c.playing || !c.currentClip) return false;
        return clip ? c.currentClip === clip : c.currentClip.name === x;
      };
      c.play = (x, clipStartTime = 0, overrideFps = 0) => play(c, x === undefined ? (c.currentClip || c.defaultClip) : clipOf(x), clipStartTime, overrideFps);
      c.playFrom = (x, t) => play(c, clipOf(x), t, 0);
      c.playFromFrame = (a, b) => {
        let clip, frame;
        if (b === undefined) {
          if (!c.currentClip) c.currentClip = c.defaultClip;
          clip = c.currentClip;
          frame = a;
        } else {
          clip = clipOf(a);
          frame = b;
        }
        if (clip) play(c, clip, (frame + 0.001) / clip.fps, 0);
      };
      c.stop = () => { c.state &= ~PLAYING; };
      c.pause = () => { c.state |= PAUSED; };
      c.resume = () => { c.state &= ~PAUSED; };
      c.setFrame = (frame, triggerEvent = true) => {
        if (!c.currentClip) c.currentClip = c.defaultClip;
        if (!c.currentClip) return;
        const n = frame % c.currentClip.frames.length;
        setFrameInternal(c, n);
        if (triggerEvent && c.currentClip.frames.length && frame >= 0) processEvents(c, n - 1, n, 1);
      };
      c.sprite = () => c.go.getComponent('tk2dBaseSprite');
    },
    onEnable(c) {
      if (c.hasStarted && c.playAutomatically && c.playAutomaticallyOnEnable) {
        c.play(c.defaultClip);
        c.playFromFrame(0);
      }
    },
    start(c) {
      c.started = true;
      if (!c.hasStarted) {
        if (c.playAutomatically) c.play(c.defaultClip);
        c.hasStarted = true;
      }
    },
    lateUpdate(c, dt) {
      updateAnimation(c, c.isRealtime ? c.rt.time.unscaledDeltaTime : dt);
    }
  });

  function currentFrame(c) {
    const clip = c.currentClip;
    const n = clip.frames.length;
    const t = Math.trunc(c.clipTime);
    switch (clip.wrapMode) {
      case 'Once': return Math.min(t, n);
      case 'Loop': case 'RandomLoop': return t % n;
      case 'LoopSection': return t >= clip.loopStart ? clip.loopStart + (t - clip.loopStart) % (n - clip.loopStart) : t;
      case 'PingPong': {
        let f = n > 1 ? t % (n + n - 2) : 0;
        if (f >= n) f = 2 * n - 2 - f;
        return f;
      }
      default: return 0;
    }
  }

  function setSpriteOf(c, frame) {
    const s = c.sprite();
    if (s) s.setSprite(frame.collection, frame.spriteId);
  }

  function fireEvent(c, clip, frame) {
    if (c.animationEventTriggered) c.animationEventTriggered(c, clip, frame);
  }

  function onAnimationCompleted(c) {
    c.previousFrame = -1;
    if (c.animationCompleted) c.animationCompleted(c, c.currentClip);
  }

  function warpClipToLocalTime(c, clip, time) {
    c.clipTime = time;
    const n = Math.trunc(c.clipTime) % clip.frames.length;
    const fr = clip.frames[n];
    setSpriteOf(c, fr);
    if (fr.triggerEvent) fireEvent(c, clip, n);
    c.previousFrame = n;
  }

  function setFrameInternal(c, frame) {
    if (c.previousFrame !== frame) {
      setSpriteOf(c, c.currentClip.frames[frame]);
      c.previousFrame = frame;
    }
  }

  function processEvents(c, start, last, direction) {
    if (!c.animationEventTriggered || start === last || Math.sign(last - start) !== Math.sign(direction)) return;
    const end = last + direction;
    const clip = c.currentClip;
    for (let i = start + direction; i !== end; i += direction) {
      if (clip.frames[i].triggerEvent) fireEvent(c, clip, i);
    }
  }

  // tk2dSpriteAnimator.Play(clip, clipStartTime, overrideFps)
  function play(c, clip, clipStartTime, overrideFps) {
    if (!clip) {
      onAnimationCompleted(c);
      c.state &= ~PLAYING;
      return;
    }
    if (clip.frames.length === 0) {
      onAnimationCompleted(c);
      c.state &= ~PLAYING;
      return;
    }
    const fps = overrideFps > 0 ? overrideFps : clip.fps;
    if (clipStartTime === 0 && c.isPlaying(clip)) {
      c.clipFps = fps;
      return;
    }
    c.state |= PLAYING;
    c.currentClip = clip;
    c.clipFps = fps;
    c.hasStarted = true;
    if (clip.wrapMode === 'Single') {
      warpClipToLocalTime(c, clip, 0);
      c.state &= ~PLAYING;
    } else if (clip.wrapMode === 'RandomFrame' || clip.wrapMode === 'RandomLoop') {
      const f = c.rt.rangeInt(0, clip.frames.length);
      warpClipToLocalTime(c, clip, f);
      if (clip.wrapMode === 'RandomFrame') {
        c.previousFrame = -1;
        c.state &= ~PLAYING;
      }
    } else {
      const t = clipStartTime * c.clipFps;
      if (clip.wrapMode === 'Once' && t >= c.clipFps * clip.frames.length) {
        warpClipToLocalTime(c, clip, clip.frames.length - 1);
        c.state &= ~PLAYING;
      } else {
        warpClipToLocalTime(c, clip, t);
        c.clipTime = t;
      }
    }
  }

  // tk2dSpriteAnimator.UpdateAnimation
  function updateAnimation(c, dt) {
    if (c.state !== PLAYING) return;
    const clip = c.currentClip;
    c.clipTime += dt * c.clipFps;
    const prev = c.previousFrame;
    const n = clip.frames.length;
    switch (clip.wrapMode) {
      case 'Loop':
      case 'RandomLoop': {
        const f = Math.trunc(c.clipTime) % n;
        setFrameInternal(c, f);
        if (f < prev) {
          processEvents(c, prev, n - 1, 1);
          processEvents(c, -1, f, 1);
        } else processEvents(c, prev, f, 1);
        break;
      }
      case 'LoopSection': {
        let t = Math.trunc(c.clipTime);
        const f = clip.loopStart + (t - clip.loopStart) % (n - clip.loopStart);
        if (t >= clip.loopStart) {
          setFrameInternal(c, f);
          t = f;
          if (prev < clip.loopStart) {
            processEvents(c, prev, clip.loopStart - 1, 1);
            processEvents(c, clip.loopStart - 1, t, 1);
          } else if (t < prev) {
            processEvents(c, prev, n - 1, 1);
            processEvents(c, clip.loopStart - 1, t, 1);
          } else processEvents(c, prev, t, 1);
        } else {
          setFrameInternal(c, t);
          processEvents(c, prev, t, 1);
        }
        break;
      }
      case 'PingPong': {
        let f = n > 1 ? Math.trunc(c.clipTime) % (n + n - 2) : 0;
        let dir = 1;
        if (f >= n) {
          f = 2 * n - 2 - f;
          dir = -1;
        }
        if (f < prev) dir = -1;
        setFrameInternal(c, f);
        processEvents(c, prev, f, dir);
        break;
      }
      case 'Once': {
        const t = Math.trunc(c.clipTime);
        if (t >= n) {
          setFrameInternal(c, n - 1);
          c.state &= ~PLAYING;
          processEvents(c, prev, n - 1, 1);
          onAnimationCompleted(c);
        } else {
          setFrameInternal(c, t);
          processEvents(c, prev, t, 1);
        }
        break;
      }
      default:
        break;
    }
    if (c.previousFrame !== prev && c.frameChanged) c.frameChanged(c, c.currentClip, prev, c.previousFrame);
  }

  // ---------------------------------------------------------------- renderers
  function rendererCreate(c) {
    const f = c.fields;
    c.sortingLayer = U.field(f, 'sortingLayer', 'm_SortingLayerName') || 'Default';
    c.sortingLayerId = U.field(f, 'sortingLayerId', 'm_SortingLayerID') || 0;
    c.sortingOrder = U.field(f, 'sortingOrder', 'm_SortingOrder') || 0;
    c.color = U.color(f.color);
    c.flipX = !!f.flipX;
    c.flipY = !!f.flipY;
    c.sprite = f.sprite || null;
    c.blend = U.field(f, 'blend') || materialBlend(c.rt, f.materials);
  }
  // A renderer material's blend (the export's Material `blend`: normal / additive / multiply / screen) as a canvas
  // composite operation.
  const BLEND_OPS = { normal: 'source-over', additive: 'lighter', add: 'lighter', multiply: 'multiply', screen: 'screen' };
  function materialBlend(rt, materials) {
    for (const m of materials || []) {
      const a = U.asset(rt, m);
      if (a && a.blend) return BLEND_OPS[a.blend] || 'source-over';
    }
    return 'source-over';
  }
  UR.component('MeshRenderer', { extends: ['Renderer', 'Component'], behaviour: true, create: rendererCreate });
  UR.component('SpriteRenderer', { extends: ['Renderer', 'Component'], behaviour: true, create: rendererCreate });
  UR.component('ParticleSystemRenderer', { extends: ['Renderer', 'Component'], behaviour: true, create: rendererCreate });
  UR.component('MeshFilter', { behaviour: false });

  // ---------------------------------------------------------------- SpriteFlash (SpriteFlash.cs)
  // Flash(colour, amount, timeUp, stayTime, timeDown, stayDownTime, repeating, repeatTimes): the FlashRoutine timeline
  // (ramp up per frame, one frame at the amount, stay, ramp down, one frame at 0); UpdateMaterial mixes the single
  // flash over the current repeating one. Drawn as the sprite's colour lerped to the flash colour (_FlashAmount).
  const FLASHES = {
    FlashingSuperDash: [[1, 1, 1], 0.7, 0.1, 0.01, 0.1, 0, true], FlashingGhostWounded: [[1, 1, 1], 0.7, 0.5, 0.01, 0.5],
    FlashingWhiteStay: [[1, 1, 1], 0.6, 0.01, 999, 0.01, 0, true], FlashingFury: [[0.71, 0.18, 0.18], 0.75, 0.25, 0.01, 0.25, 0, true],
    FlashingOrange: [[1, 0.31, 0], 0.7, 0.1, 0.01, 0.1, 0, true], FlashingWhite: [[1, 1, 1], 0.7, 0.1, 0.01, 0.1, 0, true],
    FlashingWhiteLong: [[1, 1, 1], 0.5, 0.7, 0.01, 0.5, 0, true], FlashingBomb: [[0.99, 0.89, 0.09], 0.7, 0.3, 0.1, 0.3, 0, true],
    FlashingBombFast: [[0.99, 0.89, 0.09], 0.7, 0.1, 0.01, 0.1, 0, true], FlashingQuickened: [[0.99, 0.77, 0.24], 0.5, 0.15, 0.01, 0.15, 0, true],
    flashInfected: [[1, 0.31, 0], 0.9, 0.01, 0.01, 0.25], flashWhiteQuick: [[1, 1, 1], 1, 0.001, 0.05, 0.001],
    flashArmoured: [[1, 1, 1], 0.9, 0.01, 0.01, 0.25], flashWhiteLong: [[1, 1, 1], 1, 0.01, 0.01, 2],
    flashFocusHeal: [[1, 1, 1], 0.85, 0.01, 0.01, 0.35], FlashEnemyHit: [[1, 1, 1], 0.85, 0, 0.07, 0.05],
    FlashEnemyHitRage: [[1, 0.6, 0.6], 0.85, 0, 0.07, 0.05], flashFocusGet: [[1, 1, 1], 0.5, 0.01, 0.01, 0.35],
    flashWhitePulse: [[1, 1, 1], 0.35, 0.5, 0.01, 0.75], FlashCoal: [[1, 0.55, 0.1], 0.75, 0.01, 0.01, 0.2],
    FlashGrimmHit: [[1, 0.25, 0.25], 0.75, 0.01, 0.01, 0.25], FlashBossFinalHit: [[1, 1, 1], 0.8, 0.01, 0.1, 0.25],
    FlashDazzleQuick: [[1, 0.7, 1], 0.5, 0.001, 0.05, 0.1], flashInfectedLoop: [[1, 0.31, 0], 0.9, 0.2, 0.01, 0.2, 0, true]
  };
  function flashRoutine(c, amount, timeUp, stayTime, timeDown, stayDownTime, repeating, repeatTimes, target) {
    // A generator stepped once per Update (yield return null = one frame; WaitForSeconds counted in seconds).
    const set = v => { target.amount = v; };
    return (function* () {
      const hadRepeat = repeatTimes > 0;
      do {
        repeatTimes--;
        for (let e = 0; e < timeUp; e += c.rt.time.deltaTime) {
          set(amount * (e / timeUp));
          yield;
        }
        set(amount);
        yield;
        if (stayTime > 0) for (let w = 0; w < stayTime; w += c.rt.time.deltaTime) yield;
        else yield;
        for (let e = 0; e < timeDown; e += c.rt.time.deltaTime) {
          set(amount + (0 - amount) * (e / timeDown));
          yield;
        }
        set(0);
        yield;
        if (repeating && stayDownTime > 0) for (let w = 0; w < stayDownTime; w += c.rt.time.deltaTime) yield;
      } while (repeating && (!hadRepeat || repeatTimes >= 0));
      target.done = true;
    })();
  }
  UR.component('SpriteFlash', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.single = null;      // { color, amount, routine, done }
      c.repeating = [];     // [{ color, amount, routine, done, priority }]
      c.isBlocked = false;
      c.extraMixAmount = 0;
      c.extraMixColor = [1, 1, 1, 1];
      c.flash = (color, amount, timeUp, stayTime, timeDown, stayDownTime = 0, repeating = false, repeatTimes = 0) => {
        const entry = { color, amount: 0, done: false };
        entry.routine = flashRoutine(c, amount, timeUp, stayTime, timeDown, stayDownTime, repeating, repeatTimes, entry);
        if (repeating) c.repeating.push(entry);
        else c.single = c.go.activeInHierarchy ? entry : null;
        return entry;
      };
      // UpdateMaterial: [amount, colour] the renderer shows.
      c.current = () => {
        const rep = c.repeating.length ? c.repeating[c.repeating.length - 1] : null;
        let amount;
        let color;
        if (c.single && !rep) {
          amount = c.single.amount;
          color = c.single.color;
        } else if (!c.single && rep) {
          amount = rep.amount;
          color = rep.color;
        } else if (c.single && rep) {
          const t = c.single.amount;
          amount = rep.amount + (c.single.amount - rep.amount) * t;
          color = rep.color.map((x, i) => x + (c.single.color[i] - x) * t);
        } else {
          amount = 0;
          color = [1, 1, 1];
        }
        if (c.extraMixAmount > 0) {
          amount += (1 - amount) * c.extraMixAmount;
          color = color.map((x, i) => x + (c.extraMixColor[i] - x) * c.extraMixAmount);
        }
        return [c.isBlocked ? 0 : amount, color];
      };
    },
    update(c) {
      if (c.single) {
        c.single.routine.next();
        if (c.single.done) c.single = null;
      }
      for (const r of c.repeating.slice()) {
        r.routine.next();
        if (r.done) c.repeating.splice(c.repeating.indexOf(r), 1);
      }
    },
    onDisable(c) {
      c.single = null;
      c.repeating.length = 0;
    },
    methods: Object.assign({
      CancelFlash(c) {
        c.single = null;
        c.repeating.length = 0;
      },
      CancelSingleFlash(c) { c.single = null; },
      CancelRepeatingFlash(c) { c.repeating.length = 0; }
    }, Object.fromEntries(Object.entries(FLASHES).map(([name, a]) => [name, c => c.flash(...a)])))
  });

  // ---------------------------------------------------------------- HealthManager (HealthManager.cs)
  // Hits arrive as a HitInstance { attackType, magnitude, direction (degrees), damage (already scaled by the platform
  // for the main body), stunDamage, source: { x, y } (units), nonLethal, ignoreInvulnerable }. The main body: the
  // platform's damageBoss splits TakeDamage around its own HP drop (factory hooks); other bodies: hm.hit(hit).
  UR.component('HealthManager', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.hp = f.hp || 0;
      c.initHp = c.hp;
      c.invincible = !!f.invincible;
      c.invincibleFromDirection = f.invincibleFromDirection || 0;
      c.piercable = !!f.piercable;
      c.hasSpecialDeath = !!f.hasSpecialDeath;
      c.deathReset = !!f.deathReset;
      c.preventInvincibleEffect = !!f.preventInvincibleEffect;
      c.preventInvincibleShake = !!f.preventInvincibleShake;
      c.preventInvincibleAttackBlock = !!f.preventInvincibleAttackBlock;
      c.invincibleRecoil = !!f.invincibleRecoil;
      c.immuneToNailAttacks = !!f.immuneToNailAttacks;
      c.immuneToExplosions = !!f.immuneToExplosions;
      c.immuneToSpikes = !!f.immuneToSpikes;
      c.immuneToTraps = !!f.immuneToTraps;
      c.preventDeathAfterHero = !!f.preventDeathAfterHero;
      c.bigEnemyDeath = !!f.bigEnemyDeath;
      c.battleScene = null; // SetBattleScene (BattleWave): Die decrements its enemy count
      c.damageOverride = false;
      const ds = f.damageScaling || {};
      c.damageScaling = [1, 2, 3, 4, 5].map(i => (ds[`Level${i}Mult`] ?? 1));
      c.isDead = false;
      c.hasTakenDamage = false; // TakeDamage sets it before the HP drop; RefillHP clears it
      c.tinkTimer = 0;
      c.evasionByHitRemaining = -1;
      c.lastAttackType = 'Generic';
      c.directionOfLastAttack = 0;
      c.tookDamage = [];     // TookDamage event listeners (DamageHero.OnDamaged, AlertRange)
      c.onDeath = [];        // OnDeath listeners (the factory: victory, HUD)
      c.effectOrigin = U.v3(f.effectOrigin);
      c.isBlockingByDirection = (card, attackType) => isBlockingByDirection(c, card, attackType);
      c.hit = hit => hmHit(c, hit);
      c.die = (direction, attackType, ignoreEvasion, overrideSpecialDeath) =>
        hmDie(c, direction ?? null, attackType || 'Generic', ignoreEvasion, !!overrideSpecialDeath);
    },
    awake(c) {
      c.recoil = c.go.getComponent('Recoil');
      c.hitEffects = c.go.getComponent('EnemyHitEffectsRegular');
      c.deathEffects = c.go.getComponent('EnemyDeathEffects');
      c.damageHero = c.go.getComponent('DamageHero');
      c.boxCollider = c.go.getComponent('BoxCollider2D');
      c.stunControlFsm = c.go.fsm('Stun Control') || c.go.fsm('Stun');
      c.hp = c.initHp; // HealToMax
    },
    start(c) {
      c.evasionByHitRemaining = -1;
    },
    update(c, dt) {
      if (!c.isDead && U.pos(c.go)[1] < -400) hmDie(c, null, 'Generic', false);
      c.evasionByHitRemaining -= dt;
      if (c.tinkTimer > 0) c.tinkTimer -= dt;
    },
    methods: {
      SetIsDead(c, v) { c.isDead = !!v; },
      SetDead(c) { c.isDead = true; },
      SetBattleScene(c, go) { c.battleScene = go || null; },
      SetPreventInvincibleEffect(c, v) { c.preventInvincibleEffect = !!v; },
      SetDamageOverride(c, v) { c.damageOverride = !!v; },
      HealToMax(c) { c.hp = c.initHp; },
      RefillHP(c) {
        c.hp = c.initHp;
        c.hasTakenDamage = false;
      },
      SetImmuneToNailAttacks(c, v) { c.immuneToNailAttacks = !!v; },
      SetImmuneToSpikes(c, v) { c.immuneToSpikes = !!v; },
      SetImmuneToTraps(c, v) { c.immuneToTraps = !!v; },
      SendDeathEvent(c) { for (const fn of c.onDeath) fn(c); }
    }
  });

  // HealthManager.IsBlockingByDirection
  function isBlockingByDirection(c, card, attackType) {
    if (!c.invincible) return false;
    if (attackType === 'Lava' || attackType === 'Coal') return false;
    if ((attackType === 'Spell' || attackType === 'SharpShadow' || attackType === 'Explosion') && c.go.compareTag('Spell Vulnerable')) return false;
    if ((c.piercable || c.invincibleFromDirection !== 0) && (attackType === 'Explosion' || attackType === 'Lightning')) return false;
    const d = c.invincibleFromDirection;
    if (d === 0) return true;
    switch (card) {
      case 0: return [1, 5, 8, 10, 12, 13].includes(d);
      case 1: return [2, 5, 6, 7, 8, 9, 13].includes(d);
      case 2: return [3, 6, 9, 11, 12, 13].includes(d);
      case 3: return d === 4 || (d >= 7 && d <= 12);
      default: return false;
    }
  }

  function hitCardinal(c, hit) {
    return U.cardinal(hit.direction || 0);
  }

  // HealthManager.Hit: -> 'none' | 'invincible' | 'damage'
  function hmHit(c, hit) {
    if (c.isDead || c.evasionByHitRemaining > 0) return 'none';
    if (hit.damage <= 0 && !hit.canWeakHit) return 'none';
    const card = hitCardinal(c, hit);
    if (isBlockingByDirection(c, card, hit.attackType)) {
      hmInvincible(c, hit);
      return 'invincible';
    }
    const dmg = hmTakeDamageEvents(c, hit, true);
    if (dmg === null) return 'none';
    c.hp = Math.max(c.hp - dmg, -1000);
    if (hit.nonLethal && c.hp <= 0) c.hp = 1;
    hmAfterDamage(c, hit);
    return 'damage';
  }

  // HealthManager.Invincible: BLOCKED HIT, HIT (tink timer), BLOCKED HIT R / L / U / BLOCKED DOWN, recoil when
  // invincibleRecoil, the block effect and sound (unless preventInvincibleEffect). The hero's side (recoil, pogo) is the
  // platform's (checkAttackHitbox on a blocked hit).
  function hmInvincible(c, hit) {
    const card = hitCardinal(c, hit);
    c.directionOfLastAttack = card;
    c.lastAttackType = hit.attackType;
    c.go.sendEvent('BLOCKED HIT');
    if (c.invincibleRecoil && c.recoil) c.recoil.recoilByDirection(card, hit.magnitude ?? 1);
    if (c.tinkTimer <= 0) {
      c.go.sendEvent('HIT');
      if (!c.preventInvincibleEffect) {
        if (c.boxCollider) c.go.sendEvent(['BLOCKED HIT R', 'BLOCKED HIT U', 'BLOCKED HIT L', 'BLOCKED DOWN'][card]);
        const api = c.rt.api;
        if (api) {
          api.audio.playHitRejected();
          if (c.rt.hooks.blockedHitEffect) c.rt.hooks.blockedHitEffect(c, card, hit);
        }
      }
      c.tinkTimer = 0.1;
    }
    c.evasionByHitRemaining = 0;
  }

  // HealthManager.TakeDamage up to the HP drop: immunity, damage scaling (other bodies), the events, Recoil, the hit
  // effects. Returns the damage to take (Mathf.RoundToInt(DamageDealt * Multiplier); damageOverride 1) or null.
  function hmTakeDamageEvents(c, hit, applyScaling) {
    if (hmImmune(c, hit)) return null;
    let damage = hit.damage;
    if (applyScaling) damage = U.roundToInt(damage * hmScaling(c, hit));
    const card = hitCardinal(c, hit);
    c.directionOfLastAttack = card;
    c.lastAttackType = hit.attackType;
    c.lastHit = hit;
    const weak = damage <= 0;
    if (hit.attackType === 'Heavy') c.go.sendEvent('TOOK HEAVY DAMAGE');
    c.go.sendEvent('HIT');
    c.go.sendEvent('TOOK DAMAGE');
    c.go.sendEvent('SING DURATION END');
    if (weak) c.go.sendEvent('WEAK HIT');
    if (hit.attackType === 'Spell') c.go.sendEvent('TOOK SPELL DAMAGE');
    if (hit.attackType === 'Explosion') c.go.sendEvent('TOOK EXPLOSION DAMAGE');
    if (c.recoil) c.recoil.recoilByDirection(card, hit.magnitude ?? 1);
    if (c.hitEffects) c.hitEffects.receiveHitEffect(hit);
    c.hasTakenDamage = true;
    return c.damageOverride ? 1 : U.roundToInt(damage * (hit.multiplier ?? 1));
  }

  function hmScaling(c, hit) {
    const api = c.rt.api;
    const pd = api && (api.hero || api.player);
    const level = hit.damageClass === 'nail' ? (pd ? pd.nailUpgrades : 0) : hit.damageClass === 'tool' ? (pd ? pd.toolKitUpgrades : 0) : -1;
    return level >= 0 ? c.damageScaling[Math.min(4, level)] : 1;
  }

  function hmImmune(c, hit) {
    switch (hit.attackType) {
      case 'Nail': return c.immuneToNailAttacks;
      case 'Spikes': return c.immuneToSpikes;
      case 'Trap': return c.immuneToTraps;
      case 'Explosion':
        if (c.immuneToExplosions) {
          c.go.sendEvent('BLOCKED EXPLOSION');
          return true;
        }
        return false;
      default: return false;
    }
  }

  // After the HP drop: TookDamage + NonFatalHit + ApplyStunDamage, or Die along the hit (corpse direction).
  function hmAfterDamage(c, hit) {
    if (c.hp > 0) {
      for (const fn of c.tookDamage.slice()) fn(c);
      if (!hit.ignoreInvulnerable) c.evasionByHitRemaining = 0; // NonFatalHit without an alternate hit animation
      hmApplyStunDamage(c, hit.stunDamage ?? 1);
      return;
    }
    let dir = hit.direction || 0;
    // A player attack straight down: the corpse flies along the hero's facing.
    if (Math.abs(dir - 270) < 1e-6 && !hit.useCorpseDirection) {
      const h = U.hero(c.rt);
      dir = h && h.facing === -1 ? 180 : 0;
    }
    // GetMagnitudeMultForType(Corpse): CorpseMagnitudeMultiplier when the hit has one, else MagnitudeMultiplier.
    hmDie(c, dir, hit.attackType, !!hit.ignoreInvulnerable, false, hit.corpseMagnitude ?? hit.magnitude ?? 1);
  }

  // HealthManager.ApplyStunDamage: 'Stun Damage' on the Stun Control FSM, STUN DAMAGE.
  function hmApplyStunDamage(c, stunDamage) {
    const fsm = c.stunControlFsm;
    if (!fsm || stunDamage <= 1.401298e-45) return;
    fsm.setVariable('Stun Damage', stunDamage);
    fsm.event('STUN DAMAGE');
  }

  // HealthManager.Die (memory scene: no drops): unless overrideSpecialDeath (InstaDeath), ZERO HP (and LAVA DEATH),
  // special death stops there, else FATAL DAMAGE (HealthManager.cs:1660-1679); then isDead, DamageHero off, the
  // BattleScene's DecrementEnemy / DecrementBigEnemy, OnDeath, EnemyDeathEffects (corpse).
  function hmDie(c, direction, attackType, ignoreEvasion, overrideSpecialDeath = false, corpseFlingMultiplier = 1) {
    if (c.isDead) return;
    const h = U.hero(c.rt);
    if (c.preventDeathAfterHero && h && h.dead) return;
    if (!overrideSpecialDeath) {
      const target = c.zeroHPEventOverride || c.go;
      target.sendEvent('ZERO HP');
      if (attackType === 'Lava') target.sendEvent('LAVA DEATH');
      if (c.hasSpecialDeath) {
        if (!ignoreEvasion) c.evasionByHitRemaining = 0;
        return;
      }
      target.sendEvent('FATAL DAMAGE');
    }
    c.isDead = true;
    if (c.damageHero) c.damageHero.damageDealt = 0;
    const bs = c.battleScene && c.battleScene.getComponent('BattleScene');
    if (bs) bs.def.methods[c.bigEnemyDeath ? 'DecrementBigEnemy' : 'DecrementEnemy'](bs);
    for (const fn of c.onDeath.slice()) fn(c);
    // (attackType Splatter: corpseSplatPrefab instead; the platform never sends it.)
    if (c.deathEffects) {
      if (attackType === 'RuinsWater' || attackType === 'Acid' || attackType === 'Generic') c.deathEffects.skipKillFreeze = true;
      c.deathEffects.receiveDeathEvent(direction, attackType, c.deathReset, corpseFlingMultiplier);
    }
  }
  U.hmTakeDamageEvents = hmTakeDamageEvents;
  U.hmAfterDamage = hmAfterDamage;
  U.hmInvincible = hmInvincible;
  U.hmDie = hmDie;

  // ---------------------------------------------------------------- DamageHero (DamageHero.cs / HeroBox.CheckForDamage)
  // Each fixed step its object's enabled colliders that touch the hero's HeroBox damage her (the factory's hook:
  // hooks.hurtHero(masks, sourceUx, damageHero)). canClashTink colliders clash with her slashes (factory tryNailClash).
  UR.component('DamageHero', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.damageDealt = f.damageDealt ?? 1;
      c.initialValue = null;
      c.hazardType = f.hazardType ?? 1;
      c.damagePropertyFlags = f.damagePropertyFlags || 0;
      c.resetOnEnable = !!f.resetOnEnable;
      c.canClashTink = !!f.canClashTink;
      c.noClashFreeze = !!f.noClashFreeze;
      c.forceParry = !!f.forceParry;
      c.damageAllowedTime = 0;
      c.preventClashTink = false;
      c.setCooldown = t => {
        if (t > 0) c.damageAllowedTime = Math.max(c.damageAllowedTime, c.rt.time.time + t);
      };
    },
    awake(c) {
      c.healthManager = c.go.getComponentInParent('HealthManager');
      if (c.healthManager) c.healthManager.tookDamage.push(() => { c.preventClashTink = true; });
      // DamageHero.OnAwake (DamageHero.cs:193): a STEAM hazard (HazardType 10) gets a PlayMakerFSM from
      // Gameplay.the heroMultiWounderFsmTemplate (the export's data.gameplay) with 'z2 Steam Hazard' set, and deals no
      // damage itself.
      const tplRef = c.hazardType === 10 && c.rt.data.gameplay && c.rt.data.gameplay.hornetMultiWounderFsmTemplate;
      const tpl = tplRef ? c.rt.ref(tplRef, c.go) : null;
      if (tpl && tpl.fsm) {
        const pm = c.go.addComponent('PlayMakerFSM', { fsm: tpl.fsm });
        pm.fsm.setVariable('z2 Steam Hazard', true);
        c.damageDealt = 0;
      } else if (c.hazardType === 10) U.warnOnce(c.rt, 'steamWounder', `[3a/fsm-2d] ${c.go.path}: STEAM DamageHero without data.gameplay.hornetMultiWounderFsmTemplate`);
    },
    onEnable(c) {
      if (c.resetOnEnable) {
        if (c.initialValue === null) c.initialValue = c.damageDealt;
        else c.damageDealt = c.initialValue;
      }
      c.preventClashTink = false;
      // Physics2D.IgnoreCollision with the parent rigidbody's colliders.
      const parent = c.go.parent;
      const rb = parent && parent.getComponentInParent('Rigidbody2D');
      if (rb) {
        const world = P.worldOf(c.rt);
        const mine = c.go.getComponents('Collider2D');
        for (const g of [rb.go, ...rb.go.getComponentsInChildren('Collider2D', true).map(x => x.go)]) {
          for (const pc of g.getComponents('Collider2D')) {
            if (P.attachedBody(pc) !== rb) continue;
            for (const m of mine) if (m !== pc) world.ignore(m, pc, true);
          }
        }
      }
    },
    methods: {
      SetDamageAmount(c, v) { c.damageDealt = v; },
      SetCooldown(c, t) { c.setCooldown(t); }
    }
  });

  // HazardRespawnTrigger (HazardRespawnTrigger.cs): the hero's body (layer 9) entering its trigger makes its
  // respawnMarker PlayerData's hazard respawn (fireOnce: the first time only). rt.hazardRespawn = { marker, facing }
  // (HazardRespawnMarker.respawnFacingDirection: 0 None, 1 Left, 2 Right); the factory's arena hazardRespawn() reads it.
  UR.component('HazardRespawnTrigger', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.inactive = false;
    },
    onTriggerEnter2D(c, other) {
      if (c.inactive || !other || !other.go || other.go.layer !== 9) return;
      const marker = c.fields.respawnMarker ? c.rt.ref(c.fields.respawnMarker, c.go) : null;
      if (!marker) return;
      c.rt.hazardRespawn = { marker: marker.go || marker, facing: (marker.fields && marker.fields.respawnFacingDirection) || 0 };
      if (c.fields.fireOnce) c.inactive = true;
    }
  });

  // EnemySingDuration (EnemySingDuration.cs): the sing cooldown (StartSingCooldown: Random.Range(3, 5) s) that
  // CheckHeroPerformanceRegion(V2) asks through CheckCanSing before a new reaction; Stun Control resets it.
  UR.component('EnemySingDuration', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.cooldownTimer = 0;
      c.checkCanSing = () => c.cooldownTimer <= 0;
    },
    update(c, dt) {
      if (c.cooldownTimer > 0) c.cooldownTimer -= dt;
    },
    methods: {
      StartSingCooldown(c) { c.cooldownTimer = c.rt.range(3, 5); },
      CheckCanSing(c) { return c.checkCanSing(); },
      ResetSingCooldown(c) { c.cooldownTimer = 0; }
    }
  });

  // PlayerData-driven scene setup (PlayerDataTest.cs, PlayerDataTestResponse.cs, DeactivateIfPlayerdataTrue/False.cs)
  // against the run's rt.playerData (missing fields read as the type's default), and EventResponder.cs.
  // PlayerDataTest.IsFulfilled: no groups -> true; any group whose tests all pass. Test types Bool 0, Int 1, Float 2,
  // Enum 3 (its int value), String 4; NumType Equal / NotEqual / LessThan / MoreThan; StringType Equal / NotEqual /
  // Contains / NotContains.
  U.playerDataTest = function (rt, test) {
    const groups = (test && test.TestGroups) || [];
    if (!groups.length) return true;
    const pd = rt.playerData || {};
    const one = (t) => {
      const v = pd[t.FieldName];
      switch (t.Type) {
        case 0: return !!v === !!t.BoolValue;
        case 1: case 2: case 3: {
          const num = +(v || 0);
          const ref = t.Type === 2 ? t.FloatValue : t.IntValue;
          return [num === ref, num !== ref, num < ref, num > ref][t.NumType] ?? false;
        }
        case 4: {
          const s = v == null ? '' : String(v);
          const ref = t.StringValue || '';
          return [s === ref, s !== ref, s.includes(ref), !s.includes(ref)][t.StringType] ?? false;
        }
        default: return false;
      }
    };
    return groups.some(g => (g.Tests || []).every(one));
  };
  // runOn: 0 StartThenOnEnable, 1 JustStart, 2 OnEnable, 3 Awake.
  UR.component('PlayerDataTestResponse', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.hasStarted = false;
      c.evaluate = () => U.invokeUnityEvent(c.rt, c.go, U.playerDataTest(c.rt, c.fields.test) ? c.fields.IsFullfilled : c.fields.IsNotFulfilled);
    },
    awake(c) {
      if (c.fields.runOn === 3) c.evaluate();
    },
    start(c) {
      if (c.fields.runOn === 1 || !c.fields.runOn) {
        c.hasStarted = true;
        c.evaluate();
      }
    },
    onEnable(c) {
      if (!c.fields.runOn ? c.hasStarted : c.fields.runOn === 2) c.evaluate();
    }
  });
  for (const [type, when] of [['DeactivateIfPlayerdataTrue', true], ['DeactivateIfPlayerdataFalse', false]]) {
    UR.component(type, {
      extends: ['MonoBehaviour', 'Behaviour'],
      create(c) {
        c.hasStarted = false;
        c.evaluate = () => {
          if (!!(c.rt.playerData || {})[c.fields.boolName] !== when) return;
          const target = c.fields.objectToDeactivate ? c.rt.ref(c.fields.objectToDeactivate, c.go) : null;
          (target || c.go).setActive(false);
        };
      },
      start(c) {
        c.hasStarted = true;
        c.evaluate();
      },
      onEnable(c) {
        // DeactivateIfPlayerdataTrue: unless waitForStart; DeactivateIfPlayerdataFalse: only after Start.
        if (when ? !c.fields.waitForStart || c.hasStarted : c.hasStarted) c.evaluate();
      }
    });
  }
  // EventResponder: its EventBase receiver (an EventRegister's ReceivedEvent) -> after Random.Range(delay) (a coroutine:
  // stops while the object is inactive) OnRespond, sendEventRegister, then the PlayMakerFSM targets (up to the first
  // empty one). requireActive: only while isActiveAndEnabled.
  UR.component('EventResponder', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.pending = -1;
      c.doResponses = () => {
        U.invokeUnityEvent(c.rt, c.go, c.fields.OnRespond);
        if (c.fields.sendEventRegister) c.rt.sendEventRegister(c.fields.sendEventRegister);
        for (const t of c.fields.playmakerEventTargets || []) {
          const pm = t.EventTarget ? c.rt.ref(t.EventTarget, c.go) : null;
          if (!pm || !pm.fsm || !t.EventName) break;
          pm.fsm.event(t.EventName);
        }
      };
      c.respond = () => {
        if (c.fields.requireActive && !(c.enabled && c.go.activeInHierarchy)) return;
        c.pending = -1;
        const d = c.fields.delay || {};
        const t = c.rt.range(d.Start || 0, d.End || 0);
        if (t > 0) c.pending = t;
        else c.doResponses();
      };
    },
    awake(c) {
      const reg = c.fields.eventReceiver ? c.rt.ref(c.fields.eventReceiver, c.go) : null;
      if (reg && reg.receivedEvent) reg.receivedEvent.push(c.respond);
    },
    update(c, dt) {
      if (c.pending < 0) return;
      c.pending -= dt;
      if (c.pending <= 0) {
        c.pending = -1;
        c.doResponses();
      }
    },
    onDisable(c) { c.pending = -1; },
    methods: {
      Respond(c) { c.respond(); },
      CancelRespond(c) { c.pending = -1; }
    }
  });

  // HeroBox.TakeDamageFromDamager for every DamageHero whose object's collider overlaps the HeroBox this step.
  U.damageHeroPass = function (rt) {
    const box = rt.hooks.heroBox ? rt.hooks.heroBox() : null;
    if (!box || !rt.hooks.hurtHero) return;
    let best = null;
    for (const go of rt.objects.values()) {
      if (!go.activeInHierarchy) continue;
      const dh = go.getComponent('DamageHero');
      if (!dh || dh._destroyed) continue;
      if (rt.time.time < dh.damageAllowedTime) continue;
      const amount = dh.enabled ? dh.damageDealt : 0;
      if (amount === 0) continue;
      let touches = false;
      for (const col of go.components) {
        if (!col.kind || !col.enabled) continue;
        // Hero Box (20) only meets the layers it collides with (Enemies, Projectiles, Attack, Enemy Attack, …).
        if (!P.worldOf(rt).layersCollide(go.layer, 20)) continue;
        if (rt.hooks.heroBoxTouches(col)) {
          touches = true;
          break;
        }
      }
      if (!touches) continue;
      if (!best || amount > best.amount) best = { dh, amount };
    }
    if (best) rt.hooks.hurtHero(best.amount, U.pos(best.dh.go)[0], best.dh);
  };

  // ---------------------------------------------------------------- Recoil (Recoil.cs)
  UR.component('Recoil', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.freezeInPlace = !!f.FreezeInPlace;
      c.recoilSpeedBase = f.recoilSpeedBase ?? 15;
      c.recoilDuration = f.recoilDuration ?? 0.5;
      c.isUpBlocked = !!f.IsUpBlocked;
      c.isDownBlocked = !!f.IsDownBlocked;
      c.isLeftBlocked = !!f.IsLeftBlocked;
      c.isRightBlocked = !!f.IsRightBlocked;
      c.state = 'Ready';
      c.recoilTimeRemaining = 0;
      c.recoilSpeed = 0;
      c.sweep = null;
      c.recoilByDirection = (dir, magnitude) => recoilByDirection(c, dir, magnitude);
      c.cancelRecoil = () => cancelRecoil(c);
    },
    awake(c) {
      c.body = c.go.getComponent('Rigidbody2D');
    },
    onEnable(c) {
      cancelRecoil(c);
    },
    fixedUpdate(c, dt) {
      recoilPhysics(c, dt);
    },
    methods: {
      SetRecoilSpeed(c, v) { c.recoilSpeedBase = v; },
      CancelRecoil(c) { cancelRecoil(c); },
      RecoilDirectly(c, dir) { recoilByDirection(c, dir, 1); }
    }
  });

  function recoilByDirection(c, dir, magnitude) {
    const speed = c.recoilSpeedBase * magnitude;
    if (c.state !== 'Ready') {
      const left = c.recoilSpeed * (c.recoilTimeRemaining / c.recoilDuration);
      if (speed < left) return;
    }
    if (c.freezeInPlace) {
      c.state = 'Frozen';
      if (c.body) c.body.velocity = [0, 0];
      c.go.sendEvent('FREEZE IN PLACE');
      c.recoilTimeRemaining = c.recoilDuration;
      recoilPhysics(c, 0);
      return;
    }
    if ((dir === 1 && c.isUpBlocked) || (dir === 3 && c.isDownBlocked) || (dir === 2 && c.isLeftBlocked) || (dir === 0 && c.isRightBlocked)) return;
    const events = { 2: ['RECOIL HORIZONTAL', 'HIT LEFT'], 0: ['RECOIL HORIZONTAL', 'HIT RIGHT'], 3: ['HIT DOWN'], 1: ['HIT UP'] }[dir];
    if (!events) return;
    for (const e of events) c.go.sendEvent(e);
    c.go.sendEvent('RECOIL');
    const col = c.go.getComponent('Collider2D') || c.go.getComponentInChildren('Collider2D');
    if (!col) return;
    c.state = 'Recoiling';
    c.recoilSpeed = speed;
    c.sweep = { collider: col, dir, sweeping: true };
    c.recoilTimeRemaining = c.recoilDuration;
    recoilPhysics(c, 0);
  }

  function cancelRecoil(c) {
    if (c.state !== 'Ready') {
      c.state = 'Ready';
      c.go.sendEvent('RECOIL END');
    }
  }

  // Sweep.Check(distance, Terrain): three rays from inside the leading face (skin 0.1) clip the move.
  function sweepCheck(rt, col, dir, distance) {
    if (distance <= 0) return [false, 0];
    const b = col.bounds();
    const ext = [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2];
    const D = [[1, 0], [0, 1], [-1, 0], [0, -1]][dir];
    const v = [ext[0] * D[0], ext[1] * D[1]];
    const face = [b.center[0] + v[0], b.center[1] + v[1]];
    const across = [ext[0] * Math.abs(D[1]), ext[1] * Math.abs(D[0])];
    const skin = Math.max(Math.hypot(v[0], v[1]) * 2 - 0.1, 0.1);
    const side = [D[1], -D[0]]; // Cross(Direction, -forward)
    let clipped = distance;
    const world = P.worldOf(rt);
    for (let i = 0; i < 3; i++) {
      const t = 2 * (i / 2) - 1;
      const o = [face[0] + across[0] * t - D[0] * skin + side[0] * t * 0.01, face[1] + across[1] * t - D[1] * skin + side[1] * t * 0.01];
      const hit = world.raycast(o, D, distance + skin, 256, { noTriggers: true });
      if (hit && hit.distance - skin < clipped) clipped = hit.distance - skin;
    }
    return [distance - clipped > 1.1920929e-7, clipped];
  }

  function recoilPhysics(c, dt) {
    if (c.state === 'Frozen') {
      if (c.body) c.body.velocity = [0, 0];
      c.recoilTimeRemaining -= dt;
      if (c.recoilTimeRemaining <= 0) cancelRecoil(c);
      return;
    }
    if (c.state !== 'Recoiling') return;
    const s = c.sweep;
    if (s.sweeping) {
      const [blocked, dist] = sweepCheck(c.rt, s.collider, s.dir, c.recoilSpeed * dt);
      if (blocked) s.sweeping = false;
      if (dist > 1.1920929e-7) {
        const D = [[1, 0], [0, 1], [-1, 0], [0, -1]][s.dir];
        const p = c.go.transform.getPosition();
        c.go.transform.setPosition([p[0] + D[0] * dist, p[1] + D[1] * dist, p[2]]);
      }
    }
    c.recoilTimeRemaining -= dt;
    if (c.recoilTimeRemaining <= 0) cancelRecoil(c);
  }

  // ---------------------------------------------------------------- hit / death effects
  // EnemyHitEffectsRegular.ReceiveHitEffect: DAMAGE FLASH (recursive) once per frame, the SpriteFlash enemy-hit flash;
  // the profile's blood / slash effects are the platform's hit effects (damageBoss).
  UR.component('EnemyHitEffectsRegular', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.sendDamageFlashEvent = c.fields.sendDamageFlashEvent !== false;
      c.effectOrigin = U.v3(c.fields.effectOrigin);
      c.didFireThisFrame = false;
      c.receiveHitEffect = hit => {
        if (c.didFireThisFrame) return;
        c.didFireThisFrame = true;
        if (c.sendDamageFlashEvent) c.go.sendEvent('DAMAGE FLASH', true);
        if (!hit.forceNotWeakHit && hit.damage <= 0) return;
        const flash = c.go.getComponent('SpriteFlash');
        if (flash) {
          if (hit.attackType === 'Coal') FLASH_CALL(flash, 'FlashCoal');
          else FLASH_CALL(flash, hit.rageHit ? 'FlashEnemyHitRage' : 'FlashEnemyHit');
        }
      };
    },
    update(c) {
      c.didFireThisFrame = false;
    },
    methods: {
      SetEffectOrigin(c, v) { c.effectOrigin = U.v3(v); }
    }
  });
  function FLASH_CALL(flash, name) {
    flash.def.methods[name](flash);
  }

  // EnemyDeathEffects.cs + EnemyDeathEffectsRegular.cs. OnAwake (Awake, or IInitialisable): PreInstantiate (corpsePrefab
  // and altCorpses instantiated under the enemy at TransformPoint(corpseSpawnPoint), IInitialisable.DoFullInit, then
  // inactive) unless manualPreInstantiate; a recyclable corpse is pooled instead (PersonalObjectPool, 1, initialised);
  // the profile's personal pool. ReceiveDeathEvent / EmitCorpse / EmitEffects follow the C#. EmitSound() is empty in
  // this build (the obsolete deathSounds list never plays); the profile's deathSounds play in SpawnEffects. Game meta
  // (journal, PlayerData, achievements, PersistentBoolItem.SaveState) is a no-op. Not ported, unreached by these
  // enemies: black-thread corpses (GetBlackThreadAmount is 0 without a threaded BlackThreadState), TagDamageTaker /
  // damage-source burn effects (hits carry no source object), quest drops; global prefabs that are not exported:
  // GlobalSettings.Corpse.EnemyLavaDeath and BloodSpawner's Effects.BloodParticlePrefab (no blood is drawn).
  // IsVisible (renderer.isVisible): U.rendererVisible, the renderer's object position inside the platform camera view.
  const ATTACK_TYPES = ['Nail', 'Generic', 'Spell', 'Acid', 'Splatter', 'RuinsWater', 'SharpShadow', 'NailBeam', 'Lava',
    'Lightning', 'Hunter', 'Explosion', 'Coal', 'Trap', 'ExtractMoss', 'Piercer_OBSOLETE', 'Heavy', 'Spikes',
    'RapidBullet_OBSOLETE', 'Fire'];
  UR.component('EnemyDeathEffectsRegular', {
    extends: ['EnemyDeathEffects', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.corpsePrefab = c.rt.ref(f.corpsePrefab, c.go);
      c.altCorpses = (f.altCorpses || []).map(a => ({ mask: a.AttackTypeMask | 0, prefab: c.rt.ref(a.Prefab, c.go) }));
      c.isCorpseRecyclable = !!f.isCorpseRecyclable;
      c.manualPreInstantiate = !!f.manualPreInstantiate;
      c.corpseFacesRight = !!f.corpseFacesRight;
      c.overrideDeathDirection = !!f.overrideDeathDirection;
      c.corpseFlingSpeed = f.corpseFlingSpeed || 0;
      c.corpseSpawnPoint = U.v3(f.corpseSpawnPoint);
      c.effectOrigin = U.v3(f.effectOrigin);
      c.lowCorpseArc = !!f.lowCorpseArc;
      c.recycle = !!f.recycle;
      c.rotateCorpse = !!f.rotateCorpse;
      c.corpseMatchesEnemyScale = !!f.corpseMatchesEnemyScale;
      c.audioSnapshotOnDeath = f.audioSnapshotOnDeath || null;
      c.sendEventRegister = f.sendEventRegister || '';
      c.deathCameraShake = f.deathCameraShake || null;
      c.doNotSpawnCorpse = !!f.doNotSpawnCorpse;
      c.profile = U.asset(c.rt, f.profile);
      c.skipKillFreeze = false; // SkipKillFreeze (HealthManager.Die)
      c.didFire = false;
      c.instantiatedCorpses = null;
      c.preInstantiated = false;
      c.hasAwaken = false;
      c.hasStarted = false;
      c.hitEffects = null;
      c.receiveDeathEvent = (direction, attackType, resetDeathEvent = false, corpseFlingMultiplier = 1) =>
        receiveDeathEvent(c, direction ?? null, attackType || 'Generic', corpseFlingMultiplier, !!resetDeathEvent);
      c.emitCorpse = (direction, flingMultiplier, attackType) => emitCorpse(c, direction ?? null, flingMultiplier, attackType);
      c.emitEffects = corpse => emitDeathEffects(c, corpse);
    },
    awake(c) {
      deathEffectsOnAwake(c);
    },
    methods: {
      OnAwake: deathEffectsOnAwake,
      OnStart(c) {
        deathEffectsOnAwake(c);
        if (c.hasStarted) return false;
        c.hasStarted = true;
        return true;
      },
      PreInstantiate: preInstantiateCorpses
    }
  });

  // EnemyDeathEffects.OnAwake + EnemyDeathEffectsRegular.OnAwake (hitEffects, profile.EnsurePersonalPool).
  function deathEffectsOnAwake(c) {
    if (c.hasAwaken) return false;
    c.hasAwaken = true;
    if (!c.manualPreInstantiate) preInstantiateCorpses(c);
    if (c.isCorpseRecyclable && c.corpsePrefab) UR.PersonalObjectPool.ensurePooledInScene(c.go, c.corpsePrefab, 1, true, true);
    c.hitEffects = c.go.getComponent('EnemyHitEffectsRegular');
    if (c.profile) deathProfileEnsurePool(c.rt, c.profile, c.go);
    return true;
  }

  function preInstantiateCorpses(c) {
    if (c.isCorpseRecyclable || c.preInstantiated) return;
    c.preInstantiated = true;
    if (c.instantiatedCorpses || (!c.corpsePrefab && !c.altCorpses.length)) return;
    const t = c.go.transform;
    c.instantiatedCorpses = [];
    for (let i = 0; i <= c.altCorpses.length; i++) {
      const tpl = i === 0 ? c.corpsePrefab : c.altCorpses[i - 1].prefab;
      const go = tpl ? c.rt.instantiate(tpl, { position: t.transformPoint(c.corpseSpawnPoint), rotation: UR.Q_ID, parent: c.go }) : null;
      if (go) {
        initialisableDoFullInit(go);
        go.setActive(false);
      }
      c.instantiatedCorpses.push(go);
    }
  }

  // IInitialisable.DoFullInit: OnAwake + OnStart of every IInitialisable in the tree (components whose port has both
  // methods), then PersonalObjectPool.CreateIfRequired(forced when inactive).
  function initialisableDoFullInit(go) {
    const comps = [];
    const visit = g => {
      for (const k of g.components) {
        const m = k.def && k.def.methods;
        if (m && m.OnAwake && m.OnStart) comps.push(k);
      }
      for (const t of g.transform.children) visit(t.go);
    };
    visit(go);
    for (const k of comps) {
      k.def.methods.OnAwake(k);
      k.def.methods.OnStart(k);
    }
    UR.PersonalObjectPool.createIfRequired(go, !go.activeSelf);
  }

  function instantiatedCorpse(c, attackType) {
    if (!c.instantiatedCorpses) return null;
    const bit = ATTACK_TYPES.indexOf(attackType);
    for (let i = 0; i < c.altCorpses.length; i++) if (bit >= 0 && (c.altCorpses[i].mask >>> bit) & 1) return c.instantiatedCorpses[i + 1];
    return c.instantiatedCorpses[0];
  }

  function receiveDeathEvent(c, direction, attackType, corpseFlingMultiplier, resetDeathEvent) {
    if (c.didFire && !c.isCorpseRecyclable) return null;
    c.didFire = true;
    if (corpseFlingMultiplier > 1.35) corpseFlingMultiplier = 1.35;
    let corpse = null;
    if (attackType === 'Lava') shakeCameraIfVisible(c); // + the global EnemyLavaDeath prefab (not exported)
    else {
      corpse = emitCorpse(c, direction, corpseFlingMultiplier, attackType);
      if (attackType !== 'RuinsWater' && attackType !== 'Acid') emitDeathEffects(c, corpse);
    }
    if (c.audioSnapshotOnDeath) U.snapshot(c.rt, c.audioSnapshotOnDeath, 2);
    if (c.sendEventRegister && c.rt.sendEventRegister) c.rt.sendEventRegister(c.sendEventRegister);
    if (!resetDeathEvent) {
      if (c.recycle) {
        const hmFsm = c.go.fsm('health_manager_enemy');
        if (hmFsm) hmFsm.setTyped('Activated', 'Bool', false);
        const hm = c.go.getComponent('HealthManager');
        if (hm) hm.isDead = false;
        c.didFire = false;
        c.rt.pool.recycle(c.go);
      } else c.rt.destroy(c.go);
    } else {
      c.go.sendEvent('CENTIPEDE DEATH');
      c.didFire = false;
    }
    return corpse;
  }

  function emitCorpse(c, direction, flingMultiplier, attackType) {
    if (c.doNotSpawnCorpse) return null;
    const rt = c.rt;
    const waterOrAcid = attackType === 'RuinsWater' || attackType === 'Acid';
    const z = rt.range(0.008, 0.009);
    const t = c.go.transform;
    const parent = c.go.getComponentInParent('PersistentFolderReset') ? c.go.parent : null;
    let go;
    if (c.isCorpseRecyclable) {
      const p = t.transformPoint(c.corpseSpawnPoint);
      go = rt.pool.spawn(c.corpsePrefab, parent, [p[0], p[1], z], UR.Q_ID, true);
      if (go) {
        const s = go.transform.localScale;
        const e = t.localScale;
        go.transform.setLocalScale(s.map((v, i) => Math.abs(v) * (e[i] < 0 ? -1 : 1)));
        dropRecycleAddInactive(go);
      }
    } else {
      go = instantiatedCorpse(c, attackType);
      if (!go || go.destroyed) return null;
      go.transform.setParent(parent, true);
      const p = go.transform.getPosition();
      go.transform.setPosition([p[0], p[1], z]);
      go.setActive(true);
    }
    if (!go) return null;
    const hm = c.go.getComponent('HealthManager');
    if (hm && hm.lastAttackType === 'Explosion') go.sendEvent('EXPLOSION DEATH');
    for (const fsm of go.fsms) {
      const v = fsm.variables.get('Owner Name');
      if (v && v.type === 'String') v.value = c.go.name;
    }
    const corpseFsm = go.fsm('corpse');
    const spellBurn = corpseFsm && corpseFsm.variables.get('spellBurn');
    if (spellBurn && spellBurn.type === 'Bool') spellBurn.value = false;
    const corpse = go.getComponent('Corpse');
    if (corpse) corpse.setup(c.hitEffects && c.hitEffects.fields.overrideBloodColor ? U.color(c.hitEffects.fields.bloodColorOverride) : null, null, c.isCorpseRecyclable);
    const active = go.getComponent('ActiveCorpse');
    if (active) active.queueBurnEffects(attackType, 1);
    else {
      if (corpse && corpse.type === 'CorpseRegular') {
        if (attackType === 'Fire' || attackType === 'Explosion') corpse.spawnElementalEffects(1);
        else if (attackType === 'Lightning') corpse.spawnElementalEffects(2);
      }
      const kids = go.getComponentsInChildren('ActiveCorpse', true);
      const sizes = kids.map(k => {
        const col = k.go.getComponent('Collider2D');
        if (!col) return 0;
        const b = col.bounds();
        return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]);
      });
      const total = sizes.reduce((a, b) => a + b, 0);
      kids.forEach((k, i) => k.queueBurnEffects(attackType, sizes[i] / total));
    }
    if (waterOrAcid) return go;
    const rb = go.getComponent('Rigidbody2D');
    const gt = go.transform;
    gt.setEulerAngles([0, 0, c.rotateCorpse ? t.localEulerAngles[2] : 0]); // SetRotation2D (+ body.rotation)
    if (c.corpseMatchesEnemyScale) {
      gt.setLocalScale(t.localScale.slice());
      return go;
    }
    if (Math.abs(((t.getEulerAngles()[2] % 360) + 360) % 360) >= 45) { // eulerAngles.z: 0..360
      const ec = c.go.getComponent('Collider2D');
      const cc = go.getComponent('Collider2D');
      if (!c.rotateCorpse && ec && cc) {
        const a = ec.bounds().center;
        const b = cc.bounds().center;
        const p = gt.getPosition();
        gt.setPosition([p[0] + a[0] - b[0], p[1] + a[1] - b[1], p[2]]);
      }
    }
    let sign = 1;
    if (direction === null) {
      flingMultiplier = 0;
      sign = t.lossyScale[0] < 0 ? -1 : 1;
    }
    let card = U.cardinal(direction ?? 0);
    const k = gt.localScale[0] * (c.corpseFacesRight ? 1 : -1) * sign;
    if (c.overrideDeathDirection) card = k < 0 ? 0 : 2;
    if (!rb) return go;
    let speed = c.corpseFlingSpeed;
    let low = 60;
    let high = 120;
    if (flingMultiplier > 1.25) {
      low = 45;
      high = 135;
    }
    const sx = t.localScale[0] < 0 ? -1 : 1;
    let angle;
    switch (card) {
      case 0:
        angle = c.lowCorpseArc ? 10 : low;
        gt.setLocalScale([-k * sx, gt.localScale[1], gt.localScale[2]]);
        break;
      case 2:
        angle = c.lowCorpseArc ? 170 : high;
        gt.setLocalScale([k * sx, gt.localScale[1], gt.localScale[2]]);
        break;
      case 3:
        angle = 270;
        break;
      case 1:
        angle = rt.range(75, 105);
        speed *= 1.3;
        break;
      default:
        angle = 90;
    }
    if (flingMultiplier < 0.5 && Math.abs(flingMultiplier) > 1.401298e-45) flingMultiplier = 0.5;
    if (flingMultiplier > 1.5) flingMultiplier = 1.5;
    const r = angle * Math.PI / 180;
    rb.velocity = [Math.cos(r) * speed * flingMultiplier, Math.sin(r) * speed * flingMultiplier];
    return go;
  }

  // EnemyDeathEffectsRegular.EmitEffects: EmitSound (empty), ShakeCameraIfVisible, the corpse's FlashEnemyHit, the
  // profile's SpawnEffects at the enemy + effectOrigin.
  function emitDeathEffects(c, corpse) {
    shakeCameraIfVisible(c);
    if (corpse) {
      const flash = corpse.getComponent('SpriteFlash');
      if (flash) FLASH_CALL(flash, 'FlashEnemyHit');
    }
    if (c.profile) deathProfileSpawnEffects(c.rt, c.profile, c.go, c.effectOrigin, corpse);
  }

  function shakeCameraIfVisible(c) {
    const r = c.go.getComponent('Renderer') || c.go.getComponentInChildren('Renderer');
    if (r && U.rendererVisible(c.rt, r)) U.cameraShakeTarget(c.rt, c.deathCameraShake, !c.skipKillFreeze);
  }

  // Renderer.isVisible: enabled, active, and its object's position inside the platform camera view (api
  // arenaCameraUnits +- WORLD_W / WORLD_H at HERO_PIXELS_PER_UNIT; the renderer's bounds are not used). Without the
  // platform camera (node) a live renderer counts as visible.
  U.rendererVisible = function (rt, r) {
    if (!r.enabled || !r.go.activeInHierarchy) return false;
    const api = rt.api;
    if (!api || !api.arenaCameraUnits || !api.WORLD_W) return true;
    const cam = api.arenaCameraUnits();
    const p = r.go.transform.getPosition();
    return Math.abs(p[0] - cam.ux) <= api.WORLD_W / 2 / api.HERO_PIXELS_PER_UNIT &&
      Math.abs(p[1] - cam.uy) <= api.WORLD_H / 2 / api.HERO_PIXELS_PER_UNIT;
  };

  // CameraShakeTarget.DoShake(source, shouldFreeze): the profile through the factory's shake hook (doFreeze: the
  // profile's freezeFrames; the factory decides how a freeze is shown), when both the camera and the profile are set.
  U.cameraShakeTarget = function (rt, target, shouldFreeze = true) {
    if (!target || !U.asset(rt, target.camera)) return;
    const prof = U.asset(rt, target.profile);
    if (prof && rt.hooks.shake) rt.hooks.shake(U.assetKey(target.profile), prof.fields || prof, shouldFreeze && !!target.doFreeze);
  };

  // EnemyDeathEffectsProfile.EnsurePersonalPool: spawnFlings and spawnEffectPrefabs x3 (not finished), CreateIfRequired.
  function deathProfileEnsurePool(rt, profile, go) {
    const f = profile.fields || profile;
    for (const cfg of f.spawnFlings || []) {
      const prefab = rt.ref(cfg.Prefab, go);
      if (prefab) UR.PersonalObjectPool.ensurePooledInScene(go, prefab, 3, false);
    }
    for (const ref of f.spawnEffectPrefabs || []) {
      const prefab = rt.ref(ref, go);
      if (prefab) UR.PersonalObjectPool.ensurePooledInScene(go, prefab, 3, false);
    }
    UR.PersonalObjectPool.createIfRequired(go);
  }

  // EnemyDeathEffectsProfile.SpawnEffects: blood (BloodSpawner: the global blood particle prefab is not exported, none
  // drawn), spawnEffectPrefabs from the pool at TransformPoint(offset) (BlackThreadDeathAltProxy: the alt prefab for a
  // visibly threaded enemy), spawnFlings (FlingUtils.SpawnAndFling), deathSounds (AudioEvent.SpawnAndPlayOneShot).
  function deathProfileSpawnEffects(rt, profile, spawnPoint, offset, corpse) {
    const f = profile.fields || profile;
    const position = spawnPoint.transform.transformPoint(offset);
    for (const ref of f.spawnEffectPrefabs || []) {
      let prefab = rt.ref(ref, spawnPoint);
      const proxy = prefab && prefab.getComponent('BlackThreadDeathAltProxy');
      if (proxy) {
        const bts = spawnPoint.getComponent('BlackThreadState');
        if (bts && bts.isVisiblyThreaded) prefab = rt.ref(proxy.fields.altPrefab, prefab);
      }
      if (!prefab) continue;
      const fx = rt.pool.spawn(prefab, null, position);
      if (corpse && fx.getComponent('FollowTransform')) U.warnOnce(rt, 'FollowTransform', `[3a/fsm-2d] FollowTransform on ${fx.name} is not ported (it does not follow the corpse)`);
    }
    for (const cfg of f.spawnFlings || []) flingSpawnAndFling(rt, cfg, spawnPoint, offset);
    for (const ev of f.deathSounds || []) U.playAudioEvent(rt, ev);
  }

  // FlingUtils.SpawnAndFling: AmountMin..AmountMax spawned at TransformPoint(offset) +- OriginVariation, each body
  // flung at SpeedMin..Max along AngleMin..Max.
  function flingSpawnAndFling(rt, cfg, spawnPoint, offset) {
    const prefab = rt.ref(cfg.Prefab, spawnPoint);
    if (!prefab) return;
    const n = rt.rangeInt(cfg.AmountMin | 0, (cfg.AmountMax | 0) + 1);
    const o = spawnPoint ? spawnPoint.transform.transformPoint(offset) : offset;
    for (let i = 0; i < n; i++) {
      const vx = cfg.OriginVariationX || 0;
      const vy = cfg.OriginVariationY || 0;
      const p = [o[0] + rt.range(-vx, vx), o[1] + rt.range(-vy, vy), o[2]];
      const go = rt.pool.spawn(prefab, null, p);
      const rb = go.getComponent('Rigidbody2D');
      if (rb) {
        const speed = rt.range(cfg.SpeedMin || 0, cfg.SpeedMax || 0);
        const a = rt.range(cfg.AngleMin || 0, cfg.AngleMax || 0) * Math.PI / 180;
        rb.velocity = [Math.cos(a) * speed, Math.sin(a) * speed];
      }
    }
  }

  // ---------------------------------------------------------------- AudioSource
  // A 2D source over api.audio: play() starts its clip (loop / volume / pitch), stop() / fade, PlayOneShot. Its voices
  // play at volume x its output AudioMixerGroup's gain (rt.hooks.mixerGroupGain: the mixer's snapshot state) and follow
  // that gain while they play.
  UR.component('AudioSource', {
    extends: ['Behaviour'],
    create(c) {
      const f = c.fields;
      c.clip = f.clip || null;
      c.volume = f.volume ?? 1;
      c.pitch = f.pitch ?? 1;
      c.loop = !!f.loop;
      c.mute = !!f.mute;
      c.playOnAwake = !!f.playOnAwake;
      c.voice = null;
      c.oneShots = [];
      c.output = f.output ? U.asset(c.rt, f.output) : null;
      c.mixGain = () => (c.output && c.rt.hooks.mixerGroupGain ? c.rt.hooks.mixerGroupGain(c.output) : 1);
      c.appliedGain = 1;
      c.play = () => {
        c.stop();
        const key = U.clipKey(c.clip);
        if (!key || c.mute || !c.rt.api) return null;
        c.appliedGain = c.mixGain();
        c.voice = c.rt.api.audio.playClip(key, c.volume * c.appliedGain, c.pitch);
        if (c.voice) c.voice.baseVolume = c.volume;
        if (c.voice && c.loop) c.voice.loop = true;
        if (c.voice) c.rt.voices && c.rt.voices.add(c.voice);
        return c.voice;
      };
      c.playOneShot = (clip, volumeScale = 1) => {
        const key = U.clipKey(clip);
        if (!key || !c.rt.api) return null;
        c.appliedGain = c.mixGain();
        const v = c.rt.api.audio.playClip(key, c.volume * volumeScale * c.appliedGain, c.pitch);
        if (v) {
          v.baseVolume = c.volume * volumeScale;
          c.oneShots.push(v);
          c.rt.voices && c.rt.voices.add(v);
        }
        return v;
      };
      c.stop = () => {
        if (c.voice) c.voice.pause();
        c.voice = null;
        for (const v of c.oneShots) v.pause();
        c.oneShots.length = 0;
      };
      Object.defineProperty(c, 'isPlaying', { get: () => !!c.voice && !c.voice.paused && !c.voice.ended });
    },
    onEnable(c) {
      if (c.playOnAwake && c.clip) c.play();
    },
    // The output group's gain changed (a snapshot transition), or an action wrote AudioSource.volume (the voice at the
    // raw volume) under a gain other than 1: the playing voices follow volume x gain.
    update(c) {
      if (!c.output) return;
      const g = c.mixGain();
      const volumeWritten = c.voice && c.voice.baseVolume !== c.volume;
      if (Math.abs(g - c.appliedGain) < 1e-6 && !(volumeWritten && Math.abs(g - 1) >= 1e-6)) return;
      c.appliedGain = g;
      if (c.voice && c.voice.setVolume) {
        c.voice.baseVolume = c.volume;
        c.voice.setVolume(c.volume * g);
      }
      for (let i = c.oneShots.length - 1; i >= 0; i--) {
        const v = c.oneShots[i];
        if (v.ended || v.paused) c.oneShots.splice(i, 1);
        else if (v.setVolume) v.setVolume(v.baseVolume * g);
      }
    },
    onDisable(c) {
      c.stop();
    },
    onDestroy(c) {
      c.stop();
    }
  });
  UR.component('AudioSourceGamePause', { behaviour: true });

  // ---------------------------------------------------------------- ParticleSystem
  // A system of the boss's particle set (api.unitParticles with the export's path key), following its object.
  UR.component('ParticleSystem', {
    extends: ['Component'],
    behaviour: false,
    create(c) {
      const f = c.fields;
      c.key = f.particleSystem || f.path || null;
      c.playOnAwake = f.playOnAwake !== false && f.playOnAwake !== 0;
      c.emitter = null;
      // The platform root describes the CURRENT world transform of its `anchor` path; the set's chain composes the
      // exported locals from the system up to it. Anchor = the system's parent path (its parent's world position,
      // lossy scale and z rotation), so the system's own local transform (3D rotation included) comes from the set;
      // a root-level system anchors at itself (its own transform).
      c.play = (withChildren = true) => {
        const api = c.rt.api;
        if (!api || !c.key) return;
        c.stop(false);
        const cut = c.key.lastIndexOf('/');
        const own = cut < 0 || !c.go.parent;
        const anchor = own ? c.key : c.key.slice(0, cut);
        const follow = () => {
          const t = own ? c.go.transform : c.go.parent.transform;
          const m = t.worldMatrix();
          const ls = t.lossyScale;
          return { ux: m[12], uy: m[13], z: m[14], scaleX: ls[0], scaleY: ls[1], rotation: t.getEulerAngles()[2] * Math.PI / 180 };
        };
        const f0 = follow();
        c.emitter = api.unitParticles(c.key, f0.ux, f0.uy, {
          tree: withChildren, anchor, scaleX: f0.scaleX, scaleY: f0.scaleY, rotation: f0.rotation, follow, onlyPlayOnAwake: false
        });
        if (c.rt.emitters) c.rt.emitters.add(c.emitter);
      };
      c.stop = (clear = false) => {
        if (!c.emitter) return;
        if (clear) c.emitter.clear();
        else c.emitter.stop();
        c.emitter = null;
      };
      Object.defineProperty(c, 'isPlaying', { get: () => !!c.emitter && c.emitter.alive !== false });
    },
    awake(c) {
      // Systems nested under another system play with it (the root's tree), only roots play on awake.
      c.nested = !!(c.go.parent && c.go.parent.getComponent('ParticleSystem'));
    },
    onEnable(c) {
      if (c.playOnAwake && !c.nested) c.play(true);
    },
    onDisable(c) {
      c.stop(false);
    }
  });

  // ---------------------------------------------------------------- AlertRange (TrackTriggerObjects + AlertRange.cs)
  UR.component('AlertRange', {
    extends: ['TrackTriggerObjects', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      c.inside = [];
      c.gotten = false;
      c.isHeroInRange = false;
      c.lineOfSight = c.fields.lineOfSight || (c.fields.checkParentSight ? 2 : 0);
      c.haveLineOfSight = false;
      c.unalertTimer = 0;
      c.countUnalertTime = !!c.fields.countUnalertTime;
      c.isHeroInRangeFn = () => (c.lineOfSight === 0 || c.haveLineOfSight ? c.isHeroInRange : false);
    },
    awake(c) {
      const hm = c.go.getComponentInParent('HealthManager');
      if (hm) hm.tookDamage.push(() => { c.unalertTimer = 0; });
    },
    onEnable(c) {
      // HeroController.isHeroInPosition (the fight runs with the hero placed): overlap scan.
      c.gotten = true;
      const world = P.worldOf(c.rt);
      for (const mine of c.go.getComponents('Collider2D')) {
        if (!mine.enabled) continue;
        for (const other of world.colliders()) {
          if (other.go === c.go || !world.layersCollide(c.go.layer, other.go.layer)) continue;
          if (world.touching(mine, other)) trackEnter(c, other);
        }
      }
    },
    onDisable(c) {
      c.inside.length = 0;
      c.gotten = false;
      c.isHeroInRange = false;
      c.haveLineOfSight = false;
    },
    onTriggerEnter2D(c, other) {
      if (c.gotten) trackEnter(c, other);
    },
    onTriggerExit2D(c, other) {
      const i = c.inside.indexOf(other.go);
      if (i >= 0) {
        c.inside.splice(i, 1);
        if (!c.inside.length) c.isHeroInRange = false;
      }
    },
    fixedUpdate(c) {
      if (!c.isHeroInRange || c.lineOfSight === 0) return;
      const h = U.hero(c.rt);
      if (!h) {
        c.haveLineOfSight = false;
        return;
      }
      const from = (c.lineOfSight === 2 ? c.go.parent || c.go : c.go).transform.getPosition();
      const to = h.go.transform.getPosition();
      const d = [to[0] - from[0], to[1] - from[1]];
      const hit = P.worldOf(c.rt).raycast([from[0], from[1]], d, Math.hypot(d[0], d[1]), 256);
      c.haveLineOfSight = !hit;
    },
    update(c, dt) {
      if (!c.countUnalertTime) return;
      if (c.isHeroInRange && (c.haveLineOfSight || c.lineOfSight === 0)) c.unalertTimer = 0;
      else c.unalertTimer = Math.min(100, c.unalertTimer + dt);
    }
  });
  function trackEnter(c, other) {
    const go = other.go;
    if (c.inside.includes(go)) return;
    c.inside.push(go);
    if (c.inside.length === 1) c.isHeroInRange = true;
  }

  // TrackTriggerObjects (TrackTriggerObjects.cs): the objects inside its triggers (ignoreLayers, tag include / exclude
  // lists), gathered by an overlap scan on enable (hero in position: all layers) then trigger enter / exit. `inside`
  // (GameObject[]), `insideCount`, `isInside`. Subclasses with their own port (AlertRange, CameraLockArea) register
  // separately.
  UR.component('TrackTriggerObjects', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.inside = [];
      c.gotten = false;
      const bits = c.fields.ignoreLayers;
      c.ignoreLayers = (bits && (bits.m_Bits ?? bits)) || 0;
      Object.defineProperty(c, 'insideCount', { get: () => c.inside.filter(g => !g.destroyed).length });
      Object.defineProperty(c, 'isInside', { get: () => c.insideCount > 0 });
    },
    onEnable(c) {
      c.gotten = true;
      const world = P.worldOf(c.rt);
      for (const mine of c.go.getComponents('Collider2D')) {
        if (!mine.enabled) continue;
        for (const other of world.colliders()) if (other.go !== c.go && world.touching(mine, other)) trackTriggerEnter(c, other);
      }
    },
    onDisable(c) {
      c.inside.length = 0;
      c.gotten = false;
    },
    onTriggerEnter2D(c, other) { trackTriggerEnter(c, other); },
    onTriggerExit2D(c, other) {
      const i = c.inside.indexOf(other.go);
      if (i >= 0) c.inside.splice(i, 1);
    }
  });
  function trackTriggerEnter(c, other) {
    if (!c.gotten) return;
    const go = other.go;
    if ((c.ignoreLayers >>> go.layer) & 1) return;
    const inc = c.fields.tagIncludeList;
    if (inc && inc.length && !inc.some(t => go.compareTag(t))) return;
    const exc = c.fields.tagExcludeList;
    if (exc && exc.length && exc.some(t => go.compareTag(t))) return;
    if (!c.inside.includes(go)) c.inside.push(go);
  }

  // AlertRange.Find(root, childName): the first direct child with an AlertRange (named childName if given).
  U.findAlertRange = function (rootGo, childName) {
    if (!rootGo) return null;
    for (const t of rootGo.transform.children) {
      const ar = t.go.getComponent('AlertRange');
      if (ar && (!childName || t.go.name === childName)) return ar;
    }
    return null;
  };

  // ---------------------------------------------------------------- small TeamCherry behaviours
  UR.component('ConstrainPosition', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, {
        constrainX: !!f.constrainX, xMin: f.xMin || 0, xMax: f.xMax || 0, constrainY: !!f.constrainY, yMin: f.yMin || 0,
        yMax: f.yMax || 0, cutVelocityOnConstrain: !!f.cutVelocityOnConstrain, localSpace: !!f.localSpace
      });
    },
    lateUpdate(c) {
      const t = c.go.transform;
      const v = (c.localSpace ? t.localPosition : t.getPosition()).slice();
      let hit = false;
      if (c.constrainX) {
        if (v[0] < c.xMin) { v[0] = c.xMin; hit = true; } else if (v[0] > c.xMax) { v[0] = c.xMax; hit = true; }
      }
      if (c.constrainY) {
        if (v[1] < c.yMin) { v[1] = c.yMin; hit = true; } else if (v[1] > c.yMax) { v[1] = c.yMax; hit = true; }
      }
      if (hit && c.rt.time.timeScale > 1.1920929e-7) {
        if (c.localSpace) t.setLocalPosition(v);
        else t.setPosition(v);
        const rb = c.cutVelocityOnConstrain && c.go.getComponent('Rigidbody2D');
        if (rb) rb.velocity = [0, 0];
      }
    },
    methods: {
      SetXMin(c, v) { c.xMin = v; }, SetXMax(c, v) { c.xMax = v; }, SetYMin(c, v) { c.yMin = v; }, SetYMax(c, v) { c.yMax = v; },
      StartConstrainX(c) { c.constrainX = true; }, EndConstrainX(c) { c.constrainX = false; },
      StartConstrainY(c) { c.constrainY = true; }, EndConstrainY(c) { c.constrainY = false; },
      EndConstrain(c) { c.constrainX = c.constrainY = false; }
    }
  });

  UR.component('DeactivateAfterDelay', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, {
        time: f.time || 0, stayInPlace: !!f.stayInPlace, deparent: !!f.deparent, getPositionOnEnable: !!f.getPositionOnEnable,
        deparentOnDeactivate: !!f.deparentOnDeactivate, timer: 0, worldPos: null, startPos: null
      });
    },
    awake(c) {
      if (c.stayInPlace) c.startPos = c.go.transform.localPosition.slice();
    },
    onEnable(c) {
      c.timer = c.time;
      const t = c.go.transform;
      if (c.stayInPlace) {
        if (c.getPositionOnEnable) c.startPos = t.localPosition.slice();
        t.setLocalPosition(c.startPos);
        c.worldPos = t.getPosition().slice();
      }
      if (c.deparent) t.setParent(null, true);
      if (c.time === 0) c.go.setActive(false);
    },
    update(c, dt) {
      if (c.timer > 0) {
        c.timer -= dt;
        if (c.stayInPlace) c.go.transform.setPosition(c.worldPos);
      } else {
        c.go.setActive(false);
        if (c.deparentOnDeactivate) c.go.transform.setParent(null, true);
      }
    },
    methods: {
      SetTime(c, v) {
        c.time = v;
        c.timer = v;
      }
    }
  });

  UR.component('KeepWorldScalePositive', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.x = c.fields.x !== false;
      c.y = c.fields.y !== false;
      c.everyFrame = c.fields.everyFrame !== false;
      c.apply = () => {
        const t = c.go.transform;
        const s = t.localScale.slice();
        const ls = t.lossyScale;
        if (c.x && ls[0] < 0) s[0] = -s[0];
        if (c.y && ls[1] < 0) s[1] = -s[1];
        t.setLocalScale(s);
      };
    },
    onEnable(c) {
      if (!c.everyFrame) c.apply();
    },
    // UpdateBatcher.BatchedUpdate runs in the GameManager's Update.
    update(c) {
      if (c.everyFrame) c.apply();
    }
  });

  // CameraLockArea (CameraLockArea.cs): camera bounds while the hero is inside its trigger; the factory gathers the
  // live ones each frame (GetWorldBounds: positionSpace Self adds the object's position).
  UR.component('CameraLockArea', {
    extends: ['TrackTriggerObjects', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, {
        cameraXMin: f.cameraXMin ?? -1, cameraXMax: f.cameraXMax ?? -1, cameraYMin: f.cameraYMin ?? -1, cameraYMax: f.cameraYMax ?? -1,
        positionSpace: f.positionSpace || 0, priority: f.priority || 0, preventLookDown: !!f.preventLookDown, preventLookUp: !!f.preventLookUp
      });
      c.worldBounds = () => {
        let [x0, x1, y0, y1] = [c.cameraXMin, c.cameraXMax, c.cameraYMin, c.cameraYMax];
        if (c.positionSpace === 1) {
          const p = c.go.transform.getPosition();
          x0 += p[0];
          x1 += p[0];
          y0 += p[1];
          y1 += p[1];
        }
        return [x0, x1, y0, y1];
      };
    },
    methods: {
      SetXMin(c, v) { c.cameraXMin = v; }, SetXMax(c, v) { c.cameraXMax = v; },
      SetYMin(c, v) { c.cameraYMin = v; }, SetYMax(c, v) { c.cameraYMax = v; }
    }
  });

  // ---------------------------------------------------------------- UnityEvent (serialised persistent listeners)
  // UnityEvent.Invoke: each { target, method, mode, args } call (PersistentListenerMode 1 Void, 2 Object, 3 Int,
  // 4 Float, 5 String, 6 Bool) on the target component's ported method, or GameObject.SetActive. Calls the port has no
  // method for are logged once.
  U.invokeUnityEvent = function (rt, go, list) {
    for (const l of list || []) {
      const target = l && l.target ? rt.ref(l.target, go) : null;
      if (!target) continue;
      const a = l.args || {};
      const arg = [undefined, undefined, a.m_ObjectArgument ? rt.ref(a.m_ObjectArgument, go) : null, a.m_IntArgument,
        a.m_FloatArgument, a.m_StringArgument, !!a.m_BoolArgument][l.mode];
      if (target.transform && target.transform.go === target) {
        if (l.method === 'SetActive') target.setActive(!!arg);
        else U.warnOnce(rt, `uevent:GameObject.${l.method}`, `UnityEvent GameObject.${l.method} is not ported (${go.path})`);
        continue;
      }
      // Behaviour / Collider2D.enabled setter (UnityEvent 'set_enabled').
      if (l.method === 'set_enabled' && typeof target.setEnabled === 'function') {
        target.setEnabled(!!arg);
        continue;
      }
      const fn = target.def && target.def.methods && target.def.methods[l.method];
      if (fn) fn(target, arg);
      else U.warnOnce(rt, `uevent:${target.type}.${l.method}`, `UnityEvent ${target.type}.${l.method} is not ported (${go.path})`);
    }
  };
  const warnedKeys = new WeakMap();
  U.warnOnce = function (rt, key, msg) {
    let s = warnedKeys.get(rt);
    if (!s) warnedKeys.set(rt, (s = new Set()));
    if (s.has(key)) return;
    s.add(key);
    rt.warn(`[3a/fsm-2d] ${msg}`);
  };

  // ---------------------------------------------------------------- recyclers (AutoRecycleSelf.cs, RecycleAfter2dtkAnimation.cs,
  // DeactivateAfter2dtkAnimation.cs, CheckOutOfBoundsX.cs)
  // AutoRecycleSelf: afterEvent TIME (0) counts timeToWait down in the callback hooks' Update; TK2D_ANIM_END (1) never
  // fires (OnEnable sets hasAnimator, RecycleUpdate tests hasTk2dAnimator: kept as the source); LEVEL_UNLOAD (2): only on
  // scene unload; AUDIO_CLIP_END (3): every 20th frame once the AudioSource stopped; MECANIM_ANIM_END (4): the state's
  // length after two updates. A timer still running when the object is disabled recycles it (OnDisable).
  UR.component('AutoRecycleSelf', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, { afterEvent: f.afterEvent || 0, timeToWait: f.timeToWait || 0, unscaledTime: !!f.unscaledTime, timer: 0, running: false, tracker: 0, animator: null, audioSource: null });
      c.recycleSelf = () => {
        c.running = false;
        U.invokeUnityEvent(c.rt, c.go, c.fields.OnBeforeRecycle);
        c.rt.pool.recycle(c.go);
      };
    },
    onEnable(c) {
      c.timer = 0;
      c.tracker = 0;
      if (c.afterEvent === 0 && c.timeToWait > 0) {
        c.running = true;
        c.timer = c.unscaledTime ? c.rt.time.realtimeSinceStartup + c.timeToWait : c.timeToWait;
      } else if (c.afterEvent === 3) c.audioSource = c.go.getComponent('AudioSource');
      else if (c.afterEvent === 4) c.animator = c.go.getComponent('Animator');
    },
    onDisable(c) {
      c.animator = null;
      if (c.running) {
        c.running = false;
        c.recycleSelf();
      }
    },
    update(c, dt) {
      switch (c.afterEvent) {
        case 0:
          if (!c.running) break;
          if (c.unscaledTime ? c.rt.time.realtimeSinceStartup >= c.timer : (c.timer -= dt) <= 0) c.recycleSelf();
          break;
        case 3:
          if (c.rt.time.frameCount % 20 === 0 && c.audioSource && !c.audioSource.isPlaying) c.recycleSelf();
          break;
        case 4:
          if (!c.animator) break;
          if (c.tracker === 0) c.tracker = 1;
          else if (c.tracker === 1) {
            c.tracker = 2;
            c.timer = c.animator.stateLength();
          } else if ((c.timer -= dt) <= 0) {
            c.animator = null;
            c.recycleSelf();
          }
          break;
        default:
      }
    },
    methods: {
      ForceRecycle(c) { c.recycleSelf(); },
      ActivateTimer(c) {
        if (!c.running && c.timeToWait > 0) {
          c.running = true;
          c.afterEvent = 0;
          c.timer = c.unscaledTime ? c.rt.time.realtimeSinceStartup + c.timeToWait : c.timeToWait;
        }
      }
    }
  });

  // RecycleAfter2dtkAnimation: PlayFromFrame(0) on enable, Recycle once the animator stopped playing.
  UR.component('RecycleAfter2dtkAnimation', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.anim = null;
      c.timer = 0;
    },
    onEnable(c) {
      c.timer = 0;
      if (!c.anim) c.anim = c.rt.ref(c.fields.spriteAnimator, c.go) || c.go.getComponent('tk2dSpriteAnimator');
      if (c.fields.randomiseRotation) {
        const q = c.go.transform.getRotation();
        c.go.transform.setEulerAngles([q[0], q[1], c.rt.rangeInt(0, 360)]);
      }
      if (c.anim && (c.anim.currentClip || c.anim.defaultClip)) c.anim.playFromFrame(0);
    },
    update(c, dt) {
      if (c.timer > 0.1) c.timer -= dt;
      else if (c.anim && !c.anim.playing) c.rt.pool.recycle(c.go);
    }
  });

  // DeactivateAfter2dtkAnimation: PlayFromFrame(0) of its animators on enable; SetActive(false) (or the MeshRenderer off)
  // once none plays; stayInPlace holds the world pose taken on the first Update; matchParentScale / keepScaleSign.
  UR.component('DeactivateAfter2dtkAnimation', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, {
        stayInPlace: !!f.stayInPlace, matchParentScale: !!f.matchParentScale, randomlyFlipXScale: !!f.randomlyFlipXScale,
        randomlyFlipYScale: !!f.randomlyFlipYScale, keepScaleSign: !!f.keepScaleSign, myParent: f.myParent || null,
        meshInstead: !!f.deactivateMeshRendererInstead, timer: 0, queued: false, worldPos: null, worldRot: 0
      });
      c.animators = (f.animators || []).map(r => c.rt.ref(r, c.go)).filter(Boolean);
      if (f.spriteAnimator) {
        const a = c.rt.ref(f.spriteAnimator, c.go);
        if (a) c.animators.push(a);
      }
    },
    awake(c) {
      c.startPos = c.go.transform.localPosition.slice();
      c.startRot = c.go.transform.localEulerAngles[2];
    },
    onEnable(c) {
      const t = c.go.transform;
      c.timer = 0;
      if (!c.animators.length) {
        const a = c.go.getComponent('tk2dSpriteAnimator');
        if (a) c.animators.push(a);
      }
      for (const a of c.animators) a.playFromFrame(0);
      if (c.stayInPlace) {
        t.setLocalPosition(c.startPos);
        t.setLocalEulerAngles([0, 0, c.startRot]);
        c.queued = true;
      }
      const fx = c.randomlyFlipXScale && c.rt.rangeInt(1, 100) > 50;
      const fy = c.randomlyFlipYScale && c.rt.rangeInt(1, 100) > 50;
      if (fx || fy) {
        const s = t.localScale;
        t.setLocalScale([fx ? -s[0] : s[0], fy ? -s[1] : s[1], s[2]]);
      }
      if (c.keepScaleSign) {
        c.lossySign = t.lossyScale.map(Math.sign);
        c.localSign = t.localScale.map(Math.sign);
      }
    },
    onDisable(c) {
      if (!c.keepScaleSign) return;
      const t = c.go.transform;
      const s = t.localScale;
      t.setLocalScale(s.map((v, i) => (Math.sign(v) !== c.localSign[i] ? -v : v)));
    },
    update(c, dt) {
      const t = c.go.transform;
      if (c.queued) {
        c.queued = false;
        c.worldPos = t.getPosition().slice();
        c.worldRot = t.getEulerAngles()[2];
      }
      if (c.timer > 0.1) c.timer -= dt;
      else if (c.animators.every(a => !a.playing)) {
        if (!c.meshInstead) c.go.setActive(false);
        else {
          const mr = c.go.getComponent('MeshRenderer');
          if (mr) mr.setEnabled(false);
        }
        return;
      }
      if (c.stayInPlace) {
        t.setPosition(c.worldPos);
        t.setEulerAngles([0, 0, c.worldRot]);
      }
      if (c.matchParentScale && c.myParent) {
        const px = c.rt.ref(c.myParent, c.go)?.localScale?.[0] ?? 0;
        const lx = t.lossyScale[0];
        if ((px < 0 && lx > 0) || (px > 0 && lx < 0)) {
          const s = t.localScale;
          t.setLocalScale([-s[0], s[1], s[2]]);
        }
      }
      if (c.keepScaleSign) {
        const ls = t.lossyScale;
        const s = t.localScale;
        t.setLocalScale(s.map((v, i) => (Math.sign(ls[i]) !== c.lossySign[i] ? -v : v)));
      }
    }
  });

  // CheckOutOfBoundsX: onOutOfBounds once per enable when the world x leaves [xMin, xMax].
  UR.component('CheckOutOfBoundsX', {
    extends: ['MonoBehaviour', 'Behaviour'],
    onEnable(c) { c.fired = false; },
    update(c) {
      if (c.fired) return;
      const x = c.go.transform.getPosition()[0];
      if (x < c.fields.xMin || x > c.fields.xMax) {
        U.invokeUnityEvent(c.rt, c.go, c.fields.onOutOfBounds);
        c.fired = true;
      }
    }
  });

  // ---------------------------------------------------------------- small TeamCherry behaviours (enable-time)
  // ActivateAllChildren: every direct child SetActive(true) on enable (a PlayerData bool test from rt.playerData).
  UR.component('ActivateAllChildren', {
    extends: ['MonoBehaviour', 'Behaviour'],
    onEnable(c) {
      const f = c.fields;
      let on = true;
      if (f.playerdataBoolTest) {
        const v = !!(c.rt.playerData && c.rt.playerData[f.playerdataBoolTest]);
        on = f.reverseTest ? !v : v;
        if (!on && !f.deactivateIfTestFailed) return;
      }
      for (const t of c.go.transform.children.slice()) t.go.setActive(on);
    }
  });

  // SetZRandom: z = Random.Range(zMin, zMax) (+ the initial z) in Start and every OnEnable.
  UR.component('SetZRandom', {
    extends: ['MonoBehaviour', 'Behaviour'],
    awake(c) {
      const t = c.go.transform;
      c.initialZ = c.fields.localSpace ? t.localPosition[2] : t.getPosition()[2];
    },
    start(c) { setZRandom(c); },
    onEnable(c) { setZRandom(c); }
  });
  function setZRandom(c) {
    const f = c.fields;
    let z = c.rt.range(f.zMin || 0, f.zMax || 0);
    if (f.relativeToInitial) z += c.initialZ;
    const t = c.go.transform;
    if (f.localSpace) t.setLocalPosition([t.localPosition[0], t.localPosition[1], z]);
    else {
      const p = t.getPosition();
      t.setPosition([p[0], p[1], z]);
    }
  }

  // RandomRotationRange: local z rotation Random.Range(min, max) (relative to the current one) in Start / OnEnable.
  UR.component('RandomRotationRange', {
    extends: ['MonoBehaviour', 'Behaviour'],
    start(c) {
      randomRotate(c);
      c.started = true;
    },
    onEnable(c) { if (c.started) randomRotate(c); }
  });
  function randomRotate(c) {
    const f = c.fields;
    const t = c.go.transform;
    const e = t.localEulerAngles;
    const r = c.rt.range(f.min || 0, f.max || 0);
    t.setLocalEulerAngles([e[0], e[1], f.relativeToStartRotation ? e[2] + r : r]);
  }

  // MatchHeroFacing: flips the local x scale to the hero's facing (Hero's localScale x < 0 = facing right).
  UR.component('MatchHeroFacing', {
    extends: ['MonoBehaviour', 'Behaviour'],
    start(c) {
      c.started = true;
      matchHeroFacing(c);
    },
    onEnable(c) { if (c.started) matchHeroFacing(c); }
  });
  function matchHeroFacing(c) {
    const hero = c.rt.globals.get('Hero')?.value;
    if (!hero) return;
    const hx = hero.transform.localScale[0];
    const t = c.go.transform;
    const s = t.localScale;
    const flip = c.fields.reverse ? (hx < 0 && s[0] < 0) || (hx > 0 && s[0] > 0) : hx < 0;
    if (flip) t.setLocalScale([-s[0], s[1], 0]);
  }

  // FreezeMomentOnEnable: GameManager.FreezeMoment(freezeMoment) on the first Update after each enable.
  UR.component('FreezeMomentOnEnable', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) { c.scheduled = true; },
    onEnable(c) { c.scheduled = true; },
    update(c) {
      if (!c.scheduled) return;
      c.scheduled = false;
      if (c.rt.api) c.rt.api.freezeMoment(c.fields.freezeMoment || 0);
    }
  });

  // HeroInvincibilitySource: while added (addOnEnable: from Start / OnEnable until OnDisable / OnDestroy) the hero
  // takes no damage (HeroController.CanTakeDamage / TakeDamage test HeroInvincibilitySource.IsActive): rt.heroInvincible.
  UR.component('HeroInvincibilitySource', {
    extends: ['MonoBehaviour', 'Behaviour'],
    start(c) {
      c.started = true;
      if (c.fields.addOnEnable) heroInvincible(c, true);
    },
    onEnable(c) { if (c.started && c.fields.addOnEnable) heroInvincible(c, true); },
    onDisable(c) { heroInvincible(c, false); },
    onDestroy(c) { heroInvincible(c, false); },
    methods: { SetInvincible(c, v) { heroInvincible(c, !!v); } }
  });
  function heroInvincible(c, on) {
    const set = c.rt.heroInvincible || (c.rt.heroInvincible = new Set());
    if (on) set.add(c);
    else set.delete(c);
  }

  // PlayFromRandomFrameMecanim: one frame after Start (or OnEnable with onEnable), Animator.Play(stateToPlay, layer,
  // Random.Range(0, 1)) (empty state: the current one).
  UR.component('PlayFromRandomFrameMecanim', {
    extends: ['MonoBehaviour', 'Behaviour'],
    start(c) { if (!c.fields.onEnable) c.delay = 1; },
    onEnable(c) { if (c.fields.onEnable) c.delay = 1; },
    update(c) {
      if (c.delay !== 1) return;
      c.delay = 0;
      const an = c.go.getComponent('Animator');
      if (an) an.play(c.fields.stateToPlay || an.stateName, c.fields.layerToPlay || 0, c.rt.range(0, 1));
    }
  });

  // ---------------------------------------------------------------- TeamCherry.NestedFadeGroup
  // NestedFadeGroup (a group: AlphaTotal = alpha x the parent group's) and NestedFadeGroupSpriteRenderer (Alpha display:
  // the SpriteRenderer's colour alpha = AlphaTotal, disabled at 0; Frames display: frames[ceil(a * n) - 1]). The parent
  // group is the nearest enabled NestedFadeGroup on the object or an ancestor (parentOverride when enabled). Applied on
  // enable and every LateUpdate (NestedFadeGroupBaseCallbackHooks). fadeTo(alpha, time): FadeTo's linear ramp.
  function fadeParent(c) {
    const po = c.fields.parentOverride;
    if (po && po.IsEnabled) return po.Value ? c.rt.ref(po.Value, c.go) : null;
    for (let t = c.go.transform; t; t = t.parent) {
      const g = t.go.getComponent('NestedFadeGroup');
      if (g && g.enabled && g !== c) return g;
    }
    return null;
  }
  function fadeCreate(c) {
    c.alphaSelf = c.fields.alpha ?? 1;
    c.fade = null;
    Object.defineProperty(c, 'alphaTotal', {
      get: () => {
        const p = fadeParent(c);
        return c.alphaSelf * (p ? p.alphaTotal : 1);
      }
    });
    c.fadeTo = (alpha, time) => {
      if (!(time > 0)) {
        c.fade = null;
        c.alphaSelf = alpha;
      } else c.fade = { from: c.alphaSelf, to: alpha, time, t: 0 };
    };
  }
  function fadeStep(c, dt) {
    if (!c.fade) return;
    c.fade.t += dt;
    const k = Math.min(1, c.fade.t / c.fade.time);
    c.alphaSelf = c.fade.from + (c.fade.to - c.fade.from) * k;
    if (k >= 1) c.fade = null;
  }
  UR.component('NestedFadeGroup', {
    extends: ['NestedFadeGroupBase', 'MonoBehaviour', 'Behaviour'],
    create: fadeCreate,
    lateUpdate: fadeStep
  });
  UR.component('NestedFadeGroupSpriteRenderer', {
    extends: ['NestedFadeGroupBase', 'MonoBehaviour', 'Behaviour'],
    create: fadeCreate,
    onEnable(c) {
      c.applied = undefined;
      applySpriteFade(c);
    },
    lateUpdate(c, dt) {
      fadeStep(c, dt);
      applySpriteFade(c);
    }
  });
  // OnAlphaChanged when AlphaTotal changed; LateUpdate re-asserts the colour alpha (Alpha display).
  function applySpriteFade(c) {
    const sr = c.go.getComponent('SpriteRenderer');
    if (!sr) return;
    const a = c.alphaTotal;
    const alphaMode = !c.fields.displayType;
    if (a !== c.applied) {
      c.applied = a;
      if (alphaMode) sr.setEnabled(a > 1.401298e-45);
      else {
        const frames = c.fields.frames || [];
        const n = Math.min(Math.ceil(a * frames.length) - 1, frames.length - 1);
        sr.setEnabled(n >= 0);
        if (n >= 0) sr.sprite = frames[n];
      }
    }
    if (alphaMode && Math.abs(sr.color[3] - a) > 0.001) sr.color = [sr.color[0], sr.color[1], sr.color[2], a];
  }

  // Remasker (Remasker.cs, a MaskerBase / NestedFadeGroup): covers its children (AlphaSelf 1, inverse 0) while the hero
  // is outside its trigger and fades them out over fadeTime while she is inside (FadeWatch: the initial state on the
  // hero-in-position frame and the next, then FadeAlpha to uncovered / covered on every IsCovered change).
  // Blackout masks (blackoutMask): Awake moves the object's SpriteRenderer to a child and gives every child
  // SpriteRenderer the global cutout material on sorting layer 'Over' (layer 1); their colour is the mask state (green
  // covered, blue uncovered: FadeColor), and entering the first blackout mask fades every MaskerBlackout in (their
  // sprite's alpha, below). The hero is in position from the start of the fight; her death and 'REMASKER FREEZE'
  // freeze it (OnHeroDeath), her hazard death / respawn defer the trigger changes. Game-meta: PersistentBoolItem
  // (hasBeenUncovered save), SECRET TONE's audio; scene-transition exits (EXITING_SCENE) never happen here.
  // Drawing: the cutout material's shader (GlobalSettings Effects.CutoutSpriteMaterial) is not exported, so the
  // cutout sprites (`c.cutoutMask` on the renderer) are not drawn; no exported fight has a blackout mask.
  UR.component('Remasker', {
    extends: ['MaskerBase', 'NestedFadeGroup', 'NestedFadeGroupBase', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      fadeCreate(c);
      const f = c.fields;
      c.inverse = !!f.inverse;
      c.blackoutMask = !!f.blackoutMask;
      c.fadeTime = f.fadeTime ?? 0.5;
      c.isInside = false;
      c.isCovered = false;
      c.hasBeenUncovered = false;
      c.isFrozen = false;
      c.hazardDisabled = false;
      c.hazardEndIsInside = false;
      c.heroReadyFrame = -1;
      c.hasSetInitialHeroPosition = false;
      c.exitQueued = false;
      c.forceUncovered = false;
      c.childSprites = [];
      c.lastSetColor = [0, 0, 0, 0];
      c.fadeWatch = null;
      c.started = false;
      c.wasHazard = false;
      Object.defineProperty(c, 'covered', { get: () => c.isCovered && !c.forceUncovered }); // IsCovered
    },
    awake(c) {
      if (!c.blackoutMask) return;
      const sr = c.go.getComponent('SpriteRenderer');
      if (sr) {
        const child = c.rt.createObject('SpriteChild', { parent: c.go, layer: c.go.layer });
        child.addComponent('SpriteRenderer', { sprite: sr.sprite, color: sr.color.slice() });
        const nf = c.go.getComponent('NestedFadeGroupSpriteRenderer');
        if (nf) c.rt.destroy(nf);
        c.rt.destroy(sr);
      }
      c.childSprites = c.go.getComponentsInChildren('SpriteRenderer', true).filter(s => s !== sr);
      for (const s of c.childSprites) {
        s.cutoutMask = true;
        s.go.layer = 1;
        s.sortingLayer = 'Over';
      }
    },
    start(c) {
      c.started = true;
      remaskHeroInPosition(c);
      const reg = UR.EventRegister && UR.EventRegister.getRegisterGuaranteed(c.rt, c.go, 'REMASKER FREEZE');
      if (reg) reg.receivedEvent.push(() => { c.isFrozen = true; });
    },
    onEnable(c) {
      if (c.blackoutMask) {
        c.alphaSelf = 1;
        remaskSetColor(c, [0, 1, 0, 1]);
      } else c.alphaSelf = c.inverse ? 0 : 1;
      c.fade = null;
      remaskLinked(c);
      c.isCovered = true;
      if (c.started) remaskHeroInPosition(c);
    },
    onDisable(c) {
      U.stopCoroutines(c);
      c.fadeWatch = null;
      if (c.isInside) remaskExited(c, true);
    },
    onDestroy(c) {
      maskerBlackoutRemoveInside(c.rt, c, remaskBlackoutFadeTime(c));
    },
    onTriggerEnter2D(c, other) {
      if (!c.enabled || !c.go.activeInHierarchy || !other.go.compareTag('Player')) return;
      if (c.hazardDisabled) c.hazardEndIsInside = true;
      else remaskEntered(c);
    },
    onTriggerExit2D(c, other) {
      if (!c.enabled || !c.go.activeInHierarchy || !other.go.compareTag('Player')) return;
      if (c.hazardDisabled) c.hazardEndIsInside = false;
      else remaskExited(c, false);
    },
    update(c, dt) {
      // HeroController.OnDeath / OnHazardDeath / OnHazardRespawn (polled from the hero's state).
      const hero = U.hero(c.rt);
      if (hero && hero.dead) c.isFrozen = true;
      const hazard = !!(hero && hero.cState('hazardDeath'));
      if (hazard !== c.wasHazard) {
        c.wasHazard = hazard;
        if (hazard) {
          c.hazardDisabled = true;
          c.hazardEndIsInside = c.isInside;
        } else {
          c.hazardDisabled = false;
          if (c.isInside) {
            if (!c.hazardEndIsInside) remaskExited(c, false);
          } else if (c.hazardEndIsInside) remaskEntered(c);
        }
      }
      U.stepCoroutines(c, dt);
    },
    lateUpdate(c, dt) {
      fadeStep(c, dt);
      remaskLinked(c);
    },
    methods: {
      SetPlaySound(c, v) { c.fields.playSound = !!v; }
    }
  });
  // BlackoutFadeTime: 0 on the frame the hero got in position (and the next).
  function remaskBlackoutFadeTime(c) {
    return c.rt.time.frameCount - 1 <= c.heroReadyFrame ? 0 : c.fadeTime;
  }
  function remaskHeroInPosition(c) {
    if (!c.hasSetInitialHeroPosition) { // InitialHeroInPosition
      c.hasSetInitialHeroPosition = true;
      if (!c.isInside) c.isCovered = true;
      c.heroReadyFrame = c.rt.time.frameCount;
      if (c.blackoutMask && c.isInside) maskerBlackoutSetFade(c.rt, 1);
      else if (c.exitQueued) {
        c.exitQueued = false;
        if (maskerBlackoutRemoveInside(c.rt, c, 0)) c.rt._remaskerLastExited = c;
      }
    }
    if (c.fadeWatch) U.stopCoroutine(c, c.fadeWatch);
    c.fadeWatch = U.startCoroutine(c, remaskFadeWatch(c));
  }
  function remaskEntered(c) {
    c.isInside = true;
    if (c.isFrozen) return;
    if (c.blackoutMask) {
      if (maskerBlackoutAddInside(c.rt, c, remaskBlackoutFadeTime(c))) remaskSetColor(c, [0, 0, 1, 1]);
      else remaskSetColor(c, [c.lastSetColor[0], 0, c.lastSetColor[2], c.lastSetColor[3]]);
      c.rt._remaskerLastExited = null;
    }
    c.exitQueued = false;
    c.isCovered = false;
  }
  function remaskExited(c, wasDisabled) {
    c.isInside = false;
    const hero = U.hero(c.rt);
    if (c.isFrozen || (hero && hero.cState('hazardDeath'))) return;
    if (c.blackoutMask && maskerBlackoutRemoveInside(c.rt, c, wasDisabled ? 0 : remaskBlackoutFadeTime(c))) c.rt._remaskerLastExited = c;
    c.isCovered = true;
  }
  function* remaskFadeWatch(c) {
    const initial = () => {
      if (c.blackoutMask) remaskSetColor(c, c.covered && !c.isInside ? [0, 1, 0, 1] : [0, 0, 1, 1]);
      else {
        c.fade = null;
        c.alphaSelf = c.covered && !c.isInside ? (c.inverse ? 0 : 1) : (c.inverse ? 1 : 0);
      }
    };
    initial();
    yield null;
    initial();
    for (;;) {
      if (c.covered) {
        yield null;
        continue;
      }
      if (!c.hasBeenUncovered) {
        c.hasBeenUncovered = true;
        const only = c.rt.ref(c.fields.onlyPlaySoundInside, c.go);
        if (c.fields.playSound && (!only || only.isInside)) UR.EventRegister && UR.EventRegister.sendEvent(c.rt, 'SECRET TONE');
      }
      if (c.blackoutMask) yield* remaskFadeColor(c, [0, 0, 1, 1], c.fadeTime, false);
      else yield* remaskFadeAlpha(c, c.inverse ? 1 : 0, c.fadeTime, false);
      while (!c.covered) yield null;
      if (c.blackoutMask) {
        if (c.rt._remaskerLastExited === c) {
          while (c.rt._remaskerLastExited === c) {
            if (!maskerBlackoutAnyFading(c.rt)) {
              c.rt._remaskerLastExited = null;
              break;
            }
            yield null;
          }
          remaskSetColor(c, [0, 1, 0, 1]);
        } else yield* remaskFadeColor(c, [0, 1, 0, 1], c.fadeTime, true);
      } else yield* remaskFadeAlpha(c, c.inverse ? 0 : 1, c.fadeTime, true);
    }
  }
  // NestedFadeGroupBase.FadeTo (returns the fade's duration: 0 when inactive, instant or already there).
  function* remaskFadeAlpha(c, to, time, targetCovered) {
    let fading = 0;
    if (c.go.activeInHierarchy && time > 0 && Math.abs(c.alphaSelf - to) > 1.401298e-45) {
      c.fadeTo(to, time);
      fading = time;
    } else c.fadeTo(to, 0);
    for (let elapsed = 0; elapsed < fading; elapsed += c.rt.time.deltaTime) {
      if (c.covered !== targetCovered) break;
      yield null;
    }
  }
  function* remaskFadeColor(c, to, time, targetCovered) {
    const from = c.lastSetColor.slice();
    for (let elapsed = 0; elapsed < time; elapsed += c.rt.time.deltaTime) {
      if (c.covered !== targetCovered) break;
      const t = elapsed / time;
      remaskSetColor(c, from.map((v, i) => v + (to[i] - v) * t));
      yield null;
    }
    if (c.covered === targetCovered) remaskSetColor(c, to);
  }
  // SetColor: the child sprites take the colour, keeping their own alpha.
  function remaskSetColor(c, color) {
    c.lastSetColor = color.slice();
    for (const s of c.childSprites) s.color = [color[0], color[1], color[2], s.color[3]];
  }
  // OnAlphaChanged -> linkedInverseGroup.AlphaSelf = 1 - alpha (play mode).
  function remaskLinked(c) {
    const linked = c.rt.ref(c.fields.linkedInverseGroup, c.go);
    if (linked && linked !== c) linked.alphaSelf = 1 - c.alphaSelf;
  }

  // MaskerBlackout (MaskerBlackout.cs): its sprite's alpha is the blackout's strength; static sets per runtime: the
  // active blackouts and the blackout masks the hero is inside (rt._maskerBlackout). The first mask entered fades every
  // active blackout to 1, the last one left back to 0 (MaskFade: a linear ramp from the last value).
  UR.component('MaskerBlackout', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.fadeRoutine = null;
      c.lastValue = 0;
    },
    onEnable(c) {
      const sr = c.rt.ref(c.fields.spriteRenderer, c.go);
      if (sr) sr.setEnabled(true);
      blackoutState(c.rt).active.add(c);
    },
    onDisable(c) {
      blackoutState(c.rt).active.delete(c);
      U.stopCoroutines(c);
      c.fadeRoutine = null;
    },
    update(c, dt) { U.stepCoroutines(c, dt); }
  });
  function blackoutState(rt) {
    return rt._maskerBlackout || (rt._maskerBlackout = { active: new Set(), inside: new Set() });
  }
  function maskerBlackoutAnyFading(rt) {
    for (const b of blackoutState(rt).active) if (b.fadeRoutine) return true;
    return false;
  }
  function maskerBlackoutAddInside(rt, mask, time) {
    const s = blackoutState(rt);
    if (s.inside.has(mask)) return false;
    s.inside.add(mask);
    if (s.inside.size !== 1) return false;
    maskerBlackoutStartFade(rt, 1, time);
    return true;
  }
  function maskerBlackoutRemoveInside(rt, mask, time) {
    const s = blackoutState(rt);
    if (!s.inside.delete(mask) || s.inside.size !== 0) return false;
    maskerBlackoutStartFade(rt, 0, time);
    return true;
  }
  function maskerBlackoutSetFade(rt, value) {
    for (const b of blackoutState(rt).active) {
      if (b.fadeRoutine) U.stopCoroutine(b, b.fadeRoutine);
      b.fadeRoutine = null;
      maskerBlackoutValue(b, value);
    }
  }
  function maskerBlackoutStartFade(rt, value, time) {
    for (const b of blackoutState(rt).active) {
      if (b.fadeRoutine) U.stopCoroutine(b, b.fadeRoutine);
      if (time > 0) {
        b.fadeRoutine = null;
        b.fadeRoutine = U.startCoroutine(b, maskerBlackoutFade(b, value, time));
      } else {
        b.fadeRoutine = null;
        maskerBlackoutValue(b, value);
      }
    }
  }
  function* maskerBlackoutFade(b, value, time) {
    const start = b.lastValue;
    for (let elapsed = 0; elapsed < time; elapsed += b.rt.time.deltaTime) {
      maskerBlackoutValue(b, start + (value - start) * (elapsed / time));
      yield null;
    }
    maskerBlackoutValue(b, value);
    b.fadeRoutine = null;
  }
  function maskerBlackoutValue(b, value) {
    b.lastValue = value;
    const sr = b.rt.ref(b.fields.spriteRenderer, b.go);
    if (sr) sr.color = [sr.color[0], sr.color[1], sr.color[2], value];
  }

  // ---------------------------------------------------------------- corpses (Corpse.cs, CorpseRegular.cs)
  // Corpse: Setup (EnemyDeathEffects.EmitCorpse), Begin on Start / later OnEnable (renderer on, start audio,
  // resetRotation, flashWhiteQuick, InAir + 'Death Air' or DeathAnimation when massless), the Update state machine
  // (InAir: lands after 0.1 s at |vy| < 0.1 or on a terrain collision whose downward Sweep hits; below y -10 / at the
  // end of the DeathAnimation it completes and is destroyed / recycled; PendingLandEffects: 1 s then Complete), Land
  // (breaker: Smash after smashBounces; else 'Death Land', activateOnLand, land effects, LAND to landEventTarget).
  // CorpseRegular: profile pool, Begin with spawnOnStart and the stun (kinematic, FlashingSuperDash, 'Death Stun' /
  // 'Death Air', the looping stun effect, then the pop: velocity (+-10, 15), stunEndShake, spawnOnStunEnd), land
  // effects (spawnOnLand, land voice), SpawnElementalEffects. Not drawn: CorpseLandTint and BloodSpawner (their
  // GlobalSettings values / prefab are not exported). Not ported (unreached by these corpses): flingChildren with a
  // Parent and explodeOnLand (DoLandEffects), Acid / Splashed / DropThroughFloor (water, acid and floor regions), ant
  // regions, black thread. CorpseRegular hides Corpse.OnDisable (`new`): Unity calls only CorpseRegular's.
  const CORPSE_IN_AIR = 1;
  const CORPSE_DEATH_ANIMATION = 2;
  const CORPSE_COMPLETE = 3;
  const CORPSE_PENDING_LAND_EFFECTS = 4;
  function corpseDef(regular) {
    return {
      extends: regular ? ['Corpse', 'MonoBehaviour', 'Behaviour'] : ['MonoBehaviour', 'Behaviour'],
      create(c) {
        const f = c.fields;
        c.regular = regular;
        c.activateOnLand = c.rt.ref(f.activateOnLand, c.go);
        c.splatAudioClipTable = f.splatAudioClipTable || null;
        c.smashBounces = f.smashBounces | 0;
        c.breaker = !!f.breaker;
        c.bigBreaker = !!f.bigBreaker;
        c.massless = !!f.massless;
        c.resetRotation = !!f.resetRotation;
        c.rotateAroundLocal = U.v3(f.rotateAroundLocal);
        // OnValidate: a legacy startAudio clip becomes startAudios.
        const sa = f.startAudio;
        c.startAudios = sa && sa.Clip ? { Clips: [sa.Clip], PitchMin: sa.PitchMin, PitchMax: sa.PitchMax, Volume: 1 } : f.startAudios || null;
        const target = c.rt.ref(f.landEventTarget, c.go);
        c.landEventTarget = target && target.fsm ? target.fsm : null;
        c.hitAcid = false;
        c.isRecyclable = false;
        c.splashed = false;
        c.bloodColorOverride = null;
        c.onCorpseBegin = null;
        c.state = 0;
        c.bouncedThisFrame = false;
        c.bounceCount = 0;
        c.landEffectsDelayRemaining = 0;
        c.landTimer = 0;
        c.hasStarted = false;
        c.initialSpriteColor = null;
        c.hasPlayedStartAudio = false;
        c.hasAwaken = false;
        c.startCalled = false;
        c.beginQueued = false;
        if (regular) {
          c.profile = U.asset(c.rt, f.profile);
          c.doLandInstantly = !!f.doLandInstantly;
          c.activateOnStunEnd = c.rt.ref(f.activateOnStunEnd, c.go);
          c.spriteFacesRight = !!f.spriteFacesRight;
          c.startVoiceAudioTable = f.startVoiceAudioTable || null;
          c.stunEndVoiceAudioTable = f.stunEndVoiceAudioTable || null;
          c.landVoiceAudioTable = f.landVoiceAudioTable || null;
          c.audioLoopVoice = c.rt.ref(f.audioLoopVoice, c.go);
          c.loopingStunEffect = null;
          c.canEnterAntRegion = true;
          c.spawnElementalEffects = type => corpseSpawnElementalEffects(c, type);
        }
        c.setup = (bloodColorOverride, onCorpseBegin, isCorpseRecyclable) => {
          c.bloodColorOverride = bloodColorOverride;
          c.onCorpseBegin = onCorpseBegin;
          c.isRecyclable = isCorpseRecyclable;
        };
      },
      awake(c) {
        c.def.methods.OnAwake(c);
      },
      onEnable(c) {
        if (c.hasStarted) {
          c.bounceCount = 0;
          if (c.sprite) c.sprite.color = c.initialSpriteColor.slice();
          c.beginQueued = true;
          corpseBeginV(c);
        } else if (c.sprite) c.initialSpriteColor = c.sprite.color.slice();
        c.landTimer = 0;
      },
      onDisable(c) {
        U.stopCoroutines(c);
        if (!regular) {
          c.splashed = false;
          c.hitAcid = false;
        } else if (c.loopingStunEffect) {
          if (c.loopingStunEffect.activeSelf) c.rt.pool.recycle(c.loopingStunEffect);
          c.loopingStunEffect = null;
        }
      },
      start(c) {
        if (c.hasStarted) return;
        c.def.methods.OnStart(c);
        corpseBeginV(c);
        c.hasStarted = true;
      },
      update(c, dt) {
        corpseUpdate(c, dt);
        U.stepCoroutines(c, dt);
      },
      onCollisionEnter2D(c) { corpseOnCollision(c); },
      onCollisionStay2D(c) { corpseOnCollision(c); },
      methods: {
        OnAwake(c) {
          if (c.hasAwaken) return false;
          c.hasAwaken = true;
          c.meshRenderer = c.go.getComponent('MeshRenderer');
          c.sprite = c.go.getComponent('tk2dSprite');
          c.spriteAnimator = c.go.getComponent('tk2dSpriteAnimator');
          c.spriteFlash = c.go.getComponent('SpriteFlash');
          c.body = c.go.getComponent('Rigidbody2D');
          c.bodyCollider = c.go.getComponent('Collider2D');
          if (!regular) return true;
          if (c.profile) corpseRegularProfileEnsurePool(c.rt, c.profile, c.go);
          return false; // CorpseRegular.OnAwake returns false
        },
        OnStart(c) {
          c.def.methods.OnAwake(c);
          if (c.startCalled) return false;
          c.startCalled = true;
          return true;
        }
      }
    };
  }
  UR.component('Corpse', corpseDef(false));
  UR.component('CorpseRegular', corpseDef(true));

  // tk2dSpriteAnimator.TryPlay: Play when the clip exists.
  function tk2dTryPlay(anim, name) {
    const clip = anim.getClipByName(name);
    if (!clip) return false;
    anim.play(clip);
    return true;
  }

  // AudioSource.Stop, clip / volume / pitch from RandomAudioClipTable.SelectClip / SelectVolume / SelectPitch, no
  // loop, Play.
  function playVoiceFromTable(rt, src, table) {
    src.stop();
    src.loop = false;
    const sel = U.clipTableSelect(rt, table);
    src.clip = sel ? sel.clip : null;
    if (sel) {
      src.volume = sel.volume;
      src.pitch = sel.pitch;
    }
    src.play();
  }

  function corpseBeginV(c) {
    if (c.regular) corpseRegularBegin(c);
    else corpseBegin(c);
  }

  function corpseOnCorpseBegin(c) {
    if (!c.onCorpseBegin) return;
    c.onCorpseBegin(c.go.transform);
    c.onCorpseBegin = null;
  }

  function corpsePlayStartAudio(c) {
    if (c.hasPlayedStartAudio) return;
    c.hasPlayedStartAudio = true;
    U.playAudioEvent(c.rt, c.startAudios);
  }

  function corpseBegin(c) {
    const t = c.go.transform;
    if (c.meshRenderer) c.meshRenderer.setEnabled(true);
    corpseOnCorpseBegin(c);
    corpsePlayStartAudio(c);
    if (c.resetRotation) {
      // Transform.RotateAround(TransformPoint(rotateAroundLocal), forward, -eulerAngles.z)
      const point = t.transformPoint(c.rotateAroundLocal);
      const e = t.getEulerAngles();
      const r = -e[2] * Math.PI / 180;
      const p = t.getPosition();
      const dx = p[0] - point[0];
      const dy = p[1] - point[1];
      t.setPosition([point[0] + dx * Math.cos(r) - dy * Math.sin(r), point[1] + dx * Math.sin(r) + dy * Math.cos(r), p[2]]);
      t.setEulerAngles([e[0], e[1], 0]);
      const s = t.localScale;
      t.setLocalScale([s[0], Math.abs(s[1]), s[2]]);
    }
    if (c.spriteFlash) FLASH_CALL(c.spriteFlash, 'flashWhiteQuick');
    if (c.massless) c.state = CORPSE_DEATH_ANIMATION;
    else {
      c.state = CORPSE_IN_AIR;
      if (c.spriteAnimator) tk2dTryPlay(c.spriteAnimator, 'Death Air');
    }
    if (c.regular && c.doLandInstantly) corpseLand(c);
    // StartCoroutine(DisableFlame()): waits 5 s and does nothing.
  }

  function corpseUpdate(c, dt) {
    if (c.beginQueued) {
      corpseOnCorpseBegin(c);
      c.beginQueued = false;
    }
    if (c.state === CORPSE_DEATH_ANIMATION) {
      if (!c.spriteAnimator || !c.spriteAnimator.playing) corpseComplete(c, true, true);
    } else if (c.state === CORPSE_IN_AIR) {
      c.bouncedThisFrame = false;
      if (c.go.transform.getPosition()[1] < -10) corpseComplete(c, true, true);
      const y = c.body.velocity[1];
      if (y < 0.1 && y > -0.1) {
        c.landTimer += dt;
        if (c.landTimer > 0.1) corpseLand(c);
      }
    } else if (c.state === CORPSE_PENDING_LAND_EFFECTS) {
      c.landEffectsDelayRemaining -= dt;
      if (c.landEffectsDelayRemaining <= 0) corpseComplete(c, false, false);
    }
  }

  function corpseComplete(c, detachChildren, destroyMe) {
    c.state = CORPSE_COMPLETE;
    c.setEnabled(false);
    if (detachChildren) for (const ch of c.go.transform.children.slice()) ch.setParent(null, true);
    if (!destroyMe) return;
    if (c.isRecyclable) c.rt.pool.recycle(c.go);
    else c.rt.destroy(c.go);
  }

  // OnCollisionEnter2D / Stay: InAir and a Sweep down (3 rays, 0.1, Terrain) hits -> Land.
  function corpseOnCollision(c) {
    if (c.state === CORPSE_IN_AIR && c.bodyCollider && sweepCheck(c.rt, c.bodyCollider, 3, 0.1)[0]) corpseLand(c);
  }

  function corpseLand(c) {
    if (c.breaker) {
      if (c.bouncedThisFrame) return;
      c.bounceCount++;
      c.bouncedThisFrame = true;
      if (c.bounceCount >= c.smashBounces) corpseSmash(c);
    } else {
      if (c.spriteAnimator && (!c.hitAcid || c.splashed)) tk2dTryPlay(c.spriteAnimator, 'Death Land');
      c.landEffectsDelayRemaining = 1;
      if (c.activateOnLand) c.activateOnLand.setActive(true);
      c.state = CORPSE_PENDING_LAND_EFFECTS;
      if (!c.hitAcid || c.splashed) corpseLandEffects(c);
    }
    if (c.landEventTarget) c.landEventTarget.event('LAND');
    // CorpseItems.ActivatePickup: no pickups in the memory scene.
    c.splashed = false;
  }

  // Corpse.LandEffects (CorpseLandTint: not drawn) + CorpseRegular.DoLandEffects: spawnOnLand, the land voice.
  function corpseLandEffects(c) {
    if (!c.regular) return;
    const pos = c.go.transform.getPosition();
    if (c.profile) for (const ref of (c.profile.fields || c.profile).spawnOnLand || []) corpseSpawnEffect(c, ref, pos);
    if (c.landVoiceAudioTable && c.audioLoopVoice) playVoiceFromTable(c.rt, c.audioLoopVoice, c.landVoiceAudioTable);
  }

  function corpseSmash(c) {
    // BloodSpawner.SpawnBlood (global prefab, not exported)
    if (c.splatAudioClipTable) U.clipTablePlay(c.rt, c.splatAudioClipTable, null);
    if (c.spriteAnimator) c.spriteAnimator.play('Death Land');
    c.body.velocity = [0, 0];
    c.state = CORPSE_DEATH_ANIMATION;
    if (c.bigBreaker) {
      const cam = c.rt.globals.get('CameraParent');
      const fsm = cam && cam.value && cam.value.fsm('CameraShake');
      if (fsm) fsm.event('EnemyKillShake'); // GameCameras.cameraShakeFSM
    }
  }

  function corpseRegularBegin(c) {
    if (c.startVoiceAudioTable && c.audioLoopVoice) playVoiceFromTable(c.rt, c.audioLoopVoice, c.startVoiceAudioTable);
    if (c.profile) {
      const pf = c.profile.fields || c.profile;
      const pos = c.go.transform.getPosition();
      for (const ref of pf.spawnOnStart || []) corpseSpawnEffect(c, ref, pos);
      if (pf.stunTime > 0) {
        corpsePlayStartAudio(c);
        U.startCoroutine(c, corpseStunEffects(c, pf));
        return;
      }
    }
    corpseBegin(c);
  }

  function* corpseStunEffects(c, pf) {
    c.canEnterAntRegion = false;
    if (c.body) {
      c.body.isKinematic = true;
      c.body.velocity = [0, 0];
    }
    if (c.spriteFlash) FLASH_CALL(c.spriteFlash, 'FlashingSuperDash');
    if (c.spriteAnimator && !tk2dTryPlay(c.spriteAnimator, 'Death Stun')) c.spriteAnimator.play('Death Air');
    if (c.loopingStunEffect) c.rt.pool.recycle(c.loopingStunEffect);
    const loop = c.rt.ref(pf.loopingStunEffectPrefab, c.go);
    c.loopingStunEffect = loop ? c.rt.pool.spawn(loop, null, c.go.transform.getPosition()) : null;
    yield pf.stunTime;
    if (c.loopingStunEffect) {
      const systems = c.loopingStunEffect.getComponentsInChildren('ParticleSystem');
      c.loopingStunEffect = null;
      for (const ps of systems) ps.stop(false); // Stop(withChildren: false, StopEmitting)
    }
    c.canEnterAntRegion = true;
    if (c.body) {
      c.body.isKinematic = false;
      const sx = c.go.transform.localScale[0];
      const flip = (!c.spriteFacesRight && sx < 0) || (c.spriteFacesRight && sx > 0);
      c.body.velocity = flip ? [-10, 15] : [10, 15];
    }
    if (c.spriteFlash) FLASH_CALL(c.spriteFlash, 'CancelFlash');
    if (c.activateOnStunEnd) c.activateOnStunEnd.setActive(true);
    if (c.stunEndVoiceAudioTable && c.audioLoopVoice) playVoiceFromTable(c.rt, c.audioLoopVoice, c.stunEndVoiceAudioTable);
    U.cameraShakeTarget(c.rt, pf.stunEndShake, true);
    const pos = c.go.transform.getPosition();
    for (const ref of pf.spawnOnStunEnd || []) corpseSpawnEffect(c, ref, pos);
    corpseBegin(c);
  }

  // CorpseRegular.SpawnEffect: Spawn(), SetPosition2D (a prefab missing from the export is skipped; the C# would
  // throw). bloodColorOverride tints a SpawnedCorpseEffectTint (none on these effects).
  function corpseSpawnEffect(c, ref, pos) {
    const prefab = c.rt.ref(ref, c.go);
    if (!prefab) return;
    const go = c.rt.pool.spawn(prefab);
    const p = go.transform.getPosition();
    go.transform.setPosition([pos[0], pos[1], p[2]]);
  }

  // CorpseRegular.SpawnElementalEffects(ElementalEffectType: 1 Fire, 2 Lightning, 3 Poison).
  function corpseSpawnElementalEffects(c, type) {
    if (!type || !c.profile) return false;
    const list = ((c.profile.fields || c.profile).elementalEffects || [])[type];
    if (!list) return false;
    const pos = c.go.transform.getPosition();
    const effects = list.effects || [];
    for (const ref of effects) corpseSpawnEffect(c, ref, pos);
    return effects.length > 0;
  }

  // CorpseRegularEffectsProfile.EnsurePersonalPool: every effect prefab x1, then EnsurePooledInSceneFinished.
  function corpseRegularProfileEnsurePool(rt, profile, go) {
    const f = profile.fields || profile;
    const refs = [].concat(f.spawnOnStart || [], f.loopingStunEffectPrefab ? [f.loopingStunEffectPrefab] : [], f.spawnOnStunEnd || [],
      f.spawnOnLand || [], f.spawnOnExplode || [], ...(f.elementalEffects || []).map(l => (l && l.effects) || []));
    for (const ref of refs) {
      const prefab = rt.ref(ref, go);
      if (prefab) UR.PersonalObjectPool.ensurePooledInScene(go, prefab, 1, false);
    }
    if (refs.length) UR.PersonalObjectPool.ensurePooledInSceneFinished(go);
  }

  // ---------------------------------------------------------------- ActiveCorpse (ActiveCorpse.cs + CorpseItems.cs)
  // Start / OnEnable play the start voice (its own AudioSource or a spawned one-shot), startAudioClips and 'Death Air'.
  // Update: InAir watches the body (|vy| < 0.1 with Terrain under either side of the collider -> Bounce when it fell
  // faster than minBounceSpeed or bounceAway, else Land; forced Land after 0.25 s; |vx| < 0.1 after a fast sideways
  // move -> WallHit / WallHitSoft; bounceAway below bounceAwayTerminateY -> Disable), Landed (falls again when the
  // body moves, explode timer), BounceFrame / WallHitFrame (0.08 s, then the fling), ExplodeAntic. SpikeLand on a
  // SPIKES DamageHero trigger (layer 17). CorpseItems: no pickup items in the memory scene. Not drawn: CorpseLandTint
  // and the burn effects of QueueBurnEffects (GlobalSettings.Corpse, not exported: Spell / Fire / Explosion /
  // Lightning are warned once), SpikeLand's global audio table and JitterSelfForTime. Not ported (unreached): Acid,
  // SetOnGround, ant regions, the enemy sprite's shader keywords (black thread).
  const AC_IN_AIR = 0;
  const AC_LANDED = 1;
  const AC_BOUNCE_FRAME = 2;
  const AC_WALL_HIT_FRAME = 3;
  const AC_EXPLODE_ANTIC = 4;
  const AC_SPIKE_LAND = 5;
  const FLT_EPSILON = 1.401298e-45;
  UR.component('ActiveCorpse', {
    extends: ['CorpseItems', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      const ref = r => c.rt.ref(r, c.go);
      c.corpseType = f.corpseType | 0;
      c.noTint = !!f.noTint;
      c.noBounce = !!f.noBounce;
      c.isRecyclable = !!f.isRecyclable;
      c.useVisiblity = !!f.useVisiblity;
      c.bounceAway = !!f.bounceAway;
      c.useAfterBounceAnim = !!f.useAfterBounceAnim;
      c.bounceAwayTerminateY = f.bounceAwayTerminateY || 0;
      c.bounceAwayEffect = ref(f.bounceAwayEffect);
      c.noVoice = !!f.noVoice;
      c.startAudioClips = f.startAudioClips || null;
      c.startVoiceAudioTable = f.startVoiceAudioTable || null;
      c.landAudioTable = f.landAudioTable || null;
      c.landVoiceAudioTable = f.landVoiceAudioTable || null;
      c.activateOnLand = ref(f.activateOnLand);
      c.explodes = !!f.explodes;
      c.explodePause = f.explodePause || 0;
      c.anticTime = f.anticTime || 0;
      c.anticParticle = ref(f.anticParticle);
      c.anticObject = ref(f.anticObject);
      c.explosionObject = ref(f.explosionObject);
      c.corpseRemains = !!f.corpseRemains;
      c.explodeInstantlyOnSpikes = !!f.explodeInstantlyOnSpikes;
      c.minBounceSpeed = 0;
      c.minWallSpeed = 0;
      c.maxBounceLaunchVelocity = 0;
      c.bounceFactor = 0;
      c.bouncingAway = false;
      c.inAirZone = false;
      c.state = AC_IN_AIR;
      c.timer = 0;
      c.explodeTimer = 0;
      c.forceLandingTimer = 0;
      c.velocityX = 0;
      c.prevVelocityX = 0;
      c.velocityY = 0;
      c.prevVelocityY = 0;
      c.hasLanded = false;
      c.hasPlayedLandVoice = false;
      c.didSoftWallHit = false;
      c.didActivateOnLand = false;
      c.isInert = false;
      c.hasStarted = false;
      c.hasEnteredWater = false;
      c.hasLandedEver = false;
      c.blockAudio = false;
      c.queuedBurn = false;
      c.queuedBurnAttackType = 'Nail';
      c.queuedBurnScale = 0;
      c.colliderTriggerChanged = false;
      c.colliderWasTrigger = false;
      c.destroyedSelf = false;
      c.queueBurnEffects = (attackType, scale) => {
        c.queuedBurn = true;
        c.queuedBurnAttackType = attackType;
        c.queuedBurnScale = scale;
      };
    },
    awake(c) {
      c.animator = c.go.getComponent('tk2dSpriteAnimator'); // CorpseItems.Awake
      c.hasAnimator = !!c.animator;
      c.sprite = c.go.getComponent('tk2dSprite');
      if (!c.sprite) {
        c.destroyedSelf = true;
        c.rt.destroy(c);
        return;
      }
      c.renderer = c.go.getComponent('MeshRenderer');
      c.rb = c.go.getComponent('Rigidbody2D');
      c.polyCollider = c.go.getComponent('PolygonCollider2D');
      c.hasCollider = !!c.polyCollider;
      c.originalBodyType = c.rb.bodyType;
      c.hasVisibility = c.useVisiblity; // VisibilityGroup: its renderers' visibility (U.rendererVisible)
      c.audio = c.go.getComponent('AudioSource');
      if (c.corpseType === 0) {
        c.minBounceSpeed = 25;
        c.minWallSpeed = 14;
        c.bounceFactor = 0.5;
        c.maxBounceLaunchVelocity = -60;
      } else if (c.corpseType === 1) {
        c.minBounceSpeed = 25;
        c.minWallSpeed = 15;
        c.bounceFactor = 0.45;
        c.maxBounceLaunchVelocity = -50;
      } else if (c.corpseType === 2) c.minBounceSpeed = 0;
    },
    start(c) {
      if (c.destroyedSelf) return;
      activeCorpsePlayStartAudio(c);
      c.hasStarted = true;
    },
    onEnable(c) {
      if (!c.destroyedSelf && c.hasStarted) activeCorpsePlayStartAudio(c);
    },
    onDisable(c) {
      if (c.destroyedSelf) return;
      c.blockAudio = false;
      c.queuedBurn = false;
      c.hasEnteredWater = false;
      c.rb.bodyType = c.originalBodyType;
      if (c.colliderTriggerChanged) {
        if (c.hasCollider) c.polyCollider.isTrigger = c.colliderWasTrigger;
        c.colliderTriggerChanged = false;
      }
      if (c.isRecyclable) {
        c.state = AC_IN_AIR;
        c.hasLandedEver = false;
        c.bouncingAway = false;
      }
    },
    update(c, dt) {
      activeCorpseUpdate(c, dt);
    },
    onTriggerEnter2D(c, other) {
      if (c.destroyedSelf || c.state !== AC_IN_AIR || other.go.layer !== 17 || !(c.rb.velocity[1] <= -0.1)) return;
      const dh = other.go.getComponent('DamageHero');
      if (dh && dh.hazardType === 2 && !dh.fields.noCorpseSpikeStick) { // HazardType.SPIKES
        if (!c.explodeInstantlyOnSpikes) activeCorpseSpikeLand(c);
        else activeCorpseExplode(c);
      }
    },
    methods: {
      SetBlockAudio(c, v) { c.blockAudio = !!v; },
      SetInAirZone(c, v) { c.inAirZone = !!v; },
      SetInert(c, v) { c.isInert = !!v; },
      SetNoTint(c, v) { c.noTint = !!v; },
      SetBounceAway(c, v) { c.bounceAway = !!v; }
    }
  });

  function activeCorpsePlayStartAudio(c) {
    if (c.blockAudio) {
      c.blockAudio = false;
      return;
    }
    if (!c.noVoice && c.startVoiceAudioTable) {
      if (c.audio) playVoiceFromTable(c.rt, c.audio, c.startVoiceAudioTable);
      else U.clipTablePlay(c.rt, c.startVoiceAudioTable, null);
    }
    U.playAudioEvent(c.rt, c.startAudioClips);
    if (c.hasAnimator) c.animator.play('Death Air');
  }

  function activeCorpseUpdate(c, dt) {
    if (c.queuedBurn) activeCorpseDoQueuedBurnEffects(c);
    if (!c.hasCollider) return;
    const rb = c.rb;
    if (c.state === AC_IN_AIR) {
      if (c.velocityY >= 0.1 || c.velocityY <= -0.1) c.prevVelocityY = c.velocityY;
      c.velocityY = rb.velocity[1];
      c.prevVelocityX = c.velocityX;
      c.velocityX = rb.velocity[0];
      if (c.velocityY < 0.1 && c.velocityY > -0.1) {
        const p = c.go.transform.getPosition();
        const minY = c.polyCollider.bounds().min[1] + 0.2;
        const world = P.worldOf(c.rt);
        const left = world.raycast([p[0] - 0.3, minY], [0, -1], 1, 256, { noTriggers: true });
        const right = world.raycast([p[0] + 0.3, minY], [0, -1], 1, 256, { noTriggers: true });
        if (left || right) {
          if (Math.abs(c.minBounceSpeed) > FLT_EPSILON && c.prevVelocityY <= -c.minBounceSpeed && !c.noBounce) activeCorpseBounce(c);
          else if (c.bounceAway) activeCorpseBounce(c);
          else activeCorpseLand(c);
        }
        c.forceLandingTimer += dt;
        if (c.forceLandingTimer > 0.25) activeCorpseLand(c);
      } else c.forceLandingTimer = 0;
      if (c.velocityX < 0.1 && c.velocityX > -0.1 && c.state === AC_IN_AIR) {
        if (Math.abs(c.prevVelocityX) > c.minWallSpeed && !c.noBounce) activeCorpseWallHit(c);
        else if (Math.abs(c.prevVelocityX) > 0.2 && !c.didSoftWallHit) {
          rb.velocity = [c.prevVelocityX * -c.bounceFactor / 2, 0]; // WallHitSoft
          c.prevVelocityX = 0;
          c.didSoftWallHit = true;
        }
      }
      if (c.bouncingAway && c.hasVisibility && !(c.renderer && U.rendererVisible(c.rt, c.renderer))) activeCorpseDisable(c);
      else if (c.bounceAway && c.go.transform.getPosition()[1] < c.bounceAwayTerminateY) {
        if (c.bounceAwayEffect) {
          c.bounceAwayEffect.setActive(true);
          c.bounceAwayEffect.transform.setParent(null, true);
        }
        activeCorpseDisable(c);
      }
    } else if (c.state === AC_LANDED) {
      c.velocityY = rb.velocity[1];
      if (c.velocityY < -0.1 || c.velocityY > 0.5) {
        c.explodeTimer = 0;
        if (!c.isInert) activeCorpseFall(c);
      }
      if (c.explodes) {
        if (c.explodeTimer < c.explodePause) c.explodeTimer += dt;
        else if (Math.abs(c.anticTime) < FLT_EPSILON) activeCorpseExplode(c);
        else {
          c.explodeTimer = 0; // StartExplodeAntic
          if (c.anticParticle) c.anticParticle.play();
          if (c.anticObject) c.anticObject.setActive(true);
          c.state = AC_EXPLODE_ANTIC;
        }
      }
    } else if (c.state === AC_BOUNCE_FRAME) {
      if (c.timer > 0) c.timer -= dt;
      else activeCorpseBounceFling(c);
    } else if (c.state === AC_WALL_HIT_FRAME) {
      if (c.timer > 0) c.timer -= dt;
      else {
        rb.velocity = [c.prevVelocityX * -c.bounceFactor / 1.75, 0]; // WallFling
        rb.bodyType = 'Dynamic';
        c.go.transform.setLocalEulerAngles([0, 0, 0]);
        c.prevVelocityY = 0;
        c.prevVelocityX = 0;
        activeCorpseFall(c);
      }
    } else if (c.state === AC_EXPLODE_ANTIC) {
      if (c.explodeTimer < c.anticTime) c.explodeTimer += dt;
      else activeCorpseExplode(c);
    }
  }

  function activeCorpseLandAudio(c) {
    if (!c.hasEnteredWater && c.landAudioTable) U.clipTablePlay(c.rt, c.landAudioTable, null);
  }

  function activeCorpseLandVoice(c) {
    if (c.noVoice || !c.landVoiceAudioTable || c.hasPlayedLandVoice || c.hasEnteredWater) return;
    if (c.audio) playVoiceFromTable(c.rt, c.audio, c.landVoiceAudioTable);
    else U.clipTablePlay(c.rt, c.landVoiceAudioTable, null);
    c.hasPlayedLandVoice = true;
  }

  function activeCorpseLand(c) {
    c.hasLandedEver = true;
    if (c.hasAnimator) {
      if (c.inAirZone) c.animator.play(c.animator.getClipByName('Death Land Air') ? 'Death Land Air' : 'Death Land');
      else c.animator.play(c.hasLandedEver && c.useAfterBounceAnim ? 'Death Land AfterBounce' : 'Death Land');
    }
    activeCorpseLandAudio(c);
    activeCorpseLandVoice(c);
    c.state = AC_LANDED;
    if (c.activateOnLand && !c.didActivateOnLand) {
      c.activateOnLand.setActive(true);
      c.didActivateOnLand = true;
    }
    c.hasLanded = true; // + ActivatePickup (no pickups); CorpseLandTint.Landed: not drawn
    c.rb.velocity = [0, c.rb.velocity[1]];
  }

  function activeCorpseFall(c) {
    if (c.hasAnimator) {
      if (!c.bouncingAway) {
        c.animator.playFromFrame('Death Air', 0);
        c.animator.playFromFrame(c.hasLandedEver && c.useAfterBounceAnim ? 'Death Air AfterBounce' : 'Death Air', 0);
      } else c.animator.playFromFrame(c.animator.getClipByName('Death BounceAway') ? 'Death BounceAway' : 'Death Air', 0);
    }
    c.state = AC_IN_AIR;
    c.hasLanded = false; // + DeactivatePickup
  }

  function activeCorpseBounce(c) {
    c.hasLandedEver = true;
    if (c.explodes && (!c.hasAnimator || !c.animator.getClipByName('Death Land'))) {
      activeCorpseExplode(c);
      return;
    }
    c.rb.velocity = [0, 0];
    c.rb.bodyType = 'Kinematic';
    if (c.hasAnimator) c.animator.play(c.hasLandedEver && c.useAfterBounceAnim ? 'Death Land AfterBounce' : 'Death Land');
    activeCorpseLandAudio(c);
    activeCorpseLandVoice(c);
    c.timer = 0.08;
    if (c.activateOnLand && !c.didActivateOnLand) {
      c.activateOnLand.setActive(true);
      c.activateOnLand.transform.setParent(null, true);
      c.didActivateOnLand = true;
    }
    c.state = AC_BOUNCE_FRAME;
  }

  function activeCorpseBounceFling(c) {
    c.go.transform.translate([0, 0.2, 0]);
    if (c.bounceAway && c.prevVelocityY > -25) c.prevVelocityY = -25;
    if (c.prevVelocityY < c.maxBounceLaunchVelocity) c.prevVelocityY = c.maxBounceLaunchVelocity;
    c.rb.velocity = [c.prevVelocityX * c.bounceFactor, -c.prevVelocityY * c.bounceFactor];
    c.rb.bodyType = 'Dynamic';
    c.prevVelocityY = 0;
    if (c.bounceAway) {
      activeCorpseSetColliderTrigger(c);
      c.bouncingAway = true;
    }
    activeCorpseFall(c);
  }

  function activeCorpseWallHit(c) {
    c.rb.velocity = [0, 0];
    c.rb.bodyType = 'Kinematic';
    if (c.hasAnimator) {
      c.animator.play('Death Land');
      c.animator.stop();
    }
    activeCorpseLandAudio(c);
    c.timer = 0.08;
    c.state = AC_WALL_HIT_FRAME;
  }

  function activeCorpseSpikeLand(c) {
    c.go.transform.translate([0, -0.25, 0]);
    if (c.hasAnimator) c.animator.play(c.hasLandedEver && c.useAfterBounceAnim ? 'Death Land AfterBounce' : 'Death Land');
    if (c.corpseType === 3) { // Object (+ Audio.ObjectSpikeLandAudioTable: global, not exported)
      const p = c.go.transform.getPosition();
      c.go.transform.setPosition([p[0], p[1] - 0.5, p[2]]);
    }
    c.rb.velocity = [0, 0];
    c.rb.angularVelocity = 0;
    c.rb.bodyType = 'Kinematic';
    if (!c.noVoice && c.landVoiceAudioTable && !c.hasPlayedLandVoice) {
      if (c.audio) {
        c.audio.stop();
        U.clipTablePlay(c.rt, c.landVoiceAudioTable, c.audio, c.fields.voicePitchOffset || 0);
      } else U.clipTablePlay(c.rt, c.landVoiceAudioTable, null);
      c.hasPlayedLandVoice = true;
    }
    c.state = AC_SPIKE_LAND;
  }

  function activeCorpseExplode(c) {
    if (c.anticParticle) {
      c.anticParticle.stop();
      c.anticParticle.go.transform.setParent(null, true);
    }
    if (c.anticObject) c.anticObject.setActive(false);
    if (c.explosionObject) {
      c.explosionObject.setActive(true);
      c.explosionObject.transform.setParent(null, true);
    }
    if (!c.corpseRemains) activeCorpseDisable(c);
  }

  function activeCorpseSetColliderTrigger(c) {
    if (!c.hasCollider || c.polyCollider.isTrigger) return;
    if (!c.colliderTriggerChanged) c.colliderWasTrigger = c.polyCollider.isTrigger;
    c.polyCollider.isTrigger = true;
    c.colliderTriggerChanged = true;
  }

  function activeCorpseDisable(c) {
    if (c.isRecyclable) c.rt.pool.recycle(c.go);
    else c.go.setActive(false);
  }

  // DoQueuedBurnEffects: Spell / Fire / Explosion / Lightning spawn a GlobalSettings.Corpse burn effect and tint the
  // sprite (not exported: warned once); other attack types (the TagDamageTaker / damage-source branches need a hit
  // source object, which the port's hits do not carry) do nothing.
  function activeCorpseDoQueuedBurnEffects(c) {
    c.queuedBurn = false;
    const attackType = c.queuedBurnAttackType;
    c.queuedBurnAttackType = 'Nail';
    c.queuedBurnScale = 0;
    if (attackType === 'Spell' || attackType === 'Fire' || attackType === 'Explosion' || attackType === 'Lightning') {
      U.warnOnce(c.rt, 'ActiveCorpse:burn', `[3a/fsm-2d] ActiveCorpse ${attackType} burn effect (GlobalSettings.Corpse) is not exported`);
    }
  }

  // ---------------------------------------------------------------- DropRecycle (DropRecycle.cs)
  // StartDrop (when active and enabled, once): after dropDelay the colliders turn off until the object fell
  // dropDistance (or dropDuration ran out), then they are restored and it is recycled. AddInactive (EmitCorpse of a
  // recyclable corpse): waitForCall, drop by the collider height + 0.5 (no collider: 2 s). Rigidbody2D sleep is not
  // modelled: waitForBodySleep waits dropDelay as without it.
  UR.component('DropRecycle', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.dropDelay = f.dropDelay || 0;
      c.dropDuration = f.dropDuration || 0;
      c.dropDistance = f.dropDistance || 0;
      c.waitForCall = !!f.waitForCall;
      c.hasStarted = false;
      c.dropRoutine = null;
    },
    awake(c) {
      c.colliders = c.go.getComponentsInChildren('Collider2D', true);
      c.enabledStates = c.colliders.map(() => false);
    },
    onEnable(c) {
      if (c.hasStarted && !c.waitForCall) dropRecycleStart(c);
    },
    start(c) {
      if (!c.waitForCall) dropRecycleStart(c);
      c.hasStarted = true;
    },
    onDisable(c) {
      U.stopCoroutines(c);
      c.dropRoutine = null;
    },
    update(c, dt) {
      U.stepCoroutines(c, dt);
    },
    methods: { StartDrop: dropRecycleStart }
  });
  function dropRecycleStart(c) {
    if (c.enabled && c.go.activeInHierarchy && !c.dropRoutine) c.dropRoutine = U.startCoroutine(c, dropRecycleTimer(c));
  }
  function* dropRecycleTimer(c) {
    c.colliders.forEach((col, i) => { c.enabledStates[i] = col.enabled; });
    yield c.dropDelay;
    for (const col of c.colliders) col.setEnabled(false);
    let left = c.dropDuration;
    const startY = c.go.transform.getPosition()[1];
    do {
      yield null;
      if (c.dropDuration > 0) {
        left -= c.rt.time.deltaTime;
        if (left <= 0) break;
      }
    } while (!(c.dropDistance > 0) || !(startY - c.go.transform.getPosition()[1] >= c.dropDistance));
    c.colliders.forEach((col, i) => col.setEnabled(c.enabledStates[i]));
    c.dropRoutine = null;
    c.rt.pool.recycle(c.go);
  }
  function dropRecycleAddInactive(go) {
    const d = go.getComponent('DropRecycle') || go.addComponent('DropRecycle', {});
    d.waitForCall = true;
    const col = go.getComponent('Collider2D');
    if (col) {
      const b = col.bounds();
      d.dropDuration = 0;
      d.dropDistance = b.max[1] - b.min[1] + 0.5;
    } else {
      d.dropDuration = 2;
      d.dropDistance = 0;
    }
  }

  // ---------------------------------------------------------------- ResetDynamicHierarchy (ResetDynamicHierarchy.cs)
  // Awake captures every transform of the tree (parent, activeSelf, local position / rotation / scale, body kinematic,
  // MonoBehaviour and Collider2D enabled states); DoReset(alsoRoot) restores them (ObjectPool.RecycleProcess calls it).
  // Disconnect / Reconnect / ForceReconnectAll (DetachDynamicHierarchy, ant regions, scene unload) are not reached.
  UR.component('ResetDynamicHierarchy', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.initialStates = [];
    },
    awake(c) {
      const capture = t => {
        const body = t.go.getComponent('Rigidbody2D');
        c.initialStates.push({
          self: t, activeSelf: t.go.activeSelf, body, wasBodyKinematic: body ? body.isKinematic : false, parent: t.parent,
          position: t.localPosition.slice(), rotation: t.localRotation.slice(), scale: t.localScale.slice(),
          behaviours: t.go.getComponents('MonoBehaviour').map(b => [b, b.enabled]),
          colliders: t.go.getComponents('Collider2D').map(k => [k, k.enabled])
        });
        for (const ch of t.children) capture(ch);
      };
      capture(c.go.transform);
    },
    methods: {
      DoReset(c, alsoRoot) {
        for (const s of c.initialStates) {
          if (s.self.go.destroyed) continue;
          const parent = s.parent && !s.parent.go.destroyed ? s.parent : null;
          s.self.setParent(parent, true);
          if (alsoRoot || parent) {
            if (s.self.go.activeSelf !== s.activeSelf) s.self.go.setActive(s.activeSelf);
            s.self.setLocalPosition(s.position);
          }
          s.self.setLocalRotation(s.rotation);
          s.self.setLocalScale(s.scale);
          if (s.body) {
            s.body.velocity = [0, 0];
            s.body.angularVelocity = 0;
            s.body.isKinematic = s.wasBodyKinematic;
          }
          for (const [b, en] of s.behaviours) b.setEnabled(en);
          for (const [k, en] of s.colliders) k.setEnabled(en);
        }
      }
    }
  });

  // ---------------------------------------------------------------- corpse chunks (SpinSelf.cs, QuickBurn.cs)
  // SpinSelf: OnEnable randomises the local z rotation (Random.Range(0, 360), int); on the second fixed step after
  // that (stepCounter is never reset but by ReSpin) AddTorque(velocity.x * spinFactor) once.
  UR.component('SpinSelf', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.spinFactor = c.fields.spinFactor ?? -7.5;
      c.randomiseOnEnable = c.fields.randomiseOnEnable === undefined ? true : !!c.fields.randomiseOnEnable;
      c.stepCounter = 0;
      c.spun = false;
    },
    awake(c) {
      c.body = c.go.getComponent('Rigidbody2D');
    },
    onEnable(c) {
      if (c.randomiseOnEnable) {
        const e = c.go.transform.localEulerAngles;
        c.go.transform.setLocalEulerAngles([e[0], e[1], c.rt.rangeInt(0, 360)]);
      }
      c.spun = false;
      if (!c.body) c.setEnabled(false);
    },
    fixedUpdate(c) {
      if (c.spun) return;
      if (c.stepCounter >= 1) {
        U.addTorque(c.body, c.body.velocity[0] * c.spinFactor);
        c.spun = true;
      }
      c.stepCounter++;
    },
    methods: {
      ReSpin(c) {
        c.spun = false;
        c.stepCounter = 0;
      },
      StopBounce(c) {
        c.spun = true;
        c.body.angularVelocity = 0;
      }
    }
  });

  // Rigidbody2D.AddTorque(torque, ForceMode2D.Force): Box2D adds fixedDeltaTime * torque / I (rad/s) in the next step.
  // I: the attached colliders' second moment about their joint centroid per unit area, times the body's mass (with
  // useAutoMass off Unity keeps the shapes' inertia-to-mass ratio). A body without colliders has I = 0, so Box2D's
  // inverse inertia is 0 and the torque does nothing. (physics.js does not apply angularDrag.)
  U.addTorque = function (rb, torque) {
    if (!rb || rb.bodyType !== 'Dynamic') return;
    const p0 = rb.go.transform.getPosition();
    let area = 0;
    let j = 0;
    let gx = 0;
    let gy = 0;
    for (const col of P.worldOf(rb.rt).colliders()) {
      if (col.attachedRigidbody() !== rb) continue;
      const s = col.shape();
      if (s.circle) {
        const [cx, cy, r] = s.circle;
        const a = Math.PI * r * r;
        const x = cx - p0[0];
        const y = cy - p0[1];
        area += a;
        gx += a * x;
        gy += a * y;
        j += a * (r * r / 2 + x * x + y * y);
        continue;
      }
      for (const poly of s.parts || []) {
        for (let i = 1; i + 1 < poly.length; i++) {
          const A = [poly[0][0] - p0[0], poly[0][1] - p0[1]];
          const B = [poly[i][0] - p0[0], poly[i][1] - p0[1]];
          const C = [poly[i + 1][0] - p0[0], poly[i + 1][1] - p0[1]];
          const a = Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])) / 2;
          const dot = (u, v) => u[0] * v[0] + u[1] * v[1];
          area += a;
          gx += a * (A[0] + B[0] + C[0]) / 3;
          gy += a * (A[1] + B[1] + C[1]) / 3;
          j += a / 6 * (dot(A, A) + dot(B, B) + dot(C, C) + dot(A, B) + dot(B, C) + dot(C, A));
        }
      }
    }
    if (!(area > 0)) return;
    const inertia = rb.mass * (j - (gx * gx + gy * gy) / area) / area;
    if (!(inertia > 0)) return;
    rb.angularVelocity += rb.rt.time.fixedDeltaTime * torque / inertia * 180 / Math.PI;
  };

  // QuickBurn: 2 s inside a 'Coal'-tagged trigger burns the piece (colour to burnColour, then fades out, kinematic,
  // moved away at 3 s, deactivated at 3.5 s).
  const QUICK_BURN = [0.075, 0.06, 0.06, 1];
  const QUICK_FADE = [0.075, 0.06, 0.06, 0];
  function lerpColor(a, b, t) {
    const k = Math.max(0, Math.min(1, t));
    return a.map((v, i) => v + (b[i] - v) * k);
  }
  UR.component('QuickBurn', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.inCoal = false;
      c.burnt = false;
      c.fading = false;
      c.timer = 0;
      c.startColour = [0, 0, 0, 0];
    },
    awake(c) {
      c.rb = c.go.getComponent('Rigidbody2D');
      c.sprite = c.go.getComponent('tk2dSprite');
      c.spriteRenderer = c.go.getComponent('SpriteRenderer');
      if (c.sprite) c.startColour = c.sprite.color.slice();
      if (c.spriteRenderer) c.startColour = c.spriteRenderer.color.slice();
    },
    onTriggerEnter2D(c, other) {
      if (other.go.compareTag('Coal')) c.inCoal = true;
    },
    onTriggerExit2D(c, other) {
      if (!c.burnt && c.inCoal && other.go.compareTag('Coal')) {
        c.inCoal = false;
        c.timer = 0;
      }
    },
    update(c, dt) {
      const paint = col => {
        if (c.sprite) c.sprite.color = col;
        if (c.spriteRenderer) c.spriteRenderer.color = col;
      };
      if (c.inCoal && !c.burnt) {
        c.timer += dt;
        if (c.timer >= 2) c.burnt = true;
      }
      if (c.burnt && !c.fading) {
        c.timer += dt;
        paint(lerpColor(c.startColour, QUICK_BURN, (c.timer - 2) * 2));
        if (c.timer >= 2.5) {
          c.fading = true;
          c.rb.isKinematic = true;
          c.rb.velocity = [0, -1];
        }
      }
      if (c.fading) {
        c.timer += dt;
        paint(lerpColor(QUICK_BURN, QUICK_FADE, (c.timer - 2.5) * 2));
        if (c.timer >= 3) c.go.transform.setPosition([-50, -50, 0]);
        if (c.timer >= 3.5) c.go.setActive(false);
      }
    }
  });

  // ---------------------------------------------------------------- SetZ (SetZ.cs), SetParticleScale (SetParticleScale.cs)
  // SetZ: on Start (and every later OnEnable) after delayBeforeRandomizing / waitFrames (a coroutine) or at once, the
  // world z = z (+ Random.Range(0, 0.0009999) unless dontRandomize; randomizeFromStartingValue: from the current z),
  // deParent first; CancelSetZ (SendMessage from FSMs) stops a pending delayed set.
  UR.component('SetZ', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.z = f.z || 0;
      c.dontRandomize = !!f.dontRandomize;
      c.randomizeFromStartingValue = !!f.randomizeFromStartingValue;
      c.delayBeforeRandomizing = f.delayBeforeRandomizing ?? 0.5;
      c.waitFrames = f.waitFrames | 0;
      c.deParent = !!f.deParent;
      c.cancel = false;
      c.delayRoutine = null;
      c.started = false;
    },
    onEnable(c) {
      if (c.started) setZStart(c);
    },
    start(c) {
      setZStart(c);
      c.started = true;
    },
    onDisable(c) {
      U.stopCoroutines(c);
      c.delayRoutine = null;
    },
    update(c, dt) {
      U.stepCoroutines(c, dt);
    },
    methods: {
      CancelSetZ(c) { c.cancel = true; }
    }
  });
  function setZStart(c) {
    if (c.delayBeforeRandomizing > 0 || c.waitFrames > 0) {
      if (!c.delayRoutine) c.delayRoutine = U.startCoroutine(c, setZDelayed(c));
    } else setZApply(c);
  }
  function* setZDelayed(c) {
    if (c.delayBeforeRandomizing > 0) yield c.delayBeforeRandomizing;
    for (let i = 0; i < c.waitFrames; i++) yield null;
    if (!c.cancel) setZApply(c);
    c.delayRoutine = null;
  }
  function setZApply(c) {
    const t = c.go.transform;
    let z = c.z;
    const p = t.getPosition();
    if (c.randomizeFromStartingValue) z = c.rt.range(p[2], p[2] + 0.0009999);
    else if (!c.dontRandomize) z = c.rt.range(c.z, c.z + 0.0009999);
    if (c.deParent && t.parent) t.setParent(null, true);
    const q = t.getPosition();
    t.setPosition([q[0], q[1], z]);
  }

  // SetZMin (SetZMin.cs): on OnEnable and Start the world z is raised to zMin when below it.
  UR.component('SetZMin', {
    extends: ['MonoBehaviour', 'Behaviour'],
    onEnable(c) { setZMin(c); },
    start(c) { setZMin(c); }
  });
  function setZMin(c) {
    const zMin = c.fields.zMin || 0;
    const p = c.go.transform.getPosition();
    if (p[2] < zMin) c.go.transform.setPosition([p[0], p[1], zMin]);
  }

  // SetParticleScale: each Update (the callback hooks) while the parent body is awake, the local x scale is flipped
  // to the sign of the (grand / great-grand) parent's local x scale (unparented: kept positive); doesNotMove stops
  // after one pass. Rigidbody2D sleep is not modelled (always awake). OnTransformParentChanged is detected at the next
  // Update (the runtime has no parent-change message).
  UR.component('SetParticleScale', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.unparented = false;
      c.updated = false;
      c.parentGo = null;
      c.hasParent = false;
    },
    start(c) {
      const f = c.fields;
      const t = c.go.transform;
      if (f.grandParent) {
        if (t.parent && t.parent.parent) c.parentGo = t.parent.parent.go;
      } else if (f.greatGrandParent) {
        if (t.parent && t.parent.parent && t.parent.parent.parent) c.parentGo = t.parent.parent.parent.go;
      } else if (t.parent) c.parentGo = t.parent.go;
      c.hasParent = !!c.parentGo;
      c.parentBody = c.go.getComponentInParent('Rigidbody2D');
      c.lastParent = t.parent;
    },
    onEnable(c) {
      c.updated = false;
    },
    update(c) {
      const t = c.go.transform;
      if (t.parent !== c.lastParent) { // OnTransformParentChanged
        c.lastParent = t.parent;
        c.hasParent = !!c.parentBody;
        c.updated = false;
      }
      if (c.updated) return;
      const s = t.localScale;
      if (c.hasParent && !c.unparented) {
        const px = c.parentGo.transform.localScale[0];
        if ((px < 0 && s[0] > 0) || (px > 0 && s[0] < 0)) t.setLocalScale([-s[0], s[1], s[2]]);
      } else {
        c.unparented = true;
        if (s[0] < 0) t.setLocalScale([-s[0], s[1], s[2]]);
      }
      if (c.fields.doesNotMove) c.updated = true;
    }
  });

  // ---------------------------------------------------------------- coroutines
  // MonoBehaviour.StartCoroutine for component ports: `gen` is a generator that yields a number of seconds
  // (WaitForSeconds, scaled time) or null / undefined (`yield return null`: the next frame). A started coroutine runs to
  // its first yield at once and resumes in its component's update (U.stepCoroutines, after that Update, as Unity's
  // coroutine pass follows Update); U.stopCoroutines (onDisable) stops them all, as deactivating the object does.
  U.startCoroutine = function (c, gen) {
    const co = { gen, wait: null, done: false };
    (c.coroutines || (c.coroutines = [])).push(co);
    resumeCoroutine(co);
    return co;
  };
  function resumeCoroutine(co) {
    const r = co.gen.next();
    if (r.done) co.done = true;
    else co.wait = typeof r.value === 'number' ? r.value : null;
  }
  U.stepCoroutines = function (c, dt) {
    if (!c.coroutines || !c.coroutines.length) return;
    for (const co of c.coroutines.slice()) {
      if (co.done) continue;
      if (co.wait === null || (co.wait -= dt) <= 0) resumeCoroutine(co);
    }
    c.coroutines = c.coroutines.filter(co => !co.done);
  };
  U.stopCoroutine = function (c, co) {
    if (co) co.done = true;
  };
  U.stopCoroutines = function (c) {
    if (c.coroutines) for (const co of c.coroutines) co.done = true;
    c.coroutines = [];
  };
  // AudioMixerSnapshot.TransitionTo / AudioManager.ApplyMusicCue from component code (the factory's hooks).
  U.snapshot = function (rt, ref, time) {
    const snap = U.asset(rt, ref);
    if (snap && rt.hooks.snapshot) rt.hooks.snapshot(snap.name, time, snap);
  };
  U.musicCue = function (rt, ref, delay = 0, time = 0) {
    if (ref && rt.hooks.musicCue) rt.hooks.musicCue(U.assetKey(ref), delay, time);
  };

  // ---------------------------------------------------------------- BattleScene / BattleWave (enemy gauntlets)
  // BattleScene.cs: StartBattle (a trigger entered by the hero in position, or SendMessage) locks the battle in (cam
  // locks on, BG CLOSE to the gate FSMs), silences, then starts the waves in order. A wave (BattleWave.cs) activates
  // its children and sends them BATTLE START; each child HealthManager counts as an enemy (HealthManager.Die ->
  // DecrementEnemy / DecrementBigEnemy). A wave ends when the enemies left (or the waves' remaining children) reach its
  // remainingEnemyToEnd; after the last, EndBattle: silence, the EnemyBattleEndSlow freeze moment, then after
  // 1 s + battleEndPause the cam locks off, BG OPEN, `BATTLE END` to endScene and the end cue / snapshot.
  // The IInitialisable OnAwake / OnStart pass over inactive children (BattleScene.Awake / Start) is their own Awake /
  // Start at first activation here; PersistentBoolItem saving and the PlayerData bools are game-meta.
  UR.component('BattleScene', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.waves = [];
      c.started = false;
      c.completed = false;
      c.currentWave = f.currentWave || 0;
      c.currentEnemies = f.currentEnemies || 0;
      c.enemiesToNext = f.enemiesToNext || 0;
      c.loopsUntilDeactivate = 2;
      c.gateFsms = [];
      c.lastDecrementFrame = -1;
      c.checkEnemyRoutine = null;
    },
    awake(c) {
      const f = c.fields;
      c.audioSource = c.go.getComponent('AudioSource');
      c.waves = (f.waves || []).map(r => c.rt.ref(r, c.go)).filter(Boolean);
      for (const w of c.waves) {
        w.initWave(c);
        if (f.toggleWavesAwake) w.setWaveActive(true);
      }
      c.boxCollider = c.go.getComponent('BoxCollider2D');
      c.polygonCollider = c.go.getComponent('PolygonCollider2D');
      const gates = c.rt.ref(f.gates, c.go);
      if (gates) {
        for (const t of gates.transform.children) {
          const pm = t.go.getComponent('PlayMakerFSM');
          if (pm) c.gateFsms.push(pm);
        }
      }
    },
    start(c) {
      const f = c.fields;
      if (f.toggleWavesAwake) for (const w of c.waves) w.setWaveActive(false);
      const during = c.rt.ref(f.activeDuringBattle, c.go);
      if (during) during.setActive(false);
      if (f.setPDBoolOnEnd && c.rt.playerData && c.rt.playerData[f.setPDBoolOnEnd]) {
        c.completed = true;
        battleCompleted(c);
      }
      U.startCoroutine(c, checkCompletion(c));
    },
    update(c, dt) {
      if (c.loopsUntilDeactivate > 0 && --c.loopsUntilDeactivate <= 0) for (const w of c.waves) w.setWaveActive(false);
      U.stepCoroutines(c, dt);
    },
    onDisable(c) {
      c.checkEnemyRoutine = null;
      U.stopCoroutines(c);
    },
    onTriggerEnter2D(c, other) {
      if (!other.go.compareTag('Player') || !other.go.getComponent('HeroController')) return;
      if (c.currentWave === 0 && !c.completed && c.loopsUntilDeactivate <= 0) startBattle(c);
    },
    methods: {
      StartBattle(c) { startBattle(c); },
      LockInBattle(c) { lockInBattle(c); },
      SendEventToChildren(c, name) { battleGateEvent(c, name); },
      DecrementEnemy(c) { decrementEnemy(c); },
      DecrementBigEnemy(c) { U.startCoroutine(c, decrementBigEnemy(c)); },
      WaveEnd(c) { waveEnd(c); },
      CheckEnemies(c) { if (c.started) doCheckEnemies(c); },
      DoEndBattle(c) { doEndBattle(c); },
      BattleCompleted(c) { battleCompleted(c); }
    }
  });
  function battleGateEvent(c, name) {
    for (const pm of c.gateFsms) if (pm.fsm) pm.fsm.event(name);
  }
  function lockInBattle(c) {
    const camLocks = c.rt.ref(c.fields.camLocks, c.go);
    if (camLocks) camLocks.setActive(true);
    battleGateEvent(c, 'BG CLOSE');
  }
  function startBattle(c) {
    U.startCoroutine(c, doStartBattle(c));
  }
  function* doStartBattle(c) {
    if (c.started) return;
    const f = c.fields;
    const rt = c.rt;
    if (c.boxCollider) c.boxCollider.setEnabled(false);
    if (c.polygonCollider) c.polygonCollider.setEnabled(false);
    lockInBattle(c);
    // TrackingTrail.FadeDownAll: no tracking trails in the port.
    if (f.snapshotSilent && !f.noStartSilence) U.snapshot(rt, f.snapshotSilent, 0.5);
    yield f.battleStartPause || 0;
    const during = rt.ref(f.activeDuringBattle, c.go);
    if (during) during.setActive(true);
    if (f.battleStartEventRegister && rt.sendEventRegister) rt.sendEventRegister(f.battleStartEventRegister);
    c.started = true;
    U.startCoroutine(c, startWave(c, 0));
    if (c.audioSource && f.battleStartClip) c.audioSource.playOneShot(f.battleStartClip);
    yield f.battleStartClipPause || 0;
    if (f.musicCueNone) U.musicCue(rt, f.musicCueNone);
    if (f.musicCueStart) U.musicCue(rt, f.musicCueStart);
    if (f.snapshotStart) U.snapshot(rt, f.snapshotStart, f.snapshotStartTime ?? 1);
  }
  function* startWave(c, n) {
    const wave = c.waves[n];
    wave.setWaveActive(true);
    wave.waveStarting();
    const fsm = wave.fsm;
    if (fsm) fsm.event('WAVE QUEUED');
    yield wave.startDelay;
    if (fsm) fsm.event('WAVE START');
    c.currentEnemies = wave.waveStarted(c.currentEnemies);
    c.enemiesToNext = wave.remainingEnemyToEnd;
    c.currentWave = n;
    yield 1;
    if (c.checkEnemyRoutine) {
      U.stopCoroutine(c, c.checkEnemyRoutine);
      c.checkEnemyRoutine = null;
    }
    doCheckEnemies(c);
  }
  function decrementEnemy(c) {
    c.currentEnemies--;
    c.lastDecrementFrame = c.rt.time.frameCount;
    if (c.currentEnemies <= c.enemiesToNext) waveEnd(c);
    else doCheckEnemies(c);
  }
  function* decrementBigEnemy(c) {
    yield 1;
    c.currentEnemies--;
    if (c.currentEnemies <= c.enemiesToNext) waveEnd(c);
    else doCheckEnemies(c);
  }
  function waveEnd(c) {
    if (!c.started) return;
    if (c.currentWave >= c.waves.length - 1) doEndBattle(c);
    else U.startCoroutine(c, startWave(c, c.currentWave + 1));
  }
  // DoCheckEnemiesNew: the children left in the waves started so far.
  function waveChildren(c) {
    let n = 0;
    for (let i = 0; i < c.currentWave + 1; i++) n += c.waves[i].go.transform.childCount;
    return n;
  }
  function doCheckEnemies(c) {
    if (c.checkEnemyRoutine) {
      U.stopCoroutine(c, c.checkEnemyRoutine);
      c.checkEnemyRoutine = null;
    }
    const n = waveChildren(c);
    if (n <= c.enemiesToNext) {
      c.currentEnemies = n;
      waveEnd(c);
    } else c.checkEnemyRoutine = U.startCoroutine(c, checkEnemyCount(c));
  }
  function* checkEnemyCount(c) {
    yield 0.1;
    const n = waveChildren(c);
    if (n <= c.enemiesToNext) {
      c.currentEnemies = n;
      waveEnd(c);
    }
    c.checkEnemyRoutine = null;
  }
  function doEndBattle(c) {
    U.startCoroutine(c, endBattle(c));
  }
  function* endBattle(c) {
    if (c.completed) return;
    const f = c.fields;
    const rt = c.rt;
    c.started = false;
    c.completed = true;
    if (f.snapshotSilent && !f.noEndSilence) U.snapshot(rt, f.snapshotSilent, 0.25);
    if (!f.noEndSlomo) {
      if (rt.api) rt.api.freezeMoment(12); // FreezeMomentTypes.EnemyBattleEndSlow
      if (c.audioSource && f.slomoEffectClip) c.audioSource.playOneShot(f.slomoEffectClip);
    }
    if (f.finalEnemyKillEventRegister && rt.sendEventRegister) rt.sendEventRegister(f.finalEnemyKillEventRegister);
    // garbageCollectOnEnd: a frame or two at time scale 0 around GC.Collect; nothing to collect here.
    yield 1;
    if (f.battleEndClip && rt.api) rt.api.audio.playClip(U.clipKey(f.battleEndClip), 1, 1);
    yield f.battleEndPause ?? 2;
    const camLocks = rt.ref(f.camLocks, c.go);
    if (camLocks && !f.dontDisableCamlocksOnEnd) camLocks.setActive(false);
    if (f.openGatesOnEnd) battleGateEvent(c, 'BG OPEN');
    const end = rt.ref(f.endScene, c.go);
    if (end && end.fsm) end.fsm.event('BATTLE END');
    const during = rt.ref(f.activeDuringBattle, c.go);
    if (during) during.setActive(false);
    const before = rt.ref(f.activeBeforeBattle, c.go);
    if (f.disableActiveBeforeBattleAtEnd && before) before.setActive(false);
    if (f.battleEndEventRegister && rt.sendEventRegister) rt.sendEventRegister(f.battleEndEventRegister);
    if (f.musicCueEnd) U.musicCue(rt, f.musicCueEnd);
    if (f.snapshotEnd) U.snapshot(rt, f.snapshotEnd, 2);
  }
  function* checkCompletion(c) {
    yield 0.5;
    const f = c.fields;
    const set = (ref, on) => {
      const go = c.rt.ref(ref, c.go);
      if (go) go.setActive(on);
    };
    set(f.activeBeforeBattle, !c.completed);
    set(f.activeAfterBattle, c.completed);
    set(f.inactiveAfterBattle, !c.completed);
  }
  function battleCompleted(c) {
    if (c.boxCollider) c.boxCollider.setEnabled(false);
    if (c.polygonCollider) c.polygonCollider.setEnabled(false);
    const end = c.rt.ref(c.fields.endScene, c.go);
    if (end && end.fsm) end.fsm.event('BATTLE COMPLETED');
    if (c.fields.openGatesOnEnd) battleGateEvent(c, 'BG QUICK OPEN');
    for (const w of c.waves) w.go.setActive(false);
  }

  UR.component('BattleWave', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.startDelay = f.startDelay || 0;
      c.remainingEnemyToEnd = f.remainingEnemyToEnd || 0;
      c.activateEnemiesOnStart = !!f.activateEnemiesOnStart;
      c.battleScene = null;
      c.children = [];
      c.enemies = [];
      c.inited = false;
      c.childCount = 0;
      c.fsm = null;
      c.lastChildCount = -1;
      c.initWave = bs => waveInit(c, bs);
      c.setWaveActive = v => {
        waveInit(c, null);
        for (const e of c.enemies) e.setEnemyActive(v);
      };
      c.waveStarting = () => {
        if (f.startWaveEventRegister && c.rt.sendEventRegister) c.rt.sendEventRegister(f.startWaveEventRegister);
      };
      // WaveStarted(activateEnemies, ref currentEnemies): returns the new count.
      c.waveStarted = current => {
        waveInit(c, null);
        for (const child of c.children) {
          if (child.go.destroyed) continue;
          if (child.hm) current++; // clearDeathDrops: no geo / shards / items (none in a memory scene)
          if (c.activateEnemiesOnStart) child.go.setActive(true);
          if (child.hasFsm) child.go.sendEvent('BATTLE START');
        }
        return current;
      };
    },
    start(c) { waveInit(c, null); },
    // OnTransformChildrenChanged: the last child gone -> BattleScene.CheckEnemies (checked once per frame here).
    lateUpdate(c) {
      const n = c.go.transform.childCount;
      if (n !== c.lastChildCount) {
        const was = c.lastChildCount;
        c.lastChildCount = n;
        if (was > 0 && n === 0 && c.battleScene && c.battleScene.started) doCheckEnemies(c.battleScene);
      }
    }
  });
  function waveInit(c, bs) {
    if (c.inited) {
      waveChildInfo(c);
      return;
    }
    c.battleScene = bs || c.go.getComponentInParent('BattleScene');
    c.inited = true;
    c.enemies = c.go.getComponentsInChildren('BattleSceneEnemy', false);
    const pm = c.go.getComponent('PlayMakerFSM');
    c.fsm = pm ? pm.fsm : null;
    waveChildInfo(c);
  }
  function waveChildInfo(c) {
    const kids = c.go.transform.children;
    if (c.childCount === kids.length) return;
    c.childCount = kids.length;
    c.children = kids.map(t => {
      const hm = t.go.getComponent('HealthManager');
      if (hm && c.battleScene) hm.battleScene = c.battleScene.go; // HealthManager.SetBattleScene
      return { go: t.go, hm, hasFsm: !!t.go.getComponent('PlayMakerFSM') };
    });
  }

  // BattleSceneEnemy.cs: SetActive enables / disables its FSMs and AlertRanges (inactive children included, minus
  // `exclude`).
  UR.component('BattleSceneEnemy', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.setEnemyActive = v => {
        const exclude = (c.fields.exclude || []).map(r => c.rt.ref(r, c.go));
        for (const type of ['PlayMakerFSM', 'AlertRange']) {
          for (const comp of c.go.getComponentsInChildren(type, true)) if (!exclude.includes(comp)) comp.setEnabled(v);
        }
      };
    }
  });

  // Inert: their behaviour is the runtime's (FSM proxies) or presentation the port draws elsewhere.
  for (const type of ['PlayMakerCollisionEnter2D', 'PlayMakerCollisionExit2D', 'PlayMakerCollisionStay2D', 'PlayMakerTriggerEnter2D',
    'PlayMakerTriggerExit2D', 'PlayMakerTriggerStay2D', 'PlayMakerFixedUpdate', 'PlayMakerLateUpdate', 'PlayMakerUnity2DProxy',
    'OverMaskerRenderer']) {
    UR.component(type, { extends: ['MonoBehaviour', 'Behaviour'] });
  }

  // ================================================================ Two-body fights / Dancers components (DancersModule)
  // PlaymakerFSMVariableOverrides.cs Awake: each override list writes the target FSM's variables of its type with a
  // matching name (ShowInInspector or overrideInternalVariables; SerializableNamedList keeps the first entry per name);
  // the Enum variables take intOverrides. The source applies materialOverrides to the Quaternion variables: kept.
  const FSM_OVERRIDE_LISTS = [['floatOverrides', 'Float'], ['intOverrides', 'Int'], ['boolOverrides', 'Bool'],
    ['gameObjectOverrides', 'GameObject'], ['vector2Overrides', 'Vector2'], ['vector3Overrides', 'Vector3'],
    ['stringOverrides', 'String'], ['colorOverrides', 'Color'], ['materialOverrides', 'Quaternion'], ['objectOverrides', 'Object']];
  function namedList(list) {
    const m = new Map();
    for (const e of (list && list.savedData) || []) if (!m.has(e.Name)) m.set(e.Name, e.Data);
    return m;
  }
  UR.component('PlaymakerFSMVariableOverrides', {
    extends: ['MonoBehaviour', 'Behaviour'],
    awake(c) {
      const pm = c.rt.ref(c.fields.fsm, c.go);
      const fsm = pm && pm.fsm;
      if (!fsm) return;
      const internal = !!c.fields.overrideInternalVariables;
      const inspector = new Set((fsm.data.variables || []).filter(v => v.inspector).map(v => v.name));
      const apply = (type, dict, convert) => {
        for (const v of fsm.variables.values()) {
          if (v.type !== type || !dict.has(v.name) || !(internal || inspector.has(v.name))) continue;
          v.value = convert(dict.get(v.name));
        }
      };
      for (const [field, type] of FSM_OVERRIDE_LISTS) {
        const dict = namedList(c.fields[field]);
        if (!dict.size) continue;
        apply(type, dict, x => {
          switch (type) {
            case 'Bool': return !!x;
            case 'GameObject': case 'Object': return c.rt.ref(x, c.go);
            case 'Color': return U.color(x);
            case 'Vector2': return Array.isArray(x) ? x.slice(0, 2) : [x.x || 0, x.y || 0];
            case 'Vector3': return U.v3(x);
            default: return x;
          }
        });
        if (type === 'Int') apply('Enum', dict, x => x);
      }
    }
  });

  // SimpleSpriteFade.cs: FadeIn / FadeOut lerp the SpriteRenderer colour between its colour at Awake (alpha = the
  // NestedFadeGroup's AlphaSelf when present) and fadeInColor over fadeDuration (also the fade group's AlphaSelf).
  UR.component('SimpleSpriteFade', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      Object.assign(c, { fadeInColor: U.color(f.fadeInColor), fadeDuration: f.fadeDuration || 0, fadingIn: false, fadingOut: false, lerp: 0 });
    },
    awake(c) {
      c.sr = c.rt.ref(c.fields.spriteRenderer, c.go) || c.go.getComponent('SpriteRenderer');
      c.fadeGroup = c.go.getComponent('NestedFadeGroupBase');
      c.normalColor = c.sr ? c.sr.color.slice() : [1, 1, 1, 1];
      if (c.fadeGroup) c.normalColor[3] = c.fadeGroup.alphaSelf;
    },
    onEnable(c) {
      if (c.sr) c.sr.color = c.normalColor.slice();
      if (c.fields.fadeInOnStart) c.def.methods.FadeIn(c);
    },
    update(c, dt) {
      const step = c.fields.isRealtime ? c.rt.time.unscaledDeltaTime : dt;
      if (!c.fadingIn && !c.fadingOut) return;
      if (c.fadingIn) {
        c.lerp += step;
        if (c.lerp > c.fadeDuration) {
          c.lerp = c.fadeDuration;
          c.fadingIn = false;
          if (c.fields.recycleOnFadeIn) c.rt.pool.recycle(c.go);
          if (c.fields.deactivateOnFadeIn) c.go.setActive(false);
        }
      } else {
        c.lerp -= step;
        if (c.lerp < 0) {
          c.lerp = 0;
          c.fadingOut = false;
        }
      }
      const t = Math.min(1, Math.max(0, c.lerp / c.fadeDuration)); // Color.Lerp clamps t
      const col = c.normalColor.map((v, i) => v + (c.fadeInColor[i] - v) * t);
      if (c.sr) c.sr.color = col;
      if (c.fadeGroup) c.fadeGroup.alphaSelf = col[3];
    },
    methods: {
      FadeIn(c) {
        c.fadingIn = true;
        c.lerp = 0;
      },
      FadeOut(c) {
        c.fadingOut = true;
        c.lerp = c.fadeDuration;
      },
      SetDuration(c, d) { c.fadeDuration = d; }
    }
  });

  // SimpleFadeOut.cs: from OnEnable the SpriteRenderer fades to alpha 0 over fadeDuration, then the object deactivates
  // (waitForCall holds it until FadeOut()).
  UR.component('SimpleFadeOut', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.waitForCall = !!c.fields.waitForCall;
      c.fadeDuration = c.fields.fadeDuration ?? 1;
    },
    awake(c) {
      c.sr = c.go.getComponent('SpriteRenderer');
      c.original = c.sr ? c.sr.color.slice() : [1, 1, 1, 1];
    },
    onEnable(c) { simpleFadeReset(c); },
    update(c, dt) {
      if (c.waitForCall || !c.sr) return;
      c.lerp += c.fields.isRealtime ? c.rt.time.unscaledDeltaTime : dt;
      if (c.lerp > c.fadeDuration) {
        c.lerp = c.fadeDuration;
        c.go.setActive(false);
      }
      const t = Math.min(1, c.lerp / c.fadeDuration);
      c.sr.color = c.start.map((v, i) => v + (c.fadeColor[i] - v) * t);
    },
    methods: {
      FadeOut(c) { c.waitForCall = false; },
      SetColor(c, color) {
        if (c.sr) c.sr.color = U.color(color);
        simpleFadeReset(c);
      }
    }
  });
  function simpleFadeReset(c) {
    c.lerp = 0;
    if (!c.sr) return;
    if (c.fields.resetOnEnable) c.sr.color = c.original.slice();
    c.start = c.sr.color.slice();
    c.fadeColor = [c.start[0], c.start[1], c.start[2], 0];
  }

  // VectorCurveAnimator.cs (BatchedLateUpdate through the GameManager's UpdateBatcher = LateUpdate) as
  // CurveRotationAnimation.cs: the object's euler angles (Self: local) = the value at StartAnimation + offset x
  // curve(elapsed / duration), summed over the object's enabled animators of the same type; framerate-limited, looping
  // or stopping (OnStop) at the end. StartAnimation / StopAtCurrentPoint / ForceStop / SetAtStart / SetAtEnd /
  // StartAnimationRandomFlip. cullingMode Visibility is not modelled (always animated, like the runtime's Animator).
  UR.component('CurveRotationAnimation', {
    extends: ['VectorCurveAnimator', 'BaseAnimator', 'MonoBehaviour', 'Behaviour'],
    order: 200,
    create(c) {
      const f = c.fields;
      Object.assign(c, {
        offset: U.v3(f.offset), duration: f.duration ?? 1, initial: null, currentOffset: [0, 0, 0], offsetChanged: false,
        animating: false, delayLeft: 0, elapsed: 0, extra: false, nextUpdateTime: 0, speedMultiplier: 1, setter: null,
        modifiers: null, handled: false
      });
    },
    onEnable(c) {
      if (!c.handled) {
        c.modifiers = c.go.getComponents(c.type).filter(m => m.enabled);
        for (const m of c.modifiers) m.handled = true;
        c.batched = true;
      }
      if (c.fields.playOnEnable) curveStart(c, false);
    },
    onDisable(c) {
      if (c.batched) {
        for (const m of c.modifiers || []) m.handled = false;
        c.batched = false;
      }
      c.animating = false;
      c.setter = null;
    },
    lateUpdate(c, dt) {
      if (c.batched) curveBatched(c, dt);
    },
    methods: {
      StartAnimation(c, flipped) { curveStart(c, flipped === true); },
      StartAnimationRandomFlip(c) { curveStart(c, c.rt.rangeInt(0, 2) === 0); },
      StopAtCurrentPoint(c) { curveStop(c, false); },
      ForceStop(c) { curveStop(c, true); },
      SetAtStart(c) { curveSetAt(c, 1); }, // the source's SetAtStart() calls SetAtEnd(false)
      SetAtEnd(c) { curveSetAt(c, 1); }
    }
  });
  const curveVector = (c) => (c.fields.space === 0 || c.fields.space === undefined ? c.curT().localEulerAngles : c.curT().getEulerAngles());
  function curveTransform(c) {
    if (!c.curT) {
      const o = c.fields.overrideTransform && c.rt.ref(c.fields.overrideTransform, c.go);
      const t = o ? (o.transform || o) : c.go.transform;
      c.curT = () => t;
    }
    return c.curT();
  }
  function curveSetVector(c, v) {
    const t = curveTransform(c);
    if (c.fields.space === 0 || c.fields.space === undefined) t.setLocalEulerAngles(v);
    else t.setEulerAngles(v);
  }
  function curveAnimTime(c, time, flipped) {
    let k = UR.animationCurve.evaluate(c.fields.curve, time);
    if (flipped) k = -k;
    c.currentOffset = c.offset.map(v => v * k);
    c.offsetChanged = true;
  }
  function curveStart(c, flipped) {
    curveTransform(c);
    if (!c.fields.resetOnPlay || !c.initial) c.initial = curveVector(c).slice();
    c.animating = false;
    if (!c.go.activeInHierarchy) return;
    c.animating = true;
    c.setter = t => curveAnimTime(c, t, flipped);
    const se = c.fields.startElapsed || { Start: 0, End: 0 };
    c.elapsed = c.rt.range(se.Start || 0, se.End || 0);
    c.delayLeft = c.fields.delay || 0;
    U.invokeUnityEvent(c.rt, c.go, c.fields.OnStart);
  }
  function curveStop(c, atEnd) {
    c.animating = false;
    if (c.setter) {
      if (atEnd) c.setter(1);
      c.setter = null;
      curveBatched(c, 0, true);
    }
  }
  function curveSetAt(c, time) {
    curveTransform(c);
    if (!c.initial) c.initial = curveVector(c).slice();
    curveAnimTime(c, time, false);
    c.extra = true;
  }
  function curveBatched(c, dt, noStep) {
    if (!noStep) curveUpdateThis(c, dt);
    curveWholeObject(c);
  }
  function curveUpdateThis(c, dt) {
    if (!c.animating) return;
    if (c.delayLeft > 0) {
      c.delayLeft -= dt;
      if (c.delayLeft > 0) return;
    }
    if (c.duration <= 0) return;
    c.elapsed += (c.fields.isRealtime ? c.rt.time.unscaledDeltaTime : dt) * c.speedMultiplier;
    let step = true;
    const fr = c.fields.framerate || 0;
    if (fr > 0) {
      const now = c.rt.time.time;
      if (now >= c.nextUpdateTime) c.nextUpdateTime = now + 1 / fr;
      else step = false;
    }
    const ended = c.elapsed >= c.duration && !c.fields.loop;
    if (c.elapsed > c.duration) c.elapsed %= c.duration;
    if (step) c.setter(c.elapsed / c.duration);
    if (ended) {
      c.setter(1);
      c.setter = null;
      U.invokeUnityEvent(c.rt, c.go, c.fields.OnStop);
      c.animating = false;
      c.extra = true;
    }
  }
  function curveWholeObject(c) {
    const mods = c.modifiers;
    if (!mods) return;
    let last = null;
    for (const m of mods) {
      const on = m.animating || m.extra;
      m.extra = false;
      if (on) last = m;
    }
    if (last !== c) return;
    const sum = [0, 0, 0];
    let changed = false;
    for (const m of mods) {
      if (!m.offsetChanged) continue;
      for (let i = 0; i < 3; i++) sum[i] += m.currentOffset[i];
      c.offsetChanged = false; // the source clears the batching animator's flag, not m's
      changed = true;
    }
    if (changed) curveSetVector(c, c.initial.map((v, i) => v + sum[i]));
  }

  // PlayRandomAudioEvent.cs: Play() = the table's / AudioEventRandom's one-shot (spawned 2D voice, or the object's own
  // AudioSource with useOwnAudio), limitFrequency, OnPlayAudio; playOnEnable (onStartForFirst: from Start), stopOnDisable.
  // ObjectPool.IsCreatingPool is not modelled (no pooled PlayRandomAudioEvent with playOnEnable in these fights).
  UR.component('PlayRandomAudioEvent', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.nextPlayTime = 0;
      c.started = false;
      c.spawned = null;
    },
    onEnable(c) {
      const f = c.fields;
      if (f.useOwnAudio) c.own = c.go.getComponent('AudioSource');
      if (f.playOnEnable && (!f.onStartForFirst || c.started)) c.def.methods.Play(c);
    },
    start(c) {
      c.started = true;
      if (c.fields.onStartForFirst && c.fields.playOnEnable) c.def.methods.Play(c);
    },
    onDisable(c) {
      if (c.fields.stopOnDisable && c.spawned) {
        if (c.spawned.pause) c.spawned.pause();
        c.spawned = null;
      }
      if (c.fields.useOwnAudio) c.nextPlayTime = 0;
    },
    methods: {
      Play(c) {
        const f = c.fields;
        const rt = c.rt;
        if (rt.time.time < c.nextPlayTime) return;
        c.nextPlayTime = rt.time.time + (f.limitFrequency || 0);
        if (f.useOwnAudio) {
          const src = c.own;
          if (src) {
            if (f.stopLastAudioOnPlay) src.stop();
            if (f.table) U.clipTablePlay(rt, f.table, src, 0, !!f.forcePlay);
            else {
              const ev = f.audioEvent || {};
              const clips = ev.Clips || [];
              const clip = clips.length ? clips[rt.rangeInt(0, clips.length)] : null;
              src.pitch = rt.range(ev.PitchMin ?? 1, ev.PitchMax ?? 1);
              if (f.playOnSourceMethod === 1) src.playOneShot(clip, 1);
              else {
                src.clip = clip;
                src.play();
              }
            }
          }
        } else {
          if (f.stopLastAudioOnPlay && c.spawned && c.spawned.pause) c.spawned.pause();
          c.spawned = f.table ? U.clipTablePlay(rt, f.table, null, 0, !!f.forcePlay) : U.playAudioEvent(rt, f.audioEvent);
        }
        U.invokeUnityEvent(rt, c.go, f.OnPlayAudio);
      },
      StopLast(c) {
        if (c.fields.stopOnDisable && c.spawned) {
          if (c.spawned.pause) c.spawned.pause();
          c.spawned = null;
        }
      }
    }
  });

  // FlingChildrenOnStart.cs: in Start (and every later OnEnable) the Parent (default: this object) is unparented
  // (world position kept) and FlingUtils.FlingChildren activates its first AmountMin..AmountMax (all) children with a
  // random local z (randomiseZLocal, when not 0..0) and a Rigidbody2D velocity of SpeedMin..Max at AngleMin..Max.
  UR.component('FlingChildrenOnStart', {
    extends: ['MonoBehaviour', 'Behaviour'],
    start(c) {
      flingChildren(c);
      c.hasStarted = true;
    },
    onEnable(c) {
      if (c.hasStarted) flingChildren(c);
    },
    methods: {
      GetParentParent(c) {
        flingParent(c);
        return c.parentParent;
      }
    }
  });
  function flingParent(c) {
    if (!c.parentGo) c.parentGo = (c.fields.config && c.rt.ref(c.fields.config.Parent, c.go)) || c.go;
    if (c.parentParent === undefined) c.parentParent = c.parentGo.transform.parent;
    return c.parentGo;
  }
  function flingChildren(c) {
    const cfg = c.fields.config || {};
    const parent = flingParent(c);
    parent.transform.setParent(null, true);
    const z = c.fields.randomiseZLocal || { Start: 0, End: 0.001 };
    const randomZ = Math.abs(z.Start || 0) > 1.401298e-45 || Math.abs(z.End || 0) > 1.401298e-45;
    const childCount = parent.transform.childCount;
    let n = cfg.AmountMax > 0 ? c.rt.rangeInt(cfg.AmountMin || 0, cfg.AmountMax) : childCount;
    if (n > childCount) n = childCount;
    for (let i = 0; i < n; i++) {
      const child = parent.transform.getChild(i);
      if (randomZ) {
        const lp = child.localPosition;
        child.setLocalPosition([lp[0], lp[1], c.rt.range(z.Start || 0, z.End || 0)]);
      }
      child.go.setActive(true);
      c.rt.range(-(cfg.OriginVariationX || 0), cfg.OriginVariationX || 0); // the unused origin offset's draws
      c.rt.range(-(cfg.OriginVariationY || 0), cfg.OriginVariationY || 0);
      const rb = child.go.getComponent('Rigidbody2D');
      if (rb) {
        const speed = c.rt.range(cfg.SpeedMin ?? 15, cfg.SpeedMax ?? 20);
        const angle = c.rt.range(cfg.AngleMin ?? 60, cfg.AngleMax ?? 120) * Math.PI / 180;
        rb.velocity = [Math.cos(angle) * speed, Math.sin(angle) * speed];
      }
    }
  }

  // CameraShakeOnEnable.cs: OnEnable starts a coroutine (WaitForEndOfFrame, then WaitForSeconds(delay)) that does the
  // CameraShakeTarget's shake; OnDisable stops it.
  UR.component('CameraShakeOnEnable', {
    extends: ['MonoBehaviour', 'Behaviour'],
    onEnable(c) { c.pending = { endOfFrame: true, left: c.fields.delay || 0 }; },
    onDisable(c) { c.pending = null; },
    update(c, dt) {
      const p = c.pending;
      if (!p || p.endOfFrame) return;
      p.left -= dt;
      if (p.left <= 0) cameraShakeTarget(c);
    },
    lateUpdate(c) {
      const p = c.pending;
      if (!p || !p.endOfFrame) return;
      p.endOfFrame = false;
      if (!(p.left > 0)) cameraShakeTarget(c);
    }
  });
  function cameraShakeTarget(c) {
    c.pending = null;
    const t = c.fields.CameraShake || {};
    const prof = U.asset(c.rt, t.profile);
    if (prof && c.rt.hooks.shake) c.rt.hooks.shake(U.assetKey(t.profile), prof.fields || prof, !!t.doFreeze);
  }

  // Gate.cs (UnlockablePropBase): Start with startState FreezeAtOpenStart plays openAnim, disables the Animator and
  // evaluates it once (frozen on the open animation's first frame), StartOpen plays openedAnim (else openAnim at its
  // end); Open() (once) runs onBeforeDelay then, after openDelay, onOpen + the open animation (+ openChildren);
  // Opened() / Close() / ForceClose() / PlaySound() / StartRumble(). The PersistentBoolItem save state is not modelled.
  UR.component('Gate', {
    extends: ['UnlockablePropBase', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      c.activated = false;
      c.isClosed = false;
      c.delays = [];
    },
    awake(c) {
      c.animator = c.rt.ref(c.fields.animator, c.go) || c.go.getComponent('Animator');
      c.source = c.go.getComponent('AudioSource');
    },
    start(c) {
      const f = c.fields;
      if (c.activated || !c.animator) return;
      if (f.startState === 1) {
        c.animator.play(f.openAnim);
        c.animator.setEnabled(false);
        gateAnimatorUpdate(c.animator);
      } else if (f.startState === 2) {
        if (f.openedAnim) c.animator.play(f.openedAnim);
        else c.animator.play(f.openAnim, 0, 1);
      }
    },
    update(c, dt) {
      for (let i = c.delays.length - 1; i >= 0; i--) {
        const d = c.delays[i];
        d.t -= dt;
        if (d.t <= 0) {
          c.delays.splice(i, 1);
          d.fn();
        }
      }
    },
    onDisable(c) { c.delays.length = 0; }, // ExecuteDelayed coroutines stop with the object
    methods: {
      Open(c) {
        if ((c.fields.startState !== 2 || c.isClosed) && !c.activated) {
          c.activated = true;
          const d = c.fields.openDelay || { Start: 0, End: 0 };
          gateOpenWithDelay(c, c.rt.range(d.Start || 0, d.End || 0));
        }
      },
      OpenWithDelay(c, delay) { gateOpenWithDelay(c, delay || 0); },
      Opened(c) {
        const f = c.fields;
        c.activated = true;
        c.isClosed = false;
        U.invokeUnityEvent(c.rt, c.go, f.onOpened);
        if (f.deactivateIfOpened) c.go.setActive(false);
        else if (c.animator) {
          c.animator.setEnabled(true);
          if (f.openedAnim) c.animator.play(f.openedAnim);
          else c.animator.play(f.openAnim, 0, 1);
          gateAnimatorUpdate(c.animator);
        }
        for (const child of gateChildren(c)) child.def.methods.Opened(child);
      },
      Close(c) {
        if (c.fields.startState === 2) gateForceClose(c);
        else if (c.activated) {
          gateForceClose(c);
          c.activated = false;
        }
      },
      ForceClose(c) { gateForceClose(c); },
      PlaySound(c) { if (c.source) c.source.play(); },
      StartRumble(c) { if (c.rt.api) c.rt.api.shakeCamera(c.rt.api.CAMERA_SHAKE.average); }
    }
  });
  // Animator.Update(0): the pending Play applied and sampled at once.
  function gateAnimatorUpdate(an) {
    const def = UR.components.get('Animator');
    if (def && def.update) def.update(an, 0);
  }
  function gateChildren(c) {
    return (c.fields.openChildren || []).map(r => c.rt.ref(r, c.go)).filter(x => x && x.def && x.def.methods);
  }
  function gateOpenWithDelay(c, delay) {
    U.invokeUnityEvent(c.rt, c.go, c.fields.onBeforeDelay);
    if (delay <= 0) gateDoOpen(c);
    else c.delays.push({ t: delay, fn: () => gateDoOpen(c) });
  }
  function gateDoOpen(c) {
    const f = c.fields;
    U.invokeUnityEvent(c.rt, c.go, f.onOpen);
    c.isClosed = false;
    if (c.animator) {
      c.animator.setEnabled(true);
      c.animator.play(f.openAnim);
    }
    for (const child of gateChildren(c)) {
      if ((f.openChildDelay || 0) <= 0) child.def.methods.Open(child);
      else c.delays.push({ t: f.openChildDelay, fn: () => child.def.methods.Open(child) });
    }
  }
  function gateForceClose(c) {
    U.invokeUnityEvent(c.rt, c.go, c.fields.onClose);
    c.isClosed = true;
    if (c.animator) {
      c.animator.setEnabled(true);
      c.animator.play(c.fields.closeAnim);
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
