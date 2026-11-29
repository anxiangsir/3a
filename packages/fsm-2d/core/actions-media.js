// ============================================================================
// 3a/fsm-2d runtime, Stage 2: PlayMaker actions on audio, particles, tk2d / sprite colours, nested fade groups and camera
// shakes that the five data-driven fights add. Each is a port of decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs
// (PlayAudioEventRandomBool / SetSpriteRendererColor: decomp/acs/<Type>.cs; FadeNestedFadeGroup:
// decomp/TeamCherry.NestedFadeGroup); comments name the source where the port is not line for line. Built on the
// component APIs of components.js (AudioSource, ParticleSystem, tk2dSprite / tk2dSpriteAnimator, renderers,
// NestedFadeGroup) and the RandomAudioClipTable port U.clipTablePlay (actions-unity.js). API:
// local://unity-runtime-api.md §9.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;
  const U = UR.unity;
  const E = UR.EaseFsmAction;

  function action(type, def) {
    def.owner = 'UnityActions2';
    UR.action(type, def);
  }
  const F = (a, k) => { const v = a.get(k); return typeof v === 'number' ? v : 0; };
  const B = (a, k) => !!a.get(k);
  const sourceOf = go => (go ? go.getComponent('AudioSource') : null);
  const psOf = go => (go ? go.getComponent('ParticleSystem') : null);
  const animOf = go => (go ? go.getComponent('tk2dSpriteAnimator') : null);
  // An asset param (resolved entry or ref) -> its data.assets key.
  const keyOf = v => (v ? (typeof v === 'string' ? v : v.key || v.asset || null) : null);

  // C# multicast delegates on the tk2dSpriteAnimator's single delegate fields (Delegate.Combine / Remove): one handler
  // stays the bare function; several become one function with `._list` (invoked in order over a snapshot).
  function delegateList(cur) {
    return cur ? (cur._list || [cur]) : [];
  }
  function delegateOf(list) {
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    const f = (...args) => { for (const g of list) g(...args); };
    f._list = list;
    return f;
  }
  const combine = (cur, fn) => delegateOf(delegateList(cur).concat([fn]));
  function remove(cur, fn) {
    const list = delegateList(cur).slice();
    const i = list.lastIndexOf(fn);
    if (i < 0) return cur;
    list.splice(i, 1);
    return delegateOf(list);
  }
  UR.unity.delegate = { combine, remove };

  // ---------------------------------------------------------------- audio
  // ActionHelpers.GetRandomWeightedIndex
  function weightedIndex(a, weights) {
    let total = 0;
    const w = weights.map(x => (typeof x === 'number' ? x : a.fsm.value(x, a) || 0));
    for (const x of w) total += x;
    let r = a.rt.range(0, total);
    for (let j = 0; j < w.length; j++) {
      if (r < w[j]) return j;
      r -= w[j];
    }
    return -1;
  }
  const clipAt = (a, i) => {
    const raw = (a.p.audioClips || [])[i];
    return raw ? a.fsm.value(raw, a) : null;
  };

  // AudioPlayerOneShot: an audio player spawned at the spawn point plays a weighted random clip (pitch range) at
  // `volume`, after `delay`. The player is the platform's 2D voice (as AudioPlayerOneShotSingle): storePlayer null.
  action('AudioPlayerOneShot', {
    enter(a) {
      a.timer = 0;
      if (F(a, 'delay') === 0) {
        playerOneShot(a);
        a.finish();
      }
    },
    update(a) {
      if (F(a, 'delay') > 0) {
        if (a.timer < F(a, 'delay')) {
          a.timer += a.dt;
          return;
        }
        playerOneShot(a);
        a.finish();
      }
    }
  });
  function playerOneShot(a) {
    if (!(a.p.audioClips || []).length) return;
    a.set('storePlayer', null);
    const i = weightedIndex(a, a.p.weights || []);
    if (i < 0) return;
    const clip = clipAt(a, i);
    if (!clip) return;
    const pitch = a.rt.range(F(a, 'pitchMin'), F(a, 'pitchMax'));
    const key = U.clipKey(clip);
    if (key && a.rt.api) {
      const v = a.rt.api.audio.playClip(key, a.has('volume') ? F(a, 'volume') : 1, pitch);
      if (v && a.rt.voices) a.rt.voices.add(v);
    }
  }

  // AudioPlayRandom: a weighted random clip PlayOneShot on the object's AudioSource at a random pitch.
  action('AudioPlayRandom', {
    enter(a) {
      if ((a.p.audioClips || []).length) {
        const src = sourceOf(a.get('gameObject'));
        if (src) {
          const i = weightedIndex(a, a.p.weights || []);
          const clip = i >= 0 ? clipAt(a, i) : null;
          if (clip) {
            src.pitch = a.rt.range(F(a, 'pitchMin'), F(a, 'pitchMax'));
            src.playOneShot(clip);
          }
        }
      }
      a.finish();
    }
  });

  // AudioPlayRandomVoiceFromTableV2 / Bool: RandomAudioClipTable.PlayOneShot on the object's AudioSource (stop the
  // previous sound first by default). The Bool variant does nothing and never finishes while activeBool is false.
  function voiceFromTable(a, go) {
    const src = sourceOf(go);
    if (!src) return;
    if (a.p.stopPreviousSound !== false) src.stop();
    const key = keyOf(a.get('audioClipTable'));
    if (key) U.clipTablePlay(a.rt, key, src, F(a, 'pitchOffset'), !!a.p.forcePlay);
  }
  action('AudioPlayRandomVoiceFromTableV2', {
    enter(a) {
      voiceFromTable(a, a.owner('gameObject'));
      a.finish();
    }
  });
  action('AudioPlayRandomVoiceFromTableBool', {
    enter(a) {
      if (!B(a, 'activeBool')) return;
      voiceFromTable(a, a.owner('gameObject'));
      a.finish();
    }
  });

  // PlayAudioEventRandomBool (PlayAudioEventBase): when doPlay, an AudioEventRandom (random clip, pitch range, volume)
  // spawned at spawnPoint + spawnPosition; finishes in OnEnter.
  action('PlayAudioEventRandomBool', {
    enter(a) {
      if (a.none('doPlay') || B(a, 'doPlay')) {
        const arr = a.get('audioClips');
        const clips = arr ? (arr.values || arr).filter(Boolean) : [];
        const v = U.playAudioEvent(a.rt, { Clips: clips, PitchMin: F(a, 'pitchMin'), PitchMax: F(a, 'pitchMax'), Volume: F(a, 'volume') });
        if (v && a.rt.voices) a.rt.voices.add(v);
      }
      a.finish();
    }
  });

  // PlayRandomAudioClipTableV3: RandomAudioClipTable.SpawnAndPlayOneShot at SpawnPoint + SpawnPosition (2D voice;
  // StoreSpawned stays null).
  action('PlayRandomAudioClipTableV3', {
    enter(a) {
      a.set('StoreSpawned', null);
      const key = keyOf(a.get('Table'));
      if (key) U.clipTablePlay(a.rt, key, null, 0, B(a, 'ForcePlay'));
      a.finish();
    }
  });

  action('SetAudioSource', {
    enter(a) {
      const src = sourceOf(a.owner('gameObject'));
      if (src) src.setEnabled(B(a, 'active'));
      a.finish();
    }
  });

  // RandomAudioClipTable.SelectClip(forcePlay) / SelectPitch / SelectVolume without playing: U.clipTablePlay's
  // selection through a capturing source; SelectClip does not ReportPlayed, so the table cooldowns are restored.
  function tableSelect(rt, key) {
    const saved = rt._clipTables ? new Map([...rt._clipTables].map(([k, s]) => [k, s.nextPlayTime])) : null;
    const cap = { pitch: 1, volume: 1, clip: null, playOneShot(clip) { cap.clip = clip; return null; } };
    U.clipTablePlay(rt, key, cap, 0, true);
    if (rt._clipTables) for (const [k, s] of rt._clipTables) s.nextPlayTime = saved && saved.has(k) ? saved.get(k) : 0;
    return cap.clip ? cap : null;
  }
  U.clipTableSelect = tableSelect;

  // SetRandomAudioClipFromTable: after `delay`, the source's clip / volume / pitch from the table, looping, played with
  // AutoPlay.
  action('SetRandomAudioClipFromTable', {
    enter(a) {
      a.timer = 0;
      if (F(a, 'delay') === 0) setFromTable(a);
    },
    update(a) {
      if (a.timer >= F(a, 'delay')) setFromTable(a);
      else a.timer += a.dt;
    }
  });
  function setFromTable(a) {
    const key = keyOf(a.get('Table'));
    const go = a.get('AudioSource');
    const src = sourceOf(go);
    if (key && src) {
      const sel = tableSelect(a.rt, key);
      src.clip = sel ? sel.clip : null;
      src.volume = sel ? sel.volume : 1;
      src.pitch = sel ? sel.pitch : 1;
      src.loop = true;
      if (B(a, 'AutoPlay')) src.play();
    }
    a.finish();
  }

  // FadeAudioV2: each update volume += (End - Start) x dt / Time (timeElapsed is reset after every step, as the source)
  // until it reaches EndVolume; SetOnExit writes EndVolume.
  function setVolume(src, v) {
    src.volume = v;
    if (src.voice && src.voice.setVolume) src.voice.setVolume(v);
  }
  action('FadeAudioV2', {
    create(a) { a.timeElapsed = 0; },
    enter(a) {
      const src = sourceOf(a.owner('Target'));
      a.start = a.none('StartVolume') ? (src ? src.volume : 0) : F(a, 'StartVolume');
      if (src && !a.none('StartVolume')) setVolume(src, a.start);
      a.fadingDown = a.start > F(a, 'EndVolume');
    },
    update(a) {
      const src = sourceOf(a.owner('Target'));
      if (!src) return;
      a.timeElapsed += a.dt;
      const end = F(a, 'EndVolume');
      setVolume(src, src.volume + (end - a.start) * (a.timeElapsed / F(a, 'Time')));
      if (a.fadingDown && src.volume <= end) {
        setVolume(src, end);
        a.finish();
      } else if (!a.fadingDown && src.volume >= end) {
        setVolume(src, end);
        a.finish();
      }
      a.timeElapsed = 0;
    },
    exit(a) {
      if (!B(a, 'SetOnExit')) return;
      const src = sourceOf(a.owner('Target'));
      if (src) setVolume(src, F(a, 'EndVolume'));
    }
  });

  // SetNPCSpeakingAudioTable: NPCSpeakingAudio.SetTableForSpeaker(null, table) (the unnamed speaker's table).
  action('SetNPCSpeakingAudioTable', {
    enter(a) {
      const go = a.owner('Target');
      const c = go && go.getComponent('NPCSpeakingAudio');
      if (c) {
        const speakers = c.speakers || (c.speakers = (c.fields.speakers || []).map(s => Object.assign({}, s)));
        const table = a.get('Table');
        const s = speakers.find(x => !x.SpeakerEvent);
        if (s) s.AudioTable = table;
        else speakers.push({ AudioTable: table, PlayOnSource: null, SpeakerEvent: '' });
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- particles
  // PlayParticleEmitterChildren: Play every direct child's ParticleSystem (resetTimeIfPlaying restarts it);
  // stopOnStateExit stops them on exit.
  const childSystems = go => go.transform.children.map(t => psOf(t.go)).filter(Boolean);
  action('PlayParticleEmitterChildren', {
    enter(a) {
      const go = a.owner('gameObject');
      if (go) {
        for (const ps of childSystems(go)) {
          if (a.p.resetTimeIfPlaying && ps.isPlaying) ps.stop(true);
          if (!ps.isPlaying) ps.play(true);
        }
      }
      a.finish();
    },
    exit(a) {
      if (!a.p.stopOnStateExit) return;
      const go = a.owner('gameObject');
      if (go) for (const ps of childSystems(go)) ps.stop(false);
    }
  });

  // StopParticleEmitterOnExit: OnExit only (Stop when playing), then Finish.
  action('StopParticleEmitterOnExit', {
    exit(a) {
      const ps = psOf(a.owner('gameObject'));
      if (ps && ps.isPlaying) ps.stop(false);
      a.finish();
    }
  });

  // StopParticleEmittersInChildren(V2): every ParticleSystem in the subtree (active ones: GetComponentsInChildren)
  // that is playing stops (V2: ParticleSystemStopBehavior StopEmittingAndClear = 0 clears, StopEmitting = 1).
  function stopInChildren(a, field, clear) {
    const go = a.owner(field);
    if (go) for (const ps of go.getComponentsInChildren('ParticleSystem')) if (ps.isPlaying) ps.stop(clear);
    a.finish();
  }
  action('StopParticleEmittersInChildren', { enter: a => stopInChildren(a, 'gameObject', false) });
  action('StopParticleEmittersInChildrenV2', { enter: a => stopInChildren(a, 'Target', (a.p.StopBehaviour ?? 1) === 0) });

  // StopPlayParticleEffectsInChildren: PlayParticleEffects.StopParticleSystems on every one in the subtree (its fade
  // group to 0 over fadeOutDuration, its particleEffects stopped); a component port's method is used when present.
  action('StopPlayParticleEffectsInChildren', {
    enter(a) {
      const go = a.owner('Target');
      if (go) {
        for (const c of go.getComponentsInChildren('PlayParticleEffects')) {
          const m = c.def && c.def.methods && c.def.methods.StopParticleSystems;
          if (m) {
            m(c);
            continue;
          }
          const f = c.fields;
          const fade = f.fadeGroup ? a.rt.ref(f.fadeGroup, c.go) : null;
          if (fade && fade.fadeTo) fade.fadeTo(0, f.fadeOutDuration || 0);
          const list = f.useChildren ? c.go.getComponentsInChildren('ParticleSystem') : (f.particleEffects || []).map(r => a.rt.ref(r, c.go)).filter(Boolean);
          for (const ps of list) if (ps.stop) ps.stop(false);
        }
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- tk2d
  // Tk2dPlayAnimationWait: Play(clip), PlayFromFrame(0), AnimationCompleted += handler (Delegate.Combine); the
  // completion of that clip sends AnimationCompleteEvent and finishes; OnExit removes the handler.
  action('Tk2dPlayAnimationWait', {
    enter(a) {
      a.anim = animOf(a.owner('Target'));
      if (!a.anim) {
        a.finish();
        return;
      }
      a.anim.play(a.get('ClipName'));
      a.anim.playFromFrame(0);
      a.onDone = (s, clip) => {
        if (clip && clip.name === a.get('ClipName')) {
          a.event(a.p.AnimationCompleteEvent);
          a.finish();
        }
      };
      a.anim.animationCompleted = combine(a.anim.animationCompleted, a.onDone);
    },
    exit(a) {
      if (a.anim && a.onDone) a.anim.animationCompleted = remove(a.anim.animationCompleted, a.onDone);
    }
  });

  // The frame's event payload into Fsm.EventData (IntData / StringData / FloatData).
  function frameEventData(rt, clip, frameNum) {
    const fr = clip.frames[frameNum] || {};
    const ev = fr.event || {};
    rt.eventData.intData = ev.int || 0;
    rt.eventData.stringData = ev.info || '';
    rt.eventData.floatData = ev.float || 0;
  }
  // AnimationCompleteDelegate: IntData = the clip's index in the library (-1 when not found).
  function completeEventData(rt, clip) {
    rt.eventData.intData = clip && typeof clip.index === 'number' ? clip.index : -1;
  }

  // Tk2dPlayAnimationWithEventsV3: Play the clip; the trigger / complete delegates (assigned); OnUpdate: another clip
  // took over -> interrupted, trigger and complete events, then replay (replayOnChanged) or finish.
  action('Tk2dPlayAnimationWithEventsV3', {
    enter(a) {
      a.hasExpected = false;
      a.anim = animOf(a.owner('gameObject'));
      const anim = a.anim;
      if (!anim) {
        a.finish();
        return;
      }
      a.expected = anim.getClipByName(a.get('clipName'));
      anim.play(a.expected);
      a.hasExpected = !!a.expected;
      let flag = false;
      if (a.p.animationTriggerEvent) {
        a.onTrig = (s, clip, frameNum) => {
          frameEventData(a.rt, clip, frameNum);
          a.event(a.p.animationTriggerEvent);
        };
        anim.animationEventTriggered = a.onTrig;
        flag = true;
      }
      if (a.p.animationCompleteEvent) {
        a.onDone = (s, clip) => {
          completeEventData(a.rt, clip);
          a.event(a.p.animationCompleteEvent);
        };
        anim.animationCompleted = a.onDone;
        flag = true;
      }
      if (!flag && !B(a, 'replayOnChanged')) a.finish();
    },
    update(a) {
      if (a.hasExpected && a.expected !== a.anim.currentClip) {
        a.event(a.p.animationInterruptedEvent);
        a.event(a.p.animationTriggerEvent);
        a.event(a.p.animationCompleteEvent);
        if (B(a, 'replayOnChanged')) a.anim.play(a.expected);
        else a.finish();
      }
    },
    exit(a) {
      const anim = a.anim;
      if (!anim) return;
      if (a.onTrig) anim.animationEventTriggered = remove(anim.animationEventTriggered, a.onTrig);
      if (a.onDone) anim.animationCompleted = remove(anim.animationCompleted, a.onDone);
    }
  });

  // Tk2dWatchAnimationEventsV3: delegates on the current clip (trigger events filtered by eventInfo); OnUpdate: stopped
  // -> complete + finish; the clip changed (checkChange) -> interrupted (+ trigger / complete per the flags) + finish.
  action('Tk2dWatchAnimationEventsV3', {
    enter(a) {
      a.anim = animOf(a.owner('gameObject'));
      const anim = a.anim;
      if (!anim) return;
      if (a.p.animationTriggerEvent) {
        a.onTrig = (s, clip, frameNum) => {
          const fr = clip.frames[frameNum] || {};
          const info = a.get('eventInfo');
          if (!info || ((fr.event && fr.event.info) || '') === info) {
            frameEventData(a.rt, clip, frameNum);
            a.event(a.p.animationTriggerEvent);
          }
        };
        anim.animationEventTriggered = a.onTrig;
      }
      if (a.p.animationCompleteEvent) {
        a.onDone = (s, clip) => {
          completeEventData(a.rt, clip);
          a.event(a.p.animationCompleteEvent);
        };
        anim.animationCompleted = a.onDone;
      }
      a.checkChange = !!a.p.animationCompleteEvent || B(a, 'sendTriggerEventIfAnimationChanged') || B(a, 'sendCompleteEventIfAnimationChanged');
      a.currentClip = anim.currentClip;
    },
    update(a) {
      const anim = a.anim;
      if (!anim) return;
      if (!anim.playing) {
        a.event(a.p.animationCompleteEvent);
        a.finish();
      } else if (a.checkChange && anim.currentClip !== a.currentClip) {
        a.event(a.p.animationInterruptedEvent);
        if (B(a, 'sendTriggerEventIfAnimationChanged')) a.event(a.p.animationTriggerEvent);
        if (B(a, 'sendCompleteEventIfAnimationChanged')) a.event(a.p.animationCompleteEvent);
        a.finish();
      }
    }
  });

  action('GetCurrentTk2dClipName', {
    enter(a) {
      const anim = animOf(a.owner('gameObject'));
      if (anim) {
        if (anim.currentClip) {
          if (anim.currentClip.name != null) a.set('storeName', anim.currentClip.name);
        } else if (anim.defaultClip && anim.defaultClip.name != null) a.set('storeName', anim.defaultClip.name);
      }
      a.finish();
    }
  });
  action('GetDefaultTk2dClipName', {
    enter(a) {
      const anim = animOf(a.owner('gameObject'));
      if (anim && anim.defaultClip && anim.defaultClip.name != null) a.set('storeName', anim.defaultClip.name);
      a.finish();
    }
  });

  // ---------------------------------------------------------------- sprite colours / fades
  const spriteOf = go => (go ? go.getComponent('tk2dBaseSprite') : null);
  const colorOf = (a, k) => { const c = a.get(k); return Array.isArray(c) ? c.slice() : [0, 0, 0, 0]; };

  action('Tk2dSpriteSetColor', {
    enter(a) {
      a.sprite = spriteOf(a.owner('gameObject'));
      spriteColor(a);
      if (!a.p.everyframe) a.finish();
    },
    update: spriteColor
  });
  function spriteColor(a) {
    if (!a.sprite) return;
    const c = colorOf(a, 'color');
    if (a.sprite.color.some((x, i) => x !== c[i])) a.sprite.color = c;
  }

  // Tk2dSpriteTweenColor: Color.Lerp from the entry colour over `duration` (elapsed counted after each write), then the
  // target colour and Finish; OnExit writes the target colour.
  action('Tk2dSpriteTweenColor', {
    enter(a) {
      const go = a.owner('gameObject');
      if (!go) return;
      a.sprite = spriteOf(go);
      if (!a.sprite) {
        a.finish();
        return;
      }
      a.elapsed = 0;
      a.startColor = a.sprite.color.slice();
    },
    update(a) {
      if (!a.sprite) return;
      const d = F(a, 'duration');
      const to = colorOf(a, 'color');
      if (a.elapsed <= d && d > 0) {
        const t = Math.min(1, Math.max(0, a.elapsed / d));
        a.sprite.color = a.startColor.map((x, i) => x + (to[i] - x) * t);
        a.elapsed += a.dt;
      } else {
        a.sprite.color = to;
        a.finish();
      }
    },
    exit(a) {
      if (a.sprite) a.sprite.color = colorOf(a, 'color');
    }
  });

  // EaseSpriteColor (EaseFsmAction): the SpriteRenderer's colour from fromValue (None: its current colour, enabling
  // it) to toValue; at the end the final colour, then (disableSpriteRendererIfTransparent) off when alpha is 0.
  action('EaseSpriteColor', {
    create(a) {
      E.create(a);
      a.finishInNextStep = false;
      a.sr = null;
      a.ready = false;
    },
    enter(a) {
      const target = a.get('target');
      a.ready = !!target;
      if (!target) return;
      a.sr = target.getComponent('SpriteRenderer');
      let from = colorOf(a, 'fromValue');
      if (a.sr) {
        if (a.none('fromValue')) from = a.sr.color.slice();
        else a.sr.color = from.slice();
        a.sr.setEnabled(true);
      }
      a.fromColor = from;
      E.enter(a);
      a.fromFloats = from.slice(0, 4);
      a.toFloats = colorOf(a, 'toValue').slice(0, 4);
      a.resultFloats = [0, 0, 0, 0];
      a.finishInNextStep = false;
    },
    update(a) {
      if (!a.ready) return;
      E.update(a);
      if (a.isRunning && a.sr) a.sr.color = a.resultFloats.slice();
      if (a.finishInNextStep) {
        if (a.p.disableSpriteRendererIfTransparent && a.sr && a.sr.color[3] === 0) a.sr.setEnabled(false);
        a.finish();
        a.event(a.get('finishEvent'));
      }
      if (!a.finishAction || a.finishInNextStep) return;
      if (a.sr) a.sr.color = a.none('reverse') || !B(a, 'reverse') ? colorOf(a, 'toValue') : a.fromColor.slice();
      a.finishInNextStep = true;
    }
  });

  // SetSpriteRendererColor (FSMUtility.GetComponentFsmStateAction<SpriteRenderer>): colour = TintColor; finishes.
  action('SetSpriteRendererColor', {
    enter(a) {
      const go = a.owner('Target');
      const sr = go && go.getComponent('SpriteRenderer');
      if (sr) sr.color = colorOf(a, 'TintColor');
      a.finish();
    }
  });

  // FadeNestedFadeGroup: NestedFadeGroup (else any NestedFadeGroupBase) FadeTo(ToAlpha, FadeTime); finishes at once.
  action('FadeNestedFadeGroup', {
    enter(a) {
      const go = a.owner('Target');
      if (go) {
        const g = go.getComponent('NestedFadeGroup') || go.getComponent('NestedFadeGroupBase');
        if (g && g.fadeTo) g.fadeTo(F(a, 'ToAlpha'), F(a, 'FadeTime'));
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- camera shakes
  // DoCameraShakeV2 / V4: the profile through the camera manager after Delay (MaxCameraDistance: only when the camera
  // is within range of the target on each set axis); CancelOnExit cancels it. V4's vibrate has no effect here.
  function cameraShakeDef() {
    return {
      enter(a) {
        a.didShake = false;
        a.delayLeft = 0;
        if (F(a, 'Delay') <= 0) doShakeV2(a);
        else a.delayLeft = F(a, 'Delay');
      },
      update(a) {
        if (a.delayLeft > 0) {
          a.delayLeft -= a.dt;
          if (a.delayLeft <= 0) doShakeV2(a);
        }
      },
      exit(a) {
        if (a.p.CancelOnExit && a.didShake && a.get('Camera') && a.get('Profile') && a.rt.hooks.cancelShake) {
          a.rt.hooks.cancelShake(keyOf(a.get('Profile')));
        }
      }
    };
  }
  function doShakeV2(a) {
    if (a.didShake) return;
    const cam = a.get('Camera');
    const prof = a.get('Profile');
    if (cam && prof && a.rt.hooks.shake) {
      const go = a.owner('Target');
      let inRange = true;
      if (!a.none('MaxCameraDistance') && go && a.rt.api && a.rt.api.arenaCameraUnits) {
        const range = (a.get('MaxCameraDistance') || [0, 0]).map(Math.abs);
        const c = a.rt.api.arenaCameraUnits();
        const p = go.transform.getPosition();
        const dx = c.ux - p[0];
        const dy = c.uy - p[1];
        inRange = !(range[0] > 0 && Math.abs(dx) > range[0]) && !(range[1] > 0 && Math.abs(dy) > range[1]);
      }
      if (inRange) a.rt.hooks.shake(keyOf(prof), prof.fields || prof, a.none('DoFreeze') ? true : B(a, 'DoFreeze'));
    }
    a.didShake = true;
    a.finish();
  }
  action('DoCameraShakeV2', cameraShakeDef());
  action('DoCameraShakeV4', cameraShakeDef());
})(typeof window !== 'undefined' ? window : globalThis);
