// Lightweight DOM overlay renderer for CoachEngine (ideal for 3D WebGL viewports).
// Accepts customizable UI strings via `labels` so games handle their own localization.

const DEFAULT_OVERLAY_LABELS = {
  captionTag: "MOVE BREAKDOWN",
  badge: "COACH [T]",
  idleTitle: (name) => `Watch ${name}'s telegraph...`,
  idleSlowHint: "Slow-motion active: read the startup animation",
  idleHint: "Waiting for the next move cue",
};

export class CoachOverlay {
  constructor(coach, { container = document.body, labels = {} } = {}) {
    this.coach = coach;
    this.labels = { ...DEFAULT_OVERLAY_LABELS, ...labels };
    this.root = document.createElement("div");
    this.root.className = "coach-root hidden";
    this.root.innerHTML = `
      <div class="coach-caption hidden">
        <div class="coach-cap-tag"></div>
        <div class="coach-cap-name"></div>
        <div class="coach-cap-intro"></div>
      </div>
      <div class="coach-lane">
        <div class="coach-header">
          <span class="coach-badge"></span>
          <span class="coach-title"></span>
          <span class="coach-combo"></span>
        </div>
        <div class="coach-steps"></div>
        <div class="coach-track hidden">
          <div class="coach-zone"></div>
          <div class="coach-sweet"></div>
          <div class="coach-cursor"></div>
        </div>
        <div class="coach-hint"></div>
        <div class="coach-pop"></div>
      </div>
    `;
    this.injectStyle();
    container.appendChild(this.root);

    this.root.querySelector(".coach-cap-tag").textContent = this.labels.captionTag;
    this.root.querySelector(".coach-badge").textContent = this.labels.badge;
    this.elCap = this.root.querySelector(".coach-caption");
    this.elCapName = this.root.querySelector(".coach-cap-name");
    this.elCapIntro = this.root.querySelector(".coach-cap-intro");
    this.elTitle = this.root.querySelector(".coach-title");
    this.elCombo = this.root.querySelector(".coach-combo");
    this.elSteps = this.root.querySelector(".coach-steps");
    this.elTrack = this.root.querySelector(".coach-track");
    this.elZone = this.root.querySelector(".coach-zone");
    this.elSweet = this.root.querySelector(".coach-sweet");
    this.elCursor = this.root.querySelector(".coach-cursor");
    this.elHint = this.root.querySelector(".coach-hint");
    this.elPop = this.root.querySelector(".coach-pop");
  }

  injectStyle() {
    if (document.getElementById("coach-3a-style")) return;
    const style = document.createElement("style");
    style.id = "coach-3a-style";
    style.textContent = `
      .coach-root { position: fixed; inset: 0; pointer-events: none; z-index: 40; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #f4efe3; }
      .coach-root.hidden { display: none; }
      .coach-caption { position: fixed; top: 88px; left: 50%; transform: translateX(-50%); background: rgba(10, 9, 8, 0.78); border: 1px solid rgba(216, 180, 90, 0.55); border-radius: 6px; padding: 10px 20px; text-align: center; max-width: min(560px, 86vw); box-shadow: 0 8px 28px rgba(0,0,0,0.45); backdrop-filter: blur(4px); }
      .coach-caption.hidden { display: none; }
      .coach-cap-tag { font-size: 11px; letter-spacing: 0.16em; color: #d8b45a; margin-bottom: 4px; }
      .coach-cap-name { font-size: 20px; font-weight: 700; color: #ffe39a; }
      .coach-cap-intro { font-size: 13px; color: #e2dac8; margin-top: 4px; line-height: 1.5; }
      .coach-lane { position: fixed; left: 50%; bottom: 132px; transform: translateX(-50%); min-width: min(460px, 88vw); max-width: 92vw; background: rgba(9, 9, 12, 0.78); border: 1px solid rgba(216, 180, 90, 0.45); border-radius: 8px; padding: 10px 16px 12px; backdrop-filter: blur(4px); }
      .coach-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; font-size: 13px; }
      .coach-badge { color: #d8b45a; font-weight: 600; font-size: 12px; }
      .coach-title { font-weight: 700; color: #fff3d1; font-size: 15px; flex: 1; text-align: center; }
      .coach-combo { color: #9fe7ff; font-weight: 700; font-size: 13px; min-width: 72px; text-align: right; }
      .coach-steps { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; min-height: 36px; align-items: center; }
      .coach-step { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.06); font-size: 13px; transition: transform 0.1s; }
      .coach-step.active { border-color: #ffd280; background: rgba(216, 180, 90, 0.2); transform: scale(1.06); }
      .coach-step.done-ok { border-color: #7ee081; color: #b8f0a0; opacity: 0.72; }
      .coach-step.done-miss { border-color: #ff6b6b; color: #ff8e8e; opacity: 0.72; }
      .coach-kbd { display: inline-block; padding: 2px 7px; border-radius: 4px; background: rgba(216, 180, 90, 0.25); border: 1px solid rgba(255, 224, 138, 0.65); color: #ffe59e; font-weight: 700; font-size: 12px; }
      .coach-track { position: relative; height: 10px; background: rgba(255,255,255,0.12); border-radius: 999px; margin-top: 9px; overflow: hidden; }
      .coach-track.hidden { display: none; }
      .coach-zone { position: absolute; top: 0; bottom: 0; background: rgba(159, 231, 255, 0.32); border-radius: 999px; }
      .coach-sweet { position: absolute; top: 0; bottom: 0; width: 8px; transform: translateX(-50%); background: #ffe08a; box-shadow: 0 0 8px #ffe08a; }
      .coach-cursor { position: absolute; top: -2px; bottom: -2px; width: 4px; transform: translateX(-50%); background: #ffffff; box-shadow: 0 0 8px #ffffff; }
      .coach-hint { margin-top: 7px; font-size: 12px; color: #cfc7b4; text-align: center; min-height: 16px; }
      .coach-pop { position: absolute; right: 16px; top: -24px; font-weight: 800; font-size: 18px; letter-spacing: 0.08em; text-shadow: 0 2px 10px rgba(0,0,0,0.8); }
      .coach-pop.PERFECT { color: #ffe08a; }
      .coach-pop.GREAT { color: #9fe7ff; }
      .coach-pop.GOOD { color: #b8f0a0; }
      .coach-pop.MISS, .coach-pop.WRONG { color: #ff6b6b; }
      @media (max-width: 640px), (max-height: 440px) {
        .coach-caption { top: 38px; padding: 5px 10px; max-width: 92vw; }
        .coach-cap-tag { font-size: 9px; margin-bottom: 1px; }
        .coach-cap-name { font-size: 13px; }
        .coach-cap-intro { display: none; }
        .coach-lane { bottom: 6px; padding: 5px 10px 6px; min-width: min(280px, 94vw); max-width: 94vw; }
        .coach-header { margin-bottom: 2px; font-size: 11px; gap: 6px; }
        .coach-title { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .coach-combo { font-size: 10.5px; min-width: 40px; }
        .coach-steps:empty { display: none; min-height: 0; }
        .coach-steps { min-height: 22px; gap: 5px; }
        .coach-step { padding: 2px 7px; font-size: 10.5px; }
        .coach-kbd { padding: 1px 5px; font-size: 10px; }
        .coach-track { height: 6px; margin-top: 4px; }
        .coach-hint { margin-top: 2px; font-size: 10px; min-height: 0; }
        .coach-pop { font-size: 13px; top: -16px; }
      }
    `;
    document.head.appendChild(style);
  }

  render() {
    const s = this.coach.snapshot();
    this.root.classList.toggle("hidden", !s.enabled);
    if (!s.enabled) return;

    if (s.caption) {
      this.elCap.classList.remove("hidden");
      this.elCapName.textContent = s.caption.name;
      this.elCapIntro.textContent = s.caption.intro;
    } else {
      this.elCap.classList.add("hidden");
    }

    this.elCombo.textContent = s.combo > 0 ? `${s.combo} COMBO` : "";

    const lastPop = s.pops[s.pops.length - 1];
    if (lastPop) {
      this.elPop.textContent = lastPop.text;
      this.elPop.className = `coach-pop ${lastPop.kind}`;
    } else {
      this.elPop.textContent = "";
      this.elPop.className = "coach-pop";
    }

    const p = s.prompt;
    if (p) {
      this.elTitle.textContent = p.title;
      this.elHint.textContent = p.hint;
      this.elSteps.innerHTML = p.steps.map((st, idx) => {
        const cls = st.status === "done"
          ? "done-ok"
          : st.status === "missed"
            ? "done-miss"
            : (idx === p.index ? "active" : "");
        const keys = (Array.isArray(st.key) ? st.key : [st.key]).map((k) => this.coach.glyph(k)).join(" / ");
        return `<span class="coach-step ${cls}"><span class="coach-kbd">${keys}</span><span>${st.label || ""}</span></span>`;
      }).join("");

      const active = p.steps[p.index];
      if (active && active.timed) {
        const spanStart = Math.min(p.bornWorld, active.early - 0.6);
        const spanEnd = active.late + 0.12;
        const span = Math.max(0.25, spanEnd - spanStart);
        const pct = (t) => Math.max(0, Math.min(100, ((t - spanStart) / span) * 100));
        this.elTrack.classList.remove("hidden");
        const l = pct(active.early), r = pct(active.late);
        this.elZone.style.left = `${l}%`;
        this.elZone.style.width = `${Math.max(3, r - l)}%`;
        this.elSweet.style.left = `${pct(active.at)}%`;
        this.elCursor.style.left = `${pct(s.now)}%`;
      } else {
        this.elTrack.classList.add("hidden");
      }
      return;
    }

    this.elTrack.classList.add("hidden");
    if (s.finished) {
      this.elTitle.textContent = s.finished.title;
      const good = s.finished.type === "punish" ? (s.finished.hits > 0 || s.finished.dealtDamage > 0) : !s.finished.damaged;
      this.elSteps.innerHTML = s.finished.outcome
        ? `<span class="coach-step ${good ? "done-ok" : "done-miss"}">${s.finished.outcome}</span>`
        : "";
      this.elHint.textContent = "";
    } else {
      this.elTitle.textContent = typeof this.labels.idleTitle === "function"
        ? this.labels.idleTitle(s.targetName)
        : this.labels.idleTitle;
      this.elSteps.innerHTML = "";
      this.elHint.textContent = s.slowScale < 0.99 ? this.labels.idleSlowHint : this.labels.idleHint;
    }
  }

  dispose() {
    this.root.remove();
  }
}
