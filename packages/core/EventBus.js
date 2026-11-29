// Synchronous event bus decoupling the 3a runtime from UI and game-specific presentation.
// Caches per-event listener snapshots so hot-path emits perform zero array allocations.
export class EventBus {
  constructor() {
    this._map = new Map();
    this._snaps = new Map();
  }

  on(event, fn) {
    let set = this._map.get(event);
    if (!set) this._map.set(event, (set = new Set()));
    if (!set.has(fn)) {
      set.add(fn);
      this._snaps.delete(event);
    }
    return () => this.off(event, fn);
  }

  once(event, fn) {
    const wrap = (payload) => {
      this.off(event, wrap);
      fn(payload);
    };
    return this.on(event, wrap);
  }

  off(event, fn) {
    const set = this._map.get(event);
    if (!set) return;
    if (set.delete(fn)) {
      this._snaps.delete(event);
      if (!set.size) this._map.delete(event);
    }
  }

  _snapshot(event) {
    const set = this._map.get(event);
    if (!set) return null;
    let snap = this._snaps.get(event);
    if (!snap) {
      snap = Array.from(set);
      this._snaps.set(event, snap);
    }
    return snap;
  }

  emit(event, payload) {
    const snap = this._snapshot(event);
    if (snap) {
      for (let i = 0; i < snap.length; i++) snap[i](payload);
    }
    const any = this._snapshot("*");
    if (any) {
      const wrapped = { event, payload };
      for (let i = 0; i < any.length; i++) any[i](wrapped);
    }
  }

  clear(event) {
    if (event) {
      this._map.delete(event);
      this._snaps.delete(event);
    } else {
      this._map.clear();
      this._snaps.clear();
    }
  }
}
