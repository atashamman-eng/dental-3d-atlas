/* ==========================================================================
   Step 5: Tear-Free Free-Form Sculpting Module (Add / Cut / Laplacian Smooth)
   on Welded Indexed .GLB Crown Vertices with Cervical Margin-Lock & Mobile Aim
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
  buildVertexAdjacency
} from './crown.js';

const raycaster = new THREE.Raycaster();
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
  applyDirectSculptStroke(mesh, hits[0]);
  snapshotTaken = false;
  return true;
}

/**
 * Smooth continuous clay sculpting on the welded indexed mesh:
 * - Add / Cut pushes along a blended surface+hit normal (prevents spikes & self-folds)
 * - Smooth uses genuine 1-ring topological Laplacian averaging across shared neighbors
 * - Cervical finish line stays locked
 */
function applyDirectSculptStroke(mesh, hitInfo) {
  const geo = mesh?.geometry;
  const pos = geo?.attributes?.position;
  const norm = geo?.attributes?.normal;
  if (!pos || !norm || !hitInfo) return;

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
  const invMat = mesh.matrixWorld.clone().invert();
  const localHit = hitInfo.point.clone().applyMatrix4(invMat);

  // Average hit normal in local space for stable, spike-free wax addition/removal
  const hitLocalNorm = hitInfo.face
    ? hitInfo.face.normal.clone().normalize()
    : new THREE.Vector3(0, 1, 0);

  const avgScale = (Math.abs(mesh.scale.x) + Math.abs(mesh.scale.y) + Math.abs(mesh.scale.z)) / 3;
  const localRadius = DESIGN_STATE.massBrushRadiusMm / Math.max(0.05, avgScale);
  const rSq = localRadius * localRadius;
  const localDelta = (DESIGN_STATE.massBrushStrengthMm * 0.28) / Math.max(0.05, avgScale);

  if (!geo.boundingBox) geo.computeBoundingBox();
  const minY = geo.boundingBox.min.y;
  const spanY = Math.max(1e-4, geo.boundingBox.max.y - minY);
  const lockBand = minY + spanY * 0.14;

  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const mode = DESIGN_STATE.massBrushMode;

  if (mode === 'add' || mode === 'remove') {
    const sign = mode === 'add' ? 1 : -1;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      if (v.y < lockBand) continue;
      const dSq = v.distanceToSquared(localHit);
      if (dSq < rSq) {
        const t = 1.0 - Math.sqrt(dSq) / localRadius;
        const falloff = t * t * (3.0 - 2.0 * t);
        const marginGuard = Math.min(1.0, (v.y - lockBand) / (spanY * 0.12));

        n.fromBufferAttribute(norm, i).normalize();
        // Blend vertex normal (65%) with brush hit normal (35%) to avoid creases
        dir.copy(n).multiplyScalar(0.65).addScaledVector(hitLocalNorm, 0.35).normalize();
        v.addScaledVector(dir, sign * localDelta * falloff * marginGuard);
        pos.setXYZ(i, v.x, v.y, v.z);
      }
    }
  } else if (mode === 'smooth') {
    const neighbors = mesh.userData.neighbors;
    const snap = new Float32Array(pos.array);
    const alpha = Math.min(0.55, DESIGN_STATE.massBrushStrengthMm * 1.15);

    for (let i = 0; i < pos.count; i++) {
      const vx = snap[i * 3], vy = snap[i * 3 + 1], vz = snap[i * 3 + 2];
      if (vy < lockBand) continue;
      const dx = vx - localHit.x, dy = vy - localHit.y, dz = vz - localHit.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= rSq) continue;

      const nbrs = neighbors ? neighbors[i] : null;
      if (!nbrs || nbrs.length === 0) continue;

      let ax = 0, ay = 0, az = 0;
      for (let k = 0; k < nbrs.length; k++) {
        const j3 = nbrs[k] * 3;
        ax += snap[j3];
        ay += snap[j3 + 1];
        az += snap[j3 + 2];
      }
      ax /= nbrs.length;
      ay /= nbrs.length;
      az /= nbrs.length;

      const t = 1.0 - Math.sqrt(dSq) / localRadius;
      const marginGuard = Math.min(1.0, (vy - lockBand) / (spanY * 0.12));
      const w = t * t * alpha * marginGuard;

      pos.setXYZ(
        i,
        vx + (ax - vx) * w,
        vy + (ay - vy) * w,
        vz + (az - vz) * w
      );
    }
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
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
      controls.enabled = false;
      applyDirectSculptStroke(mesh, hits[0]);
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
      brushRing.scale.setScalar(DESIGN_STATE.massBrushRadiusMm);
      if (isDraggingStroke) applyDirectSculptStroke(mesh, hits[0]);
      requestRender();
    } else if (!isDraggingStroke) {
      brushRing.visible = false;
    }
  }, true);

  const endStroke = () => {
    if (isDraggingStroke) {
      isDraggingStroke = false;
      snapshotTaken = false;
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

  document.getElementById('btn-undo-mass')?.addEventListener('click', () => {
    const mesh = getActiveCrownMesh();
    const stack = mesh?.userData?.undoStack;
    if (!stack || stack.length === 0) {
      showHintBanner('Nothing to undo', true, 1600);
      return;
    }
    mesh.geometry.attributes.position.array.set(stack.pop());
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    requestRender();
    showHintBanner('↩ Undid last sculpt stroke', true, 1600);
  });

  document.getElementById('btn-clear-mass')?.addEventListener('click', () => {
    const mesh = getActiveCrownMesh();
    if (!mesh?.userData?.basePositions) return;
    if (mesh.userData.basePositions.length !== mesh.geometry.attributes.position.array.length) {
      showHintBanner('ℹ️ Reset unavailable after hollow merge — use Undo', true, 2200);
      return;
    }
    mesh.userData.undoStack.push(new Float32Array(mesh.geometry.attributes.position.array));
    mesh.geometry.attributes.position.array.set(mesh.userData.basePositions);
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    requestRender();
    showHintBanner('⟲ Reset crown anatomy to original library shape', true, 2200);
  });

  bindParamSlider('slider-mass-radius', 'val-mass-radius', DESIGN_STATE, 'massBrushRadiusMm', 'mm');
  bindParamSlider('slider-mass-strength', 'val-mass-strength', DESIGN_STATE, 'massBrushStrengthMm', '');
}
