// Distance-based LOD & frustum-aware skeletal animation throttler for ambient crowds, traffic & distant actors in 3a/3d.
// Keeps full 60+ FPS interpolation near the camera, steps distant rigs at reduced intervals, and skips offscreen/far rigs completely.
import * as THREE from "three";

const _frustum = new THREE.Frustum();
const _projScreenMat = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

export class CrowdLodScheduler {
  constructor({
    fullRateDist = 28,
    halfRateDist = 56,
    quarterRateDist = 92,
    cullDist = 135,
    boundRadius = 1.6,
  } = {}) {
    this.fullRateDist = fullRateDist;
    this.halfRateDist = halfRateDist;
    this.quarterRateDist = quarterRateDist;
    this.cullDist = cullDist;
    this.boundRadius = boundRadius;
    this._frameTick = 0;
  }

  /** Call once per frame with active `THREE.Camera` before evaluating entities. */
  beginFrame(camera) {
    this._frameTick = (this._frameTick + 1) & 0x3fffffff;
    if (camera) {
      _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMat);
    }
  }

  /**
   * Decides whether an entity at `position` (`THREE.Vector3`) should animate this frame and returns the effective `animDt`
   * (`0` if skipped/culled, `dt * stride` if throttled so animation speed stays 100% accurate!).
   */
  evaluate(position, focusPos, dt, index = 0, outState = null) {
    const dx = position.x - focusPos.x;
    const dz = position.z - focusPos.z;
    const dist = Math.hypot(dx, dz);

    if (dist > this.cullDist) {
      if (outState) { outState.visible = false; outState.animate = false; outState.animDt = 0; }
      return 0;
    }

    _sphere.center.copy(position);
    _sphere.center.y += 0.9;
    _sphere.radius = this.boundRadius;
    const inFrustum = _frustum.intersectsSphere(_sphere);

    if (!inFrustum && dist > this.fullRateDist * 0.65) {
      if (outState) { outState.visible = true; outState.animate = false; outState.animDt = 0; }
      return 0;
    }

    let stride = 1;
    if (dist > this.quarterRateDist) stride = 4;
    else if (dist > this.halfRateDist) stride = 2;

    const shouldStep = stride === 1 || ((this._frameTick + index) % stride === 0);
    const animDt = shouldStep ? dt * stride : 0;
    if (outState) { outState.visible = true; outState.animate = shouldStep; outState.animDt = animDt; }
    return animDt;
  }
}
