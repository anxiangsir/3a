// ============================================================================
// PlayMaker actions: flow / logic / events / FSM cross-talk / messaging (owner: FsmCore).
// Each action is a port of decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs (Assembly-CSharp) unless noted;
// helpers come from decomp/acs/HutongGames.PlayMaker/ActionHelpers.cs, decomp/acs/FSMUtility.cs and decomp/pm
// (FsmVar.cs, FsmProperty.cs, ReflectionUtils.cs, FsmVariables.cs). Also the EventRegister MonoBehaviour
// (decomp/acs/EventRegister.cs) with its static side `ThreeA.Fsm2D.EventRegister`, and the SkillGetMsg UI message
// (decomp/acs/SkillGetMsg.cs + UIMsgBase.cs) driven by SpawnSkillGetMsg. API: local://unity-runtime-api.md §3.4.
// ============================================================================
(function () {
  'use strict';

  const U = (typeof window !== 'undefined' ? window : globalThis).ThreeA.Fsm2D;
  const OWNER = 'FsmCore';

  function def(type, d) {
    d.owner = OWNER;
    U.action(type, d);
  }

  // ---------------------------------------------------------------- helpers
  // Unity `obj == null`: destroyed objects / components compare equal to null.
  function isNull(o) {
    if (o === null || o === undefined) return true;
    if (o instanceof U.GameObject) return !!o.destroyed;
    if (o instanceof U.Component) return !!o._destroyed || !!o.go.destroyed;
    if (o instanceof U.Transform) return !!o.go.destroyed;
    return false;
  }

  function live(o) {
    return isNull(o) ? null : o;
  }

  function isVarRef(raw) {
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) &&
      ((typeof raw.var === 'string' && raw.var !== '') || typeof raw.global === 'string');
  }

  // C# Fsm* wrappers are objects owned by the action: a write to a literal or None wrapper (BoolTrigger's
  // `boolVariable.Value = false`, SendRandomEventV2's tracking ints, SequenceEvent's reset…) persists on that
  // action and is read back by it. Variable refs go through the runtime (`fsm.assign`); literal / None writes
  // are kept per action in `a._lit` (raw param object -> value).
  function rd(a, raw) {
    if (a._lit !== undefined && a._lit.has(raw)) return a._lit.get(raw);
    return a.fsm.value(raw, a);
  }

  function wr(a, raw, value) {
    if (raw === null || typeof raw !== 'object') return;
    if (a.fsm.assign(raw, value, a)) return;
    if (isVarRef(raw)) return; // CastVariable wrapper / unresolved: the write is lost (FsmVariables.GetFsmX)
    if (a._lit === undefined) a._lit = new Map();
    a._lit.set(raw, value);
  }

  function get(a, field) {
    return rd(a, a.p[field]);
  }

  function put(a, field, value) {
    wr(a, a.p[field], value);
  }

  function arr(a, field) {
    const raw = a.p[field];
    return Array.isArray(raw) ? raw : [];
  }

  const f32 = v => (typeof v === 'number' ? v : 0);
  const int = v => (typeof v === 'number' ? v | 0 : 0);

  // An FsmEventTarget resolved at send time (Fsm.Event / DelayedEvent resolve GetOwnerDefaultTarget when the
  // event is sent, not when the target is stored).
  function lazyTarget(a, field) {
    return {
      get target() { return a.target(field).target; },
      get excludeSelf() { return a.target(field).excludeSelf; },
      get go() { return a.target(field).go; },
      get fsmName() { return a.target(field).fsmName; },
      get sendToChildren() { return a.target(field).sendToChildren; },
      get fsm() { return a.target(field).fsm; }
    };
  }

  // DelayedEvent.WasSent (decomp/pm DelayedEvent.cs:95): null counts as sent.
  function wasSent(d) {
    return d ? !!d.fired : true;
  }

  // ActionHelpers.GetRandomWeightedIndex (ActionHelpers.cs:96)
  function randomWeightedIndex(a, weights) {
    let sum = 0;
    for (const w of weights) sum += f32(rd(a, w));
    let r = a.rt.range(0, sum);
    for (let j = 0; j < weights.length; j++) {
      const w = f32(rd(a, weights[j]));
      if (r < w) return j;
      r -= w;
    }
    return -1;
  }

  // ActionHelpers.GetGameObjectFsm (ActionHelpers.cs:80): by FsmName, else the first PlayMakerFSM. -> component
  function gameObjectFsm(go, fsmName) {
    if (fsmName) {
      for (const c of go.getComponents('PlayMakerFSM')) if (c.fsm && c.fsm.name === fsmName) return c;
    }
    return go.getComponent('PlayMakerFSM');
  }

  // Get/SetFsm*: the goLastFrame / fsmNameLastFrame cache of the C# actions.
  function cachedFsm(a, go) {
    const name = get(a, 'fsmName');
    if (go !== a._goLastFrame || name !== a._fsmNameLastFrame) {
      a._goLastFrame = go;
      a._fsmNameLastFrame = name;
      a._pm = gameObjectFsm(go, name);
    }
    return live(a._pm);
  }

  function warnOnce(rt, key, msg) {
    if (rt.missingMethods.has(key)) return;
    rt.missingMethods.set(key, msg);
    rt.warn(`[3a/fsm-2d] ${msg}`);
  }

  // FsmVar.SetValue (decomp/pm FsmVar.cs:695) coercions of a null result, then ApplyValueTo(namedVar).
  const FSMVAR_NULL = {
    Float: 0, Int: 0, Bool: false, Vector2: [0, 0], Vector3: [0, 0, 0], Color: [1, 1, 1, 1], Rect: [0, 0, 0, 0],
    Quaternion: [0, 0, 0, 1]
  };
  // FsmVar's value fields before any read (C# field defaults).
  const FSMVAR_DEFAULT = {
    Float: 0, Int: 0, Bool: false, String: '', Vector2: [0, 0], Vector3: [0, 0, 0], Color: [0, 0, 0, 0],
    Rect: [0, 0, 0, 0], Quaternion: [0, 0, 0, 0], GameObject: null, Object: null, Material: null, Texture: null, Enum: 0
  };

  function fsmVarSet(a, field, value) {
    const raw = a.p[field];
    if (!raw || typeof raw !== 'object' || raw.type === 'Unknown' || raw.type === undefined) return;
    let v = value;
    if (raw.type === 'Bool') v = v !== null && v !== undefined && !!v;
    else if (v === null || v === undefined) v = FSMVAR_NULL[raw.type] !== undefined ? FSMVAR_NULL[raw.type] : null;
    if (raw.type === 'Array') {
      const cur = rd(a, raw);
      if (Array.isArray(value) && cur && Array.isArray(cur.values)) {
        cur.values = value.slice();
        wr(a, raw, cur);
      }
      return;
    }
    wr(a, raw, v);
  }

  // FunctionCall parameter of SendMessage / SendMessageDelay / SendMessageV2 (by parameterType).
  const FC_PARAM = {
    bool: 'BoolParameter', int: 'IntParameter', float: 'FloatParameter', string: 'StringParameter',
    Vector2: 'Vector2Parameter', Vector3: 'Vector3Parameter', Rect: 'RectParamater', GameObject: 'GameObjectParameter',
    Material: 'MaterialParameter', Texture: 'TextureParameter', Color: 'ColorParameter',
    Quaternion: 'QuaternionParameter', Object: 'ObjectParameter', Enum: 'EnumParameter', Array: 'ArrayParameter'
  };

  function sendMessage(a, withEnumArray) {
    const go = a.owner('gameObject');
    if (isNull(go)) return;
    const fc = a.p.functionCall || {};
    let obj = null;
    const pt = fc.parameterType;
    if (FC_PARAM[pt] && (withEnumArray || (pt !== 'Enum' && pt !== 'Array'))) {
      obj = rd(a, fc[FC_PARAM[pt]]);
      if (pt === 'Array') obj = obj && obj.values ? obj.values : null;
    }
    const method = fc.FunctionName;
    // MessageType: 0 SendMessage, 1 SendMessageUpwards, 2 BroadcastMessage; SendMessageOptions 0 = RequireReceiver.
    switch (a.p.delivery | 0) {
      case 0: go.sendMessage(method, obj, (a.p.options | 0) === 0); break;
      case 1: go.sendMessageUpwards(method, obj); break;
      case 2: go.broadcastMessage(method, obj); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- Wait / flow
  // Wait.cs
  def('Wait', {
    enter(a) {
      if (f32(get(a, 'time')) <= 0) {
        a.event(get(a, 'finishEvent'));
        a.finish();
      } else {
        a.startTime = a.rt.time.realtimeSinceStartup;
        a.timer = 0;
      }
    },
    update(a) {
      if (a.p.realTime) a.timer = a.rt.time.realtimeSinceStartup - a.startTime;
      else a.timer += a.dt;
      if (a.timer >= f32(get(a, 'time'))) {
        a.finish();
        const e = get(a, 'finishEvent');
        if (e) a.event(e);
      }
    }
  });

  // WaitRandom.cs
  def('WaitRandom', {
    enter(a) {
      a.time = a.rt.range(f32(get(a, 'timeMin')), f32(get(a, 'timeMax')));
      if (a.time <= 0) {
        a.event(get(a, 'finishEvent'));
        a.finish();
      } else {
        a.startTime = a.rt.time.realtimeSinceStartup;
        a.timer = 0;
      }
    },
    update(a) {
      if (a.p.realTime) a.timer = a.rt.time.realtimeSinceStartup - a.startTime;
      else a.timer += a.dt;
      if (a.timer >= a.time) {
        a.finish();
        const e = get(a, 'finishEvent');
        if (e) a.event(e);
      }
    }
  });

  // WaitBool.cs: a false bool finishes at once; the timer branch still runs (OnUpdate never comes then).
  def('WaitBool', {
    enter(a) {
      const b = !!get(a, 'boolTest');
      if (!b) a.finish();
      if (f32(get(a, 'time')) <= 0 && b) {
        a.event(get(a, 'finishEvent'));
        a.finish();
      } else {
        a.startTime = a.rt.time.realtimeSinceStartup;
        a.timer = 0;
      }
    },
    update(a) {
      if (a.p.realTime) a.timer = a.rt.time.realtimeSinceStartup - a.startTime;
      else a.timer += a.dt;
      if (a.timer >= f32(get(a, 'time'))) {
        const e = get(a, 'finishEvent');
        if (e) a.event(e);
        a.finish();
      }
    }
  });

  // NextFrameEvent.cs
  def('NextFrameEvent', {
    enter(a) {
      a.enterFrameCount = a.rt.time.frameCount;
    },
    update(a) {
      if (a.rt.time.frameCount !== a.enterFrameCount) {
        a.finish();
        a.event(get(a, 'sendEvent'));
      }
    }
  });

  // Comment.cs
  def('Comment', {
    enter(a) {
      a.finish();
    }
  });

  // ---------------------------------------------------------------- send event
  // SendEvent.cs / SendEventByName.cs / SendEventByNameV2.cs (identical bodies; the FsmEvent / string overloads of
  // Fsm.Event both drop null / empty names).
  function sendEventDef(withActiveBool) {
    return {
      enter(a) {
        if (withActiveBool) {
          // SendEventByNameV3.cs:27 `!activeBool.Value || activeBool.IsNone`
          if (!get(a, 'activeBool') || a.none('activeBool')) {
            a.finish();
            return;
          }
        }
        const delay = f32(get(a, 'delay'));
        if (delay < 0.001) {
          a.fsm.eventTo(a.target('eventTarget'), get(a, 'sendEvent'));
          if (!a.p.everyFrame) a.finish();
        } else {
          a.delayed = a.delayedEvent(lazyTarget(a, 'eventTarget'), get(a, 'sendEvent'), delay);
        }
      },
      update(a) {
        if (!a.p.everyFrame) {
          if (wasSent(a.delayed)) a.finish();
        } else {
          a.fsm.eventTo(a.target('eventTarget'), get(a, 'sendEvent'));
        }
      }
    };
  }
  def('SendEvent', sendEventDef(false));
  def('SendEventByName', sendEventDef(false));
  def('SendEventByNameV2', sendEventDef(false));
  def('SendEventByNameV3', sendEventDef(true));

  // SendEventByNameOnExit.cs
  def('SendEventByNameOnExit', {
    exit(a) {
      a.fsm.eventTo(a.target('eventTarget'), get(a, 'sendEvent'));
    }
  });

  // SendEventByNameUpwards.cs: FSMUtility.SendEventToGameObject on the object, its parents, and through
  // Rb2dFollowWithVelocity.Target (Rb2dFollowWithVelocity.cs:29).
  function rb2dFollowTarget(t) {
    const c = t.go.getComponent('Rb2dFollowWithVelocity');
    if (isNull(c)) return null;
    const target = c.target !== undefined ? c.target : c.rt.ref(c.fields.target, c.go);
    return live(target);
  }

  def('SendEventByNameUpwards', {
    enter(a) {
      const go = a.owner('Target');
      const name = get(a, 'EventName');
      if (!isNull(go) && name) {
        const up = t => {
          t.go.sendEvent(name);
          if (!isNull(t.parent)) up(t.parent);
          const target = rb2dFollowTarget(t);
          if (target) up(target instanceof U.GameObject ? target.transform : target);
        };
        up(go.transform);
      }
      a.finish();
    }
  });

  // SendEventByScale.cs (Space.World = 0: lossyScale, Self: localScale); no Finish when the object is null.
  def('SendEventByScale', {
    enter(a) {
      const go = a.owner('gameObject');
      if (isNull(go)) return;
      const v = (a.p.space | 0) === 0 ? go.transform.lossyScale : go.transform.localScale;
      const n = a.p.xScale ? v[0] : v[1];
      a.fsm.eventTo(a.target('eventTarget'), n > 0 ? get(a, 'positiveEvent') : get(a, 'negativeEvent'));
      a.finish();
    }
  });

  // BroadcastEvent.cs (obsolete): Fsm.BroadcastEventToGameObject / Fsm.BroadcastEvent with the string overloads.
  def('BroadcastEvent', {
    enter(a) {
      const name = get(a, 'broadcastEvent');
      if (name) {
        const go = get(a, 'gameObject');
        if (!isNull(go)) a.fsm.broadcastEventToGameObject(go, name, a.rt.eventData, !!get(a, 'sendToChildren'), !!get(a, 'excludeSelf'));
        else a.fsm.broadcastEvent(name, !!get(a, 'excludeSelf'));
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- random events
  // SendRandomEvent.cs
  def('SendRandomEvent', {
    enter(a) {
      const events = a.get('events') || [];
      if (events.length !== 0) {
        const i = randomWeightedIndex(a, arr(a, 'weights'));
        if (i !== -1) {
          const delay = f32(get(a, 'delay'));
          if (delay < 0.001) {
            a.event(events[i]);
            a.finish();
          } else {
            a.delayed = a.delayedEvent(null, events[i], delay);
          }
          return;
        }
      }
      a.finish();
    },
    update(a) {
      if (wasSent(a.delayed)) a.finish();
    }
  });

  // SendRandomEventV2.cs: tracking ints are the FSM's FsmInt wrappers.
  def('SendRandomEventV2', {
    enter(a) {
      const events = a.get('events') || [];
      const weights = arr(a, 'weights');
      const tracking = arr(a, 'trackingInts');
      const eventMax = arr(a, 'eventMax');
      let flag = false;
      let num = 1000;
      while (!flag) {
        num--;
        if (num < 0) {
          a.rt._error(`SendRandomEventV2 infinite loop: Owner: ${a.go.name}, Fsm: ${a.fsm.name}, State: ${a.state.name}`);
          break;
        }
        const i = randomWeightedIndex(a, weights);
        if (i !== -1 && int(rd(a, tracking[i])) < int(rd(a, eventMax[i]))) {
          const value = int(rd(a, tracking[i])) + 1;
          wr(a, tracking[i], value);
          for (let k = 0; k < tracking.length; k++) wr(a, tracking[k], 0);
          wr(a, tracking[i], value);
          flag = true;
          a.event(events[i]);
        }
      }
      a.finish();
    }
  });

  // SendRandomEventV3.cs / SendRandomEventV3ActiveBool.cs: tracking (+ missed) counters in FsmInt wrappers.
  function randomV3(a, events, weights, tracking, eventMax, missed, missedMax) {
    const ti = {
      get: i => int(rd(a, tracking[i])), set: (i, v) => wr(a, tracking[i], v), n: tracking.length,
      mget: i => int(rd(a, missed[i])), mset: (i, v) => wr(a, missed[i], v), mn: missed.length
    };
    randomLoop(a, events, weights, ti, i => int(rd(a, eventMax[i])), i => int(rd(a, missedMax[i])));
  }

  // The shared loop of SendRandomEventV3 / V3ActiveBool / V4 (SendRandomEventV3.cs:24-70).
  function randomLoop(a, events, weights, t, eventMax, missedMax) {
    let flag = false;
    let flag2 = false;
    let num = 0;
    while (!flag) {
      const r = randomWeightedIndex(a, weights);
      if (r !== -1) {
        for (let i = 0; i < t.mn; i++) {
          if (t.mget(i) >= missedMax(i)) {
            flag2 = true;
            num = i;
          }
        }
        if (flag2) {
          flag = true;
          for (let j = 0; j < t.n; j++) {
            t.set(j, 0);
            t.mset(j, t.mget(j) + 1);
          }
          t.mset(num, 0);
          t.set(num, 1);
          a.loops = 0;
          a.event(events[num]);
        } else if (t.get(r) < eventMax(r)) {
          const value = t.get(r) + 1;
          t.set(r, value);
          for (let k = 0; k < t.n; k++) {
            t.set(k, 0);
            t.mset(k, t.mget(k) + 1);
          }
          t.set(r, value);
          t.mset(r, 0);
          flag = true;
          a.loops = 0;
          a.event(events[r]);
        }
      }
      a.loops++;
      if (a.loops > 100) {
        a.event(events[0]);
        flag = true;
        a.finish();
      }
    }
  }

  def('SendRandomEventV3', {
    create(a) {
      a.loops = 0;
    },
    enter(a) {
      randomV3(a, a.get('events') || [], arr(a, 'weights'), arr(a, 'trackingInts'), arr(a, 'eventMax'),
        arr(a, 'trackingIntsMissed'), arr(a, 'missedMax'));
      a.finish();
    }
  });

  def('SendRandomEventV3ActiveBool', {
    create(a) {
      a.loops = 0;
    },
    enter(a) {
      if (a.none('activeBool') || get(a, 'activeBool')) {
        randomV3(a, a.get('events') || [], arr(a, 'weights'), arr(a, 'trackingInts'), arr(a, 'eventMax'),
          arr(a, 'trackingIntsMissed'), arr(a, 'missedMax'));
      }
      a.finish();
    }
  });

  // SendRandomEventV4.cs: private int counters, sized once (setupArrays). A literal activeBool is "fixed" to
  // UseVariable = true (line 31), i.e. it then reads as None.
  def('SendRandomEventV4', {
    create(a) {
      a.loops = 0;
      a.setupArrays = false;
      a.trackingInts = null;
      a.trackingIntsMissed = null;
    },
    enter(a) {
      const raw = a.p.activeBool;
      const isNone = a.none('activeBool') || !isVarRef(raw);
      if (raw && !isVarRef(raw) && !a.none('activeBool') && !a._activeBoolFixed) {
        a._activeBoolFixed = true;
        a.rt.warn(`[3a/fsm-2d] Encountered broken activeBool in SendRandomEventV4! Fixing automatically. (${a})`);
      }
      if (isNone || get(a, 'activeBool')) {
        const eventMax = arr(a, 'eventMax');
        const missedMax = arr(a, 'missedMax');
        if (!a.setupArrays) {
          a.trackingInts = new Array(eventMax.length).fill(0);
          a.trackingIntsMissed = new Array(missedMax.length).fill(0);
          a.setupArrays = true;
        }
        const ti = a.trackingInts;
        const tm = a.trackingIntsMissed;
        const t = {
          get: i => ti[i] | 0, set: (i, v) => { ti[i] = v; }, n: ti.length,
          mget: i => tm[i] | 0, mset: (i, v) => { tm[i] = v; }, mn: tm.length
        };
        randomLoop(a, a.get('events') || [], arr(a, 'weights'), t, i => int(rd(a, eventMax[i])), i => int(rd(a, missedMax[i])));
      }
      a.finish();
    }
  });

  // RandomEvent.cs: one of the state's transitions; no Finish when the state has none.
  def('RandomEvent', {
    create(a) {
      a.lastEventIndex = -1;
      a.randomEventIndex = 0;
      a.delayed = null;
    },
    enter(a) {
      const n = a.state.transitions.length;
      if (n === 0) return;
      if (a.lastEventIndex === -1) a.lastEventIndex = a.rt.rangeInt(0, n);
      const pick = () => {
        do a.randomEventIndex = a.rt.rangeInt(0, n);
        while (get(a, 'noRepeat') && n > 1 && a.randomEventIndex === a.lastEventIndex);
        a.lastEventIndex = a.randomEventIndex;
        return a.state.transitions[a.randomEventIndex].event;
      };
      const delay = f32(get(a, 'delay'));
      if (delay < 0.001) {
        a.event(pick());
        a.finish();
      } else {
        a.delayed = a.delayedEvent(null, pick(), delay);
      }
    },
    update(a) {
      if (wasSent(a.delayed)) a.finish();
    }
  });

  // SequenceEvent.cs: the state's transitions in order (eventIndex persists on the action).
  def('SequenceEvent', {
    create(a) {
      a.eventIndex = 0;
      a.delayed = null;
    },
    enter(a) {
      if (get(a, 'reset')) {
        a.eventIndex = 0;
        put(a, 'reset', false);
      }
      const n = a.state.transitions.length;
      if (n > 0) {
        const ev = a.state.transitions[a.eventIndex].event;
        const delay = f32(get(a, 'delay'));
        if (delay < 0.001) {
          a.event(ev);
          a.finish();
        } else {
          a.delayed = a.delayedEvent(null, ev, delay);
        }
        a.eventIndex++;
        if (a.eventIndex === n) a.eventIndex = 0;
      }
    },
    update(a) {
      if (wasSent(a.delayed)) a.finish();
    }
  });

  // ---------------------------------------------------------------- bool tests
  // Shared everyFrame shape: OnEnter does it and finishes unless everyFrame; OnUpdate does it.
  function everyFrame(fn, flag = 'everyFrame') {
    return {
      enter(a) {
        fn(a);
        if (!a.p[flag]) a.finish();
      },
      update(a) {
        fn(a);
      }
    };
  }

  // BoolTest.cs
  def('BoolTest', everyFrame(a => a.event(get(a, 'boolVariable') ? get(a, 'isTrue') : get(a, 'isFalse'))));

  // BoolTestDelay.cs: tests once the delay has passed (timer counts in OnUpdate).
  def('BoolTestDelay', {
    enter(a) {
      a.timer = 0;
    },
    update(a) {
      if (a.timer < f32(get(a, 'delay'))) {
        a.timer += a.dt;
        return;
      }
      a.event(get(a, 'boolVariable') ? get(a, 'isTrue') : get(a, 'isFalse'));
      a.finish();
    }
  });

  // BoolTestV2.cs
  def('BoolTestV2', everyFrame(a => {
    a.event(!!get(a, 'BoolVariable') === !!get(a, 'ExpectedValue') ? get(a, 'IsExpected') : get(a, 'IsNotExpected'));
  }, 'EveryFrame'));

  // BoolTestMulti.cs
  def('BoolTestMulti', everyFrame(a => {
    const vars = arr(a, 'boolVariables');
    const states = arr(a, 'boolStates');
    if (vars.length === 0 || states.length === 0 || vars.length !== states.length) return;
    let flag = true;
    for (let i = 0; i < vars.length; i++) {
      if (!!rd(a, vars[i]) !== !!rd(a, states[i])) {
        flag = false;
        break;
      }
    }
    put(a, 'storeResult', flag);
    a.event(flag ? get(a, 'trueEvent') : get(a, 'falseEvent'));
  }));

  // BoolAllTrue.cs
  def('BoolAllTrue', everyFrame(a => {
    const vars = arr(a, 'boolVariables');
    if (vars.length === 0) return;
    let flag = true;
    for (const v of vars) {
      if (!rd(a, v)) {
        flag = false;
        break;
      }
    }
    if (flag) a.event(get(a, 'sendEvent'));
    put(a, 'storeResult', flag);
  }));

  // BoolNoneTrue.cs
  def('BoolNoneTrue', everyFrame(a => {
    const vars = arr(a, 'boolVariables');
    if (vars.length === 0) return;
    let flag = true;
    for (const v of vars) {
      if (rd(a, v)) {
        flag = false;
        break;
      }
    }
    if (flag) a.event(get(a, 'sendEvent'));
    put(a, 'storeResult', flag);
  }));

  // BoolAnyTrue.cs
  def('BoolAnyTrue', everyFrame(a => {
    const vars = arr(a, 'boolVariables');
    if (vars.length === 0) return;
    let value = false;
    for (const v of vars) {
      if (rd(a, v)) {
        a.event(get(a, 'sendEvent'));
        value = true;
        break;
      }
    }
    put(a, 'storeResult', value);
  }));

  // BoolTrigger.cs
  def('BoolTrigger', {
    enter(a) {
      if (get(a, 'boolVariable')) {
        a.event(get(a, 'triggerEvent'));
        put(a, 'boolVariable', false);
      }
      a.finish();
    }
  });

  // BoolChanged.cs: previousValue is NOT updated (the event repeats every frame while it differs).
  def('BoolChanged', {
    enter(a) {
      if (a.none('boolVariable')) a.finish();
      else a.previousValue = !!get(a, 'boolVariable');
    },
    update(a) {
      put(a, 'storeResult', false);
      if (!!get(a, 'boolVariable') !== a.previousValue) {
        put(a, 'storeResult', true);
        a.event(get(a, 'changedEvent'));
      }
    }
  });

  // BoolOperator.cs: AND, NAND, OR, XOR
  def('BoolOperator', everyFrame(a => {
    const b1 = !!get(a, 'bool1');
    const b2 = !!get(a, 'bool2');
    switch (a.p.operation | 0) {
      case 0: put(a, 'storeResult', b1 && b2); break;
      case 1: put(a, 'storeResult', !(b1 && b2)); break;
      case 2: put(a, 'storeResult', b1 || b2); break;
      case 3: put(a, 'storeResult', b1 !== b2); break;
      default: break;
    }
  }));

  // ---------------------------------------------------------------- float / int tests
  // FloatCompare.cs
  def('FloatCompare', everyFrame(a => {
    const f1 = f32(get(a, 'float1'));
    const f2 = f32(get(a, 'float2'));
    if (Math.abs(f1 - f2) <= f32(get(a, 'tolerance'))) a.event(get(a, 'equal'));
    else if (f1 < f2) a.event(get(a, 'lessThan'));
    else if (f1 > f2) a.event(get(a, 'greaterThan'));
  }));

  // FloatInRange.cs
  def('FloatInRange', everyFrame(a => {
    if (a.none('floatVariable')) return;
    const v = f32(get(a, 'floatVariable'));
    if (v <= f32(get(a, 'upperValue')) && v >= f32(get(a, 'lowerValue'))) {
      put(a, 'boolVariable', true);
      a.event(get(a, 'trueEvent'));
    } else {
      put(a, 'boolVariable', false);
      a.event(get(a, 'falseEvent'));
    }
  }));

  // FloatTestToBool.cs
  def('FloatTestToBool', everyFrame(a => {
    const f1 = f32(get(a, 'float1'));
    const f2 = f32(get(a, 'float2'));
    put(a, 'equalBool', Math.abs(f1 - f2) <= f32(get(a, 'tolerance')));
    put(a, 'lessThanBool', f1 < f2);
    put(a, 'greaterThanBool', f1 > f2);
  }));

  // FloatSignTest.cs
  def('FloatSignTest', everyFrame(a => {
    a.event(f32(get(a, 'floatValue')) < 0 ? get(a, 'isNegative') : get(a, 'isPositive'));
  }));

  // FloatChanged.cs / IntChanged.cs: previousValue follows the variable.
  function changedDef(field) {
    return {
      enter(a) {
        if (a.none(field)) a.finish();
        else a.previousValue = get(a, field);
      },
      update(a) {
        put(a, 'storeResult', false);
        const v = get(a, field);
        if (v !== a.previousValue) {
          a.previousValue = v;
          put(a, 'storeResult', true);
          a.event(get(a, 'changedEvent'));
        }
      }
    };
  }
  def('FloatChanged', changedDef('floatVariable'));
  def('IntChanged', changedDef('intVariable'));

  // IntCompare.cs
  def('IntCompare', everyFrame(a => {
    const i1 = int(get(a, 'integer1'));
    const i2 = int(get(a, 'integer2'));
    if (i1 === i2) a.event(get(a, 'equal'));
    else if (i1 < i2) a.event(get(a, 'lessThan'));
    else if (i1 > i2) a.event(get(a, 'greaterThan'));
  }));

  // IntSwitch.cs
  def('IntSwitch', everyFrame(a => {
    if (a.none('intVariable')) return;
    const v = int(get(a, 'intVariable'));
    const cmp = arr(a, 'compareTo');
    const events = a.get('sendEvent') || [];
    for (let i = 0; i < cmp.length; i++) {
      if (v === int(rd(a, cmp[i]))) {
        a.event(events[i]);
        break;
      }
    }
  }));

  // IntCompareToBool.cs: only the non-None bools are written.
  def('IntCompareToBool', everyFrame(a => {
    const i1 = int(get(a, 'integer1'));
    const i2 = int(get(a, 'integer2'));
    if (!a.none('equalBool')) put(a, 'equalBool', i1 === i2);
    if (!a.none('lessThanBool')) put(a, 'lessThanBool', i1 < i2);
    if (!a.none('greaterThanBool')) put(a, 'greaterThanBool', i1 > i2);
  }));

  // IntTestToBool.cs
  def('IntTestToBool', everyFrame(a => {
    const i1 = int(get(a, 'int1'));
    const i2 = int(get(a, 'int2'));
    put(a, 'equalBool', i1 === i2);
    put(a, 'lessThanBool', i1 < i2);
    put(a, 'greaterThanBool', i1 > i2);
  }));

  // ---------------------------------------------------------------- string / enum tests
  // StringCompare.cs
  def('StringCompare', everyFrame(a => {
    const s = get(a, 'stringVariable');
    const c = get(a, 'compareTo');
    const flag = !s ? !c : s === c;
    put(a, 'storeResult', flag);
    const eq = get(a, 'equalEvent');
    const ne = get(a, 'notEqualEvent');
    if (flag && eq) a.event(eq);
    else if (!flag && ne) a.event(ne);
  }));

  // StringSwitch.cs
  def('StringSwitch', everyFrame(a => {
    if (a.none('stringVariable')) return;
    const s = get(a, 'stringVariable');
    const cmp = arr(a, 'compareTo');
    const events = a.get('sendEvent') || [];
    for (let i = 0; i < cmp.length; i++) {
      if (s === rd(a, cmp[i])) {
        a.event(events[i]);
        break;
      }
    }
  }));

  // StringContains.cs
  def('StringContains', everyFrame(a => {
    if (a.none('stringVariable') || a.none('containsString')) return;
    const flag = String(get(a, 'stringVariable') || '').includes(String(get(a, 'containsString') || ''));
    put(a, 'storeResult', flag);
    const t = get(a, 'trueEvent');
    const f = get(a, 'falseEvent');
    if (flag && t) a.event(t);
    else if (!flag && f) a.event(f);
  }));

  // object.Equals(Enum, Enum): same enum type and value (the export carries `enumType` on FsmEnum params).
  function enumEquals(r1, v1, r2, v2) {
    const t1 = r1 && r1.enumType;
    const t2 = r2 && r2.enumType;
    if (t1 && t2 && t1 !== t2) return false;
    return int(v1) === int(v2);
  }

  // EnumCompare.cs
  def('EnumCompare', everyFrame(a => {
    const flag = enumEquals(a.p.enumVariable, get(a, 'enumVariable'), a.p.compareTo, get(a, 'compareTo'));
    put(a, 'storeResult', flag);
    const eq = get(a, 'equalEvent');
    const ne = get(a, 'notEqualEvent');
    if (flag && eq) a.event(eq);
    else if (!flag && ne) a.event(ne);
  }));

  // EnumSwitch.cs
  def('EnumSwitch', everyFrame(a => {
    if (a.none('enumVariable')) return;
    const v = get(a, 'enumVariable');
    const cmp = arr(a, 'compareTo');
    const events = a.get('sendEvent') || [];
    for (let i = 0; i < cmp.length; i++) {
      if (enumEquals(a.p.enumVariable, v, cmp[i], rd(a, cmp[i]))) {
        a.event(events[i]);
        break;
      }
    }
  }));

  // EnumBitmaskSwitch.cs: the first switch whose OR-ed flags are all set. SwitchItem is a CustomClass
  // ({class, fields: {Values, SendEvent}}; the export currently writes the Values array under the key '').
  def('EnumBitmaskSwitch', everyFrame(a => {
    if (a.none('EnumVariable')) return;
    const num = int(get(a, 'EnumVariable'));
    for (const item of arr(a, 'Switches')) {
      const fields = (item && item.fields) || {};
      const values = fields.Values || fields[''] || [];
      let num2 = 0;
      for (const v of values) num2 |= int(rd(a, v));
      if ((num & num2) === num2) {
        a.event(rd(a, fields.SendEvent));
        break;
      }
    }
  }, 'EveryFrame'));

  // ---------------------------------------------------------------- GameObject / Object tests
  // GameObjectCompare.cs
  def('GameObjectCompare', everyFrame(a => {
    const flag = live(a.owner('gameObjectVariable')) === live(get(a, 'compareTo'));
    put(a, 'storeResult', flag);
    const eq = get(a, 'equalEvent');
    const ne = get(a, 'notEqualEvent');
    if (flag && eq) a.event(eq);
    else if (!flag && ne) a.event(ne);
  }));

  // GameObjectCompareTag.cs
  def('GameObjectCompareTag', everyFrame(a => {
    const go = live(get(a, 'gameObject'));
    const flag = go ? go.compareTag(get(a, 'tag')) : false;
    put(a, 'storeResult', flag);
    a.event(flag ? get(a, 'trueEvent') : get(a, 'falseEvent'));
  }));

  // GameObjectIsNull.cs
  def('GameObjectIsNull', everyFrame(a => {
    const flag = isNull(get(a, 'gameObject'));
    put(a, 'storeResult', flag);
    a.event(flag ? get(a, 'isNull') : get(a, 'isNotNull'));
  }));

  // FSMUtility.CheckFsmStateAction (FSMUtility.cs:7): storeValue, true / false event, Finish.
  function checkDef(isTrue) {
    return {
      enter(a) {
        const t = !!isTrue(a);
        put(a, 'storeValue', t);
        a.event(t ? get(a, 'trueEvent') : get(a, 'falseEvent'));
        a.finish();
      }
    };
  }

  // ObjectIsNull.cs
  def('ObjectIsNull', checkDef(a => isNull(get(a, 'Target'))));

  // CheckIsInEditor.cs: Application.isEditor (shipped game: false; a boss config may install a per-action hook).
  def('CheckIsInEditor', checkDef(a => (a.rt.hooks.isInEditor ? !!a.rt.hooks.isInEditor(a) : a.rt.isEditor)));

  // HasComponent.cs: GetComponent(ReflectionUtils.GetGlobalType(name)); removeOnExit destroys it.
  function hasComponent(a) {
    const go = a.owner('gameObject');
    if (isNull(go)) {
      if (!a.none('store')) put(a, 'store', false);
      a.event(get(a, 'falseEvent'));
      return;
    }
    a.aComponent = go.getComponent(get(a, 'component'));
    const found = !isNull(a.aComponent);
    if (!a.none('store')) put(a, 'store', found);
    a.event(found ? get(a, 'trueEvent') : get(a, 'falseEvent'));
  }

  def('HasComponent', {
    create(a) {
      a.aComponent = null;
    },
    enter(a) {
      hasComponent(a);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      hasComponent(a);
    },
    exit(a) {
      if (get(a, 'removeOnExit') && !isNull(a.aComponent)) a.rt.destroy(a.aComponent);
    }
  });

  // ---------------------------------------------------------------- FSM / behaviour enabling
  // EnableFSM.cs: fsmComponent persists on the action (a failed lookup keeps the previous one).
  def('EnableFSM', {
    create(a) {
      a.fsmComponent = null;
    },
    enter(a) {
      const go = a.owner('gameObject');
      if (!isNull(go)) {
        const name = get(a, 'fsmName');
        if (name) {
          for (const c of go.getComponents('PlayMakerFSM')) {
            if (c.fsm && c.fsm.name === name) {
              a.fsmComponent = c;
              break;
            }
          }
        } else {
          a.fsmComponent = go.getComponent('PlayMakerFSM');
        }
        if (isNull(a.fsmComponent)) a.rt.warn(`[3a/fsm-2d] EnableFSM: Missing FsmComponent! (${a})`);
        else a.fsmComponent.setEnabled(!!get(a, 'enable'));
      }
      a.finish();
    },
    exit(a) {
      if (!isNull(a.fsmComponent) && get(a, 'resetOnExit')) a.fsmComponent.setEnabled(!get(a, 'enable'));
    }
  });

  // EnableFsmSelf.cs: Fsm.Owner.enabled
  def('EnableFsmSelf', {
    enter(a) {
      if (!a.none('SetEnabled')) a.fsm.component.setEnabled(!!get(a, 'SetEnabled'));
      a.finish();
    }
  });

  // EnableBehaviour.cs: the `component` field, else GetComponent(GetGlobalType(behaviour)) as Behaviour.
  def('EnableBehaviour', {
    create(a) {
      a.componentTarget = null;
    },
    enter(a) {
      const go = a.owner('gameObject');
      const comp = a.get('component');
      const flag = !isNull(comp);
      if (flag || !isNull(go)) {
        const c = flag ? comp : go.getComponent(get(a, 'behaviour'));
        a.componentTarget = c instanceof U.Component && c.behaviour ? c : null;
        if (isNull(a.componentTarget)) a.rt.warn(`[3a/fsm-2d] EnableBehaviour: ${go ? go.name : ''} missing behaviour: ${get(a, 'behaviour')} (${a})`);
        else a.componentTarget.setEnabled(!!get(a, 'enable'));
      }
      a.finish();
    },
    exit(a) {
      if (!isNull(a.componentTarget) && get(a, 'resetOnExit')) a.componentTarget.setEnabled(!get(a, 'enable'));
    }
  });

  // FinishFSM.cs: Fsm.Stop() (no Finish: the FSM is finished).
  def('FinishFSM', {
    enter(a) {
      a.fsm.stop();
    }
  });

  // GotoPreviousState.cs
  def('GotoPreviousState', {
    enter(a) {
      if (a.fsm.previousActiveState) a.fsm.gotoPreviousState();
      a.finish();
    }
  });

  // ---------------------------------------------------------------- event data / target
  // GetEventSender.cs
  def('GetEventSender', {
    enter(a) {
      const f = a.rt.eventData.sentByFsm;
      put(a, 'sentByGameObject', f ? f.go : null);
      a.finish();
    }
  });

  // Fsm.EventData payload (FsmEventData fields; unset fields read C#'s defaults).
  const EVENT_DATA = [
    ['BoolData', 'boolData', false], ['IntData', 'intData', 0], ['FloatData', 'floatData', 0],
    ['Vector2Data', 'vector2Data', [0, 0]], ['Vector3Data', 'vector3Data', [0, 0, 0]], ['StringData', 'stringData', null],
    ['GameObjectData', 'gameObjectData', null], ['RectData', 'rectData', [0, 0, 0, 0]],
    ['QuaternionData', 'quaternionData', [0, 0, 0, 0]], ['MaterialData', 'materialData', null],
    ['TextureData', 'textureData', null], ['ColorData', 'colorData', [0, 0, 0, 0]], ['ObjectData', 'objectData', null]
  ];

  // GetEventInfo.cs
  def('GetEventInfo', {
    enter(a) {
      const ed = a.rt.eventData;
      if (!isNull(ed.sentByGameObject)) {
        put(a, 'sentByGameObject', ed.sentByGameObject);
      } else if (ed.sentByFsm) {
        put(a, 'sentByGameObject', ed.sentByFsm.go);
        put(a, 'fsmName', ed.sentByFsm.name);
      } else {
        put(a, 'sentByGameObject', null);
        put(a, 'fsmName', '');
      }
      for (const [cs, key, dflt] of EVENT_DATA) put(a, 'get' + cs, ed[key] !== undefined ? ed[key] : dflt);
      a.finish();
    }
  });

  // SetEventData.cs
  def('SetEventData', everyFrame(a => {
    const ed = a.rt.eventData;
    for (const [cs, key] of EVENT_DATA) ed[key] = get(a, 'set' + cs);
  }));

  // SetEventTarget.cs: BlocksFinish = false in Awake; Fsm.EventTarget = eventTarget (resolved at send time).
  def('SetEventTarget', {
    awake(a) {
      a.blocksFinish = false;
    },
    enter(a) {
      a.fsm.eventTarget = lazyTarget(a, 'eventTarget');
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      a.fsm.eventTarget = lazyTarget(a, 'eventTarget');
    }
  });

  // ---------------------------------------------------------------- Get / Set FSM variables
  // GetFsmBool.cs … GetFsmVector3.cs: FsmVariables.GetFsmX(name).Value (local, then global; another type reads
  // through CastVariable; a missing one reads the type's default). GetFsmFloat checks storeValue.IsNone; the
  // others test `storeValue == null` (never true).
  function getFsmDef(type, checkNone) {
    const run = a => {
      if (checkNone && a.none('storeValue')) return;
      const go = a.owner('gameObject');
      if (isNull(go)) return;
      const pm = cachedFsm(a, go);
      if (pm) put(a, 'storeValue', pm.fsm.getCast(get(a, 'variableName'), type));
    };
    return Object.assign(everyFrame(run), {
      create(a) {
        a._goLastFrame = null;
        a._fsmNameLastFrame = null;
        a._pm = null;
      }
    });
  }
  def('GetFsmBool', getFsmDef('Bool', false));
  def('GetFsmFloat', getFsmDef('Float', true));
  def('GetFsmInt', getFsmDef('Int', false));
  def('GetFsmString', getFsmDef('String', false));
  def('GetFsmGameObject', getFsmDef('GameObject', false));
  def('GetFsmVector3', getFsmDef('Vector3', false));

  // SetFsmBool.cs / SetFsmGameObject.cs use FindFsmX (the FSM's own variables, exact type); SetFsmFloat / Int /
  // String / Vector3 use GetFsmX (writes to a missing / other-typed variable are lost: fsm.setTyped).
  function setFsmDef(type, find, warnNoFsm) {
    const run = a => {
      const go = a.owner('gameObject');
      if (isNull(go)) return;
      const pm = cachedFsm(a, go);
      if (!pm) {
        if (warnNoFsm) a.rt.warn(`[3a/fsm-2d] Could not find FSM: ${get(a, 'fsmName')} (${a})`);
        return;
      }
      const name = get(a, 'variableName');
      const value = get(a, 'setValue');
      if (find) {
        const v = name ? pm.fsm.variables.get(name) : null;
        if (v && v.type === type) v.value = value;
        else a.rt.warn(`[3a/fsm-2d] Could not find variable: ${name} (${a})`);
      } else {
        pm.fsm.setTyped(name, type, value);
      }
    };
    return Object.assign(everyFrame(run), {
      create(a) {
        a._goLastFrame = null;
        a._fsmNameLastFrame = null;
        a._pm = null;
      }
    });
  }
  def('SetFsmBool', setFsmDef('Bool', true, true));
  def('SetFsmFloat', setFsmDef('Float', false, false));
  def('SetFsmInt', setFsmDef('Int', false, true));
  def('SetFsmString', setFsmDef('String', false, true));
  def('SetFsmGameObject', setFsmDef('GameObject', true, false));
  def('SetFsmVector3', setFsmDef('Vector3', false, true));

  // FsmArray.CopyValues / plain assignment (FsmVar.ApplyValueTo).
  function applyValueTo(target, value) {
    if (target.type === 'Array') {
      if (target.value && value && Array.isArray(value.values)) target.value.values = value.values.slice();
      return;
    }
    target.value = value;
  }

  // SetFsmVariable.cs: FindVariable(setValue.Type, name) on the target FSM (own variables, exact type).
  def('SetFsmVariable', Object.assign(everyFrame(a => {
    const name = get(a, 'variableName');
    const raw = a.p.setValue;
    if (!raw || raw.none || !name) return;
    const go = a.owner('gameObject');
    if (isNull(go)) return;
    const fsmName = get(a, 'fsmName');
    if (go !== a.cachedGameObject || fsmName !== a.cachedFsmName) {
      a.targetFsm = gameObjectFsm(go, fsmName);
      if (isNull(a.targetFsm)) return;
      a.cachedGameObject = go;
      a.cachedFsmName = fsmName;
      a.cachedVariableName = '';
    }
    if (name !== a.cachedVariableName) {
      const v = a.targetFsm.fsm.variables.get(name);
      a.targetVariable = v && v.type === raw.type ? v : null;
      a.cachedVariableName = name;
    }
    if (!a.targetVariable) {
      a.rt.warn(`[3a/fsm-2d] Missing Variable: ${name} (${a})`);
      return;
    }
    applyValueTo(a.targetVariable, get(a, 'setValue'));
  }), {
    create(a) {
      a.targetFsm = null;
      a.targetVariable = null;
      a.cachedGameObject = null;
      a.cachedFsmName = null;
      a.cachedVariableName = null;
    }
  }));

  // GetFsmVariable.cs: source = the other FSM's GetVariable(storeValue name) (local, then global), target = this
  // FSM's variable of that name; the FsmVar keeps its last value when the source is missing.
  function getFsmVariableInit(a) {
    const go = a.owner('gameObject');
    const fsmName = get(a, 'fsmName');
    if (isNull(go) || (go === a.cachedGO && a.cachedFsmName === fsmName)) return true;
    const name = a.p.storeValue && a.p.storeValue.var;
    const pm = gameObjectFsm(go, fsmName);
    if (isNull(pm)) return false; // C#: NullReferenceException (sourceFsm.FsmVariables)
    a.sourceFsm = pm.fsm;
    a.sourceVariable = pm.fsm.getVariable(name);
    a.targetVariable = a.fsm.getVariable(name);
    if (!a.targetVariable) return false; // C#: NullReferenceException (targetVariable.VariableType)
    if (name && !a.sourceVariable) a.rt.warn(`[3a/fsm-2d] Missing Variable: ${name} (${a})`);
    a.cachedGO = go;
    a.cachedFsmName = fsmName;
    return true;
  }

  function getFsmVariable(a) {
    if (a.none('storeValue')) return true;
    if (!getFsmVariableInit(a)) return false;
    const t = a.targetVariable;
    if (!t) return true;
    if (a.sourceVariable) a.fsmVarValue = a.sourceFsm.getCast(a.sourceVariable.name, t.type);
    // FsmVar's own serialised value (the type's default) when the source never resolved.
    else if (a.fsmVarValue === undefined) a.fsmVarValue = FSMVAR_DEFAULT[t.type] !== undefined ? FSMVAR_DEFAULT[t.type] : null;
    if (t.type !== 'Array' || a.fsmVarValue) applyValueTo(t, a.fsmVarValue);
    return true;
  }

  def('GetFsmVariable', {
    create(a) {
      a.cachedGO = null;
      a.cachedFsmName = null;
      a.sourceFsm = null;
      a.sourceVariable = null;
      a.targetVariable = null;
      a.fsmVarValue = undefined;
    },
    enter(a) {
      if (!getFsmVariableInit(a)) return;
      if (!getFsmVariable(a)) return;
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      getFsmVariable(a);
    }
  });

  // GetFsmState.cs: the PlayMakerFSM is looked up once (until it is destroyed).
  def('GetFsmState', Object.assign(everyFrame(a => {
    if (isNull(a._fsm)) {
      const comp = a.get('fsmComponent');
      if (!isNull(comp)) a._fsm = comp;
      else {
        const go = a.owner('gameObject');
        if (!isNull(go)) a._fsm = gameObjectFsm(go, get(a, 'fsmName'));
      }
      if (isNull(a._fsm)) {
        put(a, 'storeResult', '');
        return;
      }
    }
    put(a, 'storeResult', a._fsm.fsm.activeStateName);
  }), {
    create(a) {
      a._fsm = null;
    }
  }));

  // FsmStateSwitch.cs
  def('FsmStateSwitch', Object.assign(everyFrame(a => {
    const go = get(a, 'gameObject');
    if (isNull(go)) return;
    if (go !== a.previousGo) {
      a._fsm = gameObjectFsm(go, get(a, 'fsmName'));
      a.previousGo = go;
    }
    if (isNull(a._fsm)) return;
    const name = a._fsm.fsm.activeStateName;
    const cmp = arr(a, 'compareTo');
    const events = a.get('sendEvent') || [];
    for (let i = 0; i < cmp.length; i++) {
      if (name === rd(a, cmp[i])) {
        a.event(events[i]);
        break;
      }
    }
  }), {
    create(a) {
      a.previousGo = null;
      a._fsm = null;
    }
  }));

  // FsmStateTest.cs
  def('FsmStateTest', Object.assign(everyFrame(a => {
    const go = get(a, 'gameObject');
    if (isNull(go)) return;
    if (go !== a.previousGo) {
      a._fsm = gameObjectFsm(go, get(a, 'fsmName'));
      a.previousGo = go;
    }
    if (isNull(a._fsm)) return;
    let value = false;
    if (a._fsm.fsm.activeStateName === get(a, 'stateName')) {
      a.event(get(a, 'trueEvent'));
      value = true;
    } else {
      a.event(get(a, 'falseEvent'));
    }
    put(a, 'storeResult', value);
  }), {
    create(a) {
      a.previousGo = null;
      a._fsm = null;
    }
  }));

  // SetObjectValue.cs
  def('SetObjectValue', everyFrame(a => put(a, 'objectVariable', get(a, 'objectValue'))));

  // ---------------------------------------------------------------- messaging
  // SendMessage.cs
  def('SendMessage', {
    enter(a) {
      sendMessage(a, true);
      a.finish();
    }
  });

  // SendMessageV2.cs (no Enum / Array parameter types; everyFrame)
  def('SendMessageV2', everyFrame(a => sendMessage(a, false)));

  // SendMessageDelay.cs
  def('SendMessageDelay', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      const delay = f32(get(a, 'delay'));
      if (delay <= 0) {
        sendMessage(a, true);
        a.finish();
      } else {
        a.timer = delay;
      }
    },
    update(a) {
      if (a.timer > 0) {
        a.timer -= a.dt;
        return;
      }
      sendMessage(a, true);
      a.finish();
    }
  });

  // CallMethodProper.cs: GetComponent(behaviour) as MonoBehaviour, then `def.methods[methodName](c, ...params)`;
  // the result goes to storeResult unless its type is Unknown. A missing method (DoCache fails) logs once and
  // finishes. (Awake's PreCache only fills the reflection cache.)
  function callMethodProper(a) {
    const behaviour = get(a, 'behaviour');
    const methodName = get(a, 'methodName');
    if (!behaviour || !methodName) {
      a.finish();
      return;
    }
    const go = a.owner('gameObject');
    if (isNull(go)) return;
    const c = go.getComponent(behaviour);
    if (!(c instanceof U.Component) || isNull(c)) {
      a.rt.warn(`[3a/fsm-2d] CallMethodProper: ${go.name} missing behaviour: ${behaviour} (${a})`);
      return;
    }
    const fn = c.def && c.def.methods && c.def.methods[methodName];
    if (!fn) {
      a.rt._missingMethod(go, `${behaviour}.${methodName}`, true);
      a.finish();
      return;
    }
    const value = fn(c, ...(a.get('parameters') || []));
    fsmVarSet(a, 'storeResult', value);
  }

  def('CallMethodProper', {
    enter(a) {
      callMethodProper(a);
      if (!a.p.EveryFrame) a.finish();
    },
    update(a) {
      callMethodProper(a);
    }
  });

  // CallMethod.cs: behaviour is an FsmObject (a component); same dispatch as CallMethodProper.
  function callMethod(a) {
    const c = get(a, 'behaviour');
    if (isNull(c)) {
      a.finish();
      return;
    }
    const methodName = get(a, 'methodName');
    const fn = c instanceof U.Component && c.def && c.def.methods && c.def.methods[methodName];
    if (!fn) {
      a.rt._missingMethod(c.go || a.go, `${c.type}.${methodName}`, true);
      a.finish();
      return;
    }
    const value = fn(c, ...(a.get('parameters') || []));
    if (!a.none('storeResult')) fsmVarSet(a, 'storeResult', value);
  }

  def('CallMethod', {
    enter(a) {
      callMethod(a);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      callMethod(a);
    }
  });

  // CallStaticMethod.cs: `ThreeA.Fsm2D.staticMethods['Class.Method'](...params)`; a missing one logs once and
  // finishes (DoCache failure).
  U.staticMethods = U.staticMethods || {};

  function callStaticMethod(a) {
    const className = get(a, 'className');
    if (!className) {
      a.finish();
      return;
    }
    const key = `${className}.${get(a, 'methodName')}`;
    const fn = U.staticMethods[key];
    if (!fn) {
      warnOnce(a.rt, 'static:' + key, `no static method ${key} (CallStaticMethod ${a})`);
      a.finish();
      return;
    }
    const value = fn(a.rt, ...(a.get('parameters') || []));
    if (!a.none('storeResult')) fsmVarSet(a, 'storeResult', value);
  }

  def('CallStaticMethod', {
    enter(a) {
      callStaticMethod(a);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      callStaticMethod(a);
    }
  });

  // ---------------------------------------------------------------- FsmProperty (GetProperty / SetProperty)
  // decomp/pm FsmProperty.cs + ReflectionUtils.GetMemberInfo: PropertyName is a '.' path of fields / properties
  // from TargetObject. Our object model maps Unity members by name; components expose
  // `def.properties[name] = { get(c), set(c, v) }`, else their serialised `c.fields[name]`. PropertyType comes
  // from ObjectParameter.objectType (the editor stores the member type there).
  const PROPERTY_TYPES = {
    'System.Boolean': 'Bool', 'System.Int32': 'Int', 'System.Single': 'Float', 'System.String': 'String',
    'UnityEngine.Vector2': 'Vector2', 'UnityEngine.Vector3': 'Vector3', 'UnityEngine.Rect': 'Rect',
    'UnityEngine.Quaternion': 'Quaternion', 'UnityEngine.GameObject': 'GameObject', 'UnityEngine.Material': 'Material',
    'UnityEngine.Texture': 'Texture', 'UnityEngine.Color': 'Color'
  };
  const PROPERTY_PARAMS = {
    Bool: 'BoolParameter', Int: 'IntParameter', Float: 'FloatParameter', String: 'StringParameter',
    Vector2: 'Vector2Parameter', Vector3: 'Vector3Parameter', Rect: 'RectParamater', Quaternion: 'QuaternionParameter',
    GameObject: 'GameObjectParameter', Material: 'MaterialParameter', Texture: 'TextureParameter',
    Color: 'ColorParameter', Object: 'ObjectParameter', Array: 'ArrayParameter', Enum: 'EnumParameter'
  };

  function propertyType(tp) {
    const ot = tp.ObjectParameter && tp.ObjectParameter.objectType;
    if (!ot) return null;
    if (PROPERTY_TYPES[ot]) return PROPERTY_TYPES[ot];
    if (ot.endsWith('[]')) return 'Array';
    if (tp.EnumParameter && tp.EnumParameter.enumType === ot) return 'Enum';
    return 'Object';
  }

  const VEC_INDEX = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };

  // One member access: { get(), set(v) } on `obj`, or null when the member is unknown.
  function member(obj, name) {
    if (obj instanceof U.GameObject) {
      switch (name) {
        case 'activeSelf': return { get: () => obj.activeSelf };
        case 'activeInHierarchy': return { get: () => obj.activeInHierarchy };
        case 'layer': return { get: () => obj.layer, set: v => { obj.layer = v; } };
        case 'tag': return { get: () => obj.tag, set: v => { obj.tag = v; } };
        case 'name': return { get: () => obj.name, set: v => { obj.name = v; } };
        case 'transform': return { get: () => obj.transform };
        case 'gameObject': return { get: () => obj };
        default: return null;
      }
    }
    if (obj instanceof U.Transform) {
      switch (name) {
        case 'position': return { get: () => obj.getPosition(), set: v => obj.setPosition(v) };
        case 'localPosition': return { get: () => obj.localPosition, set: v => obj.setLocalPosition(v) };
        case 'rotation': return { get: () => obj.getRotation(), set: v => obj.setRotation(v) };
        case 'localRotation': return { get: () => obj.localRotation, set: v => obj.setLocalRotation(v) };
        case 'eulerAngles': return { get: () => obj.getEulerAngles(), set: v => obj.setEulerAngles(v) };
        case 'localEulerAngles': return { get: () => obj.localEulerAngles, set: v => obj.setLocalEulerAngles(v) };
        case 'localScale': return { get: () => obj.localScale, set: v => obj.setLocalScale(v) };
        case 'lossyScale': return { get: () => obj.lossyScale };
        case 'parent': return { get: () => obj.parent, set: v => obj.setParent(v) };
        case 'childCount': return { get: () => obj.childCount };
        case 'gameObject': return { get: () => obj.go };
        case 'transform': return { get: () => obj };
        case 'name': return { get: () => obj.go.name, set: v => { obj.go.name = v; } };
        case 'tag': return { get: () => obj.go.tag };
        default: return null;
      }
    }
    if (obj instanceof U.Component) {
      const props = obj.def && obj.def.properties;
      if (props && props[name]) {
        const p = props[name];
        return { get: () => p.get(obj), set: p.set ? v => p.set(obj, v) : undefined };
      }
      switch (name) {
        case 'enabled': return { get: () => obj.enabled, set: v => obj.setEnabled(v) };
        case 'gameObject': return { get: () => obj.go };
        case 'transform': return { get: () => obj.go.transform };
        case 'name': return { get: () => obj.go.name, set: v => { obj.go.name = v; } };
        case 'tag': return { get: () => obj.go.tag };
        default: break;
      }
      if (obj.fields && name in obj.fields) return { get: () => obj.fields[name], set: v => { obj.fields[name] = v; } };
      return null;
    }
    if (Array.isArray(obj) && name in VEC_INDEX && VEC_INDEX[name] < obj.length) {
      const i = VEC_INDEX[name];
      return { get: () => obj[i], set: v => { obj[i] = v; } };
    }
    if (obj && typeof obj === 'object') {
      const holder = obj.fields && name in obj.fields ? obj.fields : name in obj ? obj : null;
      if (holder) return { get: () => holder[name], set: v => { holder[name] = v; } };
    }
    return null;
  }

  // ReflectionUtils.GetMemberValue / SetMemberValue over the path (value-type parents are written back:
  // SetBoxedMemberValue).
  function propertyAccess(a, tp) {
    const target = rd(a, tp.TargetObject);
    if (isNull(target)) return null;
    const path = String(tp.PropertyName || '');
    if (!path) return null;
    const parts = path.split('.');
    let obj = target;
    const chain = [];
    for (let i = 0; i < parts.length; i++) {
      const m = obj === null || obj === undefined ? null : member(obj, parts[i]);
      if (!m) {
        warnOnce(a.rt, `property:${tp.TargetTypeName}.${path}`, `unmapped property ${tp.TargetTypeName}.${path} (${a})`);
        return null;
      }
      chain.push(m);
      if (i < parts.length - 1) obj = m.get();
    }
    return {
      get: () => chain[chain.length - 1].get(),
      set: v => {
        const last = chain[chain.length - 1];
        if (chain.length >= 2) {
          const parent = chain[chain.length - 2];
          const boxed = parent.get();
          if (Array.isArray(boxed)) {
            const copy = boxed.slice();
            member(copy, parts[parts.length - 1]).set(v);
            if (parent.set) parent.set(copy);
            return;
          }
        }
        if (last.set) last.set(v);
        else warnOnce(a.rt, `property-set:${tp.TargetTypeName}.${path}`, `read-only property ${tp.TargetTypeName}.${path} (${a})`);
      }
    };
  }

  function propertyParamValue(a, tp, type) {
    const v = rd(a, tp[PROPERTY_PARAMS[type]]);
    if (type === 'Array') return v && Array.isArray(v.values) ? v.values.slice() : [];
    if (Array.isArray(v)) return v.slice();
    return v;
  }

  // FsmProperty.SetValue (FsmProperty.cs:246): the first parameter matching PropertyType that is not None.
  function setProperty(a) {
    const tp = a.p.targetProperty || {};
    const type = propertyType(tp);
    if (!type) return;
    const raw = tp[PROPERTY_PARAMS[type]];
    if (raw && raw.none) return;
    const acc = propertyAccess(a, tp);
    if (!acc) return;
    if (type === 'Object') {
      const v = rd(a, raw);
      acc.set(isNull(v) ? null : v);
      return;
    }
    acc.set(propertyParamValue(a, tp, type));
  }

  // FsmProperty.GetValue (FsmProperty.cs:328)
  function getProperty(a) {
    const tp = a.p.targetProperty || {};
    const type = propertyType(tp);
    if (!type) return;
    const acc = propertyAccess(a, tp);
    if (!acc) return;
    let v = acc.get();
    if (Array.isArray(v)) v = v.slice();
    if (type === 'Array') {
      const cur = rd(a, tp.ArrayParameter);
      if (cur && Array.isArray(cur.values)) cur.values = Array.isArray(v) ? v.slice() : [];
      return;
    }
    wr(a, tp[PROPERTY_PARAMS[type]], v);
  }

  def('GetProperty', everyFrame(getProperty));
  def('SetProperty', everyFrame(setProperty));

  // GetHero.cs (global namespace): HeroController.instance.gameObject. HeroController.SilentInstance
  // (HeroController.cs:1513) caches FindObjectOfType<HeroController>() (an active object's HeroController,
  // kept until destroyed); here per runtime in `rt._heroController`.
  function heroController(rt) {
    if (isNull(rt._heroController)) {
      rt._heroController = null;
      for (const go of rt.objects.values()) {
        if (!go.activeInHierarchy) continue;
        const c = go.getComponent('HeroController');
        if (!isNull(c)) {
          rt._heroController = c;
          break;
        }
      }
    }
    return rt._heroController;
  }

  def('GetHero', {
    enter(a) {
      const hc = heroController(a.rt);
      put(a, 'storeResult', hc ? hc.go : null);
      a.finish();
    }
  });

  // ---------------------------------------------------------------- PlayerData / scene / constants
  // PlayerData lives in `rt.playerData` (boss config values; absent fields read C#'s default). GameManager.instance
  // and the GameManager component the GetPlayerDataFloat / String / SetPlayerDataString actions look up on their
  // target always exist in the game.
  // DEVIATION: VariableExtensions.VariableExists<T, PlayerData>(name) is taken as "name is not empty" (no
  // PlayerData field table); the GameManager component lookup is not done (singleton assumed).
  const PD_DEFAULT = { Bool: false, Int: 0, Float: 0, String: '', Enum: 0, Vector2: [0, 0], Vector3: [0, 0, 0] };

  function pdGet(a, name, type) {
    const v = a.rt.playerData[name];
    if (v !== undefined) return v;
    return PD_DEFAULT[type] !== undefined ? PD_DEFAULT[type] : null;
  }

  function pdSet(a, name, value) {
    a.rt.playerData[name] = value;
  }

  // PlayerDataBoolTest.cs
  def('PlayerDataBoolTest', {
    enter(a) {
      const name = get(a, 'boolName');
      if (name) {
        a.boolCheck = !!pdGet(a, name, 'Bool');
        a.event(a.boolCheck ? get(a, 'isTrue') : get(a, 'isFalse'));
      }
      a.finish();
    }
  });

  // GetPlayerDataBool.cs / GetPlayerDataInt.cs / GetPlayerDataFloat.cs / GetPlayerDataString.cs
  function getPdDef(nameField, type) {
    return {
      enter(a) {
        put(a, 'storeValue', pdGet(a, get(a, nameField), type));
        a.finish();
      }
    };
  }
  def('GetPlayerDataBool', getPdDef('boolName', 'Bool'));
  def('GetPlayerDataInt', getPdDef('intName', 'Int'));
  def('GetPlayerDataFloat', getPdDef('floatName', 'Float'));
  def('GetPlayerDataString', getPdDef('stringName', 'String'));

  // SetPlayerDataBool.cs (empty names skipped)
  def('SetPlayerDataBool', {
    enter(a) {
      const name = get(a, 'boolName');
      if (name) pdSet(a, name, !!get(a, 'value'));
      a.finish();
    }
  });

  // SetPlayerDataInt.cs / SetPlayerDataString.cs
  def('SetPlayerDataInt', {
    enter(a) {
      pdSet(a, get(a, 'intName'), int(get(a, 'value')));
      a.finish();
    }
  });

  def('SetPlayerDataString', {
    enter(a) {
      pdSet(a, get(a, 'stringName'), get(a, 'value'));
      a.finish();
    }
  });

  // SetPlayerDataFloat.cs (VariableExists)
  def('SetPlayerDataFloat', {
    enter(a) {
      const name = get(a, 'floatName');
      if (name) pdSet(a, name, f32(get(a, 'value')));
      else a.rt.warn(`[3a/fsm-2d] PlayerData float ${name} does not exist. (FSM: ${a.fsm.name}, State: ${a.state.name})`);
      a.finish();
    }
  });

  // SetPlayerDataVariable.cs
  def('SetPlayerDataVariable', {
    enter(a) {
      if (!a.none('VariableName') && !a.none('SetValue')) pdSet(a, get(a, 'VariableName'), get(a, 'SetValue'));
      a.finish();
    }
  });

  // GetPlayerDataVariable.cs
  def('GetPlayerDataVariable', {
    enter(a) {
      if (!a.none('VariableName') && !a.none('StoreValue')) {
        const t = a.p.StoreValue && a.p.StoreValue.type;
        fsmVarSet(a, 'StoreValue', pdGet(a, get(a, 'VariableName'), t));
      }
      a.finish();
    }
  });

  // PlayerDataVariableTest.cs: `variable != null && variable.Equals(ExpectedValue.GetValue())`.
  function csEquals(x, y) {
    if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => v === y[i]);
    return x === y;
  }

  def('PlayerDataVariableTest', {
    enter(a) {
      if (!a.none('VariableName') && !a.none('ExpectedValue')) {
        const t = a.p.ExpectedValue && a.p.ExpectedValue.type;
        const v = pdGet(a, get(a, 'VariableName'), t);
        a.event(v !== null && v !== undefined && csEquals(v, get(a, 'ExpectedValue')) ? get(a, 'IsExpectedEvent') : get(a, 'IsNotExpectedEvent'));
      }
      a.finish();
    }
  });

  // PersistentBoolItem (decomp/acs PersistentBoolItem.cs, PersistentItem.cs): ItemData.Value = the
  // SetValueOverride value, else the save's value (SceneData.PersistentBools, loaded at Start: here
  // `rt.playerData[<ItemData.ID or object name>]`), else the serialised itemData.Value.
  function persistentBoolValue(c) {
    if (c.persistentValue !== undefined) return c.persistentValue;
    const data = c.fields.itemData || {};
    const id = data.ID || c.go.name;
    const saved = c.rt.playerData[id];
    if (saved !== undefined) return !!saved;
    return !!data.Value;
  }

  // GetPersistentBool.cs (a missing PersistentBoolItem throws in C#: no Finish)
  def('GetPersistentBool', {
    enter(a) {
      const go = a.owner('target');
      if (!isNull(go)) {
        const c = go.getComponent('PersistentBoolItem');
        if (isNull(c)) return;
        put(a, 'storeValue', persistentBoolValue(c));
      }
      a.finish();
    }
  });

  // SetPersistentBool.cs: PersistentItem.SetValueOverride
  def('SetPersistentBool', {
    enter(a) {
      const go = a.owner('Target');
      const c = isNull(go) ? null : go.getComponent('PersistentBoolItem');
      if (!isNull(c)) c.persistentValue = !!get(a, 'SetValue');
      a.finish();
    }
  });

  // CheckSceneName.cs (Assembly-CSharp global namespace): GameManager's scene name = the main scene.
  def('CheckSceneName', {
    enter(a) {
      const scenes = a.rt.data.scenes;
      const current = scenes && scenes[0] ? scenes[0].name : '';
      a.event(get(a, 'sceneName') === current ? get(a, 'equalEvent') : get(a, 'notEqualEvent'));
      a.finish();
    }
  });

  // Constants.cs `const` fields (FieldCache.GetValue<T>: GetRawConstantValue when the field type is T, else
  // default(T)); generated from decomp/acs/Constants.cs (187 bool / int / float / string constants).
  const CONSTANTS = {
    GAME_VERSION: ['String', '1.0.30000'], SILK_PARTS_COUNT: ['Int', 3], BIND_SILK_COST: ['Int', 9],
    BIND_SILK_COST_WITCH: ['Int', 9], MAX_SILK: ['Int', 18], SPOOL_PIECES_PER_SILK: ['Int', 2],
    MAX_SILK_SPOOLS: ['Int', 18], SILK_SKILL_COST: ['Int', 4], SILK_SKILL_COST_FLEACHARM: ['Int', 3],
    STARTING_HEALTH: ['Int', 5], MAX_HEALTH: ['Int', 10], HEART_PIECES_PER_HEALTH: ['Int', 4],
    MAX_HEART_PIECES: ['Int', 20], BLUE_HEALTH_MID: ['Int', 5], BLUE_HEALTH_FINAL: ['Int', 7],
    MAX_BLUE_HEALTH: ['Int', 9], MAX_SILK_REGEN: ['Int', 3], MAP_MARKER_COUNT: ['Int', 9],
    FLEA_FESTIVAL_CHAMP_JUGGLE: ['Int', 30], FLEA_FESTIVAL_SETH_JUGGLE: ['Int', 55],
    FLEA_FESTIVAL_CHAMP_DODGE: ['Int', 65], FLEA_FESTIVAL_SETH_DODGE: ['Int', 90],
    FLEA_FESTIVAL_CHAMP_BOUNCE: ['Int', 42], FLEA_FESTIVAL_SETH_BOUNCE: ['Int', 68],
    CORAL_SPEAR_SPAWN_TIME: ['Float', 2], MAGGOT_CHARM_MAX_HITS: ['Int', 3], DEFAULT_TIMESCALE: ['Float', 1],
    PAUSED_TIMESCALE: ['Float', 0], FRAME_WAIT: ['Float', 0.165], TIME_SCALE_CHANGE_RATE: ['Float', 1E-05],
    SCENE_TRANSITION_WAIT: ['Float', 0.34], SCENE_TRANSITION_FADE: ['Float', 0.25],
    HERO_DEFAULT_GRAVITY: ['Float', 0.79], HERO_UNDERWATER_GRAVITY: ['Float', 0.225], RAYCAST_EXTENTS: ['Float', 0.16],
    MIN_WALL_HEIGHT: ['Float', 0.2], INPUT_LOWER_SNAP_V: ['Float', 0.5], INPUT_LOWER_SNAP_H: ['Float', 0.3],
    INPUT_UPPER_SNAP: ['Float', 0.9], INPUT_DEADZONE_L: ['Float', 0.15], INPUT_DEADZONE_U: ['Float', 0.95],
    CAM_Z_DEFAULT: ['Float', -38.1], CAM_BOUND_X: ['Float', 14.6], CAM_BOUND_Y: ['Float', 8.3],
    CAM_HOR_OFFSET_AMOUNT: ['Float', 1], CAM_FALL_VELOCITY: ['Float', -20], CAM_FALL_OFFSET: ['Float', -4],
    CAM_LOOK_OFFSET: ['Float', 6], CAM_START_LOCKED_TIMER: ['Float', 0.65], CAM_HAZARD_RESPAWN_FROZEN: ['Float', 0.5],
    CAM_MENU_X: ['Float', 14.6], CAM_MENU_Y: ['Float', 8.5], CAM_CIN_X: ['Float', 14.6], CAM_CIN_Y: ['Float', 8.5],
    CAM_CUT_X: ['Float', 14.6], CAM_CUT_Y: ['Float', 8.5], CAM_STAG_PRE_FADEOUT: ['Float', 0.6],
    CAM_FADE_TIME_START_FADE: ['Float', 2.3], CAM_DEFAULT_BLUR_DEPTH: ['Float', 6.62],
    CAM_DEFAULT_SATURATION: ['Float', 0.7], CAM_DEFAULT_INTENSITY: ['Float', 0.7], MIN_VIEW_DEPTH: ['Float', 10],
    MAX_VIEW_DEPTH: ['Float', 1000], CAM_OVERLAP: ['Float', 1E-05], CAM_ORTHOSIZE: ['Float', 8.710664],
    CAM_CANVAS_MOVE_WAIT: ['Float', 0.5], CINEMATIC_SKIP_FADE_TIME: ['Float', 0.3],
    CAM_GAME_ASPECT_REF: ['Float', 1.7777778], CAM_GAME_ASPECT_WIDE: ['Float', 2.3916667],
    CAM_GAME_ASPECT_TALL: ['Float', 1.6], CAM_SHAKE_ENEMYKILL: ['String', 'EnemyKillShake'],
    SCENE_POSITION_LIMIT: ['Float', 60], MENU_SCENE: ['String', 'Menu_Title'], FIRST_LEVEL_NAME: ['String', 'Tut_01'],
    FIRST_LEVEL_RESPAWN_POINT: ['String', 'Death Respawn Marker Init'], STARTING_SCENE: ['String', 'Opening_Sequence'],
    INTRO_PROLOGUE: ['String', 'Intro_Cutscene_Prologue'], OPENING_CUTSCENE: ['String', 'Intro_Cutscene'],
    STAG_CINEMATIC: ['String', 'Cinematic_Stag_travel'], PERMADEATH_LEVEL: ['String', 'PermaDeath'],
    PERMADEATH_UNLOCK: ['String', 'PermaDeath_Unlock'], MRMUSHROOM_CINEMATIC: ['String', 'Cinematic_MrMushroom'],
    ENDING_A_CINEMATIC: ['String', 'Cinematic_Ending_A'], ENDING_B_CINEMATIC: ['String', 'Cinematic_Ending_B'],
    ENDING_C_CINEMATIC: ['String', 'Cinematic_Ending_C'], ENDING_D_CINEMATIC: ['String', 'Cinematic_Ending_D'],
    ENDING_E_CINEMATIC: ['String', 'Cinematic_Ending_E'], END_CREDITS: ['String', 'End_Credits'],
    END_CREDITS_SCROLL: ['String', 'End_Credits_Scroll'], MENU_CREDITS: ['String', 'Menu_Credits'],
    TITLE_SCREEN_LEVEL: ['String', 'Title_Screens'], TUTORIAL_LEVEL: ['String', 'Tutorial_01'],
    BOSS_DOOR_CUTSCENE: ['String', 'Cutscene_Boss_Door'], GAME_COMPLETION_SCREEN: ['String', 'End_Game_Completion'],
    BOSSRUSH_END_SCENE: ['String', 'GG_End_Sequence'], GG_ENTRANCE_SCENE: ['String', 'GG_Entrance_Cutscene'],
    GG_DOOR_ENTRANCE_SCENE: ['String', 'GG_Boss_Door_Entrance'], GG_RETURN_SCENE: ['String', 'GG_Waterways'],
    DUST_MAZE_ENTRANCE_SCENE: ['String', 'Dust_Maze_09_entrance'], SAVE_ICON_START_EVENT: ['String', 'GAME SAVING'],
    SAVE_ICON_END_EVENT: ['String', 'GAME SAVED'], HERO_Z: ['Float', 0.004], HAZARD_DEATH_WAIT: ['Float', 0],
    RESPAWN_FADEOUT_WAIT: ['Float', 0.65], HAZ_RESPAWN_FADEIN_WAIT: ['Float', 0.1], SCENE_ENTER_WAIT: ['Float', 0.33],
    QUICKENING_PITCH_OFFSET: ['Float', 0.05], MID_SHARD_VALUE: ['Int', 5], CAMERA_MARGIN_X: ['Float', 15],
    CAMERA_MARGIN_Y: ['Float', 9], CUTSCENE_PROMPT_TIMEOUT: ['Float', 3],
    CUTSCENE_PROMPT_SKIP_COOLDOWN: ['Float', 0.3], SAVE_FLEUR_PAUSE: ['Float', 0.1],
    AREA_TITLE_UI_MSG_Y: ['Float', -4], RECORD_PERMADEATH_MODE: ['String', 'RecPermadeathMode'],
    RECORD_BOSSRUSH_MODE: ['String', 'RecBossRushMode'], DEFAULT_BACKERCREDITS: ['Int', 0],
    DEFAULT_NATIVEPOPUPS: ['Int', 0], MM_AUDIO_MASTER_VOL: ['Float', 10], MM_AUDIO_MUSIC_VOL: ['Float', 10],
    MM_AUDIO_SOUND_VOL: ['Float', 10], MM_VIDEO_RESX: ['Int', 1920], MM_VIDEO_RESY: ['Int', 1080],
    MM_VIDEO_FULLSCREEN: ['Int', 2], MM_VIDEO_VSYNC: ['Int', 1], DEFAULT_TARGET_FRAME_RATE: ['Int', 60],
    DEFAULT_DISPLAY: ['Int', 0], DEFAULT_VIDEO_PARTICLES: ['Int', 1], DEFAULT_VIDEO_DITHERING: ['Int', 1],
    DEFAULT_VIDEO_NOISE: ['Bool', false], MM_OS_MAINCAM: ['Float', 1], MM_OS_HUDCAM: ['Float', 8.710664],
    MM_OS_DEFAULT: ['Float', 0], DEFAULT_BRIGHTNESS: ['Float', 20], GSKEY_GAME_LANGUAGE: ['String', 'GameLang'],
    GSKEY_GAME_BACKERS: ['String', 'GameBackers'], GSKEY_GAME_POPUPS: ['String', 'GameNativePopups'],
    GSKEY_RUMBLE_SETTING: ['String', 'RumbleSetting'], GSKEY_CAMSHAKE_SETTING: ['String', 'CameraShakeSetting'],
    GSKEY_HUDSCALE_SETTING: ['String', 'HudScaleSetting'], GSKEY_VIDEO_RESX: ['String', 'VidResX'],
    GSKEY_VIDEO_RESY: ['String', 'VidResY'], GSKEY_VIDEO_REFRESH: ['String', 'VidResRefresh'],
    GSKEY_VIDEO_FULLSCREEN: ['String', 'VidFullscreen'], GSKEY_VIDEO_VSYNC: ['String', 'VidVSync'],
    GSKEY_VIDEO_DISPLAY: ['String', 'VidDisplay'], GSKEY_VIDEO_FRAME_CAP: ['String', 'VidTFR'],
    GSKEY_VIDEO_PARTICLES: ['String', 'VidParticles'], GSKEY_VIDEO_SHADER_QUALITY: ['String', 'ShaderQuality'],
    GSKEY_VIDEO_DITHERING: ['String', 'VidDithering'], GSKEY_VIDEO_NOISE: ['String', 'VidNoise'],
    GSKEY_OS_VALUE: ['String', 'VidOSValue'], GSKEY_OS_SET: ['String', 'VidOSSet'],
    GSKEY_BRIGHT_VALUE: ['String', 'VidBrightValue'], GSKEY_BRIGHT_SET: ['String', 'VidBrightSet'],
    GSKEY_AUDIO_MASTER: ['String', 'MasterVolume'], GSKEY_AUDIO_MUSIC: ['String', 'MusicVolume'],
    GSKEY_AUDIO_SOUND: ['String', 'SoundVolume'], GSKEY_AUDIO_PLAYERVOICE: ['String', 'PlayerVoiceEnabled'],
    GSKEY_KEY_JUMP: ['String', 'KeyJump'], GSKEY_KEY_ATTACK: ['String', 'KeyAttack'],
    GSKEY_KEY_DASH: ['String', 'KeyDash'], GSKEY_KEY_CAST: ['String', 'KeyCast'],
    GSKEY_KEY_SUPERDASH: ['String', 'KeySupDash'], GSKEY_KEY_DREAMNAIL: ['String', 'KeyDreamnail'],
    GSKEY_KEY_QUICKMAP: ['String', 'KeyQuickMap'], GSKEY_KEY_QUICKCAST: ['String', 'KeyQuickCast'],
    GSKEY_KEY_TAUNT: ['String', 'KeyTaunt'], GSKEY_KEY_INVENTORY: ['String', 'KeyInventory'],
    GSKEY_KEY_INVENTORY_MAP: ['String', 'KeyInventoryMap'],
    GSKEY_KEY_INVENTORY_JOURNAL: ['String', 'KeyInventoryJournal'],
    GSKEY_KEY_INVENTORY_TOOLS: ['String', 'KeyInventoryTools'],
    GSKEY_KEY_INVENTORY_QUESTS: ['String', 'KeyInventoryQuests'], GSKEY_KEY_UP: ['String', 'KeyUp'],
    GSKEY_KEY_DOWN: ['String', 'KeyDown'], GSKEY_KEY_LEFT: ['String', 'KeyLeft'],
    GSKEY_KEY_RIGHT: ['String', 'KeyRight'], GSKEY_CONTROLLER_PREFIX: ['String', 'Controller'],
    GSKEY_LANG_SET: ['String', 'GameLangSet'], GSKEY_INPUT_NATIVE: ['String', 'NativeInput'],
    GSKEY_INPUT_XINPUT: ['String', 'XInput'], GSKEY_INPUT_MFI: ['String', 'AppleMFi'],
    COMM_ARG_RESETALL: ['String', '-resetall'], COMM_ARG_RESETRES: ['String', '-resetres'],
    COMM_ARG_ALLOWLANG: ['String', '-forcelang'], COMM_ARG_DEBUGKEYS: ['String', '-allowdebug'],
    COMM_ARG_NATIVEINPUT: ['String', '-nativeinput']
  };
  const CONST_DEFAULT = { Bool: false, Int: 0, Float: 0, String: null };

  // GetConstantsValue.cs (global namespace)
  def('GetConstantsValue', {
    enter(a) {
      const t = a.p.storeValue && a.p.storeValue.type;
      if (!a.none('variableName') && !a.none('storeValue') && t in CONST_DEFAULT) {
        const c = CONSTANTS[get(a, 'variableName')];
        fsmVarSet(a, 'storeValue', c && c[0] === t ? c[1] : CONST_DEFAULT[t]);
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- EventRegister
  // EventRegister.cs: a static registry `_eventRegister` (event hash -> registers in subscription order); here
  // per runtime, `rt.eventRegister: Map<event name, EventRegister component[]>`. Subscribed in Awake (when
  // didAwake), removed in OnDestroy only (disabled / inactive registers still receive).
  function eventKey(name) {
    return typeof name === 'string' && /\S/.test(name) ? name : null; // GetEventHashCode: whitespace -> 0
  }

  function subscribe(c) {
    if (!c._awoken) return;
    const key = c.subscribedKey;
    if (key === null) return;
    const reg = c.rt.eventRegister;
    let list = reg.get(key);
    if (!list) reg.set(key, (list = []));
    list.push(c);
  }

  function unsubscribe(c) {
    const key = c.subscribedKey;
    if (key === null) return;
    const reg = c.rt.eventRegister;
    const list = reg.get(key);
    if (!list) return;
    const i = list.indexOf(c);
    if (i < 0) return;
    list.splice(i, 1);
    if (list.length <= 0) reg.delete(key);
  }

  // Extensions.SendEventRecursive(Fsm) (decomp/acs Extensions.cs:664): true when the event changed state / action.
  function fsmSendEventRecursive(fsm, name) {
    if (!fsm.started) return false;
    for (const sub of fsm.subFsms) if (sub.active && fsmSendEventRecursive(sub, name)) return true;
    const prevName = fsm.activeStateName;
    const s = fsm.activeState;
    const idx = s ? s.activeActionIndex : -1;
    const loops = s ? s.loopCount : -1;
    fsm.event(name);
    const s2 = fsm.activeState;
    if (s2) {
      if (s2.loopCount !== loops) return true;
      if (s2.activeActionIndex !== idx) return true;
    }
    return fsm.activeStateName !== prevName;
  }

  function sendEventRecursive(pm, name) {
    return isNull(pm) ? false : fsmSendEventRecursive(pm.fsm, name);
  }

  // EventRegister.ReceiveEvent (EventRegister.cs:149)
  function receiveEvent(c) {
    if (!c.subscribedEvent) return;
    let name = c.subscribedEvent;
    if (c.aliasEventMode === 1 && c.aliasEvent) name = c.aliasEvent;
    const pm = c.targetFsm;
    if (!isNull(pm)) {
      const wasEnabled = pm.enabled;
      if (!wasEnabled && c.enableFsmBeforeSend) pm.setEnabled(true);
      const handled = sendEventRecursive(pm, name);
      if (c.enableFsmBeforeSend && !wasEnabled && !handled) pm.setEnabled(false);
      if (c.setFsmBool) {
        const v = pm.fsm.variables.get(c.setFsmBool);
        if (v && v.type === 'Bool') v.value = c.setFsmBoolValue;
        else c.rt._error(`EventRegister ${c.go.path}: no Bool ${c.setFsmBool} on ${pm.fsm} (C#: NullReferenceException)`);
      }
    } else {
      for (const f of c.go.getComponents('PlayMakerFSM')) sendEventRecursive(f, name);
    }
    for (const fn of c.receivedEvent.slice()) fn(c); // EventBase.ReceivedEvent
  }

  // EventRegister.SwitchEvent (EventRegister.cs:188); the GameManager audit hook is scene bookkeeping.
  function switchEvent(c, name) {
    unsubscribe(c);
    c.subscribedEvent = name;
    c.subscribedKey = eventKey(name);
    subscribe(c);
  }

  U.component('EventRegister', {
    extends: ['EventBase', 'DebugDrawColliderRuntimeAdder', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.subscribedEvent = typeof f.subscribedEvent === 'string' ? f.subscribedEvent : null;
      c.targetFsm = c.rt.ref(f.targetFsm, c.go);
      c.setFsmBool = f.setFsmBool || '';
      c.setFsmBoolValue = !!f.setFsmBoolValue;
      c.enableFsmBeforeSend = !!f.enableFsmBeforeSend;
      c.aliasEventMode = f.aliasEventMode | 0;
      c.aliasEvent = f.aliasEvent || '';
      c.subscribedKey = null;
      c.receivedEvent = [];
    },
    awake(c) {
      c.subscribedKey = eventKey(c.subscribedEvent);
      subscribe(c);
    },
    onDestroy(c) {
      unsubscribe(c);
    },
    methods: {
      ReceiveEvent(c) {
        receiveEvent(c);
      },
      SwitchEvent(c, name) {
        switchEvent(c, name);
      }
    }
  });

  U.EventRegister = {
    // EventRegister.SendEvent(string, GameObject) (EventRegister.cs:219)
    // DEVIATION: iterates a snapshot; C# enumerates the live List (a register added / removed by a receiver
    // throws InvalidOperationException there and stops the remaining sends).
    sendEvent(rt, eventName, excludeGameObject = null) {
      const list = rt.eventRegister.get(eventName);
      if (!list) return;
      const exclude = live(excludeGameObject);
      for (const c of list.slice()) {
        if (exclude && c.go === exclude) continue;
        receiveEvent(c);
      }
    },
    // EventRegister.GetRegisterGuaranteed (EventRegister.cs:274)
    getRegisterGuaranteed(rt, go, eventName) {
      for (const c of go.getComponents('EventRegister')) if (c.subscribedEvent === eventName) return c;
      const c = go.addComponent('EventRegister', {});
      switchEvent(c, eventName);
      return c;
    },
    // EventRegister.RemoveRegister (EventRegister.cs:289)
    removeRegister(rt, go, eventName) {
      for (const c of go.getComponents('EventRegister')) if (c.subscribedEvent === eventName) rt.destroy(c);
    }
  };

  // SendEventToRegister.cs
  def('SendEventToRegister', {
    enter(a) {
      U.EventRegister.sendEvent(a.rt, get(a, 'eventName'));
      a.finish();
    }
  });

  // SendEventToRegisterV2.cs (the Awake name hash is the literal's name: same lookup)
  def('SendEventToRegisterV2', {
    enter(a) {
      U.EventRegister.sendEvent(a.rt, get(a, 'EventName'), a.owner('ExcludeTarget'));
      a.finish();
    }
  });

  // SendEventToRegisterDelay.cs: counts down in OnUpdate (a zero delay sends on the first update).
  def('SendEventToRegisterDelay', {
    enter(a) {
      a.timer = f32(get(a, 'delay'));
    },
    update(a) {
      if (a.timer > 0) {
        a.timer -= a.dt;
        return;
      }
      U.EventRegister.sendEvent(a.rt, get(a, 'EventName'), a.owner('ExcludeTarget'));
      a.finish();
    }
  });

  // AddEventRegister.cs
  def('AddEventRegister', {
    enter(a) {
      const name = get(a, 'eventName');
      if (name) {
        const go = a.owner('target');
        if (!isNull(go)) U.EventRegister.getRegisterGuaranteed(a.rt, go, name);
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- SkillGetMsg / SpawnSkillGetMsg
  // SkillGetMsg.cs + UIMsgBase.cs (DoMsg coroutine). The Animator's controller states are not in the export:
  // the clip data below is the AnimatorController 'Ancestral_Art_Get_UI' (prompts_assets_all.bundle, dumped by
  // .scratch/unity-runtime/FsmCore/ActionsCore/skill_prompt.py): state -> clip length (speed 1, no loop) and its
  // AnimationEvents. It has no 'Fade Up' state, so DoMsg's Fade Up branch (UIMsgBase.cs:56) never runs.
  const UI_MSG_ANIMATORS = {
    Ancestral_Art_Get_UI: {
      Show: { length: 3.4000000953674316, events: [[0.1666666716337204, 'ReportBackgroundFadedOut']] },
      Hide: { length: 4.699999809265137, events: [[1.4666666984558105, 'SmallShake']] },
      'Hide NoEquip': { length: 1.0, events: [] }
    }
  };

  function msgAnimPlay(c, state) {
    const st = c.animStates && c.animStates[state];
    if (!st) return;
    c.anim = { state, clip: st, time: 0 };
  }

  // DoMsg (UIMsgBase.cs:43) as a generator: `null` = yield return null, `{ wait }` = WaitForSeconds.
  // DEVIATION (game-meta, no effect on the fight graph): SetIsInMsg, VibrationManager.FadeVibration, the
  // StopConfirmSound one-shot, HeroController input blockers and GameCameras HUDOut / HUDIn are not modelled;
  // ScreenFaderUtils' colour test only matters for the absent Fade Up state.
  function* doMsg(c, item, afterMsg) {
    // Setup (SkillGetMsg.cs:57): sprites / texts; wasEquipped = the skill sits in the current crest's slots.
    // [INFERENCE] AutoEquipTool (the preceding action in Phantom's UI Msg state) equips a Skill into the crest's
    // Neutral skill slot, so the shown message hides with 'Hide' (rt.playerData.SkillGetMsgWasEquipped overrides).
    const eq = c.rt.playerData.SkillGetMsgWasEquipped;
    c.wasEquipped = eq === undefined ? true : !!eq;
    if (!isNull(c.stop)) c.stop.setActive(false);
    if (c.animStates) {
      msgAnimPlay(c, 'Show');
      yield null;
      yield { wait: c.anim ? c.anim.clip.length : 0 };
    }
    if (!isNull(c.stop)) c.stop.setActive(true);
    // InputHandler.WasSkipButtonPressed: `rt.hooks.uiSkipPressed()` when installed, else pressed at once.
    let wasPressed = false;
    while (!wasPressed) {
      wasPressed = c.rt.hooks.uiSkipPressed ? !!c.rt.hooks.uiSkipPressed(c) : true;
      yield null;
    }
    if (!isNull(c.stop)) c.stop.setActive(false);
    if (c.animStates) {
      msgAnimPlay(c, c.wasEquipped ? 'Hide' : 'Hide NoEquip');
      yield null;
      yield { wait: c.anim ? c.anim.clip.length : 0 };
    }
    if (afterMsg) afterMsg();
    c.go.setActive(false);
  }

  function coStep(c) {
    const co = c.co;
    const r = co.gen.next();
    if (r.done) {
      if (c.co === co) c.co = null;
      return;
    }
    co.frame = c.rt.time.frameCount;
    co.until = r.value && r.value.wait !== undefined ? c.rt.time.time + r.value.wait : null;
  }

  // Coroutines resume after every Update (order: last); the Animator evaluates before LateUpdate: here in
  // lateUpdate, advancing by deltaTime from the Play frame on ([INFERENCE] Animator.Play's first evaluation),
  // firing the clip's AnimationEvents (SendMessage to the Animator's GameObject) as its time passes them.
  U.component('SkillGetMsg', {
    extends: ['UIMsgBase', 'UIMsgProxy', 'MonoBehaviour', 'Behaviour'],
    order: 32000,
    create(c) {
      const animator = c.rt.ref(c.fields.animator, c.go);
      c.animator = animator instanceof U.Component ? animator : null;
      c.stop = c.rt.ref(c.fields.stop, c.go);
      const ctrl = c.animator ? c.rt.ref(c.animator.fields.controller, c.go) : null;
      c.animStates = ctrl ? UI_MSG_ANIMATORS[ctrl.name] || null : null;
      if (c.animator && !c.animStates) c.rt.warn(`[3a/fsm-2d] SkillGetMsg ${c.go.path}: no clip data for animator controller ${ctrl && ctrl.name}`);
      c.anim = null;
      c.co = null;
      c.wasEquipped = false;
    },
    update(c) {
      const co = c.co;
      if (!co || co.frame === c.rt.time.frameCount) return;
      if (co.until !== null && c.rt.time.time < co.until) return;
      coStep(c);
    },
    lateUpdate(c, dt) {
      const an = c.anim;
      if (!an || !c.animator || !c.animator.enabled) return;
      const prev = an.time;
      an.time = Math.min(an.time + dt, an.clip.length);
      for (const [t, fn] of an.clip.events) if (t > prev && t <= an.time) c.animator.go.sendMessage(fn, null);
    },
    onDisable(c) {
      c.co = null; // StopAllCoroutines on deactivation
    },
    methods: {
      // SkillGetMsg.ReportBackgroundFadedOut (AnimationEvent of the Show clip)
      ReportBackgroundFadedOut(c) {
        U.EventRegister.sendEvent(c.rt, 'SKILL GET MSG FADED OUT');
      }
    }
  });

  // SkillGetMsg.Spawn (SkillGetMsg.cs:91) + UIMsgBase.Spawn (UIMsgBase.cs:32).
  function skillGetMsgSpawn(rt, prefab, skill, afterMsg) {
    rt.playerData.ToolPaneHasNew = true;
    if (isNull(prefab)) return null;
    const inst = rt.instantiate(prefab.go);
    const msg = inst ? inst.getComponent('SkillGetMsg') : null;
    if (isNull(msg)) return null;
    const after = () => {
      if (afterMsg) afterMsg();
      U.EventRegister.sendEvent(rt, 'SKILL GET MSG ENDED');
    };
    if (msg.go.activeInHierarchy) {
      // StartCoroutine runs DoMsg up to its first yield at once.
      msg.co = { gen: doMsg(msg, skill, after), frame: -1, until: null };
      coStep(msg);
    }
    const p = msg.go.transform.localPosition;
    msg.go.transform.setLocalPosition([0, 0, p[2]]);
    return msg;
  }

  // SpawnSkillGetMsg.cs: Finish is the message's afterMsg callback.
  def('SpawnSkillGetMsg', {
    enter(a) {
      const prefabGo = get(a, 'MsgPrefab');
      if (isNull(prefabGo)) return; // C#: NullReferenceException (MsgPrefab.Value.GetComponent)
      skillGetMsgSpawn(a.rt, prefabGo.getComponent('SkillGetMsg'), get(a, 'Skill'), () => a.finish());
    }
  });
})();
