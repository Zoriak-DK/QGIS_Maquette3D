// Lecture des données de la maquette embarquées dans la page et fonctions
// géométriques indépendantes de three.js (testables, réutilisées par les outils).

import { tr } from './i18n.js';

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

/**
 * Prépare la scène décrite par le plugin :
 * - terrain.heights : Float32 little-endian, nx * ny valeurs, ligne 0 = nord (ymax)
 * - terrain.mask : Uint8 (1 = nœud dans l'emprise), absent = tout est dans l'emprise
 */
export function decodeScene(raw) {
  const scene = JSON.parse(JSON.stringify(raw));
  const t = scene.terrain;
  const bytes = base64ToBytes(t.heights);
  t.z = new Float32Array(bytes.buffer, bytes.byteOffset, t.nx * t.ny);
  t.valid = t.mask ? base64ToBytes(t.mask) : new Uint8Array(t.nx * t.ny).fill(1);
  for (let i = 0; i < t.z.length; i++) if (!Number.isFinite(t.z[i])) t.valid[i] = 0;
  let zmin = Infinity, zmax = -Infinity;
  for (let i = 0; i < t.z.length; i++) {
    if (!t.valid[i]) continue;
    if (t.z[i] < zmin) zmin = t.z[i];
    if (t.z[i] > zmax) zmax = t.z[i];
  }
  if (!Number.isFinite(zmin)) { zmin = 0; zmax = 0; }
  t.zmin = zmin; t.zmax = zmax;
  // Les nœuds sans valeur sont mis à zmin pour garder une interpolation stable.
  for (let i = 0; i < t.z.length; i++) if (!Number.isFinite(t.z[i])) t.z[i] = zmin;
  const [xmin, ymin, xmax, ymax] = scene.extent;
  t.dx = t.nx > 1 ? (xmax - xmin) / (t.nx - 1) : 1;
  t.dy = t.ny > 1 ? (ymax - ymin) / (t.ny - 1) : 1;
  scene.buildings = scene.buildings || [];
  scene.overlays = scene.overlays || [];
  return scene;
}

/** Altitude du terrain (interpolation bilinéaire) au point X, Y du SCR, ou null hors grille. */
export function heightAt(scene, X, Y) {
  const t = scene.terrain;
  const [xmin, , , ymax] = scene.extent;
  const fc = (X - xmin) / t.dx;
  const fr = (ymax - Y) / t.dy;
  if (fc < -1e-9 || fr < -1e-9 || fc > t.nx - 1 + 1e-9 || fr > t.ny - 1 + 1e-9) return null;
  const c0 = Math.min(Math.max(Math.floor(fc), 0), Math.max(t.nx - 2, 0));
  const r0 = Math.min(Math.max(Math.floor(fr), 0), Math.max(t.ny - 2, 0));
  const c1 = Math.min(c0 + 1, t.nx - 1), r1 = Math.min(r0 + 1, t.ny - 1);
  const u = Math.min(Math.max(fc - c0, 0), 1), v = Math.min(Math.max(fr - r0, 0), 1);
  const z = (r, c) => t.z[r * t.nx + c];
  return (z(r0, c0) * (1 - u) + z(r0, c1) * u) * (1 - v) + (z(r1, c0) * (1 - u) + z(r1, c1) * u) * v;
}

/**
 * Longitude et latitude WGS84 du point X, Y du SCR, par interpolation bilinéaire de la
 * grille calculée par QGIS à l'export (extrapolée au-delà de l'emprise). null sans grille.
 */
export function lonLatAt(scene, X, Y) {
  const g = scene.geo;
  if (!g || !g.lon || g.nx < 2 || g.ny < 2) return null;
  const [xmin, ymin, xmax, ymax] = scene.extent;
  const fc = (X - xmin) / (xmax - xmin) * (g.nx - 1);
  const fr = (ymax - Y) / (ymax - ymin) * (g.ny - 1);
  const c0 = Math.min(Math.max(Math.floor(fc), 0), g.nx - 2);
  const r0 = Math.min(Math.max(Math.floor(fr), 0), g.ny - 2);
  const u = fc - c0, v = fr - r0;
  const at = (arr, r, c) => arr[r * g.nx + c];
  const lerp = (arr) => (at(arr, r0, c0) * (1 - u) + at(arr, r0, c0 + 1) * u) * (1 - v)
    + (at(arr, r0 + 1, c0) * (1 - u) + at(arr, r0 + 1, c0 + 1) * u) * v;
  return [lerp(g.lon), lerp(g.lat)];
}

export function fmtLat(v) { return Number.isFinite(v) ? `${Math.abs(v).toFixed(6)}° ${v >= 0 ? tr('N') : tr('S')}` : '—'; }
export function fmtLon(v) { return Number.isFinite(v) ? `${Math.abs(v).toFixed(6)}° ${v >= 0 ? tr('E') : tr('O')}` : '—'; }

/** Degrés décimaux -> degrés, minutes, secondes (ex. 48°51'23.81" N). */
export function toDMS(v, pos, neg) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  let d = Math.floor(a), m = Math.floor((a - d) * 60);
  let sec = (a - d - m / 60) * 3600;
  if (sec >= 59.995) { sec = 0; m += 1; }
  if (m >= 60) { m = 0; d += 1; }
  return `${d}°${String(m).padStart(2, '0')}'${sec.toFixed(2).padStart(5, '0')}" ${v >= 0 ? pos : neg}`;
}

export function fmtAlt(z) { return Number.isFinite(z) ? `${z.toFixed(2)} m` : '—'; }

export function dist2D(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1]); }
export function dist3D(a, b) { return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }

export function polylineLengths(scene, pts) {
  let l2 = 0, l3 = 0, lt = 0;
  const step = Math.max(Math.min(scene.terrain.dx, scene.terrain.dy) / 2, 1e-6);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    l2 += dist2D(a, b);
    l3 += dist3D(a, b);
    // Longueur suivant la surface du terrain (relief du MNT, hors bâtiments).
    const d = dist2D(a, b);
    const n = Math.max(1, Math.ceil(d / step));
    let prev = null;
    for (let k = 0; k <= n; k++) {
      const x = a[0] + (b[0] - a[0]) * k / n, y = a[1] + (b[1] - a[1]) * k / n;
      const h = heightAt(scene, x, y);
      const p = [x, y, h === null ? a[2] + (b[2] - a[2]) * k / n : h];
      if (prev) lt += dist3D(prev, p);
      prev = p;
    }
  }
  return { length2d: l2, length3d: l3, lengthTerrain: lt };
}

export function areaPlanimetric(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

/** Aire vraie d'un polygone 3D (méthode de Newell), exacte pour un polygone plan. */
export function area3D(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return Math.hypot(nx, ny, nz) / 2;
}

export function perimeter(pts, fn) {
  let p = 0;
  for (let i = 0; i < pts.length; i++) p += fn(pts[i], pts[(i + 1) % pts.length]);
  return p;
}

export function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Surface développée du terrain (MNT) à l'intérieur du polygone, par sous-échantillonnage. */
export function areaTerrain(scene, pts) {
  const t = scene.terrain;
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  for (const p of pts) {
    xmin = Math.min(xmin, p[0]); xmax = Math.max(xmax, p[0]);
    ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]);
  }
  const w = xmax - xmin, h = ymax - ymin;
  if (w <= 0 || h <= 0) return 0;
  // Pas d'échantillonnage : la moitié d'une maille, limité à ~250 000 cellules.
  let step = Math.min(t.dx, t.dy) / 2;
  step = Math.max(step, Math.sqrt(w * h / 250000));
  const nx = Math.ceil(w / step), ny = Math.ceil(h / step);
  const sx = w / nx, sy = h / ny;
  let total = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const cx = xmin + (i + 0.5) * sx, cy = ymin + (j + 0.5) * sy;
      if (!pointInPolygon(cx, cy, pts)) continue;
      const x0 = xmin + i * sx, x1 = x0 + sx, y0 = ymin + j * sy, y1 = y0 + sy;
      const z00 = heightAt(scene, x0, y0), z10 = heightAt(scene, x1, y0);
      const z01 = heightAt(scene, x0, y1), z11 = heightAt(scene, x1, y1);
      if (z00 === null || z10 === null || z01 === null || z11 === null) { total += sx * sy; continue; }
      total += triArea([x0, y0, z00], [x1, y0, z10], [x1, y1, z11]);
      total += triArea([x0, y0, z00], [x1, y1, z11], [x0, y1, z01]);
    }
  }
  return total;
}

function triArea(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/**
 * Lit un fichier de géoréférencement « world file » (.jgw, .pgw, .tfw, .wld…) :
 * 6 lignes A, D, B, E, C, F. Renvoie la transformation affine pixel -> SCR.
 */
export function parseWorldFile(text) {
  const v = text.split(/\s+/).filter(Boolean).map(Number);
  if (v.length < 6 || v.slice(0, 6).some((n) => !Number.isFinite(n))) {
    throw new Error(tr('Fichier de géoréférencement invalide (6 nombres attendus).'));
  }
  const [A, D, B, E, C, F] = v;
  return { A, B, C, D, E, F };
}

/** Transformation affine (centre du pixel haut-gauche) déduite d'une emprise alignée. */
export function affineFromExtent(ext, width, height) {
  const [xmin, ymin, xmax, ymax] = ext;
  const A = (xmax - xmin) / width, E = -(ymax - ymin) / height;
  return { A, B: 0, C: xmin + A / 2, D: 0, E, F: ymax + E / 2 };
}

/** Coordonnées SCR d'un point de l'image exprimé en fraction (u vers la droite, v vers le bas). */
export function affinePoint(aff, width, height, u, v) {
  const px = u * width - 0.5, py = v * height - 0.5; // world file : centre du pixel
  return [aff.A * px + aff.B * py + aff.C, aff.D * px + aff.E * py + aff.F];
}

export function fmt(n, d = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toFixed(d);
}

// Unité des longueurs : celle du SCR du projet (le mètre dans la grande majorité des cas).
let UNIT = 'm';
export function setUnit(u) { UNIT = u || 'm'; }
export function unit() { return UNIT; }

export function fmtLength(m) {
  if (!Number.isFinite(m)) return '—';
  if (UNIT !== 'm') return `${m.toFixed(2)} ${UNIT}`;
  return m >= 10000 ? `${(m / 1000).toFixed(3)} km` : `${m.toFixed(2)} m`;
}

export function fmtArea(m2) {
  if (!Number.isFinite(m2)) return '—';
  if (UNIT !== 'm') return `${m2.toFixed(2)} ${UNIT}²`;
  if (m2 >= 1e6) return `${(m2 / 1e6).toFixed(4)} km²`;
  if (m2 >= 1e4) return `${m2.toFixed(1)} m² (${(m2 / 1e4).toFixed(4)} ha)`;
  return `${m2.toFixed(2)} m²`;
}
