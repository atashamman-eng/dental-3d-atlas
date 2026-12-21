/* ==========================================================================
   Step 5: Anti-Fold Free-Form Sculpting Engine (v68)
   - Area-Averaged Brush Normal (prevents vertices collapsing/inverting on
     convex cusps during Cut — eliminates crumpled pits!)
   - Distance-Gated Stroke Spacing (no runaway deep holes on mobile drag)
   - Per-Stamp Depth Clamp (<= 0.14mm) + Automatic Micro-Relax Stabilizer
   - World-Axis Margin Lock + 3 Tips (Ball/Knife/Flat) + Back-Wall Guard
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import {
  scene,
  camera,
  renderer,
  controls,
  requestRender
} from '../core/camera.js';
import { syncAimUI } from './margin.js';
import {
  getActiveCrownMesh,
  detachCrownGizmo,
  buildVertexAdjacency,
  ensureUnmergedOuterShell
} from './crown.js';

const raycaster = new THREE.Raycaster();
const wallRaycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

const brushRing = new THREE.Mesh(
  new THREE.RingGeometry(0.86, 1.0, 32),
  new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.85,
    depthTest: false
  })
);
brushRing.visible = false;
brushRing.renderOrder = 999;
scene.add(brushRing);

let isDraggingStroke = false;
let snapshotTaken = false;
let lastLocalHit = null;
let lastWorldHit = null;
let brushTipShape = 'ball';   // 'ball' | 'knife' | 'flat'
let wallGuardEnabled = true;

export function initSculptModule() {
  bindSculptPointerEvents();
  bindSculptTabControls();
}

export function setMassBrushActive(active) {
  DESIGN_STATE.massBrushActive = Boolean(active);
  if (DESIGN_STATE.massBrushActive) {
    detachCrownGizmo();
  } else {
    brushRing.visible = false;
    lastLocalHit = null;
    lastWorldHit = null;
  }

  const btn = document.getElementById('btn-toggle-mass-brush');
  btn?.classList.toggle('active', DESIGN_STATE.massBrushActive);
  if (btn) {
    btn.textContent = DESIGN_STATE.massBrushActive
      ? '🟢 Free-Form Brush ON (Drag Surface / 📱 Aim)'
      : '🖌️ Activate Free-Form Brush (Touch / 📱 Aim)';
  }
  syncAimUI();
  requestRender();
}

export function getSculptAimStatus() {
  const mesh = getActiveCrownMesh();
  const active = DESIGN_STATE.currentWizardStep === 'sculpt' && DESIGN_STATE.massBrushActive && Boolean(mesh);
  let label = '🎯 Add Wax (+)';
  if (DESIGN_STATE.massBrushMode === 'remove') label = '➖ Cut Wax (−)';
  else if (DESIGN_STATE.massBrushMode === 'smooth') label = '〰 Smooth Here';
  else if (DESIGN_STATE.massBrushMode === 'relax') label = '✨ Relax Here';
  return { active, label };
}

export function applyManualMassAtCenterAim() {
  const mesh = getActiveCrownMesh();
  if (!mesh) return false;
  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(mesh, false);
  if (hits.length === 0) {
    showHintBanner('⚠️ Crosshair (+) is not over the crown!', true, 2000);
    return true;
  }
  snapshotTaken = false;
  lastLocalHit = null;
  lastWorldHit = null;
  applyDirectSculptStroke(mesh, hits[0], true);
  snapshotTaken = false;
  lastLocalHit = null;
  lastWorldHit = null;
  return true;
}

function measureBackWallThicknessLocal(mesh, localHit, hitLocalNorm) {
  const worldMat = mesh.matrixWorld;
  const worldHit = localHit.clone().applyMatrix4(worldMat);
  const normMat = new THREE.Matrix3().getNormalMatrix(worldMat);
  const worldNorm = hitLocalNorm.clone().applyMatrix3(normMat).normalize();
  const inwardDir = worldNorm.clone().negate();

  const ref = Math.abs(inwardDir.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, inwardDir).normalize();
  const v = new THREE.Vector3().crossVectors(inwardDir, u).normalize();

  const mm = DESIGN_STATE.mmScale || 1.0;
  const origin = worldHit.clone().addScaledVector(inwardDir, 0.05 * mm);

  const dirs = [inwardDir];
  const sinA = Math.sin(0.38), cosA = Math.cos(0.38);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    dirs.push(
      inwardDir.clone().multiplyScalar(cosA)
        .addScaledVector(u, Math.cos(a) * sinA)
        .addScaledVector(v, Math.sin(a) * sinA)
        .normalize()
    );
  }

  let minWallMm = Infinity;
  for (let i = 0; i < dirs.length; i++) {
    wallRaycaster.set(origin, dirs[i]);
    wallRaycaster.near = 0.04 * mm;
    wallRaycaster.far = 10.0 * mm;
    const hits = wallRaycaster.intersectObject(mesh, false);
    if (hits.length > 0) {
      const dMm = (hits[0].distance + 0.05 * mm) / mm;
      if (dMm < minWallMm) minWallMm = dMm;
    }
  }

  if (DESIGN_STATE.prepMesh) {
    wallRaycaster.set(origin, inwardDir);
    wallRaycaster.near = 0.01 * mm;
    wallRaycaster.far = 8.0 * mm;
    const prepHits = wallRaycaster.intersectObject(DESIGN_STATE.prepMesh, false);
    if (prepHits.length > 0) {
      const dMm = (prepHits[0].distance + 0.05 * mm) / mm;
      if (dMm < minWallMm) minWallMm = dMm;
    }
  }

  return minWallMm;
}

function evaluateTipWeight(vx, vy, vz, cx, cy, cz, localRadius, strokeDir, hitNorm) {
  const dx = vx - cx, dy = vy - cy, dz = vz - cz;

  if (brushTipShape === 'knife' && strokeDir) {
    const along = dx * strokeDir.x + dy * strokeDir.y + dz * strokeDir.z;
    const bx = hitNorm.y * strokeDir.z - hitNorm.z * strokeDir.y;
    const by = hitNorm.z * strokeDir.x - hitNorm.x * strokeDir.z;
    const bz = hitNorm.x * strokeDir.y - hitNorm.y * strokeDir.x;
    const across = dx * bx + dy * by + dz * bz;
    const normalComp = dx * hitNorm.x + dy * hitNorm.y + dz * hitNorm.z;

    const rx = localRadius * 1.12;
    const ry = localRadius * 0.42;
    const rz = localRadius * 0.85;
    const q = (along / rx) ** 2 + (across / ry) ** 2 + (normalComp / rz) ** 2;
    if (q >= 1.0) return 0;
    const t = 1.0 - Math.sqrt(q);
    return t * t * (3.0 - 2.0 * t);
  }

  const dSq = dx * dx + dy * dy + dz * dz;
  const rSq = localRadius * localRadius;
  if (dSq >= rSq) return 0;
  const u = Math.sqrt(dSq) / localRadius;

  if (brushTipShape === 'flat') {
    if (u <= 0.55) return 1.0;
    const t = 1.0 - (u - 0.55) / 0.45;
    return t * t * (3.0 - 2.0 * t);
  }

  // Smooth C² quintic falloff (silky soft edges with zero sharp rings)
  const t = 1.0 - u;
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

function applyDirectSculptStroke(mesh, hitInfo, forceStamp = false) {
  if (!mesh || !hitInfo) return;

  const mm = DESIGN_STATE.mmScale || 1.0;

  // Distance-gated stroke spacing: prevents holding/slowly dragging finger from drilling deep pits
  const minStepWorld = Math.max(0.22 * mm, DESIGN_STATE.massBrushRadiusMm * 0.24 * mm);
  if (!forceStamp && lastWorldHit && hitInfo.point.distanceTo(lastWorldHit) < minStepWorld) {
    return;
  }

  if (mesh.userData?.hollowMerged) {
    ensureUnmergedOuterShell(mesh);
    showHintBanner('🔓 Unmerged outer shell for sculpting — re-merge in Step 7', true, 2400);
  }

  const geo = mesh.geometry;
  const pos = geo?.attributes?.position;
  const norm = geo?.attributes?.normal;
  if (!pos || !norm) return;

  if (!snapshotTaken) {
    if (!mesh.userData.undoStack) mesh.userData.undoStack = [];
    mesh.userData.undoStack.push(new Float32Array(pos.array));
    if (mesh.userData.undoStack.length > 16) mesh.userData.undoStack.shift();
    snapshotTaken = true;
  }

  if (!mesh.userData.neighbors && geo.index) {
    mesh.userData.neighbors = buildVertexAdjacency(geo);
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld;
  const invMat = worldMat.clone().invert();
  const localHit = hitInfo.point.clone().applyMatrix4(invMat);

  const hitLocalNorm = hitInfo.face
    ? hitInfo.face.normal.clone().normalize()
    : new THREE.Vector3(0, 1, 0);

  let strokeDir = null;
  if (lastLocalHit && lastLocalHit.distanceToSquared(localHit) > 1e-5) {
    strokeDir = localHit.clone().sub(lastLocalHit);
    strokeDir.addScaledVector(hitLocalNorm, -strokeDir.dot(hitLocalNorm));
    if (strokeDir.lengthSq() > 1e-6) strokeDir.normalize();
    else strokeDir = null;
  }
  if (!strokeDir) {
    const camRightLocal = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
      .transformDirection(invMat);
    camRightLocal.addScaledVector(hitLocalNorm, -camRightLocal.dot(hitLocalNorm));
    strokeDir = camRightLocal.lengthSq() > 1e-6 ? camRightLocal.normalize() : new THREE.Vector3(1, 0, 0);
  }

  const avgScale = (Math.abs(mesh.scale.x) + Math.abs(mesh.scale.y) + Math.abs(mesh.scale.z)) / 3;
  const localRadius = DESIGN_STATE.massBrushRadiusMm / Math.max(0.05, avgScale);
  // Gentle, controllable clinical wax removal/addition step (capped <= 0.14mm per stamp)
  const rawDeltaMm = Math.min(0.14, DESIGN_STATE.massBrushStrengthMm * 0.11);
  let localDelta = (rawDeltaMm * mm) / Math.max(0.05, avgScale);
  const mode = DESIGN_STATE.massBrushMode;

  if (mode === 'remove' && wallGuardEnabled) {
    const wallMm = measureBackWallThicknessLocal(mesh, localHit, hitLocalNorm);
    const minSafeWall = Math.max(0.45, (DESIGN_STATE.params.minThickness || 0.60) + 0.08);
    if (wallMm <= minSafeWall) {
      showHintBanner(`🛡️ <b>Wall Guard Stop!</b> Thickness at limit (${wallMm.toFixed(2)} mm)`, true, 1400);
      lastLocalHit = localHit.clone();
      lastWorldHit = hitInfo.point.clone();
      return;
    }
    if (Number.isFinite(wallMm)) {
      const maxStepLocal = ((wallMm - minSafeWall) * 0.35 * mm) / Math.max(0.05, avgScale);
      localDelta = Math.min(localDelta, Math.max(0.004, maxStepLocal));
    }
  }

  // World-axis cervical margin lock (protects finish line collar)
  const upAxisWorld = (mesh.userData?.upAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const upAxisLocal = upAxisWorld.clone().transformDirection(invMat).normalize();

  let minProj = Infinity, maxProj = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const pr = pos.getX(i) * upAxisLocal.x + pos.getY(i) * upAxisLocal.y + pos.getZ(i) * upAxisLocal.z;
    if (pr < minProj) minProj = pr;
    if (pr > maxProj) maxProj = pr;
  }
  const spanProj = Math.max(1e-4, maxProj - minProj);
  const lockBand = minProj + spanProj * 0.13;
  const broadRadSq = (localRadius * 1.25) ** 2;

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  if (mode === 'add' || mode === 'remove') {
    const sign = mode === 'add' ? 1 : -1;

    // Pass 1: Collect brushed vertices & compute Area-Averaged Brush Normal
    // (Prevents inward normal convergence -> ZERO triangle folding or crumpled pits!)
    const affectedIdx = [];
    const affectedW = [];
    const avgNorm = new THREE.Vector3();

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const pr = v.dot(upAxisLocal);
      if (pr < lockBand) continue;
      if (v.distanceToSquared(localHit) > broadRadSq) continue;

      const w = evaluateTipWeight(v.x, v.y, v.z, localHit.x, localHit.y, localHit.z, localRadius, strokeDir, hitLocalNorm);
      if (w <= 1e-4) continue;

      const marginGuard = Math.min(1.0, (pr - lockBand) / (spanProj * 0.12));
      const effW = w * marginGuard;
      n.fromBufferAttribute(norm, i);
      // Only include vertices facing the same hemisphere as the brush hit (protects opposite thin walls)
      if (n.dot(hitLocalNorm) < 0.05) continue;

      avgNorm.addScaledVector(n, effW);
      affectedIdx.push(i);
      affectedW.push(effW);
    }

    if (affectedIdx.length > 0) {
      if (avgNorm.lengthSq() > 1e-6) avgNorm.normalize();
      else avgNorm.copy(hitLocalNorm);

      // Unified brush displacement direction (82% area-average + 18% hit face normal)
      const unifiedDir = avgNorm.clone().multiplyScalar(0.82).addScaledVector(hitLocalNorm, 0.18).normalize();

      // Pass 2: Smooth parallel displacement along unifiedDir
      for (let k = 0; k < affectedIdx.length; k++) {
        const i = affectedIdx[k];
        const effW = affectedW[k];
        v.fromBufferAttribute(pos, i);
        v.addScaledVector(unifiedDir, sign * localDelta * effW);
        pos.setXYZ(i, v.x, v.y, v.z);
      }

      // Pass 3: Automatic Micro-Relax Stabilizer (keeps triangles silky smooth, prevents creases)
      const neighbors = mesh.userData.neighbors;
      if (neighbors) {
        const snap = new Float32Array(pos.array);
        const relaxAmt = mode === 'remove' ? 0.20 : 0.14;
        for (let k = 0; k < affectedIdx.length; k++) {
          const i = affectedIdx[k];
          const nbrs = neighbors[i];
          if (!nbrs || nbrs.length === 0) continue;
          let ax = 0, ay = 0, az = 0;
          for (let j = 0; j < nbrs.length; j++) {
            const j3 = nbrs[j] * 3;
            ax += snap[j3]; ay += snap[j3 + 1]; az += snap[j3 + 2];
          }
          ax /= nbrs.length; ay /= nbrs.length; az /= nbrs.length;
          const i3 = i * 3;
          const rw = affectedW[k] * relaxAmt;
          pos.setXYZ(
            i,
            snap[i3] + (ax - snap[i3]) * rw,
            snap[i3 + 1] + (ay - snap[i3 + 1]) * rw,
            snap[i3 + 2] + (az - snap[i3 + 2]) * rw
          );
        }
      }
    }
  } else if (mode === 'smooth' || mode === 'relax') {
    const neighbors = mesh.userData.neighbors;
    const snap = new Float32Array(pos.array);
    const alpha = Math.min(0.45, DESIGN_STATE.massBrushStrengthMm * 0.95);

    const laplaceTarget = new Float32Array(pos.array);
    const activeIndices = [];
    const activeWeights = [];

    for (let i = 0; i < pos.count; i++) {
      const i3 = i * 3;
      const vx = snap[i3], vy = snap[i3 + 1], vz = snap[i3 + 2];
      const pr = vx * upAxisLocal.x + vy * upAxisLocal.y + vz * upAxisLocal.z;
      if (pr < lockBand) continue;

      const bdx = vx - localHit.x, bdy = vy - localHit.y, bdz = vz - localHit.z;
      if (bdx * bdx + bdy * bdy + bdz * bdz > broadRadSq) continue;

      const w = evaluateTipWeight(vx, vy, vz, localHit.x, localHit.y, localHit.z, localRadius, strokeDir, hitLocalNorm);
      if (w <= 1e-4) continue;

      const nbrs = neighbors ? neighbors[i] : null;
      if (!nbrs || nbrs.length === 0) continue;

      let ax = 0, ay = 0, az = 0;
      for (let k = 0; k < nbrs.length; k++) {
        const j3 = nbrs[k] * 3;
        ax += snap[j3]; ay += snap[j3 + 1]; az += snap[j3 + 2];
      }
      ax /= nbrs.length; ay /= nbrs.length; az /= nbrs.length;

      const marginGuard = Math.min(1.0, (pr - lockBand) / (spanProj * 0.12));
      const effW = w * alpha * marginGuard;

      if (mode === 'relax') {
        n.fromBufferAttribute(norm, i).normalize();
        const dispN = (ax - vx) * n.x + (ay - vy) * n.y + (az - vz) * n.z;
        pos.setXYZ(
          i,
          vx + n.x * dispN * effW,
          vy + n.y * dispN * effW,
          vz + n.z * dispN * effW
        );
      } else {
        laplaceTarget[i3] = vx + (ax - vx) * effW;
        laplaceTarget[i3 + 1] = vy + (ay - vy) * effW;
        laplaceTarget[i3 + 2] = vz + (az - vz) * effW;
        activeIndices.push(i);
        activeWeights.push(effW);
      }
    }

    if (mode === 'smooth' && activeIndices.length > 0) {
      for (let idx = 0; idx < activeIndices.length; idx++) {
        const i = activeIndices[idx];
        const i3 = i * 3;
        const nbrs = neighbors[i];
        let ax = 0, ay = 0, az = 0;
        for (let k = 0; k < nbrs.length; k++) {
          const j3 = nbrs[k] * 3;
          ax += laplaceTarget[j3]; ay += laplaceTarget[j3 + 1]; az += laplaceTarget[j3 + 2];
        }
        ax /= nbrs.length; ay /= nbrs.length; az /= nbrs.length;
        const back = -0.32 * activeWeights[idx];
        pos.setXYZ(
          i,
          laplaceTarget[i3] + (ax - laplaceTarget[i3]) * back,
          laplaceTarget[i3 + 1] + (ay - laplaceTarget[i3 + 1]) * back,
          laplaceTarget[i3 + 2] + (az - laplaceTarget[i3 + 2]) * back
        );
      }
    }
  }

  lastLocalHit = localHit.clone();
  lastWorldHit = hitInfo.point.clone();
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  mesh.userData.thicknessChecked = false;
  requestRender();
}

function bindSculptPointerEvents() {
  const domEl = renderer.domElement;

  function updateNDC(e) {
    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || DESIGN_STATE.currentScreen !== 'cad') return;
    if (!DESIGN_STATE.massBrushActive || DESIGN_STATE.currentWizardStep !== 'sculpt') return;
    const mesh = getActiveCrownMesh();
    if (!mesh) return;

    updateNDC(e);
    raycaster.setFromCamera(pointerNDC, camera);
    const hits = raycaster.intersectObject(mesh, false);
    if (hits.length > 0) {
      isDraggingStroke = true;
      snapshotTaken = false;
      lastLocalHit = null;
      lastWorldHit = null;
      controls.enabled = false;
      applyDirectSculptStroke(mesh, hits[0], true);
      e.stopImmediatePropagation();
    }
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (!DESIGN_STATE.massBrushActive || DESIGN_STATE.currentWizardStep !== 'sculpt') {
      brushRing.visible = false;
      return;
    }
    const mesh = getActiveCrownMesh();
    if (!mesh) return;

    updateNDC(e);
    raycaster.setFromCamera(pointerNDC, camera);
    const hits = raycaster.intersectObject(mesh, false);
    if (hits.length > 0) {
      brushRing.visible = true;
      brushRing.position.copy(hits[0].point);
      if (hits[0].face) {
        const wNorm = hits[0].face.normal.clone().transformDirection(mesh.matrixWorld);
        brushRing.lookAt(hits[0].point.clone().add(wNorm));
      }
      brushRing.scale.set(
        DESIGN_STATE.massBrushRadiusMm * (brushTipShape === 'knife' ? 1.12 : 1.0),
        DESIGN_STATE.massBrushRadiusMm * (brushTipShape === 'knife' ? 0.42 : 1.0),
        1
      );
      if (isDraggingStroke) applyDirectSculptStroke(mesh, hits[0], false);
      requestRender();
    } else if (!isDraggingStroke) {
      brushRing.visible = false;
    }
  }, true);

  const endStroke = () => {
    if (isDraggingStroke) {
      isDraggingStroke = false;
      snapshotTaken = false;
      lastLocalHit = null;
      lastWorldHit = null;
      controls.enabled = true;
    }
  };
  window.addEventListener('pointerup', endStroke, true);
  window.addEventListener('pointercancel', endStroke, true);
}

function bindSculptTabControls() {
  document.getElementById('btn-toggle-mass-brush')?.addEventListener('click', () => {
    setMassBrushActive(!DESIGN_STATE.massBrushActive);
  });

  document.querySelectorAll('#step-pane-sculpt [data-brush]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-sculpt [data-brush]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      DESIGN_STATE.massBrushMode = btn.dataset.brush || 'add';
      setMassBrushActive(true);
    });
  });

  document.querySelectorAll('#step-pane-sculpt [data-tip]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-sculpt [data-tip]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      brushTipShape = btn.dataset.tip || 'ball';
      const names = { ball: '⚪ Ball Tip', knife: '🔪 Knife Blade Tip', flat: '🛢️ Flat Cylinder Tip' };
      showHintBanner(`Brush Tip: <b>${names[brushTipShape] || brushTipShape}</b>`, true, 1600);
    });
  });

  const wgBtn = document.getElementById('btn-wall-guard-toggle');
  wgBtn?.addEventListener('click', () => {
    wallGuardEnabled = !wallGuardEnabled;
    wgBtn.classList.toggle('active', wallGuardEnabled);
    wgBtn.textContent = wallGuardEnabled ? '🛡️ Wall Guard: ON' : '⚠️ Wall Guard: OFF';
  });

  document.getElementById('btn-undo-mass')?.addEventListener('click', () => {
    const mesh = getActiveCrownMesh();
    const stack = mesh?.userData?.undoStack;
    if (!stack || stack.length === 0) {
      showHintBanner('Nothing to undo', true, 1600);
      return;
    }
    const prev = stack.pop();
    if (prev.length !== mesh.geometry.attributes.position.array.length) {
      showHintBanner('⚠️ Undo snapshot belongs to pre-trim state', true, 2000);
      return;
    }
    mesh.geometry.attributes.position.array.set(prev);
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    requestRender();
    showHintBanner('↩ Undid last sculpt stroke', true, 1600);
  });

  document.getElementById('btn-clear-mass')?.addEventListener('click', () => {
    const mesh = getActiveCrownMesh();
    if (!mesh) return;
    ensureUnmergedOuterShell(mesh);
    const curArr = mesh.geometry.attributes.position.array;
    const resetSrc = (mesh.userData.adaptedBasePositions && mesh.userData.adaptedBasePositions.length === curArr.length)
      ? mesh.userData.adaptedBasePositions
      : (mesh.userData.basePositions && mesh.userData.basePositions.length === curArr.length ? mesh.userData.basePositions : null);
    if (!resetSrc) return;
    mesh.userData.undoStack.push(new Float32Array(curArr));
    curArr.set(resetSrc);
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    requestRender();
    showHintBanner('⟲ Reset sculpt edits cleanly', true, 2200);
  });

  bindParamSlider('slider-mass-radius', 'val-mass-radius', DESIGN_STATE, 'massBrushRadiusMm', 'mm');
  bindParamSlider('slider-mass-strength', 'val-mass-strength', DESIGN_STATE, 'massBrushStrengthMm', '');
}
