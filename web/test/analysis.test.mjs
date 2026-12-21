// Tests des analyses (surface, intervisibilité, champ de vision, cubatures, soleil, vecteurs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../src/data.js';
import * as A from '../src/analysis.js';
import * as V from '../src/vectors.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

/** Terrain plat (z = 100) de 0 à 200 m, pas 2 m, avec un bâtiment de 20 m au centre (90..110). */
function flatScene(withBuilding = true) {
  const nx = 101, ny = 101;
  const z = new Float32Array(nx * ny).fill(100);
  const heights = D.bytesToBase64(new Uint8Array(z.buffer));
  const buildings = withBuilding
    ? [{ rings: [[[90, 90], [110, 90], [110, 110], [90, 110], [90, 90]]], base: 100, height: 20 }]
    : [];
  return D.decodeScene({ extent: [0, 0, 200, 200], terrain: { nx, ny, heights }, buildings });
}

test('modèle de surface : toit des bâtiments', () => {
  const s = flatScene();
  const S = A.buildSurface(s);
  close(A.surfaceAt(S, 100, 100), 120);
  close(A.surfaceAt(S, 50, 50), 100);
  assert.equal(A.surfaceAt(S, 300, 50), null);
  const S0 = A.buildSurface(flatScene(false));
  assert.equal(S0.roof, null);
  close(A.surfaceAt(S0, 100, 100), 100);
});

test('intervisibilité : le bâtiment masque la cible', () => {
  const S = A.buildSurface(flatScene());
  const r = A.lineOfSight(S, [20, 100, 100], [180, 100, 100], 1.6, 1.6);
  assert.equal(r.visible, false);
  assert.ok(r.obstacle.pt[0] >= 89 && r.obstacle.pt[0] <= 91, `obstacle en ${r.obstacle.pt[0]}`);
  close(r.obstacle.pt[2], 120);
  // Derrière le bâtiment, le sol n'est pas vu ; devant, il l'est.
  const at = (x) => r.samples.reduce((b, s) => (Math.abs(s.x - x) < Math.abs(b.x - x) ? s : b));
  assert.equal(at(60).vis, true);
  assert.equal(at(150).vis, false);
  // À côté du bâtiment la vue est dégagée, et un observateur à 30 m voit par-dessus.
  assert.equal(A.lineOfSight(S, [20, 20, 100], [180, 20, 100], 1.6, 1.6).visible, true);
  assert.equal(A.lineOfSight(S, [20, 100, 100], [180, 100, 100], 30, 30).visible, true);
});

test('champ de vision : ombre du bâtiment', () => {
  const S = A.buildSurface(flatScene());
  const v = A.viewshed(S, [40, 100, 100], 1.6, 0, 150, 100);
  const cellAt = (x, y) => {
    const [xmin, , xmax, ymax] = v.extent;
    const c = Math.floor((x - xmin) / ((xmax - xmin) / v.nx)), r = Math.floor((ymax - y) / ((ymax - v.extent[1]) / v.ny));
    return v.data[r * v.nx + c];
  };
  assert.equal(cellAt(60, 100), 2);   // devant le bâtiment
  assert.equal(cellAt(150, 100), 1);  // derrière
  assert.equal(cellAt(60, 180), 2);   // dégagé
  assert.equal(cellAt(185, 185), 0);  // hors du rayon
  assert.ok(v.visibleArea > 0 && v.visibleArea < v.totalArea);
});

test('profil, cubatures et pente sur un plan incliné', () => {
  const z = new Float32Array([0, 5, 10, 0, 5, 10, 0, 5, 10]); // z = x / 10
  const s = D.decodeScene({ extent: [0, 0, 100, 100], terrain: { nx: 3, ny: 3, heights: D.bytesToBase64(new Uint8Array(z.buffer)) } });
  const S = A.buildSurface(s);
  const p = A.profile(S, [[0, 50, 0], [100, 50, 10]]);
  close(p.length, 100); close(p.min, 0); close(p.max, 10); close(p.gain, 10, 1e-6); close(p.loss, 0);
  close(p.slopeMean, 0.1); close(p.slopeMax, 0.1, 1e-6);
  const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const cf = A.cutFill(s, sq, 5);
  close(cf.cut, 100 * 50 * 2.5, 20); close(cf.fill, 100 * 50 * 2.5, 20); close(cf.mean, 5, 1e-3);
  const sa = A.slopeAspect(s, 50, 50);
  close(sa.percent, 10, 1e-6); assert.equal(sa.dir, 'O'); close(sa.aspect, 270, 1e-6);
});

test('position du soleil (NOAA)', () => {
  // Paris, solstice d'été 2024, midi solaire vers 11 h 51 UTC : hauteur ≈ 64,6°, plein sud.
  const p = A.sunPosition(new Date(Date.UTC(2024, 5, 21, 11, 51)), 48.8566, 2.3522);
  close(p.elevation, 64.7, 0.3); close(p.azimuth, 180, 2);
  // Équinoxe de printemps, matin : soleil à l'est, bas sur l'horizon.
  const m = A.sunPosition(new Date(Date.UTC(2024, 2, 20, 6, 30)), 48.8566, 2.3522);
  assert.ok(m.azimuth > 85 && m.azimuth < 100, `azimut ${m.azimuth}`);
  assert.ok(m.elevation > 2 && m.elevation < 12, `hauteur ${m.elevation}`);
  assert.ok(A.sunPosition(new Date(Date.UTC(2024, 11, 21, 0, 0)), 48.8566, 2.3522).elevation < -50);
});

test('inverse WGS84 et import de vecteurs', () => {
  const nx = 3, ny = 3;
  const z = new Float32Array(nx * ny).fill(0);
  // lon = 2 + X / 100000, lat = 48 + Y / 100000 avec un léger cisaillement
  const lon = [], lat = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const X = c * 500, Y = 1000 - r * 500;
    lon.push(2 + X / 1e5 + Y * 1e-7); lat.push(48 + Y / 1e5);
  }
  const s = D.decodeScene({
    extent: [0, 0, 1000, 1000], crs: { authid: 'EPSG:2154' },
    terrain: { nx, ny, heights: D.bytesToBase64(new Uint8Array(z.buffer)) }, geo: { nx, ny, lon, lat },
  });
  const [X, Y] = A.xyFromLonLat(s, ...D.lonLatAt(s, 321, 654));
  close(X, 321, 1e-6); close(Y, 654, 1e-6);

  const gj = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { nom: 'A', h: 12 }, geometry: { type: 'Point', coordinates: [2.005, 48.005] } },
      { type: 'Feature', properties: { nom: 'B' }, geometry: { type: 'MultiLineString', coordinates: [[[2.001, 48.001], [2.002, 48.002]], [[2.003, 48.003], [2.004, 48.004]]] } },
      { type: 'Feature', properties: { nom: 'loin' }, geometry: { type: 'Point', coordinates: [5, 45] } },
      { type: 'Feature', properties: { h: '7,5' }, geometry: { type: 'Polygon', coordinates: [[[2.006, 48.006], [2.007, 48.006], [2.007, 48.007], [2.006, 48.006]]] } },
    ],
  };
  const { features, epsg } = V.parseVectorText('test.geojson', JSON.stringify(gj));
  assert.equal(features.length, 5);
  assert.equal(V.detectCrs(s, features, epsg), 'wgs84');
  const r = V.toScene(s, features, 'wgs84');
  assert.equal(r.features.length, 4); assert.equal(r.outside, 1);
  const pt = r.features[0];
  close(pt.coords[1], 500, 1e-3); close(pt.coords[0], 500 - 500 * 1e-2, 1e-3);
  assert.equal(V.featureAt(r.features, pt.coords[0] + 1, pt.coords[1], 5).props.nom, 'A');
  assert.equal(V.featureAt(r.features, 0, 0, 5), null);
  assert.deepEqual(V.numericFields(r.features), ['h']);
  close(V.numericValue('7,5'), 7.5);
  // Coordonnées déjà dans le SCR de la maquette
  const native = V.parseGeoJSON({ type: 'Point', coordinates: [100, 200] });
  assert.equal(V.detectCrs(s, native, null), 'native');
  assert.equal(V.detectCrs(s, native, 2154), 'native');
  assert.throws(() => V.detectCrs(s, native, 3857), /non pris en charge/);
  assert.throws(() => V.parseVectorText('a.kmz', ''), /GeoJSON, KML ou GPX/);
});
