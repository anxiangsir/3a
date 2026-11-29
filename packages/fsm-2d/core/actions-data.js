// ============================================================================
// PlayMaker actions: variables / math / strings / arrays / random / conversions / easing.
// Ported from decomp/acs/HutongGames.PlayMaker.Actions/<Type>.cs (Assembly-CSharp) with the PlayMaker core
// semantics of decomp/pm (FsmArray.cs, FsmVar.cs, FsmString.cs, ActionHelpers.cs).
// Contract: local://unity-runtime-api.md §3.4. Owner: FsmCore.
//
// Shared helper for every EaseFsmAction subclass (EaseFloat, EaseColor, EaseVector3, EaseRect here; AnimatePositionTo,
// AnimateXPositionTo, AnimateScaleTo, … in actions-object.js / actions-unity.js):
//
//   const E = ThreeA.Fsm2D.EaseFsmAction;
//   E.create(a)            C# field initialisers of EaseFsmAction (call from the subclass def's `create`).
//   E.enter(a)             EaseFsmAction.OnEnter  (= `base.OnEnter()`).
//   E.update(a)            EaseFsmAction.OnUpdate (= `base.OnUpdate()`): delay countdown, percentage, resultFloats.
//   E.pick(a, normal, rev) the subclasses' `reverse.IsNone ? normal : (reverse.Value ? rev : normal)` idiom
//                          (OnEnter start value: pick(a, from, to); final value: pick(a, to, from)).
//   E.finishStep(a, writeFinal)  the common OnUpdate tail of every subclass:
//                          if (finishInNextStep) { Finish(); if (finishEvent != null) Fsm.Event(finishEvent); }
//                          if (finishAction && !finishInNextStep) { writeFinal(); finishInNextStep = true; }
//                          (uses `a.finishInNextStep`, the subclass's private field: reset it in the subclass enter).
//   E.ease(type, start, end, value)  the EasingFunction for EaseType `type` (int) as SetEasingFunction picks it
//                          (punch -> elastic, as in the source); E.fn(type) the function itself; E.functions.<name>
//                          every protected easing helper (incl. clerp, punch(amplitude, value)); E.EaseType names.
// Base protected fields live on `a` under their C# names: a.easeFn (C# `ease`), a.runningTime, a.lastTime,
// a.startTime, a.deltaTime, a.delayTime, a.percentage, a.fromFloats, a.toFloats, a.resultFloats, a.finishAction,
// a.start, a.isRunning, and a.easeFinished (C# `finished`, renamed: `a.finished` is FsmStateAction.Finished).
// Params read by the base (C# field names in a.p): time, speed, delay, easeType, reverse, finishEvent, realTime.
//
// AnimationCurve / CurveFsmAction helpers (CurveFloat here; CurveVector3, CurvePosition … elsewhere):
//   ThreeA.Fsm2D.animationCurve.evaluate(curve, t)  Unity AnimationCurve.Evaluate on the exported curve
//                          `{keys: [[time, value, inSlope, outSlope, inWeight, outWeight, weightedMode]], preWrapMode,
//                          postWrapMode}` (wrap modes are the serialised m_PreInfinity / m_PostInfinity:
//                          0 PingPong, 1 Repeat (Loop), 2 Clamp); `.isLooping(wrap)` = ActionHelpers.IsLoopingWrapMode.
//   ThreeA.Fsm2D.CurveFsmAction = { create(a), enter(a), init(a), update(a), Calculation }: CurveFsmAction.cs
//                          (fields on `a` under their C# names: startTime, currentTime, endTimes, lastTime, deltaTime,
//                          delayTime, keyOffsets, curves, calculations, resultFloats, fromFloats, toFloats, distances,
//                          finishAction, isRunning, looping, start, largestEndTime).
//
// General notes:
// - Writes to a literal / None Fsm* field keep the value on the action (C# sets the field object's Value, later
//   reads of that field see it): `put` / `val` below.
// - C# float (32-bit) arithmetic is done in doubles; int arithmetic wraps to 32 bits where C# would.
// ============================================================================
(function () {
  'use strict';
  const U = (typeof window !== 'undefined' ? window : globalThis).ThreeA.Fsm2D ||
    (typeof require === 'function' ? require('./unity-runtime.js') : null);
  const M = U.math;
  const OWNER = 'FsmCore';
  const hasOwn = Object.prototype.hasOwnProperty;

  // ---------------------------------------------------------------- param helpers
  // Fsm* field value; a write to a literal / None field is kept on the action (C# field object semantics).
  function val(a, k) {
    return a._lit !== undefined && hasOwn.call(a._lit, k) ? a._lit[k] : a.get(k);
  }

  function put(a, k, v) {
    if (!a.set(k, v)) (a._lit || (a._lit = {}))[k] = v;
  }

  // Typed reads: None / unset values read as the Fsm* type's default value.
  function F(a, k) {
    const v = val(a, k);
    return typeof v === 'number' ? v : 0;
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

  function V4(a, k) {
    const v = val(a, k);
    return Array.isArray(v) ? [v[0] || 0, v[1] || 0, v[2] || 0, v[3] || 0] : [0, 0, 0, 0];
  }

  // Plain C# fields (bool everyFrame, enums …): `dflt` = the Reset() value when the export lacks the field.
  function field(a, k, dflt) {
    const v = a.get(k);
    return v === null || v === undefined ? dflt : v;
  }

  function everyFrame(a) {
    return a.get('everyFrame') === true;
  }

  // Unity `obj != null` (destroyed objects compare equal to null).
  function alive(go) {
    return !!go && !go.destroyed;
  }

  function num(v) {
    return typeof v === 'number' ? v : 0;
  }

  // ---------------------------------------------------------------- FsmVar (decomp/pm FsmVar.cs)
  // Default of a VariableType when FsmVar.SetValue / FsmArray.Save get null.
  function typeDefault(type) {
    switch (type) {
      case 'Float': case 'Int': case 'Enum': return 0;
      case 'Bool': return false;
      case 'Vector2': return [0, 0];
      case 'Vector3': return [0, 0, 0];
      case 'Color': return [1, 1, 1, 1]; // Color.white
      case 'Rect': return [0, 0, 0, 0];
      case 'Quaternion': return [0, 0, 0, 1]; // Quaternion.identity
      default: return null; // String (`value as string`), GameObject, Object, Material, Texture, Unknown
    }
  }

  function varType(a, k) {
    const raw = a.p[k];
    return raw && typeof raw === 'object' && typeof raw.type === 'string' ? raw.type : 'Unknown';
  }

  // FsmVar.UpdateValue() + GetValue(): the value typed by the FsmVar's type.
  function varGet(a, k) {
    const type = varType(a, k);
    if (type === 'Unknown') return null;
    const v = val(a, k);
    if (v === null || v === undefined) return type === 'String' ? null : typeDefault(type);
    return v;
  }

  // FsmVar.SetValue(value): converted by the FsmVar's type (null -> type default), then ApplyValueTo(namedVar).
  function varSet(a, k, value) {
    const type = varType(a, k);
    if (type === 'Unknown') {
      a.rt._error(`${a}: FsmVar ${k}: Unsupported type`);
      return;
    }
    let v = value === undefined ? null : value;
    if (v === null) v = typeDefault(type);
    else if (type === 'String' && typeof v !== 'string') v = null;
    else if (type === 'Vector2' && Array.isArray(v)) v = [v[0], v[1]];
    put(a, k, v);
  }

  // ---------------------------------------------------------------- FsmArray (decomp/pm FsmArray.cs)
  // An FsmArray value is `{ elementType, objectType, values }` (unity-runtime-api.md §3.3). PlayMaker keeps its
  // serialised typed arrays (stringValues, floatValues, …) in sync with Values only on Init / Reset / Resize /
  // SaveChanges; runtime Set() and the Values setter skip it (PlayMakerGlobals.IsEditor false). StringJoin reads
  // `stringValues`, so the first in-place change after a sync keeps the serialised copy in `_src`.
  function arrValues(arr) {
    return arr && Array.isArray(arr.values) ? arr.values : [];
  }

  function arrDiverge(arr) {
    if (!hasOwn.call(arr, '_src')) {
      Object.defineProperty(arr, '_src', { value: arr.values.slice(), writable: true, configurable: true, enumerable: false });
    }
  }

  function arrSync(arr) {
    if (hasOwn.call(arr, '_src')) delete arr._src;
  }

  function arrSource(arr) {
    return hasOwn.call(arr, '_src') ? arr._src : arr.values;
  }

  // FsmArray.Set (runtime: Values[index] = value only).
  function arrSet(arr, i, value) {
    arrDiverge(arr);
    arr.values[i] = value;
  }

  // FsmArray.SaveChanges: Save + Load every element (null -> the element type's default), source arrays in sync.
  function arrSaveChanges(arr) {
    const type = arr.elementType;
    const vals = arr.values;
    for (let i = 0; i < vals.length; i++) {
      let v = vals[i];
      if (type === 'Unknown' || type === 'Array' || type === undefined) v = null;
      else if (v === null || v === undefined) v = typeDefault(type);
      else if (type === 'Bool') v = v === true;
      else if (type === 'String' && typeof v !== 'string') v = null;
      vals[i] = v;
    }
    arrSync(arr);
  }

  // FsmArray.Resize
  function arrResize(arr, n) {
    if (n !== arr.values.length) {
      if (n < 0) n = 0;
      const next = arr.values.slice(0, n);
      while (next.length < n) next.push(null);
      arr.values = next;
      arrSaveChanges(arr);
    }
  }

  // FsmArray.Reset: source arrays cleared, Values re-initialised from them (empty).
  function arrReset(arr) {
    arr.values = [];
    arrSync(arr);
  }

  // A None / unset FsmArray behaves as an empty one (its Values are a fresh empty array).
  function arrayOf(a, k) {
    const arr = val(a, k);
    if (arr && Array.isArray(arr.values)) return arr;
    return { elementType: 'Unknown', values: [] };
  }

  // ---------------------------------------------------------------- ActionHelpers.GetRandomWeightedIndex
  // decomp/acs/HutongGames.PlayMaker/ActionHelpers.cs:96
  function randomWeightedIndex(rt, weights) {
    let total = 0;
    for (const w of weights) total += num(w);
    let r = rt.range(0, total);
    for (let j = 0; j < weights.length; j++) {
      const w = num(weights[j]);
      if (r < w) return j;
      r -= w;
    }
    return -1;
  }

  // ---------------------------------------------------------------- .NET number formatting (invariant culture)
  // int.ToString() / float.ToString() / ToString(format). float.ToString() = shortest round-trippable digits of the
  // float32 value, "G" layout with nMaxDigits = max(digits, 9) (CoreFX Number.Formatting, which Unity's Mono class
  // libraries use) [INFERENCE: Unity's Mono profile follows CoreFX here].
  function f32Shortest(x) {
    for (let p = 1; p <= 9; p++) {
      const s = x.toExponential(p - 1);
      if (Math.fround(Number(s)) === x) return s;
    }
    return x.toExponential(8);
  }

  // '1.2345e+3' -> { digits: '12345', exp: 3 } (trailing zeros dropped)
  function splitExp(s) {
    const m = /^(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
    const digits = (m[1] + (m[2] || '')).replace(/0+$/, '') || '0';
    return { digits, exp: Number(m[3]) };
  }

  function expPart(exp, minDigits, ch) {
    const e = Math.abs(exp).toString().padStart(minDigits, '0');
    return ch + (exp < 0 ? '-' : '+') + e;
  }

  // Number.FormatGeneral: digits (no trailing zeros) with decimal exponent `exp` (d.ddd × 10^exp).
  function formatGeneral(neg, digits, exp, nMaxDigits, ch) {
    const scale = exp + 1;
    let body;
    if (digits === '0') body = '0';
    else if (scale > nMaxDigits || scale < -3) {
      body = digits[0] + (digits.length > 1 ? '.' + digits.slice(1) : '') + expPart(exp, 2, ch);
    } else if (scale <= 0) body = '0.' + '0'.repeat(-scale) + digits;
    else if (digits.length <= scale) body = digits + '0'.repeat(scale - digits.length);
    else body = digits.slice(0, scale) + '.' + digits.slice(scale);
    return (neg ? '-' : '') + body;
  }

  function special(x) {
    if (Number.isNaN(x)) return 'NaN';
    if (x === Infinity) return 'Infinity';
    if (x === -Infinity) return '-Infinity';
    return null;
  }

  function floatToString(value) {
    const x = Math.fround(value);
    const sp = special(x);
    if (sp !== null) return sp;
    if (x === 0) return Object.is(x, -0) ? '-0' : '0';
    const { digits, exp } = splitExp(f32Shortest(Math.abs(x)));
    return formatGeneral(x < 0, digits, exp, Math.max(digits.length, 9), 'E');
  }

  function group(intStr) {
    return intStr.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  // toFixed rounds the exact binary value half away from zero, as CoreFX does for 'F' / 'N' / 'P'.
  function fixed(x, p) {
    const s = Math.abs(x).toFixed(p);
    const neg = x < 0 && /[1-9]/.test(s);
    return { neg, s };
  }

  // Standard and simple custom numeric formats. Returns null for formats this port does not implement / .NET
  // rejects (FormatException).
  function formatNumber(value, fmt, isInt) {
    const x = isInt ? value : Math.fround(value);
    const sp = isInt ? null : special(x);
    if (sp !== null) return sp;
    const m = /^([A-Za-z])(\d{0,2})$/.exec(fmt);
    if (m) {
      const c = m[1], C = c.toUpperCase();
      const p = m[2] === '' ? -1 : Number(m[2]);
      switch (C) {
        case 'D': {
          if (!isInt) return null;
          const s = Math.abs(x).toString().padStart(Math.max(p, 0), '0');
          return (x < 0 ? '-' : '') + s;
        }
        case 'X': {
          if (!isInt) return null;
          let s = (x >>> 0).toString(16);
          if (c === 'X') s = s.toUpperCase();
          return s.padStart(Math.max(p, 0), '0');
        }
        case 'F': case 'N': {
          const r = fixed(x, p < 0 ? 2 : p);
          let s = r.s;
          if (C === 'N') {
            const i = s.indexOf('.');
            s = i < 0 ? group(s) : group(s.slice(0, i)) + s.slice(i);
          }
          return (r.neg ? '-' : '') + s;
        }
        case 'P': {
          const r = fixed(x * 100, p < 0 ? 2 : p);
          const i = r.s.indexOf('.');
          const s = i < 0 ? group(r.s) : group(r.s.slice(0, i)) + r.s.slice(i);
          return (r.neg ? '-' : '') + s + ' %';
        }
        case 'E': {
          if (x === 0) return (Object.is(x, -0) ? '-' : '') + '0.' + '0'.repeat(p < 0 ? 6 : p) + c + '+000';
          const s = Math.abs(x).toExponential(p < 0 ? 6 : p);
          const i = s.indexOf('e');
          return (x < 0 ? '-' : '') + s.slice(0, i) + expPart(Number(s.slice(i + 1)), 3, c);
        }
        case 'G': case 'R': {
          if (C === 'R' && isInt) return null;
          if (x === 0) return Object.is(x, -0) ? '-0' : '0';
          if (p <= 0 || C === 'R') {
            if (isInt) return String(x);
            return floatToString(x);
          }
          const { digits, exp } = splitExp(Math.abs(x).toExponential(p - 1));
          return formatGeneral(x < 0, digits, exp, p, c === 'g' ? 'e' : 'E');
        }
        default:
          return null;
      }
    }
    return customFormat(x, fmt);
  }

  // Custom numeric format subset: sections `pos;neg;zero`, '0' / '#' placeholders, '.', ',' grouping, '%',
  // quoted / escaped literals (kept before / after the number). Anything else (E0, ‰, per-mille scaling) -> null.
  function customFormat(x, fmt) {
    const sections = [];
    let cur = '', q = null;
    for (let i = 0; i < fmt.length; i++) {
      const ch = fmt[i];
      if (q) { cur += ch; if (ch === q) q = null; continue; }
      if (ch === '\'' || ch === '"') { q = ch; cur += ch; continue; }
      if (ch === '\\') { cur += ch + (fmt[i + 1] || ''); i++; continue; }
      if (ch === ';') { sections.push(cur); cur = ''; continue; }
      cur += ch;
    }
    sections.push(cur);
    let sec = sections[0], explicitNeg = false;
    if (x < 0 && sections.length > 1 && sections[1] !== '') { sec = sections[1]; explicitNeg = true; }
    else if (x === 0 && sections.length > 2 && sections[2] !== '') sec = sections[2];
    let prefix = '', suffix = '', intPh = '', fracPh = '', inNumber = false, seenPoint = false, done = false;
    let percent = false, grouping = false;
    for (let i = 0; i < sec.length; i++) {
      const ch = sec[i];
      let lit = null;
      if (ch === '\'' || ch === '"') {
        const j = sec.indexOf(ch, i + 1);
        lit = sec.slice(i + 1, j < 0 ? sec.length : j);
        i = j < 0 ? sec.length : j;
      } else if (ch === '\\') { lit = sec[i + 1] || ''; i++; } else if (ch === '0' || ch === '#') {
        if (done) return null;
        inNumber = true;
        if (seenPoint) fracPh += ch; else intPh += ch;
        continue;
      } else if (ch === '.') {
        if (seenPoint || done) { lit = ch; } else { seenPoint = true; inNumber = true; continue; }
      } else if (ch === ',') {
        if (inNumber && !seenPoint && /[0#]/.test(sec.slice(i + 1, i + 2))) { grouping = true; continue; }
        if (inNumber) return null; // scaling commas
        lit = ch;
      } else if (ch === '%') { percent = true; lit = '%'; } else if (ch === 'E' || ch === 'e' || ch === '\u2030') {
        return null;
      } else lit = ch;
      if (inNumber) { done = true; inNumber = false; }
      if (done) suffix += lit; else prefix += lit;
    }
    let v = Math.abs(x);
    if (percent) v *= 100;
    const minFrac = fracPh.lastIndexOf('0') + 1;
    const r = Math.abs(v).toFixed(fracPh.length);
    let [ip, fp = ''] = r.split('.');
    while (fp.length > minFrac && fp.endsWith('0')) fp = fp.slice(0, -1);
    const firstZero = intPh.indexOf('0');
    const minInt = firstZero < 0 ? 0 : intPh.length - firstZero;
    if (ip === '0' && minInt === 0) ip = '';
    ip = ip.padStart(minInt, '0');
    if (grouping) ip = group(ip);
    const neg = x < 0 && !explicitNeg && /[1-9]/.test(ip + fp);
    return (neg ? '-' : '') + prefix + ip + (fp ? '.' + fp : '') + suffix;
  }

  function toStringFormat(a, value, isInt) {
    const formatted = a.none('format') ? null : val(a, 'format');
    if (formatted === null || formatted === undefined || formatted === '') return isInt ? String(value | 0) : floatToString(value);
    const s = formatNumber(isInt ? value | 0 : value, String(formatted), isInt);
    if (s !== null) return s;
    // DEVIATION: .NET throws FormatException for invalid formats; formats outside the subset above are not
    // implemented. Both log once and fall back to the plain ToString().
    if (!a._badFormat) {
      a._badFormat = true;
      a.rt._error(`${a}: number format '${formatted}' not supported, using ToString()`);
    }
    return isInt ? String(value | 0) : floatToString(value);
  }

  // ---------------------------------------------------------------- registration helpers
  function def(type, d) {
    d.owner = OWNER;
    return U.action(type, d);
  }

  // The `DoX(); if (!everyFrame) Finish();` / `OnUpdate: DoX();` shape shared by most actions here.
  function perFrame(type, fn, extra) {
    return def(type, Object.assign({
      enter(a) {
        fn(a);
        if (!everyFrame(a)) a.finish();
      },
      update: fn
    }, extra));
  }

  // ---------------------------------------------------------------- EaseFsmAction (EaseFsmAction.cs)
  const PI = Math.fround(Math.PI); // MathF.PI

  const easing = {
    linear: (start, end, value) => M.lerp(start, end, value),
    clerp(start, end, value) {
      const min = 0, max = 360;
      const half = Math.abs((max - min) / 2);
      if (end - start < -half) return start + (max - start + end) * value;
      if (end - start > half) return start + -(max - end + start) * value;
      return start + (end - start) * value;
    },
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
      if (value < 1) return end / 2 * value * value + start;
      value--;
      return -end / 2 * (value * (value - 2) - 1) + start;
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
      if (value < 1) return end / 2 * value * value * value + start;
      value -= 2;
      return end / 2 * (value * value * value + 2) + start;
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
      if (value < 1) return end / 2 * value * value * value * value + start;
      value -= 2;
      return -end / 2 * (value * value * value * value - 2) + start;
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
      if (value < 1) return end / 2 * value * value * value * value * value + start;
      value -= 2;
      return end / 2 * (value * value * value * value * value + 2) + start;
    },
    easeInSine(start, end, value) {
      end -= start;
      return -end * Math.cos(value / 1 * (PI / 2)) + end + start;
    },
    easeOutSine(start, end, value) {
      end -= start;
      return end * Math.sin(value / 1 * (PI / 2)) + start;
    },
    easeInOutSine(start, end, value) {
      end -= start;
      return -end / 2 * (Math.cos(PI * value / 1) - 1) + start;
    },
    easeInExpo(start, end, value) {
      end -= start;
      return end * Math.pow(2, 10 * (value / 1 - 1)) + start;
    },
    easeOutExpo(start, end, value) {
      end -= start;
      return end * (-Math.pow(2, -10 * value / 1) + 1) + start;
    },
    easeInOutExpo(start, end, value) {
      value /= 0.5;
      end -= start;
      if (value < 1) return end / 2 * Math.pow(2, 10 * (value - 1)) + start;
      value--;
      return end / 2 * (-Math.pow(2, -10 * value) + 2) + start;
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
      if (value < 1) return -end / 2 * (Math.sqrt(1 - value * value) - 1) + start;
      value -= 2;
      return end / 2 * (Math.sqrt(1 - value * value) + 1) + start;
    },
    bounce(start, end, value) {
      value /= 1;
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
    easeInBack(start, end, value) {
      end -= start;
      value /= 1;
      const s = 1.70158;
      return end * value * value * ((s + 1) * value - s) + start;
    },
    easeOutBack(start, end, value) {
      const s = 1.70158;
      end -= start;
      value = value / 1 - 1;
      return end * (value * value * ((s + 1) * value + s) + 1) + start;
    },
    easeInOutBack(start, end, value) {
      let s = 1.70158;
      end -= start;
      value /= 0.5;
      if (value < 1) {
        s *= 1.525;
        return end / 2 * (value * value * ((s + 1) * value - s)) + start;
      }
      value -= 2;
      s *= 1.525;
      return end / 2 * (value * value * ((s + 1) * value + s) + 2) + start;
    },
    // punch(amplitude, value): defined by the base but never selected (SetEasingFunction maps punch to elastic).
    punch(amplitude, value) {
      if (value === 0) return 0;
      if (value === 1) return 0;
      const period = 0.3;
      const s = period / (PI * 2) * Math.asin(0);
      return amplitude * Math.pow(2, -10 * value) * Math.sin((value * 1 - s) * (PI * 2) / period);
    },
    elastic(start, end, value) {
      end -= start;
      const d = 1;
      const p = d * 0.3;
      let s = 0, amp = 0;
      if (value === 0) return start;
      if ((value /= d) === 1) return start + end;
      if (amp === 0 || amp < Math.abs(end)) {
        amp = end;
        s = p / 4;
      } else {
        s = p / (PI * 2) * Math.asin(end / amp);
      }
      return amp * Math.pow(2, -10 * value) * Math.sin((value * d - s) * (PI * 2) / p) + end + start;
    }
  };

  // EaseFsmAction.EaseType, in enum order.
  const EASE_TYPE = [
    'easeInQuad', 'easeOutQuad', 'easeInOutQuad', 'easeInCubic', 'easeOutCubic', 'easeInOutCubic', 'easeInQuart',
    'easeOutQuart', 'easeInOutQuart', 'easeInQuint', 'easeOutQuint', 'easeInOutQuint', 'easeInSine', 'easeOutSine',
    'easeInOutSine', 'easeInExpo', 'easeOutExpo', 'easeInOutExpo', 'easeInCirc', 'easeOutCirc', 'easeInOutCirc',
    'linear', 'spring', 'bounce', 'easeInBack', 'easeOutBack', 'easeInOutBack', 'elastic', 'punch'
  ];
  const EASE_LINEAR = 21;

  // SetEasingFunction: the switch; punch -> elastic; an out-of-range type leaves `ease` unchanged (null -> undefined).
  function easeFn(type) {
    const name = EASE_TYPE[type];
    if (name === undefined) return null;
    return easing[name === 'punch' ? 'elastic' : name];
  }

  const Ease = {
    EaseType: EASE_TYPE,
    functions: easing,
    fn: easeFn,
    ease(type, start, end, value) {
      return easeFn(type)(start, end, value);
    },

    // Field initialisers (EaseFsmAction.cs:49-80): arrays `new float[0]`, flags false.
    create(a) {
      a.easeFn = null;
      a.runningTime = 0;
      a.lastTime = 0;
      a.startTime = 0;
      a.deltaTime = 0;
      a.delayTime = 0;
      a.percentage = 0;
      a.fromFloats = [];
      a.toFloats = [];
      a.resultFloats = [];
      a.finishAction = false;
      a.start = false;
      a.easeFinished = false;
      a.isRunning = false;
    },

    // reverse.IsNone ? normal : (reverse.Value ? reversed : normal)
    pick(a, normal, reversed) {
      if (a.none('reverse')) return normal;
      return B(a, 'reverse') ? reversed : normal;
    },

    // EaseFsmAction.OnEnter
    enter(a) {
      a.easeFinished = false;
      a.isRunning = false;
      const fn = easeFn(field(a, 'easeType', EASE_LINEAR));
      if (fn) a.easeFn = fn;
      a.runningTime = 0;
      a.percentage = a.none('reverse') ? 0 : (B(a, 'reverse') ? 1 : 0);
      a.finishAction = false;
      const now = a.rt.time.realtimeSinceStartup;
      a.startTime = now;
      a.lastTime = now - a.startTime;
      a.delayTime = a.none('delay') ? 0 : F(a, 'delay');
      a.start = true;
    },

    // EaseFsmAction.UpdatePercentage
    updatePercentage(a) {
      const speedNone = a.none('speed');
      if (a.get('realTime') === true) {
        const now = a.rt.time.realtimeSinceStartup;
        a.deltaTime = now - a.startTime - a.lastTime;
        a.lastTime = now - a.startTime;
        a.runningTime += speedNone ? a.deltaTime : a.deltaTime * F(a, 'speed');
      } else if (!speedNone) {
        a.runningTime += a.dt * F(a, 'speed');
      } else {
        a.runningTime += a.dt;
      }
      const p = M.clamp01(a.runningTime / F(a, 'time'));
      a.percentage = !a.none('reverse') && B(a, 'reverse') ? 1 - p : p;
    },

    // EaseFsmAction.OnUpdate. The first update after OnEnter only counts the delay down (even a zero delay), so the
    // ease starts one update late; the update reaching the end sets finishAction without writing resultFloats.
    update(a) {
      if (a.start && !a.isRunning) {
        if (a.delayTime >= 0) {
          if (a.get('realTime') === true) {
            const now = a.rt.time.realtimeSinceStartup;
            a.deltaTime = now - a.startTime - a.lastTime;
            a.lastTime = now - a.startTime;
            a.delayTime -= a.deltaTime;
          } else {
            a.delayTime -= a.dt;
          }
        } else {
          a.isRunning = true;
          a.start = false;
          const now = a.rt.time.realtimeSinceStartup;
          a.startTime = now;
          a.lastTime = now - a.startTime;
        }
      }
      if (!a.isRunning || a.easeFinished) return;
      const forward = a.none('reverse') || !B(a, 'reverse');
      Ease.updatePercentage(a);
      if (forward ? a.percentage < 1 : a.percentage > 0) {
        for (let i = 0; i < a.fromFloats.length; i++) a.resultFloats[i] = a.easeFn(a.fromFloats[i], a.toFloats[i], a.percentage);
      } else {
        a.finishAction = true;
        a.easeFinished = true;
        a.isRunning = false;
      }
    },

    // The subclasses' OnUpdate tail (EaseFloat.cs OnUpdate after the result write).
    finishStep(a, writeFinal) {
      if (a.finishInNextStep) {
        a.finish();
        a.event(a.get('finishEvent'));
      }
      if (a.finishAction && !a.finishInNextStep) {
        writeFinal();
        a.finishInNextStep = true;
      }
    }
  };
  U.EaseFsmAction = Ease;

  // EaseFloat.cs
  def('EaseFloat', {
    create(a) {
      Ease.create(a);
      a.finishInNextStep = false;
      a.isSetup = false;
    },
    enter(a) {
      Ease.enter(a);
      if (!a.isSetup) {
        a.isSetup = true;
        a.fromFloats = [0];
        a.toFloats = [0];
        a.resultFloats = [0];
      }
      a.fromFloats[0] = F(a, 'fromValue');
      a.toFloats[0] = F(a, 'toValue');
      a.finishInNextStep = false;
      if (F(a, 'delay') <= 0) put(a, 'floatVariable', Ease.pick(a, F(a, 'fromValue'), F(a, 'toValue')));
    },
    update(a) {
      Ease.update(a);
      if (!a.none('floatVariable') && a.isRunning) put(a, 'floatVariable', a.resultFloats[0]);
      Ease.finishStep(a, () => {
        if (!a.none('floatVariable')) put(a, 'floatVariable', Ease.pick(a, F(a, 'toValue'), F(a, 'fromValue')));
      });
    }
  });

  // EaseColor.cs / EaseVector3.cs / EaseRect.cs: same shape, n floats, the start value written on enter
  // unconditionally (no delay test, unlike EaseFloat).
  function easeN(type, varField, read) {
    def(type, {
      create(a) {
        Ease.create(a);
        a.finishInNextStep = false;
      },
      enter(a) {
        Ease.enter(a);
        const from = read(a, 'fromValue'), to = read(a, 'toValue');
        a.fromFloats = from.slice();
        a.toFloats = to.slice();
        a.resultFloats = from.map(() => 0);
        a.finishInNextStep = false;
        put(a, varField, Ease.pick(a, from, to));
      },
      update(a) {
        Ease.update(a);
        if (!a.none(varField) && a.isRunning) put(a, varField, a.resultFloats.slice());
        Ease.finishStep(a, () => {
          if (!a.none(varField)) {
            const from = read(a, 'fromValue'), to = read(a, 'toValue');
            put(a, varField, to.map((t, i) => Ease.pick(a, t, from[i])));
          }
        });
      }
    });
  }
  easeN('EaseColor', 'colorVariable', V4);
  easeN('EaseVector3', 'vector3Variable', V3);
  easeN('EaseRect', 'rectVariable', V4);

  // ---------------------------------------------------------------- AnimationCurve (UnityEngine.AnimationCurve)
  // Serialised wrap modes (m_PreInfinity / m_PostInfinity, Unity's internal enum): 0 PingPong, 1 Repeat, 2 Clamp.
  const WRAP_PINGPONG = 0, WRAP_REPEAT = 1;

  // Mathf.Repeat / Mathf.PingPong
  function repeat(t, length) {
    return M.clamp(t - Math.floor(t / length) * length, 0, length);
  }

  function pingPong(t, length) {
    t = repeat(t, length * 2);
    return length - Math.abs(t - length);
  }

  // Weighted segment (a key's weightedMode: 1 In, 2 Out, 3 Both; unweighted sides use 1/3).
  // DEVIATION: Unity solves the Bezier x(u) = t in closed form; this bisects x(u) (monotonic for weights in [0, 1])
  // to float precision, so results can differ in the last bits. No exported curve uses weighted keys so far.
  function bezierSegment(t, v0, m0, w0, v1, m1, w1) {
    const p1 = w0, p2 = 1 - w1;
    const bx = u => 3 * (1 - u) * (1 - u) * u * p1 + 3 * (1 - u) * u * u * p2 + u * u * u;
    let lo = 0, hi = 1, u = t;
    for (let i = 0; i < 64; i++) {
      u = (lo + hi) / 2;
      if (bx(u) < t) lo = u; else hi = u;
    }
    const y1 = v0 + w0 * m0, y2 = v1 - w1 * m1;
    const iu = 1 - u;
    return iu * iu * iu * v0 + 3 * iu * iu * u * y1 + 3 * iu * u * u * y2 + u * u * u * v1;
  }

  const animationCurve = {
    isLooping: wrap => wrap === WRAP_REPEAT || wrap === WRAP_PINGPONG,

    // AnimationCurve.Evaluate: wrap the time, find the segment, Hermite (or weighted Bezier) between its keys;
    // a non-finite tangent (stepped key) holds the left key's value.
    evaluate(curve, time) {
      const keys = curve && curve.keys;
      if (!keys || keys.length === 0) return 0;
      if (keys.length === 1) return keys[0][1];
      const first = keys[0], last = keys[keys.length - 1];
      const beg = first[0], end = last[0];
      let t = time;
      if (t < beg) {
        const w = curve.preWrapMode;
        if (w === WRAP_PINGPONG) t = pingPong(t - beg, end - beg) + beg;
        else if (w === WRAP_REPEAT) t = repeat(t - beg, end - beg) + beg;
        else return first[1];
      } else if (t > end) {
        const w = curve.postWrapMode;
        if (w === WRAP_PINGPONG) t = pingPong(t - beg, end - beg) + beg;
        else if (w === WRAP_REPEAT) t = repeat(t - beg, end - beg) + beg;
        else return last[1];
      }
      let i = 0;
      while (i < keys.length - 2 && t >= keys[i + 1][0]) i++;
      const k0 = keys[i], k1 = keys[i + 1];
      const dx = k1[0] - k0[0];
      if (!(dx > 0)) return k0[1];
      const u = M.clamp01((t - k0[0]) / dx);
      const m0 = k0[3], m1 = k1[2];
      if (!Number.isFinite(m0) || !Number.isFinite(m1)) return k0[1];
      const outW = (k0[6] & 2) !== 0, inW = (k1[6] & 1) !== 0;
      if (outW || inW) return bezierSegment(u, k0[1], m0 * dx, outW ? k0[5] : 1 / 3, k1[1], m1 * dx, inW ? k1[4] : 1 / 3);
      const u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * k0[1] + (u3 - 2 * u2 + u) * m0 * dx + (u3 - u2) * m1 * dx + (-2 * u3 + 3 * u2) * k1[1];
    }
  };
  U.animationCurve = animationCurve;

  // FsmAnimationCurve param: the exported AnimationCurve (or `{curve}` wrapping it).
  function curveOf(a, k) {
    const c = a.get(k);
    if (c && Array.isArray(c.keys)) return c;
    if (c && c.curve && Array.isArray(c.curve.keys)) return c.curve;
    return null;
  }

  // ---------------------------------------------------------------- CurveFsmAction (CurveFsmAction.cs)
  const FLOAT_MAX = 3.4028234663852886e38;
  const CALC = { None: 0, AddToValue: 1, SubtractFromValue: 2, SubtractValueFromCurve: 3, MultiplyValue: 4, DivideValue: 5, DivideCurveByValue: 6 };

  const Curve = {
    Calculation: CALC,

    create(a) {
      a.startTime = 0;
      a.currentTime = 0;
      a.endTimes = [];
      a.lastTime = 0;
      a.deltaTime = 0;
      a.delayTime = 0;
      a.keyOffsets = [];
      a.curves = [];
      a.calculations = [];
      a.resultFloats = [];
      a.fromFloats = [];
      a.toFloats = [];
      a.distances = [];
      a.finishAction = false;
      a.isRunning = false;
      a.looping = false;
      a.start = false;
      a.largestEndTime = 0;
    },

    // CurveFsmAction.OnEnter
    enter(a) {
      const now = a.rt.time.realtimeSinceStartup;
      a.startTime = now;
      a.lastTime = now - a.startTime;
      a.deltaTime = 0;
      a.currentTime = 0;
      a.isRunning = false;
      a.finishAction = false;
      a.looping = false;
      a.delayTime = a.none('delay') ? 0 : F(a, 'delay');
      a.start = true;
    },

    // CurveFsmAction.Init (called by the subclass OnEnter once curves / from / to are set)
    init(a) {
      const n = a.curves.length;
      const timeNone = a.none('time');
      const time = F(a, 'time');
      a.endTimes = new Array(n).fill(0);
      a.keyOffsets = new Array(n).fill(0);
      a.largestEndTime = 0;
      for (let i = 0; i < n; i++) {
        const c = a.curves[i];
        if (c && c.keys.length !== 0) {
          const keys = c.keys;
          a.keyOffsets[i] = timeNone ? keys[0][0] : time / keys[keys.length - 1][0] * keys[0][0];
          a.currentTime = a.none('ignoreCurveOffset') ? 0 : (B(a, 'ignoreCurveOffset') ? a.keyOffsets[i] : 0);
          a.endTimes[i] = !timeNone ? time : keys[keys.length - 1][0];
          if (a.largestEndTime < a.endTimes[i]) a.largestEndTime = a.endTimes[i];
          if (!a.looping) a.looping = animationCurve.isLooping(c.postWrapMode);
        } else {
          a.endTimes[i] = -1;
        }
      }
      for (let j = 0; j < n; j++) {
        if (a.largestEndTime > 0 && a.endTimes[j] === -1) a.endTimes[j] = a.largestEndTime;
        else if (a.largestEndTime === 0 && a.endTimes[j] === -1) a.endTimes[j] = timeNone ? 1 : time;
      }
      a.distances = a.fromFloats.map((f, k) => a.toFloats[k] - f);
    },

    // CurveFsmAction.OnUpdate: first update only counts the delay down (as EaseFsmAction).
    update(a) {
      const realTime = a.get('realTime') === true;
      if (!a.isRunning && a.start) {
        if (a.delayTime >= 0) {
          if (realTime) {
            const now = a.rt.time.realtimeSinceStartup;
            a.deltaTime = now - a.startTime - a.lastTime;
            a.lastTime = now - a.startTime;
            a.delayTime -= a.deltaTime;
          } else {
            a.delayTime -= a.dt;
          }
        } else {
          a.isRunning = true;
          a.start = false;
          const now = a.rt.time.realtimeSinceStartup;
          a.startTime = now;
          a.lastTime = now - a.startTime;
        }
      }
      if (!a.isRunning || a.finishAction) return;
      const speedNone = a.none('speed');
      if (realTime) {
        const now = a.rt.time.realtimeSinceStartup;
        a.deltaTime = now - a.startTime - a.lastTime;
        a.lastTime = now - a.startTime;
        a.currentTime += speedNone ? a.deltaTime : a.deltaTime * F(a, 'speed');
      } else if (!speedNone) {
        a.currentTime += a.dt * F(a, 'speed');
      } else {
        a.currentTime += a.dt;
      }
      const timeNone = a.none('time');
      const time = F(a, 'time');
      const ct = a.currentTime;
      for (let i = 0; i < a.curves.length; i++) {
        const c = a.curves[i];
        const from = a.fromFloats[i], dist = a.distances[i];
        if (c && c.keys.length !== 0) {
          const calc = a.calculations[i];
          if (calc !== CALC.None) {
            const lastKeyTime = c.keys[c.keys.length - 1][0];
            // time set: the curve is scaled to `time`; else it runs on its own time axis.
            const ev = () => animationCurve.evaluate(c, timeNone ? ct : ct / time * lastKeyTime);
            const frac = timeNone ? ct / a.endTimes[i] : ct / time;
            switch (calc) {
              case CALC.AddToValue:
                a.resultFloats[i] = from + (dist * frac + ev());
                break;
              case CALC.SubtractFromValue:
                a.resultFloats[i] = from + (dist * frac - ev());
                break;
              case CALC.SubtractValueFromCurve:
                a.resultFloats[i] = ev() - dist * frac + from;
                break;
              case CALC.MultiplyValue:
                a.resultFloats[i] = ev() * dist * frac + from;
                break;
              case CALC.DivideValue: {
                const e = ev();
                a.resultFloats[i] = e !== 0 ? from + dist * frac / e : FLOAT_MAX;
                break;
              }
              case CALC.DivideCurveByValue:
                a.resultFloats[i] = from !== 0 ? ev() / (dist * frac) + from : FLOAT_MAX;
                break;
            }
          } else if (!timeNone) {
            a.resultFloats[i] = from + dist * (ct / time);
          } else {
            a.resultFloats[i] = from + dist * (ct / a.endTimes[i]);
          }
        } else if (!timeNone) {
          a.resultFloats[i] = from + dist * (ct / time);
        } else if (a.largestEndTime === 0) {
          a.resultFloats[i] = from + dist * (ct / 1);
        } else {
          a.resultFloats[i] = from + dist * (ct / a.largestEndTime);
        }
      }
      if (!a.isRunning) return;
      a.finishAction = true;
      for (let j = 0; j < a.endTimes.length; j++) if (a.currentTime < a.endTimes[j]) a.finishAction = false;
      a.isRunning = !a.finishAction;
    }
  };
  U.CurveFsmAction = Curve;

  // CurveFloat.cs
  def('CurveFloat', {
    create(a) {
      Curve.create(a);
      a.finishInNextStep = false;
    },
    enter(a) {
      Curve.enter(a);
      a.finishInNextStep = false;
      a.resultFloats = [0];
      a.fromFloats = [a.none('fromValue') ? 0 : F(a, 'fromValue')];
      a.toFloats = [a.none('toValue') ? 0 : F(a, 'toValue')];
      a.calculations = [field(a, 'calculation', CALC.None)];
      a.curves = [curveOf(a, 'animCurve')];
      Curve.init(a);
    },
    update(a) {
      Curve.update(a);
      if (!a.none('floatVariable') && a.isRunning) put(a, 'floatVariable', a.resultFloats[0]);
      if (a.finishInNextStep && !a.looping) {
        a.finish();
        a.event(a.get('finishEvent'));
      }
      if (a.finishAction && !a.finishInNextStep) {
        if (!a.none('floatVariable')) put(a, 'floatVariable', a.resultFloats[0]);
        a.finishInNextStep = true;
      }
    }
  });

  // ---------------------------------------------------------------- Set* values
  // SetBoolValue.cs
  perFrame('SetBoolValue', a => put(a, 'boolVariable', B(a, 'boolValue')));
  // SetFloatValue.cs
  perFrame('SetFloatValue', a => put(a, 'floatVariable', F(a, 'floatValue')));
  // SetIntValue.cs
  perFrame('SetIntValue', a => put(a, 'intVariable', F(a, 'intValue')));
  // SetStringValue.cs (`stringVariable != null && stringValue != null`)
  perFrame('SetStringValue', a => {
    if (a.has('stringVariable') && a.has('stringValue')) put(a, 'stringVariable', S(a, 'stringValue'));
  });
  // SetGameObject.cs
  perFrame('SetGameObject', a => put(a, 'variable', val(a, 'gameObject') || null));
  // SetGameObjectSelf.cs (gameObject.GetSafe(this); stored only when != null)
  perFrame('SetGameObjectSelf', a => {
    const go = a.owner('gameObject');
    if (alive(go)) put(a, 'variable', go);
  });
  // SetVector3Value.cs
  perFrame('SetVector3Value', a => put(a, 'vector3Variable', V3(a, 'vector3Value')));
  // SetVector2Value.cs
  perFrame('SetVector2Value', a => put(a, 'vector2Variable', V2(a, 'vector2Value')));

  // SetBoolValueAtTime.cs
  def('SetBoolValueAtTime', {
    create(a) {
      a.timer = 0;
    },
    enter(a) {
      a.timer = 0;
      if (a.get('SetOppositeOnStateEntry') === true) put(a, 'BoolVariable', !B(a, 'BoolValue'));
      if (F(a, 'Time') <= 0) {
        put(a, 'BoolVariable', B(a, 'BoolValue'));
        a.finish();
      }
    },
    update(a) {
      if (a.timer >= F(a, 'Time')) {
        put(a, 'BoolVariable', B(a, 'BoolValue'));
        a.finish();
      } else {
        a.timer += a.dt;
      }
    }
  });

  // BoolFlip.cs
  def('BoolFlip', {
    enter(a) {
      put(a, 'boolVariable', !B(a, 'boolVariable'));
      a.finish();
    }
  });

  // ---------------------------------------------------------------- vectors
  // SetVector3XYZ.cs
  perFrame('SetVector3XYZ', a => {
    if (!a.has('vector3Variable')) return;
    let v = V3(a, 'vector3Variable');
    if (!a.none('vector3Value')) v = V3(a, 'vector3Value');
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    if (!a.none('z')) v[2] = F(a, 'z');
    put(a, 'vector3Variable', v);
  });

  // SetVector2XY.cs
  perFrame('SetVector2XY', a => {
    if (!a.has('vector2Variable')) return;
    let v = V2(a, 'vector2Variable');
    if (!a.none('vector2Value')) v = V2(a, 'vector2Value');
    if (!a.none('x')) v[0] = F(a, 'x');
    if (!a.none('y')) v[1] = F(a, 'y');
    put(a, 'vector2Variable', v);
  });

  // GetVector3XYZ.cs
  perFrame('GetVector3XYZ', a => {
    if (!a.has('vector3Variable')) return;
    const v = V3(a, 'vector3Variable');
    if (a.has('storeX')) put(a, 'storeX', v[0]);
    if (a.has('storeY')) put(a, 'storeY', v[1]);
    if (a.has('storeZ')) put(a, 'storeZ', v[2]);
  });

  // GetVector2XY.cs
  perFrame('GetVector2XY', a => {
    if (!a.has('vector2Variable')) return;
    const v = V2(a, 'vector2Variable');
    if (a.has('storeX')) put(a, 'storeX', v[0]);
    if (a.has('storeY')) put(a, 'storeY', v[1]);
  });

  // Vector3AddXYZ.cs
  perFrame('Vector3AddXYZ', a => {
    const add = [F(a, 'addX'), F(a, 'addY'), F(a, 'addZ')];
    const k = a.get('perSecond') === true ? a.dt : 1;
    const v = V3(a, 'vector3Variable');
    put(a, 'vector3Variable', [v[0] + add[0] * k, v[1] + add[1] * k, v[2] + add[2] * k]);
  });

  // Vector3Add.cs
  perFrame('Vector3Add', a => {
    const add = V3(a, 'addVector');
    const k = a.get('perSecond') === true ? a.dt : 1;
    const v = V3(a, 'vector3Variable');
    put(a, 'vector3Variable', [v[0] + add[0] * k, v[1] + add[1] * k, v[2] + add[2] * k]);
  });

  // Vector2Add.cs
  perFrame('Vector2Add', a => {
    const add = V2(a, 'addVector');
    const k = a.get('perSecond') === true ? a.dt : 1;
    const v = V2(a, 'vector2Variable');
    put(a, 'vector2Variable', [v[0] + add[0] * k, v[1] + add[1] * k]);
  });

  // Vector3Subtract.cs
  perFrame('Vector3Subtract', a => {
    const s = V3(a, 'subtractVector');
    const v = V3(a, 'vector3Variable');
    put(a, 'vector3Variable', [v[0] - s[0], v[1] - s[1], v[2] - s[2]]);
  });

  // Vector3Multiply.cs
  perFrame('Vector3Multiply', a => {
    const m = F(a, 'multiplyBy');
    const v = V3(a, 'vector3Variable');
    put(a, 'vector3Variable', [v[0] * m, v[1] * m, v[2] * m]);
  });

  // Vector3Normalize.cs (Vector3.normalized: zero when magnitude <= 1e-5)
  perFrame('Vector3Normalize', a => {
    const v = V3(a, 'vector3Variable');
    const mag = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    put(a, 'vector3Variable', mag > 1e-5 ? [v[0] / mag, v[1] / mag, v[2] / mag] : [0, 0, 0]);
  });

  // Vector3Lerp.cs (Vector3.Lerp clamps t)
  perFrame('Vector3Lerp', a => {
    const f = V3(a, 'fromVector'), t = V3(a, 'toVector');
    const k = M.clamp01(F(a, 'amount'));
    put(a, 'storeResult', [f[0] + (t[0] - f[0]) * k, f[1] + (t[1] - f[1]) * k, f[2] + (t[2] - f[2]) * k]);
  });

  // ConvertNormalToAngle.cs (RigidBody2dActionBase adds no hooks)
  perFrame('ConvertNormalToAngle', a => {
    const n = V3(a, 'contactNormal');
    let angle = Math.atan2(n[0], -n[1]) * 180 / PI - 90;
    if (angle < 0) angle += 360;
    put(a, 'storeAngle', angle);
  });

  // ---------------------------------------------------------------- float math
  // FloatAdd.cs
  perFrame('FloatAdd', a => {
    const add = F(a, 'add');
    put(a, 'floatVariable', F(a, 'floatVariable') + (a.get('perSecond') === true ? add * a.dt : add));
  });

  // FloatAddV2.cs: OnPreprocess always requests FixedUpdate; Awake does too when fixedUpdate.
  function floatAddV2(a) {
    if (a.none('activeBool') || B(a, 'activeBool')) {
      const add = F(a, 'add');
      put(a, 'floatVariable', F(a, 'floatVariable') + (a.get('perSecond') === true ? add * a.dt : add));
    }
  }
  def('FloatAddV2', {
    awake(a) {
      if (a.get('fixedUpdate') === true) a.fsm.handleFixedUpdate = true;
    },
    preprocess(a) {
      a.fsm.handleFixedUpdate = true;
    },
    enter(a) {
      floatAddV2(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (a.get('fixedUpdate') !== true) floatAddV2(a);
    },
    fixedUpdate(a) {
      if (a.get('fixedUpdate') === true) floatAddV2(a);
    }
  });

  // FloatAddRandom.cs
  def('FloatAddRandom', {
    enter(a) {
      put(a, 'floatVariable', F(a, 'floatVariable') + a.rt.range(F(a, 'addMin'), F(a, 'addMax')));
      a.finish();
    }
  });

  // FloatSubtract.cs
  perFrame('FloatSubtract', a => {
    const sub = F(a, 'subtract');
    put(a, 'floatVariable', F(a, 'floatVariable') - (a.get('perSecond') === true ? sub * a.dt : sub));
  });

  // FloatClamp.cs (Mathf.Clamp)
  perFrame('FloatClamp', a => put(a, 'floatVariable', M.clamp(F(a, 'floatVariable'), F(a, 'minValue'), F(a, 'maxValue'))));
  // FloatDivide.cs
  perFrame('FloatDivide', a => put(a, 'floatVariable', F(a, 'floatVariable') / F(a, 'divideBy')));
  // FloatMultiply.cs
  perFrame('FloatMultiply', a => put(a, 'floatVariable', F(a, 'floatVariable') * F(a, 'multiplyBy')));
  // FloatAbs.cs
  perFrame('FloatAbs', a => put(a, 'floatVariable', Math.abs(F(a, 'floatVariable'))));

  // FloatMultiplyV2.cs: OnPreprocess requests FixedUpdate; OnEnter multiplies once regardless of fixedUpdate.
  function floatMultiplyV2(a) {
    put(a, 'floatVariable', F(a, 'floatVariable') * F(a, 'multiplyBy'));
  }
  def('FloatMultiplyV2', {
    preprocess(a) {
      a.fsm.handleFixedUpdate = true;
    },
    enter(a) {
      floatMultiplyV2(a);
      if (!everyFrame(a)) a.finish();
    },
    update(a) {
      if (a.get('fixedUpdate') !== true) floatMultiplyV2(a);
    },
    fixedUpdate(a) {
      if (a.get('fixedUpdate') === true) floatMultiplyV2(a);
    }
  });

  // FloatOperator.cs (Operation: Add, Subtract, Multiply, Divide, Min, Max, Modulus)
  perFrame('FloatOperator', a => {
    const x = F(a, 'float1'), y = F(a, 'float2');
    switch (field(a, 'operation', 0)) {
      case 0: put(a, 'storeResult', x + y); break;
      case 1: put(a, 'storeResult', x - y); break;
      case 2: put(a, 'storeResult', x * y); break;
      case 3: put(a, 'storeResult', x / y); break;
      case 4: put(a, 'storeResult', x < y ? x : y); break; // Mathf.Min
      case 5: put(a, 'storeResult', x > y ? x : y); break; // Mathf.Max
      case 6: put(a, 'storeResult', x % y); break;
    }
  });

  // FloatInterpolate.cs (InterpolationType: Linear, EaseInOut)
  def('FloatInterpolate', {
    create(a) {
      a.startTime = 0;
      a.currentTime = 0;
    },
    enter(a) {
      a.startTime = a.rt.time.realtimeSinceStartup;
      a.currentTime = 0;
      if (!a.has('storeResult')) a.finish();
      else put(a, 'storeResult', F(a, 'fromFloat'));
    },
    update(a) {
      if (a.get('realTime') === true) a.currentTime = a.rt.time.realtimeSinceStartup - a.startTime;
      else a.currentTime += a.dt;
      const t = a.currentTime / F(a, 'time');
      const from = F(a, 'fromFloat'), to = F(a, 'toFloat');
      switch (field(a, 'mode', 0)) {
        case 0:
          put(a, 'storeResult', M.lerp(from, to, t));
          break;
        case 1: { // Mathf.SmoothStep
          let k = M.clamp01(t);
          k = -2 * k * k * k + 3 * k * k;
          put(a, 'storeResult', to * k + from * (1 - k));
          break;
        }
      }
      if (t >= 1) {
        a.event(a.get('finishEvent'));
        a.finish();
      }
    }
  });

  // ClampAngle.cs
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
  perFrame('ClampAngle', a => {
    let v = clampAngle(F(a, 'angleVariable'), F(a, 'minValue'), F(a, 'maxValue'));
    if (v >= 360) v -= 360;
    if (v < 0) v += 360;
    put(a, 'angleVariable', v);
  });

  // ---------------------------------------------------------------- int math
  // IntAdd.cs
  perFrame('IntAdd', a => put(a, 'intVariable', (F(a, 'intVariable') + F(a, 'add')) | 0));
  // IntClamp.cs (Mathf.Clamp(int, int, int))
  perFrame('IntClamp', a => put(a, 'intVariable', M.clamp(F(a, 'intVariable'), F(a, 'minValue'), F(a, 'maxValue'))));

  // IntOperator.cs (Operation: Add, Subtract, Multiply, Divide, Min, Max)
  perFrame('IntOperator', a => {
    const x = F(a, 'integer1') | 0, y = F(a, 'integer2') | 0;
    switch (field(a, 'operation', 0)) {
      case 0: put(a, 'storeResult', (x + y) | 0); break;
      case 1: put(a, 'storeResult', (x - y) | 0); break;
      case 2: put(a, 'storeResult', Math.imul(x, y)); break;
      case 3:
        // DEVIATION: C# throws DivideByZeroException (OnEnter aborts before Finish); logged, result unchanged.
        if (y === 0) a.rt._error(`${a}: IntOperator divide by zero`);
        else put(a, 'storeResult', (x / y) | 0);
        break;
      case 4: put(a, 'storeResult', x < y ? x : y); break;
      case 5: put(a, 'storeResult', x > y ? x : y); break;
    }
  });

  // MultiplyIntByFloat.cs ((int) truncates)
  perFrame('MultiplyIntByFloat', a => {
    const p = F(a, 'integer') * F(a, 'multiplyFloat');
    put(a, 'storeResult', Math.trunc(a.get('forceRoundUp') === true ? Math.ceil(p) : p) | 0);
  });

  // ---------------------------------------------------------------- random
  // RandomBool.cs
  def('RandomBool', {
    enter(a) {
      put(a, 'storeResult', a.rt.rangeInt(0, 100) < 50);
      a.finish();
    }
  });

  // RandomFloat.cs
  def('RandomFloat', {
    enter(a) {
      put(a, 'storeResult', a.rt.range(F(a, 'min'), F(a, 'max')));
      a.finish();
    }
  });

  // RandomInt.cs (noRepeat only without inclusiveMax and with a range wider than 1)
  def('RandomInt', {
    create(a) {
      a.randomIndex = 0;
      a.lastIndex = -1;
    },
    enter(a) {
      const min = F(a, 'min'), max = F(a, 'max');
      const inclusiveMax = a.get('inclusiveMax') === true;
      const pick = () => (inclusiveMax ? a.rt.rangeInt(min, max + 1) : a.rt.rangeInt(min, max));
      if (B(a, 'noRepeat') && max !== min && !inclusiveMax && Math.abs(max - min) > 1) {
        do a.randomIndex = pick();
        while (a.randomIndex === a.lastIndex);
        a.lastIndex = a.randomIndex;
        put(a, 'storeResult', a.randomIndex);
      } else {
        a.randomIndex = pick();
        put(a, 'storeResult', a.randomIndex);
      }
      a.finish();
    }
  });

  // SelectRandom*.cs: `if (list != null && list.Length != 0 && store != null)`, weighted index, -1 = no write.
  function selectRandom(type, listField, storeField, read) {
    def(type, {
      enter(a) {
        const list = val(a, listField);
        if (Array.isArray(list) && list.length !== 0 && a.has(storeField)) {
          const i = randomWeightedIndex(a.rt, val(a, 'weights') || []);
          if (i !== -1 && i < list.length) put(a, storeField, read(list[i]));
        }
        a.finish();
      }
    });
  }
  const strOf = v => (v === null || v === undefined ? '' : String(v));
  const vecOf = n => v => (Array.isArray(v) ? v.slice(0, n) : new Array(n).fill(0));
  selectRandom('SelectRandomString', 'strings', 'storeString', strOf);
  selectRandom('SelectRandomGameObject', 'gameObjects', 'storeGameObject', v => v || null);
  selectRandom('SelectRandomFloat', 'floats', 'storeFloat', num);
  selectRandom('SelectRandomInt', 'ints', 'storeInt', num);
  selectRandom('SelectRandomVector3', 'vector3Array', 'storeVector3', vecOf(3));
  selectRandom('SelectRandomColor', 'colors', 'storeColor', vecOf(4));

  // SelectRandomGameObjectV2.cs
  def('SelectRandomGameObjectV2', {
    enter(a) {
      const list = val(a, 'gameObjects');
      if (Array.isArray(list) && list.length !== 0 && a.has('storeGameObject')) {
        const weights = val(a, 'weights') || [];
        let i = randomWeightedIndex(a.rt, weights);
        if (i !== -1) {
          let go = list[i] || null;
          const disallowed = a.none('disallowedGameObject') ? null : val(a, 'disallowedGameObject');
          if (alive(disallowed)) {
            // DEVIATION: the C# loop never increments its `num < 100` counter (it spins forever when only the
            // disallowed object can be picked); capped at 100 re-rolls as the counter intends.
            let n = 0;
            while (go === disallowed && n < 100) {
              i = randomWeightedIndex(a.rt, weights);
              go = list[i] || null;
              n++;
            }
          }
          put(a, 'storeGameObject', go);
        }
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- conversions
  // ConvertBoolToFloat.cs
  perFrame('ConvertBoolToFloat', a => {
    if (B(a, 'boolVariable') && !a.none('trueValue')) put(a, 'floatVariable', F(a, 'trueValue'));
    if (!B(a, 'boolVariable') && !a.none('falseValue')) put(a, 'floatVariable', F(a, 'falseValue'));
  });
  // ConvertBoolToInt.cs
  perFrame('ConvertBoolToInt', a => put(a, 'intVariable', B(a, 'boolVariable') ? F(a, 'trueValue') : F(a, 'falseValue')));
  // ConvertBoolToString.cs
  perFrame('ConvertBoolToString', a => put(a, 'stringVariable', B(a, 'boolVariable') ? S(a, 'trueString') : S(a, 'falseString')));

  // ConvertFloatToInt.cs (FloatRounding: RoundDown, RoundUp, Nearest; RoundToInt is banker's)
  perFrame('ConvertFloatToInt', a => {
    const f = F(a, 'floatVariable');
    switch (field(a, 'rounding', 2)) {
      case 2: put(a, 'intVariable', M.roundToInt(f) | 0); break;
      case 0: put(a, 'intVariable', Math.floor(f) | 0); break;
      case 1: put(a, 'intVariable', Math.ceil(f) | 0); break;
    }
  });

  // ConvertIntToFloat.cs
  perFrame('ConvertIntToFloat', a => put(a, 'floatVariable', F(a, 'intVariable')));
  // ConvertIntToString.cs
  perFrame('ConvertIntToString', a => put(a, 'stringVariable', toStringFormat(a, F(a, 'intVariable'), true)));
  // ConvertFloatToString.cs
  perFrame('ConvertFloatToString', a => put(a, 'stringVariable', toStringFormat(a, F(a, 'floatVariable'), false)));

  // ---------------------------------------------------------------- strings
  // BuildString.cs (both the StringBuilder and the concatenation path give the same string)
  perFrame('BuildString', a => {
    if (!a.has('storeResult')) return;
    const parts = (val(a, 'stringParts') || []).map(strOf);
    if (parts.length === 0) {
      // C#: stringParts[^1] throws IndexOutOfRangeException.
      a.rt._error(`${a}: BuildString with no string parts`);
      return;
    }
    const sep = S(a, 'separator');
    const flag = sep !== '';
    let out = '';
    for (let i = 0; i < parts.length - 1; i++) {
      out += parts[i];
      if (flag) out += sep;
    }
    out += parts[parts.length - 1];
    if (flag && B(a, 'addToEnd')) out += sep;
    put(a, 'storeResult', out);
  });

  // StringJoin.cs: string.Join(separator, stringArray.stringValues) (the serialised copy, see arrSource).
  def('StringJoin', {
    enter(a) {
      if (!a.none('stringArray') && !a.none('storeResult')) {
        const arr = arrayOf(a, 'stringArray');
        if (arr.elementType !== 'String') {
          // DEVIATION: stringValues is null for non-String arrays and C# throws ArgumentNullException; logged.
          a.rt._error(`${a}: StringJoin on a ${arr.elementType} array`);
        } else {
          put(a, 'storeResult', arrSource(arr).map(strOf).join(S(a, 'separator')));
        }
      }
      a.finish();
    }
  });

  // GetStringLength.cs
  perFrame('GetStringLength', a => {
    if (a.has('stringVariable') && a.has('storeResult')) put(a, 'storeResult', S(a, 'stringVariable').length);
  });

  // ---------------------------------------------------------------- arrays
  // ArrayLength.cs
  perFrame('ArrayLength', a => put(a, 'length', arrayOf(a, 'array').values.length));

  // ArrayGet.cs
  perFrame('ArrayGet', a => {
    if (a.none('array') || a.none('storeValue')) return;
    const vals = arrayOf(a, 'array').values;
    const i = F(a, 'index');
    if (i >= 0 && i < vals.length) varSet(a, 'storeValue', vals[i]);
    else a.event(a.get('indexOutOfRange'));
  });

  // ArraySet.cs
  perFrame('ArraySet', a => {
    if (a.none('array')) return;
    const arr = arrayOf(a, 'array');
    const i = F(a, 'index');
    if (i >= 0 && i < arr.values.length) arrSet(arr, i, varGet(a, 'value'));
    else a.event(a.get('indexOutOfRange'));
  });

  // ArrayAdd.cs: Resize(Length + 1) (SaveChanges), then Set.
  def('ArrayAdd', {
    enter(a) {
      const arr = arrayOf(a, 'array');
      arrResize(arr, arr.values.length + 1);
      arrSet(arr, arr.values.length - 1, varGet(a, 'value'));
      a.finish();
    }
  });

  // ArrayClear.cs: Reset, Resize(length) (element defaults), then every element = resetValue unless None.
  def('ArrayClear', {
    enter(a) {
      const arr = arrayOf(a, 'array');
      const length = arr.values.length;
      arrReset(arr);
      arrResize(arr, length);
      if (!a.none('resetValue')) {
        const v = varGet(a, 'resetValue');
        for (let i = 0; i < length; i++) arrSet(arr, i, v);
      }
      a.finish();
    }
  });

  // ArrayContains.cs: Array.IndexOf (object.Equals) unless the value is null / a destroyed object, then the first
  // null / destroyed element.
  const VALUE_TYPES = new Set(['Float', 'Int', 'Bool', 'Enum', 'Vector2', 'Vector3', 'Color', 'Rect', 'Quaternion', 'String']);
  function isNullLike(v) {
    return v === null || v === undefined || (typeof v === 'object' && v.destroyed === true);
  }
  function equalsBoxed(x, v) {
    if (Array.isArray(x) && Array.isArray(v)) return x.length === v.length && x.every((c, i) => c === v[i]);
    if (typeof x === 'number' && typeof v === 'number' && Number.isNaN(x) && Number.isNaN(v)) return true;
    return x === v;
  }
  def('ArrayContains', {
    enter(a) {
      const arr = arrayOf(a, 'array');
      const v = varGet(a, 'value');
      let index = -1;
      if (!isNullLike(v)) {
        // boxed value types of different types are never Equal (e.g. an Int FsmVar against a Float array)
        const t = varType(a, 'value');
        const comparable = t === arr.elementType || !(VALUE_TYPES.has(t) || VALUE_TYPES.has(arr.elementType));
        if (comparable) index = arr.values.findIndex(x => equalsBoxed(x, v));
      } else {
        index = arr.values.findIndex(isNullLike);
      }
      const found = index !== -1;
      put(a, 'isContained', found);
      put(a, 'index', index);
      a.event(a.get(found ? 'isContainedEvent' : 'isNotContainedEvent'));
      a.finish();
    }
  });

  // ArrayGetRandom.cs
  perFrame('ArrayGetRandom', a => {
    if (a.none('storeValue')) return;
    const vals = arrayOf(a, 'array').values;
    if (!B(a, 'noRepeat') || vals.length === 1) {
      a.randomIndex = a.rt.rangeInt(0, vals.length);
    } else {
      do a.randomIndex = a.rt.rangeInt(0, vals.length);
      while (a.randomIndex === a.lastIndex);
      a.lastIndex = a.randomIndex;
    }
    put(a, 'index', a.randomIndex);
    // C#: array.Get(0) on an empty array throws IndexOutOfRangeException; here the FsmVar gets its type default.
    varSet(a, 'storeValue', vals[a.randomIndex]);
  }, {
    create(a) {
      a.randomIndex = 0;
      a.lastIndex = -1;
    }
  });

  // ArrayShuffle.cs: Fisher-Yates over [startIndex, startIndex + shufflingRange]; Values replaced (no SaveChanges).
  def('ArrayShuffle', {
    enter(a) {
      const arr = arrayOf(a, 'array');
      const list = arr.values.slice();
      let lo = 0, hi = list.length - 1;
      const start = F(a, 'startIndex'), range = F(a, 'shufflingRange');
      if (start > 0) lo = Math.min(start, hi);
      if (range > 0) hi = Math.min(list.length - 1, lo + range);
      for (let i = hi; i > lo; i--) {
        const j = a.rt.rangeInt(lo, i + 1);
        const t = list[i];
        list[i] = list[j];
        list[j] = t;
      }
      arrDiverge(arr);
      arr.values = list;
      a.finish();
    }
  });

  // ArrayGetNext.cs: nextItemIndex persists across visits (C# field, starts at 0).
  def('ArrayGetNext', {
    create(a) {
      a.nextItemIndex = 0;
    },
    enter(a) {
      const start = F(a, 'startIndex');
      if (a.nextItemIndex === 0 && start > 0) a.nextItemIndex = start;
      if (B(a, 'resetFlag')) {
        a.nextItemIndex = start;
        put(a, 'resetFlag', false);
      }
      const vals = arrayOf(a, 'array').values;
      const end = F(a, 'endIndex');
      if (a.nextItemIndex >= vals.length) {
        a.nextItemIndex = 0;
        put(a, 'currentIndex', vals.length - 1);
        a.event(a.get('finishedEvent'));
      } else {
        varSet(a, 'result', vals[a.nextItemIndex]);
        if (a.nextItemIndex >= vals.length) {
          a.nextItemIndex = 0;
          put(a, 'currentIndex', vals.length - 1);
          a.event(a.get('finishedEvent'));
        } else if (end > 0 && a.nextItemIndex >= end) {
          a.nextItemIndex = 0;
          put(a, 'currentIndex', end);
          a.event(a.get('finishedEvent'));
        } else {
          a.nextItemIndex++;
          put(a, 'currentIndex', a.nextItemIndex - 1);
          a.event(a.get('loopEvent'));
        }
      }
      a.finish();
    }
  });

  // ---------------------------------------------------------------- Karmelita additions
  // RandomFloatEither.cs ((float)Random.Range(0, 100) < 50f)
  def('RandomFloatEither', {
    enter(a) {
      put(a, 'storeResult', a.rt.rangeInt(0, 100) < 50 ? F(a, 'value1') : F(a, 'value2'));
      a.finish();
    }
  });

  // RandomlyFlipFloat.cs (Random.value >= 0.5)
  def('RandomlyFlipFloat', {
    enter(a) {
      if (a.rt.random() >= 0.5) put(a, 'storeResult', F(a, 'storeResult') * -1);
      a.finish();
    }
  });

  // ReflectAngle.cs
  def('ReflectAngle', {
    enter(a) {
      let n = F(a, 'angle');
      if (a.get('reflectHorizontally') === true) n = 180 - n;
      if (a.get('reflectVertically') === true) n = -n;
      while (n > 360) n -= 360;
      while (n < -360) n += 360;
      if (a.get('disallowNegative') === true) while (n < 0) n += 360;
      put(a, 'storeResult', n);
      a.finish();
    }
  });

  // FloatSignToBool.cs (field `EveryFrame`; Mathf.Sign(0) = 1 -> true)
  def('FloatSignToBool', {
    enter(a) {
      put(a, 'StoreIsPositive', M.sign(F(a, 'Value')) > 0);
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update(a) {
      put(a, 'StoreIsPositive', M.sign(F(a, 'Value')) > 0);
    }
  });

  // BoolFlipEveryFrame.cs
  perFrame('BoolFlipEveryFrame', a => put(a, 'boolVariable', !B(a, 'boolVariable')));

  // DistanceBetweenPoints.cs. The no-ignore branch converts point2 through a Vector2 (`Vector2 vector = new
  // Vector3(…)`), so its z is dropped (0) in the Vector3.Distance.
  perFrame('DistanceBetweenPoints', a => {
    if (!a.has('distanceResult')) return;
    const p1 = V3(a, 'point1'), p2 = V3(a, 'point2');
    const ix = a.get('ignoreX') === true, iy = a.get('ignoreY') === true, iz = a.get('ignoreZ') === true;
    let d;
    if (ix) {
      if (iy) d = Math.abs(p1[2] - p2[2]);
      else if (iz) d = Math.abs(p1[1] - p2[1]);
      else d = Math.hypot(p1[1] - p2[1], p1[2] - p2[2]);
    } else if (iy) {
      if (iz) d = Math.abs(p1[0] - p2[0]);
      else d = Math.hypot(p1[0] - p2[0], p1[2] - p2[2]);
    } else if (iz) {
      d = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
    } else {
      d = Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2]);
    }
    put(a, 'distanceResult', d);
  });

  // RandomFloatV2.cs: OnPreprocess requests FixedUpdate; re-rolls in OnFixedUpdate only (no OnUpdate).
  def('RandomFloatV2', {
    preprocess(a) {
      a.fsm.handleFixedUpdate = true;
    },
    enter(a) {
      put(a, 'storeResult', a.rt.range(F(a, 'min'), F(a, 'max')));
      if (!everyFrame(a)) a.finish();
    },
    fixedUpdate(a) {
      put(a, 'storeResult', a.rt.range(F(a, 'min'), F(a, 'max')));
    }
  });

  // SetFloatValueV2.cs
  perFrame('SetFloatValueV2', a => {
    if (a.none('activeBool') || B(a, 'activeBool')) put(a, 'floatVariable', F(a, 'floatValue'));
  });

  // Vector2Subtract.cs
  perFrame('Vector2Subtract', a => {
    const s = V2(a, 'subtractVector');
    const v = V2(a, 'vector2Variable');
    put(a, 'vector2Variable', [v[0] - s[0], v[1] - s[1]]);
  });

  // TimeLimitSet.cs (Time.time + timeDelay)
  def('TimeLimitSet', {
    enter(a) {
      put(a, 'storeValue', a.rt.time.time + F(a, 'timeDelay'));
      a.finish();
    }
  });

  // TimeLimitCheck.cs (field `EveryFrame`)
  function timeLimitCheck(a) {
    a.event(a.get(a.rt.time.time >= F(a, 'storedValue') ? 'aboveEvent' : 'belowEvent'));
  }
  def('TimeLimitCheck', {
    enter(a) {
      timeLimitCheck(a);
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update: timeLimitCheck
  });

  // ---------------------------------------------------------------- game-meta and gate stand-ins
  // Pure meta (save system, achievements, journal, map, scene loading, vibration, tool HUD, interaction prompts):
  // the effect is outside the fight, so the action is a no-op logged once per runtime that finishes exactly when
  // the C# OnEnter does (all of these call Finish() unconditionally in OnEnter). Actions whose events / finish gate
  // the FSM get stand-ins that send the same events with the same timing (reasons inline).
  const metaLogged = new WeakMap();
  function metaNote(a, reason) {
    let set = metaLogged.get(a.rt);
    if (!set) metaLogged.set(a.rt, (set = new Set()));
    if (set.has(a.type)) return;
    set.add(a.type);
    a.rt.warn(`[3a/fsm-2d] game-meta no-op ${a.type}: ${reason}`);
  }

  function meta(type, reason) {
    def(type, {
      enter(a) {
        metaNote(a, reason);
        a.finish();
      }
    });
  }

  // QueueSaveGameV2.cs / SaveGame.cs / SaveGameV2.cs
  meta('QueueSaveGameV2', 'GameManager save queue');
  meta('SaveGame', 'GameManager.SaveGame');
  meta('SaveGameV2', 'GameManager save (auto save)');
  // QueueAutoSave.cs
  meta('QueueAutoSave', 'GameManager auto save queue');
  // AddScenesVisited.cs / AddScenesMapped.cs (PlayerData scene sets, map update; Finish on every path)
  meta('AddScenesVisited', 'PlayerData.scenesVisited / map update');
  meta('AddScenesMapped', 'PlayerData.scenesMapped / map update');
  // SetDeathRespawnMarker.cs (GetComponentFsmStateAction<RespawnMarker>, AutoFinish)
  meta('SetDeathRespawnMarker', 'HeroController.SetBenchRespawn');
  // AwardAchievementProgress.cs / AwardQueuedAchievements.cs / QueueAchievement.cs
  meta('AwardAchievementProgress', 'achievements');
  meta('AwardQueuedAchievements', 'achievements');
  meta('QueueAchievement', 'achievements');
  // CollectableItemCollect.cs (CollectableItemAction: Finish after DoAction)
  meta('CollectableItemCollect', 'inventory collectable');
  // RecordJournalKill.cs
  meta('RecordJournalKill', 'hunter journal');
  // AutoEquipTool.cs
  meta('AutoEquipTool', 'tool equip');
  // VibrationPlayerPlay.cs (Finish on every path)
  meta('VibrationPlayerPlay', 'controller vibration');
  // StartPreloadingScene.cs
  meta('StartPreloadingScene', 'scene preloading');
  // BeginSceneTransition.cs (Finish after starting the transition)
  meta('BeginSceneTransition', 'scene transition');
  // ToolsCutsceneControl.cs
  meta('ToolsCutsceneControl', 'ToolItemManager cutscene flag');
  // ActivateInteractible.cs (InteractableBase Activate / Deactivate: interaction prompt; Finish on every path)
  meta('ActivateInteractible', 'interaction prompt');
  // SetStaticVariable.cs (StaticVariableList: cross-scene values; Finish on every path)
  meta('SetStaticVariable', 'StaticVariableList');

  // SetStaticVariableV2.cs: gate stand-in. The value write is meta, but the action stays active (blocks FINISHED)
  // when variableName and setValue are set and everyFrame is true, as in C#.
  def('SetStaticVariableV2', {
    enter(a) {
      metaNote(a, 'StaticVariableList');
      const set = !a.none('variableName') && !a.none('setValue');
      if (!set || !B(a, 'everyFrame')) a.finish();
    }
  });

  // SetDeathRespawn.cs: gate stand-in. C# finishes only when `gameManager.Value != null`; in the game that variable
  // holds the _GameManager object, which the export does not carry, so the stand-in finishes as the game does.
  def('SetDeathRespawn', {
    enter(a) {
      metaNote(a, 'GameManager.SetDeathRespawnSimple');
      a.finish();
    }
  });

  // CheckBackerCreditsSetting.cs (FSMUtility.CheckFsmStateAction): gate stand-in. IsTrue =
  // gameSettings.backerCredits != 0, read from `rt.gameSettings` (absent -> GameSettings default 0 -> false);
  // storeValue, then trueEvent / falseEvent, then Finish.
  def('CheckBackerCreditsSetting', {
    enter(a) {
      const gs = a.rt.gameSettings || {};
      const isTrue = num(gs.backerCredits) !== 0;
      put(a, 'storeValue', isTrue);
      a.event(a.get(isTrue ? 'trueEvent' : 'falseEvent'));
      a.finish();
    }
  });

  // PlayVibrationV4.cs: gate stand-in. Finish at once when loop or !waitUntilFinished; otherwise C# finishes on the
  // first OnUpdate that sees the emission playing (it is playing right after PlayEmission) and never when no
  // emission was created. Modelled with vibration on and a mixer present (the game's default setup)
  // [INFERENCE], so the waiting case finishes on the first update.
  def('PlayVibrationV4', {
    enter(a) {
      metaNote(a, 'controller vibration');
      a.emissionPlaying = true;
      if (B(a, 'loop') || !B(a, 'waitUntilFinished')) a.finish();
    },
    update(a) {
      if (a.emissionPlaying) a.finish();
    },
    exit(a) {
      if (B(a, 'stopOnStateExit')) a.emissionPlaying = false;
    }
  });

  // WaitForFinishedEnteringScene.cs / WaitForSceneAudioSnapshotsApplied.cs: gate stand-ins. C# waits for the
  // GameManager / CustomSceneManager callback only while the scene is still being entered; a fight module runs
  // after the scene has been entered and its audio snapshots applied, so both send their event and Finish in
  // OnEnter, the C# path for an entered scene.
  def('WaitForFinishedEnteringScene', {
    enter(a) {
      a.event(a.get('sendEvent'));
      a.finish();
    }
  });
  def('WaitForSceneAudioSnapshotsApplied', {
    enter(a) {
      a.event(a.get('SendEvent'));
      a.finish();
    }
  });

  // CogEnergyTimelineSetEnergy.cs: gate stand-in. Finishes when the target or its CogEnergyTimeline is missing or
  // EveryFrame is false; otherwise stays active (blocks FINISHED) as in C#. SetEnergy (cog machinery visuals) is
  // forwarded to the component's `SetEnergy` method when a component def provides one.
  function cogSetEnergy(a) {
    const c = a.timeline;
    const fn = c && c.def && c.def.methods && c.def.methods.SetEnergy;
    if (fn) fn(c, { energy: F(a, 'Energy'), animate: B(a, 'Animate') });
  }
  def('CogEnergyTimelineSetEnergy', {
    enter(a) {
      const go = a.owner('Target');
      if (!alive(go)) {
        a.finish();
        return;
      }
      a.timeline = go.getComponent('CogEnergyTimeline');
      if (!a.timeline) {
        a.finish();
        return;
      }
      cogSetEnergy(a);
      if (a.get('EveryFrame') !== true) a.finish();
    },
    update: cogSetEnergy
  });

  // ---- quests (QuestPlaymakerActions/*.cs, QuestFsmAction base). Quest state is PlayerData.QuestCompletionData,
  // read from `rt.playerData.QuestCompletionData[questName]` = { IsAccepted, IsCompleted, WasEverCompleted,
  // HasBeenSeen } (absent -> default struct: all false). FullQuestBase.CanComplete (targets vs counters) reads
  // `rt.playerData.questCanComplete[questName]` (absent -> false). Every quest is taken as in the master list.
  function questName(q) {
    if (!q) return null;
    return q.name !== undefined ? q.name : (q.key !== undefined ? q.key : null);
  }

  function questData(rt, name) {
    const pd = rt.playerData;
    const all = pd.QuestCompletionData || (pd.QuestCompletionData = {});
    return all[name] || { IsAccepted: false, IsCompleted: false, WasEverCompleted: false, HasBeenSeen: false };
  }

  // QuestFsmAction.OnEnter: DoQuestAction when the Quest object is set; Finish unless CustomFinish.
  function questAction(type, customFinish, doQuest) {
    def(type, {
      enter(a) {
        if (!a.none('Quest')) {
          const name = questName(val(a, 'Quest'));
          if (name !== null) doQuest(a, name);
          else a.rt._error(`${a}: Quest object is null!`);
        }
        if (!customFinish(a)) a.finish();
      }
    });
  }

  // FullQuestBase.BeginQuest(afterPrompt, showPrompt). DEVIATION: the quest-accepted prompt sequence (UI, timed by
  // its animation) is not shown; afterPrompt runs at once. Previous-step / markCompleted silent completion skipped.
  function beginQuest(a, name, afterPrompt) {
    const d = Object.assign({}, questData(a.rt, name));
    d.IsAccepted = true;
    if (d.IsCompleted && !d.WasEverCompleted) d.WasEverCompleted = true;
    d.IsCompleted = false;
    d.HasBeenSeen = false;
    a.rt.playerData.QuestCompletionData[name] = d;
    if (afterPrompt) afterPrompt();
  }

  // CheckQuestState.cs: accepted -> (CompletedEvent if completed) then TrackedEvent; else NotTrackedEvent.
  questAction('CheckQuestState', () => false, (a, name) => {
    const d = questData(a.rt, name);
    if (d.IsAccepted) {
      if (d.IsCompleted) a.event(a.get('CompletedEvent'));
      a.event(a.get('TrackedEvent'));
    } else {
      a.event(a.get('NotTrackedEvent'));
    }
  });

  // CanEndQuest.cs
  questAction('CanEndQuest', () => false, (a, name) => {
    const can = !!(a.rt.playerData.questCanComplete && a.rt.playerData.questCanComplete[name]);
    put(a, 'StoreValue', can);
    a.event(a.get(can ? 'CanEndEvent' : 'CannotEndEvent'));
  });

  // BeginQuest.cs: CustomFinish -> finishes only through the prompt callback (never for a null quest).
  questAction('BeginQuest', () => true, (a, name) => beginQuest(a, name, () => a.finish()));

  // BeginQuestV2.cs: CustomFinish = ShowPrompt.
  questAction('BeginQuestV2', a => B(a, 'ShowPrompt'), (a, name) => {
    if (B(a, 'ShowPrompt')) beginQuest(a, name, () => a.finish());
    else beginQuest(a, name, null);
  });

  // SavedItemCanGetMore.cs (CheckFsmStateAction): SavedItem.CanGetMore() is per item type; read from
  // `rt.playerData.savedItemCanGetMore[itemName]` (absent -> true); a null item -> false.
  def('SavedItemCanGetMore', {
    enter(a) {
      const item = val(a, 'Item');
      let isTrue = false;
      if (item) {
        const name = questName(item);
        const table = a.rt.playerData.savedItemCanGetMore;
        isTrue = !(table && name !== null && table[name] === false);
      }
      put(a, 'storeValue', isTrue);
      a.event(a.get(isTrue ? 'trueEvent' : 'falseEvent'));
      a.finish();
    }
  });

  // ---- dialogue (RunDialogueBase.cs / PlayMakerNPC.cs). The NPC's IsRunningDialogue lives on its PlayMakerNPC
  // component as `c.isRunningDialogue`.
  // RunDialogue.cs / RunDialogueV3.cs / RunDialogueV4.cs: gate stand-ins. RunDialogueBase is a GetComponentFsmStateAction<PlayMakerNPC>
  // (AutoFinish: Finish in OnEnter); the FSM then waits for the NPC's LINE_END + CONVO_END (OnDialogueBoxEnded,
  // sent to CustomEventTarget = this FSM). DEVIATION: no dialogue box: the conversation ends on the next update
  // (both events as delayed events of 0 s), per-line events from the text and the NPC's pre-interact / interact
  // events are not sent.
  function runDialogue(a) {
    metaNote(a, 'dialogue box (conversation ends next update)');
    const go = a.owner('Target');
    if (alive(go)) {
      const npc = go.getComponent('PlayMakerNPC');
      if (npc) npc.isRunningDialogue = true;
      a.delayedEvent(null, 'LINE_END', 0);
      a.delayedEvent(null, 'CONVO_END', 0);
    }
    a.finish();
  }
  def('RunDialogue', { enter: runDialogue });
  def('RunDialogueV3', { enter: runDialogue });
  def('RunDialogueV4', { enter: runDialogue });

  // EndDialogue.cs: gate stand-in. CloseDialogueBox finishes at once when the NPC is not running a dialogue, else
  // after the box hides. DEVIATION: the box-hide animation is not modelled; running NPCs are closed and the action
  // finishes at once.
  def('EndDialogue', {
    enter(a) {
      const go = a.owner('Target');
      if (alive(go)) {
        const npcs = B(a, 'UseChildren') ? go.getComponentsInChildren('PlayMakerNPC') : [go.getComponent('PlayMakerNPC')].filter(Boolean);
        for (const npc of npcs) if (npc.isRunningDialogue) npc.isRunningDialogue = false;
      }
      a.finish();
    }
  });
})();
