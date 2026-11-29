// ============================================================================
// 3a/fsm-2d runtime, Stage 2: PlayMaker actions on Rigidbody2D motion, colliders, raycasts, triggers and
// HealthManager queries that the five data-driven fights add (fly / chase / buzz movers, accelerations, tilts,
// rigidbody tweens, collider setters, grounded checks, trigger subscriptions, noise).
// Each is a port of decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs (CheckIsCharacterGrounded: decomp/acs/
// CheckIsCharacterGrounded.cs); comments name the source where the port is not line for line. Built on the
// component APIs of physics.js / components.js; the hero proxy's external Rigidbody2D is moved through
// rt.api.heroSetPos. API: local://unity-runtime-api.md §9.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;
  const P = UR.physics;
  const E = UR.EaseFsmAction;

  function action(type, def) {
    def.owner = 'UnityActions2';
    UR.action(type, def);
  }
  const rbOf = go => (go ? go.getComponent('Rigidbody2D') : null);
  const fixedOn = a => { a.fsm.handleFixedUpdate = true; };
  // FsmFloat / FsmInt .Value (None reads the type's default 0), FsmBool .Value, FsmVector .Value.
  const F = (a, k) => { const v = a.get(k); return typeof v === 'number' ? v : 0; };
  const B = (a, k) => !!a.get(k);
  const V = (a, k, n) => { const v = a.get(k); return Array.isArray(v) ? v : new Array(n).fill(0); };
  const pos = go => go.transform.getPosition();
  const EPSILON = 1.401298e-45; // Mathf.Epsilon

  // RigidBody2dActionBase.CacheRigidBody2d: a null object keeps the previous cache.
  function cacheRb(a, go) {
    if (go) a.rb = rbOf(go);
  }

  // Rigidbody2D.MovePosition: applied by the next physics step; the hero proxy's external body moves the hero.
  function movePosition(rt, rb, x, y) {
    if (rb.external) {
      if (rt.api && rt.api.heroSetPos) rt.api.heroSetPos(x, y);
      const p = rb.go.transform.getPosition();
      rb.go.transform.setPosition([x, y, p[2]]);
    } else rb.movePosition = [x, y];
  }

  // ---------------------------------------------------------------- accelerations / clamps
  // AccelerateToX: a HeroController body keeps its own x velocity across fixed steps (useSelfVelocity; no conveyor
  // zones in these fights), others re-read the body's.
  action('AccelerateToX', {
    create(a) {
      a.rb = null;
      a.useSelf = false;
      a.vel = [0, 0];
    },
    awake: fixedOn,
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      if (a.rb) {
        a.vel = a.rb.velocity.slice();
        a.useSelf = !!a.rb.go.getComponent('HeroController');
      }
      accelerateToX(a);
    },
    fixedUpdate: accelerateToX
  });
  function accelerateToX(a) {
    if (!a.rb) return;
    if (!a.useSelf) a.vel = a.rb.velocity.slice();
    else a.vel[1] = a.rb.velocity[1];
    const target = F(a, 'targetSpeed');
    const k = F(a, 'accelerationFactor');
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

  action('AccelerateToY', {
    create(a) { a.rb = null; },
    awake: fixedOn,
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      accelerateToY(a);
    },
    fixedUpdate: accelerateToY
  });
  function accelerateToY(a) {
    if (!a.rb) return;
    const v = a.rb.velocity.slice();
    const target = F(a, 'targetSpeed');
    const k = F(a, 'accelerationFactor');
    if (v[1] > target) {
      v[1] -= k;
      if (v[1] < target) v[1] = target;
    }
    if (v[1] < target) {
      v[1] += k;
      if (v[1] > target) v[1] = target;
    }
    a.rb.velocity = v;
  }

  // ClampVelocity2D: OnEnter + OnFixedUpdate; min checked before max per axis.
  action('ClampVelocity2D', {
    awake: fixedOn,
    enter(a) {
      clampVelocity(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      clampVelocity(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function clampVelocity(a) {
    const rb = rbOf(a.owner('gameObject'));
    if (!rb) return;
    const v = rb.velocity.slice();
    if (!a.none('xMin') && v[0] < F(a, 'xMin')) v[0] = F(a, 'xMin');
    else if (!a.none('xMax') && v[0] > F(a, 'xMax')) v[0] = F(a, 'xMax');
    if (!a.none('yMin') && v[1] < F(a, 'yMin')) v[1] = F(a, 'yMin');
    else if (!a.none('yMax') && v[1] > F(a, 'yMax')) v[1] = F(a, 'yMax');
    rb.velocity = v;
  }

  // SetVelocity2dBool: SetVelocity2d gated by activeBool (None = always).
  action('SetVelocity2dBool', {
    awake: fixedOn,
    enter(a) {
      velocityBool(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      velocityBool(a);
      if (!a.p.everyFrame) a.finish();
    }
  });
  function velocityBool(a) {
    if (!B(a, 'activeBool') && !a.none('activeBool')) return;
    const rb = rbOf(a.owner('gameObject'));
    if (!rb) return;
    const v = !a.none('vector') ? V(a, 'vector', 2).slice(0, 2) : rb.velocity.slice();
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    rb.velocity = v;
  }

  action('GetSpeed2d', {
    enter(a) {
      getSpeed(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: getSpeed
  });
  function getSpeed(a) {
    if (a.none('storeResult')) return;
    const rb = rbOf(a.owner('gameObject'));
    if (rb) a.set('storeResult', Math.hypot(rb.velocity[0], rb.velocity[1]));
  }

  // GetVelocityAsAngle: Atan2(x, -y) in degrees - 90, wrapped to [0, 360).
  action('GetVelocityAsAngle', {
    create(a) { a.rb = null; },
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      velocityAngle(a);
      if (!a.p.everyFrame) a.finish();
    },
    update: velocityAngle
  });
  function velocityAngle(a) {
    if (!a.rb) return;
    const v = a.rb.velocity;
    let ang = Math.atan2(v[0], -v[1]) * 180 / Math.PI - 90;
    if (ang < 0) ang += 360;
    a.set('storeAngle', ang);
  }

  // CancelRecoil: Recoil.CancelRecoil on the target (owner option or the GameObject).
  action('CancelRecoil', {
    enter(a) {
      const go = a.owner('target');
      const r = go && go.getComponent('Recoil');
      if (r) r.cancelRecoil();
      a.finish();
    }
  });

  // ---------------------------------------------------------------- flyers (FixedUpdate movers)
  // The C# NullReferenceExceptions on a missing self / target are skipped (the step does nothing).
  const flyerHooks = { awake: fixedOn, preprocess: fixedOn };

  // DistanceFly: keep `distance` from the target (accelerate toward when farther, away when nearer), optional height
  // above the target (targetsHeight) or a minimum height above it (minAboveHero), each axis clamped to speedMax.
  action('DistanceFly', Object.assign({
    create(a) { a.rb = null; },
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      a.self = a.owner('gameObject');
      distanceFly(a);
    },
    fixedUpdate: distanceFly
  }, flyerHooks));
  function distanceFly(a) {
    const target = a.get('target');
    if (!a.rb || !a.self || !target) return;
    const s = pos(a.self);
    const t = pos(target);
    const acc = F(a, 'acceleration');
    const v = a.rb.velocity.slice();
    const minAboveNone = a.none('minAboveHero');
    const targetsHeight = !!a.p.targetsHeight;
    const away = Math.hypot(s[0] - t[0], s[1] - t[1]);
    if (away > F(a, 'distance')) {
      v[0] += s[0] < t[0] ? acc : -acc;
      if (!targetsHeight && minAboveNone) v[1] += s[1] < t[1] ? acc : -acc;
    } else {
      v[0] += s[0] < t[0] ? -acc : acc;
      if (!targetsHeight && minAboveNone) v[1] += s[1] < t[1] ? -acc : acc;
    }
    if (targetsHeight) {
      const h = t[1] + F(a, 'height');
      if (s[1] < h) v[1] += acc;
      if (s[1] > h) v[1] -= acc;
    }
    if (!minAboveNone) v[1] += s[1] < t[1] + F(a, 'minAboveHero') ? acc : -acc;
    clampAxes(v, F(a, 'speedMax'));
    a.rb.velocity = v;
  }
  function clampAxes(v, max) {
    if (v[0] > max) v[0] = max;
    if (v[0] < -max) v[0] = -max;
    if (v[1] > max) v[1] = max;
    if (v[1] < -max) v[1] = -max;
  }

  // DistanceFlyV3: DistanceFly with stayLeft / stayRight (1 u beyond the target) and a max height (maxHeight,
  // maxHeightPrecedence; 0 = none) in the targetsHeight branch.
  action('DistanceFlyV3', Object.assign({
    create(a) { a.rb = null; },
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      a.self = a.owner('gameObject');
      distanceFlyV3(a);
    },
    fixedUpdate: distanceFlyV3
  }, flyerHooks));
  function distanceFlyV3(a) {
    const target = a.get('target');
    if (!a.rb || !a.self || !target) return;
    const s = pos(a.self);
    const t = pos(target);
    const acc = F(a, 'acceleration');
    const v = a.rb.velocity.slice();
    const targetsHeight = !!a.p.targetsHeight;
    const left = B(a, 'stayLeft');
    const right = B(a, 'stayRight');
    const away = Math.hypot(s[0] - t[0], s[1] - t[1]);
    const far = away > F(a, 'distance');
    if (left && !right && s[0] > t[0] + 1) v[0] -= acc;
    else if (right && !left && s[0] < t[0] - 1) v[0] += acc;
    else if (s[0] < t[0]) v[0] += far ? acc : -acc;
    else v[0] += far ? -acc : acc;
    if (!targetsHeight) {
      if (s[1] < t[1]) v[1] += far ? acc : -acc;
      else v[1] += far ? -acc : acc;
    } else {
      const maxNone = a.none('maxHeight');
      const maxH = F(a, 'maxHeight');
      if (!maxNone && B(a, 'maxHeightPrecedence') && maxH !== 0 && s[1] > maxH) v[1] -= acc;
      else if (s[1] < t[1] + F(a, 'height') || s[1] < t[1] + F(a, 'minHeightAboveHero')) v[1] += acc;
      else if (!maxNone && maxH !== 0 && s[1] > maxH) v[1] -= acc;
      else if (s[1] > t[1] + F(a, 'height')) v[1] -= acc;
    }
    clampAxes(v, F(a, 'speedMax'));
    a.rb.velocity = v;
  }

  // ChaseObject: accelerate toward the target (+ a random spread re-rolled every spreadResetTime, + offset). The spread
  // timer and values are private fields kept across state visits.
  action('ChaseObject', Object.assign({
    create(a) {
      a.rb = null;
      a.timer = 0;
      a.spreadResetTime = 0;
      a.spreadX = 0;
      a.spreadY = 0;
    },
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      a.self = a.owner('gameObject');
      chase(a);
    },
    fixedUpdate: chase
  }, flyerHooks));
  function chase(a) {
    if (!a.rb) return;
    const spread = F(a, 'targetSpread');
    if (spread > 0) {
      if (a.timer >= a.spreadResetTime) {
        a.spreadX = a.rt.range(-spread, spread);
        a.spreadY = a.rt.range(-spread, spread);
        a.timer = 0;
        a.spreadResetTime = a.rt.range(F(a, 'spreadResetTimeMin'), F(a, 'spreadResetTimeMax'));
      } else a.timer += a.dt;
    }
    const target = a.get('target');
    if (!a.self || !target) return;
    const s = pos(a.self);
    const t = pos(target);
    const acc = F(a, 'acceleration');
    const v = a.rb.velocity.slice();
    v[0] += s[0] < t[0] + a.spreadX + F(a, 'offsetX') ? acc : -acc;
    v[1] += s[1] < t[1] + a.spreadY + F(a, 'offsetY') ? acc : -acc;
    clampAxes(v, F(a, 'speedMax'));
    a.rb.velocity = v;
  }

  // IdleBuzzV3: roam around the entry position (or manualStartPos): random accelerations / 2000 held for a random
  // wait, pushed back (velocity / 1.125) at the roaming range's edges; accelX / accelY / waitTime persist.
  action('IdleBuzzV3', Object.assign({
    create(a) {
      a.rb = null;
      a.accelX = 0;
      a.accelY = 0;
      a.waitTime = 0;
      a.startX = 0;
      a.startY = 0;
    },
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      a.self = a.owner('gameObject');
      if (a.self) {
        const p = pos(a.self);
        a.startX = p[0];
        a.startY = p[1];
      }
      if (!a.none('manualStartPos')) {
        const m = V(a, 'manualStartPos', 3);
        a.startX = m[0];
        a.startY = m[1];
      }
      idleBuzz(a);
    },
    fixedUpdate: idleBuzz
  }, flyerHooks));
  function idleBuzz(a) {
    if (!a.rb || !a.self) return;
    const rt = a.rt;
    const v = a.rb.velocity.slice();
    const p = pos(a.self);
    const rangeY = F(a, 'roamingRangeY');
    const accMax = F(a, 'accelerationMax');
    const wMin = F(a, 'waitMin');
    const wMax = F(a, 'waitMax');
    if (p[1] < a.startY - rangeY) {
      if (v[1] < 0) {
        a.accelY = accMax / 2000;
        v[1] /= 1.125;
        a.waitTime = rt.range(wMin, wMax);
      }
    } else if (p[1] > a.startY + rangeY && v[1] > 0) {
      a.accelY = -accMax / 2000;
      v[1] /= 1.125;
      a.waitTime = rt.range(wMin, wMax);
    }
    const rangeX = F(a, 'roamingRangeX');
    if (p[0] < a.startX - rangeX) {
      if (v[0] < 0) {
        a.accelX = accMax / 2000;
        v[0] /= 1.125;
        a.waitTime = rt.range(wMin, wMax);
      }
    } else if (p[0] > a.startX + rangeX && v[0] > 0) {
      a.accelX = -accMax / 2000;
      v[0] /= 1.125;
      a.waitTime = rt.range(wMin, wMax);
    }
    if (a.waitTime <= EPSILON) {
      const accMin = F(a, 'accelerationMin');
      if (p[1] < a.startY - rangeY) a.accelY = rt.range(accMin, accMax);
      else if (p[1] > a.startY + rangeY) a.accelY = rt.range(-accMax, accMin);
      else a.accelY = rt.range(-accMax, accMax);
      if (p[0] < a.startX - rangeX) a.accelX = rt.range(accMin, accMax);
      else if (p[0] > a.startX + rangeX) a.accelX = rt.range(-accMax, accMin);
      else a.accelX = rt.range(-accMax, accMax);
      a.accelY /= 2000;
      a.accelX /= 2000;
      a.waitTime = rt.range(wMin, wMax);
    }
    if (a.waitTime > EPSILON) a.waitTime -= a.dt;
    v[0] += a.accelX;
    v[1] += a.accelY;
    clampAxes(v, F(a, 'speedMax'));
    a.rb.velocity = v;
  }

  // ShoveFromWall: rays of rayLength from the object's position against Terrain (256) up / down / left / right; a
  // force of shoveForce away from a wall hit on one side only (AddForce, ForceMode2D.Force).
  action('ShoveFromWall', {
    create(a) { a.rb = null; },
    preprocess: fixedOn,
    enter(a) {
      cacheRb(a, a.owner('gameObject'));
      shove(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate: shove
  });
  function shove(a) {
    const go = a.owner('gameObject');
    if (!go) a.finish();
    if (!a.rb || !go) return;
    const world = P.worldOf(a.rt);
    const p = pos(go);
    const o = [p[0], p[1]];
    const len = F(a, 'rayLength');
    const hit = d => !!world.raycast(o, d, len, 256);
    const up = a.p.checkUp !== false && hit([0, 1]);
    const down = a.p.checkDown !== false && hit([0, -1]);
    const left = a.p.checkLeft !== false && hit([-1, 0]);
    const right = a.p.checkRight !== false && hit([1, 0]);
    const s = F(a, 'shoveForce');
    let fy = 0;
    if ((up && down) || (!up && !down)) fy = 0;
    else if (up) fy = -s;
    else fy = s;
    let fx = 0;
    if ((left && right) || (!left && !right)) fx = 0;
    else if (left) fx = s;
    else fx = -s;
    a.rb.force[0] += fx;
    a.rb.force[1] += fy;
  }

  // FireAtTarget: velocity of `speed` toward the target (+ position offset, + random spread in degrees).
  action('FireAtTarget', Object.assign({
    create(a) { a.rb = null; },
    enter(a) {
      a.self = a.owner('gameObject');
      cacheRb(a, a.self);
      if (!a.self || !a.rb || !a.get('target')) {
        a.finish();
        return;
      }
      fireAt(a);
      if (!a.p.everyFrame) a.finish();
    },
    fixedUpdate(a) {
      fireAt(a);
      if (!a.p.everyFrame) a.finish();
    }
  }, flyerHooks));
  function fireAt(a) {
    const target = a.get('target');
    if (!a.rb || !target || !a.self) return;
    const t = pos(target);
    const s = pos(a.self);
    const off = V(a, 'position', 3);
    let ang = Math.atan2(t[1] + off[1] - s[1], t[0] + off[0] - s[0]) * 180 / Math.PI;
    if (!a.none('spread')) ang += a.rt.range(-F(a, 'spread'), F(a, 'spread'));
    const speed = F(a, 'speed');
    a.rb.velocity = [speed * Math.cos(ang * Math.PI / 180), speed * Math.sin(ang * Math.PI / 180)];
  }

  // FlingObject: random speed then random angle, set as the object's velocity.
  action('FlingObject', {
    create(a) { a.rb = null; },
    enter(a) {
      const go = a.owner('flungObject');
      if (go) {
        const speed = a.rt.range(F(a, 'speedMin'), F(a, 'speedMax'));
        const ang = a.rt.range(F(a, 'angleMin'), F(a, 'angleMax')) * Math.PI / 180;
        cacheRb(a, go);
        if (a.rb) a.rb.velocity = [speed * Math.cos(ang), speed * Math.sin(ang)];
      }
      a.finish();
    }
  });

  // MovePosition2dV2: OnFixedUpdate only (no OnEnter): MovePosition to the target object's position (space World) /
  // localPosition (Self), else the vector (None: the body's own position), x / y overrides; finishes unless everyFrame
  // (or at once without a body).
  action('MovePosition2dV2', {
    preprocess: fixedOn,
    fixedUpdate(a) {
      if (!movePosition2d(a) || !a.p.everyFrame) a.finish();
    }
  });
  function movePosition2d(a) {
    const go = a.owner('gameObject');
    const rb = rbOf(go);
    if (!rb) return false;
    const world = (a.p.space || 0) === 0;
    const tgt = a.none('targetPosition') ? null : a.get('targetPosition');
    let v;
    if (tgt) v = (world ? tgt.transform.getPosition() : tgt.transform.localPosition).slice();
    else if (a.none('vector')) {
      const p = go.transform.getPosition();
      v = world ? [p[0], p[1], 0] : go.transform.transformPoint(p).slice();
    } else v = V(a, 'vector', 2).slice();
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    const dest = world ? v : go.transform.inverseTransformPoint([v[0], v[1], v[2] || 0]);
    movePosition(a.rt, rb, dest[0], dest[1]);
    return true;
  }

  // AnimateRigidBody2DPositionTo(V2) (EaseFsmAction): MovePosition along the ease each update; the final MovePosition
  // the update the ease ends, then Finish + finishEvent one update later.
  function animateRbDef(toOf) {
    return {
      create(a) {
        E.create(a);
        a.finishInNextStep = false;
        a.body = null;
      },
      enter(a) {
        E.enter(a);
        const go = a.owner('GameObject');
        a.body = rbOf(go);
        if (!a.body) return;
        const p = a.body.go.transform.getPosition();
        a.from = [p[0], p[1]];
        a.to = toOf(a);
        a.fromFloats = a.from.slice();
        a.toFloats = a.to.slice();
        a.resultFloats = [0, 0];
        a.finishInNextStep = false;
      },
      update(a) {
        E.update(a);
        if (!a.body) return;
        if (a.isRunning) movePosition(a.rt, a.body, a.resultFloats[0], a.resultFloats[1]);
        E.finishStep(a, () => {
          const end = E.pick(a, a.to, a.from);
          movePosition(a.rt, a.body, end[0], end[1]);
        });
      }
    };
  }
  action('AnimateRigidBody2DPositionTo', animateRbDef(a => V(a, 'ToValue', 2).slice(0, 2)));
  action('AnimateRigidBody2DPositionToV2', animateRbDef(a => (!a.none('ToValue') ? V(a, 'ToValue', 2).slice(0, 2) : [F(a, 'ToX'), F(a, 'ToY')])));

  // TiltBySpeed / TiltBySpeedY: rotate local z toward velocity.x (Y: velocity.y, sign-flipped when facing left) x
  // tiltFactor, clamped to tiltMax, at rotationSpeed deg/s (Transform.Rotate in Self space), snapping when passed.
  // The snap writes localEulerAngles (rotation.x, rotation.y, target) as the source does (world quaternion x / y).
  function tiltTo(a, go, target) {
    const t = go.transform;
    const d = target - t.localEulerAngles[2];
    const speed = F(a, 'rotationSpeed');
    const snap = () => {
      const q = t.getRotation();
      t.setLocalEulerAngles([q[0], q[1], target]);
    };
    if (d < 0 ? d < -180 : !(d > 180)) {
      t.rotate([0, 0, speed * a.dt]);
      if (t.localEulerAngles[2] > target) snap();
    } else {
      t.rotate([0, 0, -speed * a.dt]);
      if (t.localEulerAngles[2] < target) snap();
    }
  }
  action('TiltBySpeed', {
    enter: tiltX,
    update: tiltX
  });
  function tiltX(a) {
    const go = a.owner('gameObject');
    const rb = rbOf(go);
    if (!rb) return;
    let ang = rb.velocity[0] * F(a, 'tiltFactor');
    if (!a.none('tiltMax')) {
      const m = F(a, 'tiltMax');
      if (ang > m) ang = m;
      if (ang < -m) ang = -m;
    }
    tiltTo(a, go, ang);
  }
  action('TiltBySpeedY', {
    enter: tiltY,
    update: tiltY
  });
  function tiltY(a) {
    const go = a.owner('gameObject');
    const rb = rbOf(go);
    if (!rb) return;
    let ang = rb.velocity[1] * F(a, 'tiltFactor');
    if (go.transform.localScale[0] < 0) ang *= -1;
    const m = F(a, 'tiltMax');
    if (ang > m) ang = m;
    if (ang < -m) ang = -m;
    tiltTo(a, go, ang);
  }

  // ---------------------------------------------------------------- colliders / raycasts / triggers
  // GetColliderRange: the BoxCollider2D's world bounds (everyFrame: OnUpdate).
  action('GetColliderRange', {
    enter(a) {
      const go = a.owner('gameObject');
      a.box = go ? go.getComponent('BoxCollider2D') : null;
      if (a.box) colliderRange(a);
      if (!a.box || !a.p.everyFrame) a.finish();
    },
    update: colliderRange
  });
  function colliderRange(a) {
    const b = a.box.bounds();
    a.set('minY', b.min[1]);
    a.set('maxY', b.max[1]);
    a.set('minX', b.min[0]);
    a.set('maxX', b.max[0]);
  }

  // GetCollision2dInfo: the FSM's last Collision2D (fsm.collision2DInfo).
  action('GetCollision2dInfo', {
    enter(a) {
      const info = a.fsm.collision2DInfo;
      if (info) {
        const rv = info.relativeVelocity || [0, 0];
        a.set('gameObjectHit', info.gameObject);
        a.set('relativeSpeed', Math.hypot(rv[0], rv[1]));
        a.set('relativeVelocity', [rv[0], rv[1], 0]);
        const mat = info.collider && U.asset(a.rt, U.assetKey(info.collider.material) || info.collider.material);
        a.set('physics2dMaterialName', mat && mat.name ? mat.name : '');
        a.set('shapeCount', info.collider ? Math.max(1, info.collider.kind === 'polygon' ? info.collider.paths.length : 1) : 0);
        if (info.contacts && info.contacts.length) {
          a.set('contactPoint', [info.contacts[0].point[0], info.contacts[0].point[1], 0]);
          a.set('contactNormal', [info.contacts[0].normal[0], info.contacts[0].normal[1], 0]);
        }
      }
      a.finish();
    }
  });

  // RayCast2d: from the object (+ fromPosition), direction normalised (Self space: TransformDirection), distance
  // (<= 0: infinite; 0: no cast), optional depth range, every repeatInterval updates; hitEvent only (no miss event).
  action('RayCast2d', {
    create(a) {
      a.trans = null;
      a.repeat = 0;
    },
    enter(a) {
      const go = a.owner('fromGameObject');
      if (go) a.trans = go.transform;
      rayCast2d(a);
      if (F(a, 'repeatInterval') === 0) a.finish();
    },
    update(a) {
      a.repeat--;
      if (a.repeat === 0) rayCast2d(a);
    }
  });
  function rayCast2d(a) {
    a.repeat = F(a, 'repeatInterval');
    const dist = a.has('distance') ? F(a, 'distance') : 100;
    if (Math.abs(dist) < EPSILON) return;
    const from = V(a, 'fromPosition', 2).slice(0, 2);
    if (a.trans) {
      const p = a.trans.getPosition();
      from[0] += p[0];
      from[1] += p[1];
    }
    const maxD = dist > 0 ? dist : Infinity;
    const d = V(a, 'direction', 2);
    let dir;
    if (a.trans && (a.p.space ?? 1) === 1) {
      const w = a.trans.transformDirection([d[0], d[1], 0]);
      dir = [w[0], w[1]];
    } else {
      const l = Math.hypot(d[0], d[1]);
      dir = l > 1e-5 ? [d[0] / l, d[1] / l] : [0, 0];
    }
    const layers = a.get('layerMask') || [];
    const mask = P.layerMask(layers, B(a, 'invertMask'));
    const opts = {};
    if (!(a.none('minDepth') && a.none('maxDepth'))) {
      opts.minDepth = a.none('minDepth') ? -Infinity : F(a, 'minDepth');
      opts.maxDepth = a.none('maxDepth') ? Infinity : F(a, 'maxDepth');
    }
    const hit = P.worldOf(a.rt).raycast(from, dir, maxD, mask, opts);
    a.set('storeDidHit', !!hit);
    if (hit) {
      a.set('storeHitObject', hit.collider.go);
      a.set('storeHitPoint', hit.point.slice());
      a.set('storeHitNormal', hit.normal.slice());
      a.set('storeHitDistance', hit.distance);
      a.set('storeHitFraction', hit.fraction);
      a.event(a.p.hitEvent);
    }
  }

  // SetBoxCollider2DSize: size / offset components that are not None.
  action('SetBoxCollider2DSize', {
    enter(a) {
      const go = a.owner('gameObject');
      const box = go && go.getComponent('BoxCollider2D');
      if (box) {
        const size = box.size.slice();
        if (!a.none('width')) size[0] = F(a, 'width');
        if (!a.none('height')) size[1] = F(a, 'height');
        if (!a.none('offsetX')) box.offset = [F(a, 'offsetX'), box.offset[1]];
        if (!a.none('offsetY')) box.offset = [box.offset[0], F(a, 'offsetY')];
        box.size = size;
      }
      a.finish();
    }
  });

  // SetCircleCollider: a missing target object returns without finishing (as the source).
  action('SetCircleCollider', {
    enter(a) {
      if (a.p.gameObject !== null) {
        const go = a.owner('gameObject');
        if (!go) return;
        const cc = go.getComponent('CircleCollider2D');
        if (cc) cc.setEnabled(B(a, 'active'));
      }
      a.finish();
    }
  });

  action('SetCollider2dIsTrigger', {
    enter(a) {
      const go = a.owner('gameObject');
      if (go) {
        const v = B(a, 'isTrigger');
        if (a.p.setAllColliders) for (const c of go.getComponents('Collider2D')) c.isTrigger = v;
        else {
          const c = go.getComponent('Collider2D');
          if (c) c.isTrigger = v;
        }
      }
      a.finish();
    }
  });

  // CheckIsCharacterGrounded: rising (> 0.01 u/s) = not grounded; the hero asks HeroController.CheckTouchingGround
  // (the core's onGround); others cast RayCount rays down from the collider's bottom (skin width / height) against
  // Terrain, ignoring triggers, of max(GroundDistance, fall speed x dt) + SkinHeight.
  action('CheckIsCharacterGrounded', {
    enter(a) {
      const go = a.owner('Target');
      a.col = a.body = null;
      a.isHero = false;
      if (!go) return;
      a.col = go.getComponent('Collider2D');
      a.body = go.getComponent('Rigidbody2D') || (a.col ? a.col.attachedRigidbody() : null);
      a.isHero = !!go.getComponent('HeroController');
      grounded(a);
      if (!a.p.EveryFrame) a.finish();
    },
    update: grounded
  });
  function grounded(a) {
    if (a.body && a.body.velocity[1] > 0.01) {
      a.set('StoreResult', false);
      a.event(a.p.NotGroundedEvent);
      return;
    }
    const g = isGrounded(a);
    a.set('StoreResult', g);
    a.event(g ? a.p.GroundedEvent : a.p.NotGroundedEvent);
  }
  function isGrounded(a) {
    if (a.isHero) {
      const h = U.hero(a.rt);
      return !!(h && h.cState('onGround'));
    }
    if (!a.col || !a.col.enabled) return false;
    const skinW = a.has('SkinWidth') ? F(a, 'SkinWidth') : -0.05;
    const skinH = a.has('SkinHeight') ? F(a, 'SkinHeight') : 0.1;
    const gd = a.has('GroundDistance') ? F(a, 'GroundDistance') : 0.2;
    const len = (a.body ? Math.max(gd, -a.body.velocity[1] * a.dt) : gd) + skinH;
    const b = a.col.bounds();
    const x0 = b.min[0] + skinW;
    const x1 = b.max[0] - skinW;
    const y = b.min[1] + skinH;
    const n = a.has('RayCount') ? F(a, 'RayCount') : 3;
    const world = P.worldOf(a.rt);
    for (let i = 0; i < n; i++) {
      const x = x0 + (x1 - x0) * Math.min(1, Math.max(0, i / (n - 1)));
      if (world.raycast([x, y], [0, -1], len, 256, { noTriggers: true })) return true;
    }
    return false;
  }

  // SendTrigger2DEvent: a PlayMakerUnity2DProxy trigger delegate on the owner; tag / layer filters (None = any);
  // the event to the event target.
  const TRIGGER_HOOK = ['onTriggerEnter2D', 'onTriggerStay2D', 'onTriggerExit2D'];
  action('SendTrigger2DEvent', {
    enter(a) {
      a.hook = TRIGGER_HOOK[a.p.trigger || 0];
      a.fn = other => {
        const tag = a.none('collideTag') ? null : a.get('collideTag');
        if (!(other.go.tag === tag || a.none('collideTag') || !tag)) return;
        if (!(a.none('collideLayer') || other.go.layer === F(a, 'collideLayer'))) return;
        a.set('storeCollider', other.go);
        a.fsm.eventTo(a.target('eventTarget'), a.p.sendEvent);
      };
      P.proxyAdd(a.go, a.hook, a.fn);
    },
    exit(a) {
      if (a.fn) P.proxyRemove(a.go, a.hook, a.fn);
      a.fn = null;
    }
  });

  // TriggerEnterEvent (TriggerEnterEvent.cs / EventBase): OnTriggerEnter2D filtered by the 'Particle' tag, checkLayer
  // (0 = any), every checkTag and the excludeTags raises OnTriggerEntered, sends fsmEvent to fsmTarget (enabling it with
  // enableFsmOnSend) and, unless callEventOnExit, EventBase.ReceivedEvent; OnTriggerExit2D (unfiltered) raises
  // OnTriggerExited (+ ReceivedEvent with callEventOnExit). Before Activate (Start: the hero is in position in a running
  // fight; no scene transitions, so ShouldDelay is false) entries are queued and replayed newest first. readPersistent
  // (a PersistentBoolItem) is null on every exported instance. Physics messages reach it enabled or not (Unity).
  // The delegate lists are what TriggerEnterEventSubscribe adds to; c.receivedEvent = EventBase.ReceivedEvent.
  UR.component('TriggerEnterEvent', {
    extends: ['EventBase', 'MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      const layer = f.checkLayer;
      c.checkLayer = layer && typeof layer === 'object' ? layer.m_Bits ?? 0 : layer || 0;
      c.checkTags = f.checkTags || [];
      c.excludeTags = f.excludeTags || [];
      c.callEventOnExit = !!f.callEventOnExit;
      c.fsmEvent = f.fsmEvent || '';
      c.enableFsmOnSend = !!f.enableFsmOnSend;
      c.onTriggerEntered = [];
      c.onTriggerExited = [];
      c.onTriggerStayed = [];
      c.receivedEvent = [];
      c.active = false;
      c.enteredWhileInactive = [];
    },
    start(c) {
      if (c.active) return;
      c.active = true;
      const list = c.enteredWhileInactive;
      const seen = new Set();
      while (list.length) {
        const col = list.pop();
        if (!col._destroyed && !seen.has(col)) {
          seen.add(col);
          triggerEnter(c, col);
        }
      }
    },
    onDisable(c) {
      c.enteredWhileInactive.length = 0;
    },
    onTriggerEnter2D: triggerEnter,
    onTriggerExit2D(c, other) {
      if (!c.active) {
        const i = c.enteredWhileInactive.indexOf(other);
        if (i >= 0) c.enteredWhileInactive.splice(i, 1);
        return;
      }
      for (const fn of c.onTriggerExited.slice()) fn(other, c.go);
      if (c.callEventOnExit) for (const fn of c.receivedEvent.slice()) fn();
    },
    onTriggerStay2D(c, other) {
      if (c.active) for (const fn of c.onTriggerStayed.slice()) fn(other, c.go);
    }
  });
  function triggerEnter(c, other) {
    const go = other.go;
    if (go.compareTag('Particle') || (c.checkLayer !== 0 && ((c.checkLayer >>> 0) & (1 << go.layer)) === 0)) return;
    for (const t of c.checkTags) if (!go.compareTag(t)) return;
    for (const t of c.excludeTags) if (go.compareTag(t)) return;
    if (!c.active) {
      c.enteredWhileInactive.push(other);
      return;
    }
    for (const fn of c.onTriggerEntered.slice()) fn(other, c.go);
    const fsmC = c.fields.fsmTarget ? c.rt.ref(c.fields.fsmTarget, c.go) : null;
    if (fsmC && fsmC.fsm) {
      if (c.enableFsmOnSend && !fsmC.enabled) fsmC.setEnabled(true);
      fsmC.fsm.event(c.fsmEvent);
    }
    if (!c.callEventOnExit) for (const fn of c.receivedEvent.slice()) fn();
  }

  // TriggerEnterEventSubscribe: handlers on the TriggerEnterEvent's lists (stay only with a stayed event), removed on
  // exit; finishes in OnEnter.
  action('TriggerEnterEventSubscribe', {
    enter(a) {
      a.trig = a.none('trigger') ? null : a.get('trigger');
      const t = a.trig;
      if (t && t.onTriggerEntered) {
        a.onEnter = () => a.event(a.p.triggerEnteredEvent);
        a.onExit = () => a.event(a.p.triggerExitedEvent);
        t.onTriggerEntered.push(a.onEnter);
        t.onTriggerExited.push(a.onExit);
        if (a.p.triggerStayedEvent) {
          a.subbedStay = true;
          a.onStay = () => a.event(a.p.triggerStayedEvent);
          t.onTriggerStayed.push(a.onStay);
        }
      }
      a.finish();
    },
    exit(a) {
      const t = a.trig;
      if (!t || !t.onTriggerEntered) return;
      const drop = (list, fn) => {
        const i = list.lastIndexOf(fn);
        if (i >= 0) list.splice(i, 1);
      };
      drop(t.onTriggerEntered, a.onEnter);
      drop(t.onTriggerExited, a.onExit);
      if (a.subbedStay) {
        a.subbedStay = false;
        drop(t.onTriggerStayed, a.onStay);
      }
    }
  });

  // CheckTrackTriggerCount(V2): TrackTriggerObjects.InsideCount tested (Extensions.IntTest: Equal, LessThan, MoreThan,
  // LessThanOrEqual, MoreThanOrEqual) in OnEnter and each FixedUpdate.
  function insideCount(track) {
    if (!track) return 0;
    return track.insideCount ?? (track.inside ? track.inside.length : 0);
  }
  function intTest(v, test, n) {
    switch (test) {
      case 0: return v === n;
      case 1: return v < n;
      case 2: return v > n;
      case 3: return v <= n;
      case 4: return v >= n;
      default: return false;
    }
  }
  action('CheckTrackTriggerCount', {
    preprocess: fixedOn,
    enter(a) {
      const go = a.owner('target');
      a.track = null;
      if (go) {
        a.track = go.getComponent('TrackTriggerObjects');
        if (a.track) {
          if (!trackCheck(a, 'count', 'test')) {
            if (a.p.everyFrame !== false) return;
          } else a.event(a.p.successEvent);
        }
      }
      a.finish();
    },
    fixedUpdate(a) {
      if (a.p.everyFrame !== false && trackCheck(a, 'count', 'test')) a.event(a.p.successEvent);
    }
  });
  function trackCheck(a, countK, testK) {
    return !!a.track && intTest(insideCount(a.track), F(a, testK), F(a, countK));
  }
  action('CheckTrackTriggerCountV2', {
    preprocess: fixedOn,
    enter(a) {
      const go = a.owner('Target');
      a.track = null;
      if (go) {
        a.track = go.getComponent('TrackTriggerObjects');
        if (a.track) {
          trackState(a, trackCheck(a, 'Count', 'Test'));
          if (a.p.EveryFrame !== false) return;
        }
      }
      a.finish();
    },
    fixedUpdate(a) {
      trackState(a, trackCheck(a, 'Count', 'Test'));
    }
  });
  function trackState(a, v) {
    a.event(v ? a.p.SuccessEvent : a.p.FailEvent);
    a.set('SetBool', v);
  }

  // ---------------------------------------------------------------- noise / HealthManager
  // NoiseMaker.CreateNoise: the NoiseResponder / HeroPerformanceSingReaction listeners in range (layer of those
  // components; components that implement `onNoise(c, worldPos, inRange, intensity)` receive it).
  function createNoise(a, intensity) {
    const go = a.owner('From');
    if (go) {
      const o = V(a, 'LocalOrigin', 2);
      const p = go.transform.transformPoint([o[0], o[1], 0]);
      const r = F(a, 'Radius');
      const inRange = q => Math.hypot(q[0] - p[0], q[1] - p[1]) <= r;
      for (const g of a.rt.objects.values()) {
        if (!g.activeInHierarchy) continue;
        for (const c of g.components) if (c.enabled !== false && c.def && c.def.onNoise) c.def.onNoise(c, [p[0], p[1]], inRange, intensity);
      }
    }
    a.finish();
  }
  action('CreateNoise', { enter: a => createNoise(a, 0) });
  action('CreateNoiseV2', { enter: a => createNoise(a, F(a, 'Intensity')) });

  // HasTakenDamage: HealthManager.HasTakenDamage (set by TakeDamage, cleared by RefillHP).
  action('HasTakenDamage', {
    enter(a) {
      const go = a.owner('target');
      const hm = go && go.getComponent('HealthManager');
      if (hm) {
        const flag = !!hm.hasTakenDamage;
        if (!a.none('takenDamageBool')) a.set('takenDamageBool', flag);
        if (flag) a.fsm.eventTo(a.target('eventTarget'), a.p.takenDamageEvent);
      }
      a.finish();
    }
  });

  // DirectionalInvincibility: invincible, shielding the side the object faces (localScale.x > 0: xPositiveDirection),
  // updated on turns; OnExit clears both. Never finishes.
  action('DirectionalInvincibility', {
    enter(a) {
      const go = a.owner('target');
      a.tform = go ? go.transform : null;
      a.hm = go ? go.getComponent('HealthManager') : null;
      if (a.hm) a.hm.invincible = true;
      if (!a.tform || !a.hm) return;
      if (a.tform.localScale[0] > 0) {
        a.hm.invincibleFromDirection = F(a, 'xPositiveDirection');
        a.shieldingPositive = true;
      } else {
        a.hm.invincibleFromDirection = F(a, 'xNegativeDirection');
        a.shieldingPositive = false;
      }
    },
    update(a) {
      if (!a.tform || !a.hm) return;
      const x = a.tform.localScale[0];
      if (x > 0 && !a.shieldingPositive) {
        a.hm.invincibleFromDirection = F(a, 'xPositiveDirection');
        a.shieldingPositive = true;
      } else if (x < 0 && a.shieldingPositive) {
        a.hm.invincibleFromDirection = F(a, 'xNegativeDirection');
        a.shieldingPositive = false;
      }
    },
    exit(a) {
      if (!a.hm) return;
      a.hm.invincibleFromDirection = 0;
      a.hm.invincible = false;
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
