// Chapter-tabbed Encounter Selection, Search & Sequential Gauntlet UI (`3a/hud`).
// Game-agnostic DOM overlay accepting customizable `labels` for full localization in host games.

const DEFAULT_ROSTER_LABELS = {
  allChapters: (count) => `All Chapters (${count})`,
  summary: ({ total, ready, cleared }) => `${total} Encounters · ${ready} Playable · ${cleared} Cleared`,
  coachOn: "Coach: ON",
  coachOff: "Coach: OFF",
  gauntlet: "Start Gauntlet",
  close: (key) => `Resume [${key}]`,
  filterAll: "All",
  filterReady: "Ready",
  filterCleared: "Cleared",
  searchPlaceholder: "Search encounters…",
  majorRank: "Major Boss",
  minorRank: "Elite",
  bestTime: (sec) => `Best ${sec}s`,
  readyBadge: "Ready",
  pendingBadge: "Pending",
  clearedPrefix: "✓ Cleared · ",
  fightBtn: "Fight",
  pendingBtn: "Pending Assets",
  coachBtn: "Coach Mode",
};

export class EncounterRosterOverlay {
  constructor({
    container = typeof document !== "undefined" ? document.body : null,
    chapters = [],
    encounters = [],
    progress = null,
    title = "Encounter Roster",
    subtitle = "Select an encounter by chapter or launch a sequential gauntlet",
    labels = {},
    toggleKey = "Tab",
    onSelectEncounter = null,
    onStartGauntlet = null,
  } = {}) {
    this.container = container;
    this.chapters = chapters;
    this.encounters = encounters;
    this.progress = progress;
    this.title = title;
    this.subtitle = subtitle;
    this.labels = { ...DEFAULT_ROSTER_LABELS, ...labels };
    this.toggleKey = toggleKey;
    this.onSelectEncounter = onSelectEncounter;
    this.onStartGauntlet = onStartGauntlet;

    this.activeChapter = "all";
    this.filterStatus = "all"; // "all" | "ready" | "cleared"
    this.query = "";
    this.coachDefault = false;
    this.visible = false;
    this.root = null;

    if (typeof document !== "undefined" && this.container) {
      this._mountDom();
    }
  }

  setEncounters(encounters, chapters = this.chapters) {
    this.encounters = encounters;
    this.chapters = chapters;
    this.render();
  }

  _injectStyle() {
    if (document.getElementById("threea-roster-style")) return;
    const st = document.createElement("style");
    st.id = "threea-roster-style";
    st.textContent = `
      .ta-roster-backdrop{position:fixed;inset:0;z-index:90;background:radial-gradient(ellipse at 50% 25%,rgba(24,20,15,.92),rgba(8,7,6,.97));color:#ebe3d1;font-family:system-ui,-apple-system,"Segoe UI",Georgia,serif;display:flex;flex-direction:column;backdrop-filter:blur(8px)}
      .ta-roster-backdrop.hidden{display:none!important}
      .ta-roster-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;padding:20px 32px 14px;border-bottom:1px solid rgba(198,164,98,.28)}
      .ta-roster-title{font-size:26px;letter-spacing:.12em;color:#f3dfb2;margin:0}
      .ta-roster-sub{font-size:13px;color:#a99f8c;margin-top:4px;letter-spacing:.04em}
      .ta-roster-stats{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .ta-roster-pill{padding:6px 13px;border:1px solid rgba(198,164,98,.38);background:rgba(28,23,16,.8);border-radius:3px;font-size:13px;color:#e6d4a7}
      .ta-roster-btn{cursor:pointer;padding:7px 15px;border:1px solid rgba(206,170,98,.55);background:rgba(46,36,20,.85);color:#f5e4b8;border-radius:3px;font-family:inherit;font-size:13px;letter-spacing:.06em;transition:all .15s}
      .ta-roster-btn:hover:not(:disabled){background:rgba(168,128,54,.45);border-color:#ffd98a}
      .ta-roster-btn:disabled{opacity:.45;cursor:not-allowed}
      .ta-roster-btn.active{background:rgba(188,142,56,.52);border-color:#ffe29c;color:#fff}
      .ta-roster-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 32px;background:rgba(14,12,9,.72);border-bottom:1px solid rgba(198,164,98,.16)}
      .ta-roster-tabs{display:flex;flex-wrap:wrap;gap:8px}
      .ta-roster-tab{cursor:pointer;padding:6px 13px;border:1px solid rgba(180,152,96,.25);background:rgba(22,19,14,.75);color:#bfb5a2;border-radius:3px;font-family:inherit;font-size:13px}
      .ta-roster-tab.active{border-color:#dfb76c;background:rgba(145,108,42,.38);color:#fff2d2}
      .ta-roster-search{display:flex;align-items:center;gap:8px}
      .ta-roster-input{padding:6px 12px;width:210px;border:1px solid rgba(196,164,102,.35);background:rgba(12,10,8,.9);color:#f0e8d6;border-radius:3px;font-family:inherit;font-size:13px}
      .ta-roster-grid{flex:1;overflow-y:auto;padding:20px 32px 32px;display:grid;grid-template-columns:repeat(auto-fill,minmax(275px,1fr));gap:14px;align-content:start}
      .ta-boss-card{display:flex;flex-direction:column;justify-content:space-between;padding:14px 16px;border:1px solid rgba(186,154,94,.26);background:linear-gradient(180deg,rgba(28,24,18,.88),rgba(16,14,11,.92));border-radius:4px;transition:transform .14s,border-color .14s}
      .ta-boss-card:hover{transform:translateY(-2px);border-color:rgba(228,188,108,.68)}
      .ta-boss-card.cleared{border-color:rgba(132,188,112,.52)}
      .ta-boss-card.pending{opacity:.68}
      .ta-boss-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .ta-boss-rank{font-size:11px;padding:2px 7px;border-radius:2px;letter-spacing:.08em;border:1px solid rgba(206,168,94,.4);color:#e5c785;background:rgba(60,44,20,.5)}
      .ta-boss-rank.major-rank{border-color:rgba(224,104,72,.58);color:#ffb399;background:rgba(88,28,18,.55)}
      .ta-boss-order{font-size:11px;color:#8e8575;font-family:ui-monospace,monospace}
      .ta-boss-name{font-size:18px;color:#f4ead5;margin:8px 0 4px;letter-spacing:.06em}
      .ta-boss-note{font-size:12px;color:#a59c8b;line-height:1.5;min-height:34px}
      .ta-boss-meta{display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,.07);font-size:12px;color:#9d9483}
      .ta-boss-actions{display:flex;gap:8px;margin-top:10px}
      .ta-boss-actions button{flex:1;padding:6px 8px;font-size:12px}
    `;
    document.head.appendChild(st);
  }

  _mountDom() {
    this._injectStyle();
    const L = this.labels;
    const root = document.createElement("div");
    root.className = "ta-roster-backdrop hidden";
    root.innerHTML = `
      <div class="ta-roster-head">
        <div>
          <h1 class="ta-roster-title"></h1>
          <div class="ta-roster-sub"></div>
        </div>
        <div class="ta-roster-stats">
          <span class="ta-roster-pill" data-role="summary"></span>
          <button type="button" class="ta-roster-btn" data-role="coach-toggle"></button>
          <button type="button" class="ta-roster-btn" data-role="gauntlet"></button>
          <button type="button" class="ta-roster-btn" data-role="close"></button>
        </div>
      </div>
      <div class="ta-roster-toolbar">
        <div class="ta-roster-tabs" data-role="tabs"></div>
        <div class="ta-roster-search">
          <button type="button" class="ta-roster-tab active" data-status="all"></button>
          <button type="button" class="ta-roster-tab" data-status="ready"></button>
          <button type="button" class="ta-roster-tab" data-status="cleared"></button>
          <input class="ta-roster-input" type="search" data-role="search">
        </div>
      </div>
      <div class="ta-roster-grid" data-role="grid"></div>
    `;
    this.container.appendChild(root);
    this.root = root;

    root.querySelector(".ta-roster-title").textContent = this.title;
    root.querySelector(".ta-roster-sub").textContent = this.subtitle;
    root.querySelector("[data-role=gauntlet]").textContent = L.gauntlet;
    root.querySelector("[data-role=close]").textContent = typeof L.close === "function" ? L.close(this.toggleKey) : L.close;
    root.querySelector("[data-status=all]").textContent = L.filterAll;
    root.querySelector("[data-status=ready]").textContent = L.filterReady;
    root.querySelector("[data-status=cleared]").textContent = L.filterCleared;
    root.querySelector("[data-role=search]").placeholder = L.searchPlaceholder;

    root.querySelector("[data-role=coach-toggle]").addEventListener("click", () => {
      this.coachDefault = !this.coachDefault;
      this.render();
    });
    root.querySelector("[data-role=close]").addEventListener("click", () => this.hide());
    root.querySelector("[data-role=gauntlet]").addEventListener("click", () => {
      const readyList = this.filteredEncounters().filter((e) => e.ready !== false).map((e) => e.id);
      if (readyList.length && this.onStartGauntlet) {
        this.hide();
        this.onStartGauntlet(readyList, { coach: this.coachDefault });
      }
    });
    root.querySelector("[data-role=search]").addEventListener("input", (ev) => {
      this.query = ev.target.value.trim().toLowerCase();
      this.render();
    });
    for (const btn of root.querySelectorAll("[data-status]")) {
      btn.addEventListener("click", () => {
        this.filterStatus = btn.dataset.status;
        for (const b of root.querySelectorAll("[data-status]")) {
          b.classList.toggle("active", b === btn);
        }
        this.render();
      });
    }

    this._onKeyDown = (e) => {
      if (e.code === this.toggleKey) {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" && e.code !== "Escape") return;
        e.preventDefault();
        this.toggle();
      } else if (e.code === "Escape" && this.visible) {
        this.hide();
      }
    };
    window.addEventListener("keydown", this._onKeyDown);
    this.render();
  }

  filteredEncounters() {
    return this.encounters.filter((e) => {
      if (this.activeChapter !== "all" && String(e.chapter) !== String(this.activeChapter)) return false;
      const rec = this.progress?.get?.(e.id);
      if (this.filterStatus === "ready" && e.ready === false) return false;
      if (this.filterStatus === "cleared" && !rec?.cleared) return false;
      if (this.query) {
        const hay = `${e.name || ""} ${e.id || ""} ${e.routeNote || ""} ${e.arenaLabel || ""}`.toLowerCase();
        if (!hay.includes(this.query)) return false;
      }
      return true;
    });
  }

  render() {
    if (!this.root) return;
    const L = this.labels;
    const coachBtn = this.root.querySelector("[data-role=coach-toggle]");
    coachBtn.textContent = this.coachDefault ? L.coachOn : L.coachOff;
    coachBtn.classList.toggle("active", this.coachDefault);

    const readyTotal = this.encounters.filter((e) => e.ready !== false).length;
    const clearedTotal = this.encounters.filter((e) => this.progress?.get?.(e.id)?.cleared).length;
    this.root.querySelector("[data-role=summary]").textContent =
      typeof L.summary === "function"
        ? L.summary({ total: this.encounters.length, ready: readyTotal, cleared: clearedTotal })
        : String(L.summary);

    const tabsEl = this.root.querySelector("[data-role=tabs]");
    const allLabel = typeof L.allChapters === "function" ? L.allChapters(this.encounters.length) : L.allChapters;
    const allTabs = [{ id: "all", label: allLabel }, ...this.chapters];
    tabsEl.innerHTML = "";
    for (const ch of allTabs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `ta-roster-tab${String(this.activeChapter) === String(ch.id) ? " active" : ""}`;
      b.textContent = ch.label;
      b.addEventListener("click", () => {
        this.activeChapter = ch.id;
        this.render();
      });
      tabsEl.appendChild(b);
    }

    const grid = this.root.querySelector("[data-role=grid]");
    grid.innerHTML = "";
    const list = this.filteredEncounters();
    list.forEach((e) => {
      const rec = this.progress?.get?.(e.id) || {};
      const isReady = e.ready !== false;
      const isMajor = !!(e.isMajor || e.quality === "FinalBoss" || e.quality === "NormalBoss");
      const card = document.createElement("div");
      card.className = `ta-boss-card${rec.cleared ? " cleared" : ""}${isReady ? "" : " pending"}`;
      const bestStr = rec.bestTimeSec != null
        ? (typeof L.bestTime === "function" ? L.bestTime(rec.bestTimeSec) : L.bestTime)
        : (isReady ? L.readyBadge : L.pendingBadge);
      card.innerHTML = `
        <div>
          <div class="ta-boss-top">
            <span class="ta-boss-rank${isMajor ? " major-rank" : ""}">${e.rank || (isMajor ? L.majorRank : L.minorRank)}</span>
            <span class="ta-boss-order">#${String(e.order ?? 0).padStart(2, "0")}${e.chapterLabel ? ` · ${e.chapterLabel}` : ""}</span>
          </div>
          <div class="ta-boss-name">${e.name}</div>
          <div class="ta-boss-note">${e.routeNote || e.arenaLabel || ""}</div>
        </div>
        <div>
          <div class="ta-boss-meta">
            <span>${e.metaLeft || (e.hp ? `HP ${Math.round(e.hp)}` : "")}</span>
            <span>${rec.cleared ? `${L.clearedPrefix}${bestStr}` : bestStr}</span>
          </div>
          <div class="ta-boss-actions">
            <button type="button" class="ta-roster-btn" data-act="fight" ${isReady ? "" : "disabled"}>${isReady ? L.fightBtn : L.pendingBtn}</button>
            <button type="button" class="ta-roster-btn" data-act="coach" ${isReady ? "" : "disabled"}>${L.coachBtn}</button>
          </div>
        </div>
      `;
      if (isReady) {
        card.querySelector("[data-act=fight]").addEventListener("click", () => {
          this.hide();
          this.onSelectEncounter?.(e.id, { coach: this.coachDefault, mode: this.coachDefault ? "coach" : "normal" });
        });
        card.querySelector("[data-act=coach]").addEventListener("click", () => {
          this.hide();
          this.onSelectEncounter?.(e.id, { coach: true, mode: "coach" });
        });
      }
      grid.appendChild(card);
    });
  }

  show() {
    this.visible = true;
    this.render();
    this.root?.classList.remove("hidden");
    if (typeof document !== "undefined") document.exitPointerLock?.();
  }

  hide() {
    this.visible = false;
    this.root?.classList.add("hidden");
  }

  toggle() {
    if (this.visible) this.hide();
    else this.show();
    return this.visible;
  }

  dispose() {
    if (typeof window !== "undefined" && this._onKeyDown) {
      window.removeEventListener("keydown", this._onKeyDown);
    }
    this.root?.remove();
  }
}
