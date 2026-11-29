// ============================================================================
// 3a/fsm-2d runtime: the PlayMaker actions that drive Unity / TeamCherry components (tk2d, Rigidbody2D, colliders,
// raycasts, renderers, HealthManager / DamageHero / Recoil, audio, music, particles, camera, title, hero queries).
// Each is a port of decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs (or decomp/acs/<Type>.cs); the comments name
// the source where the port is not line for line. Platform services through rt.api / rt.hooks (boss.js).
// API and coverage: local://unity-runtime-api.md §8.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;
  const P = UR.physics;

  function action(type, def) {
    def.owner = 'UnityComponents';
    UR.action(type, def);
  }
  const rbOf = go => (go ? go.getComponent('Rigidbody2D') : null);
  const isOwnerParam = raw => raw === null || raw === undefined || raw === 'Owner' || (raw && raw.owner === true);
  const fixedOn = a => { a.fsm.handleFixedUpdate = true; };
  const DEG = Math.PI / 180;

  // ---------------------------------------------------------------- tk2d
  const animOf = go => (go ? go.getComponent('tk2dSpriteAnimator') : null);

  action('Tk2dPlayAnimation', {
    enter(a) {
      const anim = animOf(a.owner('gameObject'));
      const name = a.get('clipName');
      if (anim && name && String(name).trim()) anim.play(anim.getClipByName(name));
      a.finish();
    }
  });

  // Tk2dPlayAnimationWithEvents: Play, then (=) the animator's trigger / complete delegates; a missing clip with an
  // event sends both events at once; OnUpdate: another clip took over -> both events.
  action('Tk2dPlayAnimationWithEvents', {
    enter(a) {
      a.hasExpected = false;
      a.anim = animOf(a.owner('gameObject'));
      const anim = a.anim;
      if (!anim) return;
      a.expected = anim.getClipByName(a.get('clipName'));
      anim.play(a.expected);
      a.hasExpected = !!a.expected;
      const trig = a.p.animationTriggerEvent;
      const done = a.p.animationCompleteEvent;
      let flag = false;
      if (trig) {
        a.onTrig = () => a.event(trig);
        anim.animationEventTriggered = a.onTrig;
        flag = true;
      }
      if (done) {
        a.onDone = () => a.event(done);
        anim.animationCompleted = a.onDone;
        flag = true;
      }
      if (!a.hasExpected && flag) {
        a.event(trig);
        a.event(done);
      }
      if (!flag || !a.hasExpected) a.finish();
    },
    update(a) {
      if (a.hasExpected && a.expected !== a.anim.currentClip) {
        a.event(a.p.animationTriggerEvent);
        a.event(a.p.animationCompleteEvent);
        a.finish();
      }
    },
    exit(a) {
      const anim = a.anim;
      if (!anim) return;
      if (a.onTrig && anim.animationEventTriggered === a.onTrig) anim.animationEventTriggered = null;
      if (a.onDone && anim.animationCompleted === a.onDone) anim.animationCompleted = null;
    }
  });

  // Tk2dWatchAnimationEvents: the delegates; OnUpdate sends the complete event once the animator stopped playing.
  action('Tk2dWatchAnimationEvents', {
    enter(a) {
      a.anim = animOf(a.owner('gameObject'));
      const anim = a.anim;
      if (!anim) return;
      if (a.p.animationTriggerEvent) {
        a.onTrig = () => a.event(a.p.animationTriggerEvent);
        anim.animationEventTriggered = a.onTrig;
      }
      if (a.p.animationCompleteEvent) {
        a.onDone = () => a.event(a.p.animationCompleteEvent);
        anim.animationCompleted = a.onDone;
      }
    },
    update(a) {
      if (a.anim && !a.anim.playing) {
        a.event(a.p.animationCompleteEvent);
        a.finish();
      }
    },
    exit(a) {
      const anim = a.anim;
      if (!anim) return;
      if (a.onTrig && anim.animationEventTriggered === a.onTrig) anim.animationEventTriggered = null;
      if (a.onDone && anim.animationCompleted === a.onDone) anim.animationCompleted = null;
    }
  });

  action('Tk2dPlayFrame', {
    enter(a) {
      const anim = animOf(a.owner('gameObject'));
      if (anim) anim.playFromFrame(a.get('frame') || 0);
      a.finish();
    }
  });

  action('Tk2dPlayAnimationDelay', {
    enter(a) {
      a.timer = 0;
      a.anim = animOf(a.owner('gameObject'));
    },
    update(a) {
      if (a.timer < a.get('delay')) {
        a.timer += a.dt;
        return;
      }
      if (a.anim) a.anim.play(a.get('clipName'));
      a.finish();
    }
  });

  // ---------------------------------------------------------------- Rigidbody2D
  // SetVelocity2d: Awake HandleFixedUpdate; OnEnter + OnFixedUpdate (everyFrame).
  action('SetVelocity2d', {
    awake: fixedOn,
    enter(a) {
      setVelocity2d(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      setVelocity2d(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function setVelocity2d(a) {
    const rb = rbOf(a.owner('gameObject'));
    if (!rb) return;
    const v = a.none('vector') ? rb.velocity.slice() : a.get('vector').slice(0, 2);
    if (!a.none('x')) v[0] = a.get('x');
    if (!a.none('y')) v[1] = a.get('y');
    rb.velocity = v;
  }

  // SetVelocityByScale: OnEnter + OnUpdate.
  action('SetVelocityByScale', {
    enter(a) {
      byScale(a);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      byScale(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function byScale(a) {
    const go = a.owner('gameObject');
    const rb = rbOf(go);
    if (!rb) return;
    const v = rb.velocity.slice();
    const speed = a.get('speed');
    v[0] = go.transform.localScale[0] > 0 ? speed : -speed;
    if (!a.none('ySpeed')) v[1] = a.get('ySpeed');
    rb.velocity = v;
  }

  action('SetVelocityAsAngle', {
    awake: fixedOn,
    preprocess: fixedOn,
    enter(a) {
      a.rb = rbOf(a.owner('gameObject'));
      asAngle(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      asAngle(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function asAngle(a) {
    if (!a.rb) return;
    const s = a.get('speed');
    const ang = a.get('angle') * DEG;
    a.rb.velocity = [s * Math.cos(ang), s * Math.sin(ang)];
  }

  // DecelerateXY / DecelerateV2: multiply towards 0 each fixed step (never finish).
  function decel(v, k) {
    if (v < 0) {
      v *= k;
      if (v > 0) v = 0;
    } else if (v > 0) {
      v *= k;
      if (v < 0) v = 0;
    }
    return v;
  }
  action('DecelerateXY', {
    awake: fixedOn,
    preprocess: fixedOn,
    enter(a) {
      a.rb = rbOf(a.owner('gameObject'));
      decelXY(a);
    },
    fixedUpdate: decelXY,
    exit(a) {
      if (!a.p.brakeOnExit || !a.rb) return;
      if (!a.none('decelerationX')) a.rb.velocity = [0, a.rb.velocity[1]];
      if (!a.none('decelerationY')) a.rb.velocity = [a.rb.velocity[0], 0];
    }
  });
  function decelXY(a) {
    if (!a.rb) return;
    const v = a.rb.velocity.slice();
    if (!a.none('decelerationX')) {
      v[0] = decel(v[0], a.get('decelerationX'));
      if (v[0] < 0.001 && v[0] > -0.001) v[0] = 0;
    }
    if (!a.none('decelerationY')) {
      v[1] = decel(v[1], a.get('decelerationY'));
      if (v[1] < 0.001 && v[1] > -0.001) v[1] = 0;
    }
    a.rb.velocity = v;
  }
  action('DecelerateV2', {
    awake: fixedOn,
    preprocess: fixedOn,
    enter(a) {
      a.rb = rbOf(a.owner('gameObject'));
      decelV2(a);
    },
    fixedUpdate: decelV2,
    exit(a) {
      if (a.p.brakeOnExit && a.rb) a.rb.velocity = [0, 0];
    }
  });
  function decelV2(a) {
    if (!a.rb) return;
    const k = a.get('deceleration');
    a.rb.velocity = [decel(a.rb.velocity[0], k), decel(a.rb.velocity[1], k)];
  }

  action('SetGravity2dScale', {
    enter(a) {
      const rb = rbOf(a.owner('gameObject'));
      if (rb) rb.gravityScale = a.get('gravityScale');
      a.finish();
    }
  });
  action('GetGravity2dScale', {
    enter(a) {
      const rb = rbOf(a.owner('gameObject'));
      if (rb) a.set('storeGravity', rb.gravityScale);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      const rb = rbOf(a.owner('gameObject'));
      if (rb) a.set('storeGravity', rb.gravityScale);
    }
  });
  action('SetIsKinematic2d', {
    enter(a) {
      const rb = rbOf(a.owner('gameObject'));
      if (rb) rb.isKinematic = !!a.get('isKinematic');
      a.finish();
    }
  });
  action('GetVelocity2d', {
    preprocess: fixedOn,
    enter(a) {
      getVel(a);
      if (!a.p.everyFrame) a.finish();
    },
    update(a) {
      getVel(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      getVel(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function getVel(a) {
    const go = a.owner('gameObject');
    const rb = rbOf(go);
    if (!rb) return;
    let v = rb.velocity.slice();
    if (a.p.space === 1) {
      const m = go.transform.worldMatrix();
      const inv = UR.math.mat4Invert(m);
      v = [inv[0] * v[0] + inv[4] * v[1], inv[1] * v[0] + inv[5] * v[1]];
    }
    a.set('vector', v);
    a.set('x', v[0]);
    a.set('y', v[1]);
  }

  // AddForce2d (forceMode 0 Force: integrated over the step; 1 Impulse: immediate velocity change / mass).
  action('AddForce2d', {
    preprocess: fixedOn,
    enter(a) {
      addForce(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate: addForce
  });
  function addForce(a) {
    const rb = rbOf(a.owner('gameObject'));
    if (!rb) return;
    const f = a.none('vector') ? [a.get('x') || 0, a.get('y') || 0] : a.get('vector').slice(0, 2);
    if (!a.none('vector3')) {
      const v3 = a.get('vector3');
      f[0] = v3[0];
      f[1] = v3[1];
    }
    if (!a.none('x')) f[0] = a.get('x');
    if (!a.none('y')) f[1] = a.get('y');
    if (a.p.forceMode === 1) {
      rb.velocity = [rb.velocity[0] + f[0] / rb.mass, rb.velocity[1] + f[1] / rb.mass];
    } else {
      rb.force[0] += f[0];
      rb.force[1] += f[1];
    }
  }

  action('AccelerateToXByScale', {
    awake: fixedOn,
    enter(a) {
      a.rb = rbOf(a.owner('gameObject'));
      a.vel = a.rb ? a.rb.velocity.slice() : [0, 0];
      accelX(a);
    },
    fixedUpdate: accelX
  });
  function accelX(a) {
    if (!a.rb) return;
    const go = a.owner('gameObject');
    a.vel = a.rb.velocity.slice();
    const target = go.transform.localScale[0] > 0 ? a.get('targetSpeed') : -a.get('targetSpeed');
    const k = a.get('accelerationFactor');
    if (a.vel[0] > target) {
      a.vel[0] -= k;
      if (a.vel[0] < target) a.vel[0] = target;
    }
    if (a.vel[0] < target) {
      a.vel[0] += k;
      if (a.vel[0] > target) a.vel[0] = target;
    }
    a.rb.velocity = a.vel.slice();
  }

  action('ClampSpeed', {
    enter(a) {
      clampSpeed(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: clampSpeed
  });
  function clampSpeed(a) {
    const rb = rbOf(a.owner('gameObject'));
    if (!rb) return;
    let [x, y] = rb.velocity;
    const m = Math.hypot(x, y);
    const norm = s => (m > 1e-5 ? [x / m * s, y / m * s] : [0, 0]);
    if (!a.none('speedMin') && m < a.get('speedMin')) [x, y] = norm(a.get('speedMin'));
    const m2 = Math.hypot(x, y);
    if (!a.none('speedMax') && m2 > a.get('speedMax')) [x, y] = m2 > 1e-5 ? [x / m2 * a.get('speedMax'), y / m2 * a.get('speedMax')] : [0, 0];
    rb.velocity = [x, y];
  }

  action('SetAngularVelocity2d', {
    awake: fixedOn,
    preprocess: fixedOn,
    enter(a) {
      a.rb = rbOf(a.owner('gameObject'));
      if (a.rb && !a.none('angularVelocity')) a.rb.angularVelocity = a.get('angularVelocity');
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      if (a.rb && !a.none('angularVelocity')) a.rb.angularVelocity = a.get('angularVelocity');
      if (!a.p.everyFrame) a.finish();
    }
  });

  // FaceAngle: local euler z = velocity angle + offset (offsetIfMirrored when localScale.x <= 0).
  action('FaceAngle', {
    enter(a) {
      a.target = a.owner('gameObject');
      a.rb = rbOf(a.target);
      faceAngle(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: faceAngle
  });
  function faceAngle(a) {
    if (!a.rb) return;
    const v = a.rb.velocity;
    const off = !a.none('angleOffsetIfMirrored') && !(a.target.transform.localScale[0] > 0) ? a.get('angleOffsetIfMirrored') : a.get('angleOffset');
    const z = Math.atan2(v[1], v[0]) / DEG + off;
    const other = a.none('otherGameObject') ? null : a.get('otherGameObject');
    (other || a.target).transform.setLocalEulerAngles([0, 0, z]);
  }

  // FlingObjectsFromGlobalPool: spawn N at the point, random origin jitter, velocity at a random angle / speed.
  action('FlingObjectsFromGlobalPool', {
    enter(a) {
      const tpl = a.get('gameObject');
      if (tpl) {
        const sp = a.get('spawnPoint');
        let pos = [0, 0, 0];
        if (sp) {
          pos = sp.transform.getPosition().slice();
          if (!a.none('position')) pos = pos.map((x, i) => x + a.get('position')[i]);
        } else if (!a.none('position')) pos = a.get('position').slice();
        const n = a.rt.rangeInt(a.get('spawnMin'), a.get('spawnMax') + 1);
        for (let i = 1; i <= n; i++) {
          const go = a.rt.pool.spawn(tpl, null, pos, UR.Q_ID);
          if (!go) continue;
          const p = go.transform.getPosition().slice();
          let adjusted = false;
          if (a.has('originVariationX') && !a.none('originVariationX')) {
            p[0] += a.rt.range(-a.get('originVariationX'), a.get('originVariationX'));
            adjusted = true;
          }
          if (a.has('originVariationY') && !a.none('originVariationY')) {
            p[1] += a.rt.range(-a.get('originVariationY'), a.get('originVariationY'));
            adjusted = true;
          }
          if (adjusted) go.transform.setPosition(p);
          const rb = rbOf(go);
          const s = a.rt.range(a.get('speedMin'), a.get('speedMax'));
          const ang = a.rt.range(a.get('angleMin'), a.get('angleMax')) * DEG;
          if (rb) rb.velocity = [s * Math.cos(ang), s * Math.sin(ang)];
          if (!a.none('FSM')) {
            const f = go.fsm(a.get('FSM'));
            if (f) f.event(a.get('FSMEvent'));
          }
        }
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- collisions / triggers / raycasts
  // CheckCollisionSide (CustomPlayMakerCollisionStay2D + FixedUpdate): rays 0.08 u out of the collider bounds' edges
  // against Terrain (+ Ignore Raycast... 33554688 = layers 8, 25) once per fixed cycle.
  const RAY = 0.08;
  function sideRays(a, col, mask, opts) {
    const world = P.worldOf(a.rt);
    const b = col.bounds();
    const [x0, y0] = b.min;
    const [x1, y1] = b.max;
    const [cx, cy] = b.center;
    const rb = a.body;
    const v = rb ? rb.velocity : [0, 0];
    const hits = (origins, dir) => origins.some((o) => {
      const h = world.raycast(o, dir, RAY, mask);
      return h && (!a.get('ignoreTriggers') || !h.collider.isTrigger);
    });
    const res = {};
    if (a.checkUp && (!rb || v[1] >= -0.001)) res.top = hits([[x0, y1], [cx, y1], [x1, y1]], [0, 1]);
    if (a.checkRight && (!rb || v[0] >= -0.001)) res.right = hits([[x1, y1], [x1, cy], [x1, y0]], [1, 0]);
    if (a.checkDown && (!rb || v[1] <= 0.001)) res.bottom = hits([[x1, y0], [cx, y0], [x0, y0]], [0, -1]);
    if (a.checkLeft && (!rb || v[0] <= 0.001)) res.left = hits([[x0, y0], [x0, cy], [x0, y1]], [-1, 0]);
    return res;
  }
  function sideSetup(a) {
    a.checkUp = !a.none('topHit') || !!a.p.topHitEvent;
    a.checkRight = !a.none('rightHit') || !!a.p.rightHitEvent;
    a.checkDown = !a.none('bottomHit') || !!a.p.bottomHitEvent;
    a.checkLeft = !a.none('leftHit') || !!a.p.leftHitEvent;
  }
  const anySide = a => !!(a.get('topHit') || a.get('bottomHit') || a.get('rightHit') || a.get('leftHit'));

  action('CheckCollisionSide', {
    awake(a) {
      a.fsm.handleFixedUpdate = true;
      a.fsm.handleCollisionExit2D = true;
    },
    preprocess(a) {
      a.fsm.handleFixedUpdate = true;
      a.fsm.handleCollisionExit2D = true;
    },
    enter(a) {
      a.stay = info => {
        if (a.fsm.finished) return;
        if (!a.p.otherLayer) {
          if ((1 << info.gameObject.layer) & a.mask) touch(a, a.mask);
        } else touch(a, 1 << a.p.otherLayerNumber);
      };
      P.proxyAdd(a.fsm.go, 'onCollisionStay2D', a.stay);
      const go = a.owner('collidingObject');
      if (!go) {
        a.col = null;
        a.body = null;
        a.finish();
        return;
      }
      a.mask = a.get('ignoreTriggers') && go.layer === 9 ? 33562880 : 33554688;
      a.col = go.getComponent('Collider2D');
      a.body = rbOf(go);
      sideSetup(a);
      a.cycle = -1;
      if (anySide(a)) touch(a, a.p.otherLayer ? 1 << a.p.otherLayerNumber : a.mask);
    },
    exit(a) {
      if (a.stay) P.proxyRemove(a.fsm.go, 'onCollisionStay2D', a.stay);
      a.stay = null;
    },
    fixedUpdate(a) {
      if (anySide(a)) touch(a, a.p.otherLayer ? 1 << a.p.otherLayerNumber : a.mask);
    },
    collisionExit2D(a) {
      a.set('topHit', false);
      a.set('rightHit', false);
      a.set('bottomHit', false);
      a.set('leftHit', false);
    }
  });
  function touch(a, mask) {
    const world = P.worldOf(a.rt);
    if (a.cycle === world.fixedCycle || !a.col) return;
    a.cycle = world.fixedCycle;
    const r = sideRays(a, a.col, mask);
    const report = (side, field, ev) => {
      if (!(side in r)) return;
      a.set(field, r[side]);
      if (r[side]) a.event(a.p[ev]);
    };
    report('top', 'topHit', 'topHitEvent');
    report('right', 'rightHit', 'rightHitEvent');
    report('bottom', 'bottomHit', 'bottomHitEvent');
    report('left', 'leftHit', 'leftHitEvent');
  }

  // CheckCollisionSideEnter: on OnCollisionEnter2D with Terrain (layer 8), rays on the owner's collider; all four
  // bools cleared first; RecordTrigger blocks a second check in the same fixed cycle.
  action('CheckCollisionSideEnter', {
    preprocess(a) {
      a.fsm.handleCollisionEnter2D = true;
    },
    enter(a) {
      a.col = a.fsm.go.getComponent('Collider2D');
      a.body = rbOf(a.fsm.go);
      sideSetup(a);
      a.cycle = -1;
      if (anySide(a)) enterTouch(a, a.p.otherLayer ? a.p.otherLayerNumber : 8);
    },
    collisionEnter2D(a, info) {
      if (!a.p.otherLayer) {
        if (info.gameObject.layer === 8) enterTouch(a, 8);
      } else enterTouch(a, a.p.otherLayerNumber);
    }
  });
  function enterTouch(a, layer) {
    const world = P.worldOf(a.rt);
    if (a.cycle === world.fixedCycle || !a.col) return;
    const mask = 1 << layer;
    for (const f of ['topHit', 'rightHit', 'bottomHit', 'leftHit']) a.set(f, false);
    const r = sideRays(a, a.col, mask);
    for (const [side, field, ev] of [['top', 'topHit', 'topHitEvent'], ['right', 'rightHit', 'rightHitEvent'], ['bottom', 'bottomHit', 'bottomHitEvent'], ['left', 'leftHit', 'leftHitEvent']]) {
      if (r[side]) {
        a.cycle = world.fixedCycle;
        a.set(field, true);
        a.event(a.p[ev]);
      }
    }
  }

  const tagMatches = (tag, go) => !tag || go.compareTag(tag);
  const COLLISION_HOOK = ['onCollisionEnter2D', 'onCollisionStay2D', 'onCollisionExit2D'];
  const TRIGGER_HOOK = ['onTriggerEnter2D', 'onTriggerStay2D', 'onTriggerExit2D'];

  // Collision2dEventLayer: PlayMakerUnity2DProxy delegate on the owner; tag (collider's object) and layer (the
  // Collision2D gameObject's) filters; stores collider object, force, contact point / normal.
  action('Collision2dEventLayer', {
    enter(a) {
      a.hook = COLLISION_HOOK[a.p.collision || 0];
      a.fn = (info) => {
        const tag = a.none('collideTag') ? '' : a.get('collideTag');
        if (!(info.collider.go.tag === tag || a.none('collideTag') || !tag)) return;
        if (!(a.none('collideLayer') || info.gameObject.layer === a.get('collideLayer'))) return;
        a.set('storeCollider', info.gameObject);
        a.set('storeForce', Math.hypot(info.relativeVelocity[0], info.relativeVelocity[1]));
        if (info.contacts && info.contacts.length) {
          a.set('contactPoint', [info.contacts[0].point[0], info.contacts[0].point[1], 0]);
          a.set('contactNormal', [info.contacts[0].normal[0], info.contacts[0].normal[1], 0]);
        }
        a.event(a.p.sendEvent);
      };
      P.proxyAdd(a.fsm.go, a.hook, a.fn);
    },
    exit(a) {
      if (a.fn) P.proxyRemove(a.fsm.go, a.hook, a.fn);
      a.fn = null;
    }
  });

  // Collision2dEvent: the owner through the FSM's collision handlers (stay through the custom stay sender); another
  // object through its proxy.
  action('Collision2dEvent', {
    preprocess(a) {
      if (isOwnerParam(a.p.gameObject)) {
        const t = a.p.collision || 0;
        if (t === 0) a.fsm.handleCollisionEnter2D = true;
        if (t === 2) a.fsm.handleCollisionExit2D = true;
      }
    },
    enter(a) {
      a.fire = (kind, info) => {
        if ((a.p.collision || 0) !== kind) return;
        if (!tagMatches(a.get('collideTag'), info.collider.go)) return;
        a.set('storeCollider', info.gameObject);
        a.set('storeForce', Math.hypot(info.relativeVelocity[0], info.relativeVelocity[1]));
        a.event(a.p.sendEvent);
      };
      const owner = isOwnerParam(a.p.gameObject);
      a.target = owner ? a.fsm.go : a.owner('gameObject');
      a.delegate = null;
      if (owner) {
        a.delegate = info => a.fire(1, info);
        P.proxyAdd(a.target, 'onCollisionStay2D', a.delegate);
      } else if (a.target) {
        const kind = a.p.collision || 0;
        a.delegate = info => a.fire(kind, info);
        a.hook = COLLISION_HOOK[kind];
        P.proxyAdd(a.target, a.hook, a.delegate);
      }
    },
    exit(a) {
      if (!a.delegate || !a.target) return;
      P.proxyRemove(a.target, isOwnerParam(a.p.gameObject) ? 'onCollisionStay2D' : a.hook, a.delegate);
      a.delegate = null;
    },
    collisionEnter2D(a, info) { if (isOwnerParam(a.p.gameObject)) a.fire(0, info); },
    collisionExit2D(a, info) { if (isOwnerParam(a.p.gameObject)) a.fire(2, info); }
  });

  action('Trigger2dEventLayer', {
    enter(a) {
      a.hook = TRIGGER_HOOK[a.p.trigger || 0];
      a.fn = (other) => {
        const tag = a.none('collideTag') ? '' : a.get('collideTag');
        if (!(other.go.tag === tag || a.none('collideTag') || !tag)) return;
        if (!(other.go.layer === a.get('collideLayer') || a.none('collideLayer'))) return;
        a.set('storeCollider', other.go);
        a.event(a.p.sendEvent);
      };
      P.proxyAdd(a.fsm.go, a.hook, a.fn);
    },
    exit(a) {
      if (a.fn) P.proxyRemove(a.fsm.go, a.hook, a.fn);
      a.fn = null;
    }
  });

  action('Trigger2dEvent', {
    preprocess(a) {
      if (isOwnerParam(a.p.gameObject)) {
        const k = ['handleTriggerEnter2D', 'handleTriggerStay2D', 'handleTriggerExit2D'][a.p.trigger || 0];
        a.fsm[k] = true;
      }
    },
    enter(a) {
      a.fire = (kind, other) => {
        if ((a.p.trigger || 0) !== kind || !tagMatches(a.get('collideTag'), other.go)) return;
        a.set('storeCollider', other.go);
        a.event(a.p.sendEvent);
      };
      if (!isOwnerParam(a.p.gameObject)) {
        a.target = a.owner('gameObject');
        const kind = a.p.trigger || 0;
        a.delegate = other => a.fire(kind, other);
        if (a.target) P.proxyAdd(a.target, TRIGGER_HOOK[kind], a.delegate);
      }
    },
    exit(a) {
      if (a.delegate && a.target) P.proxyRemove(a.target, TRIGGER_HOOK[a.p.trigger || 0], a.delegate);
      a.delegate = null;
    },
    triggerEnter2D(a, other) { if (isOwnerParam(a.p.gameObject)) a.fire(0, other); },
    triggerStay2D(a, other) { if (isOwnerParam(a.p.gameObject)) a.fire(1, other); },
    triggerExit2D(a, other) { if (isOwnerParam(a.p.gameObject)) a.fire(2, other); }
  });

  // RayCast2dV2: from the object (+ fromPosition), direction in Self space through TransformDirection, layer mask
  // (invertMask), ignoreTriggers, repeatInterval frames.
  action('RayCast2dV2', {
    enter(a) {
      const go = a.owner('fromGameObject');
      a.trans = go ? go.transform : null;
      raycast2d(a);
      if (a.get('repeatInterval') === 0) a.finish();
    },
    update(a) {
      a.repeat--;
      if (a.repeat === 0) raycast2d(a);
    }
  });
  function raycast2d(a) {
    a.repeat = a.get('repeatInterval');
    const dist = a.get('distance');
    if (dist === 0) return;
    const from = a.none('fromPosition') ? [0, 0] : a.get('fromPosition').slice(0, 2);
    if (a.trans) {
      const p = a.trans.getPosition();
      from[0] += p[0];
      from[1] += p[1];
    }
    const maxD = dist > 0 ? dist : Infinity;
    const d = a.none('direction') ? [0, 0] : a.get('direction');
    let dir;
    if (a.trans && (a.p.space ?? 1) === 1) {
      const v = a.trans.transformDirection([d[0], d[1], 0]);
      dir = [v[0], v[1]];
    } else {
      const l = Math.hypot(d[0], d[1]) || 1;
      dir = [d[0] / l, d[1] / l];
    }
    const layers = (a.p.layerMask || []).map(x => a.fsm.value(x));
    const mask = P.layerMask(layers, a.get('invertMask'));
    const opts = { noTriggers: !!a.get('ignoreTriggers') };
    if (!a.none('minDepth')) opts.minDepth = a.get('minDepth');
    if (!a.none('maxDepth')) opts.maxDepth = a.get('maxDepth');
    const hit = P.worldOf(a.rt).raycast(from, dir, maxD, mask, opts);
    a.set('storeDidHit', !!hit);
    if (hit) {
      a.set('storeHitObject', hit.collider.go);
      a.set('storeHitPoint', hit.point);
      a.set('storeHitNormal', hit.normal);
      a.set('storeHitDistance', hit.fraction);
      a.set('storeDistance', hit.distance);
      a.event(a.p.hitEvent);
    } else a.event(a.p.noHitEvent);
  }

  action('SetCollider', {
    enter(a) {
      const go = a.owner('gameObject');
      if (go) for (const c of go.getComponents('Collider2D')) c.setEnabled(!!a.get('active'));
      a.finish();
    },
    exit(a) {
      if (!a.p.resetOnExit) return;
      const go = a.owner('gameObject');
      if (go) for (const c of go.getComponents('Collider2D')) c.setEnabled(!a.get('active'));
    }
  });
  action('SetPolygonCollider', {
    enter(a) {
      const go = a.owner('gameObject');
      const pc = go && go.getComponent('PolygonCollider2D');
      if (pc) pc.setEnabled(!!a.get('active'));
      a.finish();
    },
    exit(a) {
      if (!a.p.resetOnExit) return;
      const go = a.owner('gameObject');
      const pc = go && go.getComponent('PolygonCollider2D');
      if (pc) pc.setEnabled(!a.get('active'));
    }
  });

  // ---------------------------------------------------------------- renderers
  action('SetMeshRenderer', {
    enter(a) {
      const go = a.owner('gameObject');
      const r = go && go.getComponent('MeshRenderer');
      if (r) r.setEnabled(!!a.get('active'));
      a.finish();
    }
  });
  action('SetSpriteRenderer', {
    enter(a) {
      const go = a.owner('gameObject');
      const r = go && go.getComponent('SpriteRenderer');
      if (r) r.setEnabled(!!a.get('active'));
      a.finish();
    }
  });

  // ---------------------------------------------------------------- HealthManager / DamageHero / Recoil
  const hmOf = go => (go ? go.getComponent('HealthManager') : null);
  function setInvincible(a) {
    const hm = hmOf(a.owner('target'));
    if (!hm) return;
    if (!a.none('Invincible')) hm.invincible = !!a.get('Invincible');
    if (!a.none('InvincibleFromDirection')) hm.invincibleFromDirection = a.get('InvincibleFromDirection');
  }
  function resetInvincible(a) {
    if (!a.p.resetOnStateExit) return;
    const hm = hmOf(a.owner('target'));
    if (!hm) return;
    if (!a.none('Invincible')) hm.invincible = !a.get('Invincible');
    if (!a.none('InvincibleFromDirection')) hm.invincibleFromDirection = 0;
  }
  action('SetInvincible', {
    enter(a) {
      setInvincible(a);
      a.finish();
    },
    exit: resetInvincible
  });
  action('SetInvincibleDelay', {
    enter(a) { a.timer = 0; },
    update(a) {
      if (a.timer < a.get('Delay')) {
        a.timer += a.dt;
        return;
      }
      setInvincible(a);
      a.finish();
    },
    exit: resetInvincible
  });
  action('GetHP', {
    enter(a) {
      a.set('storeValue', 0);
      const hm = hmOf(a.owner('target'));
      if (hm) a.set('storeValue', hm.hp);
      a.finish();
    }
  });
  action('SetHP', {
    enter(a) {
      const hm = hmOf(a.owner('target'));
      if (hm && !a.none('hp')) {
        hm.hp = a.get('hp');
        if (hm.hp > 0) hm.isDead = false;
      }
      a.finish();
    }
  });
  action('AddHP', {
    enter(a) {
      const hm = hmOf(a.owner('target'));
      if (hm) hm.hp = Math.min(hm.hp + (a.get('hpAdd') || 0), a.none('hpMax') ? Infinity : a.get('hpMax'));
      a.finish();
    }
  });
  action('CompareHPBool', {
    enter(a) {
      const go = a.get('enemy');
      a.hm = hmOf(go);
      a.hp = 0;
      cmpHpBool(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: cmpHpBool
  });
  function cmpHpBool(a) {
    if (a.hm) a.hp = a.hm.hp;
    const c = a.get('compareTo');
    a.set('equalBool', a.hp === c);
    a.set('lessThanBool', a.hp < c);
    a.set('greaterThanBool', a.hp > c);
  }
  action('CompareHP', {
    enter(a) {
      a.hm = hmOf(a.get('enemy'));
      a.hp = 0;
      cmpHp(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: cmpHp
  });
  function cmpHp(a) {
    if (a.hm) a.hp = a.hm.hp;
    const c = a.get('integer2');
    if (a.hp === c) a.event(a.p.equal);
    else if (a.hp < c) a.event(a.p.lessThan);
    else if (a.hp > c) a.event(a.p.greaterThan);
  }
  action('SetSpecialDeath', {
    enter(a) {
      const hm = hmOf(a.owner('target'));
      if (hm && !a.none('hasSpecialDeath')) hm.hasSpecialDeath = !!a.get('hasSpecialDeath');
      a.finish();
    }
  });
  action('PreventInvincibleEffect', {
    enter(a) {
      const hm = hmOf(a.owner('target'));
      if (hm) hm.preventInvincibleEffect = !!a.get('preventEffect');
      a.finish();
    }
  });
  // InstaDeath: Die(direction, Generic, overrideSpecialDeath) or the death effects alone.
  action('InstaDeath', {
    enter(a) {
      const go = a.owner('target');
      if (go) {
        const hm = hmOf(go);
        if (hm) {
          if (!hm.isDead) {
            const dir = a.none('direction') ? [0, 90, 180, 270][hm.directionOfLastAttack] : a.get('direction');
            hm.die(dir, 'Generic', false, true); // overrideSpecialDeath: no ZERO HP / FATAL DAMAGE (InstaDeath.cs:29)
          }
        } else {
          const de = go.getComponent('EnemyDeathEffects');
          if (de) de.receiveDeathEvent(90, 'Generic', false);
        }
      }
      a.finish();
    }
  });
  // EnemyDeathEffectsRegular.SimulateDeath (nested action, EnemyDeathEffectsRegular.cs): the attack direction from
  // HealthManager.GetAttackDirection (DirectionUtils.GetAngle; no HealthManager: null), EmitCorpse(direction, 1,
  // Generic) only for a recyclable corpse, EmitEffects, RecordKillForJournal (game meta), Finish.
  action('EnemyDeathEffectsRegular+SimulateDeath', {
    enter(a) {
      const go = a.owner('target');
      const de = go && go.getComponent('EnemyDeathEffectsRegular');
      if (de) {
        const hm = hmOf(go);
        const dir = hm ? [0, 90, 180, 270][hm.directionOfLastAttack] : null;
        de.emitEffects(de.isCorpseRecyclable ? de.emitCorpse(dir, 1, 'Generic') : null);
      }
      a.finish();
    }
  });
  action('SetDamageHero', {
    enter(a) {
      const go = a.owner('Target');
      const dh = go && go.getComponent('DamageHero');
      if (dh) dh.setEnabled(!!a.get('Enabled'));
      a.finish();
    }
  });
  action('SetDamageHeroAmount', {
    enter(a) {
      const go = a.owner('target');
      const dh = go && go.getComponent('DamageHero');
      if (dh && !a.none('damageDealt')) dh.damageDealt = a.get('damageDealt');
      a.finish();
    }
  });
  // DamageHeroDirectly: HeroController.TakeDamage from the damager's side (hooks.damageHeroDirectly).
  action('DamageHeroDirectly', {
    enter(a) {
      const go = a.owner('damager');
      if (go && a.rt.hooks.damageHeroDirectly) {
        a.rt.hooks.damageHeroDirectly(go, a.get('damageAmount'), a.p.spikeHazard ? 'SPIKES' : a.p.sinkHazard ? 'SINK' : 'ENEMY');
      }
      a.finish();
    }
  });
  action('SetRecoilSpeed', {
    enter(a) {
      const go = isOwnerParam(a.p.target) ? a.fsm.go : a.owner('target');
      const r = go && go.getComponent('Recoil');
      if (r) r.recoilSpeedBase = a.get('newRecoilSpeed');
      a.finish();
    }
  });
  action('SetRecoilBlocked', {
    enter(a) {
      const go = a.owner('Target');
      const r = go && go.getComponent('Recoil');
      if (r) {
        if (!a.none('IsUpBlocked')) r.isUpBlocked = !!a.get('IsUpBlocked');
        if (!a.none('IsDownBlocked')) r.isDownBlocked = !!a.get('IsDownBlocked');
        if (!a.none('IsLeftBlocked')) r.isLeftBlocked = !!a.get('IsLeftBlocked');
        if (!a.none('IsRightBlocked')) r.isRightBlocked = !!a.get('IsRightBlocked');
      }
      a.finish();
    }
  });
  action('SetHitEffectOrigin', {
    enter(a) {
      const go = a.owner('target') || a.owner('gameObject');
      const he = go && go.getComponent('EnemyHitEffectsRegular');
      if (he && a.has('effectOrigin')) he.effectOrigin = U.v3(a.get('effectOrigin'));
      a.finish();
    }
  });

  // ReceivedDamage (ReceivedDamageBase): a handler on the target's ReceivedDamageProxy (its hits: hooks.receivedDamage
  // dispatch from the factory's hit routing).
  action('ReceivedDamage', {
    enter(a) {
      const go = a.owner('Target');
      a.target = go;
      if (!go) return;
      const list = go._receivedDamage || (go._receivedDamage = []);
      a.handler = hit => respondToHit(a, hit);
      list.push(a.handler);
    },
    exit(a) {
      const list = a.target && a.target._receivedDamage;
      if (list && a.handler) {
        const i = list.indexOf(a.handler);
        if (i >= 0) list.splice(i, 1);
      }
    }
  });
  function respondToHit(a, hit) {
    if (a.get('firstHitOnly') && hit.isFirstHit === false) return false;
    const tag = a.none('collideTag') ? '' : a.get('collideTag');
    if (tag && hit.sourceTag !== tag) return false;
    const t = hit.attackType;
    if ((a.get('ignoreHunterWeapon') && t === 'Hunter') || (a.get('ignoreTraps') && t === 'Trap') || (a.get('ignoreLava') && t === 'Lava') ||
      (a.get('ignoreNail') && t === 'Nail') || (a.get('ignoreSpikes') && t === 'Spikes')) return false;
    if (!(hit.damage > 0)) return false;
    a.set('storeGameObject', hit.sourceGo || null);
    a.set('storeDamageDealt', hit.damage);
    a.set('storeDirection', hit.direction);
    a.set('storeMagnitudeMultiplier', hit.magnitude ?? 1);
    if (t === 'Spell' || t === 'Heavy') a.event(a.p.sendEventHeavy);
    else if (t === 'Spikes') a.event(a.p.sendEventSpikes);
    else if (t === 'Lava') a.event(a.p.sendEventLava);
    if (t === 'Lightning') a.event(a.p.sendEventLightning);
    a.event(a.p.sendEvent);
    return true;
  }

  // ---------------------------------------------------------------- audio
  const sourceOf = go => (go ? go.getComponent('AudioSource') : null);

  // PlayAudioEvent / PlayAudioEventRandom: an AudioEvent(Random) played one-shot at the spawn point.
  action('PlayAudioEvent', {
    enter(a) {
      U.playAudioEvent(a.rt, { Clip: a.get('audioClip'), PitchMin: a.get('pitchMin'), PitchMax: a.get('pitchMax'), Volume: a.get('volume') });
      a.finish();
    }
  });
  action('PlayAudioEventRandom', {
    enter(a) {
      const arr = a.get('audioClips');
      const clips = arr ? (arr.values || arr).filter(Boolean) : [];
      U.playAudioEvent(a.rt, { Clips: clips, PitchMin: a.get('pitchMin'), PitchMax: a.get('pitchMax'), Volume: a.get('volume') });
      a.finish();
    }
  });

  // RandomAudioClipTable (RandomAudioClipTable.cs): CanPlay (cooldown, per-type priority), SelectClip (total
  // probability, no repeat, fair multiplier: Probability.GetRandomItemByProbability(Fair)), pitch / volume ranges,
  // ReportPlayed (cooldowns, the type's last played source stopped).
  function tableState(rt, key) {
    const m = rt._clipTables || (rt._clipTables = new Map());
    let s = m.get(key);
    if (!s) m.set(key, (s = { previousClip: null, current: null, nextPlayTime: 0 }));
    return s;
  }
  function weightedPick(rt, probs, conditions) {
    const pairs = [];
    probs.forEach((p, i) => { if (!conditions || conditions[i]) pairs.push({ p, i }); });
    if (!pairs.length) return -1;
    pairs.sort((x, y) => x.p - y.p);
    let total = 0;
    for (const q of pairs) total += Math.abs(q.p) > 0.0001 ? q.p : 1;
    const r = rt.range(0, total);
    let acc = 0;
    let index = 0;
    for (let l = 0; l < pairs.length; l++) {
      if (r >= acc) index = l;
      acc += pairs[l].p;
    }
    return pairs[index].i;
  }
  U.clipTablePlay = function (rt, tableRef, source, pitchOffset = 0, forcePlay = false, volumeScale = 1) {
    const table = U.asset(rt, tableRef);
    if (!table) return null;
    const f = table.fields || table;
    const key = U.assetKey(tableRef);
    const st = tableState(rt, key);
    const now = rt.time.realtimeSinceStartup;
    const lp = rt._lastPlayed || (rt._lastPlayed = new Map());
    if (!forcePlay) {
      if (now < st.nextPlayTime) return null;
      const last = lp.get(f.type);
      if (last && (f.priority || 0) < last.priority && now < last.endTime) return null;
    }
    if (!forcePlay && rt.random() > (f.totalProbability ?? 1)) return null;
    const clips = f.clips || [];
    if (!clips.length) return null;
    const conditions = f.disallowRepeatingPrevious ? clips.map(c => U.assetKey(c.Clip) !== st.previousClip) : null;
    const base = clips.map(c => c.Probability ?? 1);
    let index;
    if (Math.abs((f.unselectedMultiplier ?? 1) - 1) >= 0.001) {
      if (!st.current || st.current.length !== clips.length) st.current = base.slice();
      index = weightedPick(rt, st.current, conditions);
      st.current = st.current.map((p, j) => (j === index ? base[j] : p * f.unselectedMultiplier));
    } else index = weightedPick(rt, base, conditions);
    if (index < 0) return null;
    const clip = clips[index].Clip;
    st.previousClip = U.assetKey(clip);
    const pitch = (Math.abs((f.pitchMin ?? 1) - (f.pitchMax ?? 1)) < 1e-6 ? (f.pitchMax ?? 1) : rt.range(f.pitchMin, f.pitchMax)) + pitchOffset;
    const volume = Math.abs((f.volumeMin ?? 1) - (f.volumeMax ?? 1)) < 1e-6 ? (f.volumeMax ?? 1) : rt.range(f.volumeMin, f.volumeMax);
    let voice = null;
    if (source) {
      source.pitch = pitch;
      source.volume = volume;
      voice = source.playOneShot(clip, volumeScale);
    } else if (rt.api) voice = rt.api.audio.playClip(U.clipKey(clip), volume * volumeScale, pitch);
    // ReportPlayed
    st.nextPlayTime = now + (f.cooldownDuration || 0);
    for (const other of f.addCooldownTo || []) tableState(rt, U.assetKey(other)).nextPlayTime = now + (f.cooldownDuration || 0);
    return voice;
  };

  action('AudioPlayRandomVoiceFromTable', {
    enter(a) {
      const src = sourceOf(a.owner('gameObject'));
      if (src) {
        if (a.p.stopPreviousSound !== false) src.stop();
        U.clipTablePlay(a.rt, a.get('audioClipTable'), src, a.get('pitchOffset') || 0, !!a.p.forcePlay);
      }
      a.finish();
    }
  });

  // AudioStop / AudioStopV2: Stop, or VolumeFade (k^2 over fadeTime) then Stop (V2: the fade is cut at state exit
  // unless cancelOnEarlyExit).
  function audioStop(a, v2) {
    const src = sourceOf(a.owner('gameObject'));
    a.src = src;
    a.fading = false;
    if (src) {
      const t = a.get('fadeTime') || 0;
      if (t < 0.01 || !src.isPlaying) src.stop();
      else {
        a.fading = true;
        a.fadeVoice = src.voice;
        src.voice.stopFade(t);
        if (v2) a.fadeEnd = a.rt.time.time + t;
      }
    }
    a.finish();
  }
  action('AudioStop', { enter: a => audioStop(a, false) });
  action('AudioStopV2', {
    enter: a => audioStop(a, true),
    exit(a) {
      if (a.fading && a.rt.time.time < a.fadeEnd && !a.p.cancelOnEarlyExit && a.src && a.src.voice === a.fadeVoice) a.src.stop();
      a.fading = false;
    }
  });
  action('AudioPlaySimple', {
    enter(a) {
      const src = sourceOf(a.owner('gameObject'));
      if (src) {
        const clip = a.get('oneShotClip');
        if (clip) src.playOneShot(clip, a.none('volume') ? 1 : a.get('volume'));
        else {
          if (!a.none('volume')) src.volume = a.get('volume');
          if (!src.isPlaying) src.play();
          else if (!a.none('volume') && src.voice) src.voice.setVolume(src.volume);
        }
      }
      a.finish();
    }
  });
  action('AudioPlayInState', {
    enter(a) {
      a.src = sourceOf(a.owner('gameObject'));
      if (!a.src) return;
      if (!a.none('volume')) a.src.volume = a.get('volume');
      if (!a.src.isPlaying) a.src.play();
    },
    exit(a) {
      if (a.src) a.src.stop();
    }
  });
  // AudioPlayerOneShotSingle: an audio player spawned at the spawn point plays the clip (pitch range, volume, delay).
  action('AudioPlayerOneShotSingle', {
    enter(a) {
      a.timer = 0;
      if (!a.get('delay')) {
        oneShotSingle(a);
        a.finish();
      }
    },
    update(a) {
      if (a.get('delay') > 0) {
        if (a.timer < a.get('delay')) {
          a.timer += a.dt;
          return;
        }
        oneShotSingle(a);
        a.finish();
      }
    }
  });
  function oneShotSingle(a) {
    const clip = a.get('audioClip');
    if (!clip || a.none('audioPlayer') || a.none('spawnPoint') || !a.get('spawnPoint')) return;
    U.playAudioEvent(a.rt, { Clip: clip, PitchMin: a.get('pitchMin'), PitchMax: a.get('pitchMax'), Volume: a.get('volume') ?? 1 });
  }
  action('SetAudioPitch', {
    enter(a) {
      setPitch(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: setPitch
  });
  function setPitch(a) {
    const src = sourceOf(a.owner('gameObject'));
    if (src && !a.none('pitch')) {
      src.pitch = a.get('pitch');
      if (src.voice && src.voice.source) src.voice.source.playbackRate.value = src.pitch;
    }
  }
  action('SetAudioClip', {
    enter(a) {
      const src = sourceOf(a.owner('gameObject'));
      if (src) src.clip = a.get('audioClip');
      a.finish();
    }
  });
  // Mixer snapshots and music cues go to the factory (hooks.snapshot / hooks.musicCue): AudioManager semantics.
  action('TransitionToAudioSnapshot', {
    enter(a) {
      const snap = U.asset(a.rt, a.get('snapshot'));
      if (snap && a.rt.hooks.snapshot) a.rt.hooks.snapshot(snap.name, a.get('transitionTime'), snap);
      a.finish();
    }
  });
  action('ApplyMusicCue', {
    enter(a) {
      const ref = a.get('musicCue');
      if (ref && a.rt.hooks.musicCue) a.rt.hooks.musicCue(U.assetKey(ref), a.get('delayTime') || 0, a.get('transitionTime') || 0);
      a.finish();
    }
  });

  // ---------------------------------------------------------------- particles
  const psOf = go => (go ? go.getComponent('ParticleSystem') : null);
  action('PlayParticleEmitter', {
    enter(a) {
      const ps = psOf(a.owner('gameObject'));
      if (ps) {
        if ((a.get('emit') || 0) <= 0) {
          if (a.p.resetIfPlaying && ps.isPlaying) ps.stop();
          ps.play(true);
        } else ps.play(true); // Emit(n): the set's burst (the port plays the system once)
      }
      a.finish();
    }
  });
  action('PlayParticleEmitterInState', {
    enter(a) {
      const ps = psOf(a.owner('gameObject'));
      if (ps) ps.play(true);
      a.finish();
    },
    exit(a) {
      const ps = psOf(a.owner('gameObject'));
      if (ps && ps.isPlaying) ps.stop();
    }
  });
  action('StopParticleEmitter', {
    enter(a) {
      const ps = psOf(a.owner('gameObject'));
      if (ps && ps.isPlaying) ps.stop();
      a.finish();
    }
  });

  // ---------------------------------------------------------------- camera / presentation
  // DoCameraShake: the profile (Shake: magnitude, decay over duration; Rumble: until cancelled) after Delay, unless
  // the VisibleRenderer is off screen.
  action('DoCameraShake', {
    enter(a) {
      a.didShake = false;
      a.delayLeft = 0;
      const vis = a.owner('VisibleRenderer');
      const r = vis && vis.getComponent('Renderer');
      if (r && a.rt.hooks.isVisible && !a.rt.hooks.isVisible(r)) {
        a.finish();
        return;
      }
      if (!(a.get('Delay') > 0)) doShake(a);
      else a.delayLeft = a.get('Delay');
    },
    update(a) {
      if (a.delayLeft > 0) {
        a.delayLeft -= a.dt;
        if (a.delayLeft <= 0) doShake(a);
      }
    },
    exit(a) {
      if (a.p.cancelOnExit && a.didShake && a.rt.hooks.cancelShake) a.rt.hooks.cancelShake(U.assetKey(a.get('Profile')));
    }
  });
  function doShake(a) {
    if (a.didShake) return;
    const prof = U.asset(a.rt, a.get('Profile'));
    if (prof && a.rt.hooks.shake) a.rt.hooks.shake(U.assetKey(a.get('Profile')), prof.fields || prof, a.none('DoFreeze') ? true : !!a.get('DoFreeze'));
    a.didShake = true;
    a.finish();
  }
  action('CancelCameraShake', {
    enter(a) {
      if (a.rt.hooks.cancelShake) a.rt.hooks.cancelShake(U.assetKey(a.get('Profile')));
      a.finish();
    }
  });
  // StartRoarEmitter: the platform roar emitter at the spawn point (START / BURST), the hero's ROAR ENTER; END and
  // ROAR EXIT on state exit when stopOnExit.
  action('StartRoarEmitter', {
    enter(a) {
      a.didRoar = false;
      a.timer = 0;
      a.spawn = a.owner('spawnPoint');
      if (!a.spawn) {
        a.finish();
        return;
      }
      if (a.get('stunHero') && a.rt.hooks.heroEvent) a.rt.hooks.heroEvent('ROAR WOUND CANCEL');
      if ((a.get('delay') || 0) < 0.001) startRoar(a);
    },
    update(a) {
      if (a.didRoar) return;
      if (a.timer < a.get('delay')) a.timer += a.dt;
      if (a.timer >= a.get('delay')) startRoar(a);
    },
    exit(a) {
      if (a.p.stopOnExit && a.rt.hooks.roar) a.rt.hooks.roar.end();
    }
  });
  function startRoar(a) {
    const p = a.spawn.transform.getPosition();
    if (a.rt.hooks.roar) {
      a.rt.hooks.roar.start(p[0], p[1], { burst: !!a.get('roarBurst'), stunHero: !!a.get('stunHero'), small: !!a.get('isSmall'), noVisual: !!a.get('noVisualEffect') });
    }
    a.didRoar = true;
    a.finish();
  }
  // DisplayBossTitle: the AreaTitle with the title key (hooks.bossTitle(key, displayRight)).
  action('DisplayBossTitle', {
    enter(a) {
      const key = a.get('bossTitle');
      if (key && a.rt.hooks.bossTitle) {
        a.rt.hooks.bossTitle(key, !!a.get('displayRight'));
        if (!a.none('areaTitleObject') && a.rt.hooks.areaTitleGo) a.set('areaTitleObject', a.rt.hooks.areaTitleGo());
      }
      a.finish();
    }
  });
  action('ScreenFlash', {
    enter(a) {
      if (a.rt.hooks.screenFlash) a.rt.hooks.screenFlash(a.get('flashColour'));
      a.finish();
    }
  });

  // ---------------------------------------------------------------- hero queries (hooks.hero accessors)
  action('CheckAlertRange', {
    preprocess: fixedOn,
    enter(a) {
      a.isIn = false;
      a.timer = 0;
      const ar = a.get('alertRange');
      if (!ar || a.none('alertRange')) {
        a.finish();
        return;
      }
      alertApply(a, true);
      if (!a.p.everyFrame) a.finish();
    },
    update: a => alertApply(a, false)
  });
  function alertApply(a, first) {
    const ar = a.get('alertRange');
    if (!ar) return;
    const was = a.isIn;
    a.isIn = !!(ar.isHeroInRangeFn && ar.isHeroInRangeFn());
    if (a.isIn !== was || first) a.timer = a.isIn ? a.get('InRangeDelay') || 0 : a.get('OutOfRangeDelay') || 0;
    if (a.timer <= 0 || !a.p.everyFrame) {
      a.set('storeResult', a.isIn);
      a.event(a.isIn ? a.p.InRangeEvent : a.p.OutOfRangeEvent);
    } else a.timer -= a.dt;
  }
  action('CheckAlertRangeByName', {
    enter(a) {
      a.source = U.findAlertRange(a.fsm.go, a.p.alertRangeName);
      alertByName(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: alertByName
  });
  function alertByName(a) {
    const s = a.source;
    if (s && s.go.activeSelf) {
      const inR = s.isHeroInRangeFn();
      if (!a.none('storeResult')) a.set('storeResult', inR);
      const target = a.target('eventTarget');
      if (!a.none('sendEvent') && inR) a.fsm.eventTo(target, a.get('sendEvent'));
      if (!a.none('outOfRangeEvent') && !inR) a.fsm.eventTo(target, a.get('outOfRangeEvent'));
    } else if (!a.none('storeResult')) a.set('storeResult', false);
  }
  action('FindAlertRange', {
    enter(a) {
      a.set('storeResult', U.findAlertRange(a.owner('target'), a.p.childName));
      a.finish();
    }
  });

  const hero = a => U.hero(a.rt);
  action('GetHeroCState', {
    enter(a) {
      cstate(a);
      if (!a.p.EveryFrame) a.finish();
    },
    update: cstate
  });
  function cstate(a) {
    const h = hero(a);
    if (h && !a.none('VariableName') && !a.none('StoreValue')) a.set('StoreValue', !!h.cState(a.get('VariableName')));
  }
  action('CanHeroTakeDamage', {
    enter(a) {
      const h = hero(a);
      a.fsm.eventTo(a.target('eventTarget'), h && h.canTakeDamage() ? a.p.canTakeDmgEvent : a.p.cannotTakeDmgEvent);
      a.finish();
    }
  });
  const HERO_METHODS = ['SetAllowNailChargingWhileRelinquished', 'RelinquishControlNotVelocity', 'StopAnimationControl', 'FlipSprite',
    'ShouldHardLand', 'StartAnimationControlToIdle', 'RegainControl', 'RelinquishControl', 'DoHardLanding',
    'SetAllowRecoilWhileRelinquished', 'ResetGravity', 'TryFsmCancelToWallSlide', 'DashCooldownReady', 'SetStartWithDash',
    'CouldJumpCancel', 'SetStartWithAnyJump', 'AffectedByGravity', 'StartAnimationControl', 'IncrementAttackCounter',
    'AllowShuttleCock', 'SetSilkRegenBlocked', 'MaxHealthKeepBlue', 'StopPlayingAudio', 'CancelAttack', 'RefreshAnimationEvents',
    'CancelQueuedBounces', 'SetToolCooldown', 'ForceClampTerminalVelocity', 'IsParryInvulnerable', 'TrySpawnSoftLandEffect',
    'IsParryingActive', 'BlockSteepSlopes', 'PlayIdle', 'IsHurt', 'ThrowToolCooldownReady', 'CanTryHarpoonDash',
    'StartAnimationControlToIdleForcePlay'];
  // HeroControllerMethods: the method by enum index on the hero (hooks.hero().method(name, args) -> bool | undefined);
  // a bool result goes to storeValue and isTrue / isFalse.
  action('HeroControllerMethods', {
    enter(a) {
      heroMethod(a);
      if (!a.get('everyFrame')) a.finish();
    },
    update: heroMethod
  });
  function heroMethod(a) {
    const h = hero(a);
    if (!h) return;
    const m = typeof a.p.method === 'number' ? HERO_METHODS[a.p.method] : a.p.method;
    const args = (a.p.parameters || []).map(v => (v && v.var !== undefined ? a.fsm.getValue(v.var) : v && v.v));
    const r = h.method(m, args);
    if (typeof r === 'boolean') {
      const sv = a.p.storeValue;
      if (sv && sv.var) a.fsm.setVariable(sv.var, r);
      a.event(r ? a.p.isTrue : a.p.isFalse);
    }
  }
  action('WaitForHeroInPosition', {
    enter(a) {
      // The fight runs with the hero placed (HeroController.isHeroInPosition).
      if (a.get('skipIfAlreadyPositioned')) a.event(a.p.sendEvent);
      a.finish();
    }
  });
  // CheckIsBlackThreaded: no BlackThreadState in these fights' objects unless the data has one.
  action('CheckIsBlackThreaded', {
    enter(a) {
      const go = a.owner('Target');
      a.bts = go ? go.getComponentInParent('BlackThreadState') : null;
      blackThreaded(a);
      if (!a.p.EveryFrame) a.finish();
    },
    update: blackThreaded
  });
  function blackThreaded(a) {
    const flag = !!(a.bts && a.bts.isVisiblyThreaded);
    a.set('StoreValue', flag);
    a.event(flag ? a.p.TrueEvent : a.p.FalseEvent);
  }
  // CheckIfCrestEquipped (FSMUtility.CheckFsmStateAction): the crest asset's name against the hero's equipped crest.
  action('CheckIfCrestEquipped', {
    enter(a) {
      checkCrest(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: checkCrest
  });
  function checkCrest(a) {
    const crest = U.asset(a.rt, a.get('Crest'));
    const h = hero(a);
    const v = !!(crest && h && h.crestEquipped(crest.name));
    if (!a.none('storeValue')) a.set('storeValue', v);
    a.event(v ? a.p.trueEvent : a.p.falseEvent);
  }
})(typeof window !== 'undefined' ? window : globalThis);
