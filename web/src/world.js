// Construction de la scène three.js : terrain drapé, socle, bâtiments, images.
//
// Repère local du groupe « world » : x = X - ox, y = Z - zref, z = -(Y - oy).
// L'exagération verticale est appliquée par world.scale.y : les coordonnées
// stockées restent donc les vraies altitudes.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { heightAt, affinePoint, dist2D } from './data.js';

const HYPSO = [
  [0.0, [0.36, 0.55, 0.33]], [0.3, [0.62, 0.72, 0.42]], [0.55, [0.85, 0.78, 0.55]],
  [0.8, [0.70, 0.58, 0.45]], [1.0, [0.96, 0.95, 0.93]],
];

function hypsometricColors(t) {
  const out = new Float32Array(t.z.length * 3);
  const range = Math.max(t.zmax - t.zmin, 1e-6);
  for (let i = 0; i < t.z.length; i++) {
    const f = Math.min(Math.max((t.z[i] - t.zmin) / range, 0), 1);
    let k = 1;
    while (k < HYPSO.length - 1 && HYPSO[k][0] < f) k++;
    const [f0, c0] = HYPSO[k - 1], [f1, c1] = HYPSO[k];
    const u = (f - f0) / (f1 - f0 || 1);
    for (let j = 0; j < 3; j++) out[i * 3 + j] = c0[j] + (c1[j] - c0[j]) * u;
  }
  return out;
}

export class World {
  constructor(scene) {
    this.scene = scene;
    const [xmin, ymin, xmax, ymax] = scene.extent;
    this.ox = scene.origin ? scene.origin[0] : (xmin + xmax) / 2;
    this.oy = scene.origin ? scene.origin[1] : (ymin + ymax) / 2;
    this.zref = scene.terrain.zmin;
    this.group = new THREE.Group();
    this.group.name = 'world';
    this.overlayGroup = new THREE.Group();
    this.measureGroup = new THREE.Group();
    this.group.add(this.overlayGroup, this.measureGroup);
    this.terrainMesh = null;
    this.baseMesh = null;
    this.buildingsMesh = null;
    this.buildingRanges = [];
  }

  toLocal(X, Y, Z) { return new THREE.Vector3(X - this.ox, Z - this.zref, -(Y - this.oy)); }
  fromLocal(v) { return [v.x + this.ox, -v.z + this.oy, v.y + this.zref]; }

  /** Point d'intersection (coordonnées monde three.js) -> [X, Y, Z] du SCR. */
  fromWorldPoint(p) { return this.fromLocal(this.group.worldToLocal(p.clone())); }

  setExaggeration(f) { this.group.scale.y = f; this.group.updateMatrixWorld(true); }

  buildTerrain(texture) {
    const s = this.scene, t = s.terrain;
    const [xmin, , , ymax] = s.extent;
    const n = t.nx * t.ny;
    const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let r = 0; r < t.ny; r++) {
      for (let c = 0; c < t.nx; c++) {
        const i = r * t.nx + c;
        const X = xmin + c * t.dx, Y = ymax - r * t.dy;
        pos[i * 3] = X - this.ox;
        pos[i * 3 + 1] = t.z[i] - this.zref;
        pos[i * 3 + 2] = -(Y - this.oy);
        uv[i * 2] = t.nx > 1 ? c / (t.nx - 1) : 0;
        uv[i * 2 + 1] = t.ny > 1 ? 1 - r / (t.ny - 1) : 0;
      }
    }
    const idx = [];
    const ok = (i) => t.valid[i] === 1;
    for (let r = 0; r < t.ny - 1; r++) {
      for (let c = 0; c < t.nx - 1; c++) {
        const a = r * t.nx + c, b = a + 1, d = a + t.nx, e = d + 1;
        // Ordre anti-horaire vu du dessus (normales vers le haut).
        if (ok(a) && ok(d) && ok(b)) idx.push(a, d, b);
        if (ok(b) && ok(d) && ok(e)) idx.push(b, d, e);
        if (!(ok(a) && ok(d) && ok(b)) && ok(a) && ok(d) && ok(e)) idx.push(a, d, e);
        if (!(ok(b) && ok(d) && ok(e)) && ok(a) && ok(e) && ok(b)) idx.push(a, e, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(hypsometricColors(t), 3));
    geo.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    // Sans drapé, le relief est coloré par altitude (teintes hypsométriques).
    this.terrainMaterial = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: texture || null,
      vertexColors: !texture,
      side: THREE.DoubleSide,
    });
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMaterial);
    this.terrainMesh.name = 'terrain';
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = true;
    this.group.add(this.terrainMesh);
    if (!s.terrain.mask) this.buildBase();
  }

  /** Socle de la maquette : parois verticales sous les bords d'une emprise rectangulaire. */
  buildBase() {
    const t = this.scene.terrain;
    const range = Math.max(t.zmax - t.zmin, Math.max(t.dx * (t.nx - 1), t.dy * (t.ny - 1)) * 0.02);
    this.baseDepth = Math.max(range * 0.15, 1);
    const bottom = -this.baseDepth;
    const pos = [], idx = [];
    const edge = (nodes) => {
      const start = pos.length / 3;
      for (const i of nodes) {
        const x = this.terrainMesh.geometry.attributes.position.array;
        pos.push(x[i * 3], x[i * 3 + 1], x[i * 3 + 2]);
        pos.push(x[i * 3], bottom, x[i * 3 + 2]);
      }
      for (let k = 0; k < nodes.length - 1; k++) {
        const a = start + k * 2, b = a + 1, c = a + 2, d = a + 3;
        idx.push(a, b, c, c, b, d);
      }
    };
    const row = (r) => Array.from({ length: t.nx }, (_, c) => r * t.nx + c);
    const col = (c) => Array.from({ length: t.ny }, (_, r) => r * t.nx + c);
    edge(row(0)); edge(row(t.ny - 1).reverse()); edge(col(0).reverse()); edge(col(t.nx - 1));
    // Fond
    const p = this.terrainMesh.geometry.attributes.position.array;
    const corner = (i) => [p[i * 3], bottom, p[i * 3 + 2]];
    const s0 = pos.length / 3;
    for (const i of [0, t.nx - 1, (t.ny - 1) * t.nx, t.ny * t.nx - 1]) pos.push(...corner(i));
    idx.push(s0, s0 + 1, s0 + 2, s0 + 1, s0 + 3, s0 + 2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.baseMesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x6b7280, side: THREE.DoubleSide }));
    this.baseMesh.name = 'socle';
    this.group.add(this.baseMesh);
  }

  buildBuildings() {
    const list = this.scene.buildings;
    if (!list.length) return;
    const geoms = [];
    this.buildingRanges = [];
    let tri = 0;
    list.forEach((b, k) => {
      const height = Number(b.height);
      if (!(height > 0) || !b.rings || !b.rings.length) return;
      const toShapePts = (ring) => ring.map(([X, Y]) => new THREE.Vector2(X - this.ox, Y - this.oy));
      const outer = toShapePts(b.rings[0]);
      if (outer.length < 3) return;
      const shape = new THREE.Shape(outer);
      for (const hole of b.rings.slice(1)) if (hole.length >= 3) shape.holes.push(new THREE.Path(toShapePts(hole)));
      let g;
      try {
        g = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1 });
      } catch (e) { return; }
      g.rotateX(-Math.PI / 2);
      g.translate(0, Number(b.base) - this.zref, 0);
      g.deleteAttribute('uv');
      if (g.index) g = g.toNonIndexed();
      const count = g.attributes.position.count / 3;
      this.buildingRanges.push({ start: tri, end: tri + count, index: k });
      tri += count;
      geoms.push(g);
    });
    if (!geoms.length) return;
    const merged = mergeGeometries(geoms, false);
    merged.computeVertexNormals();
    this.buildingsMesh = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ color: 0xf7f5f0 }));
    this.buildingsMesh.name = 'batiments';
    this.buildingsMesh.castShadow = true;
    this.buildingsMesh.receiveShadow = true;
    this.group.add(this.buildingsMesh);
    // Arêtes pour la lisibilité
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(merged, 30),
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.35 }),
    );
    edges.raycast = () => {};
    this.buildingsEdges = edges;
    this.group.add(edges);
  }

  buildingFromFace(faceIndex) {
    let lo = 0, hi = this.buildingRanges.length - 1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1, r = this.buildingRanges[m];
      if (faceIndex < r.start) hi = m - 1; else if (faceIndex >= r.end) lo = m + 1; else return this.scene.buildings[r.index];
    }
    return null;
  }

  /**
   * Maillage drapé pour une image géoréférencée.
   * aff : transformation affine pixel -> SCR (convention world file).
   */
  buildOverlayMesh(texture, aff, width, height, order, lit = true) {
    const t = this.scene.terrain;
    // Résolution du maillage : proche de celle du terrain, bornée.
    const c0 = affinePoint(aff, width, height, 0, 0), c1 = affinePoint(aff, width, height, 1, 0);
    const c2 = affinePoint(aff, width, height, 0, 1);
    const wu = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]), hv = Math.hypot(c2[0] - c0[0], c2[1] - c0[1]);
    const cell = Math.min(t.dx, t.dy);
    const nu = Math.min(Math.max(Math.ceil(wu / cell), 1), 400), nv = Math.min(Math.max(Math.ceil(hv / cell), 1), 400);
    const pos = new Float32Array((nu + 1) * (nv + 1) * 3), uv = new Float32Array((nu + 1) * (nv + 1) * 2);
    const valid = new Uint8Array((nu + 1) * (nv + 1));
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const k = j * (nu + 1) + i;
        const u = i / nu, v = j / nv;
        const [X, Y] = affinePoint(aff, width, height, u, v);
        const h = heightAt(this.scene, X, Y);
        valid[k] = h === null ? 0 : 1;
        pos[k * 3] = X - this.ox;
        pos[k * 3 + 1] = (h === null ? this.zref : h) - this.zref;
        pos[k * 3 + 2] = -(Y - this.oy);
        uv[k * 2] = u; uv[k * 2 + 1] = 1 - v;
      }
    }
    const idx = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = j * (nu + 1) + i, b = a + 1, d = a + nu + 1, e = d + 1;
        if (valid[a] && valid[b] && valid[d] && valid[e]) idx.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    // Les images sont éclairées comme le relief (ombres portées comprises) ; les résultats
    // d'analyse restent en couleurs franches.
    if (lit) geo.computeVertexNormals();
    const mat = new (lit ? THREE.MeshLambertMaterial : THREE.MeshBasicMaterial)({
      map: texture, transparent: true, opacity: 1, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 - 2 * order,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 10 + order;
    mesh.raycast = () => {}; // Les mesures se font sur le terrain et les bâtiments.
    return { mesh, coverage: idx.length / 6, total: nu * nv };
  }

  /**
   * Polyligne drapée sur le relief : densifiée au pas du MNT et légèrement rehaussée.
   * pts : [[X, Y], …]. Renvoie des tronçons de Vector3 (coupés hors de la maquette).
   */
  drapeLine(pts, lift = 0) {
    const t = this.scene.terrain;
    const step = Math.max(Math.min(t.dx, t.dy) / 2, 1e-6);
    const parts = [];
    let cur = [];
    const push = (X, Y) => {
      const h = heightAt(this.scene, X, Y);
      if (h === null) { if (cur.length > 1) parts.push(cur); cur = []; return; }
      cur.push(this.toLocal(X, Y, h + lift));
    };
    for (let i = 0; i < pts.length; i++) {
      const b = pts[i];
      if (i === 0) { push(b[0], b[1]); continue; }
      const a = pts[i - 1];
      const n = Math.min(Math.max(1, Math.ceil(dist2D(a, b) / step)), 2000);
      for (let k = 1; k <= n; k++) push(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
    }
    if (cur.length > 1) parts.push(cur);
    return parts;
  }

  /**
   * Polygones extrudés (projets, bâtiments importés) : la base est posée au point le plus bas
   * du relief sous le contour. items : [{ rings: [[[X, Y], …], …], height }].
   */
  buildExtrusions(items, color, opacity = 0.9) {
    const geoms = [];
    for (const it of items) {
      if (!(it.height > 0) || !it.rings.length || it.rings[0].length < 3) continue;
      let base = Infinity;
      for (const p of it.rings[0]) { const h = heightAt(this.scene, p[0], p[1]); if (h !== null) base = Math.min(base, h); }
      if (!Number.isFinite(base)) continue;
      const toV = (ring) => {
        const r = ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
          ? ring.slice(0, -1) : ring;
        return r.map(([X, Y]) => new THREE.Vector2(X - this.ox, Y - this.oy));
      };
      const shape = new THREE.Shape(toV(it.rings[0]));
      for (const h of it.rings.slice(1)) if (h.length >= 3) shape.holes.push(new THREE.Path(toV(h)));
      let g;
      try { g = new THREE.ExtrudeGeometry(shape, { depth: it.height, bevelEnabled: false, steps: 1 }); } catch (e) { continue; }
      g.rotateX(-Math.PI / 2);
      g.translate(0, base - this.zref, 0);
      g.deleteAttribute('uv');
      geoms.push(g.index ? g.toNonIndexed() : g);
    }
    if (!geoms.length) return null;
    const merged = mergeGeometries(geoms, false);
    merged.computeVertexNormals();
    const mesh = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ color, transparent: opacity < 1, opacity }));
    mesh.castShadow = true; mesh.receiveShadow = true;
    return mesh;
  }

  pickables() {
    return [this.terrainMesh, this.buildingsMesh].filter((m) => m && m.visible);
  }
}
