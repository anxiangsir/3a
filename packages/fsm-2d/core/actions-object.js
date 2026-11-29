// ============================================================================
// PlayMaker actions: GameObject / spawn / pool / transform / facing / position tweens, plus the components they need
// (PersonalObjectPool, iTween + iTweenFSMEvents, GuidComponent + GuidReferenceHolder).
// Ported from decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs (Assembly-CSharp); iTween / GuidReference /
// GuidManager / GuidComponent from Assembly-CSharp-firstpass (decompiled into
// .scratch/unity-runtime/FsmCore/decomp-extra/). Contract: local://unity-runtime-api.md §3.4. Owner: FsmCore.
// Load order: unity-runtime.js, actions-data.js (ThreeA.Fsm2D.EaseFsmAction), then this file.
//
// Conventions:
// - Absent params (paramsMissing) read as the Fsm* type's default; plain C# fields as their field initialiser
//   (or 0 / false).
// - Where the C# code would throw (NullReferenceException on a null GameObject / component), the JS throws at the
//   same point (TypeError) instead of inventing a guard: marked `// C# NRE` (the interpreter treats an action
//   exception like Unity: log, abort that method, continue).
// - Writes to a literal / None Fsm* field keep the value on the action (C# field object semantics): `put` / `val`.
// - C# float (32-bit) arithmetic is done in doubles.
// ============================================================================
(function () {
  'use strict';
  const U = (typeof window !== 'undefined' ? window : globalThis).ThreeA.Fsm2D ||
    (typeof require === 'function' ? require('./unity-runtime.js') : null);
  const M = U.math;
  const OWNER = 'FsmCore';
  const hasOwn = Object.prototype.hasOwnProperty;
  const E = U.EaseFsmAction;
  if (!E) throw new Error('actions-object.js: load actions-data.js (ThreeA.Fsm2D.EaseFsmAction) first');

  const SPACE_WORLD = 0; // UnityEngine.Space: World = 0, Self = 1
  const Q_ID = [0, 0, 0, 1];
  const EPSILON = 1.401298e-45; // Mathf.Epsilon

  function def(type, d) {
    d.owner = OWNER;
    return U.action(type, d);
  }

  // ---------------------------------------------------------------- param helpers
  function val(a, k) {
    return a._lit !== undefined && hasOwn.call(a._lit, k) ? a._lit[k] : a.get(k);
  }

  function put(a, k, v) {
    if (!a.set(k, v)) (a._lit || (a._lit = {}))[k] = v;
  }

  function F(a, k) {
    const v = val(a, k);
    return typeof v === 'number' ? v : 0;
  }

  function I(a, k) {
    const v = val(a, k);
    return typeof v === 'number' ? v | 0 : 0;
  }

  function B(a, k) {
    return val(a, k) === true;
  }

  function S(a, k) {
    const v = val(a, k);
    return v === null || v === undefined ? '' : String(v);
  }

  function V2(a, k) {
    const v = val(a, k);
    return Array.isArray(v) ? [v[0] || 0, v[1] || 0] : [0, 0];
  }

  function V3(a, k) {
    const v = val(a, k);
    return Array.isArray(v) ? [v[0] || 0, v[1] || 0, v[2] || 0] : [0, 0, 0];
  }

  function Q(a, k) {
    const v = val(a, k);
    return Array.isArray(v) ? [v[0] || 0, v[1] || 0, v[2] || 0, v[3] === undefined ? 1 : v[3]] : Q_ID.slice();
  }

  // FsmGameObject value (null for None / unset).
  function GO(a, k) {
    const v = val(a, k);
    return v instanceof U.GameObject ? v : null;
  }

  // Plain C# field: `dflt` = the field initialiser when the export lacks it.
  function field(a, k, dflt) {
    const v = a.get(k);
    return v === null || v === undefined ? dflt : v;
  }

  function flag(a, k, dflt = false) {
    return field(a, k, dflt) === true;
  }

  function everyFrame(a) {
    return a.get('everyFrame') === true;
  }

  function isWorld(a, k = 'space') {
    return field(a, k, 0) === SPACE_WORLD;
  }

  function spaceName(s) {
    return s === SPACE_WORLD ? 'World' : 'Self';
  }

  // Unity `obj != null` (destroyed objects compare equal to null).
  function alive(go) {
    return !!go && !go.destroyed;
  }

  function compAlive(c) {
    return !!c && !c._destroyed && !(c.go && c.go.destroyed);
  }

  function tfAlive(t) {
    return !!t && !t.go.destroyed;
  }

  // NamedVariable.Name of a Fsm* param ('' for literals / None).
  function varName(a, k) {
    const raw = a.p[k];
    if (raw && typeof raw === 'object') {
      if (typeof raw.var === 'string') return raw.var;
      if (typeof raw.global === 'string') return raw.global;
    }
    return '';
  }

  // Time.timeAsDouble (= Time.fixedTimeAsDouble inside FixedUpdate).
  function timeNow(rt) {
    return rt.time.inFixedStep ? rt.time.fixedTime : rt.time.time;
  }

  // ---------------------------------------------------------------- vector helpers (Vector3 = [x, y, z])
  const vadd = (p, q) => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
  const vsub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const vmul = (p, s) => [p[0] * s, p[1] * s, p[2] * s];
  const vlen = p => Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
  const vdist = (p, q) => vlen(vsub(p, q));
  const vcross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  // Vector3.Normalize: zero below kEpsilon (1e-5).
  function vnorm(p) {
    const l = vlen(p);
    return l > 1e-5 ? vmul(p, 1 / l) : [0, 0, 0];
  }
  // Vector3 == (approximate: sqrMagnitude of the difference < 9.99999944E-11)
  function veq(p, q) {
    const d = vsub(p, q);
    return d[0] * d[0] + d[1] * d[1] + d[2] * d[2] < 9.99999944e-11;
  }

  // Transform.DetachChildren (world pose kept)
  function detachChildren(go) {
    for (const t of go.transform.children.slice()) t.setParent(null, true);
  }

  // ============================================================================ GameObject
  // ActivateGameObject.cs
  function setActiveRecursively(go, state) {
    go.setActive(state);
    for (const t of go.transform.children.slice()) setActiveRecursively(t.go, state);
  }

  function doActivateGameObject(a) {
    const go = a.owner('gameObject');
    if (alive(go)) {
      if (B(a, 'recursive')) setActiveRecursively(go, B(a, 'activate'));
      else go.setActive(B(a, 'activate'));
      a.activatedGameObject = go;
    }
  }

  def('ActivateGameObject', {
    create(a) {
      a.activatedGameObject = null;
    },
    enter(a) {
      doActivateGameObject(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doActivateGameObject(a);
    },
    // resetOnExit sets the opposite of `activate` (an object that was already active is deactivated on exit).
    exit(a) {
      if (alive(a.activatedGameObject) && flag(a, 'resetOnExit')) {
        if (B(a, 'recursive')) setActiveRecursively(a.activatedGameObject, !B(a, 'activate'));
        else a.activatedGameObject.setActive(!B(a, 'activate'));
      }
    }
  });

  // ActivateGameObjectDelay.cs
  function doActivateGameObjectDelay(a) {
    const go = a.owner('gameObject');
    if (alive(go)) {
      a.initialActiveState = go.activeSelf;
      go.setActive(B(a, 'activate'));
      a.activatedGameObject = go;
      a.finish();
    }
  }

  def('ActivateGameObjectDelay', {
    create(a) {
      a.timer = 0;
      a.activatedGameObject = null;
      a.initialActiveState = false;
    },
    enter(a) {
      if (F(a, 'delay') <= 0) doActivateGameObjectDelay(a);
      else a.timer = F(a, 'delay');
    },
    update(a) {
      if (a.timer > 0) a.timer -= a.dt;
      else doActivateGameObjectDelay(a);
    },
    exit(a) {
      if (alive(a.activatedGameObject) && flag(a, 'resetOnExit')) a.activatedGameObject.setActive(a.initialActiveState);
    }
  });

  // ActivateAllChildren.cs
  def('ActivateAllChildren', {
    enter(a) {
      const go = GO(a, 'gameObject');
      if (alive(go)) {
        const activate = flag(a, 'activate', true);
        for (const t of go.transform.children.slice()) t.go.setActive(activate);
      }
      a.finish();
    }
  });

  // FindChild.cs: Transform.Find (paths allowed, inactive children included).
  def('FindChild', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const t = go.transform.find(S(a, 'childName'));
        put(a, 'storeResult', t ? t.go : null);
      }
      a.finish();
    }
  });

  // FindNamedChild.cs: the child name is the NAME of the storeResult variable.
  def('FindNamedChild', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const t = go.transform.find(varName(a, 'storeResult'));
        put(a, 'storeResult', t ? t.go : null);
      }
      a.finish();
    }
  });

  // FindGameObject.cs
  def('FindGameObject', {
    enter(a) {
      const name = S(a, 'objectName');
      const tag = a.has('withTag') ? S(a, 'withTag') : '';
      if (tag !== 'Untagged') {
        if (name !== '') {
          let found = null;
          for (const go of a.rt.findGameObjectsWithTag(tag)) {
            if (go.name === name) {
              found = go;
              break;
            }
          }
          put(a, 'store', found);
        } else put(a, 'store', a.rt.findWithTag(tag));
      } else put(a, 'store', a.rt.find(name));
      a.finish();
    }
  });

  // FindClosest.cs. FindObjectsOfType(GameObject) = every active GameObject (rt.objects order).
  // ActionHelpers.IsVisible: the object's Renderer `isVisible` (false without a renderer).
  function doFindClosest(a) {
    const from = a.owner('gameObject');
    const tag = S(a, 'withTag');
    const list = tag !== '' && tag !== 'Untagged'
      ? a.rt.findGameObjectsWithTag(tag)
      : [...a.rt.objects.values()].filter(g => g.activeInHierarchy);
    let best = null;
    let num = Infinity;
    for (const g of list) {
      if (B(a, 'ignoreOwner') && g === a.go) continue;
      if (B(a, 'mustBeVisible')) {
        const r = g.getComponent('Renderer');
        if (!(r && r.isVisible === true)) continue;
      }
      const d = vsub(from.transform.getPosition(), g.transform.getPosition()); // C# NRE when the GameObject is null
      const sq = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      if (sq < num) {
        num = sq;
        best = g;
      }
    }
    put(a, 'storeObject', best);
    if (!a.none('storeDistance')) put(a, 'storeDistance', Math.sqrt(num));
  }

  def('FindClosest', {
    enter(a) {
      doFindClosest(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doFindClosest(a);
    }
  });

  // GetParent.cs
  def('GetParent', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) put(a, 'storeResult', go.transform.parent ? go.transform.parent.go : null);
      else put(a, 'storeResult', null);
      a.finish();
    }
  });

  // GetGrandparent.cs (class GetGrandParent)
  def('GetGrandParent', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go) && go.transform.parent) {
        const gp = go.transform.parent.parent;
        put(a, 'storeResult', gp ? gp.go : null);
      } else put(a, 'storeResult', null);
      a.finish();
    }
  });

  // GetGrandparent.cs (class GetGrandparent)
  def('GetGrandparent', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go) && go.transform.parent && go.transform.parent.parent) put(a, 'storeResult', go.transform.parent.parent.go);
      else put(a, 'storeResult', null);
      a.finish();
    }
  });

  // GetOwner.cs
  def('GetOwner', {
    enter(a) {
      put(a, 'storeGameObject', a.go);
      a.finish();
    }
  });

  // GetRandomChild.cs: Random.Range(0, childCount) (int, exclusive max).
  def('GetRandomChild', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const n = go.transform.childCount;
        if (n !== 0) put(a, 'storeResult', go.transform.getChild(a.rt.rangeInt(0, n)).go);
      }
      a.finish();
    }
  });

  // GetChild.cs: depth-first search by name and/or tag.
  function getChildByName(root, name, tag) {
    if (!alive(root)) return null;
    for (const t of root.transform.children) {
      if (name !== '') {
        if (t.go.name === name) {
          if (tag === '') return t.go;
          if (t.go.tag === tag) return t.go;
        }
      } else if (tag !== '' && t.go.tag === tag) return t.go;
      const found = getChildByName(t.go, name, tag);
      if (found) return found;
    }
    return null;
  }

  def('GetChild', {
    enter(a) {
      put(a, 'storeResult', getChildByName(a.owner('gameObject'), S(a, 'childName'), S(a, 'withTag')));
      a.finish();
    }
  });

  // GetChildCount.cs
  def('GetChildCount', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) put(a, 'storeResult', go.transform.childCount);
      a.finish();
    }
  });

  // GetChildNum.cs
  def('GetChildNum', {
    enter(a) {
      const go = a.owner('gameObject');
      const i = I(a, 'childIndex');
      put(a, 'store', !alive(go) || go.transform.childCount === 0 || i < 0 ? null : go.transform.getChild(i % go.transform.childCount).go);
      a.finish();
    }
  });

  // GetRoot.cs
  def('GetRoot', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) put(a, 'storeRoot', go.transform.root.go);
      a.finish();
    }
  });

  // GetName.cs
  function doGetName(a) {
    const go = GO(a, 'gameObject');
    put(a, 'storeName', alive(go) ? go.name : '');
  }

  def('GetName', {
    enter(a) {
      doGetName(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetName(a);
    }
  });

  // GetTag.cs
  function doGetTag(a) {
    const go = GO(a, 'gameObject');
    if (alive(go)) put(a, 'storeResult', go.tag);
  }

  def('GetTag', {
    enter(a) {
      doGetTag(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetTag(a);
    }
  });

  // GetLayer.cs
  function doGetLayer(a) {
    const go = GO(a, 'gameObject');
    if (alive(go)) put(a, 'storeResult', go.layer);
  }

  def('GetLayer', {
    enter(a) {
      doGetLayer(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetLayer(a);
    }
  });

  // SetName.cs
  def('SetName', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) go.name = S(a, 'name');
      a.finish();
    }
  });

  // SetTag.cs
  def('SetTag', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) go.tag = S(a, 'tag');
      a.finish();
    }
  });

  // SetParent.cs: Transform.parent setter = SetParent(parent, worldPositionStays: true).
  def('SetParent', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const p = GO(a, 'parent');
        go.transform.setParent(alive(p) ? p.transform : null, true);
        if (B(a, 'resetLocalPosition')) go.transform.setLocalPosition([0, 0, 0]);
        if (B(a, 'resetLocalRotation')) go.transform.setLocalRotation(Q_ID);
      }
      a.finish();
    }
  });

  // SetTransformParent.cs: Transform.SetParent(parent, worldPositionStays).
  def('SetTransformParent', {
    enter(a) {
      const go = a.owner('gameObject');
      const p = GO(a, 'parent');
      if (alive(go)) go.transform.setParent(alive(p) ? p.transform : null, B(a, 'worldPositionStays'));
      a.finish();
    }
  });

  // SetLayer.cs (plain int field)
  def('SetLayer', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) go.layer = field(a, 'layer', 0);
      a.finish();
    }
  });

  // GetGuidReferenceHolderGameObject.cs
  def('GetGuidReferenceHolderGameObject', {
    enter(a) {
      const holder = a.owner('Target').getComponent('GuidReferenceHolder'); // C# NRE when Target is null
      put(a, 'StoreGameObject', guidHolderReferenced(holder)); // C# NRE without a GuidReferenceHolder
      a.finish();
    }
  });

  // ============================================================================ create / destroy / pool
  // Spawn point resolution shared by CreateEmptyObject / CreateObject / SpawnObjectFromGlobalPool(+Delay):
  // position = spawnPoint.position (+ position unless None), euler = rotation unless None else spawnPoint.eulerAngles;
  // without a spawn point: position / rotation unless None, else `dfltEuler`.
  function spawnPose(a, dfltEuler) {
    let pos = [0, 0, 0];
    let euler = dfltEuler.slice();
    const sp = GO(a, 'spawnPoint');
    if (alive(sp)) {
      pos = sp.transform.getPosition();
      if (!a.none('position')) pos = vadd(pos, V3(a, 'position'));
      euler = !a.none('rotation') ? V3(a, 'rotation') : sp.transform.getEulerAngles();
    } else {
      if (!a.none('position')) pos = V3(a, 'position');
      if (!a.none('rotation')) euler = V3(a, 'rotation');
    }
    return { pos, euler };
  }

  // BlackThreadState.HandleDamagerSpawn: visual only (EnableKeyword("BLACKTHREAD") on the spawned damager's
  // tk2dSprites when the owner is visibly threaded); forwarded to a renderer-side implementation when one exists.
  function handleDamagerSpawn(owner, spawned) {
    if (U.BlackThreadState && U.BlackThreadState.handleDamagerSpawn) U.BlackThreadState.handleDamagerSpawn(owner, spawned);
  }

  // CreateEmptyObject.cs
  def('CreateEmptyObject', {
    enter(a) {
      const tpl = GO(a, 'gameObject');
      const { pos, euler } = spawnPose(a, [0, 0, 0]);
      let created;
      if (alive(tpl) || (tpl && tpl.isPrefabAsset)) {
        created = a.rt.instantiate(tpl); // Object.Instantiate(original)
        put(a, 'storeObject', created);
      } else {
        created = a.rt.createObject('EmptyObjectFromNull');
        put(a, 'storeObject', created);
      }
      if (created) {
        created.transform.setPosition(pos);
        created.transform.setEulerAngles(euler);
      }
      a.finish();
    }
  });

  // CreateObject.cs: Object.Instantiate(original, position, Quaternion.Euler(euler)).
  def('CreateObject', {
    enter(a) {
      const tpl = GO(a, 'gameObject');
      if (tpl && (tpl.isPrefabAsset || !tpl.destroyed)) {
        const { pos, euler } = spawnPose(a, [0, 0, 0]);
        put(a, 'storeObject', a.rt.instantiate(tpl, { position: pos, rotation: M.quatFromEuler(euler) }));
      }
      a.finish();
    }
  });

  // DestroySelf.cs
  def('DestroySelf', {
    enter(a) {
      if (alive(a.go)) {
        if (B(a, 'detachChildren')) detachChildren(a.go);
        a.rt.destroy(a.go);
      }
      a.finish();
    }
  });

  // DestroyObject.cs (children detached after the deferred Destroy call, as in the source)
  def('DestroyObject', {
    enter(a) {
      const go = GO(a, 'gameObject');
      if (alive(go)) {
        if (F(a, 'delay') <= 0) a.rt.destroy(go);
        else a.rt.destroy(go, F(a, 'delay'));
        if (B(a, 'detachChildren')) detachChildren(go);
      }
      a.finish();
    }
  });

  // DestroyComponent.cs: GetComponent(type by name); missing -> LogError.
  def('DestroyComponent', {
    create(a) {
      a.aComponent = null;
    },
    enter(a) {
      const go = a.owner('gameObject');
      a.aComponent = go.getComponent(S(a, 'component')); // C# NRE when the GameObject is null
      if (!a.aComponent) a.rt.warn(`[DestroyComponent] No such component: ${S(a, 'component')}`);
      else a.rt.destroy(a.aComponent);
      a.finish();
    }
  });

  // AddComponent.cs
  def('AddComponent', {
    create(a) {
      a.addedComponent = null;
    },
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        a.addedComponent = go.addComponent(S(a, 'component'), {});
        put(a, 'storeComponent', a.addedComponent);
        if (!a.addedComponent) a.rt.warn(`[AddComponent] Can't add component: ${S(a, 'component')}`);
      }
      a.finish();
    },
    exit(a) {
      if (B(a, 'removeOnExit') && compAlive(a.addedComponent)) a.rt.destroy(a.addedComponent);
    }
  });

  // RecycleSelf.cs: ObjectPoolExtensions.Recycle -> ObjectPool.Recycle.
  def('RecycleSelf', {
    enter(a) {
      if (alive(a.go)) a.rt.pool.recycle(a.go);
      a.finish();
    }
  });

  // RecycleObject.cs
  def('RecycleObject', {
    enter(a) {
      const go = GO(a, 'gameObject');
      if (alive(go)) a.rt.pool.recycle(go);
      a.finish();
    }
  });

  function spawnable(go) {
    return !!go && (go.isPrefabAsset || !go.destroyed);
  }

  // SpawnObjectFromGlobalPool.cs: Awake ensures one pooled instance (PersonalObjectPool on the owner);
  // prefab.Spawn(position) (= ObjectPool.Spawn(prefab, null, position, identity)), then eulerAngles.
  def('SpawnObjectFromGlobalPool', {
    awake(a) {
      const prefab = GO(a, 'gameObject');
      if (spawnable(prefab)) PersonalObjectPool.ensurePooledInScene(a.go, prefab, 1);
    },
    enter(a) {
      const prefab = GO(a, 'gameObject');
      if (spawnable(prefab)) {
        const { pos, euler } = spawnPose(a, [0, 0, 0]);
        const go = a.rt.pool.spawn(prefab, null, pos, Q_ID);
        go.transform.setEulerAngles(euler);
        put(a, 'storeObject', go);
        handleDamagerSpawn(a.go, go);
      }
      a.finish();
    }
  });

  // SpawnObjectFromGlobalPoolDelay.cs: timer = Random.Range(delayMin, delayMax) (float); prefab.Spawn() then
  // position / eulerAngles; finishes after the spawn attempt.
  def('SpawnObjectFromGlobalPoolDelay', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      a.timer = a.rt.range(F(a, 'delayMin'), F(a, 'delayMax'));
    },
    update(a) {
      if (a.timer > 0) {
        a.timer -= a.dt;
        return;
      }
      const prefab = GO(a, 'gameObject');
      if (spawnable(prefab)) {
        const { pos, euler } = spawnPose(a, [0, 0, 0]);
        const go = a.rt.pool.spawn(prefab, null, [0, 0, 0], Q_ID);
        go.transform.setPosition(pos);
        go.transform.setEulerAngles(euler);
        put(a, 'storeObject', go);
        handleDamagerSpawn(a.go, go);
      }
      a.finish();
    }
  });

  // SpawnObjectFromGlobalPoolOverTime.cs: default euler is Vector3.up; Spawn(position, Quaternion.Euler(euler)).
  def('SpawnObjectFromGlobalPoolOverTime', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      a.timer = 0;
    },
    update(a) {
      a.timer += a.dt;
      if (!(a.timer >= F(a, 'frequency'))) return;
      a.timer -= F(a, 'frequency');
      const prefab = GO(a, 'gameObject');
      if (!spawnable(prefab)) return;
      const { pos, euler } = spawnPose(a, [0, 1, 0]);
      const go = a.rt.pool.spawn(prefab, null, pos, M.quatFromEuler(euler));
      handleDamagerSpawn(a.go, go);
    }
  });

  // ============================================================================ position
  // GetPosition.cs
  function doGetPosition(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const v = isWorld(a) ? go.transform.getPosition() : go.transform.localPosition.slice();
    put(a, 'vector', v);
    put(a, 'x', v[0]);
    put(a, 'y', v[1]);
    put(a, 'z', v[2]);
  }

  def('GetPosition', {
    enter(a) {
      doGetPosition(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetPosition(a);
    }
  });

  // GetPosition2D.cs (classes GetPosition2D: `vector`, GetPosition2d: `vector_2d`)
  function getPosition2DDef(vectorField) {
    const run = a => {
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const v = isWorld(a) ? go.transform.getPosition() : go.transform.localPosition;
      put(a, vectorField, [v[0], v[1]]);
      put(a, 'x', v[0]);
      put(a, 'y', v[1]);
    };
    return {
      enter(a) {
        run(a);
        if (!everyFrame(a)) a.finish();
      },
      update(a) {
        run(a);
      }
    };
  }
  def('GetPosition2D', getPosition2DDef('vector'));
  def('GetPosition2d', getPosition2DDef('vector_2d'));

  // Shared everyFrame / lateUpdate pattern of SetPosition, SetPosition2d, SetRotation (OnPreprocess sets
  // HandleLateUpdate; OnEnter only acts when neither everyFrame nor lateUpdate).
  function lateUpdatePattern(run) {
    return {
      preprocess(a) {
        if (a.get('lateUpdate') === true) a.fsm.handleLateUpdate = true;
      },
      enter(a) {
        if (!everyFrame(a) && a.get('lateUpdate') !== true) {
          run(a);
          a.finish();
        }
      },
      update(a) {
        if (a.get('lateUpdate') !== true) run(a);
      },
      lateUpdate(a) {
        if (a.get('lateUpdate') === true) run(a);
        if (!everyFrame(a)) a.finish();
      }
    };
  }

  // SetPosition.cs
  def('SetPosition', lateUpdatePattern(a => {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const t = go.transform;
    const world = isWorld(a);
    const v = a.none('vector') ? (world ? t.getPosition() : t.localPosition.slice()) : V3(a, 'vector');
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    if (!a.none('z')) v[2] = F(a, 'z');
    if (world) t.setPosition(v);
    else t.setLocalPosition(v);
  }));

  // SetPosition2D.cs (class SetPosition2D): Vector wins over X / Y; Extensions.SetPosition2D keeps z.
  function doSetPosition2DCap(a) {
    const go = a.owner('GameObject');
    if (!alive(go)) return;
    const t = go.transform;
    const world = isWorld(a, 'Space');
    const cur = world ? t.getPosition() : t.localPosition;
    const p = !a.none('Vector') ? V2(a, 'Vector') : [a.none('X') ? cur[0] : F(a, 'X'), a.none('Y') ? cur[1] : F(a, 'Y')];
    if (world) t.setPosition([p[0], p[1], t.getPosition()[2]]);
    else t.setLocalPosition([p[0], p[1], t.localPosition[2]]);
  }

  def('SetPosition2D', {
    enter(a) {
      doSetPosition2DCap(a);
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update(a) {
      doSetPosition2DCap(a);
    }
  });

  // SetPosition2D.cs (class SetPosition2d)
  def('SetPosition2d', lateUpdatePattern(a => {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const t = go.transform;
    const world = isWorld(a);
    let v;
    if (!a.none('vector')) v = V2(a, 'vector');
    else {
      const c = world ? t.getPosition() : t.localPosition;
      v = [c[0], c[1]];
    }
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    if (world) t.setPosition([v[0], v[1], t.getPosition()[2]]);
    else t.setLocalPosition([v[0], v[1], t.localPosition[2]]);
  }));

  // SetPositionToObject.cs
  function doSetPositionToObject(a) {
    const go = a.owner('gameObject');
    const target = GO(a, 'targetObject');
    if (!alive(go) || a.none('targetObject') || !alive(target)) return;
    let p = target.transform.getPosition();
    if (!a.none('xOffset')) p = [p[0] + F(a, 'xOffset'), p[1], p[2]];
    if (!a.none('yOffset')) p = [p[0], p[1] + F(a, 'yOffset'), p[2]];
    if (!a.none('zOffset')) p = [p[0], p[1], p[2] + F(a, 'zOffset')];
    if (!a.none('overrideZ')) p = [p[0], p[1], F(a, 'overrideZ')];
    go.transform.setPosition(p);
  }

  def('SetPositionToObject', {
    enter(a) {
      doSetPositionToObject(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (everyFrame(a)) doSetPositionToObject(a);
    }
  });

  // SetPositionToObject2D.cs (keeps the moved object's world z)
  function doSetPositionToObject2D(a) {
    const go = a.owner('gameObject');
    const target = GO(a, 'targetObject');
    if (!alive(go) || a.none('targetObject') || !alive(target)) return;
    let p = target.transform.getPosition();
    if (!a.none('xOffset')) p = [p[0] + F(a, 'xOffset'), p[1], p[2]];
    if (!a.none('yOffset')) p = [p[0], p[1] + F(a, 'yOffset'), p[2]];
    go.transform.setPosition([p[0], p[1], go.transform.getPosition()[2]]);
  }

  def('SetPositionToObject2D', {
    enter(a) {
      doSetPositionToObject2D(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (everyFrame(a)) doSetPositionToObject2D(a);
    }
  });

  // ============================================================================ rotation
  // GetRotation.cs
  function doGetRotation(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    let e;
    if (isWorld(a)) {
      put(a, 'quaternion', go.transform.getRotation().slice());
      e = go.transform.getEulerAngles();
    } else {
      e = go.transform.localEulerAngles;
      put(a, 'quaternion', M.quatFromEuler(e));
    }
    put(a, 'vector', e);
    put(a, 'xAngle', e[0]);
    put(a, 'yAngle', e[1]);
    put(a, 'zAngle', e[2]);
  }

  def('GetRotation', {
    enter(a) {
      doGetRotation(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetRotation(a);
    }
  });

  // SetRotation.cs / SetRotationDelay.cs DoSetRotation
  function doSetRotation(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const self = !isWorld(a);
    let e;
    if (a.none('quaternion')) {
      if (a.none('vector')) e = self ? go.transform.localEulerAngles : go.transform.getEulerAngles();
      else e = V3(a, 'vector');
    } else e = M.eulerFromQuat(Q(a, 'quaternion'));
    if (!a.none('xAngle')) e[0] = F(a, 'xAngle');
    if (!a.none('yAngle')) e[1] = F(a, 'yAngle');
    if (!a.none('zAngle')) e[2] = F(a, 'zAngle');
    if (self) go.transform.setLocalEulerAngles(e);
    else go.transform.setEulerAngles(e);
  }

  def('SetRotation', lateUpdatePattern(doSetRotation));

  def('SetRotationDelay', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      a.timer = 0;
    },
    update(a) {
      if (a.timer < F(a, 'delay')) {
        a.timer += a.dt;
        return;
      }
      doSetRotation(a);
      a.finish();
    }
  });

  // SetRandomRotation.cs: Random.Range(0, 360) is the int overload.
  def('SetRandomRotation', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const e = go.transform.localEulerAngles;
        if (B(a, 'x')) e[0] = a.rt.rangeInt(0, 360);
        if (B(a, 'y')) e[1] = a.rt.rangeInt(0, 360);
        if (B(a, 'z')) e[2] = a.rt.rangeInt(0, 360);
        go.transform.setLocalEulerAngles(e);
      }
      a.finish();
    }
  });

  // ============================================================================ scale
  // GetScale.cs (World = lossyScale)
  function doGetScale(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const s = isWorld(a) ? go.transform.lossyScale : go.transform.localScale.slice();
    put(a, 'vector', s);
    put(a, 'xScale', s[0]);
    put(a, 'yScale', s[1]);
    put(a, 'zScale', s[2]);
  }

  def('GetScale', {
    enter(a) {
      doGetScale(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetScale(a);
    }
  });

  // SetScale.cs: OnEnter always sets (even with lateUpdate).
  function doSetScale(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const s = a.none('vector') ? go.transform.localScale.slice() : V3(a, 'vector');
    if (!a.none('x')) s[0] = F(a, 'x');
    if (!a.none('y')) s[1] = F(a, 'y');
    if (!a.none('z')) s[2] = F(a, 'z');
    go.transform.setLocalScale(s);
  }

  def('SetScale', {
    preprocess(a) {
      if (a.get('lateUpdate') === true) a.fsm.handleLateUpdate = true;
    },
    enter(a) {
      doSetScale(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (a.get('lateUpdate') !== true) doSetScale(a);
    },
    lateUpdate(a) {
      if (a.get('lateUpdate') === true) doSetScale(a);
      if (!everyFrame(a)) a.finish();
    }
  });

  function flipScaleOf(a, go) {
    if (!alive(go)) return;
    const s = go.transform.localScale.slice();
    if (a.get('flipHorizontally') === true) s[0] = -s[0];
    if (a.get('flipVertically') === true) s[1] = -s[1];
    go.transform.setLocalScale(s);
  }

  // FlipScale.cs (no OnPreprocess: OnLateUpdate only runs when another action enabled HandleLateUpdate)
  def('FlipScale', {
    enter(a) {
      flipScaleOf(a, a.owner('gameObject'));
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (a.get('lateUpdate') !== true) flipScaleOf(a, a.owner('gameObject'));
    },
    lateUpdate(a) {
      if (a.get('lateUpdate') === true) flipScaleOf(a, a.owner('gameObject'));
      if (!everyFrame(a)) a.finish();
    }
  });

  // FlipScaleDelay.cs
  def('FlipScaleDelay', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      a.timer = 0;
    },
    update(a) {
      if (a.timer < F(a, 'delay')) {
        a.timer += a.dt;
        return;
      }
      if (B(a, 'checkBool') || a.none('checkBool')) {
        if (B(a, 'checkBool')) put(a, 'checkBool', false);
        flipScaleOf(a, a.owner('gameObject'));
      }
      a.finish();
    }
  });

  // FlipScaleOnExit.cs
  def('FlipScaleOnExit', {
    exit(a) {
      flipScaleOf(a, a.owner('gameObject'));
    }
  });

  // RandomlyFlipScale.cs: a null target returns before Finish (the action then stays active).
  def('RandomlyFlipScale', {
    enter(a) {
      if (a.rt.random() >= 0.5) {
        const go = a.owner('gameObject');
        if (!alive(go)) return;
        const s = go.transform.localScale;
        go.transform.setLocalScale([-s[0], s[1], s[2]]);
      }
      a.finish();
    }
  });

  // MatchScaleSign.cs
  function doMatchScaleSign(a) {
    const t = a.target_.transform;
    const lossy = t.lossyScale;
    const other = GO(a, 'MatchTo').transform.lossyScale; // C# NRE when MatchTo became null (EveryFrame)
    const s = t.localScale.slice();
    if ((lossy[0] > 0 && other[0] < 0) || (lossy[0] < 0 && other[0] > 0)) s[0] = -s[0];
    if ((lossy[1] > 0 && other[1] < 0) || (lossy[1] < 0 && other[1] > 0)) s[1] = -s[1];
    t.setLocalScale(s);
  }

  def('MatchScaleSign', {
    create(a) {
      a.target_ = null; // C# private `target`
    },
    enter(a) {
      a.target_ = a.owner('Target');
      if (alive(a.target_) && alive(GO(a, 'MatchTo'))) doMatchScaleSign(a);
      else a.finish();
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update(a) {
      doMatchScaleSign(a);
    }
  });

  // ============================================================================ translate / rotate / jitter
  // Translate.cs / Rotate.cs: OnPreprocess sets HandleFixedUpdate / HandleLateUpdate; Reset defaults
  // everyFrame = true (field initialiser for absent fields: none, so false).
  function moveRotatePattern(xk, yk, zk, perSecondDflt, apply) {
    const run = a => {
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const v = a.none('vector') ? [F(a, xk), F(a, yk), F(a, zk)] : V3(a, 'vector');
      if (!a.none(xk)) v[0] = F(a, xk);
      if (!a.none(yk)) v[1] = F(a, yk);
      if (!a.none(zk)) v[2] = F(a, zk);
      const space = spaceName(field(a, 'space', 0));
      if (!flag(a, 'perSecond', perSecondDflt)) apply(go.transform, v, space);
      else apply(go.transform, vmul(v, a.dt), space);
    };
    const late = a => a.get('lateUpdate') === true;
    const fixed = a => a.get('fixedUpdate') === true;
    return {
      preprocess(a) {
        if (fixed(a)) a.fsm.handleFixedUpdate = true;
        if (late(a)) a.fsm.handleLateUpdate = true;
      },
      enter(a) {
        if (!everyFrame(a) && !late(a) && !fixed(a)) {
          run(a);
          a.finish();
        }
      },
      update(a) {
        if (!late(a) && !fixed(a)) run(a);
      },
      lateUpdate(a) {
        if (late(a)) run(a);
        if (!everyFrame(a)) a.finish();
      },
      fixedUpdate(a) {
        if (fixed(a)) run(a);
        if (!everyFrame(a)) a.finish();
      }
    };
  }

  def('Translate', moveRotatePattern('x', 'y', 'z', false, (t, v, space) => t.translate(v, space)));
  def('Rotate', moveRotatePattern('xAngle', 'yAngle', 'zAngle', false, (t, v, space) => t.rotate(v, space)));

  // TranslateRandom.cs: Random.Range(float) per axis x, y, z.
  def('TranslateRandom', {
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const lo = V3(a, 'translateMin'), hi = V3(a, 'translateMax');
        const v = [a.rt.range(lo[0], hi[0]), a.rt.range(lo[1], hi[1]), a.rt.range(lo[2], hi[2])];
        go.transform.translate(v, spaceName(field(a, 'space', 0)));
      }
      a.finish();
    }
  });

  // ObjectJitter.cs: FixedUpdate; Translate(x, y, z) is Space.Self.
  function doObjectJitter(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    if (F(a, 'limitFps') > 0) {
      const now = timeNow(a.rt);
      if (now < a.nextUpdateTime) return;
      a.nextUpdateTime = now + 1 / F(a, 'limitFps');
    }
    const x = F(a, 'x'), y = F(a, 'y'), z = F(a, 'z');
    if (B(a, 'allowMovement')) {
      const dx = a.rt.range(-x, x), dy = a.rt.range(-y, y), dz = a.rt.range(-z, z);
      go.transform.translate([dx, dy, dz], 'Self');
      return;
    }
    const px = a.startX + a.rt.range(-x, x);
    const py = a.startY + a.rt.range(-y, y);
    const pz = a.startZ + a.rt.range(-z, z);
    go.transform.setPosition([px, py, pz]);
  }

  def('ObjectJitter', {
    create(a) {
      a.startX = 0;
      a.startY = 0;
      a.startZ = 0;
      a.nextUpdateTime = 0;
    },
    preprocess(a) {
      a.fsm.handleFixedUpdate = true;
    },
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        const p = go.transform.getPosition();
        a.startX = p[0];
        a.startY = p[1];
        a.startZ = p[2];
        if (F(a, 'x') === 0 && F(a, 'y') === 0) a.finish();
      }
    },
    fixedUpdate(a) {
      doObjectJitter(a);
    },
    exit(a) {
      if (!B(a, 'allowMovement')) {
        const go = a.owner('gameObject');
        if (alive(go)) go.transform.setPosition([a.startX, a.startY, a.startZ]);
      }
    }
  });

  // CameraRenderHooks (CameraPreCull / CameraPostRender events): `rt.cameraRenderHooks.preCull` / `.postRender`
  // (runtime-owned arrays of fn(cameraSource)); the renderer calls them around drawing a frame with 'MainCamera'.
  function cameraRenderHooks(rt) {
    return rt.cameraRenderHooks;
  }

  function removeLast(list, fn) {
    const i = list.lastIndexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }

  // ObjectJitterOnRender.cs: the jittered local position only exists between pre-cull and post-render.
  function jitterOnRenderUpdate(a) {
    if (F(a, 'LimitFps') > 0) {
      const now = timeNow(a.rt);
      if (now < a.nextUpdateTime) return;
      a.nextUpdateTime = now + 1 / F(a, 'LimitFps');
    }
    const x = F(a, 'X'), y = F(a, 'Y'), z = F(a, 'Z');
    const dx = a.rt.range(-x, x), dy = a.rt.range(-y, y), dz = a.rt.range(-z, z);
    a.targetPos = vadd(a.initialPos, [dx, dy, dz]);
  }

  def('ObjectJitterOnRender', {
    create(a) {
      a.go_ = null; // C# private `go`
      a.initialPos = [0, 0, 0];
      a.preCullPos = [0, 0, 0];
      a.targetPos = [0, 0, 0];
      a.nextUpdateTime = 0;
      a.onPreCull = source => {
        if (source === 'MainCamera' && !(a.rt.time.timeScale <= EPSILON)) {
          const t = a.go_.transform;
          a.preCullPos = t.localPosition.slice();
          t.setLocalPosition(a.targetPos);
        }
      };
      a.onPostRender = source => {
        if (source === 'MainCamera' && !(a.rt.time.timeScale <= EPSILON)) {
          a.go_.transform.setLocalPosition(a.preCullPos);
          a.initialPos = a.preCullPos;
        }
      };
    },
    enter(a) {
      a.go_ = a.owner('Target');
      if (!alive(a.go_)) {
        a.finish();
        return;
      }
      a.initialPos = a.go_.transform.localPosition.slice();
      jitterOnRenderUpdate(a);
      const hooks = cameraRenderHooks(a.rt);
      hooks.preCull.push(a.onPreCull);
      hooks.postRender.push(a.onPostRender);
    },
    update(a) {
      jitterOnRenderUpdate(a);
    },
    exit(a) {
      const hooks = cameraRenderHooks(a.rt);
      removeLast(hooks.preCull, a.onPreCull);
      removeLast(hooks.postRender, a.onPostRender);
    }
  });

  // ClampPosition.cs (OnLateUpdate clamps twice with lateUpdate, as in the source)
  function doClampPosition(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const t = go.transform;
    const world = isWorld(a);
    const v = world ? t.getPosition() : t.localPosition.slice();
    if (!a.none('minX')) v[0] = Math.max(F(a, 'minX'), v[0]);
    if (!a.none('maxX')) v[0] = Math.min(F(a, 'maxX'), v[0]);
    if (!a.none('minY')) v[1] = Math.max(F(a, 'minY'), v[1]);
    if (!a.none('maxY')) v[1] = Math.min(F(a, 'maxY'), v[1]);
    if (!a.none('minZ')) v[2] = Math.max(F(a, 'minZ'), v[2]);
    if (!a.none('maxZ')) v[2] = Math.min(F(a, 'maxZ'), v[2]);
    if (world) t.setPosition(v);
    else t.setLocalPosition(v);
  }

  def('ClampPosition', {
    preprocess(a) {
      if (a.get('lateUpdate') === true) a.fsm.handleLateUpdate = true;
    },
    enter(a) {
      if (!everyFrame(a) && a.get('lateUpdate') !== true) {
        doClampPosition(a);
        a.finish();
      }
    },
    update(a) {
      if (a.get('lateUpdate') !== true) doClampPosition(a);
    },
    lateUpdate(a) {
      doClampPosition(a);
      if (a.get('lateUpdate') === true) doClampPosition(a);
      if (!everyFrame(a)) a.finish();
    }
  });

  // ============================================================================ position checks
  // CheckXPosition.cs / CheckYPosition.cs / CheckYPositionV2.cs (`withBools`: the V2 / X variants' bool stores)
  function positionCheckDef(axis, withBools) {
    const run = a => {
      if (!a.none('activeBool') && !B(a, 'activeBool')) return;
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const space = field(a, 'space', 0);
      let num = 0;
      if (space === SPACE_WORLD) num = go.transform.getPosition()[axis];
      if (space === 1) num = go.transform.localPosition[axis];
      const num2 = F(a, 'compareTo') + F(a, 'compareToOffset');
      if (Math.abs(num - num2) <= F(a, 'tolerance')) {
        a.event(a.get('equal'));
        if (withBools) {
          put(a, 'equalBool', true);
          put(a, 'greaterThanBool', false);
          put(a, 'lessThanBool', false);
        }
      } else if (num < num2) {
        a.event(a.get('lessThan'));
        if (withBools) {
          put(a, 'equalBool', false);
          put(a, 'greaterThanBool', false);
          put(a, 'lessThanBool', true);
        }
      } else if (num > num2) {
        a.event(a.get('greaterThan'));
        if (withBools) {
          put(a, 'equalBool', false);
          put(a, 'greaterThanBool', true);
          put(a, 'lessThanBool', false);
        }
      }
    };
    return {
      enter(a) {
        run(a);
        if (!everyFrame(a)) a.finish();
      },
      update(a) {
        run(a);
      }
    };
  }
  def('CheckXPosition', positionCheckDef(0, true));
  def('CheckYPosition', positionCheckDef(1, false));
  def('CheckYPositionV2', positionCheckDef(1, true));

  // CheckTargetDirection.cs
  function doCheckDirection(a) {
    const target = GO(a, 'target');
    if (!alive(target)) return;
    const self = a.self_; // C# NRE below when the owner target is null
    const sp = self.transform.getPosition();
    const num = sp[0] + F(a, 'selfOffsetX');
    const num2 = sp[1] + F(a, 'selfOffsetY');
    const tp = target.transform.getPosition();
    const x = tp[0], y = tp[1];
    if (a.get('reverseIfNegativeScale') === true && self.transform.localScale[0] < 0) {
      if (num < x) {
        a.event(a.get('leftEvent'));
        put(a, 'leftBool', true);
      } else put(a, 'leftBool', false);
      if (num >= x) {
        a.event(a.get('rightEvent'));
        put(a, 'rightBool', true);
      } else put(a, 'rightBool', false);
    } else {
      if (num <= x) {
        a.event(a.get('rightEvent'));
        put(a, 'rightBool', true);
      } else put(a, 'rightBool', false);
      if (num > x) {
        a.event(a.get('leftEvent'));
        put(a, 'leftBool', true);
      } else put(a, 'leftBool', false);
    }
    if (num2 <= y) {
      a.event(a.get('aboveEvent'));
      put(a, 'aboveBool', true);
    } else put(a, 'aboveBool', false);
    if (num2 > y) {
      a.event(a.get('belowEvent'));
      put(a, 'belowBool', true);
    } else put(a, 'belowBool', false);
  }

  def('CheckTargetDirection', {
    create(a) {
      a.self_ = null;
    },
    enter(a) {
      a.self_ = a.owner('gameObject');
      let finished = false;
      if (!alive(GO(a, 'target'))) {
        a.finish();
        finished = true;
      }
      doCheckDirection(a);
      if (!finished && !everyFrame(a)) a.finish();
    },
    update(a) {
      doCheckDirection(a);
      if (!everyFrame(a)) a.finish();
    }
  });

  // CheckFacingTarget.cs: events go to every FSM on the facing object (FSMUtility.SendEventToGameObject);
  // notFacingBool is never written by the source.
  function checkFacing(a) {
    if (!tfAlive(a.targetTransform)) {
      a.finish();
      return;
    }
    if (!alive(a.self_)) {
      a.finish();
      return;
    }
    const flag1 = a.self_.transform.getPosition()[0] < a.targetTransform.getPosition()[0];
    const negative = a.self_.transform.lossyScale[0] < 0;
    const flag2 = a.get('spriteFacesRight') === true ? !negative : negative;
    if ((flag2 && flag1) || (!flag2 && !flag1)) {
      const ev = a.get('facingEvent');
      if (ev) a.self_.sendEvent(ev);
      put(a, 'facingBool', true);
    } else {
      const ev = a.get('notFacingEvent');
      if (ev) a.self_.sendEvent(ev);
      put(a, 'facingBool', false);
    }
  }

  def('CheckFacingTarget', {
    create(a) {
      a.self_ = null;
      a.targetTransform = null;
    },
    enter(a) {
      a.self_ = a.owner('facingObject');
      a.targetTransform = GO(a, 'target').transform; // C# NRE when target is null
      checkFacing(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      checkFacing(a);
    }
  });

  // CheckPassedTarget.cs
  function passedParams(a) {
    const self = a.selfT, target = a.targetT;
    const z = self.getEulerAngles()[2];
    let facingPositive, selfPosition, targetPosition;
    if (z >= 45 && z <= 135) {
      facingPositive = self.localScale[0] > 0;
      selfPosition = self.getPosition()[1];
      targetPosition = target.getPosition()[1];
    } else if (z >= 135 && z <= 225) {
      facingPositive = self.localScale[0] < 0;
      selfPosition = self.getPosition()[0];
      targetPosition = target.getPosition()[0];
    } else if (z >= 225 && z <= 315) {
      facingPositive = self.localScale[0] < 0;
      selfPosition = self.getPosition()[1];
      targetPosition = target.getPosition()[1];
    } else {
      facingPositive = self.localScale[0] > 0;
      selfPosition = self.getPosition()[0];
      targetPosition = target.getPosition()[0];
    }
    if (!B(a, 'DefaultFacingRight')) facingPositive = !facingPositive;
    return { facingPositive, selfPosition, targetPosition };
  }

  function passedStartingValues(a) {
    const safe = a.owner('Self');
    const target = GO(a, 'Target');
    if (!alive(safe) || !alive(target)) return false;
    a.selfT = safe.transform;
    a.targetT = target.transform;
    passedParams(a);
    return true;
  }

  function doCheckPassed(a) {
    if (!B(a, 'IsActive')) return;
    const { facingPositive, selfPosition, targetPosition } = passedParams(a);
    const num = targetPosition + F(a, 'DistancePast') * (facingPositive ? 1 : -1);
    const passed = (facingPositive && selfPosition >= num) || (!facingPositive && selfPosition <= num);
    put(a, 'StoreResult', passed);
    a.event(passed ? a.get('PassedEvent') : a.get('NotPassedEvent'));
  }

  def('CheckPassedTarget', {
    create(a) {
      a.selfT = null;
      a.targetT = null;
    },
    enter(a) {
      a.selfT = null;
      a.targetT = null;
      if (!passedStartingValues(a)) {
        a.finish();
        return;
      }
      doCheckPassed(a);
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update(a) {
      if (passedStartingValues(a)) doCheckPassed(a);
    }
  });

  // ============================================================================ distances / angles
  // GetXDistance.cs / GetYDistance.cs (Reset everyFrame = true; absent -> false)
  function axisDistanceDef(axis, allowNegativesField) {
    const run = a => {
      const go = a.owner('gameObject');
      const target = GO(a, 'target');
      if (!alive(go) || !alive(target)) return;
      let num = go.transform.getPosition()[axis] - target.transform.getPosition()[axis];
      if (!(allowNegativesField && a.get(allowNegativesField) === true) && num < 0) num *= -1;
      put(a, 'storeResult', num);
    };
    return {
      enter(a) {
        run(a);
        if (!everyFrame(a)) a.finish();
      },
      update(a) {
        run(a);
      }
    };
  }
  def('GetXDistance', axisDistanceDef(0, null));
  def('GetYDistance', axisDistanceDef(1, 'allowNegatives'));

  // GetDistance.cs (Vector3.Distance)
  function doGetDistance(a) {
    const go = a.owner('gameObject');
    const target = GO(a, 'target');
    if (!alive(go) || !alive(target)) return;
    put(a, 'storeResult', vdist(go.transform.getPosition(), target.transform.getPosition()));
  }

  def('GetDistance', {
    enter(a) {
      doGetDistance(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      doGetDistance(a);
    }
  });

  // GetAngleToTarget2D.cs: 0..360; `didGetAngle` is never reset (C# private field).
  function doGetAngle(a) {
    const target = GO(a, 'target');
    if (!alive(target)) return;
    const tp = target.transform.getPosition();
    const sp = a.self_.transform.getPosition(); // C# NRE when the owner target is null
    const dy = tp[1] + F(a, 'offsetY') - sp[1];
    const dx = tp[0] + F(a, 'offsetX') - sp[0];
    let angle = Math.atan2(dy, dx) * (180 / Math.PI);
    while (angle < 0) angle += 360;
    put(a, 'storeAngle', angle);
    if (!everyFrame(a)) a.finish();
    a.didGetAngle = true;
  }

  def('GetAngleToTarget2D', {
    create(a) {
      a.self_ = null;
      a.timer = 0;
      a.didGetAngle = false;
    },
    enter(a) {
      a.timer = !a.none('pause') ? F(a, 'pause') : 0;
      a.self_ = a.owner('gameObject');
      if (a.none('offsetX')) put(a, 'offsetX', 0);
      if (a.none('offsetY')) put(a, 'offsetY', 0);
      if (a.timer === 0) doGetAngle(a);
    },
    update(a) {
      if (a.timer > 0) {
        a.timer -= a.dt;
        if (a.timer < 0) a.timer = 0;
      } else doGetAngle(a);
    },
    exit(a) {
      if (!a.didGetAngle) doGetAngle(a);
    }
  });

  // ClampAngleByScale.cs: min / max persist from OnEnter (also used by OnUpdate after an early return).
  function clampAngle(angle, min, max) {
    if (min < 0 && max > 0 && (angle > max || angle < min)) {
      angle -= 360;
      if (angle > max || angle < min) {
        return Math.abs(M.deltaAngle(angle, min)) < Math.abs(M.deltaAngle(angle, max)) ? min : max;
      }
    } else if (min > 0 && (angle > max || angle < min)) {
      angle += 360;
      if (angle > max || angle < min) {
        return Math.abs(M.deltaAngle(angle, min)) < Math.abs(M.deltaAngle(angle, max)) ? min : max;
      }
    }
    if (angle < min) return min;
    if (angle > max) return max;
    return angle;
  }

  function clampAngleVariable(a) {
    put(a, 'angleVariable', clampAngle(F(a, 'angleVariable'), a.minValue, a.maxValue));
    if (F(a, 'angleVariable') >= 360) put(a, 'angleVariable', F(a, 'angleVariable') - 360);
    if (F(a, 'angleVariable') < 0) put(a, 'angleVariable', F(a, 'angleVariable') + 360);
  }

  def('ClampAngleByScale', {
    create(a) {
      a.minValue = 0;
      a.maxValue = 0;
    },
    enter(a) {
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const s = isWorld(a) ? go.transform.lossyScale : go.transform.localScale;
      if (s[0] > 0) {
        a.minValue = F(a, 'positiveMinValue');
        a.maxValue = F(a, 'positiveMaxValue');
      } else {
        a.minValue = F(a, 'negativeMinValue');
        a.maxValue = F(a, 'negativeMaxValue');
      }
      clampAngleVariable(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      clampAngleVariable(a);
    }
  });

  // LookAt2d.cs (field initialiser everyFrame = true)
  function doLookAt2d(a) {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const v2 = V2(a, 'vector2Target');
    let target = [v2[0], v2[1], 0];
    if (!a.none('vector3Target')) target = vadd(target, V3(a, 'vector3Target'));
    const d = vnorm(vsub(target, go.transform.getPosition()));
    const angle = Math.atan2(d[1], d[0]) * 57.29578;
    go.transform.setRotation(M.quatFromEuler([0, 0, angle - F(a, 'rotationOffset')]));
  }

  def('LookAt2d', {
    enter(a) {
      doLookAt2d(a);
      if (!flag(a, 'everyFrame', true)) a.finish();
    },
    update(a) {
      doLookAt2d(a);
    }
  });

  // ============================================================================ facing (tk2dSpriteAnimator)
  // FaceDirection.cs (RigidBody2dActionBase): faces the x velocity (Rigidbody2D velocity, else the position delta).
  function faceDirection(a) {
    const go = a.target_; // C# `target.Value`
    let vx;
    const rb = a.rb2d;
    if (compAlive(rb) && Math.hypot(rb.velocity[0], rb.velocity[1]) > EPSILON) vx = rb.velocity[0];
    else {
      const p = go.transform.getPosition();
      vx = (p[0] - a.previousPos[0]) / a.dt;
      a.previousPos = [p[0], p[1]];
    }
    const s = go.transform.localScale.slice();
    const play = () => {
      if (a.get('playNewAnimation') === true) {
        a._sprite.play(S(a, 'newAnimationClip')); // C# NRE without a tk2dSpriteAnimator
        a._sprite.playFromFrame(0);
      }
    };
    if (a.pauseTimer <= 0 || a.get('pauseBetweenTurns') !== true) {
      const right = B(a, 'spriteFacesRight');
      if (vx > 0) {
        if (right) {
          if (s[0] !== a.xScale) {
            a.pauseTimer = F(a, 'pauseTime');
            s[0] = a.xScale;
            play();
          }
        } else if (s[0] !== -a.xScale) {
          a.pauseTimer = F(a, 'pauseTime');
          s[0] = -a.xScale;
          play();
        }
      } else if (vx < 0) {
        if (right) {
          if (s[0] !== -a.xScale) {
            a.pauseTimer = F(a, 'pauseTime');
            s[0] = -a.xScale;
            play();
          }
        } else if (s[0] !== a.xScale) {
          a.pauseTimer = F(a, 'pauseTime');
          s[0] = a.xScale;
          play();
        }
      }
    } else a.pauseTimer -= a.dt;
    const cur = go.transform.localScale;
    go.transform.setLocalScale([s[0], cur[1], cur[2]]);
  }

  def('FaceDirection', {
    create(a) {
      a.rb2d = null;
      a.target_ = null;
      a._sprite = null;
      a.xScale = 0;
      a.previousPos = [0, 0];
      a.pauseTimer = 0;
    },
    enter(a) {
      const go = a.owner('gameObject');
      if (alive(go)) {
        a.rb2d = go.getComponent('Rigidbody2D');
        if (!a.rb2d) a.rt.warn(`[FaceDirection] Missing rigid body 2D: ${go.name}`);
      }
      a.target_ = go;
      a._sprite = go.getComponent('tk2dSpriteAnimator'); // C# NRE when the target is null
      a.xScale = go.transform.localScale[0];
      if (a.xScale < 0) a.xScale *= -1;
      const p = go.transform.getPosition();
      a.previousPos = [p[0], p[1]];
      faceDirection(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      faceDirection(a);
    }
  });

  // FaceObject.cs / FaceObjectV2.cs DoFace: flip object A's x scale towards B; resetFrame -> PlayFromFrame(0),
  // playNewAnimation -> Play(clip). Returns whether it turned.
  function faceTowards(a, objA) {
    const s = objA.transform.localScale.slice();
    const objB = GO(a, 'objectB');
    const turn = x => {
      s[0] = x;
      if (a.get('resetFrame') === true) a._sprite.playFromFrame(0); // C# NRE without a tk2dSpriteAnimator
      if (a.get('playNewAnimation') === true) a._sprite.play(S(a, 'newAnimationClip'));
      return true;
    };
    let turned = false;
    const right = B(a, 'spriteFacesRight');
    if (objA.transform.getPosition()[0] < objB.transform.getPosition()[0]) { // C# NRE when objectB is null
      if (right) {
        if (s[0] !== a.xScale) turned = turn(a.xScale);
      } else if (s[0] !== -a.xScale) turned = turn(-a.xScale);
    } else if (right) {
      if (s[0] !== -a.xScale) turned = turn(-a.xScale);
    } else if (s[0] !== a.xScale) turned = turn(a.xScale);
    return { s, turned };
  }

  // FaceObject.cs: a null objectB finishes and then throws (C# NRE) on objectB.Value.transform.
  function faceObject(a) {
    const objA = GO(a, 'objectA');
    if (!alive(GO(a, 'objectB')) || a.none('objectB')) a.finish();
    const { s } = faceTowards(a, objA);
    const cur = objA.transform.localScale;
    objA.transform.setLocalScale([s[0], cur[1], cur[2]]);
  }

  def('FaceObject', {
    create(a) {
      a.xScale = 0;
      a._sprite = null;
    },
    enter(a) {
      const objA = GO(a, 'objectA');
      a._sprite = objA.getComponent('tk2dSpriteAnimator'); // C# NRE when objectA is null
      if (!a._sprite) a.finish();
      a.xScale = objA.transform.localScale[0];
      if (a.xScale < 0) a.xScale *= -1;
      faceObject(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      faceObject(a);
    }
  });

  // FaceObjectV2.cs: pauseBetweenTurns (plain float, initialiser 0.5) after each turn.
  function faceObjectV2(a) {
    const objA = a.objectA_object;
    if (!alive(GO(a, 'objectB')) || a.none('objectB')) {
      a.finish();
      return;
    }
    const { s, turned } = faceTowards(a, objA);
    if (turned) a.pauseTimer = field(a, 'pauseBetweenTurns', 0.5);
    const cur = objA.transform.localScale;
    objA.transform.setLocalScale([s[0], cur[1], cur[2]]);
  }

  def('FaceObjectV2', {
    create(a) {
      a.xScale = 0;
      a._sprite = null;
      a.objectA_object = null;
      a.pauseTimer = 0;
    },
    enter(a) {
      a.objectA_object = a.owner('objectA');
      if (!alive(a.objectA_object)) {
        a.finish();
        return;
      }
      if (!alive(GO(a, 'objectB'))) {
        a.finish();
        return;
      }
      a._sprite = a.objectA_object.getComponent('tk2dSpriteAnimator');
      a.pauseTimer = 0;
      if (!a._sprite) a.finish();
      a.xScale = a.objectA_object.transform.localScale[0];
      if (a.xScale < 0) a.xScale *= -1;
      faceObjectV2(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (a.pauseTimer <= 0) faceObjectV2(a);
      else a.pauseTimer -= a.dt;
    }
  });

  // ============================================================================ EaseFsmAction tweens
  // (ThreeA.Fsm2D.EaseFsmAction from actions-data.js: E.enter = base.OnEnter, E.update = base.OnUpdate,
  // E.finishStep = the subclass OnUpdate tail, E.pick = the reverse.IsNone ? to : (reverse ? from : to) idiom.)

  // AnimatePositionTo.cs
  def('AnimatePositionTo', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.objectTransform = null;
      a.fromValue = [0, 0, 0];
    },
    enter(a) {
      E.enter(a);
      const go = a.owner('gameObject');
      if (!alive(go)) {
        a.finish();
        return;
      }
      a.objectTransform = go.transform;
      a.fromValue = a.get('localSpace') === true ? a.objectTransform.localPosition.slice() : a.objectTransform.getPosition();
      a.fromFloats = a.fromValue.slice();
      a.toFloats = V3(a, 'toValue');
      a.resultFloats = [0, 0, 0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      const local = a.get('localSpace') === true;
      if (a.isRunning) {
        const r = [a.resultFloats[0], a.resultFloats[1], a.resultFloats[2]];
        if (local) a.objectTransform.setLocalPosition(r);
        else a.objectTransform.setPosition(r);
      }
      E.finishStep(a, () => {
        const to = V3(a, 'toValue');
        const v = [0, 1, 2].map(i => E.pick(a, to[i], a.fromValue[i]));
        if (local) a.objectTransform.setLocalPosition(v);
        else a.objectTransform.setPosition(v);
      });
    }
  });

  // AnimatePositionBy.cs: base.OnUpdate runs LAST; `gotFromValue` is only reset by Reset() (never at runtime).
  def('AnimatePositionBy', {
    create(a) {
      E.create(a);
      a.fromValue = [0, 0, 0];
      a.toValue = [0, 0, 0];
      a.finishInNextStep = false;
      a.objectTransform = null;
      a.gotFromValue = false;
    },
    enter(a) {
      E.enter(a);
      if (vlen(V3(a, 'shiftBy')) <= EPSILON) {
        a.finish();
        return;
      }
      const go = a.owner('gameObject');
      if (!alive(go)) {
        a.finish();
        return;
      }
      a.objectTransform = go.transform;
      if (F(a, 'delay') === 0 || a.none('delay')) {
        a.fromValue = a.objectTransform.getPosition();
        a.toValue = vadd(a.objectTransform.getPosition(), V3(a, 'shiftBy'));
        a.fromFloats = a.fromValue.slice();
        a.toFloats = a.toValue.slice();
        a.resultFloats = [0, 0, 0];
        a.finishInNextStep = false;
      }
    },
    update(a) {
      if (a.isRunning) {
        if (!a.gotFromValue) {
          a.fromValue = a.objectTransform.getPosition();
          a.toValue = vadd(a.objectTransform.getPosition(), V3(a, 'shiftBy'));
          a.fromFloats = a.fromValue.slice();
          a.toFloats = a.toValue.slice();
          a.resultFloats = [0, 0, 0];
          a.finishInNextStep = false;
          a.gotFromValue = true;
        }
        const r = a.resultFloats;
        if (r[0] !== 0 || r[1] !== 0 || r[2] !== 0) a.objectTransform.setPosition([r[0], r[1], r[2]]);
      }
      if (a.finishInNextStep) {
        a.easeFinished = true;
        a.finish();
        a.event(a.get('finishEvent'));
      }
      if (a.finishAction && !a.finishInNextStep) {
        a.objectTransform.setPosition([0, 1, 2].map(i => E.pick(a, a.toValue[i], a.fromValue[i])));
        a.finishInNextStep = true;
      }
      E.update(a);
    }
  });

  // AnimateScaleTo.cs
  def('AnimateScaleTo', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.objectTransform = null;
      a.fromValue = [0, 0, 0];
    },
    enter(a) {
      E.enter(a);
      const go = a.owner('Target');
      if (!alive(go)) {
        a.finish();
        return;
      }
      a.objectTransform = go.transform;
      a.fromValue = a.objectTransform.localScale.slice();
      a.fromFloats = a.fromValue.slice();
      a.toFloats = V3(a, 'ToLocalScale');
      a.resultFloats = [0, 0, 0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      if (a.isRunning) a.objectTransform.setLocalScale([a.resultFloats[0], a.resultFloats[1], a.resultFloats[2]]);
      E.finishStep(a, () => {
        const to = V3(a, 'ToLocalScale');
        a.objectTransform.setLocalScale([0, 1, 2].map(i => E.pick(a, to[i], a.fromValue[i])));
      });
    }
  });

  // AnimateXPositionTo.cs / AnimateZPositionTo.cs: OnEnter dereferences the target's transform unguarded
  // (C# NRE when null). The X variant's local branch writes the WORLD y into localPosition (source behaviour).
  def('AnimateXPositionTo', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.tf = null;
      a.fromValue = 0;
    },
    enter(a) {
      E.enter(a);
      a.tf = a.owner('GameObject').transform; // C# NRE
      a.fromValue = a.get('localSpace') !== true ? a.tf.getPosition()[0] : a.tf.localPosition[0];
      a.fromFloats = [a.fromValue];
      a.toFloats = [F(a, 'ToValue')];
      a.resultFloats = [0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      const local = a.get('localSpace') === true;
      const tf = a.tf;
      if (a.isRunning) {
        if (!local) {
          const p = tf.getPosition();
          tf.setPosition([a.resultFloats[0], p[1], p[2]]);
        } else tf.setLocalPosition([a.resultFloats[0], tf.getPosition()[1], tf.localPosition[2]]);
      }
      E.finishStep(a, () => {
        const x = E.pick(a, F(a, 'ToValue'), a.fromValue);
        if (!local) {
          const p = tf.getPosition();
          tf.setPosition([x, p[1], p[2]]);
        } else tf.setLocalPosition([x, tf.getPosition()[1], tf.localPosition[2]]);
      });
    }
  });

  // AnimateYPositionTo.cs: a null target returns from OnEnter without Finish (stale `tf` from an earlier visit is
  // then used); ends with `if (tf == null) Finish()`.
  def('AnimateYPositionTo', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.tf = null;
      a.fromValue = 0;
    },
    enter(a) {
      E.enter(a);
      if (!alive(a.owner('GameObject'))) return;
      a.tf = a.owner('GameObject').transform;
      a.fromValue = a.get('localSpace') !== true ? a.tf.getPosition()[1] : a.tf.localPosition[1];
      a.fromFloats = [a.fromValue];
      a.toFloats = [F(a, 'ToValue')];
      a.resultFloats = [0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      const local = a.get('localSpace') === true;
      const tf = a.tf;
      if (a.isRunning) {
        if (!local) {
          const p = tf.getPosition(); // C# NRE when tf was never set
          tf.setPosition([p[0], a.resultFloats[0], p[2]]);
        } else {
          const p = tf.localPosition;
          tf.setLocalPosition([p[0], a.resultFloats[0], p[2]]);
        }
      }
      E.finishStep(a, () => {
        const y = E.pick(a, F(a, 'ToValue'), a.fromValue);
        if (!local) {
          const p = tf.getPosition();
          tf.setPosition([p[0], y, p[2]]);
        } else {
          const p = tf.localPosition;
          tf.setLocalPosition([p[0], y, p[2]]);
        }
      });
      if (!tfAlive(a.tf)) a.finish();
    }
  });

  def('AnimateZPositionTo', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.tf = null;
      a.fromValue = 0;
    },
    enter(a) {
      E.enter(a);
      a.tf = a.owner('GameObject').transform; // C# NRE
      a.fromValue = a.get('localSpace') !== true ? a.tf.getPosition()[2] : a.tf.localPosition[2];
      a.fromFloats = [a.fromValue];
      a.toFloats = [F(a, 'ToValue')];
      a.resultFloats = [0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      const local = a.get('localSpace') === true;
      const tf = a.tf;
      if (a.isRunning) {
        if (!local) {
          const p = tf.getPosition();
          tf.setPosition([p[0], p[1], a.resultFloats[0]]);
        } else {
          const p = tf.localPosition;
          tf.setLocalPosition([p[0], p[1], a.resultFloats[0]]);
        }
      }
      E.finishStep(a, () => {
        const z = E.pick(a, F(a, 'ToValue'), a.fromValue);
        if (!local) {
          const p = tf.getPosition();
          tf.setPosition([p[0], p[1], z]);
        } else {
          const p = tf.localPosition;
          tf.setLocalPosition([p[0], p[1], z]);
        }
      });
    }
  });

  // AnimateRotationTo.cs: a None fromValue takes the current local z angle (kept on the action, C# field write);
  // OnEnter dereferences the target's transform unguarded (C# NRE when null).
  def('AnimateRotationTo', {
    create(a) {
      E.create(a);
      a.objectTransform = null;
      a.finishInNextStep = false;
    },
    enter(a) {
      E.enter(a);
      a.objectTransform = a.owner('gameObject').transform; // C# NRE
      if (a.none('fromValue')) {
        put(a, 'fromValue', a.objectTransform.localEulerAngles[2]);
        if (a.get('negativeSpace') === true) while (F(a, 'fromValue') > 0) put(a, 'fromValue', F(a, 'fromValue') - 360);
      }
      a.fromFloats = [F(a, 'fromValue')];
      a.toFloats = [F(a, 'toValue')];
      a.resultFloats = [0];
      a.finishInNextStep = false;
    },
    update(a) {
      E.update(a);
      const world = a.get('worldSpace') === true;
      const setZ = z => (world ? a.objectTransform.setEulerAngles([0, 0, z]) : a.objectTransform.setLocalEulerAngles([0, 0, z]));
      if (a.isRunning) setZ(a.resultFloats[0]);
      E.finishStep(a, () => setZ(E.pick(a, F(a, 'toValue'), F(a, 'fromValue'))));
    }
  });

  // FollowTargetPositionV2.cs: Vector2.Lerp (clamped) towards FollowPos, z kept (Extensions.SetPosition2D).
  def('FollowTargetPositionV2', {
    create(a) {
      a.selfT = null; // C# private `self`
    },
    enter(a) {
      const safe = a.owner('Target');
      if (alive(safe)) {
        a.selfT = safe.transform;
        return;
      }
      a.finish();
    },
    update(a) {
      const p = a.selfT.getPosition();
      const f = V2(a, 'FollowPos');
      const t = M.clamp01(F(a, 'LerpSpeed') * a.dt);
      a.selfT.setPosition([p[0] + (f[0] - p[0]) * t, p[1] + (f[1] - p[1]) * t, p[2]]);
    }
  });

  // ============================================================================ iTween
  // Port of iTween.cs (Assembly-CSharp-firstpass) for the tweens the ported actions launch: Launch / CleanArgs /
  // RetrieveArgs / Awake / Start (TweenDelay) / Update / LateUpdate (LookUpdate) / TweenStart / TweenUpdate /
  // TweenComplete / TweenLoop / TweenRestart / UpdatePercentage / ConflictCheck / Dispose / CallBack / Stop*, every
  // easing function, and the move (to, to + path, by, add) and scale (to, by, add) targets. iTween.tweens and
  // iTweenFSMEvents.itweenIDCount are static in C#: one set per runtime here.
  // Timing: Update phase (no 3D Rigidbody in this game, so `physics` / FixedUpdate never applies); WaitForSeconds
  // coroutines (delay, loop restart) resume when Time.time >= start + delay.
  // DEVIATION: Unity resumes coroutines after every Update and before any LateUpdate; here they resume at the start
  // of this component's own LateUpdate (same frame, other components' LateUpdates may run first).
  // DEVIATION: GenerateID (Guid.NewGuid) -> a per-runtime counter string (only compared for equality).
  const ITWEEN = new WeakMap();
  function iTweenState(rt) {
    let s = ITWEEN.get(rt);
    if (!s) ITWEEN.set(rt, (s = { tweens: [], idCount: 0, guidCount: 0 }));
    return s;
  }

  // iTween.EaseType, in enum order (punch has no case in GetEasingFunction: `ease` stays null).
  const IT_EASE_TYPE = [
    'easeInQuad', 'easeOutQuad', 'easeInOutQuad', 'easeInCubic', 'easeOutCubic', 'easeInOutCubic', 'easeInQuart',
    'easeOutQuart', 'easeInOutQuart', 'easeInQuint', 'easeOutQuint', 'easeInOutQuint', 'easeInSine', 'easeOutSine',
    'easeInOutSine', 'easeInExpo', 'easeOutExpo', 'easeInOutExpo', 'easeInCirc', 'easeOutCirc', 'easeInOutCirc',
    'linear', 'spring', 'easeInBounce', 'easeOutBounce', 'easeInOutBounce', 'easeInBack', 'easeOutBack',
    'easeInOutBack', 'easeInElastic', 'easeOutElastic', 'easeInOutElastic', 'punch'
  ];
  const IT_EASE_OUT_EXPO = 16;

  // iTween.Defaults
  const IT_DEFAULTS = {
    time: 1, delay: 0, loopType: 0, easeType: IT_EASE_OUT_EXPO, lookSpeed: 3, isLocal: false, space: 1,
    orientToPath: false, updateTimePercentage: 0.05, updateTime: 0.05, lookAhead: 0.05, useRealTime: false,
    up: [0, 1, 0]
  };

  const PI = Math.PI;
  // iTween easing functions (iTween.cs:4073-4442)
  const IT_EASE = {
    linear: (start, end, value) => M.lerp(start, end, value),
    spring(start, end, value) {
      value = M.clamp01(value);
      value = (Math.sin(value * PI * (0.2 + 2.5 * value * value * value)) * Math.pow(1 - value, 2.2) + value) * (1 + 1.2 * (1 - value));
      return start + (end - start) * value;
    },
    easeInQuad(start, end, value) {
      end -= start;
      return end * value * value + start;
    },
    easeOutQuad(start, end, value) {
      end -= start;
      return -end * value * (value - 2) + start;
    },
    easeInOutQuad(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end * 0.5 * value * value + start;
      value--;
      return -end * 0.5 * (value * (value - 2) - 1) + start;
    },
    easeInCubic(start, end, value) {
      end -= start;
      return end * value * value * value + start;
    },
    easeOutCubic(start, end, value) {
      value--;
      end -= start;
      return end * (value * value * value + 1) + start;
    },
    easeInOutCubic(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end * 0.5 * value * value * value + start;
      value -= 2;
      return end * 0.5 * (value * value * value + 2) + start;
    },
    easeInQuart(start, end, value) {
      end -= start;
      return end * value * value * value * value + start;
    },
    easeOutQuart(start, end, value) {
      value--;
      end -= start;
      return -end * (value * value * value * value - 1) + start;
    },
    easeInOutQuart(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end * 0.5 * value * value * value * value + start;
      value -= 2;
      return -end * 0.5 * (value * value * value * value - 2) + start;
    },
    easeInQuint(start, end, value) {
      end -= start;
      return end * value * value * value * value * value + start;
    },
    easeOutQuint(start, end, value) {
      value--;
      end -= start;
      return end * (value * value * value * value * value + 1) + start;
    },
    easeInOutQuint(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end * 0.5 * value * value * value * value * value + start;
      value -= 2;
      return end * 0.5 * (value * value * value * value * value + 2) + start;
    },
    easeInSine(start, end, value) {
      end -= start;
      return -end * Math.cos(value * (PI / 2)) + end + start;
    },
    easeOutSine(start, end, value) {
      end -= start;
      return end * Math.sin(value * (PI / 2)) + start;
    },
    easeInOutSine(start, end, value) {
      end -= start;
      return -end * 0.5 * (Math.cos(PI * value) - 1) + start;
    },
    easeInExpo(start, end, value) {
      end -= start;
      return end * Math.pow(2, 10 * (value - 1)) + start;
    },
    easeOutExpo(start, end, value) {
      end -= start;
      return end * (-Math.pow(2, -10 * value) + 1) + start;
    },
    easeInOutExpo(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end * 0.5 * Math.pow(2, 10 * (value - 1)) + start;
      value--;
      return end * 0.5 * (-Math.pow(2, -10 * value) + 2) + start;
    },
    easeInCirc(start, end, value) {
      end -= start;
      return -end * (Math.sqrt(1 - value * value) - 1) + start;
    },
    easeOutCirc(start, end, value) {
      value--;
      end -= start;
      return end * Math.sqrt(1 - value * value) + start;
    },
    easeInOutCirc(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return -end * 0.5 * (Math.sqrt(1 - value * value) - 1) + start;
      value -= 2;
      return end * 0.5 * (Math.sqrt(1 - value * value) + 1) + start;
    },
    easeInBounce(start, end, value) {
      end -= start;
      return end - IT_EASE.easeOutBounce(0, end, 1 - value) + start;
    },
    easeOutBounce(start, end, value) {
      end -= start;
      if (value < 372 / 1023) return end * (7.5625 * value * value) + start;
      if (value < 744 / 1023) {
        value -= 558 / 1023;
        return end * (7.5625 * value * value + 0.75) + start;
      }
      if (value < 930 / 1023) {
        value -= 837 / 1023;
        return end * (7.5625 * value * value + 0.9375) + start;
      }
      value -= 21 / 22;
      return end * (7.5625 * value * value + 63 / 64) + start;
    },
    easeInOutBounce(start, end, value) {
      end -= start;
      if (value < 0.5) return IT_EASE.easeInBounce(0, end, value * 2) * 0.5 + start;
      return IT_EASE.easeOutBounce(0, end, value * 2 - 1) * 0.5 + end * 0.5 + start;
    },
    easeInBack(start, end, value) {
      end -= start;
      const s = 1.70158;
      return end * value * value * ((s + 1) * value - s) + start;
    },
    easeOutBack(start, end, value) {
      const s = 1.70158;
      end -= start;
      value--;
      return end * (value * value * ((s + 1) * value + s) + 1) + start;
    },
    easeInOutBack(start, end, value) {
      let s = 1.70158;
      end -= start;
      value /= 0.5;
      if (value < 1) {
        s *= 1.525;
        return end * 0.5 * (value * value * ((s + 1) * value - s)) + start;
      }
      value -= 2;
      s *= 1.525;
      return end * 0.5 * (value * value * ((s + 1) * value + s) + 2) + start;
    },
    // Elastic: d = 1, p = 0.3, a = end (num4 starts at 0 < |end| unless end == 0), s = p / 4.
    easeInElastic(start, end, value) {
      end -= start;
      const p = 0.3;
      let s = 0, amp = 0;
      if (value === 0) return start;
      if (value === 1) return start + end;
      if (amp === 0 || amp < Math.abs(end)) {
        amp = end;
        s = p / 4;
      } else s = p / (2 * PI) * Math.asin(end / amp);
      return -(amp * Math.pow(2, 10 * --value) * Math.sin((value - s) * (2 * PI) / p)) + start;
    },
    easeOutElastic(start, end, value) {
      end -= start;
      const p = 0.3;
      let s = 0, amp = 0;
      if (value === 0) return start;
      if (value === 1) return start + end;
      if (amp === 0 || amp < Math.abs(end)) {
        amp = end;
        s = p * 0.25;
      } else s = p / (2 * PI) * Math.asin(end / amp);
      return amp * Math.pow(2, -10 * value) * Math.sin((value - s) * (2 * PI) / p) + end + start;
    },
    easeInOutElastic(start, end, value) {
      end -= start;
      const p = 0.3;
      let s = 0, amp = 0;
      if (value === 0) return start;
      if ((value /= 0.5) === 2) return start + end;
      if (amp === 0 || amp < Math.abs(end)) {
        amp = end;
        s = p / 4;
      } else s = p / (2 * PI) * Math.asin(end / amp);
      if (value < 1) return -0.5 * (amp * Math.pow(2, 10 * --value) * Math.sin((value - s) * (2 * PI) / p)) + start;
      return amp * Math.pow(2, -10 * --value) * Math.sin((value - s) * (2 * PI) / p) * 0.5 + end + start;
    }
  };

  // iTween.clerp (GenerateLookToTargets / rotate targets)
  function itClerp(start, end, value) {
    const half = 180;
    if (end - start < -half) return start + (360 - start + end) * value;
    if (end - start > half) return start + -(360 - end + start) * value;
    return start + (end - start) * value;
  }

  function isVec(v) {
    return Array.isArray(v) && typeof v[0] === 'number';
  }

  // iTween.Hash + CleanArgs (keys lower-cased; ints are already numbers).
  function itHash(...pairs) {
    const m = new Map();
    for (let i = 0; i < pairs.length - 1; i += 2) m.set(String(pairs[i]).toLowerCase(), pairs[i + 1]);
    return m;
  }

  // iTween.Launch: args go to the front of iTween.tweens, then AddComponent<iTween> (Awake reads them at once
  // when the target is active).
  function itLaunch(target, args) {
    const st = iTweenState(target.rt);
    if (!args.has('id')) args.set('id', `iTween#${++st.guidCount}`);
    if (!args.has('target')) args.set('target', target);
    st.tweens.unshift(args);
    target.addComponent('iTween', {}).id = args.get('id');
  }

  // iTween.RetrieveArgs: the first queued tween whose target is this GameObject.
  function itRetrieveArgs(c) {
    for (const t of iTweenState(c.rt).tweens) {
      if (t.get('target') === c.go) {
        c.tweenArguments = t;
        break;
      }
    }
    const args = c.tweenArguments; // C# NRE below when no tween targets this object
    c.id = args.get('id');
    c.type = args.get('type');
    c._name = args.get('name');
    c.method = args.get('method');
    c.time = args.has('time') ? args.get('time') : IT_DEFAULTS.time;
    c.physics = false; // GetComponent<Rigidbody>() (3D): never present in this 2D game
    c.delay = args.has('delay') ? args.get('delay') : IT_DEFAULTS.delay;
    c.loopType = args.has('looptype') ? args.get('looptype') : 0;
    c.easeType = args.has('easetype') ? args.get('easetype') : IT_DEFAULTS.easeType;
    c.space = args.has('space') ? args.get('space') : IT_DEFAULTS.space;
    c.isLocal = args.has('islocal') ? args.get('islocal') : IT_DEFAULTS.isLocal;
    c.useRealTime = args.has('ignoretimescale') ? args.get('ignoretimescale') : IT_DEFAULTS.useRealTime;
    const name = IT_EASE_TYPE[c.easeType];
    c.ease = name && name !== 'punch' ? IT_EASE[name] : c.ease;
  }

  // WaitForSeconds coroutine (TweenDelay / TweenRestart)
  function itWait(c, delay, then) {
    c.coroutine = { until: c.rt.time.time + delay, then };
  }

  function itResume(c) {
    const co = c.coroutine;
    if (co && c.rt.time.time >= co.until) {
      c.coroutine = null;
      co.then(c);
    }
  }

  function itCallBack(c, kind) {
    const args = c.tweenArguments;
    if (args.has(kind) && !args.has('ischild')) {
      const target = args.has(kind + 'target') ? args.get(kind + 'target') : c.go;
      const method = args.get(kind);
      if (typeof method === 'string') {
        target.sendMessage(method, args.has(kind + 'params') ? args.get(kind + 'params') : null, false);
        return;
      }
      c.rt.warn('iTween Error: Callback method references must be passed as a String!');
      c.rt.destroy(c);
    }
  }

  function itDispose(c) {
    const tweens = iTweenState(c.rt).tweens;
    for (let i = 0; i < tweens.length; i++) {
      if (tweens[i].get('id') === c.id) {
        tweens.splice(i, 1);
        break;
      }
    }
    c.rt.destroy(c);
  }

  // Hashtable value Equals: Vector3 by components, everything else by reference / value.
  function itEquals(x, y) {
    if (isVec(x) && isVec(y)) return x.length === y.length && x.every((n, i) => n === y[i]);
    return x === y;
  }

  function itConflictCheck(c) {
    for (const o of c.go.getComponents('iTween')) {
      if (o.type === 'value') break;
      if (!o.isRunning || o.type !== c.type) continue;
      if (o.method !== c.method) break;
      if (o.tweenArguments.size !== c.tweenArguments.size) {
        itDispose(o);
        break;
      }
      for (const [k, v] of c.tweenArguments) {
        if (!o.tweenArguments.has(k)) {
          itDispose(o);
          return;
        }
        if (!itEquals(o.tweenArguments.get(k), v) && k !== 'id') {
          itDispose(o);
          return;
        }
      }
      itDispose(c);
    }
  }

  // --- targets
  function itSpeedTime(c, from, to) {
    if (c.tweenArguments.has('speed')) c.time = Math.abs(vdist(from, to)) / c.tweenArguments.get('speed');
  }

  function itGenerateMoveToTargets(c) {
    const args = c.tweenArguments;
    const t = c.thisTransform;
    const p = c.isLocal ? t.localPosition.slice() : t.getPosition();
    const vs = [p.slice(), p.slice(), [0, 0, 0]];
    if (args.has('position')) {
      const pos = args.get('position');
      if (pos instanceof U.Transform) vs[1] = pos.getPosition();
      else if (isVec(pos)) vs[1] = pos.slice();
    } else {
      if (args.has('x')) vs[1][0] = args.get('x');
      if (args.has('y')) vs[1][1] = args.get('y');
      if (args.has('z')) vs[1][2] = args.get('z');
    }
    if (args.has('orienttopath') && args.get('orienttopath')) args.set('looktarget', vs[1]);
    c.vector3s = vs;
    itSpeedTime(c, vs[0], vs[1]);
  }

  // CRSpline.Interp / iTween.Interp (Catmull-Rom through pts[1..n-2])
  function itInterp(pts, t) {
    const num = pts.length - 3;
    const i = Math.min(Math.floor(t * num), num - 1);
    const u = t * num - i;
    const a = pts[i], b = pts[i + 1], c = pts[i + 2], d = pts[i + 3];
    const out = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      out[k] = 0.5 * ((-a[k] + 3 * b[k] - 3 * c[k] + d[k]) * (u * u * u) + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * (u * u) +
        (-a[k] + c[k]) * u + 2 * b[k]);
    }
    return out;
  }

  function itPathControlPoints(path) {
    let arr = [[0, 0, 0], ...path.map(v => v.slice()), [0, 0, 0]];
    const n = arr.length;
    arr[0] = vadd(arr[1], vsub(arr[1], arr[2]));
    arr[n - 1] = vadd(arr[n - 2], vsub(arr[n - 2], arr[n - 3]));
    if (veq(arr[1], arr[n - 2])) {
      arr = arr.slice();
      arr[0] = arr[n - 3];
      arr[n - 1] = arr[2];
    }
    return arr;
  }

  function itPathLength(path) {
    let len = 0;
    const pts = itPathControlPoints(path);
    let prev = itInterp(pts, 0);
    const steps = path.length * 20;
    for (let i = 1; i <= steps; i++) {
      const v = itInterp(pts, i / steps);
      len += vdist(prev, v);
      prev = v;
    }
    return len;
  }

  function itGenerateMoveToPathTargets(c) {
    const args = c.tweenArguments;
    const raw = args.get('path');
    if (raw.length === 1) {
      c.rt.warn('iTween Error: Attempting a path movement with MoveTo requires an array of more than 1 entry!');
      itDispose(c);
    }
    const path = raw.map(v => (v instanceof U.Transform ? v.getPosition() : v.slice()));
    const pos = c.thisTransform.getPosition();
    let moveToPath = false;
    if (!veq(pos, path[0]) && (!args.has('movetopath') || args.get('movetopath'))) moveToPath = true;
    let vs = new Array(path.length + (moveToPath ? 3 : 2)).fill(null).map(() => [0, 0, 0]);
    let offset = 1;
    if (moveToPath) {
      vs[1] = pos;
      offset = 2;
    }
    for (let i = 0; i < path.length; i++) vs[offset + i] = path[i];
    const n = vs.length;
    vs[0] = vadd(vs[1], vsub(vs[1], vs[2]));
    vs[n - 1] = vadd(vs[n - 2], vsub(vs[n - 2], vs[n - 3]));
    if (veq(vs[1], vs[n - 2])) {
      vs = vs.slice();
      vs[0] = vs[n - 3];
      vs[n - 1] = vs[2];
    }
    c.vector3s = vs;
    c.path = vs.map(v => v.slice());
    if (args.has('speed')) c.time = itPathLength(vs) / args.get('speed');
  }

  // GenerateMoveByTargets: Translate(vector3s[1], space) with the TARGET position (source behaviour; vector3s[5]
  // is never read), then the position is restored.
  function itGenerateMoveByTargets(c) {
    const args = c.tweenArguments;
    const t = c.thisTransform;
    const p = t.getPosition();
    const vs = [p.slice(), p.slice(), [0, 0, 0], p.slice(), t.getEulerAngles(), [0, 0, 0]];
    if (args.has('amount')) vs[1] = vadd(vs[0], args.get('amount'));
    else {
      if (args.has('x')) vs[1][0] = vs[0][0] + args.get('x');
      if (args.has('y')) vs[1][1] = vs[0][1] + args.get('y');
      if (args.has('z')) vs[1][2] = vs[0][2] + args.get('z');
    }
    t.translate(vs[1], spaceName(c.space));
    vs[5] = t.getPosition();
    t.setPosition(vs[0]);
    if (args.has('orienttopath') && args.get('orienttopath')) args.set('looktarget', vs[1]);
    c.vector3s = vs;
    itSpeedTime(c, vs[0], vs[1]);
  }

  function itGenerateScaleTargets(c, method) {
    const args = c.tweenArguments;
    const s = c.thisTransform.localScale;
    const vs = [s.slice(), s.slice(), [0, 0, 0]];
    if (method === 'to') {
      if (args.has('scale')) {
        const v = args.get('scale');
        if (v instanceof U.Transform) vs[1] = v.localScale.slice();
        else if (isVec(v)) vs[1] = v.slice();
      } else {
        if (args.has('x')) vs[1][0] = args.get('x');
        if (args.has('y')) vs[1][1] = args.get('y');
        if (args.has('z')) vs[1][2] = args.get('z');
      }
    } else if (method === 'by') {
      if (args.has('amount')) {
        const v = args.get('amount');
        vs[1] = [vs[1][0] * v[0], vs[1][1] * v[1], vs[1][2] * v[2]];
      } else {
        if (args.has('x')) vs[1][0] *= args.get('x');
        if (args.has('y')) vs[1][1] *= args.get('y');
        if (args.has('z')) vs[1][2] *= args.get('z');
      }
    } else if (args.has('amount')) vs[1] = vadd(vs[1], args.get('amount'));
    else {
      if (args.has('x')) vs[1][0] += args.get('x');
      if (args.has('y')) vs[1][1] += args.get('y');
      if (args.has('z')) vs[1][2] += args.get('z');
    }
    c.vector3s = vs;
    itSpeedTime(c, vs[0], vs[1]);
  }

  function itEase3(c) {
    const vs = c.vector3s;
    vs[2] = [0, 1, 2].map(i => c.ease(vs[0][i], vs[1][i], c.percentage));
  }

  function itApplyMoveToPathTargets(c) {
    const t = c.thisTransform;
    const v = c.ease(0, 1, c.percentage);
    const p = itInterp(c.path, M.clamp(v, 0, 1));
    if (c.isLocal) t.setLocalPosition(p);
    else t.setPosition(p);
    const args = c.tweenArguments;
    if (args.has('orienttopath') && args.get('orienttopath')) {
      const ahead = args.has('lookahead') ? args.get('lookahead') : IT_DEFAULTS.lookAhead;
      const v2 = c.ease(0, 1, Math.min(1, c.percentage + ahead));
      args.set('looktarget', itInterp(c.path, M.clamp(v2, 0, 1)));
    }
  }

  function itApplyMoveToTargets(c) {
    const t = c.thisTransform;
    itEase3(c);
    const vs = c.vector3s;
    if (c.isLocal) t.setLocalPosition(vs[2]);
    else t.setPosition(vs[2]);
    if (c.percentage === 1) {
      if (c.isLocal) t.setLocalPosition(vs[1]);
      else t.setPosition(vs[1]);
    }
  }

  function itApplyMoveByTargets(c) {
    const t = c.thisTransform;
    const look = c.tweenArguments.has('looktarget');
    let euler = null;
    if (look) {
      euler = t.getEulerAngles();
      t.setEulerAngles(c.vector3s[4]);
    }
    itEase3(c);
    const vs = c.vector3s;
    t.translate(vsub(vs[2], vs[3]), spaceName(c.space));
    vs[3] = vs[2];
    if (look) t.setEulerAngles(euler);
  }

  function itApplyScaleToTargets(c) {
    itEase3(c);
    c.thisTransform.setLocalScale(c.vector3s[2]);
    if (c.percentage === 1) c.thisTransform.setLocalScale(c.vector3s[1]);
  }

  // GenerateTargets: only the move / scale branches (no ported action launches value / color / audio / rotate /
  // shake / punch / look / stab tweens).
  function itGenerateTargets(c) {
    if (c.type === 'move') {
      if (c.method === 'to') {
        if (c.tweenArguments.has('path')) {
          itGenerateMoveToPathTargets(c);
          c.apply = itApplyMoveToPathTargets;
        } else {
          itGenerateMoveToTargets(c);
          c.apply = itApplyMoveToTargets;
        }
      } else if (c.method === 'by' || c.method === 'add') {
        itGenerateMoveByTargets(c);
        c.apply = itApplyMoveByTargets;
      }
    } else if (c.type === 'scale') {
      if (c.method === 'to' || c.method === 'by' || c.method === 'add') {
        itGenerateScaleTargets(c, c.method);
        c.apply = itApplyScaleToTargets;
      }
    }
  }

  // --- LookUpdate (LateUpdate of move tweens with a looktarget)
  // Quaternion.LookRotation(forward, up)
  function lookRotation(forward, up) {
    const z = vnorm(forward);
    let x = vcross(up, z);
    if (vlen(x) < 1e-6) x = vcross(Math.abs(z[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0], z);
    x = vnorm(x);
    const y = vcross(z, x);
    const m00 = x[0], m01 = y[0], m02 = z[0], m10 = x[1], m11 = y[1], m12 = z[1], m20 = x[2], m21 = y[2], m22 = z[2];
    const tr = m00 + m11 + m22;
    if (tr > 0) {
      const s = 0.5 / Math.sqrt(tr + 1);
      return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
    }
    if (m00 > m11 && m00 > m22) {
      const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
      return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
    }
    if (m11 > m22) {
      const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
      return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
    }
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }

  // Transform.LookAt(worldPosition, worldUp): no change for a zero direction.
  function transformLookAt(t, target, up) {
    const f = vsub(target, t.getPosition());
    if (vlen(f) < 1e-5) return;
    t.setRotation(lookRotation(f, up));
  }

  // Mathf.SmoothDampAngle (maxSpeed = infinity), fresh velocity each call as in LookUpdate.
  function smoothDampAngle(current, target, smoothTime, dt) {
    target = current + M.deltaAngle(current, target);
    smoothTime = Math.max(0.0001, smoothTime);
    const omega = 2 / smoothTime;
    const x = omega * dt;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = current - target;
    const originalTo = target;
    target = current - change;
    const temp = (0 + omega * change) * dt;
    let output = target + (change + temp) * exp;
    if ((originalTo - current > 0) === (output > originalTo)) output = originalTo;
    return output;
  }

  function itLookUpdate(go, args) {
    let time;
    if (args.has('looktime')) time = args.get('looktime') * IT_DEFAULTS.updateTimePercentage;
    else if (args.has('time')) time = args.get('time') * 0.15 * IT_DEFAULTS.updateTimePercentage;
    else time = IT_DEFAULTS.updateTime;
    const t = go.transform;
    const e0 = t.getEulerAngles();
    if (!args.has('looktarget')) {
      go.rt.warn("iTween Error: LookUpdate needs a 'looktarget' property!");
      return;
    }
    const lt = args.get('looktarget');
    const up = args.has('up') ? args.get('up') : IT_DEFAULTS.up;
    if (lt instanceof U.Transform) transformLookAt(t, lt.getPosition(), up);
    else if (isVec(lt)) transformLookAt(t, lt, up);
    const e1 = t.getEulerAngles();
    t.setEulerAngles(e0);
    const dt = go.rt.time.deltaTime;
    const e3 = [0, 1, 2].map(i => smoothDampAngle(e0[i], e1[i], time, dt));
    t.setEulerAngles(e3);
    if (args.has('axis')) {
      const e4 = t.getEulerAngles();
      switch (args.get('axis')) {
        case 'x':
          e4[1] = e0[1];
          e4[2] = e0[2];
          break;
        case 'y':
          e4[0] = e0[0];
          e4[2] = e0[2];
          break;
        case 'z':
          e4[0] = e0[0];
          e4[1] = e0[1];
          break;
      }
      t.setEulerAngles(e4);
    }
  }

  // --- tween flow
  function itTweenStart(c) {
    itCallBack(c, 'onstart');
    if (!c.loop) {
      itConflictCheck(c);
      itGenerateTargets(c);
    }
    c.isRunning = true;
  }

  function itUpdatePercentage(c) {
    const now = c.rt.time.realtimeSinceStartup;
    if (c.useRealTime) c.runningTime += now - c.lastRealTime;
    else c.runningTime += c.rt.time.deltaTime;
    c.percentage = c.reverse ? 1 - c.runningTime / c.time : c.runningTime / c.time;
    c.lastRealTime = now;
  }

  function itTweenUpdate(c) {
    c.apply(c);
    itCallBack(c, 'onupdate');
    itUpdatePercentage(c);
  }

  function itTweenRestart(c) {
    const go = () => {
      c.loop = true;
      itTweenStart(c);
    };
    if (c.delay > 0) itWait(c, c.delay, go);
    else go();
  }

  function itTweenLoop(c) {
    if (c.loopType === 1) {
      c.percentage = 0;
      c.runningTime = 0;
      c.apply(c);
      itTweenRestart(c);
    } else if (c.loopType === 2) {
      c.reverse = !c.reverse;
      c.runningTime = 0;
      itTweenRestart(c);
    }
  }

  function itTweenComplete(c) {
    c.isRunning = false;
    c.percentage = c.percentage > 0.5 ? 1 : 0;
    c.apply(c);
    if (c.type === 'value') itCallBack(c, 'onupdate');
    if (c.loopType === 0) itDispose(c);
    else itTweenLoop(c);
    itCallBack(c, 'oncomplete');
  }

  function itStep(c) {
    if (!c.reverse) {
      if (c.percentage < 1) itTweenUpdate(c);
      else itTweenComplete(c);
    } else if (c.percentage > 0) itTweenUpdate(c);
    else itTweenComplete(c);
  }

  U.component('iTween', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.id = null;
      c.type = null;
      c.method = null;
      c.easeType = 0;
      c.time = 0;
      c.delay = 0;
      c.loopType = 0;
      c.isRunning = false;
      c.isPaused = false;
      c._name = null;
      c.runningTime = 0;
      c.percentage = 0;
      c.loop = false;
      c.reverse = false;
      c.physics = false;
      c.tweenArguments = null;
      c.space = 0;
      c.ease = null;
      c.apply = null;
      c.vector3s = null;
      c.path = null;
      c.isLocal = false;
      c.useRealTime = false;
      c.lastRealTime = 0;
      c.IsValid = false;
      c.thisTransform = null;
      c.coroutine = null;
    },
    awake(c) {
      c.thisTransform = c.go.transform;
      itRetrieveArgs(c);
      c.IsValid = true;
      c.lastRealTime = c.rt.time.realtimeSinceStartup;
    },
    // Start coroutine: `yield return StartCoroutine("TweenDelay")` when delay > 0, then TweenStart.
    start(c) {
      if (c.delay > 0) itWait(c, c.delay, itTweenStart);
      else itTweenStart(c);
    },
    update(c) {
      if (!c.isRunning || c.physics) return;
      itStep(c);
    },
    lateUpdate(c) {
      itResume(c);
      if (c.tweenArguments.has('looktarget') && c.isRunning && (c.type === 'move' || c.type === 'shake' || c.type === 'punch')) {
        itLookUpdate(c.go, c.tweenArguments);
      }
    },
    // OnEnable only matters after iTween.Pause (not ported: isPaused is never set). Deactivating the GameObject
    // stops its coroutines.
    onDisable(c) {
      if (!c.go.activeInHierarchy) c.coroutine = null;
    }
  });

  // --- iTween.Stop family
  // Stop(GameObject)
  function itStopObject(go) {
    for (const c of go.getComponents('iTween')) itDispose(c);
  }

  // Stop(GameObject, string type): valid tweens whose type+method starts with `type` (case-insensitive).
  function itStopObjectType(go, type) {
    for (const c of go.getComponents('iTween')) {
      if (!c.IsValid) continue;
      let text = (c.type || '') + (c.method || '');
      if (type.length <= text.length) text = text.substring(0, type.length);
      else go.rt.warn(`Error with iTween Stop. targetType=${text}, type=${type}`);
      if (text.toLowerCase() === type.toLowerCase()) itDispose(c);
    }
  }

  // Stop(GameObject, string type, bool includechildren): no IsValid check; Substring throws when `type` is longer.
  function itStopObjectTypeChildren(go, type, includeChildren) {
    for (const c of go.getComponents('iTween')) {
      const text = (c.type || '') + (c.method || '');
      if (type.length > text.length) throw new RangeError(`iTween.Stop: Substring(0, ${type.length}) of '${text}'`);
      if (text.substring(0, type.length).toLowerCase() === type.toLowerCase()) itDispose(c);
    }
    if (!includeChildren) return;
    for (const t of go.transform.children.slice()) itStopObjectTypeChildren(t.go, type, true);
  }

  // Stop(): every queued tween's target (Dispose shrinks the list while it is walked), then Clear.
  function itStopAll(rt) {
    const tweens = iTweenState(rt).tweens;
    for (let i = 0; i < tweens.length; i++) itStopObject(tweens[i].get('target'));
    tweens.length = 0;
  }

  function itStopType(rt, type) {
    for (const go of iTweenState(rt).tweens.map(t => t.get('target'))) itStopObjectType(go, type);
  }

  function itStopByName(rt, name) {
    for (const go of iTweenState(rt).tweens.map(t => t.get('target'))) {
      for (const c of go.getComponents('iTween')) if (c._name === name) itDispose(c);
    }
  }

  // ---------------------------------------------------------------- iTweenFSMEvents (iTweenFSMEvents.cs)
  U.component('iTweenFSMEvents', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.itweenID = 0;
      c.itweenFSMAction = null;
      c.donotfinish = false;
      c.islooping = false;
      c.onDestroyHandlers = [];
    },
    onDestroy(c) {
      for (const h of c.onDestroyHandlers.slice()) h(c);
      c.onDestroyHandlers = [];
      c.itweenFSMAction = null;
    },
    methods: {
      iTweenOnStart(c, id) {
        if (c.itweenID === id) {
          const a = c.itweenFSMAction;
          a.fsm.event(a.get('startEvent'));
        }
      },
      iTweenOnComplete(c, id) {
        if (c.itweenID !== id) return;
        const a = c.itweenFSMAction;
        if (c.islooping) {
          if (!c.donotfinish) {
            a.fsm.event(a.get('finishEvent'));
            a.finish();
          }
        } else {
          a.fsm.event(a.get('finishEvent'));
          a.finish();
        }
      }
    }
  });

  // ---------------------------------------------------------------- iTweenFsmAction base (iTweenFsmAction.cs)
  function iTweenEnter(a, k) {
    const go = a.owner(k);
    if (!alive(go)) return;
    const ev = go.addComponent('iTweenFSMEvents', {});
    a.itweenEvents = ev;
    ev.itweenFSMAction = a;
    const st = iTweenState(a.rt);
    st.idCount++;
    a.itweenID = st.idCount;
    ev.itweenID = st.idCount;
    ev.donotfinish = !a.none('loopDontFinish') && B(a, 'loopDontFinish');
    ev.onDestroyHandlers.push(a.onDestroyEvents);
  }

  function iTweenIsLoop(a, v) {
    if (compAlive(a.itweenEvents)) a.itweenEvents.islooping = v;
  }

  function iTweenExit(a, k) {
    const go = a.owner(k);
    if (a.itweenEvents && a.itweenEvents._destroyed) a.itweenEvents = null;
    if (!alive(go)) return;
    if (compAlive(a.itweenEvents)) {
      a.rt.destroy(a.itweenEvents);
      a.itweenEvents = null;
    }
    if (a.none('stopOnExit') || B(a, 'stopOnExit')) itStopObjectType(go, a.itweenType);
  }

  // Common iTween action shape: OnEnter = OnEnteriTween; IsLoop when looping; DoiTween. OnExit = OnExitiTween.
  function iTweenActionDef(doiTween) {
    return {
      create(a) {
        a.itweenEvents = null;
        a.itweenType = '';
        a.itweenID = -1;
        a.onDestroyEvents = events => {
          removeLast(events.onDestroyHandlers, a.onDestroyEvents);
          if (a.itweenEvents === events) a.itweenEvents = null;
        };
      },
      enter(a) {
        iTweenEnter(a, 'gameObject');
        if (field(a, 'loopType', 0) !== 0) iTweenIsLoop(a, true);
        doiTween(a);
      },
      exit(a) {
        iTweenExit(a, 'gameObject');
      }
    };
  }

  // Hash entries shared by every ported iTween action (time | speed, delay, easetype, looptype, callbacks,
  // ignoretimescale, name). easeType field initialiser: linear (21).
  function iTweenCommonArgs(a, args) {
    if (a.none('speed')) args.set('time', a.none('time') ? 1 : F(a, 'time'));
    else args.set('speed', F(a, 'speed'));
    args.set('delay', a.none('delay') ? 0 : F(a, 'delay'));
    args.set('easetype', field(a, 'easeType', 21));
    args.set('looptype', field(a, 'loopType', 0));
    args.set('oncomplete', 'iTweenOnComplete');
    args.set('oncompleteparams', a.itweenID);
    args.set('onstart', 'iTweenOnStart');
    args.set('onstartparams', a.itweenID);
    args.set('ignoretimescale', !a.none('realTime') && B(a, 'realTime'));
    args.set('name', a.none('id') ? '' : S(a, 'id'));
    return args;
  }

  const AXIS_RESTRICTION = ['', 'x', 'y', 'z', 'xy', 'xz', 'yz']; // AxisRestriction names ('' for none)

  // LookAt section of iTweenMoveTo / MoveBy / MoveAdd (lookAtObject.Value.transform: C# NRE when null).
  function iTweenLookArgs(a, args) {
    if (!a.none('orientToPath')) args.set('orienttopath', B(a, 'orientToPath'));
    if (!a.none('lookAtObject')) {
      const p = GO(a, 'lookAtObject').transform.getPosition();
      args.set('looktarget', a.none('lookAtVector') ? p : vadd(p, V3(a, 'lookAtVector')));
    } else if (!a.none('lookAtVector')) args.set('looktarget', V3(a, 'lookAtVector'));
    if (!a.none('lookAtObject') || !a.none('lookAtVector')) args.set('looktime', a.none('lookTime') ? 0 : F(a, 'lookTime'));
  }

  // iTweenScaleBy.cs / iTweenScaleAdd.cs
  function iTweenScaleAmountDef(method) {
    return iTweenActionDef(a => {
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const v = a.none('vector') ? [0, 0, 0] : V3(a, 'vector');
      a.itweenType = 'scale';
      const args = iTweenCommonArgs(a, itHash('amount', v));
      args.set('type', 'scale');
      args.set('method', method);
      itLaunch(go, args);
    });
  }
  def('iTweenScaleBy', iTweenScaleAmountDef('by'));
  def('iTweenScaleAdd', iTweenScaleAmountDef('add'));

  // iTweenScaleTo.cs
  def('iTweenScaleTo', iTweenActionDef(a => {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    let v = a.none('vectorScale') ? [0, 0, 0] : V3(a, 'vectorScale');
    const ts = GO(a, 'transformScale');
    if (!a.none('transformScale') && alive(ts)) v = vadd(ts.transform.localScale, v);
    a.itweenType = 'scale';
    const args = iTweenCommonArgs(a, itHash('scale', v));
    args.set('type', 'scale');
    args.set('method', 'to');
    itLaunch(go, args);
  }));

  // iTweenMoveTo.cs (path nodes: transforms[] / vectors[] plain arrays of FsmGameObject / FsmVector3)
  def('iTweenMoveTo', iTweenActionDef(a => {
    const go = a.owner('gameObject');
    if (!alive(go)) return;
    const world = isWorld(a);
    let v = a.none('vectorPosition') ? [0, 0, 0] : V3(a, 'vectorPosition');
    const tp = GO(a, 'transformPosition');
    if (!a.none('transformPosition') && alive(tp)) {
      const parent = go.transform.parent;
      v = world || !parent ? vadd(tp.transform.getPosition(), v) : vadd(parent.inverseTransformPoint(tp.transform.getPosition()), v);
    }
    const args = itHash('position', v);
    iTweenCommonArgs(a, args);
    args.set('islocal', !world);
    args.set('axis', AXIS_RESTRICTION[field(a, 'axis', 0)] || '');
    iTweenLookArgs(a, args);
    const rawT = Array.isArray(a.p.transforms) ? a.p.transforms : [];
    const rawV = Array.isArray(a.p.vectors) ? a.p.vectors : [];
    if (rawT.length >= 2) {
      const n = rawT.length;
      const nodeObj = j => (U.paramIsNone(rawT[j]) ? null : a.fsm.value(rawT[j], a));
      const nodeVec = j => (U.paramIsNone(rawV[j]) ? [0, 0, 0] : (a.fsm.value(rawV[j], a) || [0, 0, 0]).slice());
      const tmp = new Array(n);
      if (!a.none('reverse') && B(a, 'reverse')) {
        for (let i = 0; i < n; i++) {
          const g = nodeObj(i);
          tmp[n - 1 - i] = !alive(g) ? nodeVec(i) : vadd(world ? g.transform.getPosition() : g.transform.localPosition, nodeVec(i));
        }
      } else {
        for (let j = 0; j < n; j++) {
          const g = nodeObj(j);
          // C# NRE when space is Self and the object has no parent
          tmp[j] = !alive(g) ? nodeVec(j) : vadd(world ? g.transform.getPosition() : go.transform.parent.inverseTransformPoint(g.transform.getPosition()), nodeVec(j));
        }
      }
      args.set('path', tmp);
      args.set('movetopath', a.none('moveToPath') || B(a, 'moveToPath'));
      args.set('lookahead', a.none('lookAhead') ? 1 : F(a, 'lookAhead'));
    }
    a.itweenType = 'move';
    args.set('type', 'move');
    args.set('method', 'to');
    itLaunch(go, args);
  }));

  // iTweenMoveBy.cs / iTweenMoveAdd.cs
  function iTweenMoveAmountDef(method) {
    return iTweenActionDef(a => {
      const go = a.owner('gameObject');
      if (!alive(go)) return;
      const args = itHash('amount', a.none('vector') ? [0, 0, 0] : V3(a, 'vector'));
      iTweenCommonArgs(a, args);
      args.set('space', field(a, 'space', 0));
      args.set('axis', AXIS_RESTRICTION[field(a, 'axis', 0)] || '');
      iTweenLookArgs(a, args);
      a.itweenType = 'move';
      args.set('type', 'move');
      args.set('method', method);
      itLaunch(go, args);
    });
  }
  def('iTweenMoveBy', iTweenMoveAmountDef('by'));
  def('iTweenMoveAdd', iTweenMoveAmountDef('add'));

  // iTweenStop.cs (iTweenFSMType names)
  const ITWEEN_FSM_TYPE = ['all', 'move', 'rotate', 'scale', 'shake', 'position', 'value', 'look'];
  def('iTweenStop', {
    enter(a) {
      if (a.none('id')) {
        const type = field(a, 'iTweenType', 0);
        if (type === 0) itStopAll(a.rt);
        else if (a.get('inScene') === true) itStopType(a.rt, ITWEEN_FSM_TYPE[type]);
        else {
          const go = a.owner('gameObject');
          if (alive(go)) itStopObjectTypeChildren(go, ITWEEN_FSM_TYPE[type], a.get('includeChildren') === true);
        }
      } else itStopByName(a.rt, S(a, 'id'));
      a.finish();
    }
  });

  // ============================================================================ PersonalObjectPool (PersonalObjectPool.cs)
  // Statics (_activePoolManagers, _extraSpawnedCount) per runtime. Prefabs are keyed like rt.pool (template).
  // Not ported: PreUnloadingScene / UnloadingScene / ForceReleasePoolManagers / DestroyMyPooledObjects (scene
  // unload; a fight restart builds a fresh runtime), tk2dSprite.ForceBuild in ObjectPool.CreatePool (render only).
  // IInitialisable: components whose def has methods OnAwake + OnStart (DoFullInitForcePool calls both).
  const POOLS = new WeakMap();
  function poolStatics(rt) {
    let s = POOLS.get(rt);
    if (!s) POOLS.set(rt, (s = { active: [], extraSpawnedCount: new Map() }));
    return s;
  }

  function poolKey(rt, prefab) {
    return rt.pool._template(prefab);
  }

  // ObjectPool.CountPooled / GetPooled(...).Count
  function countPooled(rt, prefab) {
    const list = rt.pool.pooled.get(poolKey(rt, prefab));
    return list ? list.length : 0;
  }

  // IInitialisable.DoFullInitForcePool
  function doFullInitForcePool(go) {
    const comps = [];
    const visit = g => {
      for (const c of g.components) {
        const m = c.def && c.def.methods;
        if (m && m.OnAwake && m.OnStart) comps.push(c);
      }
      for (const t of g.transform.children) visit(t.go);
    };
    visit(go);
    for (const c of comps) {
      c.def.methods.OnAwake(c);
      c.def.methods.OnStart(c);
    }
    PersonalObjectPool.createIfRequired(go, true);
  }

  // ObjectPool.CreatePool(prefab, size, runInitialisation)
  function objectPoolCreatePool(rt, prefab, size, runInitialisation) {
    if (!spawnable(prefab)) return;
    rt.pool.createPool(prefab, size);
    if (!runInitialisation) return;
    for (const item of (rt.pool.pooled.get(poolKey(rt, prefab)) || []).slice()) if (alive(item)) doFullInitForcePool(item);
  }

  function popOnAwake(c) {
    if (c.hasAwaken) return false;
    c.hasAwaken = true;
    poolStatics(c.rt).active.push(c);
    if (!c.startupPool) c.startupPool = [];
    if (alive(c.stealFromParent)) {
      const list = [];
      const pools = c.stealFromParent.getComponentsInChildren('PersonalObjectPool', true);
      for (let i = pools.length - 1; i >= 0; i--) {
        const p = pools[i];
        if (p === c || !p.startupPool) continue;
        for (let j = p.startupPool.length - 1; j >= 0; j--) {
          const item = p.startupPool[j];
          if (item.SpawnedCount <= 0) {
            list.push(item);
            p.startupPool.splice(j, 1);
          }
        }
      }
      // GroupBy(prefab) -> per group the largest size (first on ties) -> struct copy with size * 2
      const groups = new Map();
      for (const item of list) {
        const g = groups.get(item.prefab);
        if (!g || item.size > g.size) groups.set(item.prefab, item);
      }
      for (const item of groups.values()) c.startupPool.push(Object.assign({}, item, { size: item.size * 2 }));
    }
    for (let k = c.startupPool.length - 1; k >= 0; k--) if (!spawnable(c.startupPool[k].prefab)) c.startupPool.splice(k, 1);
    return true;
  }

  function popOnStart(c) {
    popOnAwake(c);
    if (c.hasStarted) return false;
    c.hasStarted = true;
    popCreateStartupPools(c);
    c.startFinished = true;
    return true;
  }

  function popCreatePool(c, prefab, initialPoolSize, runInitialisation, shared) {
    let num = initialPoolSize;
    if (num > 0) {
      if (!shared) num += countPooled(c.rt, prefab);
      objectPoolCreatePool(c.rt, prefab, num, runInitialisation);
    }
  }

  function popCreateStartupPools(c) {
    c.createdStartupPools = true;
    const list = c.startupPool;
    if (!list || list.length <= 0) return;
    c.poolsAdded = false;
    const extra = poolStatics(c.rt).extraSpawnedCount;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      const prefab = v.prefab;
      if (!spawnable(prefab)) continue;
      let num = v.size - v.SpawnedCount;
      if (num <= 0) continue;
      const key = poolKey(c.rt, prefab);
      const has = extra.has(key);
      if (has) {
        let num2 = extra.get(key); // a local copy: the dictionary entry is not decremented
        while (num > 0 && num2 > 0) {
          num--;
          num2--;
        }
      }
      if (num > 0) {
        const before = countPooled(c.rt, prefab);
        popCreatePool(c, prefab, num, v.initialiseSpawnedObjects, v.shared);
        v.SpawnedCount += countPooled(c.rt, prefab) - before;
        if (!has) extra.set(key, 0);
      }
    }
  }

  U.component('PersonalObjectPool', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.startupPool = Array.isArray(f.startupPool)
        ? f.startupPool.map(p => ({
          size: (p && p.size) | 0,
          prefab: p ? c.rt.ref(p.prefab, c.go) : null,
          SpawnedCount: 0,
          initialiseSpawnedObjects: !!(p && p.initialiseSpawnedObjects),
          shared: !!(p && p.shared)
        }))
        : null;
      c.stealFromParent = f.stealFromParent ? c.rt.ref(f.stealFromParent, c.go) : null;
      c.createdStartupPools = false;
      c.startFinished = false;
      c.poolsAdded = false;
      c.hasAwaken = false;
      c.hasStarted = false;
    },
    awake(c) {
      popOnAwake(c);
    },
    start(c) {
      popOnStart(c);
    },
    onDestroy(c) {
      if (!c.createdStartupPools) removeLast(poolStatics(c.rt).active, c);
    },
    methods: { OnAwake: popOnAwake, OnStart: popOnStart }
  });

  // Static API (PersonalObjectPool.EnsurePooledInScene etc.) for components and the runtime's ObjectPool.
  const PersonalObjectPool = {
    // EnsurePooledInScene(ownerObj, prefab, poolAmount, finished = true, initialiseSpawned = false, shared = false)
    ensurePooledInScene(ownerObj, prefab, poolAmount, finished = true, initialiseSpawned = false, shared = false) {
      const rt = ownerObj.rt;
      const size = Math.max(0, poolAmount - countPooled(rt, prefab));
      let pop = ownerObj.getComponent('PersonalObjectPool');
      if (!compAlive(pop)) pop = ownerObj.addComponent('PersonalObjectPool', {});
      popOnAwake(pop);
      if (pop.startupPool.every(p => p.prefab !== prefab)) {
        pop.startupPool.push({ size, prefab, SpawnedCount: 0, initialiseSpawnedObjects: initialiseSpawned, shared });
        pop.poolsAdded = true;
      }
      if (finished && pop.startFinished) popCreateStartupPools(pop);
    },
    ensurePooledInSceneFinished(ownerObj) {
      const pop = ownerObj.getComponent('PersonalObjectPool');
      if (compAlive(pop)) popCreateStartupPools(pop);
    },
    createIfRequired(go, forced = false) {
      const pop = go.getComponent('PersonalObjectPool');
      if (pop && pop.poolsAdded) {
        if (pop.startFinished) popCreateStartupPools(pop);
        else if (forced) popOnStart(pop);
      }
    },
    // ObjectPool.Spawn's instantiate branch (ObjectPool.cs:481)
    registerNewSpawned(rt, prefab, amount) {
      const extra = poolStatics(rt).extraSpawnedCount;
      const key = poolKey(rt, prefab);
      if (extra.has(key)) extra.set(key, extra.get(key) + amount);
    },
    activePoolManagers: rt => poolStatics(rt).active
  };
  U.PersonalObjectPool = PersonalObjectPool;

  // ============================================================================ GUID references
  // GuidComponent.cs / GuidManager.cs / GuidReference.cs (Assembly-CSharp-firstpass) and GuidReferenceHolder.cs.
  // A Guid is keyed by its serialised 16 bytes (array) or string; a fresh Guid.NewGuid is a per-runtime counter key.
  const GUID_EMPTY = 'guid:empty';
  const GUIDS = new WeakMap();
  function guidState(rt) {
    let s = GUIDS.get(rt);
    if (!s) GUIDS.set(rt, (s = { map: new Map(), newCount: 0 }));
    return s;
  }

  function guidKey(bytes) {
    if (Array.isArray(bytes) && bytes.length === 16) return bytes.every(b => !b) ? GUID_EMPTY : bytes.join(',');
    if (typeof bytes === 'string' && bytes !== '') return bytes;
    return null;
  }

  // GuidManager.InternalAdd
  function guidAdd(c) {
    const map = guidState(c.rt).map;
    const e = map.get(c.guid);
    if (!e) {
      map.set(c.guid, { go: c.go, onAdd: [], onRemove: [] });
      return true;
    }
    if (alive(e.go) && e.go !== c.go) return false;
    e.go = c.go;
    for (const f of e.onAdd.slice()) f(e.go);
    return true;
  }

  // GuidManager.InternalRemove
  function guidRemove(rt, guid) {
    const map = guidState(rt).map;
    const e = map.get(guid);
    if (e) for (const f of e.onRemove.slice()) f();
    map.delete(guid);
  }

  // GuidManager.ResolveGuidInternal
  function guidResolve(rt, guid, onAdd, onRemove) {
    const map = guidState(rt).map;
    let e = map.get(guid);
    if (!e) {
      e = { go: null, onAdd: [], onRemove: [] };
      map.set(guid, e);
    }
    if (onAdd) e.onAdd.push(onAdd);
    if (onRemove) e.onRemove.push(onRemove);
    return e.go;
  }

  // GuidComponent.CreateGuid (a collision gets a new Guid)
  function guidCreate(c) {
    if (guidKey(c.serializedGuid) === null) {
      c.guid = `guid:new:${++guidState(c.rt).newCount}`;
      c.serializedGuid = c.guid;
    } else if (c.guid === GUID_EMPTY) c.guid = guidKey(c.serializedGuid);
    if (c.guid !== GUID_EMPTY && !guidAdd(c)) {
      c.serializedGuid = null;
      c.guid = GUID_EMPTY;
      guidCreate(c);
    }
  }

  U.component('GuidComponent', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      c.serializedGuid = c.fields.serializedGuid === undefined ? null : c.fields.serializedGuid;
      c.guid = guidKey(c.serializedGuid) || GUID_EMPTY; // OnAfterDeserialize
    },
    awake(c) {
      guidCreate(c);
    },
    onDestroy(c) {
      guidRemove(c.rt, c.guid);
    }
  });

  U.component('GuidReferenceHolder', {
    extends: ['MonoBehaviour', 'Behaviour'],
    create(c) {
      const f = c.fields;
      c.localOverride = f.localOverride ? c.rt.ref(f.localOverride, c.go) : null;
      const r = f.reference || {};
      const ref = { guid: guidKey(r.serializedGuid) || GUID_EMPTY, cachedReference: null, isCacheSet: false };
      ref.added = go => { ref.cachedReference = go; }; // GuidReference.GuidAdded
      ref.removed = () => { // GuidReference.GuidRemoved
        ref.cachedReference = null;
        ref.isCacheSet = false;
      };
      c.reference = ref;
    }
  });

  // GuidReferenceHolder.ReferencedGameObject (GuidReference.gameObject caches the first resolution).
  function guidHolderReferenced(c) {
    if (alive(c.localOverride)) return c.localOverride;
    const ref = c.reference;
    if (ref.isCacheSet) return ref.cachedReference;
    ref.cachedReference = guidResolve(c.rt, ref.guid, ref.added, ref.removed);
    ref.isCacheSet = true;
    return ref.cachedReference;
  }
})();
