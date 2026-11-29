// Array-compatible projectile registry for 2D action games.
// Boss modules can push plain records; update() dispatches by `type` to registered handlers
// (or a fallback), and true/`p.dead` removes the record. Coach/UI can iterate/filter it as an array.
export class ProjectileRegistry2D extends Array {
  constructor() {
    super();
    this.kinds = new Map();
    this.fallback = null;
  }

  register(type, handler) {
    this.kinds.set(type, handler || {});
    return this;
  }

  setFallback(fn) {
    this.fallback = fn;
    return this;
  }

  spawn(type, opts = {}) {
    const p = { type, ...opts };
    this.push(p);
    return p;
  }

  /** Advances every projectile backwards; returns the live count. */
  update(dt, ctx = {}) {
    for (let i = this.length - 1; i >= 0; i--) {
      const p = this[i];
      const handler = this.kinds.get(p.type);
      const done = (handler?.update ?? this.fallback)?.(p, dt, ctx);
      if (done || p.dead) this.splice(i, 1);
    }
    return this.length;
  }

  /** Draws in array order; a handler may draw itself, otherwise `fallback(p, ctx)`. */
  draw(ctx, fallback = null) {
    for (let i = 0; i < this.length; i++) {
      const p = this[i];
      const handler = this.kinds.get(p.type);
      const painter = handler?.draw ?? fallback;
      painter?.(p, ctx);
    }
  }
}
