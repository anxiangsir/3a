// 2D strategy card-deck economy & parabolic collectible pickup pool (sun / coins / gems).
// Extracted from Plants vs. Zombies (I, Zombie Endless).

/**
 * Manages a strategy/tower-defense seed/card bar: currency balance, card cooldowns,
 * selection index, affordability checks, and play/spend hooks.
 */
export class CardDeckBar {
  constructor({ cards = [], currency = 150, events = null } = {}) {
    this.currency = currency;
    this.events = events;
    this.selectedIndex = -1;
    this.cards = cards.map((c, idx) => ({
      id: c.id,
      label: c.label ?? c.id,
      cost: c.cost ?? 0,
      cooldown: c.cooldown ?? 0,
      remaining: c.initialCooldown ?? 0,
      hotkey: c.hotkey ?? String(idx + 1),
      meta: c.meta ?? null,
    }));
  }

  addCurrency(amount) {
    this.currency = Math.max(0, this.currency + amount);
    this.events?.emit("deck:currency", { currency: this.currency, delta: amount });
    return this.currency;
  }

  get selectedCard() {
    return this.selectedIndex >= 0 ? this.cards[this.selectedIndex] || null : null;
  }

  canPlay(index) {
    const c = this.cards[index];
    if (!c) return { ok: false, reason: "invalid" };
    if (c.remaining > 0) return { ok: false, reason: "cooldown", remaining: c.remaining };
    if (this.currency < c.cost) return { ok: false, reason: "currency", need: c.cost, have: this.currency };
    return { ok: true, card: c };
  }

  select(index) {
    if (index < 0 || index >= this.cards.length) {
      this.selectedIndex = -1;
      return null;
    }
    const check = this.canPlay(index);
    if (!check.ok) return null;
    this.selectedIndex = this.selectedIndex === index ? -1 : index;
    this.events?.emit("deck:select", { index: this.selectedIndex, card: this.selectedCard });
    return this.selectedCard;
  }

  tryPlay(index = this.selectedIndex) {
    const check = this.canPlay(index);
    if (!check.ok) return check;
    const c = check.card;
    this.currency -= c.cost;
    c.remaining = c.cooldown;
    this.selectedIndex = -1;
    this.events?.emit("deck:play", { index, card: c, currency: this.currency });
    return { ok: true, card: c, currency: this.currency };
  }

  tick(dt) {
    if (!(dt > 0)) return;
    for (const c of this.cards) {
      if (c.remaining > 0) c.remaining = Math.max(0, c.remaining - dt);
    }
  }
}

/**
 * Parabolic drop & magnetic collection pool for 2D collectibles (PvZ sun, gold coins, mana orbs).
 */
export class CollectiblePool2D {
  constructor({ bankX = 60, bankY = 44, gravity = 520, collectSpeed = 12, onCollect = null } = {}) {
    this.bankX = bankX;
    this.bankY = bankY;
    this.gravity = gravity;
    this.collectSpeed = collectSpeed;
    this.onCollect = onCollect;
    this.items = [];
    this._nextId = 1;
  }

  spawn({ x, y, vx = 0, vy = -180, floorY = y + 36, value = 25, radius = 26, lifetime = 10, kind = "sun", autoCollectDelay = Infinity }) {
    const item = {
      id: this._nextId++,
      kind,
      x,
      y,
      vx,
      vy,
      floorY,
      value,
      radius,
      age: 0,
      lifetime,
      autoCollectDelay,
      landed: false,
      collecting: false,
      collected: false,
    };
    this.items.push(item);
    return item;
  }

  /** Bursts `count` collectibles upward in a fan from `(x, y)` (e.g. when eating a Sunflower). */
  burst({ x, y, count = 4, value = 25, floorY = y + 32, kind = "sun" }) {
    const spawned = [];
    for (let i = 0; i < count; i++) {
      const spread = count > 1 ? (i / (count - 1) - 0.5) * 160 : 0;
      spawned.push(this.spawn({
        x,
        y,
        vx: spread,
        vy: -190 - (i % 2) * 45,
        floorY: floorY + (i % 2) * 10,
        value,
        kind,
      }));
    }
    return spawned;
  }

  collect(item) {
    if (!item || item.collecting || item.collected) return false;
    item.collecting = true;
    return true;
  }

  /** Click-hit tests all collectibles at `(mx, my)` and starts flying the topmost hit to the bank. */
  clickAt(mx, my, pad = 6) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.collecting) continue;
      const r = it.radius + pad;
      const dx = mx - it.x;
      const dy = my - it.y;
      if (dx * dx + dy * dy <= r * r) {
        this.collect(it);
        return it;
      }
    }
    return null;
  }

  update(dt) {
    if (!(dt > 0)) return;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.age += dt;
      if (it.collecting) {
        const k = Math.min(1, dt * this.collectSpeed);
        it.x += (this.bankX - it.x) * k;
        it.y += (this.bankY - it.y) * k;
        if (Math.hypot(this.bankX - it.x, this.bankY - it.y) < 10) {
          it.collected = true;
          this.items.splice(i, 1);
          this.onCollect?.(it);
        }
        continue;
      }

      if (!it.landed) {
        it.vy += this.gravity * dt;
        it.x += it.vx * dt;
        it.y += it.vy * dt;
        if (it.y >= it.floorY) {
          it.y = it.floorY;
          it.vx *= 0.35;
          if (Math.abs(it.vy) > 65) {
            it.vy = -it.vy * 0.28;
          } else {
            it.vy = 0;
            it.vx = 0;
            it.landed = true;
          }
        }
      }

      if (it.age >= it.autoCollectDelay) {
        this.collect(it);
      } else if (it.age >= it.lifetime) {
        this.items.splice(i, 1);
      }
    }
  }

  clear() {
    this.items.length = 0;
  }
}
