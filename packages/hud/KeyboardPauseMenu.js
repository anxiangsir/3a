// Keyboard/mouse-driven pause & settings menu supporting action rows, immediate value cycling,
// and deferred-confirm choice previews with capture-phase key interception while open.
// Extracted from Forza Horizon 5 Baja HUD.

export class KeyboardPauseMenu {
  constructor({ root = null, list = null, items = [], onOpen = null, onClose = null, target = globalThis } = {}) {
    this.root = root;
    this.list = list;
    this.items = items;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.target = target;
    this.index = 0;
    this.isOpen = false;
    this._rows = [];
    this._pending = new Map();

    this._onKey = (e) => this.handleKey(e);
    if (this.target?.addEventListener) {
      this.target.addEventListener("keydown", this._onKey, true);
    }
    this._buildDom();
  }

  _buildDom() {
    if (!this.list || typeof document === "undefined") return;
    this.list.innerHTML = "";
    this._rows = this.items.map((item, idx) => {
      const li = document.createElement("li");
      li.className = "pm-row";
      li.innerHTML = `<span class="pm-label">${item.label}</span><span class="pm-val"></span>`;
      li.addEventListener("mouseenter", () => {
        this.index = idx;
        this.render();
      });
      li.addEventListener("click", () => {
        this.index = idx;
        this.activate();
      });
      this.list.appendChild(li);
      return li;
    });
    this.render();
  }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.index = 0;
    this._pending.clear();
    this.root?.classList?.remove("hidden");
    this.render();
    this.onOpen?.();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._pending.clear();
    this.root?.classList?.add("hidden");
    this.onClose?.();
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  move(delta) {
    if (!this.items.length) return;
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this.render();
  }

  currentValue(item, idx = this.items.indexOf(item)) {
    if (this._pending.has(idx)) return this._pending.get(idx);
    return item.get ? item.get() : null;
  }

  cycle(delta) {
    const item = this.items[this.index];
    if (!item?.values?.length) return false;
    const cur = this.currentValue(item, this.index);
    const curIdx = Math.max(0, item.values.findIndex((v) => v.value === cur));
    const next = item.values[(curIdx + delta + item.values.length) % item.values.length];
    if (item.deferred) {
      this._pending.set(this.index, next.value);
    } else {
      item.set?.(next.value);
    }
    this.render();
    return true;
  }

  activate() {
    const item = this.items[this.index];
    if (!item) return false;
    if (item.values?.length) {
      if (item.deferred && this._pending.has(this.index)) {
        const val = this._pending.get(this.index);
        this._pending.delete(this.index);
        item.set?.(val);
        this.render();
        return true;
      }
      return this.cycle(1);
    }
    item.run?.();
    return true;
  }

  handleKey(e) {
    if (!this.isOpen) return false;
    const code = e.code || e.key;
    if (code === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.close();
      return true;
    }
    if (code === "ArrowUp" || code === "KeyW") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.move(-1);
      return true;
    }
    if (code === "ArrowDown" || code === "KeyS") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.move(1);
      return true;
    }
    if (code === "ArrowLeft" || code === "KeyA") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.cycle(-1);
      return true;
    }
    if (code === "ArrowRight" || code === "KeyD") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.cycle(1);
      return true;
    }
    if (code === "Enter" || code === "Space") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.activate();
      return true;
    }
    return false;
  }

  render() {
    for (let i = 0; i < this._rows.length; i++) {
      const row = this._rows[i];
      const item = this.items[i];
      row.classList.toggle("focused", i === this.index);
      const valEl = row.querySelector(".pm-val");
      if (!valEl) continue;
      if (item.values?.length) {
        const cur = this.currentValue(item, i);
        const found = item.values.find((v) => v.value === cur);
        const dirty = this._pending.has(i);
        valEl.textContent = found ? (dirty ? `‹ ${found.label} › ⏎` : `‹ ${found.label} ›`) : "";
      } else {
        valEl.textContent = "";
      }
    }
  }

  dispose() {
    if (this.target?.removeEventListener) {
      this.target.removeEventListener("keydown", this._onKey, true);
    }
  }
}
