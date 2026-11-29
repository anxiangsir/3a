// On-demand encounter / arena catalog and module registry.
export class Catalog {
  constructor() {
    this.entries = new Map();
    this.arenaToModule = new Map();
    this.arenaOrder = [];
    this.modules = new Map();
    this.loaders = new Map();
  }

  addEntry(entry) {
    if (!entry?.id) throw new Error("Catalog entry requires an id");
    this.entries.set(entry.id, entry);
    for (const arenaKey of Object.keys(entry.arenas || {})) {
      this.arenaToModule.set(arenaKey, entry.id);
      if (!this.arenaOrder.includes(arenaKey)) this.arenaOrder.push(arenaKey);
    }
    if (entry.load) this.loaders.set(entry.id, entry.load);
    return this;
  }

  addEntries(list) {
    for (const entry of list) this.addEntry(entry);
    return this;
  }

  register(def, api) {
    const entry = this.entries.get(def.id);
    if (!entry) throw new Error(`Encounter module '${def.id}' is not in Catalog`);
    if (this.modules.has(def.id)) return this.modules.get(def.id);
    const mod = def.install ? def.install(api, entry) : def;
    mod.id = def.id;
    mod.entry = entry;
    this.modules.set(def.id, mod);
    return mod;
  }

  async ensureLoaded(id, api) {
    if (this.modules.has(id)) return this.modules.get(id);
    const loader = this.loaders.get(id);
    if (!loader) throw new Error(`No loader registered for encounter '${id}'`);
    const def = await loader();
    return this.register(def.default ?? def, api);
  }

  getEntry(id) { return this.entries.get(id) || null; }
  getModule(id) { return this.modules.get(id) || null; }

  getModuleForArena(arenaKey) {
    const id = this.arenaToModule.get(arenaKey);
    return id ? this.modules.get(id) || null : null;
  }

  nextArena(currentArenaKey) {
    if (!this.arenaOrder.length) return null;
    const idx = this.arenaOrder.indexOf(currentArenaKey);
    return this.arenaOrder[(idx + 1) % this.arenaOrder.length];
  }

  releaseOthers(keepId) {
    for (const [id, mod] of [...this.modules]) {
      if (id === keepId) continue;
      mod.release?.();
      this.modules.delete(id);
    }
  }

  listModes() {
    const out = [];
    for (const entry of this.entries.values()) {
      for (const mode of entry.modes || []) {
        out.push({ id: entry.id, name: entry.name, icon: entry.icon, ...mode });
      }
    }
    return out.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
  }
}
