// ============================================================================
// 3a/fsm-2d runtime: Animator (Mecanim) playback of the exported AnimatorController / AnimationClip assets, and the
// Animator actions (AnimatorPlay, AnimatorPlayStateWait, SetAnimatorTrigger, ResetAnimatorTrigger).
// Controller asset: { defaultStates: [name], states: { name: { clips, loop, speed, transitions: [{ to, hasExitTime,
// exitTime, duration, conditions: [{ parameter, mode, threshold }] }] } }, anyState, clips: { name: assetKey },
// parameters: [{ name, type, default }] }. Clip asset: { length, sampleRate, loop, events: [{ time, function, data, int,
// float, object }], curves: [{ path, property, keys: [[t, a, b, c, d]] }], pptrCurves: [{ path, property,
// keys: [[t, ref]] }] } (curves: the built clip's cubic segments, see evalCurve; pptr curves step).
// Bindings written into the objects (only animated properties, as Unity): position / scale / euler (local), 1/m_IsActive,
// <class>/m_Enabled (212 SpriteRenderer, 23 MeshRenderer, 61 / 58 / 60 / 68 colliders, 82 AudioSource),
// 212/m_Color.*, 212/m_FlipX / m_FlipY, 82/m_Volume, pptr sprite. Other bindings (material _ST, particle module
// attributes) are logged once and not applied. Events: SendMessage(function, data) to the Animator's object.
// Deviations: one layer; transition durations (cross-fades) are not blended, the target state starts at the transition.
// The Animator evaluates after the Update phase (order 200), like Unity's internal animation update.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;
  const warned = new Set();
  const warnOnce = (rt, key, msg) => {
    if (warned.has(key)) return;
    warned.add(key);
    rt.warn(`[3a/fsm-2d] ${msg}`);
  };

  // Clip curves as exported (schema §8, Unity's built clip data): segments [t, a, b, c, d], value = ((a*dt + b)*dt + c)*dt
  // + d with dt = time - t, each from its t to the next segment's (t = -1: the constant before the first key); the last
  // segment holds from its t on. Before the first segment: its start value.
  function evalCurve(keys, t) {
    if (!keys.length) return 0;
    let i = -1;
    for (let k = 0; k < keys.length; k++) {
      if (keys[k][0] === -1 || keys[k][0] <= t) i = k;
      else break;
    }
    if (i < 0) return keys[0][4];
    const [t0, a, b, c, d] = keys[i];
    if (t0 === -1) return d;
    const dt = t - t0;
    return ((a * dt + b) * dt + c) * dt + d;
  }
  function evalStep(keys, t) {
    let v = keys.length ? keys[0][1] : null;
    for (const [kt, kv] of keys) if (t >= kt) v = kv;
    return v;
  }

  const COMP_BY_CLASS = { 212: 'SpriteRenderer', 23: 'MeshRenderer', 61: 'BoxCollider2D', 58: 'CircleCollider2D', 60: 'PolygonCollider2D', 68: 'EdgeCollider2D', 82: 'AudioSource' };

  function targetOf(c, path) {
    if (!path) return c.go;
    if (path.startsWith('<path')) return null; // unresolved hash in the export
    const t = c.go.transform.find(path);
    return t ? t.go : null;
  }

  // Write one float binding.
  function applyFloat(c, go, prop, v) {
    const t = go.transform;
    const axis = { x: 0, y: 1, z: 2 };
    let m = /^(position|scale|euler|localEulerAnglesRaw|localEulerAngles)\.([xyz])$/.exec(prop);
    if (m) {
      const i = axis[m[2]];
      if (m[1] === 'position') {
        const p = t.localPosition.slice();
        p[i] = v;
        t.setLocalPosition(p);
      } else if (m[1] === 'scale') {
        const s = t.localScale.slice();
        s[i] = v;
        t.setLocalScale(s);
      } else {
        const e = t.localEulerAngles.slice();
        e[i] = v;
        t.setLocalEulerAngles(e);
      }
      return;
    }
    if (prop === '1/m_IsActive') {
      go.setActive(v >= 0.5);
      return;
    }
    m = /^(\d+)\/(.+)$/.exec(prop);
    if (m) {
      const type = COMP_BY_CLASS[m[1]];
      const comp = type && go.getComponent(type);
      const field = m[2];
      if (comp) {
        if (field === 'm_Enabled') {
          comp.setEnabled(v >= 0.5);
          return;
        }
        const col = /^m_Color\.([rgba])$/.exec(field);
        if (col) {
          const k = { r: 0, g: 1, b: 2, a: 3 }[col[1]];
          comp.color = comp.color.slice();
          comp.color[k] = v;
          return;
        }
        if (field === 'm_FlipX') {
          comp.flipX = v >= 0.5;
          return;
        }
        if (field === 'm_FlipY') {
          comp.flipY = v >= 0.5;
          return;
        }
        if (field === 'm_Volume') {
          comp.volume = v;
          if (comp.voice) comp.voice.setVolume(v);
          return;
        }
      }
    }
    warnOnce(c.rt, `anim:${prop}`, `Animator binding '${prop}' is not applied (${c.go.path})`);
  }

  function applyPptr(c, go, prop, ref) {
    if (prop === 'sprite' || prop === 'm_Sprite') {
      const sr = go.getComponent('SpriteRenderer');
      if (sr) sr.sprite = ref;
      return;
    }
    warnOnce(c.rt, `anim:pptr:${prop}`, `Animator object binding '${prop}' is not applied (${c.go.path})`);
  }

  function clipOf(c, state) {
    const key = c.controller.clips[state.clips[0]];
    return U.asset(c.rt, key);
  }

  function enterState(c, name, normalizedTime = 0) {
    const s = c.controller.states[name];
    if (!s) {
      warnOnce(c.rt, `animstate:${name}`, `Animator state '${name}' not found on ${c.go.path}`);
      return false;
    }
    c.stateName = name;
    c.state = s;
    c.clip = clipOf(c, s);
    const len = c.clip ? c.clip.length : 0;
    c.time = (normalizedTime || 0) * len;
    c.prevTime = c.time - 1e-9;
    c.entered = true;
    return true;
  }

  function sample(c) {
    const clip = c.clip;
    if (!clip) return;
    const len = clip.length || 0;
    const loop = c.state.loop ?? clip.loop;
    const t = len > 0 ? (loop ? c.time % len : Math.min(c.time, len)) : 0;
    for (const cu of clip.curves || []) {
      const go = targetOf(c, cu.path);
      if (go) applyFloat(c, go, cu.property, evalCurve(cu.keys, t));
    }
    for (const cu of clip.pptrCurves || []) {
      const go = targetOf(c, cu.path);
      if (go) applyPptr(c, go, cu.property, evalStep(cu.keys, t));
    }
  }

  // Events whose time was crossed this update (looping: each pass; a negative speed crosses them backwards),
  // SendMessage to the Animator's object.
  function fireEvents(c, from, to) {
    const clip = c.clip;
    if (!clip || !clip.events || !clip.events.length || from === to) return;
    const len = clip.length || 0;
    const loop = c.state.loop ?? clip.loop;
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    const crossed = et => (to > from ? et > lo && et <= hi : et >= lo && et < hi);
    for (const e of clip.events) {
      let hit = false;
      if (loop && len > 0) {
        const k0 = Math.floor(lo / len);
        const k1 = Math.floor(hi / len);
        for (let k = k0; k <= k1 && !hit; k++) hit = crossed(e.time + k * len);
      } else hit = crossed(e.time);
      if (!hit) continue;
      const arg = e.data !== undefined && e.data !== '' ? e.data : e.float !== undefined && e.float !== 0 ? e.float : e.int !== undefined && e.int !== 0 ? e.int : e.object ? c.rt.ref(e.object, c.go) : undefined;
      c.go.sendMessage(e.function, arg);
    }
  }

  function conditionsMet(c, conds) {
    for (const k of conds || []) {
      const v = c.params.get(k.parameter);
      switch (k.mode) {
        case 1: if (!v) return false; break;          // If (bool / trigger)
        case 2: if (v) return false; break;           // IfNot
        case 3: if (!(v > k.threshold)) return false; break;
        case 4: if (!(v < k.threshold)) return false; break;
        case 6: if (v !== k.threshold) return false; break;
        case 7: if (v === k.threshold) return false; break;
        default: return false;
      }
    }
    return true;
  }
  function consumeTriggers(c, conds) {
    for (const k of conds || []) if (c.paramTypes.get(k.parameter) === 'Trigger') c.params.set(k.parameter, false);
  }

  function checkTransitions(c) {
    const len = c.clip ? c.clip.length || 0 : 0;
    const norm = len > 0 ? c.time / len : 1;
    for (const tr of [...(c.controller.anyState || []), ...(c.state.transitions || [])]) {
      if (tr.hasExitTime && norm < (tr.exitTime ?? 1)) continue;
      if (!tr.hasExitTime && !(tr.conditions && tr.conditions.length)) continue;
      if (!conditionsMet(c, tr.conditions)) continue;
      consumeTriggers(c, tr.conditions);
      return enterState(c, tr.to, tr.offset || 0);
    }
    return false;
  }

  // AnimatorOverrideController: the base controller's graph with its clips map replaced by the override's effective
  // clips (schema §8: { controller: {asset: base}, clips: { base clip name: effective AnimationClip key } }).
  function controllerOf(rt, a) {
    if (!a || a.type !== 'AnimatorOverrideController') return a || null;
    const base = controllerOf(rt, U.asset(rt, a.controller));
    if (!base || !base.states) return a;
    return Object.assign({}, base, { name: a.name, type: a.type, clips: Object.assign({}, base.clips, a.clips || {}) });
  }

  UR.component('Animator', {
    extends: ['Behaviour'],
    order: 200,
    create(c) {
      c.controller = controllerOf(c.rt, U.asset(c.rt, c.fields.controller));
      // A controller exported without states (an override without its base): nothing to play.
      if (c.controller && !c.controller.states) {
        warnOnce(c.rt, `animctl:${c.controller.name}`, `${c.controller.type} '${c.controller.name}' has no exported states (${c.go.path})`);
        c.controller = null;
      }
      c.speed = 1;
      c.state = null;
      c.stateName = null;
      c.clip = null;
      c.time = 0;
      c.pending = null;
      c.params = new Map();
      c.paramTypes = new Map();
      for (const p of (c.controller && c.controller.parameters) || []) {
        c.params.set(p.name, p.default ?? (p.type === 'Float' || p.type === 'Int' ? 0 : false));
        c.paramTypes.set(p.name, p.type);
      }
      // Animator.Play(state, layer, normalizedTime): NegativeInfinity keeps a state that is already playing.
      c.play = (name, layer = -1, normalizedTime = -Infinity) => {
        if (!c.controller || !c.controller.states[name]) {
          warnOnce(c.rt, `animstate:${name}`, `Animator.Play: no state '${name}' on ${c.go.path}`);
          return;
        }
        if (normalizedTime === -Infinity && c.stateName === name) return;
        c.pending = { name, t: normalizedTime === -Infinity ? 0 : normalizedTime };
      };
      c.setTrigger = n => c.params.set(n, true);
      c.resetTrigger = n => c.params.set(n, false);
      // AnimatorStateInfo.length: the clip's duration at the state's speed (a reversed state lasts as long).
      c.stateLength = () => (c.clip ? c.clip.length / Math.max(1e-6, Math.abs((c.state.speed ?? 1) * c.speed)) : 0);
    },
    onEnable(c) {
      // An Animator restarts its default state when its object is enabled.
      if (c.controller && c.controller.defaultStates && c.controller.defaultStates.length) enterState(c, c.controller.defaultStates[0], 0);
    },
    update(c, dt) {
      if (!c.controller) return;
      if (c.pending) {
        enterState(c, c.pending.name, c.pending.t);
        c.pending = null;
      }
      if (!c.state) return;
      const from = c.entered ? c.time - 1e-9 * Math.sign((c.state.speed ?? 1) * c.speed || 1) : c.time;
      c.entered = false;
      c.time += dt * (c.state.speed ?? 1) * c.speed;
      fireEvents(c, from, c.time);
      if (checkTransitions(c)) c.entered = true;
      sample(c);
    },
    methods: {
      Play(c, name) { c.play(name); },
      SetTrigger(c, name) { c.setTrigger(name); }
    }
  });

  function action(type, def) {
    def.owner = 'UnityComponents';
    UR.action(type, def);
  }
  const animatorOf = go => (go ? go.getComponent('Animator') : null);

  // CameraControlAnimationEvents: Animator events naming GlobalSettings.Camera shakes (the platform's presets).
  const ANIM_SHAKES = { BigShake: 'big', BigShakeQuick: 'bigQuick', SmallShake: 'small', AverageShake: 'average', AverageShakeQuick: 'average', EnemyKillShake: 'enemyKill', TinyShake: 'small' };
  UR.component('CameraControlAnimationEvents', {
    extends: ['MonoBehaviour', 'Behaviour'],
    methods: Object.fromEntries(Object.entries(ANIM_SHAKES).map(([m, preset]) => [m, (c) => {
      if (c.enabled && c.fields.IsActive !== false && c.rt.api) c.rt.api.shakeCamera(c.rt.api.CAMERA_SHAKE[preset]);
    }]))
  });

  // AudioEventAnimationEvents.cs: the Animator event PlayAudioEvent(index) plays audioEvents[index] (a spawned 2D
  // one-shot, or on playOnSource when there is no audioSourcePrefab).
  UR.component('AudioEventAnimationEvents', {
    extends: ['MonoBehaviour', 'Behaviour'],
    methods: {
      PlayAudioEvent(c, index) {
        const ev = (c.fields.audioEvents || [])[typeof index === 'number' ? index : 0];
        if (!ev) return;
        const source = !c.fields.audioSourcePrefab && c.rt.ref(c.fields.playOnSource, c.go);
        if (!source) {
          U.playAudioEvent(c.rt, ev);
          return;
        }
        const clips = ev.Clips || [];
        source.pitch = c.rt.range(ev.PitchMin ?? 1, ev.PitchMax ?? 1);
        source.playOneShot(clips.length ? clips[c.rt.rangeInt(0, clips.length)] : null, ev.Volume ?? 1);
      }
    }
  });

  // CaptureAnimationEvent (CaptureAnimationEvent.cs): the Animator event FireEvent raises EventFired (then the
  // one-shot EventFiredTemp) unless muted. The PlayerData / charm / EventRegister helpers it also exposes are not used
  // by the exported clips' events.
  UR.component('CaptureAnimationEvent', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.eventFired = [];
      c.eventFiredTemp = [];
      c.muted = false;
    },
    methods: {
      FireEvent(c) {
        if (c.muted) return;
        for (const fn of c.eventFired.slice()) fn();
        const temp = c.eventFiredTemp;
        c.eventFiredTemp = [];
        for (const fn of temp) fn();
      },
      ClearTempEvent(c) { c.eventFiredTemp = []; },
      SetMute(c, v) { c.muted = !!v; }
    }
  });

  // ListenForAnimationEvent: subscribes to the target's CaptureAnimationEvent.EventFired in OnEnter; the event sends
  // Response and finishes; OnExit unsubscribes.
  action('ListenForAnimationEvent', {
    enter(a) {
      const go = a.owner('Target');
      a.source = go ? go.getComponent('CaptureAnimationEvent') : null;
      if (!a.source) return;
      a.onFired = () => {
        unsubscribe(a);
        a.event(a.p.Response);
        a.finish();
      };
      a.source.eventFired.push(a.onFired);
    },
    exit: unsubscribe
  });
  function unsubscribe(a) {
    if (!a.source) return;
    const i = a.source.eventFired.indexOf(a.onFired);
    if (i >= 0) a.source.eventFired.splice(i, 1);
    a.source = null;
  }

  // PlayRandomAudioClipTable: the table played one-shot at the spawn point (RandomAudioClipTable rules).
  action('PlayRandomAudioClipTable', {
    enter(a) {
      U.clipTablePlay(a.rt, a.get('Table'), null, 0, false);
      a.finish();
    }
  });
  // FadeAudio: from startVolume (None: the current one), adding (end - start) x elapsed / time each update.
  action('FadeAudio', {
    enter(a) {
      a.src = a.owner('gameObject') && a.owner('gameObject').getComponent('AudioSource');
      a.elapsed = 0;
      if (!a.src) return;
      a.start = a.none('startVolume') ? a.src.volume : a.get('startVolume');
      setVol(a.src, a.start);
      a.down = a.start > a.get('endVolume');
    },
    update(a) {
      if (!a.src) return;
      a.elapsed += a.dt;
      const end = a.get('endVolume');
      setVol(a.src, a.src.volume + (end - a.start) * (a.elapsed / a.get('time')));
      if ((a.down && a.src.volume <= end) || (!a.down && a.src.volume >= end)) {
        setVol(a.src, end);
        a.finish();
      }
    },
    exit(a) {
      if (a.src) setVol(a.src, a.get('endVolume'));
    }
  });
  action('SetAudioVolume', {
    enter(a) {
      audioVolume(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: audioVolume
  });
  function audioVolume(a) {
    const src = a.owner('gameObject') && a.owner('gameObject').getComponent('AudioSource');
    if (src && !a.none('volume')) setVol(src, a.get('volume'));
  }
  function setVol(src, v) {
    src.volume = v;
    if (src.voice) src.voice.setVolume(v);
  }

  action('AnimatorPlay', {
    enter(a) {
      play(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: play
  });
  function play(a) {
    const an = animatorOf(a.owner('gameObject'));
    if (!an) {
      a.finish();
      return;
    }
    an.play(a.get('stateName'), a.none('layer') ? -1 : a.get('layer'), a.none('normalizedTime') ? -Infinity : a.get('normalizedTime'));
  }
  // AnimatorPlayStateWait: Play(state, 0, 0); the frame after, the state's length; finishEvent once it elapsed or the
  // state changed.
  action('AnimatorPlayStateWait', {
    enter(a) {
      a.waited = false;
      a.resume = null;
      const go = a.owner('target');
      a.an = animatorOf(go);
      if (a.an && a.get('stateName') && String(a.get('stateName')).trim()) a.an.play(a.get('stateName'), 0, 0);
    },
    update(a) {
      if (!a.waited) {
        a.waited = true;
        return;
      }
      if (a.an && a.resume === null) {
        a.resume = a.an.stateLength() + a.rt.time.time;
        a.stateName = a.an.stateName;
      }
      if ((a.resume !== null && a.rt.time.time >= a.resume) || (a.an && a.an.stateName !== a.stateName)) {
        a.event(a.p.finishEvent);
        a.finish();
      }
    }
  });
  action('SetAnimatorTrigger', {
    enter(a) {
      const an = animatorOf(a.owner('gameObject'));
      if (an) an.setTrigger(a.get('trigger'));
      a.finish();
    }
  });
  action('ResetAnimatorTrigger', {
    enter(a) {
      const an = animatorOf(a.owner('gameObject'));
      if (an) an.resetTrigger(a.get('trigger'));
      a.finish();
    }
  });

  UR.animation = { evalCurve, evalStep };
})(typeof window !== 'undefined' ? window : globalThis);
