// Visionneuse de la maquette 3D exportée par le plugin QGIS « Maquette 3D ».
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import * as D from './data.js';
import * as A from './analysis.js';
import * as V from './vectors.js';
import { World } from './world.js';
import { language, setLanguage, tr, translatePage, trn } from './i18n.js';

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

const COLORS = {
  point: '#ef4444', length: '#f59e0b', height: '#a855f7', area: '#3b82f6',
  profile: '#0ea5e9', los: '#10b981', viewshed: '#22c55e', volume: '#d946ef',
};
const ICONS = {
  point: 'pin', length: 'ruler', height: 'height', area: 'area',
  profile: 'profile', los: 'los', viewshed: 'viewshed', volume: 'volume',
};
const VISIBLE = '#10b981', HIDDEN = '#ef4444';
// Nombre minimal de sommets et nombre qui termine automatiquement la saisie.
const MIN_PTS = { length: 2, height: 2, area: 3, profile: 2, los: 2, volume: 3, viewshed: 1, point: 1 };
const AUTO_END = { height: 2, los: 2, viewshed: 1, point: 1 };
const PREFIX = { point: 'P', length: 'L', height: 'H', area: 'S', profile: 'PR', los: 'V', viewshed: 'CV', volume: 'VOL' };
// Initiales anglaises des mesures (« S » désigne déjà le sud dans les coordonnées).
const PREFIX_EN = { ...PREFIX, area: 'A', profile: 'PR', los: 'LS', viewshed: 'VS' };
const prefix = (type) => (language() === 'en' ? PREFIX_EN : PREFIX)[type];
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
const TOOL_NAMES = {
  point: 'Point', length: 'Longueur', height: 'Hauteur', area: 'Surface',
  profile: 'Profil en long', los: 'Intervisibilité', viewshed: 'Champ de vision', volume: 'Cubature',
};
const HINTS = {
  point: 'Cliquez sur la maquette pour relever la latitude, la longitude et l\'altitude d\'un point.',
  length: 'Cliquez les sommets de la ligne. Double-clic ou Entrée pour terminer, Retour arrière pour annuler le dernier point.',
  height: 'Cliquez le point bas puis le point haut (par exemple le pied puis le toit d\'un bâtiment).',
  area: 'Cliquez les sommets du polygone. Double-clic ou Entrée pour terminer.',
  'place-image': 'Cliquez deux coins opposés de l\'image sur la maquette.',
  profile: 'Cliquez les sommets du tracé. Double-clic ou Entrée pour terminer et afficher le profil en long.',
  los: 'Cliquez la position de l\'observateur puis la cible : la ligne de visée tient compte du relief et des bâtiments.',
  viewshed: 'Cliquez la position de l\'observateur pour calculer ce qu\'il voit dans le rayon choisi.',
  volume: 'Cliquez les sommets de l\'emprise. Double-clic ou Entrée pour calculer les volumes de déblai et de remblai.',
};

let scene, world, camera, renderer, labelRenderer, controls, view, hemi, sunLight;
let dirty = true;
let tool = 'nav';
let measures = [];
let current = null; // mesure en cours de saisie
let hoverPt = null;
let overlays = [];
const ZERO_COUNTERS = { point: 0, length: 0, height: 0, area: 0, profile: 0, los: 0, viewshed: 0, volume: 0 };
let counters = { ...ZERO_COUNTERS };
let vectors = [];
// Paramètres des analyses de visibilité (hauteurs au-dessus de la surface, rayon en mètres).
const params = { observer: 1.6, target: 0, radius: 0 };
let surface = null;
const surf = () => (surface || (surface = A.buildSurface(scene)));
let nextId = 1;
let placeImageCallback = null;
let placeImagePts = [];
let lastClick = { t: 0, x: -99, y: -99 };
const lineMaterials = new Set();
let initialView = null;

const invalidate = () => { dirty = true; };
const niceRound = (v) => { const p = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9))); return Math.round(v / p) * p; };

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(toast._h);
  toast._h = setTimeout(() => { t.style.display = 'none'; }, ms);
}

// ---------------------------------------------------------------- initialisation

function init() {
  setLanguage(document.documentElement.lang);
  translatePage(document.body);
  let raw;
  try {
    raw = JSON.parse($('#m3d-scene').textContent);
  } catch (e) {
    document.body.textContent = tr('Données de la maquette illisibles : {error}', { error: e.message });
    return;
  }
  scene = D.decodeScene(raw);
  D.setUnit(scene.crs && scene.crs.unit_symbol);
  view = $('#view');

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  view.prepend(renderer.domElement);

  labelRenderer = new CSS2DRenderer({ element: $('#labels') });

  const s3 = new THREE.Scene();
  hemi = new THREE.HemisphereLight(0xffffff, 0xa8a090, 1.5);
  s3.add(hemi);
  sunLight = new THREE.DirectionalLight(0xfff6e8, 1.8);
  sunLight.position.set(-1, 1.6, -0.6);
  s3.add(sunLight, sunLight.target);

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
  params.radius = niceRound(size / 3);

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
  loadQgisVectors();
  initSun();
  restoreAnnotations();
  window.addEventListener('resize', resize);
  resize();
  renderList();
  requestAnimationFrame(loop);
  window.__m3d = {
    scene, world, camera, controls, measures, overlays, vectors, params, pickAt, setTool, finishCurrent,
    addOverlay, addVectorLayer, importVectorText, setSun, invalidate, surf,
  };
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
  if (moved > 5) return;
  if (tool === 'nav') { identifyAt(ev); return; }
  const now = performance.now();
  // Le deuxième clic d'un double-clic n'ajoute pas de sommet.
  const isRepeat = now - lastClick.t < 400 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) < 5;
  lastClick = { t: now, x: ev.clientX, y: ev.clientY };
  if (isRepeat) return;
  const r = renderer.domElement.getBoundingClientRect();
  const hit = pickAt(ev.clientX - r.left, ev.clientY - r.top);
  if (!hit) { toast(tr('Cliquez sur la maquette (terrain ou bâtiment).')); return; }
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
  hint.textContent = tr(HINTS[name] || '');
  hint.style.display = HINTS[name] ? 'block' : 'none';
  $('#app').classList.toggle('picking-hint', !!HINTS[name]);
  if (name !== 'nav') { showTab('measures'); closePopup(); }
  renderCurrent();
}

function newMeasure(type) {
  counters[type] = (counters[type] || 0) + 1;
  const m = { id: nextId++, type, name: `${prefix(type)}${counters[type]}`, pts: [], visible: true, color: COLORS[type] };
  if (type === 'los' || type === 'viewshed') m.params = { ...params };
  return m;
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
  if (AUTO_END[tool] && current.pts.length >= AUTO_END[tool]) { finishCurrent(); return; }
  redrawMeasure(current);
  renderCurrent();
}

function finishCurrent() {
  const m = current;
  if (!m) return;
  current = null;
  if (m.pts.length < MIN_PTS[m.type]) {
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
  if (m.type === 'volume' && !Number.isFinite(m.ref)) {
    const zs = m.pts.map((p) => D.heightAt(scene, p[0], p[1])).filter((z) => z !== null);
    m.ref = zs.length ? Math.round(Math.min(...zs) * 100) / 100 : m.pts[0][2];
  }
  if (m.type === 'viewshed' && !m.res) {
    // Laisse le navigateur afficher le message avant le calcul (une seconde environ).
    toast(tr('Calcul du champ de vision…'), 1500);
    setTimeout(() => { analyse(m); commit(m); }, 40);
    return;
  }
  analyse(m);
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
      out.push([tr('Latitude'), D.fmtLat(ll[1])], [tr('Longitude'), D.fmtLon(ll[0])]);
      out.push([tr('Lat. (DMS)'), D.toDMS(ll[1], tr('N'), tr('S'))], [tr('Lon. (DMS)'), D.toDMS(ll[0], tr('E'), tr('O'))]);
    } else {
      out.push(['X', D.fmt(p[0], 3)], ['Y', D.fmt(p[1], 3)]);
    }
    out.push([tr('Altitude'), D.fmtAlt(p[2])]);
    const g = D.heightAt(scene, p[0], p[1]);
    if (g !== null && Math.abs(p[2] - g) > 0.05) out.push([tr('Hauteur / terrain'), D.fmtLength(p[2] - g)]);
    const sa = A.slopeAspect(scene, p[0], p[1]);
    if (sa) out.push([tr('Pente du terrain'), sa.aspect === null ? tr('0 % (plat)')
      : tr('{percent} % ({slope}°), orientée {dir}', { percent: sa.percent.toFixed(1), slope: sa.slope.toFixed(1), dir: sa.dir })]);
  } else if (m.type === 'length') {
    if (pts.length < 2) return out;
    const L = D.polylineLengths(scene, pts);
    out.push([tr('Longueur horizontale'), D.fmtLength(L.length2d)]);
    out.push([tr('Longueur 3D (segments)'), D.fmtLength(L.length3d)]);
    out.push([tr('Longueur suivant le terrain'), D.fmtLength(L.lengthTerrain)]);
    out.push([tr('Dénivelé début → fin'), D.fmtLength(pts[pts.length - 1][2] - pts[0][2])]);
    out.push([tr('Sommets'), String(pts.length)]);
  } else if (m.type === 'height') {
    if (pts.length < 2) return out;
    const [a, b] = pts;
    const dz = b[2] - a[2], dh = D.dist2D(a, b);
    out.push([tr('Hauteur (ΔZ)'), D.fmtLength(Math.abs(dz))]);
    out.push([tr('Distance horizontale'), D.fmtLength(dh)]);
    out.push([tr('Distance inclinée'), D.fmtLength(D.dist3D(a, b))]);
    if (dh > 1e-6) {
      out.push([tr('Pente'), `${(100 * Math.abs(dz) / dh).toFixed(1)} % (${(Math.atan2(Math.abs(dz), dh) * 180 / Math.PI).toFixed(1)}°)`]);
    }
    out.push([tr('Altitude basse / haute'), `${D.fmt(Math.min(a[2], b[2]))} / ${D.fmt(Math.max(a[2], b[2]))} m`]);
  } else if (m.type === 'area') {
    if (pts.length < 3) return out;
    out.push([tr('Surface horizontale'), D.fmtArea(D.areaPlanimetric(pts))]);
    out.push([tr('Surface 3D (plan des sommets)'), D.fmtArea(D.area3D(pts))]);
    out.push([tr('Surface développée du terrain'), D.fmtArea(D.areaTerrain(scene, pts))]);
    out.push([tr('Périmètre horizontal'), D.fmtLength(D.perimeter(pts, D.dist2D))]);
    out.push([tr('Périmètre 3D'), D.fmtLength(D.perimeter(pts, D.dist3D))]);
  } else if (m.type === 'profile') {
    if (pts.length < 2) return out;
    const r = resOf(m, pts);
    out.push([tr('Longueur horizontale'), D.fmtLength(r.length)]);
    if (Number.isFinite(r.min)) {
      out.push([tr('Altitude min / max'), `${D.fmt(r.min)} / ${D.fmt(r.max)} m`]);
      out.push([tr('Dénivelé cumulé'), `+${D.fmt(r.gain)} m / −${D.fmt(r.loss)} m`]);
      out.push([tr('Pente moyenne'), fmtSlope(r.slopeMean)]);
      out.push([tr('Pente maximale'), fmtSlope(r.slopeMax)]);
    }
  } else if (m.type === 'los') {
    if (pts.length < 2) return out;
    const r = resOf(m, pts), p = m.params || params;
    out.push([tr('Cible'), r.visible ? tr('Visible') : tr('Masquée')]);
    if (r.obstacle) {
      out.push([tr('Premier obstacle'), tr('à {distance} de l\'observateur', { distance: D.fmtLength(r.obstacle.d) })]);
      out.push([tr('Dépassement de la visée'), D.fmtLength(r.obstacle.above)]);
      out.push([tr('Altitude de l\'obstacle'), D.fmtAlt(r.obstacle.pt[2])]);
    }
    out.push([tr('Distance horizontale'), D.fmtLength(r.distance)]);
    out.push([tr('Distance de visée'), D.fmtLength(r.distance3d)]);
    out.push([tr('Angle de site'), `${r.angle >= 0 ? '+' : ''}${r.angle.toFixed(2)}°`]);
    out.push([tr('Œil / cible'), `${D.fmt(r.eye[2])} m / ${D.fmt(r.tgt[2])} m (+${D.fmt(p.observer)} / +${D.fmt(p.target)} m)`]);
  } else if (m.type === 'viewshed') {
    const r = resOf(m, pts), p = m.params || params;
    out.push([tr('Observateur'), pointText(pts[0])]);
    out.push([tr('Hauteurs œil / cible'), `+${D.fmt(p.observer)} m / +${D.fmt(p.target)} m`]);
    out.push([tr('Rayon'), D.fmtLength(p.radius)]);
    if (r && r.totalArea) {
      out.push([tr('Surface visible'), `${D.fmtArea(r.visibleArea)} (${(100 * r.visibleArea / r.totalArea).toFixed(1)} %)`]);
      out.push([tr('Surface analysée'), D.fmtArea(r.totalArea)]);
    } else out.push([tr('Résultat'), tr('Hors de la maquette')]);
  } else if (m.type === 'volume') {
    if (pts.length < 3) return out;
    out.push([tr('Surface horizontale'), D.fmtArea(D.areaPlanimetric(pts))]);
    if (preview) { out.push([tr('Volumes'), tr('calculés à la fin de la saisie')]); return out; }
    const r = resOf(m, pts);
    out.push([tr('Altitude de référence'), D.fmtAlt(m.ref)]);
    out.push([tr('Déblai (terrain au-dessus)'), fmtVolume(r.cut)]);
    out.push([tr('Remblai (terrain au-dessous)'), fmtVolume(r.fill)]);
    out.push([tr('Bilan déblai − remblai'), fmtVolume(r.cut - r.fill)]);
    if (r.mean !== null) out.push([tr('Altitude moyenne du terrain'), D.fmtAlt(r.mean)]);
  }
  return out;
}

function fmtSlope(g) {
  return Number.isFinite(g) ? `${(100 * g).toFixed(1)} % (${(Math.atan(Math.abs(g)) * 180 / Math.PI).toFixed(1)}°)` : '—';
}

function fmtVolume(v) {
  if (!Number.isFinite(v)) return '—';
  const u = D.unit() === 'm' ? 'm³' : `${D.unit()}³`;
  return `${v.toLocaleString(tr('fr-FR'), { maximumFractionDigits: v < 100 ? 2 : 0 })} ${u}`;
}

/** Résultat d'une analyse : mis en cache pour une mesure terminée, recalculé pour l'aperçu. */
function compute(m, pts) {
  const p = m.params || params;
  if (m.type === 'profile') return A.profile(surf(), pts);
  if (m.type === 'los') return A.lineOfSight(surf(), pts[0], pts[1], p.observer, p.target);
  if (m.type === 'viewshed') return A.viewshed(surf(), pts[0], p.observer, p.target, p.radius) || { empty: true };
  if (m.type === 'volume') return A.cutFill(scene, pts, m.ref);
  return null;
}

function analyse(m) { if (!m.res) m.res = compute(m, m.pts); }

function resOf(m, pts) {
  if (pts === m.pts && m !== current) { analyse(m); return m.res; }
  return compute(m, pts);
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
    if (o.material) {
      if (o.userData.ownMap && o.material.map) o.material.map.dispose();
      lineMaterials.delete(o.material); o.material.dispose();
    }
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
  } else if (m.type === 'profile' && L.length >= 2) {
    for (const part of world.drapeLine(pts, lift())) g.add(makeLine(part, color));
    g.add(makeLabel(`${m.name} · ${D.fmtLength(D.polylineLengths(scene, pts).length2d)}`, L[L.length - 1], true, m.color));
  } else if (m.type === 'los' && L.length >= 2) {
    drawLos(m, g, pts);
  } else if (m.type === 'viewshed' && L.length) {
    drawViewshed(m, g, pts[0]);
  } else if (m.type === 'volume' && L.length >= 2) {
    g.add(makeLine([...L, L[0]], color));
    if (pts.length >= 3 && Number.isFinite(m.ref) && !preview) {
      // Plan de référence de la cubature
      const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => world.toLocal(p[0], p[1], m.ref)));
      geo.setIndex(tris.flat());
      const plane = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }));
      plane.renderOrder = 998;
      plane.raycast = () => {};
      g.add(plane);
      const ring = pts.map((p) => world.toLocal(p[0], p[1], m.ref));
      g.add(makeLine([...ring, ring[0]], color, true));
      const r = resOf(m, m.pts);
      const c = L.reduce((sum, v) => sum.add(v), new THREE.Vector3()).multiplyScalar(1 / L.length);
      g.add(makeLabel(tr('{name} · déblai {cut} · remblai {fill}', { name: m.name, cut: fmtVolume(r.cut), fill: fmtVolume(r.fill) }), c, true, m.color));
    }
  }
  invalidate();
}

/** Rehaussement des tracés drapés pour qu'ils restent au-dessus du maillage du relief. */
function lift() {
  const t = scene.terrain;
  return Math.max((t.zmax - t.zmin) * 0.002, Math.min(t.dx, t.dy) * 0.05, 0.05);
}

/** Ligne épaisse à couleurs par sommet (positions : Vector3[], colors : THREE.Color[]). */
function makeColorLine(points, colors, segments = false) {
  const geo = segments ? new LineSegmentsGeometry() : new LineGeometry();
  geo.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
  geo.setColors(colors.flatMap((c) => [c.r, c.g, c.b]));
  const mat = new LineMaterial({ color: 0xffffff, linewidth: 4, vertexColors: true, transparent: true, depthTest: true });
  mat.resolution.set(view.clientWidth, view.clientHeight);
  lineMaterials.add(mat);
  const line = segments ? new LineSegments2(geo, mat) : new Line2(geo, mat);
  line.renderOrder = 990;
  line.raycast = () => {};
  return line;
}

function drawLos(m, g, pts) {
  const r = resOf(m, pts);
  const eye = world.toLocal(...r.eye), tgt = world.toLocal(...r.tgt);
  const a = world.toLocal(...pts[0]), b = world.toLocal(...pts[1]);
  const green = new THREE.Color(VISIBLE), red = new THREE.Color(HIDDEN);
  if (r.eye[2] - pts[0][2] > 1e-3) g.add(makeLine([a, eye], new THREE.Color('#334155'), true));
  if (r.tgt[2] - pts[1][2] > 1e-3) g.add(makeLine([b, tgt], new THREE.Color('#334155'), true));
  if (r.visible) {
    g.add(makeLine([eye, tgt], green));
  } else {
    const f = r.obstacle.d / r.distance;
    const o = eye.clone().lerp(tgt, f);
    g.add(makeLine([eye, o], green));
    g.add(makeLine([o, tgt], red, true));
    const ob = world.toLocal(...r.obstacle.pt);
    const geo = new THREE.BufferGeometry().setFromPoints([ob]);
    const mk = new THREE.Points(geo, new THREE.PointsMaterial({ size: 13, sizeAttenuation: false, map: dot(), color: red, alphaTest: 0.3, depthTest: false, transparent: true }));
    mk.renderOrder = 1002; mk.raycast = () => {};
    g.add(mk);
    g.add(makeLabel(tr('Obstacle'), ob, false));
  }
  // Partie du sol vue (vert) ou cachée (rouge) le long de la visée.
  const lf = lift();
  const P = [], C = [];
  for (let i = 1; i < r.samples.length; i++) {
    const s0 = r.samples[i - 1], s1 = r.samples[i];
    if (s0.surface === null || s1.surface === null) continue;
    P.push(world.toLocal(s0.x, s0.y, s0.surface + lf), world.toLocal(s1.x, s1.y, s1.surface + lf));
    const c = s1.vis ? green : red;
    C.push(c, c);
  }
  if (P.length) g.add(makeColorLine(P, C, true));
  g.add(makeLabel(`${m.name} · ${r.visible ? tr('cible visible') : tr('cible masquée')}`, tgt, true, r.visible ? VISIBLE : HIDDEN));
}

function drawViewshed(m, g, O) {
  const r = resOf(m, m.pts);
  const p = m.params || params;
  const eye = world.toLocal(O[0], O[1], O[2] + p.observer), foot = world.toLocal(...O);
  if (p.observer > 0) g.add(makeLine([foot, eye], new THREE.Color('#334155'), true));
  // Cercle du rayon analysé
  const circle = [];
  for (let k = 0; k <= 128; k++) {
    const a = (k / 128) * Math.PI * 2;
    circle.push([O[0] + p.radius * Math.cos(a), O[1] + p.radius * Math.sin(a)]);
  }
  for (const part of world.drapeLine(circle, lift())) g.add(makeLine(part, new THREE.Color(m.color), true));
  if (r && !r.empty) {
    const c = document.createElement('canvas');
    c.width = r.nx; c.height = r.ny;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(r.nx, r.ny);
    for (let i = 0; i < r.data.length; i++) {
      const v = r.data[i];
      if (!v) continue;
      const [cr, cg, cb, ca] = v === 2 ? [16, 185, 129, 125] : [239, 68, 68, 105];
      img.data.set([cr, cg, cb, ca], i * 4);
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    const built = world.buildOverlayMesh(tex, D.affineFromExtent(r.extent, r.nx, r.ny), r.nx, r.ny, 20, false);
    built.mesh.userData.ownMap = true;
    g.add(built.mesh);
  }
  const pct = r && r.totalArea ? ` · ${(100 * r.visibleArea / r.totalArea).toFixed(0)} % visible` : '';
  g.add(makeLabel(`${m.name}${pct}`, eye, true, m.color));
}

// ---------------------------------------------------------------- panneau des mesures

function resultTable(rows) {
  const tb = el('table');
  for (const [k, v] of rows) tb.append(el('tr', {}, el('td', { textContent: k }), el('td', { textContent: v })));
  return tb;
}

function paramInput(key, label, min, step) {
  const inp = el('input', { type: 'number', min, step, value: params[key] });
  inp.onchange = () => {
    const v = Number(inp.value);
    if (!Number.isFinite(v) || v < min) { inp.value = params[key]; return; }
    params[key] = v;
    if (current && current.params) { current.params = { ...params }; redrawMeasure(current); }
  };
  return [el('label', { textContent: label }), inp];
}

/** Paramètres des outils de visibilité, affichés tant que l'outil est actif. */
function optionsCard() {
  if (tool !== 'los' && tool !== 'viewshed') return null;
  const grid = el('div', { className: 'grid2' },
    ...paramInput('observer', tr('Hauteur de l\'œil (m)'), 0, 0.1),
    ...paramInput('target', tr('Hauteur de la cible (m)'), 0, 0.1));
  if (tool === 'viewshed') grid.append(...paramInput('radius', tr('Rayon d\'analyse (m)'), 1, 10));
  return el('div', { className: 'card' },
    el('h3', {}, badge(tool), el('span', { className: 't', textContent: tr('{tool} : paramètres', { tool: tr(TOOL_NAMES[tool]) }) })),
    grid,
    el('div', { className: 'muted', style: 'margin-top:6px;font-size:12px', textContent: tr('Hauteurs au-dessus du sol ou du toit cliqué. Le relief et les bâtiments font obstacle.') }));
}

function renderCurrent() {
  const box = $('#current');
  box.innerHTML = '';
  const opts = optionsCard();
  if (opts) box.append(opts);
  if (!current) return;
  const preview = hoverPt && tool === current.type ? hoverPt : null;
  const rows = results(current, preview);
  const card = el('div', { className: 'card current' },
    el('h3', {}, badge(current.type),
      el('span', { className: 't', textContent: trn(current.pts.length, '{tool} en cours ({n} point)', '{tool} en cours ({n} points)', { tool: tr(TOOL_NAMES[current.type]) }) })),
    rows.length ? resultTable(rows) : el('div', { className: 'muted', textContent: tr('Cliquez sur la maquette…') }),
  );
  const btns = el('div', { className: 'row' });
  if (!AUTO_END[current.type]) btns.append(el('button', { className: 'btn small primary', textContent: tr('Terminer'), onclick: finishCurrent }));
  btns.append(el('button', { className: 'btn small', textContent: tr('Retirer le dernier point'), onclick: undoPoint }));
  btns.append(el('button', { className: 'btn small ghost danger', textContent: tr('Abandonner'), onclick: cancelCurrent }));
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
    box.append(emptyState('ruler', tr('Aucune mesure pour l\'instant. Choisissez un outil dans la barre d\'outils puis cliquez sur la maquette.')));
    return;
  }
  for (const m of [...measures].reverse()) {
    const name = el('span', { className: 't', textContent: `${m.name} · ${tr(TOOL_NAMES[m.type])}`, title: tr('Double-cliquer pour renommer') });
    name.ondblclick = () => {
      const n = prompt(tr('Nom de la mesure'), m.name);
      if (n) { m.name = n; redrawMeasure(m); renderList(); }
    };
    const vis = el('input', { type: 'checkbox', checked: m.visible, title: tr('Afficher / masquer') });
    vis.onchange = () => { m.visible = vis.checked; if (m.obj) m.obj.visible = m.visible; invalidate(); };
    const actions = [name, vis];
    if (m.type === 'point') {
      actions.push(iconButton('copy', '', tr('Copier X Y Z'),
        () => copy(pointText(m.pts[0])), 'ghost'));
    }
    actions.push(iconButton('target', '', tr('Centrer la vue'), () => focusOn(m.pts), 'ghost'));
    actions.push(iconButton('x', '', tr('Supprimer'), () => deleteMeasure(m), 'ghost danger'));
    const card = el('div', { className: 'card' },
      el('h3', {}, badge(m.type), ...actions),
      resultTable(results(m)),
    );
    if (m.type === 'profile' || m.type === 'los') card.append(profileChart(m));
    if (m.type === 'viewshed') card.append(legend([[VISIBLE, tr('visible')], [HIDDEN, tr('masqué')]]));
    if (m.type === 'volume') {
      const inp = el('input', { type: 'number', step: 0.1, value: m.ref, style: 'width:110px' });
      inp.onchange = () => {
        const v = Number(inp.value);
        if (!Number.isFinite(v)) { inp.value = m.ref; return; }
        m.ref = v; m.res = null; redrawMeasure(m); renderList();
      };
      card.append(el('div', { className: 'row' }, el('label', { textContent: tr('Altitude de référence (m)') }), inp));
    }
    if (m.attrs && Object.keys(m.attrs).length) {
      const det = el('details', {}, el('summary', { className: 'muted', textContent: tr('Attributs du bâtiment') }),
        resultTable(Object.entries(m.attrs).map(([k, v]) => [k, String(v)])));
      card.append(det);
    }
    box.append(card);
  }
}

function legend(items) {
  const d = el('div', { className: 'legend' });
  for (const [c, t] of items) d.append(el('span', {}, el('i', { style: `background:${c}` }), t));
  return d;
}

function svg(tag, attrs = {}) {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** Profil en long (relief, bâti, ligne de visée) en SVG, avec repère synchronisé sur la maquette. */
function profileChart(m) {
  const r = resOf(m, m.pts);
  const S = r.samples.filter((x) => (m.type === 'los' ? x.surface : x.terrain) !== null);
  const wrap = el('div', { className: 'chart' });
  if (S.length < 2) return wrap;
  const W = 320, H = 150, pl = 40, pr = 8, pt = 10, pb = 20;
  const D0 = S[0].d, D1 = S[S.length - 1].d;
  let zmin = Infinity, zmax = -Infinity;
  for (const x of S) {
    for (const v of [x.terrain, x.surface, m.type === 'los' ? x.line : null]) {
      if (v !== null && v !== undefined) { zmin = Math.min(zmin, v); zmax = Math.max(zmax, v); }
    }
  }
  const pad = Math.max((zmax - zmin) * 0.08, 0.5);
  zmin -= pad; zmax += pad;
  const X = (d) => pl + (d - D0) / Math.max(D1 - D0, 1e-9) * (W - pl - pr);
  const Y = (z) => pt + (zmax - z) / (zmax - zmin) * (H - pt - pb);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'profile' });
  for (const z of [zmin + pad, (zmin + zmax) / 2, zmax - pad]) {
    root.append(svg('line', { x1: pl, x2: W - pr, y1: Y(z), y2: Y(z), class: 'grid' }));
    const t = svg('text', { x: pl - 4, y: Y(z) + 3, 'text-anchor': 'end' }); t.textContent = z.toFixed(0); root.append(t);
  }
  const t0 = svg('text', { x: pl, y: H - 5 }); t0.textContent = '0';
  const t1 = svg('text', { x: W - pr, y: H - 5, 'text-anchor': 'end' }); t1.textContent = D.fmtLength(D1);
  root.append(t0, t1);
  const path = (key) => S.map((x, i) => `${i ? 'L' : 'M'}${X(x.d).toFixed(1)},${Y(x[key]).toFixed(1)}`).join('');
  const hasRoof = S.some((x) => x.surface - x.terrain > 0.5);
  if (hasRoof) {
    root.append(svg('path', { d: `${path('surface')}L${X(D1)},${H - pb}L${X(D0)},${H - pb}Z`, class: 'roof' }));
  }
  root.append(svg('path', { d: `${path('terrain')}L${X(D1)},${H - pb}L${X(D0)},${H - pb}Z`, class: 'ground', style: `--c:${m.color}` }));
  root.append(svg('path', { d: path('terrain'), class: 'gline', style: `--c:${m.color}` }));
  if (m.type === 'los') {
    const o = r.obstacle;
    const xo = o ? X(o.d) : X(D1);
    const yo = o ? Y(r.eye[2] + (r.tgt[2] - r.eye[2]) * (o.d / r.distance)) : Y(r.tgt[2]);
    root.append(svg('line', { x1: X(D0), y1: Y(r.eye[2]), x2: xo, y2: yo, class: 'sight ok' }));
    if (o) {
      root.append(svg('line', { x1: xo, y1: yo, x2: X(D1), y2: Y(r.tgt[2]), class: 'sight ko' }));
      root.append(svg('circle', { cx: xo, cy: Y(o.pt[2]), r: 3.5, class: 'obst' }));
    }
  }
  const cursor = svg('line', { y1: pt, y2: H - pb, class: 'cursor', visibility: 'hidden' });
  root.append(cursor);
  const info = el('div', { className: 'chart-info muted', textContent: tr('Survolez le profil pour situer un point sur la maquette.') });
  root.addEventListener('pointermove', (e) => {
    const b = root.getBoundingClientRect();
    const d = D0 + ((e.clientX - b.left) / b.width * W - pl) / (W - pl - pr) * (D1 - D0);
    let best = S[0];
    for (const x of S) if (Math.abs(x.d - d) < Math.abs(best.d - d)) best = x;
    cursor.setAttribute('x1', X(best.d)); cursor.setAttribute('x2', X(best.d)); cursor.setAttribute('visibility', 'visible');
    const z = best.surface ?? best.terrain;
    info.textContent = [D.fmtLength(best.d), tr('sol {alt}', { alt: D.fmtAlt(best.terrain) }),
      ...(best.surface - best.terrain > 0.5 ? [tr('toit {alt}', { alt: D.fmtAlt(best.surface) })] : [])].join(' · ');
    showCursor([best.x, best.y, z]);
  });
  root.addEventListener('pointerleave', () => { cursor.setAttribute('visibility', 'hidden'); showCursor(null); });
  wrap.append(root, info);
  return wrap;
}

let cursorMarker = null;
function showCursor(p) {
  if (!cursorMarker) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]);
    cursorMarker = new THREE.Points(geo, new THREE.PointsMaterial({ size: 14, sizeAttenuation: false, map: dot(), color: 0x0f172a, alphaTest: 0.3, depthTest: false, transparent: true }));
    cursorMarker.renderOrder = 1005; cursorMarker.raycast = () => {};
    world.group.add(cursorMarker);
  }
  cursorMarker.visible = !!p;
  if (p) cursorMarker.position.copy(world.toLocal(...p));
  invalidate();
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
    toast(tr('Copié dans le presse-papiers'));
  } catch (e) {
    const ta = el('textarea', { value: text });
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast(tr('Copié dans le presse-papiers')); } catch (e2) { prompt(tr('Copiez le texte :'), text); }
    ta.remove();
  }
}

function download(name, blob) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function safeName(s) {
  return (s || tr('maquette')).replace(/[^\p{L}\p{N}_ -]+/gu, '').trim().replace(/\s+/g, '_') || tr('maquette');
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
    if (m.type === 'point' || m.type === 'viewshed') geometry = { type: 'Point', coordinates: pts[0] };
    else if (m.type === 'area' || m.type === 'volume') geometry = { type: 'Polygon', coordinates: [[...pts, pts[0]]] };
    else geometry = { type: 'LineString', coordinates: pts };
    const properties = { [tr('nom')]: m.name, type: tr(TOOL_NAMES[m.type]) };
    for (const [k, v] of results(m)) properties[k] = v;
    if (m.attrs) properties[tr('attributs_batiment')] = m.attrs;
    return { type: 'Feature', geometry, properties };
  });
  const fc = { type: 'FeatureCollection', name: scene.title || tr('mesures'), features: feats };
  const auth = scene.crs && scene.crs.authid;
  if (!wgs84 && auth && /^EPSG:\d+$/i.test(auth)) fc.crs = { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${auth.split(':')[1]}` } };
  download(`${safeName(scene.title)}_${tr('mesures')}.geojson`, new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' }));
}

function copyPointsCsv() {
  const pts = measures.filter((m) => m.type === 'point');
  if (!pts.length) { toast(tr('Aucun point relevé.')); return; }
  const lines = scene.geo
    ? [tr('nom;latitude;longitude;altitude_m'), ...pts.map((m) => {
      const ll = D.lonLatAt(scene, m.pts[0][0], m.pts[0][1]);
      return `${m.name};${ll[1].toFixed(7)};${ll[0].toFixed(7)};${m.pts[0][2].toFixed(2)}`;
    })]
    : [tr('nom;X;Y;Z'), ...pts.map((m) => `${m.name};${m.pts[0][0].toFixed(3)};${m.pts[0][1].toFixed(3)};${m.pts[0][2].toFixed(2)}`)];
  copy(lines.join('\n'));
}

// ---------------------------------------------------------------- images géoréférencées

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(tr('Image illisible')));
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
  if (built.coverage === 0) toast(tr('« {name} » est en dehors de l\'emprise de la maquette.', { name: ov.name }), 4000);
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
  $('#count-images').textContent = String(overlays.length + vectors.length);
  if (!overlays.length) { box.append(emptyState('image', tr('Aucune image géoréférencée.'))); return; }
  for (const ov of [...overlays].reverse()) {
    const vis = el('input', { type: 'checkbox', checked: ov.visible });
    vis.onchange = () => { ov.visible = vis.checked; ov.mesh.visible = ov.visible; invalidate(); };
    const op = el('input', { type: 'range', min: 0, max: 1, step: 0.05, value: ov.opacity });
    op.oninput = () => { ov.opacity = Number(op.value); ov.mesh.material.opacity = ov.opacity; invalidate(); };
    const c0 = D.affinePoint(ov.aff, ov.width, ov.height, 0, 0), c1 = D.affinePoint(ov.aff, ov.width, ov.height, 1, 1);
    box.append(el('div', { className: 'card' },
      el('h3', {}, el('span', { className: 'badge', style: 'background:linear-gradient(135deg,#10b981,#0ea5e9)' }, icon('image')),
        el('span', { className: 't', textContent: ov.name, title: ov.name }), vis,
        iconButton('target', '', tr('Centrer la vue'), () => focusOn([[c0[0], c0[1], D.heightAt(scene, c0[0], c0[1]) ?? world.zref], [c1[0], c1[1], D.heightAt(scene, c1[0], c1[1]) ?? world.zref]]), 'ghost'),
        iconButton('x', '', tr('Retirer'), () => removeOverlay(ov), 'ghost danger')),
      el('div', { className: 'row' }, el('label', { textContent: tr('Opacité') }), op),
      el('div', { className: 'muted', textContent: `${ov.width} × ${ov.height} px · ${ov.source === 'qgis' ? tr('exportée depuis QGIS') : tr('ajoutée dans la page')}` }),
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
  if (!images.length) { toast(tr('Sélectionnez aussi le fichier image.')); return; }
  for (const f of images) {
    let src;
    try {
      src = await readFile(f, false);
      await loadImage(src);
    } catch (e) {
      toast(tr('Image « {name} » illisible par le navigateur (les GeoTIFF ne sont pas pris en charge : exportez-la en JPEG ou PNG avec un fichier .jgw/.pgw).', { name: f.name }), 6000);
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
      el('h2', { textContent: tr('Placer « {name} »', { name }) }),
      el('p', { className: 'muted', textContent: tr('Aucun fichier de géoréférencement trouvé. Indiquez l\'emprise de l\'image dans le SCR du projet, ou cliquez deux coins sur la maquette.') }),
      el('div', { className: 'grid2' },
        el('label', { textContent: tr('X min (ouest)') }), fx0, el('label', { textContent: tr('Y min (sud)') }), fy0,
        el('label', { textContent: tr('X max (est)') }), fx1, el('label', { textContent: tr('Y max (nord)') }), fy1),
      el('div', { className: 'row', style: 'justify-content:flex-end;margin-top:12px' },
        el('button', { className: 'btn ghost', textContent: tr('Annuler'), onclick: close }),
        el('button', {
          className: 'btn', textContent: tr('Cliquer deux coins…'),
          onclick: () => {
            $('#modal').style.display = 'none';
            setTool('place-image');
            placeImageCallback = async (ext) => { await place(ext); resolve(); };
          },
        }),
        el('button', {
          className: 'btn primary', textContent: tr('Placer'),
          onclick: async () => {
            const e = [fx0, fy0, fx1, fy1].map((i) => Number(i.value));
            if (e.some((v) => !Number.isFinite(v)) || e[2] <= e[0] || e[3] <= e[1]) { toast(tr('Emprise invalide.')); return; }
            $('#modal').style.display = 'none';
            await place(e);
            resolve();
          },
        })),
    );
    $('#modal').style.display = 'flex';
  });
}

// ---------------------------------------------------------------- couches vecteur

const PALETTE = ['#f97316', '#06b6d4', '#e11d48', '#84cc16', '#8b5cf6', '#eab308', '#14b8a6', '#ec4899'];
const LABEL_KEYS = ['name', 'nom', 'NOM', 'Name', 'NAME', 'libelle', 'LIBELLE', 'label', 'toponyme', 'TOPONYME'];
let vectorGroup = null;

function guessLabel(features) {
  for (const k of LABEL_KEYS) if (features.some((f) => f.type === 'Point' && f.props && f.props[k] !== undefined)) return k;
  return '';
}

/** Ajoute une couche vecteur. o : { name, features, color, visible, extrude, label, source } */
function addVectorLayer(o) {
  const lay = {
    id: nextId++, name: o.name, source: o.source || 'page', features: o.features || [],
    color: o.color || PALETTE[vectors.length % PALETTE.length], visible: o.visible ?? true,
    extrude: o.extrude || '', label: o.label ?? guessLabel(o.features || []), obj: null,
  };
  vectors.push(lay);
  rebuildVector(lay);
  renderVectors();
  return lay;
}

function disposeTree(o) {
  if (!o) return;
  o.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
    if (c.material) {
      if (c.userData.ownMap && c.material.map) c.material.map.dispose();
      lineMaterials.delete(c.material); c.material.dispose();
    }
    if (c.isCSS2DObject) c.element.remove();
  });
  if (o.parent) o.parent.remove(o);
}

function rebuildVector(lay) {
  disposeTree(lay.obj);
  if (!vectorGroup) { vectorGroup = new THREE.Group(); vectorGroup.name = 'vecteurs'; world.group.add(vectorGroup); }
  const g = new THREE.Group();
  lay.obj = g;
  g.visible = lay.visible;
  vectorGroup.add(g);
  const color = new THREE.Color(lay.color);
  const lf = lift();
  const polys = lay.features.filter((f) => f.type === 'Polygon');
  const lines = lay.features.filter((f) => f.type === 'LineString');
  const points = lay.features.filter((f) => f.type === 'Point');
  // Lignes et contours drapés, en un seul objet.
  const segs = [];
  const addLine = (coords) => {
    for (const part of world.drapeLine(coords, lf)) for (let i = 1; i < part.length; i++) segs.push(part[i - 1], part[i]);
  };
  for (const f of lines) addLine(f.coords);
  if (!lay.extrude) for (const f of polys) for (const r of f.coords) addLine([...r, r[0]]);
  if (segs.length) {
    const geo = new LineSegmentsGeometry();
    geo.setPositions(segs.flatMap((p) => [p.x, p.y, p.z]));
    const mat = new LineMaterial({ color, linewidth: 2.5, transparent: true, depthTest: true });
    mat.resolution.set(view.clientWidth, view.clientHeight);
    lineMaterials.add(mat);
    const ls = new LineSegments2(geo, mat);
    ls.renderOrder = 900; ls.raycast = () => {};
    g.add(ls);
  }
  // Remplissage des polygones : image drapée sur le relief.
  if (polys.length && !lay.extrude) {
    const [exmin, eymin, exmax, eymax] = scene.extent;
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const f of polys) for (const p of f.coords[0]) {
      b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
    }
    b = [Math.max(b[0], exmin), Math.max(b[1], eymin), Math.min(b[2], exmax), Math.min(b[3], eymax)];
    const w = b[2] - b[0], h = b[3] - b[1];
    if (w > 0 && h > 0) {
      const res = Math.max(w, h) / 2048;
      const cw = Math.max(1, Math.ceil(w / res)), ch = Math.max(1, Math.ceil(h / res));
      const c = document.createElement('canvas');
      c.width = cw; c.height = ch;
      const ctx = c.getContext('2d');
      ctx.fillStyle = lay.color; ctx.globalAlpha = 0.38;
      for (const f of polys) {
        ctx.beginPath();
        for (const r of f.coords) {
          r.forEach((p, i) => {
            const x = (p[0] - b[0]) / w * cw, y = (b[3] - p[1]) / h * ch;
            if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          });
          ctx.closePath();
        }
        ctx.fill('evenodd');
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const built = world.buildOverlayMesh(tex, D.affineFromExtent(b, cw, ch), cw, ch, 6);
      built.mesh.userData.ownMap = true;
      g.add(built.mesh);
    }
  }
  // Extrusion des polygones selon un attribut de hauteur.
  if (polys.length && lay.extrude) {
    const items = polys.map((f) => ({ rings: f.coords, height: V.numericValue(f.props[lay.extrude]) }));
    const mesh = world.buildExtrusions(items, color, 0.92);
    if (mesh) {
      g.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 30),
        new THREE.LineBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.35 }));
      edges.raycast = () => {};
      g.add(edges);
    }
  }
  // Points
  if (points.length) {
    const pos = [];
    const withLabel = lay.label && points.length <= 300;
    for (const f of points) {
      const h = D.heightAt(scene, f.coords[0], f.coords[1]);
      if (h === null) continue;
      const v = world.toLocal(f.coords[0], f.coords[1], h + lf);
      pos.push(v);
      const txt = withLabel ? f.props[lay.label] : undefined;
      if (txt !== undefined && txt !== '') g.add(makeLabel(String(txt), v, false));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pos);
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 10, sizeAttenuation: false, map: dot(), color, alphaTest: 0.3, depthTest: false, transparent: true,
    }));
    pts.renderOrder = 950; pts.raycast = () => {};
    g.add(pts);
  }
  invalidate();
}

function removeVector(lay) {
  disposeTree(lay.obj);
  vectors = vectors.filter((x) => x !== lay);
  window.__m3d.vectors = vectors;
  renderVectors();
  invalidate();
}

function vectorSummary(lay) {
  const n = { Point: 0, LineString: 0, Polygon: 0 };
  for (const f of lay.features) n[f.type]++;
  const parts = [];
  if (n.Point) parts.push(trn(n.Point, '{n} point', '{n} points'));
  if (n.LineString) parts.push(trn(n.LineString, '{n} ligne', '{n} lignes'));
  if (n.Polygon) parts.push(trn(n.Polygon, '{n} polygone', '{n} polygones'));
  return parts.join(' · ') || tr('vide');
}

function focusFeatures(features) {
  const pts = [];
  for (const f of features) {
    const cs = f.type === 'Point' ? [f.coords] : f.type === 'LineString' ? f.coords : f.coords[0];
    for (const p of cs) pts.push([p[0], p[1], D.heightAt(scene, p[0], p[1]) ?? world.zref]);
  }
  if (pts.length) focusOn(pts);
}

function select(options, value, onchange) {
  const s = el('select');
  for (const [v, t] of options) s.append(el('option', { value: v, textContent: t, selected: v === value }));
  s.onchange = () => onchange(s.value);
  return s;
}

function renderVectors() {
  const box = $('#vector-list');
  if (!box) return;
  box.innerHTML = '';
  $('#count-images').textContent = String(overlays.length + vectors.length);
  if (!vectors.length) { box.append(emptyState('layers', tr('Aucune couche vecteur.'))); return; }
  for (const lay of [...vectors].reverse()) {
    const vis = el('input', { type: 'checkbox', checked: lay.visible, title: tr('Afficher / masquer') });
    vis.onchange = () => { lay.visible = vis.checked; lay.obj.visible = lay.visible; invalidate(); };
    const col = el('input', { type: 'color', value: lay.color, title: tr('Couleur') });
    col.oninput = () => { lay.color = col.value; sw.style.background = lay.color; };
    col.onchange = () => rebuildVector(lay);
    const sw = el('span', { className: 'badge', style: `background:${lay.color}` }, icon('layers'));
    const card = el('div', { className: 'card' },
      el('h3', {}, sw, el('span', { className: 't', textContent: lay.name, title: lay.name }), vis,
        iconButton('target', '', tr('Centrer la vue'), () => focusFeatures(lay.features), 'ghost'),
        iconButton('x', '', tr('Retirer'), () => removeVector(lay), 'ghost danger')),
      el('div', { className: 'muted', textContent: `${vectorSummary(lay)} · ${lay.source === 'qgis' ? tr('exportée depuis QGIS') : tr('importée dans la page')}` }),
    );
    const row = el('div', { className: 'row' }, el('label', { textContent: tr('Couleur') }), col);
    const fields = V.numericFields(lay.features);
    if (fields.length) {
      row.append(el('label', { textContent: tr('Extrusion') }), select([['', tr('aucune')], ...fields.map((f) => [f, f])], lay.extrude,
        (v) => { lay.extrude = v; rebuildVector(lay); }));
    }
    card.append(row);
    const pointKeys = [...new Set(lay.features.filter((f) => f.type === 'Point').flatMap((f) => Object.keys(f.props || {})))];
    if (pointKeys.length) {
      card.append(el('div', { className: 'row' }, el('label', { textContent: tr('Étiquettes') }),
        select([['', tr('aucune')], ...pointKeys.map((k) => [k, k])], lay.label, (v) => { lay.label = v; rebuildVector(lay); })));
    }
    box.append(card);
  }
}

function importVectorText(name, text) {
  try {
    const { features, epsg } = V.parseVectorText(name, text);
    if (!features.length) throw new Error(tr('aucune entité trouvée.'));
    const mode = V.detectCrs(scene, features, epsg);
    if (mode === 'wgs84' && !scene.geo) throw new Error(tr('cette maquette n\'a pas de grille WGS84 : fournissez la couche dans le SCR de la maquette.'));
    const r = V.toScene(scene, features, mode);
    if (!r.features.length) throw new Error(tr('aucune entité dans l\'emprise de la maquette.'));
    const lay = addVectorLayer({ name, features: r.features });
    const skipped = r.outside + r.failed;
    const added = trn(r.features.length, '« {name} » : {n} entité ajoutée', '« {name} » : {n} entités ajoutées', { name });
    toast(`${added}${skipped ? tr(', {n} hors de l\'emprise', { n: skipped }) : ''}.`, 3500);
    showTab('images');
    return lay;
  } catch (e) {
    toast(tr('« {name} » : {error}', { name, error: e.message }), 6000);
    return null;
  }
}

async function onVectorFiles(files) {
  for (const f of files) importVectorText(f.name, await readFile(f, true));
}

function loadQgisVectors() {
  for (const v of scene.vectors || []) {
    if (!v.features || !v.features.length) continue;
    addVectorLayer({ ...v, source: 'qgis' });
  }
  renderVectors();
}

// ---------------------------------------------------------------- identification (clic en navigation)

function closePopup() { const p = $('#popup'); if (p) p.style.display = 'none'; }

function showPopup(x, y, title, props, color) {
  const p = $('#popup');
  p.innerHTML = '';
  const entries = Object.entries(props || {});
  const head = el('h3', {}, el('span', { className: 'badge', style: `background:${color}` }, icon('layers')),
    el('span', { className: 't', textContent: title }), iconButton('x', '', tr('Fermer'), closePopup, 'ghost'));
  p.append(head, entries.length
    ? resultTable(entries.slice(0, 60).map(([k, v]) => [k, String(v)]))
    : el('div', { className: 'muted', textContent: tr('Aucun attribut.') }));
  p.style.display = 'block';
  const r = view.getBoundingClientRect();
  const w = p.offsetWidth, h = p.offsetHeight;
  p.style.left = `${Math.min(Math.max(x + 14, 8), r.width - w - 8)}px`;
  p.style.top = `${Math.min(Math.max(y - 10, 8), r.height - h - 8)}px`;
}

/** Clic en mode navigation : attributs de l'entité vecteur ou du bâtiment cliqué. */
function identifyAt(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  const x = ev.clientX - r.left, y = ev.clientY - r.top;
  const hit = pickAt(x, y);
  if (!hit) { closePopup(); return; }
  const wp = world.toLocal(...hit.pt).applyMatrix4(world.group.matrixWorld);
  const tol = 8 * camera.position.distanceTo(wp) * 2 * Math.tan(camera.fov * Math.PI / 360) / Math.max(view.clientHeight, 1);
  for (const lay of [...vectors].reverse()) {
    if (!lay.visible) continue;
    const f = V.featureAt(lay.features, hit.pt[0], hit.pt[1], tol);
    if (f) { showPopup(x, y, lay.name, f.props, lay.color); return; }
  }
  if (hit.building && hit.building.attributes && Object.keys(hit.building.attributes).length) {
    showPopup(x, y, tr('Bâtiment'), { [tr('hauteur')]: `${D.fmt(Number(hit.building.height))} m`, ...hit.building.attributes }, '#64748b');
    return;
  }
  closePopup();
}

// ---------------------------------------------------------------- soleil et ombres portées

let sunOn = false, sunCenter = null, sunTimer = null;
const DEG = Math.PI / 180;

function initSun() {
  sunCenter = D.lonLatAt(scene, world.ox, world.oy);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  $('#sun-date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  $('#sun-time').value = String(Math.round((now.getHours() * 60 + now.getMinutes()) / 10) * 10);
  if (!sunCenter) {
    $('#chk-sun').disabled = true;
    $('#sun-info').textContent = tr('Position du soleil indisponible : la maquette n\'a pas de grille WGS84.');
  }
  updateSun();
}

function sunState() {
  return { on: sunOn, date: $('#sun-date').value, time: Number($('#sun-time').value) };
}

function setSun(st) {
  if (st.date) $('#sun-date').value = st.date;
  if (Number.isFinite(st.time)) $('#sun-time').value = String(st.time);
  if (st.on !== undefined) { sunOn = !!st.on && !!sunCenter; $('#chk-sun').checked = sunOn; }
  updateSun();
}

function updateSun() {
  const t = Number($('#sun-time').value);
  const hh = Math.floor(t / 60), mm = t % 60;
  $('#sun-clock').textContent = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  $('#sun-controls').classList.toggle('off', !sunOn);
  if (!sunOn || !sunCenter) {
    sunLight.castShadow = false;
    sunLight.position.set(-1, 1.6, -0.6);
    sunLight.target.position.set(0, 0, 0);
    sunLight.intensity = 1.8; hemi.intensity = 1.5;
    if (sunCenter) $('#sun-info').textContent = '';
    invalidate();
    return;
  }
  const [y, mo, d] = $('#sun-date').value.split('-').map(Number);
  const date = new Date(y, (mo || 1) - 1, d || 1, hh, mm);
  const pos = A.sunPosition(date, sunCenter[1], sunCenter[0]);
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tr('heure de l\'ordinateur');
  $('#sun-info').textContent = tr('Hauteur {elevation}° · azimut {azimuth}° · heure locale ({tz})', {
    elevation: pos.elevation.toFixed(1), azimuth: pos.azimuth.toFixed(1), tz,
  });
  if (pos.elevation <= 0) {
    sunLight.castShadow = false; sunLight.intensity = 0; hemi.intensity = 0.55;
    $('#sun-info').textContent += tr(' · soleil couché');
    invalidate();
    return;
  }
  const e = pos.elevation * DEG, a = pos.azimuth * DEG;
  const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
  const box = new THREE.Box3();
  for (const m of [world.terrainMesh, world.buildingsMesh, world.baseMesh]) if (m) box.expandByObject(m);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
  sunLight.target.position.copy(center);
  sunLight.position.copy(center).addScaledVector(dir, radius * 2);
  const cam = sunLight.shadow.camera;
  cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
  cam.near = radius * 0.05; cam.far = radius * 4;
  cam.updateProjectionMatrix();
  const size = Math.min(4096, renderer.capabilities.maxTextureSize);
  if (sunLight.shadow.mapSize.x !== size) {
    sunLight.shadow.mapSize.set(size, size);
    if (sunLight.shadow.map) { sunLight.shadow.map.dispose(); sunLight.shadow.map = null; }
  }
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = (2 * radius / size) * 1.5;
  sunLight.castShadow = true;
  sunLight.intensity = 2.6 * Math.min(1, 0.25 + Math.sin(e));
  hemi.intensity = 0.8 + 0.6 * Math.sin(e);
  invalidate();
}

function toggleSunAnimation() {
  const btn = $('#btn-sun-play');
  if (sunTimer) {
    clearInterval(sunTimer); sunTimer = null;
    btn.replaceChildren(icon('play'), tr('Animer la journée'));
    return;
  }
  if (!sunOn) { sunOn = true; $('#chk-sun').checked = true; }
  btn.replaceChildren(icon('pause'), tr('Arrêter'));
  sunTimer = setInterval(() => {
    const t = (Number($('#sun-time').value) + 10) % 1440;
    $('#sun-time').value = String(t);
    updateSun();
  }, 120);
}

// ---------------------------------------------------------------- enregistrement de la page

function annotationsState() {
  return {
    version: 1,
    measures: measures.map((m) => ({
      type: m.type, name: m.name, pts: m.pts, visible: m.visible, attrs: m.attrs, params: m.params, ref: m.ref,
    })),
    params,
    vectors: vectors.map((v) => (v.source === 'qgis'
      ? { source: 'qgis', name: v.name, color: v.color, visible: v.visible, extrude: v.extrude, label: v.label }
      : { source: 'page', name: v.name, color: v.color, visible: v.visible, extrude: v.extrude, label: v.label, features: v.features })),
    sun: sunState(),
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
  if (!re.test(PAGE_SOURCE)) { toast(tr('Impossible d\'enregistrer cette page.')); return; }
  const html = PAGE_SOURCE.replace(re, (_, a, b) => a + json + b);
  download(`${safeName(scene.title)}.html`, new Blob([html], { type: 'text/html' }));
  toast(tr('Page enregistrée avec les mesures et les images ajoutées.'), 3000);
}

function restoreAnnotations() {
  let st = null;
  try { st = JSON.parse($('#m3d-annotations').textContent); } catch (e) { st = null; }
  if (!st) return;
  if (st.exaggeration) setExaggeration(st.exaggeration);
  if (st.params) Object.assign(params, st.params);
  for (const v of st.vectors || []) {
    if (v.source === 'page' && v.features) addVectorLayer(v);
    else {
      const lay = vectors.find((x) => x.source === 'qgis' && x.name === v.name);
      if (lay) { Object.assign(lay, { color: v.color, visible: v.visible, extrude: v.extrude, label: v.label }); rebuildVector(lay); }
    }
  }
  renderVectors();
  if (st.sun) setSun(st.sun);
  for (const m of st.measures || []) {
    if (!COLORS[m.type]) continue;
    const mm = {
      id: nextId++, type: m.type, name: m.name, pts: m.pts, visible: m.visible !== false, attrs: m.attrs,
      color: COLORS[m.type], params: m.params, ref: m.ref,
    };
    analyse(mm);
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
  if (sunOn) updateSun();
  $('#exag').value = f;
  $('#exag-val').textContent = `×${Number(f).toFixed(1)}`;
  invalidate();
}

const SOURCE_KINDS = {
  relief: ['Relief (MNT)', 'mountain', 'linear-gradient(135deg,#16a34a,#84cc16)'],
  batiments: ['Bâtiments', 'building', 'linear-gradient(135deg,#64748b,#94a3b8)'],
  fond: ['Fond drapé', 'top', 'linear-gradient(135deg,#0ea5e9,#6366f1)'],
  image: ['Image géoréférencée', 'image', 'linear-gradient(135deg,#10b981,#0ea5e9)'],
  vecteur: ['Couche vecteur', 'layers', 'linear-gradient(135deg,#f97316,#e11d48)'],
};

function sourceRows(src) {
  return [
    [tr('Producteur'), src.producer],
    [tr('Licence'), src.licence, src.licence_url],
    [tr('Service / origine'), src.service],
    [tr('Résolution'), src.resolution],
    [tr('Détails'), src.details],
    [tr('Mention à reproduire'), src.attribution],
    [src.licence_url ? tr('Téléchargé le') : tr('Exporté le'), src.date],
  ].filter((r) => r[1]);
}

function renderSources() {
  const list = scene.sources || [];
  $('#count-sources').textContent = String(list.length);
  const box = $('#source-list');
  box.innerHTML = '';
  if (!list.length) {
    box.append(emptyState('book', scene.attributions && scene.attributions.length
      ? scene.attributions.join(' · ') : tr('Aucune référence enregistrée pour cette maquette.')));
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
      el('h3', {}, b, el('span', { className: 't', textContent: tr(label) })),
      el('div', { className: 'sub', textContent: src.name }),
      kv));
  }
}

function sourcesText() {
  const lines = [tr('Références des données — {title}', { title: scene.title || tr('Maquette 3D') }), ''];
  for (const src of scene.sources || []) {
    lines.push(tr('{key} : {value}', { key: tr((SOURCE_KINDS[src.kind] || ['Donnée'])[0]), value: src.name }));
    for (const [k, v, url] of sourceRows(src)) lines.push(`  ${tr('{key} : {value}', { key: k, value: v })}${url ? ` (${url})` : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}

function fillInfo() {
  const t = scene.terrain, [xmin, ymin, xmax, ymax] = scene.extent;
  const rows = [
    [tr('SCR'), scene.crs ? `${scene.crs.authid || ''} ${scene.crs.description ? '— ' + scene.crs.description : ''}` : '—'],
    [tr('Emprise X'), `${D.fmt(xmin)} → ${D.fmt(xmax)}`],
    [tr('Emprise Y'), `${D.fmt(ymin)} → ${D.fmt(ymax)}`],
    [tr('Altitudes'), `${D.fmt(t.zmin)} → ${D.fmt(t.zmax)}`],
    [tr('Grille du MNT'), tr('{nx} × {ny} nœuds, pas {dx} × {dy}', { nx: t.nx, ny: t.ny, dx: D.fmt(t.dx), dy: D.fmt(t.dy) })],
    [tr('Source du relief'), scene.terrain.source || '—'],
    [tr('Bâtiments'), String(scene.buildings.length)],
    ...(scene.attributions && scene.attributions.length ? [[tr('Sources'), scene.attributions.join(' · ')]] : []),
    [tr('Export'), scene.created || '—'],
  ];
  if (scene.attributions && scene.attributions.length) $('#credits').textContent = scene.attributions.join(' · ');
  renderSources();
  const tb = $('#info');
  for (const [k, v] of rows) tb.append(el('tr', {}, el('td', { textContent: k }), el('td', { textContent: v })));
  $('#crs').textContent = scene.geo ? 'WGS84' : (scene.crs ? `${scene.crs.authid || ''}` : '');
  if (scene.geo) { $('#lx').textContent = 'LAT'; $('#ly').textContent = 'LON'; }
  $('#subtitle').textContent = [scene.crs && scene.crs.authid, trn(scene.buildings.length, '{n} bâtiment', '{n} bâtiments'), scene.created].filter(Boolean).join(' · ');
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
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'Enter') finishCurrent();
    else if (e.key === 'Escape') { closePopup(); if (current) cancelCurrent(); else setTool('nav'); }
    else if (e.key === 'Backspace') { e.preventDefault(); undoPoint(); }
  });
  $('#btn-clear').onclick = () => {
    if (!measures.length || !confirm(tr('Effacer toutes les mesures ?'))) return;
    for (const m of measures) removeObjects(m);
    measures = []; window.__m3d.measures = measures;
    counters = { ...ZERO_COUNTERS };
    renderList(); invalidate();
  };
  $('#btn-geojson').onclick = () => { if (!measures.length) toast(tr('Aucune mesure à exporter.')); else exportGeoJSON(); };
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
  $('#btn-add-vector').onclick = () => $('#file-vector').click();
  $('#file-vector').onchange = (e) => { onVectorFiles([...e.target.files]); e.target.value = ''; };
  $('#chk-sun').onchange = (e) => { sunOn = e.target.checked; if (!sunOn && sunTimer) toggleSunAnimation(); updateSun(); };
  $('#sun-date').onchange = updateSun;
  $('#sun-time').oninput = updateSun;
  $('#btn-sun-play').onclick = toggleSunAnimation;
  // Glisser-déposer de fichiers sur la maquette : images ou couches vecteur.
  view.addEventListener('dragover', (e) => { e.preventDefault(); });
  view.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    const vec = files.filter((f) => /\.(geojson|json|kml|gpx|kmz|shp|zip)$/i.test(f.name));
    const img = files.filter((f) => !vec.includes(f));
    if (vec.length) onVectorFiles(vec);
    if (img.length) onImageFiles(img);
  });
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
