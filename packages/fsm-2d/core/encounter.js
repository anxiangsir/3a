// ============================================================================
// 3a/fsm-2d runtime: the boss factory. ThreeA.Fsm2D.boss(config) returns the encounter catalog registration module of a
// data-driven fight: one runtime (ThreeA.Fsm2D.create) per fight start, the platform bridge (the hero proxy and the
// GameCameras / GameManager / AudioManager / AreaTitle stand-ins as GameObjects with platform FSMs), the hit routing
// into HealthManagers (the main body through damageBoss' hooks, other bodies through api.hittable), DamageHero
// against the HeroBox, the camera locks, music cues / snapshots, the draw passes (sorting layers, order, depth) and
// the debug entries. Contract: local://unity-runtime-api.md §4.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;
  const P = UR.physics;

  const HERO_Z = 0.004;           // Hero_Hornet's transform z (sorting against Default-layer renderers)
  const HERO_ATTACK_LAYER = 17;   // the hero's damagers (layer 'Attack') meet a body only if their layers collide
  const HERO_BOX_LAYER = 20;

  // Platform components on the proxies: their methods are what FSMs reach with SendMessage / CallMethodProper.
  UR.component('HeroController', {
    extends: ['MonoBehaviour', 'Behaviour'],
    methods: Object.assign({
      FaceLeft(c) { c.rt.hooks.heroBridge.face(-1); },
      FaceRight(c) { c.rt.hooks.heroBridge.face(1); },
      IsParrying(c) { return c.rt.hooks.heroBridge.isParrying(); }
    }, Object.fromEntries(['RelinquishControl', 'RegainControl', 'StopAnimationControl', 'StartAnimationControl',
      'AffectedByGravity', 'FlipSprite', 'TakeQuickDamage', 'GetEntryGateName', 'RelinquishControlNotVelocity',
      'CancelAttackNotDownspikeBounce', 'SetAllowNailChargingWhileRelinquished', 'ResetGravity', 'CancelDamageRecoilSimple', 'RefillAll',
      'StartAnimationControlToIdleForcePlay'].map(m => [m, (c, ...args) => c.rt.hooks.hero().method(m, args.filter(v => v !== undefined))])))
  });
  UR.component('GameManager', {
    extends: ['MonoBehaviour', 'Behaviour'],
    methods: {
      // GameManager.FreezeMoment(int): EnemyDeath 1, BossStun 4, … (api.freezeMoment).
      FreezeMoment(c, type) { if (c.rt.api) c.rt.api.freezeMoment(typeof type === 'number' ? type : 1); }
    }
  });

  UR.boss = function boss(cfg) {
    return { id: cfg.id, install: api => install(api, cfg) };
  };

  // cfg.healthBar for bodies whose HP the FSMs reset per phase (SetHP; no HealthManager links): the lowest HP of the
  // bodies still in play (active, not dead) clamped to the current phase's HP, plus the HP of the phases to come. A body
  // still at its serialised hp, untouched (before the FSM's first SetHP), counts as the phase's full HP. While a body
  // holds a transitional HP >= frozenAt (SetHP 9999 / 99999 between phases, set in the same frame as the ZERO HP that
  // ended the phase) the bar is frozen at the phases to come (the current one spent), never above its last value.
  // o: { bodies: [paths], control: [path, fsmName], phase: Int variable (1-based), phaseHp: [Int variables], frozenAt }
  UR.boss.phaseHealth = function phaseHealth(o) {
    const table = (rt) => {
      const go = rt.byPath(o.control[0]);
      const f = go && go.fsm(o.control[1]);
      return f ? { f, hp: o.phaseHp.map(n => Math.max(0, f.getValue(n) || 0)) } : null;
    };
    return {
      max(rt) {
        const t = table(rt);
        return t ? t.hp.reduce((s, v) => s + v, 0) || 1 : 1;
      },
      value(rt, prev) {
        const t = table(rt);
        if (!t) return prev ?? 0;
        if (!t.f.activeState) return prev ?? this.max(rt); // before the phase table's FSM has started (its SetHP)
        const phase = Math.max(1, Math.min(t.hp.length, t.f.getValue(o.phase) || 1));
        let low = Infinity;
        for (const p of o.bodies) {
          const go = rt.byPath(p);
          const hm = go && go.getComponent('HealthManager');
          if (!hm) continue;
          if (hm.isDead) { // killed outright (InstaDeath): its phase is spent
            low = Math.min(low, 0);
            continue;
          }
          if (!go.activeInHierarchy) continue;
          if (hm.hp >= o.frozenAt) {
            let rest = 0;
            for (let i = phase; i < t.hp.length; i++) rest += t.hp[i];
            return Math.min(prev ?? rest, rest);
          }
          low = Math.min(low, hm.hp === hm.initHp && !hm.hasTakenDamage ? Infinity : hm.hp);
        }
        if (low === Infinity) return prev ?? this.max(rt);
        let v = Math.max(0, Math.min(low, t.hp[phase - 1]));
        for (let i = phase; i < t.hp.length; i++) v += t.hp[i];
        return v;
      }
    };
  };

  function install(api, cfg) {
    const hero = api.hero || api.player;
    const { audio, ctx } = api;
    const data = cfg.data;
    const assets = data.assets || {};
    const id = cfg.id;
    const arenaKey = cfg.arena.key;

    // ---------------------------------------------------------------- assets
    const ASSETS = api.assetGroup(id);
    const images = new Map();
    const imageOf = (file) => {
      if (!file) return null;
      let img = images.get(file);
      if (!img) images.set(file, (img = ASSETS.image(file)));
      return img;
    };
    const files = {};
    const music = {};
    for (const [key, a] of Object.entries(assets)) {
      if (a.type === 'tk2dSpriteCollectionData') {
        for (const s of Object.values(a.sprites || {})) if (s.image) imageOf(s.image.file);
      } else if (a.type === 'Sprite' && a.image) imageOf(a.image.file);
      else if (a.type === 'AudioClip' && a.file) files[key] = a.file;
    }
    // Hero clips (cfg.heroClips: Knight library clip name -> its frames' folder, or the extract_hero_clips.py JSON
    // line { folder, count, fps, wrapMode, loopStart, events }): the hero proxy's tk2dSpriteAnimator plays them when an
    // FSM targets the Hero (Tk2dPlay* / Tk2dWatchAnimationEvents) and the hero shows the frame (api.heroClip, driven).
    // The exported Knight library supplies fps / wrap / frames / trigger frames when the fight has it.
    const heroClips = new Map(); // name -> { clip (tk2d), meta (api.heroClip), seq }
    // Registered as a fight asset (rt.asset / tk2d library refs resolve by key).
    const HERO_LIBRARY = 'tk2dSpriteAnimation:Hero Proxy';
    const heroLibrary = { type: 'tk2dSpriteAnimation', name: 'Hero Proxy', clips: [] };
    if (cfg.heroClips) assets[HERO_LIBRARY] = heroLibrary;
    {
      const knight = assets[cfg.heroLibrary || 'tk2dSpriteAnimation:Knight'];
      for (const [name, spec] of Object.entries(cfg.heroClips || {})) {
        const s = typeof spec === 'string' ? { folder: spec } : spec;
        const src = knight && (knight.clips || []).find(c => c.name === name);
        const clip = src ? Object.assign({}, src, { frames: src.frames.map(f => Object.assign({}, f)) }) : {
          name, fps: s.fps, loopStart: s.loopStart || 0, wrapMode: s.wrapMode || 'Once',
          frames: Array.from({ length: s.count }, (_, i) => {
            const ev = (s.events || []).find(e => e.frame === i);
            return ev ? { spriteId: -1, event: { info: ev.info, int: ev.int, float: ev.float } } : { spriteId: -1 };
          })
        };
        if (!clip.fps || !clip.frames.length) continue;
        const seq = `heroclip:${s.folder}`;
        ASSETS.sequence(seq, s.folder, clip.frames.length);
        heroLibrary.clips.push(clip);
        heroClips.set(name, {
          clip, seq,
          meta: { frames: clip.frames.length, fps: clip.fps, wrap: clip.wrapMode, loopStart: clip.loopStart || 0, ppu: s.ppu || 64 }
        });
      }
    }
    // AudioManager's music: one AudioSource per MusicChannels channel (Main, MainAlt, Action, Sub, Tension, Extra), each
    // playing through the music mixer's group of that name. Every exported channel of a cue (schema:
    // music[].channels[].file) is a bgm set `<id>:MusicCue:<cue>:<channel>`; a cue's sets play together.
    const MUSIC_GROUPS = ['Main', 'Main Alt', 'Action', 'Sub', 'Tension', 'Extra'];
    const cueSets = {}; // MusicCue asset key -> [{ set, group }]
    for (const m of data.music || []) {
      cueSets[`MusicCue:${m.cue}`] = (m.channels || []).filter(ch => ch.file).map(ch => {
        const set = `${id}:MusicCue:${m.cue}:${ch.channel}`;
        music[set] = { url: ch.file, volume: cfg.musicVolume ?? 0.5 };
        return { set, group: MUSIC_GROUPS[ch.channel] };
      });
    }
    ASSETS.audio(files, music);
    if (data.particleSet) ASSETS.particleSet(typeof data.particleSet === 'string' ? data.particleSet : data.particleSet.name);
    const arenaUnity = Object.assign({}, data.arena || {}, cfg.arena.unity || {});
    const bands = arenaUnity.layers && arenaUnity.layers.length ? api.assetBank({ clips: {}, arena: arenaUnity }, `${id}_arena`, ASSETS.image) : null;
    if (arenaUnity.grading) api.installArenaGrading(`${id}-grade`, arenaUnity.grading);

    // ---------------------------------------------------------------- state
    let rt = null;
    let world = null;
    let mainGo = null;
    let mainHm = null;
    let heroGo = null;
    let heroBoxGo = null;
    let heroWritten = null;     // the hero proxy position syncHero wrote (Unity units)
    let heroShown = true;       // the hero proxy MeshRenderer state last applied to the hero
    let heroAnim = null;        // the hero proxy's tk2dSpriteAnimator
    let heroClipShown = null;   // the clip heroClipSync last started on the hero
    let heroClipTime = 0;
    let lastHit = null;
    let titleKey = null;
    let currentCue = null;
    let pendingCue = null;       // ApplyMusicCue's delayed start: { key, t }
    const mixers = new Map();    // AudioMixer name -> { groups, db, from, to, t, time }
    let victoryAt = -1;
    let victoryShown = false;
    let fightTime = 0;           // simulated seconds since start (cfg.events)
    let pendingEvents = [];      // cfg.events not sent yet: { at, path, fsm, event }
    let fx = [];                 // effects drawn in front (nail clash sparks)
    const timers = [];           // { t, fn }: simulated-time callbacks (NailParryRecover 0.1 s after a clash)
    const transitions = [];      // debug: recent FSM state changes
    let victoryReached = false;  // cfg.victory.state entered
    const shakes = new Map();   // rumble profiles held until cancelled
    let rumblingMed = false;    // CameraParent 'CameraShake' RumblingMed
    const hittables = new Map(); // extra HealthManager bodies registered with api.hittable
    const lockAreas = [];        // live camera lock areas (arena.camLockAreas.unity)
    const staticLocks = (() => {
      const groups = arenaUnity.camLockAreas || {};
      const g = groups[arenaUnity.lock] || groups[Object.keys(groups)[0]] || [];
      return g.slice();
    })();
    if (arenaUnity.camLockAreas || arenaUnity.cameraRig) arenaUnity.camLockAreas = Object.assign({}, arenaUnity.camLockAreas, { unity: lockAreas });

    // The actor the core reads (canvas px; hp / maxHp through the main HealthManager). With cfg.healthBar (fights whose
    // HP lives on several HealthManagers, e.g. two bodies whose phase HP the FSMs reset) the core's hp is the bar's
    // value and its drops go to the main HealthManager as deltas (damageBoss: `hp -= damage`).
    let barPrev = null;
    const barValue = () => {
      if (!rt) return barPrev ?? 0;
      barPrev = cfg.healthBar.value(rt, barPrev);
      return barPrev;
    };
    const actor = {
      x: 0, y: 0, vx: 0, vy: 0, facing: 1, phase2: false, state: 'unity', stateTimer: 0,
      hurtFlash: 0, hurtKickTimer: 0, hurtKickX: 0, bodyOffsetX: 0, bodyOffsetY: 0, bodyHalfWidth: 0, bodyHalfHeight: 0,
      radiusX: 0, radiusY: 0, damageScaling: [1, 1, 1, 1, 1], maxHp: 1,
      get hp() {
        if (cfg.healthBar) return barValue();
        return mainHm ? mainHm.hp : 0;
      },
      set hp(v) {
        if (!mainHm) return;
        if (cfg.healthBar) mainHm.hp = Math.max(Math.round(mainHm.hp + (v - this.hp)), -1000);
        else mainHm.hp = Math.max(Math.round(v), -1000);
      }
    };
    // The hint script's read-only view of the live fight (move hints): getters over the per-start state, so
    // it always reads the current runtime (a restart rebuilds rt and the objects).
    const coachView = {
      get rt() { return rt; },
      get mainGo() { return mainGo; },
      get mainHm() { return mainHm; },
      get heroGo() { return heroGo; },
      get actor() { return actor; },
      get arena() { return data.arena; },
      id,
      body: cfg.body,
      mainFsm: cfg.mainFsm || 'Control'
    };

    // ---------------------------------------------------------------- hooks the runtime calls
    const heroBridge = {
      face(dir) { hero.facing = dir; },
      isParrying() { return hero.skillState === 'parry' || hero.skillState === 'parry_clash' || hero.skillState === 'parry_cross'; }
    };
    // hooks.hero(): the hero queries the hero actions use (hero controller / state / performance / loadout).
    const heroInfo = {
      get go() { return heroGo; },
      get facing() { return hero.facing; },
      get dead() { return hero.hp <= 0; },
      cState(name) {
        switch (name) {
          case 'onGround': return hero.onGround;
          case 'facingRight': return hero.facing === 1;
          case 'dashing': return hero.dashTimer > 0;
          case 'wallSliding': return hero.onWall !== 0 && !hero.onGround;
          case 'touchingWall': return hero.onWall !== 0;
          case 'dead': return hero.hp <= 0;
          case 'hazardDeath': case 'hazardRespawning': return hero.hazardTime >= 0;
          case 'invulnerable': return hero.invulnTimer > 0;
          case 'recoiling': return hero.damageRecoilTimer > 0;
          case 'attacking': return hero.swingStartupTimer > 0 || hero.swingActiveTimer > 0;
          case 'isBinding': return hero.skillState === 'bind';
          case 'parrying': return heroBridge.isParrying();
          case 'jumping': return !hero.onGround && hero.vy < 0;
          case 'falling': return !hero.onGround && hero.vy > 0;
          default:
            warnOnce(`cState:${name}`, `[3a/fsm-2d] hero cState '${name}' is not mapped (false)`);
            return false;
        }
      },
      // HeroController.CanTakeDamage (+ HeroInvincibilitySource.IsActive)
      canTakeDamage() {
        return api.gameState === 'playing' && hero.hp > 0 && hero.invulnTimer <= 0 && hero.hazardTime < 0 &&
          !api.heroCatch.invincible && !(hero.parryInvulnTimer > 0) && !heroSourceInvincible();
      },
      method(name, args) {
        switch (name) {
          case 'IsParryInvulnerable': case 'IsParryingActive': return heroBridge.isParrying();
          case 'IsHurt': return hero.damageRecoilTimer > 0;
          // HeroController.TakeQuickDamage(damage, canDie): DoSpecialDamage (the port's quick damage never kills).
          case 'TakeQuickDamage': api.heroCatch.takeQuickDamage(args && args.length ? args[0] : 1); return undefined;
          // HeroController.GetEntryGateName: the transition gate the hero entered the scene through (cfg.entryGate).
          case 'GetEntryGateName': return cfg.entryGate || '';
          default: {
            const fn = heroControlMethod(name);
            if (fn) return fn(...(args || []));
            if (name === 'FlipSprite') {
              hero.facing = -hero.facing;
              return undefined;
            }
            warnOnce(`heroMethod:${name}`, `[3a/fsm-2d] HeroControllerMethods ${name} is not mapped`);
            return undefined;
          }
        }
      },
      crestEquipped(name) { return String(api.heroCrestId()).toLowerCase() === String(name).toLowerCase(); },
      performance(ux, uy, useRange) {
        const s = api.heroPerformance(ux, uy, useRange ? 5 : Infinity);
        return s;
      }
    };
    const warned = new Set();
    function warnOnce(key, msg) {
      if (warned.has(key)) return;
      warned.add(key);
      console.warn(msg);
    }
    // HeroInvincibilitySource.IsActive: a live source (components.js) blocks HeroController.TakeDamage.
    const heroSourceInvincible = () => !!(rt && rt.heroInvincible && rt.heroInvincible.size);
    // HeroController control methods (RelinquishControl, RegainControl, Stop/StartAnimationControl, AffectedByGravity,
    // FlipSprite, …) through the platform's api.heroControl when it provides them.
    const heroControlMethod = (name) => {
      const hc = api.heroControl;
      const fn = hc && hc[name.charAt(0).toLowerCase() + name.slice(1)];
      return typeof fn === 'function' ? fn.bind(hc) : null;
    };

    const hooks = {
      hero: () => heroInfo,
      heroBridge,
      heroBox: () => (heroBoxGo && heroBoxGo.activeSelf ? heroBoxGo : null),
      heroBoxTouches(col) {
        const s = col.shape();
        const h = api.heroBoxUnits();
        if (!h) return false;
        if (s.circle) return api.heroBoxHitsCircle(s.circle[0], s.circle[1], s.circle[2]);
        return s.parts.some(p => api.heroBoxHitsPolygon(p));
      },
      // HeroController.TakeDamage from a DamageHero (HeroBox) / DamageHeroDirectly.
      hurtHero(masks, sourceUx, dh) {
        if (heroSourceInvincible()) return;
        const isVoid = !!(dh && (dh.damagePropertyFlags & 1));
        api.hurtHornet(masks, api.unitPxX(sourceUx), isVoid);
      },
      // DamageHeroDirectly (isInvincible / parrying off, TakeDamage from the damager's side; HERO DAMAGED ends Wound
      // Start: api.heroCatch.damageDirectly). A SPIKES / SINK hazard is TakeDamage(hazardType): DieFromHazard and the
      // hazard respawn (api.heroHazardHit; TakeDamage makes a SPIKES hit 1 mask, HeroController.cs:5285).
      damageHeroDirectly(go, amount, hazard) {
        if (heroSourceInvincible()) return;
        if (hazard === 'SPIKES' || hazard === 'SINK') {
          api.heroCatch.invincible = false;
          if (hero.skillState === 'parry') hero.skillState = null;
          if (amount > 0) api.heroHazardHit(hazard === 'SPIKES' ? 1 : amount, false);
          return;
        }
        api.heroCatch.damageDirectly(amount, go.transform.getPosition()[0]);
      },
      heroEvent(name) { heroEvent(name); },
      roar: {
        start(ux, uy, o) {
          if (o.noVisual) return;
          api.startRoarEmitter(api.unitPxX(ux), api.unitPxY(uy), o.burst, o.stunHero);
        },
        end() { api.endRoarEmitter(); }
      },
      shake(key, prof, freeze) { doShake(key, prof); },
      cancelShake(key) {
        if (key) shakes.delete(key);
        else shakes.clear();
      },
      bossTitle(key, displayRight) {
        titleKey = key;
        api.showBossTitle(displayRight);
      },
      // AudioMixerSnapshot.TransitionTo(time): every group of the snapshot's mixer moves linearly in dB from its
      // current volume to the snapshot's over `time` (the exported snapshot: mixer, groups, volumes). The music mixer
      // scales the cue's channels; the Actors mixer's master at -80 dB fades the actors out.
      snapshot(name, time, snap) {
        const entry = snap || assets[`AudioMixerSnapshotController:${name}`];
        if (!entry || !entry.volumes) return;
        const m = mixerState(entry);
        m.from = Object.assign({}, m.db);
        m.to = entry.volumes;
        m.t = 0;
        m.time = Math.max(0, time || 0);
        if (m.groups.Actors !== undefined && (entry.volumes.Master ?? 0) <= -80) audio.fadeOutActors(m.time);
        stepMixer(m, 0);
      },
      // AudioManager.ApplyMusicCue(cue, delay): the current cue again changes nothing; another one becomes current at
      // once and, after `delay` (realtime), stops the music and starts its channels from 0 (a cue without exported
      // clips is silence).
      musicCue(key, delay) {
        if (key === currentCue) return;
        currentCue = key;
        pendingCue = { key, t: Math.max(0, delay || 0) };
        if (pendingCue.t <= 0) startCue();
      },
      // An AudioSource's output AudioMixerGroup as a linear gain (its group's and parents' dB in the mixer's current
      // state, from the mixer's start snapshot until a snapshot applies); a group of the music mixer also follows the
      // platform's BGM switch. Unknown / unexported groups: 1.
      mixerGroupGain(entry) {
        if (!entry || !entry.mixer || !entry.groups || !entry.group) return 1;
        const m = mixerState(entry);
        const music = MUSIC_GROUPS.every(g => m.groups[g] !== undefined);
        return groupGain(m, entry.group) * (music && !audio.bgmEnabled ? 0 : 1);
      },
      isInEditor: null,             // per fight: the mode's (cfg.variants) or cfg.isInEditor (build)
      blockedHitEffect() {}
    };

    function mixerState(entry) {
      let m = mixers.get(entry.mixer);
      if (!m) {
        const start = (entry.start && entry.start.volumes) || {};
        const db = {};
        for (const g of Object.keys(entry.groups || {})) db[g] = start[g] ?? 0;
        m = { groups: entry.groups || {}, db, from: null, to: null, t: 0, time: 0 };
        mixers.set(entry.mixer, m);
      }
      return m;
    }
    function stepMixer(m, dt) {
      if (m.to) {
        m.t += dt;
        const f = m.time > 0 ? Math.min(1, m.t / m.time) : 1;
        for (const g of Object.keys(m.db)) if (m.to[g] !== undefined) m.db[g] = m.from[g] + (m.to[g] - m.from[g]) * f;
        if (f >= 1) m.to = null;
      }
      applyMusicMix();
    }
    // A group's level: its dB plus its parents' (Master), as a linear gain.
    function groupGain(m, group) {
      let db = 0;
      for (let g = group; g; g = m.groups[g]) db += m.db[g] ?? 0;
      return Math.pow(10, db / 20);
    }
    function musicMixer() {
      for (const m of mixers.values()) if (MUSIC_GROUPS.every(g => m.groups[g] !== undefined)) return m;
      return null;
    }
    // Without the music mixer's exported snapshot data the channels stay silent (re-export the fight: fight.py writes
    // the snapshots' volumes), never a guessed level.
    function applyMusicMix() {
      const m = musicMixer();
      if (!m && (cueSets[currentCue] || []).length) warnOnce('music:mixer', `[3a/fsm-2d] ${id}: no music mixer snapshot data in the export; music stays silent`);
      for (const { set, group } of cueSets[currentCue] || []) audio.setBGMMix(set, m ? groupGain(m, group) : 0);
    }
    function startCue() {
      const key = pendingCue.key;
      pendingCue = null;
      audio.stopBGM();
      const sets = cueSets[key] || [];
      if (!sets.length) return;
      // The music mixer as the scene leaves it before any snapshot: its start snapshot.
      const snap = Object.values(assets).find(a => a.type === 'AudioMixerSnapshotController' && a.volumes && MUSIC_GROUPS.every(g => a.groups[g] !== undefined));
      if (snap) mixerState(snap);
      audio.setBGMTrack(sets[0].set, sets.slice(1).map(s => s.set));
      applyMusicMix();
      audio.startBGM();
    }
    // ApplyMusicCue's delay (WaitForSecondsRealtime) and the snapshot transitions, per simulated frame.
    function updateAudio(dt) {
      if (pendingCue && (pendingCue.t -= dt) <= 0) startCue();
      for (const m of mixers.values()) if (m.to) stepMixer(m, dt);
    }

    function doShake(key, prof) {
      // CameraShakeProfile: Shake (0) magnitude over duration (decay curve ~ linear), Rumble (1) until cancelled.
      if (prof.type === 1) shakes.set(key, prof);
      else api.shakeCamera({ amplitude: (prof.magnitude || 0) * api.HERO_PIXELS_PER_UNIT, duration: prof.duration || 0.2, circle: true });
    }

    // Events sent to the hero proxy: the multi-wounder's MULTI WOUND / DOUBLE STRIKE (api.heroCatch.multiWound with
    // the 'Roar and Wound States' Multi Wounder), roar lock events (the platform emitter drives the lock itself).
    function heroEvent(name, ed) {
      if (name === 'MULTI WOUND 3' || name === 'MULTI DOUBLE STRIKE' || name === 'MULTI WOUND' || name === 'MULTI LAG HIT' || name === 'MULTI HIT NO EFFECT') {
        const rw = heroGo && heroGo.fsm('Roar and Wound States');
        const src = rw && rw.getValue('Multi Wounder');
        const ux = src ? src.transform.getPosition()[0] : api.heroUx();
        api.heroCatch.multiWound({ ux }, { type: name === 'MULTI WOUND' ? 'MULTI WOUND 3' : name, blackThreaded: !!(rw && rw.getValue('Damaged By Void Multihitter')) });
      }
      // WOUND START (Get Sender -> Wound Start: held until WOUND END / 4 s) and WOUND END.
      if (name === 'WOUND START') {
        const src = ed && ed.sentByGameObject;
        api.heroCatch.woundStart({ ux: src ? src.transform.getPosition()[0] : api.heroUx() });
      }
      if (name === 'WOUND END') api.heroCatch.woundEnd();
      // MULTI WOUND HAZARD / STEAM -> 'Multihit Hazard' / 'Multihit Hazard - Steam' (0.35 s hold); the steam variant
      // then spawns the global Knight Steam Death Effect at the hero (z -0.003) when the fight exports it.
      if (name === 'MULTI WOUND HAZARD' || name === 'MULTI WOUND STEAM') {
        const steam = name === 'MULTI WOUND STEAM';
        const fx = steam && rt ? rt.prefabs.get('Knight Steam Death Effect') : null;
        api.heroCatch.hazardWound({ ux: api.heroUx() }, {
          steam,
          onDone: fx ? () => {
            if (!rt || !heroGo) return;
            const p = heroGo.transform.getPosition();
            rt.pool.spawn(fx, null, [p[0], p[1], p[2] - 0.003]);
          } : null
        });
      }
    }

    // ---------------------------------------------------------------- the runtime per fight
    function createProxies() {
      // Hero_the hero: tag Player, layer 9, a body collider (HeroController box) and its HeroBox (layer 20 trigger).
      heroGo = rt.createObject('Hero_Hornet', { tag: 'Player', layer: 9 });
      heroGo.addComponent('Rigidbody2D', { bodyType: 'Dynamic', external: true, gravityScale: 0 });
      heroGo.addComponent('BoxCollider2D', { offset: [0, 0], size: [0.5, 1], isTrigger: false });
      heroGo.addComponent('HeroController', {});
      // The hero's MeshRenderer (SetMeshRenderer on $Hero shows / hides the hero: api.heroVisible) and tk2dSpriteAnimator
      // (her clips: cfg.heroClips, shown through api.heroClip).
      heroShown = !hero.hidden;
      heroGo.addComponent('MeshRenderer', { enabled: heroShown });
      heroAnim = cfg.heroClips ? heroGo.addComponent('tk2dSpriteAnimator', { library: { asset: HERO_LIBRARY } }) : null;
      heroClipShown = null;
      heroClipTime = 0;
      heroBoxGo = rt.createObject('HeroBox', { parent: heroGo, layer: HERO_BOX_LAYER });
      heroBoxGo.addComponent('BoxCollider2D', { offset: [0, 0], size: [0.5, 1], isTrigger: true });
      rt.addPlatformFsm(heroGo, 'Roar and Wound States', {
        variables: [{ name: 'Multi Wounder', type: 'GameObject', value: null }, { name: 'Damaged By Void Multihitter', type: 'Bool', value: false }],
        onEvent: heroEvent
      });
      for (const pf of (cfg.heroPlatformFsms || UR.defaultHeroPlatformFsms || [])) {
        rt.addPlatformFsm(heroGo, pf.name, typeof pf.def === 'function' ? pf.def(rt, heroGo) : pf.def);
      }
      // _GameCameras / CameraParent 'CameraShake'
      const camParent = rt.createObject('CameraParent', {});
      rt.addPlatformFsm(camParent, 'CameraShake', {
        // RumblingMed / RumblingSmall: the looping ShakePositionV2 of $AverageShake (0.15) / $SmallShake (0.08 u).
        variables: [{ name: 'RumblingMed', type: 'Bool', value: false }, { name: 'RumblingSmall', type: 'Bool', value: false }],
        onEvent(name) {
          const S = api.CAMERA_SHAKE;
          const map = { BigShake: S.big, AverageShake: S.average, EnemyKillShake: S.enemyKill, SmallShake: S.small, 'Big Shake Quick': S.bigQuick, BigShakeQuick: S.bigQuick };
          if (map[name]) api.shakeCamera(map[name]);
          else if (name === 'CancelShake') rumblingMed = false;
          else warnOnce(`camshake:${name}`, `[3a/fsm-2d] CameraShake event '${name}' is not mapped`);
        }
      });
      const mainCamera = rt.createObject('MainCamera', { tag: 'MainCamera' });
      const gm = rt.createObject('GameManager', {});
      gm.addComponent('GameManager', {});
      const am = rt.createObject('AudioManager', {});
      const areaTitle = rt.createObject('AreaTitle', {});
      rt.addPlatformFsm(areaTitle, 'Area Title Control', { variables: [], onEvent() {} });
      const hud = rt.createObject('HUD Canvas', {});
      rt.addPlatformFsm(hud, 'Slide Out', { variables: [], onEvent(name) { if (name === 'OUT') api.hudOut(true); if (name === 'IN') api.hudOut(false); } });
      const globals = { Hero: heroGo, CameraParent: camParent, MainCamera: mainCamera, GameManager: gm, AudioManager: am, AreaTitle: areaTitle, 'HUD Canvas': hud };
      for (const [name, go] of Object.entries(globals)) {
        const v = rt.globals.get(name);
        if (v) v.value = go;
      }
      hooks.areaTitleGo = () => areaTitle;
      hooks._camParent = camParent;
    }

    // Hero proxy transform / colliders from the hero (before each frame: the fixed steps see her current pose).
    function syncHero() {
      const p = api.heroPivotUnits();
      heroGo.transform.setPosition([p.ux, p.uy, HERO_Z]);
      heroWritten = [p.ux, p.uy];
      heroGo.transform.setLocalScale([hero.facing === 1 ? -1 : 1, 1, 1]);
      const body = heroGo.getComponent('BoxCollider2D');
      const r = api.heroRectUnits();
      body.offset = [(r.cx - p.ux) * (hero.facing === 1 ? -1 : 1), r.cy - p.uy];
      body.size = [r.rx * 2, r.ry * 2];
      const hb = api.heroBoxUnits();
      const hbc = heroBoxGo.getComponent('BoxCollider2D');
      if (hb) {
        hbc.offset = [(hb.cx - p.ux) * (hero.facing === 1 ? -1 : 1), hb.cy - p.uy];
        hbc.size = [hb.rx * 2, hb.ry * 2];
        if (!hbc.enabled) hbc.setEnabled(true);
      } else if (hbc.enabled) hbc.setEnabled(false);
      body.setEnabled(hero.hp > 0);
    }

    // An FSM that moved the hero proxy (SetPosition* / Translate / AnimatePositionTo on $Hero) moves the hero; its
    // MeshRenderer switch shows / hides her. Checked after each fixed step, Update and LateUpdate.
    function heroWriteBack() {
      if (!heroGo || !heroWritten) return;
      const q = heroGo.transform.getPosition();
      if (Math.abs(q[0] - heroWritten[0]) > 1e-5 || Math.abs(q[1] - heroWritten[1]) > 1e-5) {
        api.heroSetPos(q[0], q[1]);
        heroWritten = [q[0], q[1]];
        // Physics2D pushes her body collider out of a floor it was placed into (contact resolution): feet below a
        // solid floor by less than her half height end on it.
        const gy = api.getGroundY();
        if (api.isGroundSolidAt(hero.x) && hero.y > gy && hero.y - gy <= api.heroRectUnits().ry * api.HERO_PIXELS_PER_UNIT) {
          hero.y = gy;
          if (hero.vy > 0) hero.vy = 0;
          const p = api.heroPivotUnits();
          heroGo.transform.setPosition([p.ux, p.uy, q[2]]);
          heroWritten = [p.ux, p.uy];
        }
      }
      const mr = heroGo.getComponent('MeshRenderer');
      if (mr && mr.enabled !== heroShown) {
        heroShown = mr.enabled;
        api.heroVisible(heroShown);
      }
    }

    // The hero proxy's tk2dSpriteAnimator drives the clip the hero shows (api.heroClip, driven: its frame each frame);
    // a new clip or a restart (Play) starts it again. Clips without frames in cfg.heroClips are warned once.
    function heroClipSync() {
      const clip = heroAnim && heroAnim.currentClip;
      if (!clip) return;
      const h = heroClips.get(clip.name);
      if (!h) {
        warnOnce(`heroClip:${clip.name}`, `[3a/fsm-2d] hero clip '${clip.name}' has no frames (cfg.heroClips)`);
        return;
      }
      if (clip !== heroClipShown || heroAnim.clipTime < heroClipTime) {
        api.heroClip.play(clip.name, h.meta, { seq: h.seq, driven: true });
        heroClipShown = clip;
      }
      heroClipTime = heroAnim.clipTime;
      if (api.heroClip.current === clip.name) api.heroClip.frame(Math.min(heroAnim.currentFrame, h.meta.frames - 1));
    }

    // modeConfig: the menu mode's `config` (bosses/catalog.js); `{ variant }` picks cfg.variants[variant], whose
    // disable / isInEditor / events replace the config's for that fight (e.g. a start through the data's editor branch).
    function build(modeConfig) {
      teardown();
      const variant = Object.assign({}, cfg, (modeConfig && cfg.variants && cfg.variants[modeConfig.variant]) || {});
      hooks.isInEditor = variant.isInEditor || null;
      rt = UR.create(data, {
        api, hooks, seed: (Math.random() * 4294967296) >>> 0, playerData: Object.assign({}, cfg.playerData || {}),
        isEditor: false
      });
      rt.voices = new Set();
      // Transition log (debug: the last 400 state changes) and the victory state: entering cfg.victory.state of an
      // FSM named cfg.victory.fsm ends the fight; with `skip` that state's actions are not run (what follows is the
      // game's outro, not the fight).
      transitions.length = 0;
      victoryReached = false;
      rt.log = (fsm, from, to, ev) => {
        transitions.push({ t: fightTime, go: fsm.go.path, fsm: fsm.name, from, to, ev });
        if (transitions.length > 400) transitions.shift();
        const v = cfg.victory;
        if (v && v.fsm === fsm.name && v.state === to && (!v.prefab || fsm.go.prefab === v.prefab) && (!v.path || fsm.go.path === v.path)) {
          victoryReached = true;
          if (v.skip) for (const a of fsm.getState(to).actions) a.enabled = false;
        }
      };
      rt.emitters = new Set();
      // The runtime copies opts.hooks: share the factory's object so hooks set later (physics, proxies) reach it.
      rt.hooks = hooks;
      world = P.worldOf(rt);
      hooks.physics = (fdt) => {
        world.step(fdt);
        U.damageHeroPass(rt);
        heroWriteBack();
      };
      hooks.beforeFrame = syncHero;
      hooks.afterUpdate = heroWriteBack;
      hooks.afterLateUpdate = () => {
        heroWriteBack();
        heroClipSync();
      };
      createProxies();
      syncHero();
      // Objects a fight (or its mode) leaves out (disable: e.g. Karmelita's gauntlet in her direct mode), before load.
      for (const p of variant.disable || []) {
        const go = rt.byPath(p);
        if (go) go.activeSelf = false;
      }
      rt.load();
      // the hero's own child objects the fight's FSMs reach on the Hero (cfg.heroSetup builds stand-ins: the hero prefab
      // is not exported).
      if (cfg.heroSetup) cfg.heroSetup(rt, heroGo, api);
      mainGo = rt.byPath(cfg.body);
      mainHm = mainGo && mainGo.getComponent('HealthManager');
      if (!mainHm) throw new Error(`ThreeA.Fsm2D.boss '${id}': no HealthManager at '${cfg.body}'`);
      barPrev = null;
      actor.maxHp = cfg.healthBar ? cfg.healthBar.max(rt) : mainHm.initHp;
      actor.damageScaling = mainHm.damageScaling.slice();
      // Other bodies with a HealthManager: the hero's attacks reach them through api.hittable.
      for (const go of rt.objects.values()) {
        const hm = go.getComponent('HealthManager');
        if (hm && hm !== mainHm && cfg.extraBodies !== false) registerBody(hm);
      }
      lastHit = null;
      titleKey = null;
      currentCue = null;
      pendingCue = null;
      mixers.clear();
      victoryAt = -1;
      victoryShown = false;
      fx = [];
      timers.length = 0;
      fightTime = 0;
      pendingEvents = (variant.events || []).slice();
      shakes.clear();
      rumblingMed = false;
      // The core reads the lock areas as soon as the fight starts (applyArenaBounds): fill them now.
      updateCameraLocks();
      api.cameraLock(arenaUnity.camLockAreas ? 'unity' : (cfg.arena.lock || Object.keys(arenaUnity.camLocks || { battle: 0 })[0]));
      if (cfg.start) cfg.start(rt, api);
      syncActor();
    }

    function teardown() {
      for (const key of hittables.keys()) api.unhittable(key);
      hittables.clear();
      if (!rt) return;
      for (const v of rt.voices) v.pause();
      for (const e of rt.emitters) e.clear && e.clear();
      rt.destroyAll();
      rt = null;
      world = null;
      mainGo = mainHm = heroGo = heroBoxGo = heroAnim = heroWritten = heroClipShown = null;
    }

    // ---------------------------------------------------------------- hits
    // A core hit seed (heroHit: { attackType, magnitude, direction, circleFrom } | true | null) as a HitInstance.
    function hitInstance(hit, x, y, damage) {
      const legacyHeavy = hit === true;
      const h = hit && typeof hit === 'object' ? hit : null;
      return {
        attackType: h ? h.attackType : legacyHeavy ? 'Heavy' : 'Generic',
        magnitude: h ? h.magnitude ?? 1 : 1,
        direction: h ? api.hitDirection(h, x, y) : (hero.facing === 1 ? 0 : 180),
        damage, stunDamage: 1, source: { x: api.heroUx() }
      };
    }

    function bodyCollider(go) {
      for (const c of go.components) if (c.kind && c.enabled) return c;
      return null;
    }

    function isTangible() {
      if (!rt || !mainHm || mainHm.isDead || !mainGo.activeInHierarchy || api.gameState !== 'playing') return false;
      if (!world.layersCollide(mainGo.layer, HERO_ATTACK_LAYER)) return false;
      return !!bodyCollider(mainGo);
    }

    // Other bodies: { shape(), onHit(d) } -> HealthManager.Hit (damage scaling, invincibility, death).
    function registerBody(hm) {
      const def = {
        shape() {
          if (hm.isDead || !hm.go.activeInHierarchy || !rt || !world.layersCollide(hm.go.layer, HERO_ATTACK_LAYER)) return null;
          const col = bodyCollider(hm.go);
          if (!col) return null;
          const a = col.shape().aabb;
          return { rect: { cx: (a[0] + a[2]) / 2, cy: (a[1] + a[3]) / 2, rx: (a[2] - a[0]) / 2, ry: (a[3] - a[1]) / 2 } };
        },
        onHit(d) {
          const p = hm.go.transform.getPosition();
          const h = { attackType: d.attackType, magnitude: d.magnitude, direction: d.direction, damage: d.damage, damageClass: d.damageClass, stunDamage: 1 };
          const r = hm.hit(h);
          receivedDamage(hm.go, h);
          if (r === 'damage') api.spawnSpriteAnim('nail_hit_fx', api.unitPxX(p[0]), api.unitPxY(p[1]), 1.05, 26, hero.facing);
        }
      };
      hittables.set(hm, def);
      api.hittable(hm, def);
    }

    // ReceivedDamageProxy: the ReceivedDamage actions listening on the struck object.
    function receivedDamage(go, hit) {
      const list = go._receivedDamage;
      if (list) for (const fn of list.slice()) fn(Object.assign({ sourceGo: heroGo }, hit));
    }

    // ---------------------------------------------------------------- per frame
    function syncActor() {
      if (!mainGo) return;
      // Every frame (hits on other bodies change it without the core's HUD refresh): the HUD follows the bar, and a
      // freeze holds the last value before the transition.
      if (cfg.healthBar) {
        const before = barPrev;
        if (barValue() !== before && api.updateHUD) api.updateHUD();
      }
      const p = mainGo.transform.getPosition();
      actor.x = api.unitPxX(p[0]);
      actor.y = api.unitPxY(p[1]);
      const ls = mainGo.transform.lossyScale;
      actor.facing = ls[0] > 0 ? -1 : 1;
      const rb = mainGo.getComponent('Rigidbody2D');
      if (rb) {
        actor.vx = rb.velocity[0] * api.HERO_PIXELS_PER_UNIT;
        actor.vy = -rb.velocity[1] * api.HERO_PIXELS_PER_UNIT;
      }
      const col = bodyCollider(mainGo);
      if (col) {
        const a = col.shape().aabb;
        const ppu = api.HERO_PIXELS_PER_UNIT;
        actor.bodyHalfWidth = (a[2] - a[0]) / 2 * ppu;
        actor.bodyHalfHeight = (a[3] - a[1]) / 2 * ppu;
        actor.bodyOffsetX = actor.facing * (api.unitPxX((a[0] + a[2]) / 2) - actor.x);
        actor.bodyOffsetY = api.unitPxY((a[1] + a[3]) / 2) - actor.y;
        actor.radiusX = actor.bodyHalfWidth;
        actor.radiusY = actor.bodyHalfHeight;
      }
      const ctl = mainGo.fsm(cfg.mainFsm || 'Control');
      actor.stateName = ctl ? ctl.activeStateName : '';
      if (cfg.phase2) actor.phase2 = !!cfg.phase2(rt);
    }

    function updateCameraLocks() {
      if (!arenaUnity.camLockAreas) return;
      lockAreas.length = 0;
      for (const go of rt.objects.values()) {
        if (!go.activeInHierarchy) continue;
        const cla = go.getComponent('CameraLockArea');
        if (!cla || !cla.enabled) continue;
        const col = go.getComponent('BoxCollider2D');
        if (!col || !col.enabled) continue;
        const a = col.shape().aabb;
        const [x0, x1, y0, y1] = cla.worldBounds();
        lockAreas.push({ trigger: [a[0], a[2], a[1], a[3]], cam: [x0, x1, y0 < 0 ? -Infinity : y0, y1 < 0 ? Infinity : y1], priority: cla.priority, name: go.name });
      }
      for (const s of staticLocks) lockAreas.push(s);
      if (!lockAreas.length && arenaUnity.camLocks) {
        const [lo, hi] = Object.values(arenaUnity.camLocks)[0];
        lockAreas.push({ trigger: [-Infinity, Infinity, -Infinity, Infinity], cam: [lo, hi, arenaUnity.camY, arenaUnity.camY], priority: -1 });
      }
    }

    function update(dt) {
      if (!rt) return;
      if (actor.hurtFlash > 0) actor.hurtFlash -= dt;
      api.fxUpdate(fx, dt);
      for (let i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) timers.splice(i, 1)[0].fn();
      }
      rt.update(dt);
      updateAudio(dt);
      // Config events: what the platform stands in for (e.g. Karmelita's CHALLENGE from the challenge prompt).
      fightTime += dt;
      for (let i = 0; i < pendingEvents.length; i++) {
        const e = pendingEvents[i];
        if (fightTime < e.at) continue;
        pendingEvents.splice(i--, 1);
        const go = rt.byPath(e.path);
        const f = go && (e.fsm ? go.fsm(e.fsm) : null);
        if (f) f.event(e.event);
        else if (go) go.sendEvent(e.event);
      }
      syncActor();
      updateCameraLocks();
      // Rumbles (CameraShakeProfile type Rumble, CameraParent RumblingMed / RumblingSmall).
      let amp = 0;
      for (const p of shakes.values()) amp = Math.max(amp, p.magnitude || 0);
      const cam = hooks._camParent && hooks._camParent.fsm('CameraShake');
      if (cam && cam.getValue('RumblingMed')) amp = Math.max(amp, api.RUMBLING_MED / api.HERO_PIXELS_PER_UNIT);
      if (cam && cam.getValue('RumblingSmall')) amp = Math.max(amp, 0.08);
      if (amp > 0) api.rumbleCamera(amp * api.HERO_PIXELS_PER_UNIT);
      // The end of the fight (the config's victory condition), then the result modal.
      if (victoryAt < 0 && cfg.victory && (victoryReached || (cfg.victory.when && cfg.victory.when(rt, mainHm)))) {
        if (api.declareVictory()) {
          victoryAt = 0;
          hero.invulnTimer = Math.max(hero.invulnTimer, 0);
          if (cfg.victory.onVictory) cfg.victory.onVictory(rt);
        } else victoryAt = -2;
      }
      if (victoryAt >= 0 && !victoryShown) {
        victoryAt += dt;
        if (victoryAt >= (cfg.victory.modalDelay ?? 2)) {
          victoryShown = true;
          api.showVictoryModal();
        }
      }
    }

    // ---------------------------------------------------------------- drawing
    const sortIndex = new Map((data.sortingLayers || []).map((l, i) => [l.name, i]));
    const layerIdx = name => (sortIndex.has(name) ? sortIndex.get(name) : 0);
    const OVER = sortIndex.has('Over') ? sortIndex.get('Over') : Infinity;
    const DEFAULT = layerIdx('Default');

    // Visible renderers with what they draw: tk2d sprite (MeshRenderer + tk2dSprite) or SpriteRenderer sprite.
    function collectRenderers() {
      const out = [];
      for (const go of rt.objects.values()) {
        if (!go.activeInHierarchy) continue;
        for (const r of go.components) {
          if (!r.enabled || (r.type !== 'MeshRenderer' && r.type !== 'SpriteRenderer')) continue;
          if (r.cutoutMask) continue; // Remasker blackout sprites: the cutout material's shader is not exported
          let def = null;
          let color = r.color;
          let scale = [1, 1];
          if (r.type === 'MeshRenderer') {
            const s = go.getComponent('tk2dBaseSprite');
            if (!s) continue;
            def = s.currentSprite();
            color = s.color;
            scale = s.scale;
          } else {
            const a = U.asset(rt, r.sprite);
            def = a;
            if (r.flipX) scale = [-1, scale[1]];
            if (r.flipY) scale = [scale[0], -1];
          }
          if (!def || !def.image) continue;
          const m = go.transform.worldMatrix();
          out.push({ r, go, def, color, scale, m, z: m[14], layer: layerIdx(r.sortingLayer), order: r.sortingOrder || 0, seq: out.length });
        }
      }
      // Sorting layer, order, then far to near (larger z first), then hierarchy order.
      out.sort((a, b) => a.layer - b.layer || a.order - b.order || b.z - a.z || a.seq - b.seq);
      return out;
    }
    function passOf(e) {
      if (e.layer >= OVER) return 'over';
      if (e.layer < DEFAULT || (e.layer === DEFAULT && (e.order < 0 || (e.order === 0 && e.z > HERO_Z)))) return 'back';
      return 'front';
    }

    let flashCanvas = null;
    function flashed(img, color, amount) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!flashCanvas) flashCanvas = document.createElement('canvas');
      if (flashCanvas.width !== w || flashCanvas.height !== h) {
        flashCanvas.width = w;
        flashCanvas.height = h;
      }
      const c = flashCanvas.getContext('2d');
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.clearRect(0, 0, w, h);
      c.drawImage(img, 0, 0);
      c.globalCompositeOperation = 'source-atop';
      c.globalAlpha = Math.min(1, amount);
      c.fillStyle = api.colorHex(color);
      c.fillRect(0, 0, w, h);
      return flashCanvas;
    }

    function drawEntry(e) {
      const img = imageOf(e.def.image.file);
      if (!img || !img.naturalWidth) return;
      const m = e.m;
      let mat = [m[0] * e.scale[0], m[1] * e.scale[0], m[4] * e.scale[1], m[5] * e.scale[1], m[12], m[13]];
      if (e.z) mat = api.matMul(api.depthMatrix(e.z), mat);
      const flash = e.go.getComponent('SpriteFlash');
      let source = api.tintByColor(img, e.color);
      if (flash) {
        const [amount, color] = flash.current();
        if (amount > 0.001) source = flashed(source, color, amount);
      }
      const [px, py] = e.def.image.pivot;
      api.unitDraw(source, mat, e.def.image.ppu, px, py, e.color[3] ?? 1, e.r.blend || 'source-over');
    }

    function drawPass(pass) {
      if (!rt) return;
      if (pass !== 'over' && rt.cameraRenderHooks && pass === 'back') for (const f of rt.cameraRenderHooks.preCull.slice()) f('MainCamera');
      for (const e of collectRenderers()) if (passOf(e) === pass) drawEntry(e);
      if (pass === 'over' && rt.cameraRenderHooks) for (const f of rt.cameraRenderHooks.postRender.slice()) f('MainCamera');
    }

    // ---------------------------------------------------------------- arena: pits, hazard respawn
    // data.arena.pits ([x0, x1, floorY]: the terrain's lower tops between the walls, the exporter's arena block): the
    // floor is solid at the pit's floor height inside it (the hero falls in where the platform ends); while her feet are
    // below the platform the pit's sides are walls. hazardRespawn: the marker of the last HazardRespawnTrigger she
    // entered (components.js), else the spawn point.
    const pits = (arenaUnity.pits || []).map(([x0, x1, floor]) => ({ x0, x1, floor }));
    const pitAt = (px) => {
      const ux = api.pxUnitX(px);
      return pits.find(p => ux > p.x0 && ux < p.x1) || null;
    };
    const pitHooks = pits.length ? {
      groundY() {
        const p = pitAt(hero.x);
        return api.unitPxY(p ? p.floor : arenaUnity.floorY);
      },
      heroHazard() {
        if (hero.y <= api.unitPxY(arenaUnity.floorY) + 1) return;
        let p = pitAt(hero.x);
        if (!p) {
          const ux = api.pxUnitX(hero.x);
          p = pits.reduce((b, q) => (!b || Math.min(Math.abs(ux - q.x0), Math.abs(ux - q.x1)) < Math.min(Math.abs(ux - b.x0), Math.abs(ux - b.x1)) ? q : b), null);
        }
        const lo = api.unitPxX(p.x0) + api.HERO_BODY_HALF_WIDTH;
        const hi = api.unitPxX(p.x1) - api.HERO_BODY_HALF_WIDTH;
        if (hero.x < lo || hero.x > hi) {
          hero.x = Math.max(lo, Math.min(hi, hero.x));
          hero.vx = 0;
        }
        const floor = api.unitPxY(p.floor);
        if (hero.y >= floor && hero.vy >= 0) {
          hero.y = floor;
          hero.vy = 0;
          hero.onGround = true;
        }
      }
    } : {};
    const respawnHooks = {
      hazardRespawn() {
        const m = rt && rt.hazardRespawn && rt.hazardRespawn.marker;
        return api.unitPxX(m && !m.destroyed ? m.transform.getPosition()[0] : arenaUnity.hornetSpawnX);
      }
    };

    // ---------------------------------------------------------------- module hooks
    const texts = cfg.texts || {};
    return {
      actor,
      assets: ASSETS,
      arenas: {
        [arenaKey]: Object.assign({
          unity: arenaUnity,
          bands: bands || undefined,
          filter: arenaUnity.grading ? `url(#${id}-grade)` : undefined
        }, pitHooks, respawnHooks, cfg.arena.hooks || {})
      },
      reset() {
        teardown();
        actor.hurtFlash = 0;
      },
      start(key, modeConfig) {
        build(modeConfig);
      },
      update,
      drawBack() { drawPass('back'); },
      drawFront() {
        drawPass('front');
        api.fxDraw(fx, 'front');
        api.particleFx.draw(ctx, 'world', api.camX);
      },
      drawOver() {
        api.particleFx.draw(ctx, 'over', api.camX);
        drawPass('over');
      },
      isTangible,
      // HealthManager.Hit on the main body: IsBlockingByDirection -> Invincible (BLOCKED HIT …), no damage.
      blockedHit(hit) {
        if (!isTangible()) return false;
        const h = hitInstance(hit, actor.x, actor.y, 1);
        if (!mainHm.isBlockingByDirection(U.cardinal(h.direction), h.attackType)) return false;
        U.hmInvincible(mainHm, h);
        return true;
      },
      // TakeDamage up to the HP drop (the core drops the HP with its crest / damage scaling).
      onTakeDamage(isHeavy, hit) {
        lastHit = hitInstance(hit, actor.x, actor.y, 1);
        U.hmTakeDamageEvents(mainHm, lastHit, false);
        receivedDamage(mainGo, lastHit);
      },
      // After the HP drop: NonFatalHit + STUN DAMAGE, or Die (corpse along the hit).
      afterDamage(stunDamage) {
        if (!lastHit) return;
        lastHit.stunDamage = stunDamage;
        U.hmAfterDamage(mainHm, lastHit);
        lastHit = null;
      },
      // DamageHero.TryClashTinkCollider: a slash against an active canClashTink collider of the fight.
      tryNailClash(shape, hit, clashSet) {
        if (!rt || !clashSet || clashSet.has('boss') || api.gameState !== 'playing') return false;
        const clash = api.heroNailClash.shape(shape);
        if (!clash) return false;
        const points = api.heroNailClash.polygon(clash, api.heroPivotUnits());
        for (const go of rt.objects.values()) {
          if (!go.activeInHierarchy) continue;
          const dh = go.getComponent('DamageHero');
          if (!dh || !dh.canClashTink || dh.preventClashTink || dh.clashUntil > api.worldTime) continue;
          const touching = go.components.some(c => c.kind && c.enabled && polygonTouchesShape(points, c.shape()));
          if (!touching) continue;
          const key = `clash:${go.id}`;
          if (clashSet.has(key)) continue;
          clashSet.add(key);
          clashSet.add('boss');
          const direction = api.heroNailClash.clash(clash, { noClashFreeze: dh.noClashFreeze, flags: dh.damagePropertyFlags },
            { hit, pivot: api.heroPivotUnits(), addFx: (life, draw) => api.fxAdd(fx, life, draw) });
          if (direction === null) return true;
          dh.clashUntil = api.worldTime + 0.1;
          go.sendEvent('PARRIED');
          if (go.parent) go.parent.sendEvent('PARRIED');
          const swing = hero.swingSerial;
          timers.push({ t: 0.1, fn: () => api.heroNailClash.recover(swing) });
          return true;
        }
        return false;
      },
      title() {
        return cfg.texts && cfg.texts.title ? cfg.texts.title(titleKey) : { super: '', main: '' };
      },
      hud() {
        return texts.hud ? texts.hud(rt, mainHm) : { name: id, tag: '', stagger: '', enraged: false };
      },
      victory() { return texts.victory ? texts.victory() : null; },
      defeat() { return texts.defeat ? texts.defeat(mainHm, actor) : { title: '', desc: '' }; },
      performanceLines() { return texts.performance ? texts.performance(rt) : (texts.needolin ? texts.needolin(rt) : null); },
      needolinLines() { return texts.needolin ? texts.needolin(rt) : null; },
      stopLoops() {
        if (!rt) return;
        for (const v of rt.voices) v.pause();
        rt.voices.clear();
      },
      onHeroDeath() {
        if (rt && rt.sendEventRegister) rt.sendEventRegister('HORNET DEATH');
      },
      release() {
        teardown();
        flashCanvas = null;
        transitions.length = 0;
      },
      // Move hints: cfg.coach(c, view) is the encounter's hint script; view reads
      // the live fight (the runtime, the main body, its HealthManager, the hero proxy: rebuilt every start), never a
      // copy. cfg.coachNote(arenaKey): an arena the script does not cover yet.
      coach: cfg.coach ? (c) => cfg.coach(c, coachView) : undefined,
      coachNote: cfg.coachNote,
      debug: {
        [`${cfg.debugName || id}Runtime`]: {
          get rt() { return rt; },
          get actor() { return actor; },
          get hm() { return mainHm; },
          get go() { return mainGo; },
          get hero() { return heroGo; },
          // FSM states / variables: [{ go, name, state, vars }]
          snapshot() { return rt ? rt.snapshot() : null; },
          fsm(path, name) {
            const go = rt && rt.byPath(path);
            return go ? go.fsm(name) : null;
          },
          state(path, name) {
            const f = this.fsm(path, name);
            return f ? f.activeStateName : null;
          },
          // Force a state of an FSM (Fsm.SetState).
          setState(path, name, state) {
            const f = this.fsm(path, name);
            if (!f) return false;
            f.setState(state);
            return f.activeStateName === state || true;
          },
          variable(path, name, v) {
            const f = this.fsm(path, name);
            return f ? f.getValue(v) : undefined;
          },
          event(path, name, ev) {
            const f = this.fsm(path, name);
            if (f) f.event(ev);
          },
          find(path) { return rt ? rt.byPath(path) : null; },
          transitions(filter) { return transitions.filter(t => !filter || t.fsm === filter || t.go.endsWith(filter)); },
          get time() { return fightTime; },
          get victoryReached() { return victoryReached; },
          // The current MusicCue and its channels: bgm set, music mixer group, the group's gain now, and the mixers' dB.
          music() {
            const m = musicMixer();
            return {
              cue: currentCue,
              channels: (cueSets[currentCue] || []).map(({ set, group }) => ({ set, group, gain: m ? groupGain(m, group) : 0 })),
              mixers: Object.fromEntries([...mixers].map(([name, s]) => [name, Object.assign({}, s.db)]))
            };
          },
          missing() { return rt ? Object.fromEntries(rt.missing) : {}; },
          errors() { return rt ? rt.errors.slice() : []; },
          renderers() { return rt ? collectRenderers().map(e => ({ go: e.go.path, pass: passOf(e), sprite: e.def.name, z: e.z })) : []; },
          contacts() { return world ? [...world.contacts.values()].map(c => [c.a.go.path, c.b.go.path, c.trigger]) : []; },
          // Live hitboxes: enabled colliders of objects with a DamageHero (world AABBs).
          damagers() {
            const out = [];
            if (!rt) return out;
            for (const go of rt.objects.values()) {
              if (!go.activeInHierarchy) continue;
              const dh = go.getComponent('DamageHero');
              if (!dh) continue;
              for (const c of go.components) if (c.kind && c.enabled) out.push({ go: go.path, damage: dh.enabled ? dh.damageDealt : 0, aabb: c.shape().aabb });
            }
            return out;
          }
        }
      }
    };

    function polygonTouchesShape(points, s) {
      if (s.circle) return api.polygonHitsCircle(points, s.circle[0], s.circle[1], s.circle[2]);
      return s.parts.some(p => api.polygonsOverlap(points, p));
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
