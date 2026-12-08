// Visionneuse de la maquette 3D exportée par le plugin QGIS « Maquette 3D ».
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import * as D from './data.js';
import { World } from './world.js';

// Source de la page telle que chargée, capturée avant toute modification du DOM :
// sert à « Enregistrer la page » avec les mesures et images ajoutées.
const PAGE_SOURCE = '<!DOCTYPE html>\n' + document.documentElement.outerHTML;

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
};

const COLORS = { point: '#ef4444', length: '#f59e0b', height: '#a855f7', area: '#3b82f6' };
const ICONS = { point: 'pin', length: 'ruler', height: 'height', area: 'area' };
const SVGNS = 'http://www.w3.org/2000/svg';
function icon(name) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS(SVGNS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
function iconButton(name, label, title, onclick, extra = '') {
  const b = el('button', { className: `btn small ${extra}`.trim(), title: title || label || '', onclick });
  b.append(icon(name));
  if (label) b.append(label);
  return b;
}
function badge(type) {
  const b = el('span', { className: 'badge', style: `background:${COLORS[type]}` });
  b.append(icon(ICONS[type]));
  return b;
}
function emptyState(iconName, text) {
  const d = el('div', { className: 'empty' });
  d.append(icon(iconName), el('div', { textContent: text }));
  return d;
}
const TOOL_NAMES = { point: 'Point', length: 'Longueur', height: 'Hauteur', area: 'Surface' };
const HINTS = {
  point: 'Cliquez sur la maquette pour relever la latitude, la longitude et l\'altitude d\'un point.',
  length: 'Cliquez les sommets de la ligne. Double-clic ou Entrée pour terminer, Retour arrière pour annuler le dernier point.',
  height: 'Cliquez le point bas puis le point haut (par exemple le pied puis le toit d\'un bâtiment).',
  area: 'Cliquez les sommets du polygone. Double-clic ou Entrée pour terminer.',
  'place-image': 'Cliquez deux coins opposés de l\'image sur la maquette.',
};

let scene, world, camera, renderer, labelRenderer, controls, view;
let dirty = true;
let tool = 'nav';
let measures = [];
let current = null; // mesure en cours de saisie
let hoverPt = null;
let overlays = [];
let counters = { point: 0, length: 0, height: 0, area: 0 };
let nextId = 1;
let placeImageCallback = null;
let placeImagePts = [];
let lastClick = { t: 0, x: -99, y: -99 };
const lineMaterials = new Set();
let initialView = null;

const invalidate = () => { dirty = true; };

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(toast._h);
  toast._h = setTimeout(() => { t.style.display = 'none'; }, ms);
}

// ---------------------------------------------------------------- initialisation

function init() {
  let raw;
  try {
    raw = JSON.parse($('#m3d-scene').textContent);
  } catch (e) {
    document.body.textContent = 'Données de la maquette illisibles : ' + e.message;
    return;
  }
  scene = D.decodeScene(raw);
  D.setUnit(scene.crs && scene.crs.unit_symbol);
  view = $('#view');

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  view.prepend(renderer.domElement);

  labelRenderer = new CSS2DRenderer({ element: $('#labels') });

  const s3 = new THREE.Scene();
  s3.add(new THREE.HemisphereLight(0xffffff, 0xa8a090, 1.5));
  const sun = new THREE.DirectionalLight(0xfff6e8, 1.8);
  sun.position.set(-1, 1.6, -0.6);
  s3.add(sun);

  world = new World(scene);
  s3.add(world.group);
  world.setExaggeration(Number(scene.options && scene.options.exaggeration) || 1);

  const texInfo = scene.texture;
  if (texInfo && texInfo.image) {
    const img = new Image();
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;
      world.texture = tex;
      world.terrainMaterial.map = $('#chk-texture').checked ? tex : null;
      world.terrainMaterial.vertexColors = !world.terrainMaterial.map;
      world.terrainMaterial.needsUpdate = true;
      invalidate();
      hideLoading();
    };
    img.onerror = hideLoading;
    img.src = texInfo.image;
  } else {
    setTimeout(hideLoading, 50);
  }
  world.buildTerrain(null);
  world.buildBuildings();

  const t = scene.terrain;
  const size = Math.max(t.dx * (t.nx - 1), t.dy * (t.ny - 1), 1);
  camera = new THREE.PerspectiveCamera(45, 1, size / 5000, size * 50);
  scene.size = size;

  controls = new MapControls(camera, renderer.domElement);
  controls.zoomToCursor = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.minDistance = size / 2000;
  controls.maxDistance = size * 10;
  controls.addEventListener('change', () => { updateNear(); invalidate(); });

  const zmid = (t.zmin + t.zmax) / 2 - world.zref;
  initialView = {
    target: [0, zmid * world.group.scale.y, 0],
    position: [0, zmid * world.group.scale.y + size * 0.75, size * 0.85],
  };
  setView(initialView);

  bindUi();
  fillInfo();
  loadQgisOverlays();
  restoreAnnotations();
  window.addEventListener('resize', resize);
  resize();
  renderList();
  requestAnimationFrame(loop);
  window.__m3d = { scene, world, camera, controls, measures, overlays, pickAt, setTool, finishCurrent, addOverlay, invalidate };
}

function hideLoading() {
  const l = $('#loading');
  if (!l) return;
  l.style.opacity = '0';
  setTimeout(() => l.remove(), 450);
}

function setView(v) {
  controls.target.set(...v.target);
  camera.position.set(...v.position);
  camera.up.set(0, 1, 0);
  controls.update();
  updateNear();
  invalidate();
}

function updateNear() {
  const d = camera.position.distanceTo(controls.target);
  camera.near = Math.max(d / 2000, scene.size / 1e6);
  camera.far = Math.max(d * 20, scene.size * 20);
  camera.updateProjectionMatrix();
  const az = controls.getAzimuthalAngle();
  $('#north svg').style.transform = `rotate(${az * 180 / Math.PI}deg)`;
}

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h);
  labelRenderer.setSize(w, h);
  // Le panneau latéral recouvre la droite de la vue : on décale le centre optique
  // pour que la maquette reste centrée dans la partie visible.
  const p = (!$('#app').classList.contains('collapsed') && w > 760) ? 376 : 0;
  camera.aspect = (w + p) / Math.max(h, 1);
  if (p) camera.setViewOffset(w + p, h, p, 0, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  for (const m of lineMaterials) m.resolution.set(w, h);
  invalidate();
}

function loop() {
  requestAnimationFrame(loop);
  if (!dirty) return;
  dirty = false;
  renderer.render(world.group.parent, camera);
  labelRenderer.render(world.group.parent, camera);
}

// ---------------------------------------------------------------- sélection 3D

const raycaster = new THREE.Raycaster();

/** Point de la maquette sous le pixel (x, y) relatif au canevas : { pt:[X,Y,Z], building } ou null. */
function pickAt(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2((x / r.width) * 2 - 1, -(y / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(world.pickables(), false);
  if (!hits.length) return null;
  const h = hits[0];
  const pt = world.fromWorldPoint(h.point);
  let building = null;
  if (h.object === world.buildingsMesh) building = world.buildingFromFace(h.faceIndex);
  return { pt, building };
}

let hoverPending = null;
function onPointerMove(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  hoverPending = [ev.clientX - r.left, ev.clientY - r.top];
  if (onPointerMove._raf) return;
  onPointerMove._raf = requestAnimationFrame(() => {
    onPointerMove._raf = null;
    const hit = pickAt(...hoverPending);
    hoverPt = hit ? hit.pt : null;
    const ll = hoverPt ? D.lonLatAt(scene, hoverPt[0], hoverPt[1]) : null;
    if (ll) {
      $('#cx').textContent = D.fmtLat(ll[1]);
      $('#cy').textContent = D.fmtLon(ll[0]);
    } else {
      $('#cx').textContent = hoverPt ? D.fmt(hoverPt[0]) : '—';
      $('#cy').textContent = hoverPt ? D.fmt(hoverPt[1]) : '—';
    }
    $('#cz').textContent = hoverPt ? D.fmtAlt(hoverPt[2]) : '—';
    if (current) { redrawMeasure(current); renderCurrent(); }
  });
}

let downPos = null;
function onPointerDown(ev) { downPos = [ev.clientX, ev.clientY, ev.button]; }

function onPointerUp(ev) {
  if (!downPos || ev.button !== 0 || downPos[2] !== 0) return;
  const moved = Math.hypot(ev.clientX - downPos[0], ev.clientY - downPos[1]);
  downPos = null;
  if (moved > 5 || tool === 'nav') return;
  const now = performance.now();
  // Le deuxième clic d'un double-clic n'ajoute pas de sommet.
  const isRepeat = now - lastClick.t < 400 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) < 5;
  lastClick = { t: now, x: ev.clientX, y: ev.clientY };
  if (isRepeat) return;
  const r = renderer.domElement.getBoundingClientRect();
  const hit = pickAt(ev.clientX - r.left, ev.clientY - r.top);
  if (!hit) { toast('Cliquez sur la maquette (terrain ou bâtiment).'); return; }
  addPoint(hit.pt, hit.building);
}

// ---------------------------------------------------------------- outils

function setTool(name) {
  if (current) finishCurrent();
  if (tool === 'place-image' && name !== 'place-image') { placeImageCallback = null; placeImagePts = []; }
  tool = name;
  document.querySelectorAll('#tools button').forEach((b) => b.classList.toggle('active', b.dataset.tool === name));
  view.classList.toggle('picking', name !== 'nav');
  const hint = $('#hint');
  hint.textContent = HINTS[name] || '';
  hint.style.display = HINTS[name] ? 'block' : 'none';
  $('#app').classList.toggle('picking-hint', !!HINTS[name]);
  if (name !== 'nav') showTab('measures');
}

function newMeasure(type) {
  counters[type] += 1;
  const prefix = { point: 'P', length: 'L', height: 'H', area: 'S' }[type];
  return { id: nextId++, type, name: `${prefix}${counters[type]}`, pts: [], visible: true, color: COLORS[type] };
}

function addPoint(pt, building) {
  if (tool === 'place-image') {
    placeImagePts.push(pt);
    if (placeImagePts.length === 2 && placeImageCallback) {
      const [a, b] = placeImagePts;
      const cb = placeImageCallback;
      placeImageCallback = null; placeImagePts = [];
      setTool('nav');
      cb([Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
    }
    return;
  }
  if (tool === 'point') {
    const m = newMeasure('point');
    m.pts.push(pt);
    if (building && building.attributes) m.attrs = building.attributes;
    commit(m);
    return;
  }
  if (!current) { current = newMeasure(tool); }
  const last = current.pts[current.pts.length - 1];
  if (last && D.dist3D(last, pt) < scene.size * 1e-5) return; // même sommet cliqué deux fois
  current.pts.push(pt);
  if (tool === 'height' && current.pts.length === 2) { finishCurrent(); return; }
  redrawMeasure(current);
  renderCurrent();
}

function finishCurrent() {
  const m = current;
  if (!m) return;
  current = null;
  const min = { length: 2, height: 2, area: 3 }[m.type];
  if (m.pts.length < min) {
    removeObjects(m);
    counters[m.type] -= 1;
    renderCurrent();
    invalidate();
    return;
  }
  commit(m);
}

function cancelCurrent() {
  if (!current) return;
  removeObjects(current);
  counters[current.type] -= 1;
  current = null;
  renderCurrent();
  invalidate();
}

function commit(m) {
  measures.push(m);
  redrawMeasure(m);
  renderCurrent();
  renderList();
}

// ---------------------------------------------------------------- calculs

function results(m, preview = null) {
  const pts = preview ? [...m.pts, preview] : m.pts;
  const out = [];
  if (m.type === 'point') {
    const p = pts[0];
    const ll = D.lonLatAt(scene, p[0], p[1]);
    if (ll) {
      out.push(['Latitude', D.fmtLat(ll[1])], ['Longitude', D.fmtLon(ll[0])]);
      out.push(['Lat. (DMS)', D.toDMS(ll[1], 'N', 'S')], ['Lon. (DMS)', D.toDMS(ll[0], 'E', 'O')]);
    } else {
      out.push(['X', D.fmt(p[0], 3)], ['Y', D.fmt(p[1], 3)]);
    }
    out.push(['Altitude', D.fmtAlt(p[2])]);
    const g = D.heightAt(scene, p[0], p[1]);
    if (g !== null && Math.abs(p[2] - g) > 0.05) out.push(['Hauteur / terrain', D.fmtLength(p[2] - g)]);
  } else if (m.type === 'length') {
    if (pts.length < 2) return out;
    const L = D.polylineLengths(scene, pts);
    out.push(['Longueur horizontale', D.fmtLength(L.length2d)]);
    out.push(['Longueur 3D (segments)', D.fmtLength(L.length3d)]);
    out.push(['Longueur suivant le terrain', D.fmtLength(L.lengthTerrain)]);
    out.push(['Dénivelé début → fin', D.fmtLength(pts[pts.length - 1][2] - pts[0][2])]);
    out.push(['Sommets', String(pts.length)]);
  } else if (m.type === 'height') {
    if (pts.length < 2) return out;
    const [a, b] = pts;
    const dz = b[2] - a[2], dh = D.dist2D(a, b);
    out.push(['Hauteur (ΔZ)', D.fmtLength(Math.abs(dz))]);
    out.push(['Distance horizontale', D.fmtLength(dh)]);
    out.push(['Distance inclinée', D.fmtLength(D.dist3D(a, b))]);
    if (dh > 1e-6) {
      out.push(['Pente', `${(100 * Math.abs(dz) / dh).toFixed(1)} % (${(Math.atan2(Math.abs(dz), dh) * 180 / Math.PI).toFixed(1)}°)`]);
    }
    out.push(['Altitude basse / haute', `${D.fmt(Math.min(a[2], b[2]))} / ${D.fmt(Math.max(a[2], b[2]))} m`]);
  } else if (m.type === 'area') {
    if (pts.length < 3) return out;
    out.push(['Surface horizontale', D.fmtArea(D.areaPlanimetric(pts))]);
    out.push(['Surface 3D (plan des sommets)', D.fmtArea(D.area3D(pts))]);
    out.push(['Surface développée du terrain', D.fmtArea(D.areaTerrain(scene, pts))]);
    out.push(['Périmètre horizontal', D.fmtLength(D.perimeter(pts, D.dist2D))]);
    out.push(['Périmètre 3D', D.fmtLength(D.perimeter(pts, D.dist3D))]);
  }
  return out;
}

// ---------------------------------------------------------------- dessin des mesures

let dotTexture = null;
function dot() {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(16, 16, 13, 0, Math.PI * 2);
  g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 5; g.strokeStyle = '#000'; g.stroke();
  dotTexture = new THREE.CanvasTexture(c);
  return dotTexture;
}

function makeLine(points, color, dashed = false) {
  const geo = new LineGeometry();
  geo.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
  const mat = new LineMaterial({
    color, linewidth: 2.5, depthTest: false, transparent: true, dashed,
    dashSize: scene.size / 150, gapSize: scene.size / 250,
  });
  mat.resolution.set(view.clientWidth, view.clientHeight);
  lineMaterials.add(mat);
  const line = new Line2(geo, mat);
  if (dashed) line.computeLineDistances();
  line.renderOrder = 1000;
  line.raycast = () => {};
  return line;
}

function makeLabel(text, pos, big = false, color = null) {
  const div = el('div', { className: 'lbl' + (big ? ' big' : ''), textContent: text });
  if (color) div.style.setProperty('--c', color);
  const o = new CSS2DObject(div);
  o.position.copy(pos);
  o.userData.isLabel = true;
  return o;
}

function removeObjects(m) {
  if (!m.obj) return;
  m.obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) { lineMaterials.delete(o.material); o.material.dispose(); }
    if (o.isCSS2DObject) o.element.remove();
  });
  world.measureGroup.remove(m.obj);
  m.obj = null;
}

function redrawMeasure(m) {
  removeObjects(m);
  const g = new THREE.Group();
  m.obj = g;
  g.visible = m.visible;
  world.measureGroup.add(g);
  const preview = (m === current && hoverPt && tool === m.type) ? hoverPt : null;
  const pts = preview ? [...m.pts, preview] : m.pts;
  const L = pts.map((p) => world.toLocal(...p));
  const color = new THREE.Color(m.color);

  if (L.length) {
    const geo = new THREE.BufferGeometry().setFromPoints(m.pts.map((p) => world.toLocal(...p)));
    const mat = new THREE.PointsMaterial({
      size: 11, sizeAttenuation: false, map: dot(), color, alphaTest: 0.3, depthTest: false, transparent: true,
    });
    const pts3 = new THREE.Points(geo, mat);
    pts3.renderOrder = 1001;
    pts3.raycast = () => {};
    g.add(pts3);
  }

  if (m.type === 'point') {
    g.add(makeLabel(m.name, L[0], true, m.color));
  } else if (m.type === 'length' && L.length >= 2) {
    g.add(makeLine(L, color));
    for (let i = 1; i < pts.length; i++) {
      const mid = L[i - 1].clone().add(L[i]).multiplyScalar(0.5);
      if (pts.length > 2) g.add(makeLabel(D.fmtLength(D.dist2D(pts[i - 1], pts[i])), mid));
    }
    const tot = D.polylineLengths(scene, pts).length2d;
    g.add(makeLabel(`${m.name} · ${D.fmtLength(tot)}`, L[L.length - 1], true, m.color));
  } else if (m.type === 'height' && L.length >= 2) {
    const [a, b] = pts[0][2] <= pts[1][2] ? [pts[0], pts[1]] : [pts[1], pts[0]];
    const la = world.toLocal(...a), lb = world.toLocal(...b);
    const lc = world.toLocal(b[0], b[1], a[2]);
    g.add(makeLine([la, lb], color));
    g.add(makeLine([la, lc, lb], color, true));
    const midV = lc.clone().add(lb).multiplyScalar(0.5);
    g.add(makeLabel(`${m.name} · ΔZ ${D.fmtLength(b[2] - a[2])}`, midV, true, m.color));
    if (D.dist2D(a, b) > 1e-6) g.add(makeLabel(D.fmtLength(D.dist2D(a, b)), la.clone().add(lc).multiplyScalar(0.5)));
  } else if (m.type === 'area' && L.length >= 2) {
    g.add(makeLine([...L, L[0]], color));
    if (pts.length >= 3) {
      const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const geo = new THREE.BufferGeometry().setFromPoints(L);
      geo.setIndex(tris.flat());
      const fill = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.25, depthTest: false, side: THREE.DoubleSide,
      }));
      fill.renderOrder = 999;
      fill.raycast = () => {};
      g.add(fill);
      const c = L.reduce((s, v) => s.add(v), new THREE.Vector3()).multiplyScalar(1 / L.length);
      g.add(makeLabel(`${m.name} · ${D.fmtArea(D.areaPlanimetric(pts))}`, c, true, m.color));
    }
  }
  invalidate();
}

// ---------------------------------------------------------------- panneau des mesures

function resultTable(rows) {
  const tb = el('table');
  for (const [k, v] of rows) tb.append(el('tr', {}, el('td', { textContent: k }), el('td', { textContent: v })));
  return tb;
}

function renderCurrent() {
  const box = $('#current');
  box.innerHTML = '';
  if (!current) return;
  const preview = hoverPt && tool === current.type ? hoverPt : null;
  const rows = results(current, preview);
  const card = el('div', { className: 'card current' },
    el('h3', {}, badge(current.type),
      el('span', { className: 't', textContent: `${TOOL_NAMES[current.type]} en cours (${current.pts.length} point${current.pts.length > 1 ? 's' : ''})` })),
    rows.length ? resultTable(rows) : el('div', { className: 'muted', textContent: 'Cliquez sur la maquette…' }),
  );
  const btns = el('div', { className: 'row' });
  if (current.type !== 'height') btns.append(el('button', { className: 'btn small primary', textContent: 'Terminer', onclick: finishCurrent }));
  btns.append(el('button', { className: 'btn small', textContent: 'Retirer le dernier point', onclick: undoPoint }));
  btns.append(el('button', { className: 'btn small ghost danger', textContent: 'Abandonner', onclick: cancelCurrent }));
  card.append(btns);
  box.append(card);
}

function undoPoint() {
  if (!current) return;
  current.pts.pop();
  if (!current.pts.length) { cancelCurrent(); return; }
  redrawMeasure(current);
  renderCurrent();
}

function renderList() {
  const box = $('#measure-list');
  box.innerHTML = '';
  $('#count-measures').textContent = String(measures.length);
  if (!measures.length && !current) {
    box.append(emptyState('ruler', 'Aucune mesure pour l\'instant. Choisissez un outil dans la barre du haut puis cliquez sur la maquette.'));
    return;
  }
  for (const m of [...measures].reverse()) {
    const name = el('span', { className: 't', textContent: `${m.name} · ${TOOL_NAMES[m.type]}`, title: 'Double-cliquer pour renommer' });
    name.ondblclick = () => {
      const n = prompt('Nom de la mesure', m.name);
      if (n) { m.name = n; redrawMeasure(m); renderList(); }
    };
    const vis = el('input', { type: 'checkbox', checked: m.visible, title: 'Afficher / masquer' });
    vis.onchange = () => { m.visible = vis.checked; if (m.obj) m.obj.visible = m.visible; invalidate(); };
    const actions = [name, vis];
    if (m.type === 'point') {
      actions.push(iconButton('copy', '', 'Copier X Y Z',
        () => copy(pointText(m.pts[0])), 'ghost'));
    }
    actions.push(iconButton('target', '', 'Centrer la vue', () => focusOn(m.pts), 'ghost'));
    actions.push(iconButton('x', '', 'Supprimer', () => deleteMeasure(m), 'ghost danger'));
    const card = el('div', { className: 'card' },
      el('h3', {}, badge(m.type), ...actions),
      resultTable(results(m)),
    );
    if (m.attrs && Object.keys(m.attrs).length) {
      const det = el('details', {}, el('summary', { className: 'muted', textContent: 'Attributs du bâtiment' }),
        resultTable(Object.entries(m.attrs).map(([k, v]) => [k, String(v)])));
      card.append(det);
    }
    box.append(card);
  }
}

function deleteMeasure(m) {
  removeObjects(m);
  measures = measures.filter((x) => x !== m);
  window.__m3d.measures = measures;
  renderList();
  invalidate();
}

function focusOn(pts) {
  const L = pts.map((p) => world.toLocal(...p).applyMatrix4(world.group.matrixWorld));
  const box = new THREE.Box3().setFromPoints(L);
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getSize(new THREE.Vector3()).length(), scene.size / 20);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(c);
  camera.position.copy(c.clone().add(dir.multiplyScalar(r * 1.6)));
  controls.update();
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copié dans le presse-papiers');
  } catch (e) {
    const ta = el('textarea', { value: text });
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('Copié dans le presse-papiers'); } catch (e2) { prompt('Copiez le texte :', text); }
    ta.remove();
  }
}

function download(name, blob) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function safeName(s) {
  return (s || 'maquette').replace(/[^\p{L}\p{N}_ -]+/gu, '').trim().replace(/\s+/g, '_') || 'maquette';
}

/** Texte copié pour un point : « lat, lon, altitude m » (WGS84), ou X Y Z sans grille WGS84. */
function pointText(p) {
  const ll = D.lonLatAt(scene, p[0], p[1]);
  if (ll) return `${ll[1].toFixed(7)}, ${ll[0].toFixed(7)}, ${p[2].toFixed(2)} m`;
  return `${p[0].toFixed(3)}\t${p[1].toFixed(3)}\t${p[2].toFixed(2)}`;
}

/** Coordonnées GeoJSON [lon, lat, altitude] en WGS84 (RFC 7946), ou celles du SCR sans grille. */
function geoCoord(p) {
  const ll = D.lonLatAt(scene, p[0], p[1]);
  return ll ? [+ll[0].toFixed(8), +ll[1].toFixed(8), +p[2].toFixed(2)] : p;
}

function exportGeoJSON() {
  const wgs84 = !!scene.geo;
  const feats = measures.map((m) => {
    let geometry;
    const pts = m.pts.map(geoCoord);
    if (m.type === 'point') geometry = { type: 'Point', coordinates: pts[0] };
    else if (m.type === 'area') geometry = { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
    else geometry = { type: 'LineString', coordinates: pts };
    const properties = { nom: m.name, type: TOOL_NAMES[m.type] };
    for (const [k, v] of results(m)) properties[k] = v;
    if (m.attrs) properties.attributs_batiment = m.attrs;
    return { type: 'Feature', geometry, properties };
  });
  const fc = { type: 'FeatureCollection', name: scene.title || 'mesures', features: feats };
  const auth = scene.crs && scene.crs.authid;
  if (!wgs84 && auth && /^EPSG:\d+$/i.test(auth)) fc.crs = { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${auth.split(':')[1]}` } };
  download(`${safeName(scene.title)}_mesures.geojson`, new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' }));
}

function copyPointsCsv() {
  const pts = measures.filter((m) => m.type === 'point');
  if (!pts.length) { toast('Aucun point relevé.'); return; }
  const lines = scene.geo
    ? ['nom;latitude;longitude;altitude_m', ...pts.map((m) => {
      const ll = D.lonLatAt(scene, m.pts[0][0], m.pts[0][1]);
      return `${m.name};${ll[1].toFixed(7)};${ll[0].toFixed(7)};${m.pts[0][2].toFixed(2)}`;
    })]
    : ['nom;X;Y;Z', ...pts.map((m) => `${m.name};${m.pts[0][0].toFixed(3)};${m.pts[0][1].toFixed(3)};${m.pts[0][2].toFixed(2)}`)];
  copy(lines.join('\n'));
}

// ---------------------------------------------------------------- images géoréférencées

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image illisible'));
    img.src = src;
  });
}

function readFile(file, asText) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    if (asText) r.readAsText(file); else r.readAsDataURL(file);
  });
}

/** Ajoute une image drapée. o : { name, src, aff, opacity, visible, source } */
async function addOverlay(o) {
  const img = await loadImage(o.src);
  const tex = new THREE.Texture(img);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.needsUpdate = true;
  const ov = {
    id: nextId++, name: o.name, src: o.src, aff: o.aff, width: img.naturalWidth, height: img.naturalHeight,
    opacity: o.opacity ?? 1, visible: o.visible ?? true, source: o.source || 'page', texture: tex,
  };
  const built = world.buildOverlayMesh(tex, ov.aff, ov.width, ov.height, overlays.length);
  ov.mesh = built.mesh;
  ov.mesh.material.opacity = ov.opacity;
  ov.mesh.visible = ov.visible;
  world.overlayGroup.add(ov.mesh);
  overlays.push(ov);
  renderImages();
  invalidate();
  if (built.coverage === 0) toast(`« ${ov.name} » est en dehors de l'emprise de la maquette.`, 4000);
  return ov;
}

function removeOverlay(ov) {
  world.overlayGroup.remove(ov.mesh);
  ov.mesh.geometry.dispose(); ov.mesh.material.dispose(); ov.texture.dispose();
  overlays = overlays.filter((x) => x !== ov);
  window.__m3d.overlays = overlays;
  renderImages();
  invalidate();
}

function renderImages() {
  const box = $('#image-list');
  box.innerHTML = '';
  $('#count-images').textContent = String(overlays.length);
  if (!overlays.length) { box.append(emptyState('image', 'Aucune image géoréférencée.')); return; }
  for (const ov of [...overlays].reverse()) {
    const vis = el('input', { type: 'checkbox', checked: ov.visible });
    vis.onchange = () => { ov.visible = vis.checked; ov.mesh.visible = ov.visible; invalidate(); };
    const op = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: ov.opacity });
    op.oninput = () => { ov.opacity = Number(op.value); ov.mesh.material.opacity = ov.opacity; invalidate(); };
    const c0 = D.affinePoint(ov.aff, ov.width, ov.height, 0, 0), c1 = D.affinePoint(ov.aff, ov.width, ov.height, 1, 1);
    box.append(el('div', { className: 'card' },
      el('h3', {}, el('span', { className: 'badge', style: 'background:linear-gradient(135deg,#10b981,#0ea5e9)' }, icon('image')),
        el('span', { className: 't', textContent: ov.name, title: ov.name }), vis,
        iconButton('target', '', 'Centrer la vue', () => focusOn([[c0[0], c0[1], D.heightAt(scene, c0[0], c0[1]) ?? world.zref], [c1[0], c1[1], D.heightAt(scene, c1[0], c1[1]) ?? world.zref]]), 'ghost'),
        iconButton('x', '', 'Retirer', () => removeOverlay(ov), 'ghost danger')),
      el('div', { className: 'row' }, el('label', { textContent: 'Opacité' }), op),
      el('div', { className: 'muted', textContent: `${ov.width} × ${ov.height} px · ${ov.source === 'qgis' ? 'exportée depuis QGIS' : 'ajoutée dans la page'}` }),
    ));
  }
}

function loadQgisOverlays() {
  for (const o of scene.overlays) {
    if (!o.image || !o.extent) continue;
    loadImage(o.image).then((img) => addOverlay({
      name: o.name, src: o.image, aff: D.affineFromExtent(o.extent, img.naturalWidth, img.naturalHeight),
      opacity: o.opacity ?? 0.8, source: 'qgis',
    }));
  }
  renderImages();
}

const WORLD_EXT = /\.(jgw|jpgw|pgw|pngw|tfw|tifw|wld|gfw|bpw|wbw)$/i;

async function onImageFiles(files) {
  const worlds = {}, images = [];
  for (const f of files) {
    if (WORLD_EXT.test(f.name)) worlds[f.name.replace(/\.[^.]+$/, '').toLowerCase()] = f;
    else images.push(f);
  }
  if (!images.length) { toast('Sélectionnez aussi le fichier image.'); return; }
  for (const f of images) {
    let src;
    try {
      src = await readFile(f, false);
      await loadImage(src);
    } catch (e) {
      toast(`Image « ${f.name} » illisible par le navigateur (les GeoTIFF ne sont pas pris en charge : exportez-la en JPEG ou PNG avec un fichier .jgw/.pgw).`, 6000);
      continue;
    }
    const wf = worlds[f.name.replace(/\.[^.]+$/, '').toLowerCase()];
    if (wf) {
      try {
        const aff = D.parseWorldFile(await readFile(wf, true));
        await addOverlay({ name: f.name, src, aff, opacity: 1 });
        continue;
      } catch (e) {
        toast(e.message, 4000);
      }
    }
    await askPlacement(f.name, src);
  }
}

function askPlacement(name, src) {
  return new Promise((resolve) => {
    const [xmin, ymin, xmax, ymax] = scene.extent;
    const box = $('#modal-box');
    box.innerHTML = '';
    const inp = (v) => el('input', { type: 'number', step: 'any', value: v.toFixed(2) });
    const fx0 = inp(xmin), fy0 = inp(ymin), fx1 = inp(xmax), fy1 = inp(ymax);
    const close = () => { $('#modal').style.display = 'none'; resolve(); };
    const place = async (ext) => {
      const img = await loadImage(src);
      await addOverlay({ name, src, aff: D.affineFromExtent(ext, img.naturalWidth, img.naturalHeight), opacity: 0.8 });
      showTab('images');
    };
    box.append(
      el('h2', { textContent: `Placer « ${name} »` }),
      el('p', { className: 'muted', textContent: 'Aucun fichier de géoréférencement trouvé. Indiquez l\'emprise de l\'image dans le SCR du projet, ou cliquez deux coins sur la maquette.' }),
      el('div', { className: 'grid2' },
        el('label', { textContent: 'X min (ouest)' }), fx0, el('label', { textContent: 'Y min (sud)' }), fy0,
        el('label', { textContent: 'X max (est)' }), fx1, el('label', { textContent: 'Y max (nord)' }), fy1),
      el('div', { className: 'row', style: 'justify-content:flex-end;margin-top:12px' },
        el('button', { className: 'btn ghost', textContent: 'Annuler', onclick: close }),
        el('button', {
          className: 'btn', textContent: 'Cliquer deux coins…',
          onclick: () => {
            $('#modal').style.display = 'none';
            setTool('place-image');
            placeImageCallback = async (ext) => { await place(ext); resolve(); };
          },
        }),
        el('button', {
          className: 'btn primary', textContent: 'Placer',
          onclick: async () => {
            const e = [fx0, fy0, fx1, fy1].map((i) => Number(i.value));
            if (e.some((v) => !Number.isFinite(v)) || e[2] <= e[0] || e[3] <= e[1]) { toast('Emprise invalide.'); return; }
            $('#modal').style.display = 'none';
            await place(e);
            resolve();
          },
        })),
    );
    $('#modal').style.display = 'flex';
  });
}

// ---------------------------------------------------------------- enregistrement de la page

function annotationsState() {
  return {
    version: 1,
    measures: measures.map((m) => ({ type: m.type, name: m.name, pts: m.pts, visible: m.visible, attrs: m.attrs })),
    counters,
    overlays: overlays.map((o) => (o.source === 'qgis'
      ? { source: 'qgis', name: o.name, opacity: o.opacity, visible: o.visible }
      : { source: 'page', name: o.name, src: o.src, aff: o.aff, opacity: o.opacity, visible: o.visible })),
    exaggeration: world.group.scale.y,
    view: { target: controls.target.toArray(), position: camera.position.toArray() },
  };
}

function savePage() {
  if (current) finishCurrent();
  const json = JSON.stringify(annotationsState()).replace(/</g, '\\u003c');
  const re = /(<script type="application\/json" id="m3d-annotations">)[\s\S]*?(<\/script>)/;
  if (!re.test(PAGE_SOURCE)) { toast('Impossible d\'enregistrer cette page.'); return; }
  const html = PAGE_SOURCE.replace(re, (_, a, b) => a + json + b);
  download(`${safeName(scene.title)}.html`, new Blob([html], { type: 'text/html' }));
  toast('Page enregistrée avec les mesures et les images ajoutées.', 3000);
}

function restoreAnnotations() {
  let st = null;
  try { st = JSON.parse($('#m3d-annotations').textContent); } catch (e) { st = null; }
  if (!st) return;
  if (st.exaggeration) setExaggeration(st.exaggeration);
  for (const m of st.measures || []) {
    const mm = { id: nextId++, type: m.type, name: m.name, pts: m.pts, visible: m.visible !== false, attrs: m.attrs, color: COLORS[m.type] };
    measures.push(mm);
    redrawMeasure(mm);
  }
  window.__m3d && (window.__m3d.measures = measures);
  if (st.counters) counters = { ...counters, ...st.counters };
  const pending = [];
  for (const o of st.overlays || []) {
    if (o.source === 'page' && o.src && o.aff) pending.push(addOverlay(o));
  }
  // État des images exportées depuis QGIS (chargées de façon asynchrone).
  const qs = (st.overlays || []).filter((o) => o.source === 'qgis');
  if (qs.length) {
    const apply = () => {
      for (const s of qs) {
        const ov = overlays.find((x) => x.source === 'qgis' && x.name === s.name);
        if (!ov) continue;
        ov.opacity = s.opacity; ov.visible = s.visible;
        ov.mesh.material.opacity = s.opacity; ov.mesh.visible = s.visible;
      }
      renderImages(); invalidate();
    };
    setTimeout(apply, 300);
  }
  if (st.view) setView(st.view);
}

// ---------------------------------------------------------------- interface

function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
}

function setExaggeration(f) {
  const old = world.group.scale.y;
  world.setExaggeration(f);
  // Garder la cible de la caméra à la même altitude réelle.
  controls.target.y = controls.target.y / old * f;
  camera.position.y = camera.position.y - controls.target.y / f * old + controls.target.y;
  controls.update();
  $('#exag').value = f;
  $('#exag-val').textContent = `×${Number(f).toFixed(1)}`;
  invalidate();
}

const SOURCE_KINDS = {
  relief: ['Relief (MNT)', 'mountain', 'linear-gradient(135deg,#16a34a,#84cc16)'],
  batiments: ['Bâtiments', 'building', 'linear-gradient(135deg,#64748b,#94a3b8)'],
  fond: ['Fond drapé', 'top', 'linear-gradient(135deg,#0ea5e9,#6366f1)'],
  image: ['Image géoréférencée', 'image', 'linear-gradient(135deg,#10b981,#0ea5e9)'],
};

function sourceRows(src) {
  return [
    ['Producteur', src.producer],
    ['Licence', src.licence, src.licence_url],
    ['Service / origine', src.service],
    ['Résolution', src.resolution],
    ['Détails', src.details],
    ['Mention à reproduire', src.attribution],
    [src.licence_url ? 'Téléchargé le' : 'Exporté le', src.date],
  ].filter((r) => r[1]);
}

function renderSources() {
  const list = scene.sources || [];
  $('#count-sources').textContent = String(list.length);
  const box = $('#source-list');
  box.innerHTML = '';
  if (!list.length) {
    box.append(emptyState('book', scene.attributions && scene.attributions.length
      ? scene.attributions.join(' · ') : 'Aucune référence enregistrée pour cette maquette.'));
    $('#btn-copy-sources').disabled = true;
    return;
  }
  for (const src of list) {
    const [label, ic, bg] = SOURCE_KINDS[src.kind] || ['Donnée', 'file', '#64748b'];
    const kv = el('div', { className: 'kv' });
    for (const [k, v, url] of sourceRows(src)) {
      const val = url && /^https:\/\//.test(url)
        ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: v })
        : document.createTextNode(v);
      kv.append(el('div', {}, el('span', { textContent: k }), val));
    }
    const b = el('span', { className: 'badge', style: `background:${bg}` });
    b.append(icon(ic));
    box.append(el('div', { className: 'card' },
      el('h3', {}, b, el('span', { className: 't', textContent: label })),
      el('div', { className: 'sub', textContent: src.name }),
      kv));
  }
}

function sourcesText() {
  const lines = [`Références des données — ${scene.title || 'Maquette 3D'}`, ''];
  for (const src of scene.sources || []) {
    lines.push(`${(SOURCE_KINDS[src.kind] || ['Donnée'])[0]} : ${src.name}`);
    for (const [k, v, url] of sourceRows(src)) lines.push(`  ${k} : ${v}${url ? ` (${url})` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

function fillInfo() {
  const t = scene.terrain, [xmin, ymin, xmax, ymax] = scene.extent;
  const rows = [
    ['SCR', scene.crs ? `${scene.crs.authid || ''} ${scene.crs.description ? '— ' + scene.crs.description : ''}` : '—'],
    ['Emprise X', `${D.fmt(xmin)} → ${D.fmt(xmax)}`],
    ['Emprise Y', `${D.fmt(ymin)} → ${D.fmt(ymax)}`],
    ['Altitudes', `${D.fmt(t.zmin)} → ${D.fmt(t.zmax)}`],
    ['Grille du MNT', `${t.nx} × ${t.ny} nœuds, pas ${D.fmt(t.dx)} × ${D.fmt(t.dy)}`],
    ['Source du relief', scene.terrain.source || '—'],
    ['Bâtiments', String(scene.buildings.length)],
    ...(scene.attributions && scene.attributions.length ? [['Sources', scene.attributions.join(' · ')]] : []),
    ['Export', scene.created || '—'],
  ];
  if (scene.attributions && scene.attributions.length) $('#credits').textContent = scene.attributions.join(' · ');
  renderSources();
  const tb = $('#info');
  for (const [k, v] of rows) tb.append(el('tr', {}, el('td', { textContent: k }), el('td', { textContent: v })));
  $('#crs').textContent = scene.geo ? 'WGS84' : (scene.crs ? `${scene.crs.authid || ''}` : '');
  if (scene.geo) { $('#lx').textContent = 'LAT'; $('#ly').textContent = 'LON'; }
  $('#subtitle').textContent = [scene.crs && scene.crs.authid, `${scene.buildings.length} bâtiment${scene.buildings.length > 1 ? 's' : ''}`, scene.created].filter(Boolean).join(' · ');
  if (!scene.buildings.length) $('#chk-buildings').disabled = true;
  if (scene.terrain.mask) $('#chk-base').disabled = true;
  if (!scene.texture) $('#chk-texture').disabled = true;
}

function bindUi() {
  const canvas = renderer.domElement;
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointerleave', () => { hoverPt = null; if (current) { redrawMeasure(current); renderCurrent(); } });
  canvas.addEventListener('dblclick', (e) => { e.preventDefault(); if (current && current.type !== 'height') finishCurrent(); });
  document.querySelectorAll('#tools button').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'Enter') finishCurrent();
    else if (e.key === 'Escape') { if (current) cancelCurrent(); else setTool('nav'); }
    else if (e.key === 'Backspace') { e.preventDefault(); undoPoint(); }
  });
  $('#btn-clear').onclick = () => {
    if (!measures.length || !confirm('Effacer toutes les mesures ?')) return;
    for (const m of measures) removeObjects(m);
    measures = []; window.__m3d.measures = measures;
    counters = { point: 0, length: 0, height: 0, area: 0 };
    renderList(); invalidate();
  };
  $('#btn-geojson').onclick = () => { if (!measures.length) toast('Aucune mesure à exporter.'); else exportGeoJSON(); };
  $('#btn-copy-points').onclick = copyPointsCsv;
  $('#btn-copy-sources').onclick = () => copy(sourcesText());
  $('#btn-save').onclick = savePage;
  $('#btn-panel').onclick = () => {
    const c = $('#app').classList.toggle('collapsed');
    $('#btn-panel').classList.toggle('active', !c);
    resize();
  };
  $('#btn-panel').classList.add('active');
  $('#btn-add-image').onclick = () => $('#file-image').click();
  $('#file-image').onchange = (e) => { onImageFiles([...e.target.files]); e.target.value = ''; };
  $('#exag').oninput = (e) => setExaggeration(Number(e.target.value));
  $('#chk-texture').onchange = (e) => {
    const on = e.target.checked && world.texture;
    world.terrainMaterial.map = on ? world.texture : null;
    world.terrainMaterial.vertexColors = !on;
    world.terrainMaterial.needsUpdate = true;
    invalidate();
  };
  $('#chk-buildings').onchange = (e) => {
    if (world.buildingsMesh) { world.buildingsMesh.visible = e.target.checked; world.buildingsEdges.visible = e.target.checked; }
    invalidate();
  };
  $('#chk-base').onchange = (e) => { if (world.baseMesh) world.baseMesh.visible = e.target.checked; invalidate(); };
  $('#chk-labels').onchange = (e) => { $('#labels').style.visibility = e.target.checked ? 'visible' : 'hidden'; };
  $('#btn-reset').onclick = () => setView(initialView);
  $('#north').onclick = () => setView(initialView);
  $('#btn-top').onclick = () => {
    const tgt = controls.target.clone();
    const d = camera.position.distanceTo(tgt);
    camera.position.set(tgt.x, tgt.y + d, tgt.z + d * 0.001);
    controls.update();
  };
  $('#btn-png').onclick = () => {
    renderer.render(world.group.parent, camera);
    renderer.domElement.toBlob((b) => download(`${safeName(scene.title)}.png`, b));
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
