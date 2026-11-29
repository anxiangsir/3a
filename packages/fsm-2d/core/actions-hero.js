// ============================================================================
// 3a/fsm-2d runtime, Stage 2: PlayMaker actions on the hero, the camera, input, time and the hero performance that the five
// data-driven fights add (HeroLockState, HeroTurnToFace, SetHeroAffectedByGravity, ClearHeroEffectsLite,
// FadeHeroLightAlpha, HeroTalkAnimationSetBlocked; CameraRepositionToHero, Start / EndFreeCameraMode,
// SetMainCameraFovOffset; ListenForDown / Up / QuickCast / DreamNail; ScaleTime; Controlhero performance, hero performance text,
// Starthero performanceAudioLoop, EnemySingControl). Ports of decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs.
// Platform services come through rt.api, the game.js block `Object.assign(bossApi, { /* 3a/fsm-2d runtime: hero, camera,
// input */ … })`: heroControl, heroInput, setUnityTimeScale, cameraRepositionToHero, cameraFreeTarget,
// needolinPerforming, needolinText, arenaCameraUnits. Without an api (node) the hero reads as not pressing anything,
// ScaleTime scales rt.time, and the hero performance text box is the runtime's own registry (rt.needolinMsg).
// API: local://unity-runtime-api.md §9.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;

  function action(type, def) {
    def.owner = 'UnityActions2';
    UR.action(type, def);
  }
  const F = (a, k) => { const v = a.get(k); return typeof v === 'number' ? v : 0; };
  const B = (a, k) => !!a.get(k);
  const api = a => a.rt.api || null;
  const heroControl = a => (a.rt.api && a.rt.api.heroControl) || null;
  const keyOf = v => (v ? (typeof v === 'string' ? v : v.key || v.asset || null) : null);
  const methodOf = (c, name) => (c && c.def && c.def.methods && c.def.methods[name]) || null;

  // ---------------------------------------------------------------- hero
  // HeroLockState: HeroController.AddLockStates / RemoveLockStates (mode Add / Remove) with the HeroLockStates flags
  // (1 AnimationLocked, 2 ControlLocked, 4 GravityLocked, -1 All); setOppositeOnExit undoes it on exit.
  action('HeroLockState', {
    enter(a) {
      a.hc = heroControl(a);
      if (a.hc) lockStates(a, (a.p.mode || 0) === 0);
      a.finish();
    },
    exit(a) {
      if (B(a, 'setOppositeOnExit') && a.hc) lockStates(a, (a.p.mode || 0) !== 0);
    }
  });
  function lockStates(a, add) {
    const bits = a.p.heroLockStates | 0;
    if (add) a.hc.addLockStates(bits);
    else a.hc.removeLockStates(bits);
  }

  // HeroTurnToFace: when the hero faces away from the target (localScale.x > 0 faces left), StopAnimationControl,
  // the hero's 'TurnWalk' clip, FlipSprite; the clip's completion: StartAnimationControl and Finish. The hero's
  // animator is the platform's: the clip's length comes from the fight's hero library (Knight 'TurnWalk', 3 frames at
  // 15 fps) and its completion is timed in game time.
  action('HeroTurnToFace', {
    enter(a) {
      a.turnLeft = -1;
      const target = a.owner('Target');
      const h = U.hero(a.rt);
      if (!target || !h || !h.go) {
        a.finish();
        return;
      }
      const hero = h.go.transform;
      const num = target.transform.getPosition()[0] - hero.getPosition()[0];
      const x = hero.localScale[0];
      const turn = x > 0 ? num > 0 : num < 0;
      if (!turn) {
        a.finish();
        return;
      }
      const hc = heroControl(a);
      if (hc) hc.stopAnimationControl();
      if (hc) hc.flipSprite();
      else if (a.rt.hooks.heroBridge) a.rt.hooks.heroBridge.face(-h.facing);
      a.turnLeft = heroClipLength(a.rt, 'TurnWalk');
    },
    update(a) {
      if (a.turnLeft < 0) return;
      a.turnLeft -= a.dt;
      if (a.turnLeft > 0) return;
      a.turnLeft = -1;
      const hc = heroControl(a);
      if (hc) hc.startAnimationControl();
      a.finish();
    }
  });
  // A hero tk2d clip's length (frames / fps; Once) from any exported animation library holding it.
  function heroClipLength(rt, name) {
    for (const asset of Object.values(rt.data.assets || {})) {
      const clips = asset && asset.clips;
      if (!Array.isArray(clips)) continue;
      const c = clips.find(x => x && x.name === name);
      if (c && c.fps > 0) return c.frames.length / c.fps;
    }
    return 0;
  }

  // HeroTalkAnimationSetBlocked: HeroTalkAnimation.SetBlocked (the NPC-dialogue talk animation, which the platform's
  // hero does not have: nothing to block). Finishes.
  action('HeroTalkAnimationSetBlocked', {
    enter(a) {
      a.finish();
    }
  });

  // SetHeroAffectedByGravity: HeroController.AffectedByGravity(SetAffectedByGravity) once Time.time >= SetTime (<= 0:
  // in OnEnter), if CanSet (None = yes); an unfinished action sets it on exit.
  action('SetHeroAffectedByGravity', {
    enter(a) {
      if (F(a, 'SetTime') <= 0) setGravity(a);
    },
    update(a) {
      if (a.rt.time.time >= F(a, 'SetTime')) setGravity(a);
    },
    exit(a) {
      if (!a.finished) setGravity(a);
    }
  });
  function setGravity(a) {
    if (a.none('CanSet') || B(a, 'CanSet')) {
      const hc = heroControl(a);
      if (hc) hc.affectedByGravity(B(a, 'SetAffectedByGravity'));
      a.finish();
    }
  }

  // ClearHeroEffectsLite: HeroController.ClearEffectsLite (quickening / maggots / crest states / imbuement) and the
  // EventRegister CLEAR EFFECTS.
  action('ClearHeroEffectsLite', {
    enter(a) {
      const hc = heroControl(a);
      if (hc) hc.clearEffectsLite();
      if (a.rt.sendEventRegister) a.rt.sendEventRegister('CLEAR EFFECTS');
      a.finish();
    }
  });

  // ClearHeroEffects: HeroController.ClearEffects = ResetLifebloodState (no lifeblood state in this rebuild) +
  // ClearEffectsLite (as above, with its EventRegister CLEAR EFFECTS). ClearHeroEffects.cs, HeroController.cs:12055.
  action('ClearHeroEffects', {
    enter(a) {
      const hc = heroControl(a);
      if (hc) hc.clearEffectsLite();
      if (a.rt.sendEventRegister) a.rt.sendEventRegister('CLEAR EFFECTS');
      a.finish();
    }
  });

  // ScreenFader: ScreenFaderUtils.Fade(startColour (None: the fader's current colour), endColour, duration) -> the
  // GameManager's screen fader (CUSTOM FADE: linear ease over duration, at once when <= 0): api.screenFade.
  // ScreenFader.cs, ScreenFaderUtils.cs.
  action('ScreenFader', {
    enter(a) {
      const p = api(a);
      if (p && p.screenFade) p.screenFade(a.none('startColour') ? null : a.get('startColour'), a.get('endColour') || [0, 0, 0, 0], F(a, 'duration'));
      a.finish();
    }
  });

  // FadeHeroLightAlpha: the target's HeroLight alpha lerped over FadeDuration by the state time (0: at once);
  // StoreInitialAlpha; SetAlphaOnExit. Without a HeroLight on the target it finishes (the platform's hero light is
  // the arena darkness, not a component).
  action('FadeHeroLightAlpha', {
    enter(a) {
      const go = a.owner('Target');
      a.light = go ? go.getComponent('HeroLight') : null;
      if (a.light) {
        a.startAlpha = a.light.alpha ?? 1;
        a.set('StoreInitialAlpha', a.startAlpha);
        if (!(F(a, 'FadeDuration') > 0)) {
          a.light.alpha = F(a, 'Alpha');
          a.finish();
        }
      } else a.finish();
    },
    update(a) {
      if (!a.light) return;
      const t = a.state.stateTime / F(a, 'FadeDuration');
      a.light.alpha = a.startAlpha + (F(a, 'Alpha') - a.startAlpha) * Math.min(1, Math.max(0, t));
      if (t >= 1) a.finish();
    },
    exit(a) {
      if (a.light && B(a, 'SetAlphaOnExit')) a.light.alpha = F(a, 'Alpha');
    }
  });

  // ---------------------------------------------------------------- camera
  // CameraRepositionToHero: CameraController.PositionToHero(false) (the platform camera snaps onto the hero inside its
  // lock area).
  action('CameraRepositionToHero', {
    enter(a) {
      const p = api(a);
      if (p && p.cameraRepositionToHero) p.cameraRepositionToHero();
      a.finish();
    }
  });

  // StartFreeCameraModeV2: CameraTarget.StartFreeMode: the camera follows the CameraTarget object (stored in
  // StoreObject; FSMs move it) instead of the hero. The runtime's 'CameraTarget' object starts at the camera centre.
  action('StartFreeCameraModeV2', {
    enter(a) {
      const rt = a.rt;
      const p = api(a);
      const cam = p && p.arenaCameraUnits ? p.arenaCameraUnits() : null;
      if (!rt._cameraTarget || rt._cameraTarget.destroyed) rt._cameraTarget = rt.createObject('CameraTarget', {});
      const go = rt._cameraTarget;
      if (cam) go.transform.setPosition([cam.ux, cam.uy, 0]);
      if (p && p.cameraFreeTarget) {
        p.cameraFreeTarget(() => {
          const q = go.transform.getPosition();
          return { ux: q[0], uy: q[1] };
        }, B(a, 'UseXOffset'));
      }
      a.set('StoreObject', go);
      a.finish();
    }
  });
  // EndFreeCameraMode: back to following the hero (and the current lock area).
  action('EndFreeCameraMode', {
    enter(a) {
      const p = api(a);
      if (p && p.cameraFreeTarget) p.cameraFreeTarget(null);
      a.finish();
    }
  });
  // SetMainCameraFovOffset: ForceCameraAspect.SetFovOffset changes the perspective camera's field of view; the
  // platform camera is orthographic-like (unit mapping, no zoom), so there is no equivalent. Finishes as the source.
  action('SetMainCameraFovOffset', {
    enter(a) {
      a.finish();
    }
  });

  // ---------------------------------------------------------------- input (InputHandler.inputActions)
  const NO_INPUT = { isPressed: false, wasPressed: false, wasReleased: false };
  function input(a, name) {
    const p = api(a);
    return p && p.heroInput ? p.heroInput(name) : NO_INPUT;
  }
  const paused = a => { const p = api(a); return !!(p && p.gameState === 'paused'); };

  // ListenForDown / ListenForUp: events + isPressedBool / queueBool (Down) / pressedTimer, gated by activeBool;
  // OnEnter and OnUpdate; stateEntryOnly finishes after OnEnter.
  function listenDirection(name, hasQueue) {
    function check(a) {
      if (paused(a) || (!a.none('activeBool') && !B(a, 'activeBool'))) return;
      const s = input(a, name);
      if (s.wasPressed) {
        a.event(a.p.wasPressed);
        if (hasQueue && !a.none('queueBool')) a.set('queueBool', true);
      }
      if (s.wasReleased) a.event(a.p.wasReleased);
      if (s.isPressed) {
        a.event(a.p.isPressed);
        if (!a.none('isPressedBool')) a.set('isPressedBool', true);
        if (!a.none('pressedTimer')) a.set('pressedTimer', F(a, 'pressedTimer') + a.dt);
      }
      if (!s.isPressed) {
        a.event(a.p.isNotPressed);
        if (!a.none('isPressedBool')) a.set('isPressedBool', false);
        if (hasQueue && !a.none('queueBool')) a.set('queueBool', false);
        if (!a.none('pressedTimer') && F(a, 'pressedTimer') !== 0) a.set('pressedTimer', 0);
      }
    }
    return {
      enter(a) {
        check(a);
        if (a.p.stateEntryOnly) a.finish();
      },
      update: check
    };
  }
  action('ListenForDown', listenDirection('Down', true));
  action('ListenForUp', listenDirection('Up', false));

  // ListenForQuickCast: OnUpdate only (nothing in OnEnter), never finishes.
  action('ListenForQuickCast', {
    update(a) {
      if (paused(a)) return;
      const s = input(a, 'QuickCast');
      if (s.wasPressed) a.event(a.p.wasPressed);
      if (s.wasReleased) a.event(a.p.wasReleased);
      if (s.isPressed) a.event(a.p.isPressed);
      if (!s.isPressed) a.event(a.p.isNotPressed);
    }
  });

  // ListenForDreamNail (the hero performance button): OnUpdate, gated by activeBool (None = on); ForceDreamNailRePress is
  // never set by these fights.
  action('ListenForDreamNail', {
    update(a) {
      if (paused(a) || !(a.none('activeBool') || B(a, 'activeBool'))) return;
      const s = input(a, 'DreamNail');
      if (s.wasPressed) a.event(a.p.wasPressed);
      if (s.wasReleased) a.event(a.p.wasReleased);
      if (s.isPressed) a.event(a.p.isPressed);
      if (!s.isPressed) a.event(a.p.isNotPressed);
    }
  });

  // ---------------------------------------------------------------- time
  // ScaleTime: Time.timeScale (the platform's time controls: hero, boss and effects all slow), and with
  // adjustFixedDeltaTime Time.fixedDeltaTime = 0.02 x timeScale; OnUpdate repeats it (everyFrame).
  action('ScaleTime', {
    enter(a) {
      scaleTime(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: scaleTime
  });
  function scaleTime(a) {
    const s = a.has('timeScale') ? F(a, 'timeScale') : 1;
    const p = api(a);
    if (p && p.setUnityTimeScale) p.setUnityTimeScale(s);
    else a.rt.time.timeScale = s;
    // adjustFixedDeltaTime: Reset() default true; a None FsmBool reads false.
    if (a.has('adjustFixedDeltaTime') ? B(a, 'adjustFixedDeltaTime') : true) a.rt.time.fixedDeltaTime = 0.02 * s;
  }

  // AddHeroInputBlocker / RemoveHeroInputBlocker (AddHeroInputBlocker.cs, RemoveHeroInputBlocker.cs): the Blocker
  // object into / out of HeroController.inputBlockers (HeroController.cs:8319; IsInputBlocked while any live blocker
  // remains: the platform's api.heroControl.addInputBlocker / removeInputBlocker), then finish.
  action('AddHeroInputBlocker', {
    enter(a) {
      const go = a.owner('Blocker');
      const hc = heroControl(a);
      if (go && hc && hc.addInputBlocker) hc.addInputBlocker(go);
      a.finish();
    }
  });
  action('RemoveHeroInputBlocker', {
    enter(a) {
      const go = a.owner('Blocker');
      const hc = heroControl(a);
      if (go && hc && hc.removeInputBlocker) hc.removeInputBlocker(go);
      a.finish();
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
