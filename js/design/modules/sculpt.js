/* ==========================================================================
   Shell-Locked Free-Form Sculpting (Add / Cut / Smooth) & CAM Milling Sprue
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { camera, renderer } from '../core/camera.js';
import { MARGIN_STATE, syncAimUI } from './margin.js';

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

let onRebuildCb = () => {};

export function initSculptModule({ onRebuild } = {}) {
  if (typeof onRebuild === 'function') onRebuildCb = onRebuild;
  bindSculptTapEvents();
  bindSculptTabControls();
}

export function setMassBrushActive(active) {
  DESIGN_STATE.massBrushActive = Boolean(active);
  const btn = document.getElementById('btn-toggle-mass-brush');
  btn?.classList.toggle('active', DESIGN_STATE.massBrushActive);
  if (btn) {
    btn.textContent = DESIGN_STATE.massBrushActive
      ? '🟢 Brush ON — Tap Model or Use 📱 Aim (Margin Locked)'
      : '🖌️ Activate Shell-Locked Sculpt Brush (Tap / 📱 Aim)';
  }
  syncAimUI();
  if (DESIGN_STATE.massBrushActive) {
    showHintBanner('🖌️ <b>Shell-Locked Sculpt ON</b> — Margin & Intaglio locked! Tap surface or use <b>📱 Aim</b>.', true, 3200);
  }
}

export function getSculptAimStatus() {
  const active = DESIGN_STATE.isGenerated && DESIGN_STATE.massBrushActive && DESIGN_STATE.crownMeshes.length > 0;
  let label = '🎯 Add Mass (+)';
  if (DESIGN_STATE.massBrushMode === 'remove') label = '➖ Cut Mass (−)';
  else if (DESIGN_STATE.massBrushMode === 'smooth') label = '〰 Smooth Surface';
  return { active, label };
}

export function applyManualMassAtCenterAim() {
  if (DESIGN_STATE.crownMeshes.length === 0) return false;
  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObjects(DESIGN_STATE.crownMeshes, false);
  if (hits.length === 0) {
    showHintBanner('⚠️ Crosshair (+) is not over the 3D Restoration!', true, 2200);
    return true;
  }
  applyMassBlobAtHit(hits[0]);
  return true;
}

function applyMassBlobAtHit(hit) {
  const crownMesh = hit.object;
  const { fdi, center, upAxis, t1, t2 } = crownMesh.userData || {};
  if (!center || !upAxis || !t1 || !t2) return;

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const rel = hit.point.clone().sub(center);
  const localDir = t1.clone().multiplyScalar(rel.dot(t1)).addScaledVector(t2, rel.dot(t2));
  if (localDir.lengthSq() > 1e-8) localDir.normalize();
  else localDir.copy(t1);

  const hRatio = Math.max(0.16, Math.min(0.95, rel.dot(upAxis) / Math.max(0.5 * mm, DESIGN_STATE.params.occlusalHeight * mm)));
  const mode = DESIGN_STATE.massBrushMode;
  const sign = mode === 'remove' ? -1.0 : (mode === 'smooth' ? 0.0 : 1.0);

  DESIGN_STATE.addedMassBlobs.push({
    fdi,
    mode,
    localDir,
    heightRatio: hRatio,
    radiusMm: DESIGN_STATE.massBrushRadiusMm,
    deltaMm: DESIGN_STATE.massBrushStrengthMm * sign
  });

  onRebuildCb();
  const label = mode === 'add' ? '+Added' : (mode === 'remove' ? '−Cut' : '〰 Smoothed');
  showHintBanner(`🖌️ <b>${label}</b> (Shell-Locked) on #${fdi} • ${DESIGN_STATE.addedMassBlobs.length} stroke(s)`, true, 2400);
}

export function buildMillingSprueGeometry(center, upAxis, t1, t2, avgRadius) {
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const p = DESIGN_STATE.params;
  const angRad = (p.sprueAngleDeg * Math.PI) / 180;
  const dir = t1.clone().multiplyScalar(Math.cos(angRad)).addScaledVector(t2, Math.sin(angRad)).normalize();

  const equatorCenter = center.clone().addScaledVector(upAxis, p.occlusalHeight * 0.48 * mm);
  const startPt = equatorCenter.clone().addScaledVector(dir, avgRadius * 0.78);
  const endPt = equatorCenter.clone().addScaledVector(dir, avgRadius + 2.8 * mm);

  const sprueCurve = new THREE.LineCurve3(startPt, endPt);
  return new THREE.TubeGeometry(sprueCurve, 8, 0.75 * mm, 12, true);
}

function bindSculptTapEvents() {
  const domEl = renderer.domElement;
  let downX = 0, downY = 0, downTime = 0;

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || DESIGN_STATE.currentScreen !== 'cad') return;
    downX = e.clientX; downY = e.clientY; downTime = performance.now();
  });

  domEl.addEventListener('pointerup', (e) => {
    if (!e.isPrimary || DESIGN_STATE.currentScreen !== 'cad') return;
    if (!DESIGN_STATE.massBrushActive || DESIGN_STATE.crownMeshes.length === 0) return;
    if (e.target && e.target !== domEl) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8 || performance.now() - downTime > 360) return;

    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);

    const hits = raycaster.intersectObjects(DESIGN_STATE.crownMeshes, false);
    if (hits.length > 0) {
      applyMassBlobAtHit(hits[0]);
    }
  });
}

function bindSculptTabControls() {
  document.getElementById('btn-toggle-mass-brush')?.addEventListener('click', () => {
    setMassBrushActive(!DESIGN_STATE.massBrushActive);
  });

  const btnAdd = document.getElementById('btn-mass-add');
  const btnRemove = document.getElementById('btn-mass-remove');
  const btnSmooth = document.getElementById('btn-mass-smooth');

  const selectBrushMode = (mode) => {
    DESIGN_STATE.massBrushMode = mode;
    btnAdd?.classList.toggle('active', mode === 'add');
    btnRemove?.classList.toggle('active', mode === 'remove');
    btnSmooth?.classList.toggle('active', mode === 'smooth');
    setMassBrushActive(true);
  };

  btnAdd?.addEventListener('click', () => selectBrushMode('add'));
  btnRemove?.addEventListener('click', () => selectBrushMode('remove'));
  btnSmooth?.addEventListener('click', () => selectBrushMode('smooth'));

  document.getElementById('btn-undo-mass')?.addEventListener('click', () => {
    if (DESIGN_STATE.addedMassBlobs.length > 0) {
      DESIGN_STATE.addedMassBlobs.pop();
      onRebuildCb();
      showHintBanner('↩ Undid last sculpt stroke', true, 1800);
    }
  });

  document.getElementById('btn-clear-mass')?.addEventListener('click', () => {
    if (DESIGN_STATE.addedMassBlobs.length === 0) return;
    DESIGN_STATE.addedMassBlobs = [];
    onRebuildCb();
    showHintBanner('🗑 Cleared all sculpt strokes', true, 1800);
  });

  bindParamSlider('slider-mass-radius', 'val-mass-radius', DESIGN_STATE, 'massBrushRadiusMm', 'mm');
  bindParamSlider('slider-mass-strength', 'val-mass-strength', DESIGN_STATE, 'massBrushStrengthMm', 'mm');

  const btnBur = document.getElementById('btn-toggle-bur-comp');
  btnBur?.addEventListener('click', () => {
    DESIGN_STATE.params.burCompEnabled = !DESIGN_STATE.params.burCompEnabled;
    btnBur.classList.toggle('active', DESIGN_STATE.params.burCompEnabled);
    btnBur.textContent = DESIGN_STATE.params.burCompEnabled ? '⚙️ Minkowski Ball: ON' : '⚙️ Minkowski Ball: OFF';
    onRebuildCb();
  });

  const btnSprue = document.getElementById('btn-toggle-sprue');
  btnSprue?.addEventListener('click', () => {
    DESIGN_STATE.params.sprueEnabled = !DESIGN_STATE.params.sprueEnabled;
    btnSprue.classList.toggle('active', DESIGN_STATE.params.sprueEnabled);
    btnSprue.textContent = DESIGN_STATE.params.sprueEnabled ? '🔩 Milling Sprue: ON' : '🔩 Milling Sprue: OFF';
    onRebuildCb();
  });
}
