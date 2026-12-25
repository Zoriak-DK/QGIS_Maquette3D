// Analyses spatiales de la visionneuse : modèle de surface (relief + bâti), profil en long,
// intervisibilité, champ de vision, cubatures, pente et position du soleil.
// Fonctions indépendantes de three.js et du DOM (testées avec node --test).
import { heightAt, pointInPolygon, lonLatAt, dist2D } from './data.js';
import { tr } from './i18n.js';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- modèle numérique de surface

/**
 * Modèle de surface : relief du MNT augmenté du toit des bâtiments, rastérisés sur une
 * grille dont le pas suit le MNT (borné à 1 500 cellules par côté).
 */
export function buildSurface(scene) {
  const [xmin, ymin, xmax, ymax] = scene.extent;
  const t = scene.terrain;
  const W = xmax - xmin, H = ymax - ymin;
  const base = Math.max(Math.min(t.dx, t.dy), 1e-6);
  const S = { scene, step: base, roof: null };
  const list = (scene.buildings || []).filter((b) => b.rings && b.rings.length && Number(b.height) > 0);
  if (!list.length || W <= 0 || H <= 0) return S;
  const cell = Math.max(Math.min(base, 1), W / 1500, H / 1500);
  const nx = Math.max(1, Math.ceil(W / cell)), ny = Math.max(1, Math.ceil(H / cell));
  const roof = new Float32Array(nx * ny).fill(NaN);
  for (const b of list) {
    const top = Number(b.base) + Number(b.height);
    const outer = b.rings[0];
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const p of outer) {
      bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]);
      by0 = Math.min(by0, p[1]); by1 = Math.max(by1, p[1]);
    }
    const c0 = Math.max(0, Math.floor((bx0 - xmin) / cell)), c1 = Math.min(nx - 1, Math.floor((bx1 - xmin) / cell));
    const r0 = Math.max(0, Math.floor((ymax - by1) / cell)), r1 = Math.min(ny - 1, Math.floor((ymax - by0) / cell));
    let hit = false;
    for (let r = r0; r <= r1; r++) {
      const y = ymax - (r + 0.5) * cell;
      for (let c = c0; c <= c1; c++) {
        const x = xmin + (c + 0.5) * cell;
        if (!pointInPolygon(x, y, outer)) continue;
        if (b.rings.slice(1).some((h) => pointInPolygon(x, y, h))) continue;
        const k = r * nx + c;
        if (!(roof[k] >= top)) roof[k] = top;
        hit = true;
      }
    }
    if (!hit) {
      // Bâtiment plus petit qu'une cellule : on marque la cellule de son centre.
      const c = Math.floor(((bx0 + bx1) / 2 - xmin) / cell), r = Math.floor((ymax - (by0 + by1) / 2) / cell);
      if (c >= 0 && c < nx && r >= 0 && r < ny && !(roof[r * nx + c] >= top)) roof[r * nx + c] = top;
    }
  }
  Object.assign(S, { roof, cell, nx, ny, step: Math.min(base, cell) });
  return S;
}

/** Altitude du toit du bâtiment en X, Y, ou NaN hors bâti. */
export function roofAt(S, X, Y) {
  if (!S.roof) return NaN;
  const [xmin, , , ymax] = S.scene.extent;
  const c = Math.floor((X - xmin) / S.cell), r = Math.floor((ymax - Y) / S.cell);
  if (c < 0 || r < 0 || c >= S.nx || r >= S.ny) return NaN;
  return S.roof[r * S.nx + c];
}

/** Altitude de la surface (sol ou toit) en X, Y, ou null hors de la maquette. */
export function surfaceAt(S, X, Y) {
  const g = heightAt(S.scene, X, Y);
  if (g === null) return null;
  const r = roofAt(S, X, Y);
  return r > g ? r : g;
}

// ---------------------------------------------------------------- profil en long

/**
 * Profil en long le long d'une polyligne : échantillons { d, x, y, terrain, surface },
 * longueur, altitudes extrêmes, dénivelés cumulés et pentes (sur le relief du MNT).
 */
export function profile(S, pts, maxSamples = 800) {
  const scene = S.scene;
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += dist2D(pts[i - 1], pts[i]);
  const samples = [];
  if (pts.length < 2 || length <= 0) return { samples, length: 0 };
  const step = Math.max(length / maxSamples, S.step / 2);
  let d0 = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = dist2D(a, b);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) {
      const f = k / n, x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
      const terrain = heightAt(scene, x, y);
      samples.push({ d: d0 + L * f, x, y, terrain, surface: terrain === null ? null : surfaceAt(S, x, y) });
    }
    d0 += L;
  }
  let min = Infinity, max = -Infinity, gain = 0, loss = 0, slopeMax = 0, prev = null;
  for (const s of samples) {
    if (s.terrain === null) { prev = null; continue; }
    min = Math.min(min, s.terrain); max = Math.max(max, s.terrain);
    if (prev) {
      const dz = s.terrain - prev.terrain, dd = s.d - prev.d;
      if (dz > 0) gain += dz; else loss -= dz;
      if (dd > 0) slopeMax = Math.max(slopeMax, Math.abs(dz) / dd);
    }
    prev = s;
  }
  const valid = samples.filter((s) => s.terrain !== null);
  const first = valid[0], last = valid[valid.length - 1];
  return {
    samples, length, min, max, gain, loss, slopeMax,
    slopeMean: first && last && last.d > first.d ? (last.terrain - first.terrain) / (last.d - first.d) : 0,
  };
}

// ---------------------------------------------------------------- intervisibilité

/**
 * Ligne de visée de A vers B (points [X, Y, Z] relevés sur la surface), avec l'œil de
 * l'observateur à hObs au-dessus de A et la cible à hTgt au-dessus de B. Le relief et
 * les bâtiments font obstacle.
 * Renvoie visible, le premier obstacle, et pour chaque échantillon du sol s'il est vu.
 */
export function lineOfSight(S, A, B, hObs = 1.6, hTgt = 0) {
  const eye = [A[0], A[1], A[2] + hObs], tgt = [B[0], B[1], B[2] + hTgt];
  const D = dist2D(A, B);
  const n = Math.min(Math.max(Math.ceil(D / (S.step / 2)), 2), 6000);
  const guard = Math.min(S.step * 1.5, D / 4); // tolérance au pied des points relevés
  const samples = [];
  let obstacle = null, maxSlope = -Infinity;
  for (let k = 0; k <= n; k++) {
    const f = k / n, d = D * f;
    const x = A[0] + (B[0] - A[0]) * f, y = A[1] + (B[1] - A[1]) * f;
    const surface = surfaceAt(S, x, y), terrain = heightAt(S.scene, x, y);
    const line = eye[2] + (tgt[2] - eye[2]) * f;
    let vis = true;
    if (k > 0 && surface !== null) {
      const slope = (surface - eye[2]) / d;
      vis = slope >= maxSlope - 1e-9;
      if (d > guard) maxSlope = Math.max(maxSlope, slope);
    }
    if (!obstacle && surface !== null && d > guard && D - d > guard && surface > line + 1e-3) {
      obstacle = { d, pt: [x, y, surface], above: surface - line };
    }
    samples.push({ d, x, y, surface, terrain, line, vis });
  }
  return {
    visible: !obstacle, obstacle, samples, eye, tgt, distance: D,
    distance3d: Math.hypot(D, tgt[2] - eye[2]),
    angle: Math.atan2(tgt[2] - eye[2], D) / DEG,
  };
}

// ---------------------------------------------------------------- champ de vision

/**
 * Champ de vision (viewshed) depuis l'observateur O [X, Y, Z] : grille de cellules
 * 0 = hors rayon ou hors maquette, 1 = masquée, 2 = visible. La surface de chaque cellule
 * (sol ou toit) est la cible, rehaussée de hTgt.
 */
export function viewshed(S, O, hObs = 1.6, hTgt = 0, radius = 500, maxN = 256) {
  const [exmin, eymin, exmax, eymax] = S.scene.extent;
  const xmin = Math.max(O[0] - radius, exmin), xmax = Math.min(O[0] + radius, exmax);
  const ymin = Math.max(O[1] - radius, eymin), ymax = Math.min(O[1] + radius, eymax);
  const w = xmax - xmin, h = ymax - ymin;
  if (w <= 0 || h <= 0) return null;
  const cell = Math.max(Math.max(w, h) / maxN, S.step / 2);
  const nx = Math.max(1, Math.ceil(w / cell)), ny = Math.max(1, Math.ceil(h / cell));
  const sx = w / nx, sy = h / ny;
  const data = new Uint8Array(nx * ny);
  const ez = O[2] + hObs;
  const step = Math.max(Math.min(sx, sy), S.step / 2);
  let vis = 0, tot = 0;
  for (let r = 0; r < ny; r++) {
    const y = ymax - (r + 0.5) * sy;
    for (let c = 0; c < nx; c++) {
      const x = xmin + (c + 0.5) * sx;
      const D = Math.hypot(x - O[0], y - O[1]);
      if (D > radius) continue;
      const tz0 = surfaceAt(S, x, y);
      if (tz0 === null) continue;
      tot++;
      const tslope = D > 0 ? (tz0 + hTgt - ez) / D : Infinity;
      const m = Math.floor(D / step);
      let seen = true;
      // On s'arrête une cellule avant la cible pour ne pas la masquer par son propre toit.
      for (let k = 1; k < m; k++) {
        const f = (k * step) / D;
        const z = surfaceAt(S, O[0] + (x - O[0]) * f, O[1] + (y - O[1]) * f);
        if (z !== null && (z - ez) / (k * step) > tslope + 1e-9) { seen = false; break; }
      }
      data[r * nx + c] = seen ? 2 : 1;
      if (seen) vis++;
    }
  }
  return {
    nx, ny, data, extent: [xmin, ymin, xmax, ymax], cellArea: sx * sy,
    visibleArea: vis * sx * sy, totalArea: tot * sx * sy,
  };
}

// ---------------------------------------------------------------- cubatures et pente

/** Volumes de déblai (terrain au-dessus de ref) et de remblai (au-dessous) dans un polygone. */
export function cutFill(scene, pts, ref) {
  const t = scene.terrain;
  let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity;
  for (const p of pts) {
    xmin = Math.min(xmin, p[0]); xmax = Math.max(xmax, p[0]);
    ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]);
  }
  const w = xmax - xmin, h = ymax - ymin;
  if (!(w > 0 && h > 0)) return { cut: 0, fill: 0, area: 0, mean: null };
  let step = Math.min(t.dx, t.dy) / 2;
  step = Math.max(step, Math.sqrt(w * h / 250000));
  const nx = Math.ceil(w / step), ny = Math.ceil(h / step);
  const sx = w / nx, sy = h / ny, a = sx * sy;
  let cut = 0, fill = 0, area = 0, sum = 0;
  for (let j = 0; j < ny; j++) {
    const y = ymin + (j + 0.5) * sy;
    for (let i = 0; i < nx; i++) {
      const x = xmin + (i + 0.5) * sx;
      if (!pointInPolygon(x, y, pts)) continue;
      const z = heightAt(scene, x, y);
      if (z === null) continue;
      const dz = z - ref;
      if (dz > 0) cut += dz * a; else fill -= dz * a;
      area += a; sum += z * a;
    }
  }
  return { cut, fill, area, mean: area ? sum / area : null };
}

const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

/** Pente (degrés et %) et orientation (azimut de la ligne de plus grande pente) du MNT. */
export function slopeAspect(scene, X, Y) {
  const t = scene.terrain;
  const h = (x, y) => heightAt(scene, x, y);
  const zx1 = h(X + t.dx, Y), zx0 = h(X - t.dx, Y), zy1 = h(X, Y + t.dy), zy0 = h(X, Y - t.dy);
  const z = h(X, Y);
  if (z === null) return null;
  const gx = zx1 !== null && zx0 !== null ? (zx1 - zx0) / (2 * t.dx) : zx1 !== null ? (zx1 - z) / t.dx : zx0 !== null ? (z - zx0) / t.dx : 0;
  const gy = zy1 !== null && zy0 !== null ? (zy1 - zy0) / (2 * t.dy) : zy1 !== null ? (zy1 - z) / t.dy : zy0 !== null ? (z - zy0) / t.dy : 0;
  const g = Math.hypot(gx, gy);
  const slope = Math.atan(g) / DEG;
  if (g < 1e-6) return { slope: 0, percent: 0, aspect: null, dir: tr('plat') };
  const aspect = (Math.atan2(-gx, -gy) / DEG + 360) % 360;
  return { slope, percent: g * 100, aspect, dir: tr(DIRS[Math.round(aspect / 45) % 8]) };
}

// ---------------------------------------------------------------- soleil

/**
 * Position du soleil (algorithme de la NOAA, précision ~0,01°) : azimut depuis le nord
 * dans le sens horaire et hauteur au-dessus de l'horizon, en degrés, corrigée de la réfraction.
 */
export function sunPosition(date, lat, lon) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = ((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360 + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M * DEG) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * M * DEG) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * DEG) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * DEG);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * DEG);
  const decl = Math.asin(Math.sin(eps * DEG) * Math.sin(lambda * DEG));
  const y = Math.tan(eps * DEG / 2) ** 2;
  const eot = 4 / DEG * (y * Math.sin(2 * L0 * DEG) - 2 * e * Math.sin(M * DEG)
    + 4 * e * y * Math.sin(M * DEG) * Math.cos(2 * L0 * DEG)
    - 0.5 * y * y * Math.sin(4 * L0 * DEG) - 1.25 * e * e * Math.sin(2 * M * DEG));
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const tst = ((minutes + eot + 4 * lon) % 1440 + 1440) % 1440;
  const ha = (tst / 4 - 180) * DEG;
  const phi = lat * DEG;
  const cosZ = Math.min(1, Math.max(-1, Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha)));
  const zen = Math.acos(cosZ);
  const az = (Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) / DEG + 180) % 360;
  let el = 90 - zen / DEG;
  // Réfraction atmosphérique (formule de la NOAA)
  if (el > -0.575 && el <= 85) {
    const te = Math.tan(el * DEG);
    const r = el > 5 ? 58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5
      : el > -0.575 ? 1735 + el * (-518.2 + el * (103.4 + el * (-12.79 + el * 0.711))) : -20.774 / te;
    el += r / 3600;
  }
  return { azimuth: az, elevation: el, declination: decl / DEG, equationOfTime: eot };
}

// ---------------------------------------------------------------- coordonnées

/**
 * Inverse de lonLatAt : X, Y du SCR de la maquette pour une longitude / latitude WGS84,
 * par la méthode de Newton sur la grille de l'export. null sans grille ou sans convergence.
 */
export function xyFromLonLat(scene, lon, lat) {
  const g = scene.geo;
  if (!g || !g.lon) return null;
  const [xmin, ymin, xmax, ymax] = scene.extent;
  const hx = (xmax - xmin) * 1e-4 || 1e-4, hy = (ymax - ymin) * 1e-4 || 1e-4;
  // Point de départ : nœud de la grille le plus proche.
  let best = 0, bd = Infinity;
  for (let i = 0; i < g.lon.length; i++) {
    const d = (g.lon[i] - lon) ** 2 + (g.lat[i] - lat) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  let X = xmin + (best % g.nx) / (g.nx - 1) * (xmax - xmin);
  let Y = ymax - Math.floor(best / g.nx) / (g.ny - 1) * (ymax - ymin);
  for (let it = 0; it < 30; it++) {
    const f = lonLatAt(scene, X, Y);
    const rx = f[0] - lon, ry = f[1] - lat;
    if (Math.abs(rx) < 1e-11 && Math.abs(ry) < 1e-11) return [X, Y];
    const fx = lonLatAt(scene, X + hx, Y), fy = lonLatAt(scene, X, Y + hy);
    const a = (fx[0] - f[0]) / hx, b = (fy[0] - f[0]) / hy, c = (fx[1] - f[1]) / hx, d = (fy[1] - f[1]) / hy;
    const det = a * d - b * c;
    if (!Number.isFinite(det) || det === 0) return null;
    X -= (d * rx - b * ry) / det;
    Y -= (-c * rx + a * ry) / det;
  }
  const f = lonLatAt(scene, X, Y);
  return Math.abs(f[0] - lon) < 1e-8 && Math.abs(f[1] - lat) < 1e-8 ? [X, Y] : null;
}
