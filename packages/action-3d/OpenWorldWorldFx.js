// Reusable 3D open-world living-city primitives exported by `3a/3d`:
// - SkylineBackdrop: 1-draw-call distant skyscraper horizon silhouette ring + glowing night windows (hides terrain edge)
// - SmashablePropPool: LEGO-style destructible street props bursting into physical brick debris & magnetic stud pickups
// - TrafficSplineSystem: zero-alloc AI city traffic vehicles following street loops with proximity braking & horns
import * as THREE from "three";

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _vA = new THREE.Vector3();
const _qTmp = new THREE.Quaternion();

function seededRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeWindowGridTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#182030";
  ctx.fillRect(0, 0, 128, 256);
  const rand = seededRng(7711);
  for (let y = 6; y < 250; y += 12) {
    for (let x = 6; x < 122; x += 10) {
      const r = rand();
      if (r > 0.56) {
        ctx.fillStyle = r > 0.88 ? "#ffd78a" : (r > 0.72 ? "#a8d4ff" : "#506480");
        ctx.fillRect(x, y, 6, 7);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ultra-lightweight (1 draw call) procedural skyscraper skyline ring surrounding an open-world
 * district so high-altitude gliding / flight never exposes a flat empty horizon edge.
 */
export class SkylineBackdrop {
  constructor({
    innerRadius = 250,
    outerRadius = 740,
    count = 240,
    minHeight = 28,
    maxHeight = 148,
    seed = 4096,
  } = {}) {
    this.group = new THREE.Group();
    this.group.name = "3a_skyline_backdrop";

    const rand = seededRng(seed);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0);

    const winTex = makeWindowGridTexture();
    this.material = new THREE.MeshStandardMaterial({
      color: 0x62738a,
      emissive: new THREE.Color(0xffc978),
      emissiveMap: winTex,
      emissiveIntensity: 0.08,
      roughness: 0.88,
      metalness: 0.12,
    });

    const im = new THREE.InstancedMesh(geo, this.material, count);
    im.castShadow = false;
    im.receiveShadow = false;
    im.frustumCulled = false;

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.06;
      const band = i % 3;
      const radius = innerRadius + ((band + rand()) / 3) * (outerRadius - innerRadius);
      const w = 14 + rand() * 28;
      const d = 14 + rand() * 28;
      const tallBias = Math.pow(rand(), 1.45);
      const h = minHeight + tallBias * (maxHeight - minHeight);
      _dummy.position.set(Math.cos(ang) * radius, -0.5, Math.sin(ang) * radius);
      _dummy.rotation.set(0, ang + (rand() - 0.5) * 0.6, 0);
      _dummy.scale.set(w, h, d);
      _dummy.updateMatrix();
      im.setMatrixAt(i, _dummy.matrix);

      const shade = 0.72 + rand() * 0.34;
      _color.setRGB(shade * 0.88, shade * 0.94, shade * 1.04);
      im.setColorAt(i, _color);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    this.towers = im;
    this.group.add(im);

    // Subtle distant horizon mist skirt with smooth radial feathering (zero hard circular ground seam!)
    const mistInner = innerRadius * 0.68;
    const mistOuter = outerRadius * 2.2;
    const ringGeo = new THREE.RingGeometry(mistInner, mistOuter, 64, 1);
    ringGeo.rotateX(-Math.PI / 2);
    this.mistUniforms = {
      uColor: { value: new THREE.Color(0x9cb9d6) },
      uOpacity: { value: 0.45 },
      uInner: { value: mistInner },
      uFadeEnd: { value: outerRadius * 1.05 },
    };
    this.mistMat = new THREE.ShaderMaterial({
      uniforms: this.mistUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: `
        varying float vDist;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vDist = length(wp.xz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uInner;
        uniform float uFadeEnd;
        varying float vDist;
        void main() {
          float a = smoothstep(uInner, uFadeEnd, vDist) * uOpacity;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });
    const mist = new THREE.Mesh(ringGeo, this.mistMat);
    mist.position.y = 0.08;
    this.group.add(mist);

    // Tall rooftop spires/antennas on tallest towers for crisp city silhouette
    const spireGeo = new THREE.CylinderGeometry(0.25, 0.9, 1, 5);
    spireGeo.translate(0, 0.5, 0);
    this.spireMat = new THREE.MeshStandardMaterial({
      color: 0x50627a,
      emissive: new THREE.Color(0xff4444),
      emissiveIntensity: 0.25,
      roughness: 0.7,
    });
    const spireCount = Math.max(8, Math.floor(count * 0.22));
    const spires = new THREE.InstancedMesh(spireGeo, this.spireMat, spireCount);
    spires.castShadow = false;
    spires.receiveShadow = false;
    spires.frustumCulled = false;
    const spRand = seededRng(seed + 1337);
    let spIdx = 0;
    const matTmp = new THREE.Matrix4();
    const posTmp = new THREE.Vector3();
    const qTmp = new THREE.Quaternion();
    const sclTmp = new THREE.Vector3();
    for (let i = 0; i < count && spIdx < spireCount; i++) {
      if (i % 4 !== 0) continue;
      im.getMatrixAt(i, matTmp);
      matTmp.decompose(posTmp, qTmp, sclTmp);
      if (sclTmp.y < (minHeight + maxHeight) * 0.42) continue;
      const sh = 14 + spRand() * 28;
      _dummy.position.set(posTmp.x, posTmp.y + sclTmp.y, posTmp.z);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(1, sh, 1);
      _dummy.updateMatrix();
      spires.setMatrixAt(spIdx++, _dummy.matrix);
    }
    spires.count = spIdx;
    spires.instanceMatrix.needsUpdate = true;
    this.spires = spires;
    this.group.add(spires);

    // Atmospheric horizon haze band cylinder hiding hard ground-to-sky seam from high altitude
    const hazeRadius = outerRadius * 1.18;
    const hazeGeo = new THREE.CylinderGeometry(hazeRadius, hazeRadius, 220, 48, 1, true);
    hazeGeo.translate(0, 75, 0);
    this.hazeUniforms = {
      uColor: { value: new THREE.Color(0xbad4ec) },
      uOpacity: { value: 0.72 },
    };
    this.hazeMat = new THREE.ShaderMaterial({
      uniforms: this.hazeUniforms,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
      vertexShader: `varying float vH; void main(){ vH = clamp((position.y + 35.0) / 220.0, 0.0, 1.0); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying float vH; void main(){ float a = pow(1.0 - vH, 1.85) * uOpacity; gl_FragColor = vec4(uColor, a); }`,
    });
    this.hazeWall = new THREE.Mesh(hazeGeo, this.hazeMat);
    this.hazeWall.frustumCulled = false;
    this.group.add(this.hazeWall);
  }

  setNightMode(isNight) {
    if (isNight) {
      this.material.color.setHex(0x162038);
      this.material.emissiveIntensity = 1.35;
      if (this.mistUniforms) {
        this.mistUniforms.uColor.value.setHex(0x0f182c);
        this.mistUniforms.uOpacity.value = 0.60;
      }
      if (this.spireMat) {
        this.spireMat.color.setHex(0x1a2640);
        this.spireMat.emissiveIntensity = 1.6;
      }
      if (this.hazeUniforms) {
        this.hazeUniforms.uColor.value.setHex(0x14223d);
        this.hazeUniforms.uOpacity.value = 0.78;
      }
    } else {
      this.material.color.setHex(0x6e8099);
      this.material.emissiveIntensity = 0.06;
      if (this.mistUniforms) {
        this.mistUniforms.uColor.value.setHex(0xb4cee6);
        this.mistUniforms.uOpacity.value = 0.52;
      }
      if (this.spireMat) {
        this.spireMat.color.setHex(0x5d6f88);
        this.spireMat.emissiveIntensity = 0.15;
      }
      if (this.hazeUniforms) {
        this.hazeUniforms.uColor.value.setHex(0xbed6ec);
        this.hazeUniforms.uOpacity.value = 0.74;
      }
    }
  }

  dispose() {
    this.towers.geometry.dispose();
    this.material.emissiveMap?.dispose?.();
    this.material.dispose();
    this.mistMat.dispose();
    this.spires?.geometry?.dispose?.();
    this.spireMat?.dispose?.();
    this.hazeWall?.geometry?.dispose?.();
    this.hazeMat?.dispose?.();
  }
}

/**
 * Destructible LEGO-style street prop pool: smash crates, bins, hydrants, lampposts, or barricades
 * via melee attack, ranged gadget, or vehicle ramming to burst into bouncing brick debris + magnetic studs.
 */
export class SmashablePropPool {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.respawnSec = opts.respawnSec ?? 22;
    this.maxDebris = opts.maxDebris ?? 140;
    this.onSmash = opts.onSmash || null;
    this.onCollect = opts.onCollect || null;

    this.group = new THREE.Group();
    this.group.name = "3a_smashables";
    scene?.add?.(this.group);

    this.props = [];
    this.debris = [];
    this.studs = [];
    this.totalSmashed = 0;
    this.totalStudValue = 0;
    this.comboCount = 0;
    this.comboTimer = 0;

    // Shared instanced debris bricks (1 draw call for all flying LEGO bricks!)
    const brickGeo = new THREE.BoxGeometry(0.24, 0.14, 0.36);
    const brickMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.15 });
    this._debrisMesh = new THREE.InstancedMesh(brickGeo, brickMat, this.maxDebris);
    this._debrisMesh.frustumCulled = false;
    this._debrisMesh.count = 0;
    this.group.add(this._debrisMesh);

    this._studGeo = opts.studGeometry || new THREE.CylinderGeometry(0.20, 0.20, 0.09, 12);
    this._studUseRealOrientation = !!opts.studGeometry;
    this._studMats = [
      new THREE.MeshStandardMaterial({ color: 0xe8eff7, emissive: 0x3b485a, emissiveIntensity: 0.35, metalness: 0.88, roughness: 0.14 }),
      new THREE.MeshStandardMaterial({ color: 0xffd038, emissive: 0x6b4700, emissiveIntensity: 0.45, metalness: 0.90, roughness: 0.14 }),
      new THREE.MeshStandardMaterial({ color: 0x389bff, emissive: 0x0b3c8a, emissiveIntensity: 0.55, metalness: 0.85, roughness: 0.14 }),
      new THREE.MeshStandardMaterial({ color: 0xb94dff, emissive: 0x4b0b7a, emissiveIntensity: 0.65, metalness: 0.90, roughness: 0.12 }),
    ];
    this._matCache = new Map();
    this._geoCache = new Map();
  }

  /** Replaces placeholder geometry of a prop with an authentic unpacked 3D model. */
  attachPropModel(prop, model) {
    if (!prop || !model) return;
    while (prop.root.children.length > 0) {
      prop.root.remove(prop.root.children[0]);
    }
    prop.root.add(model);
    prop.hasRealModel = true;
  }

  /** Upgrades the spinning collectible stud geometry (e.g. to real unpacked SM_Stud). */
  setStudGeometry(geometry, { useNativeOrientation = true } = {}) {
    if (!geometry) return;
    this._studGeo = geometry;
    this._studUseRealOrientation = useNativeOrientation;
    for (let i = 0; i < this.studs.length; i++) {
      this.studs[i].mesh.geometry = geometry;
      if (useNativeOrientation) this.studs[i].mesh.rotation.x = 0;
    }
  }

  /** Spawns a burst of bouncing LEGO debris bricks at world (x, y, z). */
  spawnDebrisBurst(x, y, z, colors = [0xd64030, 0xf5c518, 0x2f6ec4], count = 10, impulse = 1.0) {
    for (let i = 0; i < count; i++) {
      if (this.debris.length >= this.maxDebris) break;
      const ang = (i / Math.max(1, count)) * Math.PI * 2 + (Math.random() - 0.5) * 0.65;
      const spd = (2.6 + Math.random() * 4.2) * impulse;
      this.debris.push({
        x: x + (Math.random() - 0.5) * 0.45,
        y: y + 0.35 + Math.random() * 0.65,
        z: z + (Math.random() - 0.5) * 0.45,
        vx: Math.cos(ang) * spd,
        vy: (3.8 + Math.random() * 4.0) * Math.min(1.4, impulse),
        vz: Math.sin(ang) * spd,
        rx: Math.random() * Math.PI,
        ry: Math.random() * Math.PI,
        rz: Math.random() * Math.PI,
        vrx: (Math.random() - 0.5) * 14,
        vry: (Math.random() - 0.5) * 14,
        vrz: (Math.random() - 0.5) * 14,
        floorY: y + 0.08,
        color: colors[i % colors.length],
        life: 1.8 + Math.random() * 0.8,
      });
    }
  }

  /** Spawns a fountain of collectible LEGO studs (silver 10, gold 100, blue 1000, purple 10000). */
  spawnStudBurst(x, y, z, count = 6, { purpleChance = 0, minTier = 0 } = {}) {
    for (let i = 0; i < count; i++) {
      let tier = minTier;
      if (purpleChance > 0 && i === 0 && Math.random() < purpleChance) {
        tier = 3;
      } else {
        const roll = (this.totalSmashed + i) % 9 === 0 ? 2 : (i % 2 === 0 ? 1 : 0);
        tier = Math.max(minTier, roll);
      }
      const value = tier === 3 ? 10000 : (tier === 2 ? 1000 : (tier === 1 ? 100 : 10));
      const ang = (i / Math.max(1, count)) * Math.PI * 2 + Math.random() * 0.7;
      const spd = 2.0 + Math.random() * 3.4;
      const mesh = new THREE.Mesh(this._studGeo, this._studMats[tier] || this._studMats[0]);
      mesh.rotation.x = this._studUseRealOrientation ? 0 : Math.PI * 0.5;
      mesh.scale.setScalar(this._studUseRealOrientation ? 1.55 : 1.35);
      mesh.position.set(x, y + 0.55, z);
      this.group.add(mesh);
      this.studs.push({
        mesh,
        x,
        y: y + 0.55,
        z,
        vx: Math.cos(ang) * spd,
        vy: 5.0 + Math.random() * 3.0,
        vz: Math.sin(ang) * spd,
        floorY: y + 0.32,
        phase: Math.random() * Math.PI * 2,
        tier,
        value,
        age: 0,
      });
    }
  }

  _mat(hex, roughness = 0.32, metalness = 0.15, emissive = 0x000000, emissiveIntensity = 0) {
    const k = `${hex}|${roughness}|${metalness}|${emissive}|${emissiveIntensity}`;
    let m = this._matCache.get(k);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness, emissive, emissiveIntensity });
      this._matCache.set(k, m);
    }
    return m;
  }

  _geo(key, buildFn) {
    let g = this._geoCache.get(key);
    if (!g) {
      g = buildFn();
      this._geoCache.set(key, g);
    }
    return g;
  }

  /** Builds a multi-part LEGO street prop mesh (`crate`, `hydrant`, `bin`, `barrel`, `barrier`, `lamp`). */
  spawnProp({ kind = "crate", x = 0, y = 0, z = 0, yaw = 0, studCount = 4 } = {}) {
    const root = new THREE.Group();
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    let radius = 0.72;
    let palette = [0xd99b43, 0xa86c25, 0xf5c518];

    if (kind === "hydrant") {
      radius = 0.55;
      palette = [0xe02828, 0xf5c518, 0xc8c8d0];
      const body = new THREE.Mesh(this._geo("hyd_body", () => new THREE.CylinderGeometry(0.18, 0.21, 0.68, 10)), this._mat(0xd92626, 0.26, 0.2));
      body.position.y = 0.34;
      const cap = new THREE.Mesh(this._geo("hyd_cap", () => new THREE.CylinderGeometry(0.22, 0.22, 0.12, 10)), this._mat(0xf5c518, 0.25, 0.35));
      cap.position.y = 0.72;
      const stud = new THREE.Mesh(this._geo("hyd_top", () => new THREE.CylinderGeometry(0.10, 0.10, 0.10, 10)), this._mat(0xd92626, 0.26, 0.2));
      stud.position.y = 0.82;
      root.add(body, cap, stud);
    } else if (kind === "bin") {
      radius = 0.68;
      palette = [0x2f8a57, 0x3b4858, 0xe8eff7];
      const body = new THREE.Mesh(this._geo("bin_body", () => new THREE.BoxGeometry(0.76, 0.92, 0.62)), this._mat(0x2d7d52, 0.34, 0.12));
      body.position.y = 0.46;
      const lid = new THREE.Mesh(this._geo("bin_lid", () => new THREE.BoxGeometry(0.84, 0.12, 0.68)), this._mat(0x222933, 0.32, 0.2));
      lid.position.y = 0.96;
      root.add(body, lid);
    } else if (kind === "barrel") {
      radius = 0.62;
      palette = [0xd95b26, 0xff9b28, 0x323842];
      const body = new THREE.Mesh(this._geo("brl_body", () => new THREE.CylinderGeometry(0.32, 0.32, 0.96, 12)), this._mat(0xb8461c, 0.36, 0.35));
      body.position.y = 0.48;
      const glow = new THREE.Mesh(this._geo("brl_fire", () => new THREE.CylinderGeometry(0.24, 0.28, 0.18, 10)), this._mat(0xff8c1a, 0.4, 0.0, 0xff6a00, 1.3));
      glow.position.y = 0.98;
      root.add(body, glow);
    } else if (kind === "barrier") {
      radius = 0.95;
      palette = [0xf5c518, 0x1d222b, 0xff6600];
      const beam = new THREE.Mesh(this._geo("bar_beam", () => new THREE.BoxGeometry(1.75, 0.34, 0.24)), this._mat(0xf5c518, 0.28, 0.1));
      beam.position.y = 0.72;
      const legL = new THREE.Mesh(this._geo("bar_leg", () => new THREE.BoxGeometry(0.22, 0.85, 0.32)), this._mat(0x242a34, 0.35, 0.15));
      legL.position.set(-0.66, 0.425, 0);
      const legR = legL.clone();
      legR.position.x = 0.66;
      root.add(beam, legL, legR);
    } else if (kind === "lamp") {
      radius = 0.68;
      palette = [0x263142, 0xffe49e, 0xf5c518];
      const pole = new THREE.Mesh(this._geo("lmp_pole", () => new THREE.CylinderGeometry(0.09, 0.14, 3.6, 8)), this._mat(0x283244, 0.3, 0.55));
      pole.position.y = 1.8;
      const head = new THREE.Mesh(this._geo("lmp_head", () => new THREE.BoxGeometry(0.46, 0.36, 0.46)), this._mat(0xfff1ba, 0.2, 0.1, 0xffd573, 1.4));
      head.position.y = 3.72;
      root.add(pole, head);
    } else {
      // Classic LEGO crate with top studs
      const box = new THREE.Mesh(this._geo("crt_box", () => new THREE.BoxGeometry(0.92, 0.86, 0.92)), this._mat(0xb87634, 0.32, 0.08));
      box.position.y = 0.43;
      const band = new THREE.Mesh(this._geo("crt_band", () => new THREE.BoxGeometry(0.98, 0.16, 0.98)), this._mat(0x7c4c1e, 0.35, 0.1));
      band.position.y = 0.43;
      const stud = new THREE.Mesh(this._geo("crt_stud", () => new THREE.CylinderGeometry(0.16, 0.16, 0.10, 10)), this._mat(0xd99b43, 0.28, 0.1));
      stud.position.set(0, 0.90, 0);
      root.add(box, band, stud);
    }

    root.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.group.add(root);

    const rec = {
      id: `smash_${this.props.length}`,
      kind,
      root,
      x,
      y,
      z,
      radius,
      palette,
      studCount,
      broken: false,
      respawnTimer: 0,
    };
    this.props.push(rec);
    return rec;
  }

  /** Tests a hit sphere against intact props and smashes all overlapped ones. */
  hitSphere(cx, cy, cz, radius = 2.0, impulseDir = null) {
    const smashed = [];
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      if (p.broken) continue;
      const dx = p.x - cx;
      const dz = p.z - cz;
      const dy = (p.y + 0.6) - cy;
      const hitR = p.radius + radius;
      if (dx * dx + dz * dz <= hitR * hitR && Math.abs(dy) <= 3.2) {
        this.smashProp(p, impulseDir);
        smashed.push(p);
      }
    }
    return smashed;
  }

  smashProp(p, impulseDir = null) {
    if (!p || p.broken) return false;
    p.broken = true;
    p.respawnTimer = this.respawnSec;
    p.root.visible = false;
    this.totalSmashed++;
    this.comboCount = Math.min(10, this.comboCount + 1);
    this.comboTimer = 4.0;

    // Spawn flying LEGO brick debris
    const bx = impulseDir?.x || 0;
    const bz = impulseDir?.z || 0;
    for (let i = 0; i < 10; i++) {
      if (this.debris.length >= this.maxDebris) this.debris.shift();
      const ang = (i / 10) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 2.6 + Math.random() * 4.5;
      this.debris.push({
        x: p.x + (Math.random() - 0.5) * 0.4,
        y: p.y + 0.45 + Math.random() * 0.6,
        z: p.z + (Math.random() - 0.5) * 0.4,
        vx: Math.cos(ang) * spd + bx * 3.5,
        vy: 4.5 + Math.random() * 5.2,
        vz: Math.sin(ang) * spd + bz * 3.5,
        rx: Math.random() * Math.PI,
        ry: Math.random() * Math.PI,
        rz: Math.random() * Math.PI,
        vrx: (Math.random() - 0.5) * 14,
        vry: (Math.random() - 0.5) * 14,
        floorY: p.y + 0.08,
        colorHex: p.palette[i % p.palette.length],
        life: 1.8 + Math.random() * 0.8,
        maxLife: 2.6,
      });
    }

    // Burst physical spinning LEGO studs
    this.spawnStudBurst(p.x, p.y, p.z, p.studCount, {
      purpleChance: this.comboCount >= 4 ? 0.35 : 0.05,
    });

    this.onSmash?.(p, { combo: this.comboCount, totalSmashed: this.totalSmashed });
    return true;
  }

  /** Updates bouncing debris, magnetic stud pickup, and timed prop respawn. */
  update(dt, collectorPos = null, { magnetRadius = 5.5, collectRadius = 1.65 } = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    if (this.comboTimer > 0) {
      this.comboTimer = Math.max(0, this.comboTimer - safeDt);
      if (this.comboTimer === 0) this.comboCount = 0;
    }

    // Respawn smashed props cleanly away from player
    for (let i = 0; i < this.props.length; i++) {
      const p = this.props[i];
      if (!p.broken) continue;
      p.respawnTimer -= safeDt;
      if (p.respawnTimer <= 0) {
        const farEnough = !collectorPos || Math.hypot(p.x - collectorPos.x, p.z - collectorPos.z) > 6.0;
        if (farEnough) {
          p.broken = false;
          p.root.visible = true;
        }
      }
    }

    // Update flying debris bricks
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.life -= safeDt;
      if (d.life <= 0) {
        this.debris.splice(i, 1);
        continue;
      }
      d.vy -= 22.0 * safeDt;
      d.x += d.vx * safeDt;
      d.y += d.vy * safeDt;
      d.z += d.vz * safeDt;
      if (d.y < d.floorY) {
        d.y = d.floorY;
        d.vy = Math.abs(d.vy) > 1.8 ? -d.vy * 0.42 : 0;
        d.vx *= 0.72;
        d.vz *= 0.72;
      }
      d.rx += d.vrx * safeDt;
      d.ry += d.vry * safeDt;
    }

    this._debrisMesh.count = this.debris.length;
    for (let i = 0; i < this.debris.length; i++) {
      const d = this.debris[i];
      const shrink = Math.min(1, d.life * 2.0);
      _dummy.position.set(d.x, d.y, d.z);
      _dummy.rotation.set(d.rx, d.ry, d.rz);
      _dummy.scale.setScalar(shrink);
      _dummy.updateMatrix();
      this._debrisMesh.setMatrixAt(i, _dummy.matrix);
      _color.setHex(d.colorHex);
      this._debrisMesh.setColorAt(i, _color);
    }
    this._debrisMesh.instanceMatrix.needsUpdate = true;
    if (this._debrisMesh.instanceColor) this._debrisMesh.instanceColor.needsUpdate = true;

    // Update bouncing studs + magnetic vacuum toward collectorPos
    for (let i = this.studs.length - 1; i >= 0; i--) {
      const s = this.studs[i];
      s.age += safeDt;
      s.phase += safeDt * 4.5;
      if (s.age > 24) {
        this.group.remove(s.mesh);
        this.studs.splice(i, 1);
        continue;
      }

      s.vy -= 20.0 * safeDt;
      s.x += s.vx * safeDt;
      s.y += s.vy * safeDt;
      s.z += s.vz * safeDt;
      if (s.y < s.floorY) {
        s.y = s.floorY;
        s.vy = Math.abs(s.vy) > 1.2 ? -s.vy * 0.45 : 0;
        s.vx *= 0.78;
        s.vz *= 0.78;
      }

      if (collectorPos && s.age > 0.22) {
        const dx = collectorPos.x - s.x;
        const dy = (collectorPos.y + 0.9) - s.y;
        const dz = collectorPos.z - s.z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist <= collectRadius) {
          this.group.remove(s.mesh);
          this.studs.splice(i, 1);
          const mult = Math.max(1, Math.min(4, 1 + Math.floor(this.comboCount / 3)));
          const gained = s.value * mult;
          this.totalStudValue += gained;
          this.onCollect?.({ value: gained, tier: s.tier, total: this.totalStudValue, combo: this.comboCount });
          continue;
        }
        if (dist < magnetRadius) {
          const pull = Math.min(1, (1 - dist / magnetRadius) * 14.0 * safeDt + 2.5 * safeDt);
          s.x += dx * pull;
          s.y += dy * pull;
          s.z += dz * pull;
          s.vx *= 0.85;
          s.vz *= 0.85;
        }
      }

      s.mesh.position.set(s.x, s.y + Math.sin(s.phase) * 0.08, s.z);
      if (this._studUseRealOrientation) {
        s.mesh.rotation.y = s.phase;
      } else {
        s.mesh.rotation.z = s.phase;
      }
    }
  }
}

/**
 * Lightweight AI street traffic spline system for open-world cities.
 * Moves police cruisers, taxis, and civilian cars cleanly along closed road loops with smooth cornering,
 * obstacle/player proximity braking, horn callbacks, and flashing lightbars.
 */
export class TrafficSplineSystem {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.onHorn = opts.onHorn || null;
    this.group = new THREE.Group();
    this.group.name = "3a_city_traffic";
    scene?.add?.(this.group);

    this.agents = [];
    this._night = false;
  }

  /** Builds a stylized LEGO city vehicle (police cruiser or yellow taxi) with spinning wheels & lights. */
  createLegoCarMesh(kind = "taxi") {
    const root = new THREE.Group();
    const isPolice = kind === "police";
    const bodyColor = isPolice ? 0x1e2c44 : 0xf5c518;
    const roofColor = isPolice ? 0xeaf1fa : 0xf5c518;

    const bodyMat = new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.24, metalness: 0.22 });
    const roofMat = new THREE.MeshStandardMaterial({ color: roofColor, roughness: 0.25, metalness: 0.18 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1a2738, roughness: 0.12, metalness: 0.65 });
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.72, metalness: 0.1 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xfff3cc, emissive: 0xffe8a3, emissiveIntensity: 0.35, roughness: 0.2 });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0xd92626, emissive: 0xff2222, emissiveIntensity: 0.5, roughness: 0.2 });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.62, 4.15), bodyMat);
    chassis.position.y = 0.64;
    chassis.castShadow = true;
    chassis.receiveShadow = true;

    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.56, 2.05), glassMat);
    cabin.position.set(0, 1.18, -0.12);
    cabin.castShadow = true;

    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.14, 1.85), roofMat);
    roof.position.set(0, 1.50, -0.12);

    // Side stripe / checker accent
    const stripeMat = new THREE.MeshStandardMaterial({ color: isPolice ? 0xf0f4f8 : 0x1b1e24, roughness: 0.3 });
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.96, 0.14, 3.65), stripeMat);
    stripe.position.set(0, 0.66, 0);

    // Headlights & taillights
    const hlL = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.18, 0.08), headMat);
    hlL.position.set(-0.62, 0.68, 2.08);
    const hlR = hlL.clone();
    hlR.position.x = 0.62;
    const tlL = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.16, 0.08), tailMat);
    tlL.position.set(-0.62, 0.68, -2.08);
    const tlR = tlL.clone();
    tlR.position.x = 0.62;

    root.add(chassis, cabin, roof, stripe, hlL, hlR, tlL, tlR);

    // 4 spinning wheels
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 12);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheels = [];
    for (const [wx, wz] of [[-0.96, 1.24], [0.96, 1.24], [-0.96, -1.24], [0.96, -1.24]]) {
      const w = new THREE.Mesh(wheelGeo, wheelMat);
      w.position.set(wx, 0.36, wz);
      root.add(w);
      wheels.push(w);
    }

    // Lightbar (police) or roof sign (taxi)
    let sirenL = null;
    let sirenR = null;
    if (isPolice) {
      sirenL = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.16, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xff2233, emissive: 0xff1122, emissiveIntensity: 1.6 }),
      );
      sirenL.position.set(-0.28, 1.64, -0.05);
      sirenR = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.16, 0.24),
        new THREE.MeshStandardMaterial({ color: 0x2288ff, emissive: 0x1177ff, emissiveIntensity: 1.6 }),
      );
      sirenR.position.set(0.28, 1.64, -0.05);
      root.add(sirenL, sirenR);
    } else {
      const sign = new THREE.Mesh(
        new THREE.BoxGeometry(0.58, 0.20, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xfff0a0, emissive: 0xffd24d, emissiveIntensity: 0.9 }),
      );
      sign.position.set(0, 1.66, -0.05);
      root.add(sign);
    }

    return { root, wheels, headMat, tailMat, sirenL, sirenR, isPolice };
  }

  /** Registers an AI vehicle following a closed waypoint loop `[[x, z], ...]`. */
  spawnAgent({ kind = "taxi", route, speed = 8.5, startProgress = 0, mesh = null } = {}) {
    if (!route || route.length < 2) return null;
    const built = mesh ? { root: mesh, wheels: [], headMat: null, tailMat: null, sirenL: null, sirenR: null, isPolice: kind === "police" } : this.createLegoCarMesh(kind);
    this.group.add(built.root);

    // Precompute segment lengths for uniform progress parameterization
    const segLens = [];
    let totalLen = 0;
    for (let i = 0; i < route.length; i++) {
      const a = route[i];
      const b = route[(i + 1) % route.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      segLens.push(len);
      totalLen += len;
    }

    const agent = {
      id: `traffic_${this.agents.length}`,
      kind,
      ...built,
      route,
      segLens,
      totalLen: Math.max(1, totalLen),
      dist: ((startProgress % 1) + 1) % 1 * Math.max(1, totalLen),
      targetSpeed: speed,
      speed,
      yaw: 0,
      wheelSpin: 0,
      sirenPhase: Math.random() * Math.PI * 2,
      hornCooldown: 0,
      braking: false,
    };
    this._placeAtDist(agent, agent.dist, null);
    this.agents.push(agent);
    return agent;
  }

  /**
   * Replaces a procedural traffic car visual with a real rigged GLB model while preserving
   * route state, braking, sirens, and smooth bone-based wheel spinning.
   */
  replaceAgentVisual(agent, {
    visualRoot,
    wheelBones = [],
    headMat = null,
    tailMat = null,
    sirenL = null,
    sirenR = null,
  }) {
    if (!agent || !visualRoot) return;
    while (agent.root.children.length > 0) {
      agent.root.remove(agent.root.children[0]);
    }
    agent.root.add(visualRoot);
    agent.wheels = [];
    agent.wheelBones = wheelBones.map((wb) => ({
      bone: wb.bone,
      restQ: wb.bone.quaternion.clone(),
      axis: wb.axis || new THREE.Vector3(0, 1, 0),
      sign: wb.sign ?? 1,
    }));
    if (headMat) agent.headMat = headMat;
    if (tailMat) agent.tailMat = tailMat;
    if (sirenL) agent.sirenL = sirenL;
    if (sirenR) agent.sirenR = sirenR;
    this.setNightMode(this._night);
  }

  _sampleRoute(agent, dist, out) {
    let rem = ((dist % agent.totalLen) + agent.totalLen) % agent.totalLen;
    for (let i = 0; i < agent.route.length; i++) {
      const len = agent.segLens[i];
      if (rem <= len || i === agent.route.length - 1) {
        const a = agent.route[i];
        const b = agent.route[(i + 1) % agent.route.length];
        const t = len > 1e-4 ? rem / len : 0;
        out.x = a[0] + (b[0] - a[0]) * t;
        out.z = a[1] + (b[1] - a[1]) * t;
        out.yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
        return out;
      }
      rem -= len;
    }
    return out;
  }

  _placeAtDist(agent, dist, sampleGround) {
    const pt = this._sampleRoute(agent, dist, _vA);
    const y = sampleGround ? Math.max(0.0, sampleGround(pt.x, 1.5, pt.z, 1.0)) : 0;
    agent.root.position.set(pt.x, y + 0.02, pt.z);
    agent.yaw = pt.yaw;
    agent.root.rotation.y = agent.yaw;
  }

  setNightMode(isNight) {
    this._night = !!isNight;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.headMat) a.headMat.emissiveIntensity = isNight ? 2.4 : 0.35;
      if (a.tailMat) a.tailMat.emissiveIntensity = isNight ? 1.8 : 0.5;
    }
  }

  update(dt, { sampleGround = null, obstacles = [] } = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      if (a.hornCooldown > 0) a.hornCooldown = Math.max(0, a.hornCooldown - safeDt);

      const pos = a.root.position;
      const fwdX = Math.sin(a.yaw);
      const fwdZ = Math.cos(a.yaw);

      // Check proximity ahead against player, driven vehicles, and other traffic cars
      let blocked = false;
      for (let j = 0; j < obstacles.length; j++) {
        const ob = obstacles[j];
        if (!ob) continue;
        const dx = ob.x - pos.x;
        const dz = ob.z - pos.z;
        const fwdDot = dx * fwdX + dz * fwdZ;
        const lat = Math.abs(dx * fwdZ - dz * fwdX);
        if (fwdDot > 0.8 && fwdDot < 9.5 && lat < 2.6 && Math.abs((ob.y ?? 0) - pos.y) < 3.0) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        for (let j = 0; j < this.agents.length; j++) {
          if (i === j) continue;
          const other = this.agents[j].root.position;
          const dx = other.x - pos.x;
          const dz = other.z - pos.z;
          const fwdDot = dx * fwdX + dz * fwdZ;
          const lat = Math.abs(dx * fwdZ - dz * fwdX);
          if (fwdDot > 0.6 && fwdDot < 9.5 && lat < 3.0) {
            blocked = true;
            break;
          }
        }
      }

      if (blocked && !a.braking && a.hornCooldown <= 0 && a.speed > 2.5) {
        a.hornCooldown = 5.0;
        this.onHorn?.(a);
      }
      a.braking = blocked;
      const desiredSpd = blocked ? 0 : a.targetSpeed;
      a.speed += (desiredSpd - a.speed) * Math.min(1, (blocked ? 9.0 : 3.0) * safeDt);
      if (blocked && a.speed < 0.08) a.speed = 0;

      a.dist = (a.dist + a.speed * safeDt) % a.totalLen;
      const pt = this._sampleRoute(a, a.dist, _vA);
      const gy = sampleGround ? Math.max(0.0, sampleGround(pt.x, pos.y + 1.2, pt.z, 1.0)) : 0;
      pos.x = pt.x;
      pos.z = pt.z;
      pos.y += (gy + 0.02 - pos.y) * Math.min(1, 14 * safeDt);

      let diff = pt.yaw - a.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      a.yaw += diff * Math.min(1, 7.5 * safeDt);
      a.root.rotation.y = a.yaw;

      // Spin wheels (procedural meshes OR real UE5 rigged wheel bones!) & flash police lightbar
      a.wheelSpin += (a.speed * safeDt) / 0.36;
      for (let w = 0; w < a.wheels.length; w++) {
        a.wheels[w].rotation.x = a.wheelSpin;
      }
      if (a.wheelBones && a.wheelBones.length > 0) {
        for (let w = 0; w < a.wheelBones.length; w++) {
          const wb = a.wheelBones[w];
          _qTmp.setFromAxisAngle(wb.axis, a.wheelSpin * wb.sign);
          wb.bone.quaternion.copy(wb.restQ).multiply(_qTmp);
        }
      }
      if (a.tailMat) {
        a.tailMat.emissiveIntensity = a.braking ? 3.2 : (this._night ? 1.8 : 0.5);
      }
      if (a.isPolice && a.sirenL && a.sirenR) {
        a.sirenPhase += safeDt * 11.0;
        const flash = Math.sin(a.sirenPhase) > 0;
        a.sirenL.material.emissiveIntensity = flash ? 3.2 : 0.25;
        a.sirenR.material.emissiveIntensity = flash ? 0.25 : 3.2;
      }
    }
  }
}
