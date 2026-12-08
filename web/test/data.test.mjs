// Tests des calculs de la visionneuse : node --test web/test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../src/data.js';

function planeScene() {
  // Grille 3 × 3 sur [0, 100] × [0, 100], z = x / 10 (plan incliné de 10 %)
  const z = new Float32Array([0, 5, 10, 0, 5, 10, 0, 5, 10]);
  const heights = D.bytesToBase64(new Uint8Array(z.buffer));
  return D.decodeScene({ extent: [0, 0, 100, 100], terrain: { nx: 3, ny: 3, heights } });
}

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

test('décodage et interpolation', () => {
  const s = planeScene();
  assert.equal(s.terrain.zmin, 0);
  assert.equal(s.terrain.zmax, 10);
  close(D.heightAt(s, 25, 40), 2.5);
  assert.equal(D.heightAt(s, 120, 40), null);
});

test('longueurs', () => {
  const s = planeScene();
  const L = D.polylineLengths(s, [[0, 50, 0], [100, 50, 10]]);
  close(L.length2d, 100);
  close(L.length3d, Math.hypot(100, 10));
  close(L.lengthTerrain, Math.hypot(100, 10), 1e-3);
});

test('surfaces', () => {
  const sq = [[0, 0, 0], [100, 0, 10], [100, 100, 10], [0, 100, 0]];
  close(D.areaPlanimetric(sq), 10000);
  close(D.area3D(sq), 100 * Math.hypot(100, 10));
  close(D.areaTerrain(planeScene(), sq), 100 * Math.hypot(100, 10), 1);
  close(D.perimeter(sq, D.dist2D), 400);
});

test('fichier world et emprise', () => {
  const aff = D.parseWorldFile('0.5\n0\n0\n-0.5\n1000.25\n2999.75\n');
  const [x0, y0] = D.affinePoint(aff, 200, 100, 0, 0);
  const [x1, y1] = D.affinePoint(aff, 200, 100, 1, 1);
  close(x0, 1000); close(y0, 3000); close(x1, 1100); close(y1, 2950);
  const aff2 = D.affineFromExtent([1000, 2950, 1100, 3000], 200, 100);
  assert.deepEqual(D.affinePoint(aff2, 200, 100, 1, 1).map((v) => +v.toFixed(6)), [1100, 2950]);
  assert.throws(() => D.parseWorldFile('1 2 3'));
});

test('conversion WGS84 par grille et format DMS', () => {
  // Grille 2 × 2 : lon = X / 100, lat = Y / 100 (ligne 0 = nord)
  const s = { extent: [0, 0, 100, 100], geo: { nx: 2, ny: 2, lon: [0, 1, 0, 1], lat: [1, 1, 0, 0] } };
  const [lon, lat] = D.lonLatAt(s, 25, 75);
  close(lon, 0.25); close(lat, 0.75);
  const [lon2] = D.lonLatAt(s, 150, 50); // extrapolation hors emprise
  close(lon2, 1.5);
  assert.equal(D.lonLatAt({ extent: [0, 0, 1, 1] }, 0, 0), null);
  assert.equal(D.toDMS(48.856614, 'N', 'S'), `48°51'23.81" N`);
  assert.equal(D.toDMS(-2.5, 'E', 'O'), `2°30'00.00" O`);
  assert.equal(D.fmtLat(-12.5), '12.500000° S');
  assert.equal(D.fmtAlt(245.321), '245.32 m');
});
