/* ==========================================================================
   3D Dental Scan Parsers (.STL, .PLY, .OBJ, 3Shape .DCM, .ZIP) & Mesh Optimizer
   ========================================================================== */

import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import * as fflate from 'three/addons/libs/fflate.module.js';

export const SUPPORTED_MESH_EXTS = ['stl', 'stml', 'ply', 'obj', 'dcm'];

/**
 * Optimizes raw scan geometry by welding duplicate STL triangle vertices
 * (reduces GPU vertex memory by ~65%) and computing smooth anatomical normals.
 */
export function optimizeDentalGeometry(rawGeo) {
  let geo = rawGeo;

  // If geometry is unindexed (like raw binary STL) and under 450k triangles,
  // merge duplicate vertices for massive memory savings and smooth shading
  const vertCount = geo.attributes?.position?.count || 0;
  if (!geo.index && vertCount > 0 && vertCount <= 1350000) {
    try {
      // Remove old flat normals before welding so mergeVertices welds purely by 3D position
      if (geo.attributes.normal) {
        geo.deleteAttribute('normal');
      }
      geo = BufferGeometryUtils.mergeVertices(geo, 1e-4);
    } catch (_) {
      geo = rawGeo;
    }
  }

  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  geo.computeBoundingBox();
  return geo;
}

function parse3ShapeDCM(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);

  if (
    bytes.length > 132 &&
    bytes[128] === 0x44 && bytes[129] === 0x49 &&
    bytes[130] === 0x43 && bytes[131] === 0x4D
  ) {
    throw new Error('This .DCM file is a 2D medical radiograph (DICOM), not a 3Shape 3D surface scan.');
  }

  if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
    const unzipped = fflate.unzipSync(bytes);
    for (const [entryName, entryData] of Object.entries(unzipped)) {
      const ext = entryName.split('.').pop().toLowerCase();
      if (SUPPORTED_MESH_EXTS.includes(ext)) {
        const sliceBuf = entryData.buffer.slice(entryData.byteOffset, entryData.byteOffset + entryData.byteLength);
        return parseBufferByExtension(sliceBuf, ext);
      }
    }
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);

  const vertMatch = text.match(/<Vertices[^>]*>([\s\S]*?)<\/Vertices>/i);
  const facetMatch = text.match(/<(?:Facets|Triangles|Polygons)[^>]*>([\s\S]*?)<\/(?:Facets|Triangles|Polygons)>/i);

  if (vertMatch && facetMatch) {
    const vTokens = vertMatch[1].trim().split(/[\s,;]+/);
    const fTokens = facetMatch[1].trim().split(/[\s,;]+/);

    const positions = new Float32Array(vTokens.length);
    for (let i = 0; i < vTokens.length; i++) {
      positions[i] = parseFloat(vTokens[i]) || 0;
    }

    const indices = new Uint32Array(fTokens.length);
    for (let i = 0; i < fTokens.length; i++) {
      indices[i] = parseInt(fTokens[i], 10) || 0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    return optimizeDentalGeometry(geo);
  }

  const vTagRegex = /<(?:Vertex|P|V)\b[^>]*?\bX=["']([^"']+)["'][^>]*?\bY=["']([^"']+)["'][^>]*?\bZ=["']([^"']+)["']/gi;
  const fTagRegex = /<(?:Facet|Triangle|F|T)\b[^>]*?\b(?:V1|A|I1|P1)=["'](\d+)["'][^>]*?\b(?:V2|B|I2|P2)=["'](\d+)["'][^>]*?\b(?:V3|C|I3|P3)=["'](\d+)["']/gi;

  const verts = [];
  let m;
  while ((m = vTagRegex.exec(text)) !== null) {
    verts.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  }

  const inds = [];
  while ((m = fTagRegex.exec(text)) !== null) {
    inds.push(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));
  }

  if (verts.length >= 9 && inds.length >= 3) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3));
    geo.setIndex(inds);
    return optimizeDentalGeometry(geo);
  }

  try {
    const stlGeo = new STLLoader().parse(arrayBuffer);
    if (stlGeo?.attributes?.position?.count >= 3) {
      return optimizeDentalGeometry(stlGeo);
    }
  } catch (_) {}

  throw new Error('Could not extract 3D mesh from this .DCM file.');
}

export function parseBufferByExtension(arrayBuffer, ext) {
  if (ext === 'stl' || ext === 'stml') {
    const raw = new STLLoader().parse(arrayBuffer);
    return optimizeDentalGeometry(raw);
  }
  if (ext === 'ply') {
    const raw = new PLYLoader().parse(arrayBuffer);
    return optimizeDentalGeometry(raw);
  }
  if (ext === 'obj') {
    const text = new TextDecoder().decode(arrayBuffer);
    const objGroup = new OBJLoader().parse(text);
    let bestGeo = null;
    objGroup.traverse(c => {
      if (c.isMesh && c.geometry) {
        if (!bestGeo || c.geometry.attributes.position.count > bestGeo.attributes.position.count) {
          bestGeo = c.geometry.clone();
        }
      }
    });
    if (!bestGeo) throw new Error('No 3D mesh found inside OBJ file.');
    return optimizeDentalGeometry(bestGeo);
  }
  if (ext === 'dcm') {
    return parse3ShapeDCM(arrayBuffer);
  }
  throw new Error(`Unsupported file extension: .${ext}`);
}

export function extractModelsFromZipBytes(uint8Bytes) {
  const extracted = [];
  const zipEntries = fflate.unzipSync(uint8Bytes);
  const entryNames = Object.keys(zipEntries).sort();

  for (const entryPath of entryNames) {
    if (entryPath.endsWith('/') || entryPath.includes('__MACOSX')) continue;
    const baseName = entryPath.split('/').pop();
    if (!baseName || baseName.startsWith('.')) continue;

    const entryExt = baseName.split('.').pop().toLowerCase();
    const entryBytes = zipEntries[entryPath];
    if (!entryBytes || entryBytes.byteLength < 16) continue;

    if (entryExt === 'zip') {
      try {
        extracted.push(...extractModelsFromZipBytes(entryBytes));
      } catch (_) {}
    } else if (SUPPORTED_MESH_EXTS.includes(entryExt)) {
      const sliceBuf = entryBytes.buffer.slice(
        entryBytes.byteOffset,
        entryBytes.byteOffset + entryBytes.byteLength
      );
      try {
        const geo = parseBufferByExtension(sliceBuf, entryExt);
        extracted.push({ name: baseName, geometry: geo });
      } catch (innerErr) {
        console.warn(`Skipped ${baseName}:`, innerErr);
      }
    }
  }
  return extracted;
}

export function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result);
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsArrayBuffer(file);
  });
}

export function buildSampleArchGeometry(isUpper) {
  const archPts = [];
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * Math.PI - Math.PI / 2;
    const x = Math.sin(t) * (isUpper ? 28 : 26);
    const z = -Math.cos(t) * (isUpper ? 32 : 30);
    archPts.push(new THREE.Vector3(x, isUpper ? 5.2 : -5.2, z));
  }
  const archCurve = new THREE.CatmullRomCurve3(archPts);
  const geo = new THREE.TubeGeometry(archCurve, 120, 5.6, 28, false);
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    let vx = pos.getX(i);
    let vy = pos.getY(i);
    let vz = pos.getZ(i);
    const angle = Math.atan2(vx, -vz);
    const localY = vy - (isUpper ? 5.2 : -5.2);
    if ((isUpper && localY < 0) || (!isUpper && localY > 0)) {
      const toothWave = Math.abs(Math.cos(angle * 7.0));
      vy += (isUpper ? -1 : 1) * (toothWave * 3.8);
    }
    pos.setXYZ(i, vx, vy, vz);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}
