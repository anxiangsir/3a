// Articulated Humanoid Ragdoll & Skeleton Bridge (`AvbdRagdollBridge`) built on `AvbdRigidWorld`:
//   - 11-body anatomical humanoid (pelvis, chest, head, upperArmL/R, forearmL/R, thighL/R, shinL/R)
//   - Cone-twist joint limits (`swingLimit`, `twistMin`, `twistMax`) preventing unnatural elbow/knee/neck hyperextension
//   - Active Ragdoll PD pose motor (`setMotorStrength`) for standing combat hit-stagger -> seamless knockout transition
//   - Direct synchronization with Three.js visual limb meshes or `THREE.Skeleton` bone transforms.
import * as THREE from "three";

export class AvbdRagdollBridge {
  constructor(world, {
    origin = [0, 0, 0],
    scale = 1.0,
    totalMass = 76.0,
    motorStiffness = 0,
    scene = null,
    primaryMaterial = null,
    accentMaterial = null,
    collisionGroupBase = 16,
  } = {}) {
    this.world = world;
    this.scale = scale;
    this.parts = {};
    this.joints = {};
    this.meshes = [];
    this.boneBindings = new Map(); // partName -> { bone, localOffsetQuat }

    const s = scale;
    const ox = origin[0], oy = origin[1], oz = origin[2];
    const matA = primaryMaterial || (scene ? new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.34, metalness: 0.72 }) : null);
    const matB = accentMaterial || (scene ? new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.48, metalness: 0.55 }) : null);

    const makePart = (name, cfg) => {
      let mesh = null;
      if (scene) {
        let geo;
        if (cfg.shape === "sphere") {
          geo = new THREE.SphereGeometry(cfg.radius, 18, 14);
        } else if (cfg.shape === "capsule") {
          geo = new THREE.CapsuleGeometry(cfg.radius, cfg.halfHeight * 2, 10, 16);
        } else {
          geo = new THREE.BoxGeometry(cfg.halfExtents[0] * 2, cfg.halfExtents[1] * 2, cfg.halfExtents[2] * 2);
        }
        mesh = new THREE.Mesh(geo, cfg.accent ? matB : matA);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.userData.ownGeo = true;
        scene.add(mesh);
        this.meshes.push(mesh);
      }

      const body = world.addBody({
        shape: cfg.shape,
        position: [ox + cfg.pos[0] * s, oy + cfg.pos[1] * s, oz + cfg.pos[2] * s],
        quaternion: cfg.quat || [0, 0, 0, 1],
        halfExtents: cfg.halfExtents ? cfg.halfExtents.map((v) => v * s) : undefined,
        radius: (cfg.radius ?? 0.1) * s,
        halfHeight: (cfg.halfHeight ?? 0.2) * s,
        mass: totalMass * cfg.massShare,
        friction: 0.65,
        restitution: 0.05,
        linearDamping: 0.12,
        angularDamping: 0.45,
        collisionGroup: cfg.group,
        collisionMask: cfg.mask,
        mesh,
      });
      this.parts[name] = body;
      return body;
    };

    // Collision bitmasks so parent-child adjacent limbs never fight their shared joint socket,
    // while arms/legs still collide with ground, environment (group 1), and opposite limbs!
    const ENV = 1;
    const G_PELVIS = collisionGroupBase;
    const G_CHEST = collisionGroupBase << 1;
    const G_HEAD = collisionGroupBase << 2;
    const G_UARM_L = collisionGroupBase << 3;
    const G_FARM_L = collisionGroupBase << 4;
    const G_UARM_R = collisionGroupBase << 5;
    const G_FARM_R = collisionGroupBase << 6;
    const G_THIGH_L = collisionGroupBase << 7;
    const G_SHIN_L = collisionGroupBase << 8;
    const G_THIGH_R = collisionGroupBase << 9;
    const G_SHIN_R = collisionGroupBase << 10;
    const ALL = ENV | G_PELVIS | G_CHEST | G_HEAD | G_UARM_L | G_FARM_L | G_UARM_R | G_FARM_R | G_THIGH_L | G_SHIN_L | G_THIGH_R | G_SHIN_R;

    const pelvis = makePart("pelvis", {
      shape: "box", pos: [0, 0.94, 0], halfExtents: [0.16, 0.10, 0.11], massShare: 0.16,
      group: G_PELVIS, mask: ALL & ~(G_CHEST | G_THIGH_L | G_THIGH_R), accent: true,
    });
    const chest = makePart("chest", {
      shape: "box", pos: [0, 1.28, 0], halfExtents: [0.18, 0.21, 0.12], massShare: 0.28,
      group: G_CHEST, mask: ALL & ~(G_PELVIS | G_HEAD | G_UARM_L | G_UARM_R),
    });
    const head = makePart("head", {
      shape: "sphere", pos: [0, 1.66, 0], radius: 0.12, massShare: 0.08,
      group: G_HEAD, mask: ALL & ~G_CHEST,
    });

    // Arms (vertical hanging pose at sides for clean anatomical rest quaternion = identity)
    const upperArmL = makePart("upperArmL", {
      shape: "capsule", pos: [-0.27, 1.32, 0], radius: 0.058, halfHeight: 0.12, massShare: 0.04,
      group: G_UARM_L, mask: ALL & ~(G_CHEST | G_FARM_L), accent: true,
    });
    const forearmL = makePart("forearmL", {
      shape: "capsule", pos: [-0.27, 0.99, 0], radius: 0.048, halfHeight: 0.12, massShare: 0.03,
      group: G_FARM_L, mask: ALL & ~G_UARM_L,
    });
    const upperArmR = makePart("upperArmR", {
      shape: "capsule", pos: [0.27, 1.32, 0], radius: 0.058, halfHeight: 0.12, massShare: 0.04,
      group: G_UARM_R, mask: ALL & ~(G_CHEST | G_FARM_R), accent: true,
    });
    const forearmR = makePart("forearmR", {
      shape: "capsule", pos: [0.27, 0.99, 0], radius: 0.048, halfHeight: 0.12, massShare: 0.03,
      group: G_FARM_R, mask: ALL & ~G_UARM_R,
    });

    // Legs
    const thighL = makePart("thighL", {
      shape: "capsule", pos: [-0.11, 0.64, 0], radius: 0.075, halfHeight: 0.15, massShare: 0.11,
      group: G_THIGH_L, mask: ALL & ~(G_PELVIS | G_SHIN_L), accent: true,
    });
    const shinL = makePart("shinL", {
      shape: "capsule", pos: [-0.11, 0.24, 0], radius: 0.062, halfHeight: 0.16, massShare: 0.06,
      group: G_SHIN_L, mask: ALL & ~G_THIGH_L,
    });
    const thighR = makePart("thighR", {
      shape: "capsule", pos: [0.11, 0.64, 0], radius: 0.075, halfHeight: 0.15, massShare: 0.11,
      group: G_THIGH_R, mask: ALL & ~(G_PELVIS | G_SHIN_R), accent: true,
    });
    const shinR = makePart("shinR", {
      shape: "capsule", pos: [0.11, 0.24, 0], radius: 0.062, halfHeight: 0.16, massShare: 0.06,
      group: G_SHIN_R, mask: ALL & ~G_THIGH_R,
    });

    const link = (name, a, b, anchorA, anchorB, swingDeg, twistMinDeg, twistMaxDeg, motorMul = 1) => {
      const deg = Math.PI / 180;
      const j = world.addJoint({
        bodyA: a,
        bodyB: b,
        anchorA: anchorA.map((v) => v * s),
        anchorB: anchorB.map((v) => v * s),
        swingLimit: swingDeg * deg,
        twistMin: twistMinDeg * deg,
        twistMax: twistMaxDeg * deg,
        motorStiffness: motorStiffness * motorMul,
      });
      this.joints[name] = j;
      return j;
    };

    // Anatomical Swing-Twist Cone Limits
    link("spine", pelvis, chest, [0, 0.11, 0], [0, -0.22, 0], 32, -28, 28, 1.4);
    link("neck", chest, head, [0, 0.23, 0], [0, -0.13, 0], 38, -45, 45, 0.8);
    link("shoulderL", chest, upperArmL, [-0.21, 0.18, 0], [0, 0.15, 0], 75, -50, 65, 0.7);
    link("elbowL", upperArmL, forearmL, [0, -0.17, 0], [0, 0.16, 0], 55, -15, 15, 0.5);
    link("shoulderR", chest, upperArmR, [0.21, 0.18, 0], [0, 0.15, 0], 75, -65, 50, 0.7);
    link("elbowR", upperArmR, forearmR, [0, -0.17, 0], [0, 0.16, 0], 55, -15, 15, 0.5);
    link("hipL", pelvis, thighL, [-0.11, -0.09, 0], [0, 0.21, 0], 55, -25, 25, 1.2);
    link("kneeL", thighL, shinL, [0, -0.20, 0], [0, 0.20, 0], 58, -10, 10, 1.0);
    link("hipR", pelvis, thighR, [0.11, -0.09, 0], [0, 0.21, 0], 55, -25, 25, 1.2);
    link("kneeR", thighR, shinR, [0, -0.20, 0], [0, 0.20, 0], 58, -10, 10, 1.0);

    world.syncMeshes();
  }

  /** Adjusts Active Ragdoll joint PD motor stiffness (`0` = pure limp ragdoll, `60..220` = tense standing balance). */
  setMotorStrength(stiffness) {
    for (const [k, j] of Object.entries(this.joints)) {
      const mul = k === "spine" ? 1.4 : k.startsWith("hip") ? 1.2 : 0.8;
      j.motorStiffness = Math.max(0, stiffness * mul);
    }
  }

  /** Applies a combat weapon/explosion impulse to a named limb (`"chest"`, `"head"`, `"pelvis"`, etc.) and optionally drops motor strength. */
  applyCombatHit(partName = "chest", impulse = [0, 80, -320], { goLimp = true } = {}) {
    if (goLimp) this.setMotorStrength(0);
    const target = this.parts[partName] || this.parts.chest;
    this.world.applyImpulse(target, impulse[0], impulse[1], impulse[2]);
  }

  /** Binds a `THREE.Object3D` / `THREE.Bone` map so ragdoll bodies drive a rigged character mesh. */
  bindSkeletonBones(boneMap) {
    for (const [partName, bone] of Object.entries(boneMap || {})) {
      if (this.parts[partName] && bone) {
        this.boneBindings.set(partName, bone);
      }
    }
  }

  /** Copies world transforms of ragdoll parts onto bound skeleton bones. */
  syncSkeleton() {
    if (this.boneBindings.size === 0) return;
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const parentInv = new THREE.Matrix4();
    const worldMat = new THREE.Matrix4();
    const scaleOne = new THREE.Vector3(1, 1, 1);

    for (const [partName, bone] of this.boneBindings.entries()) {
      const body = this.parts[partName];
      p.set(body.px, body.py, body.pz);
      q.set(body.qx, body.qy, body.qz, body.qw);
      worldMat.compose(p, q, scaleOne);
      if (bone.parent) {
        bone.parent.updateWorldMatrix(true, false);
        parentInv.copy(bone.parent.matrixWorld).invert();
        worldMat.premultiply(parentInv);
      }
      worldMat.decompose(bone.position, bone.quaternion, bone.scale);
    }
  }

  dispose() {
    for (const body of Object.values(this.parts)) {
      this.world.deactivateBody(body);
    }
    for (const m of this.meshes) {
      m.removeFromParent();
      m.geometry?.dispose();
    }
    this.meshes.length = 0;
  }
}
