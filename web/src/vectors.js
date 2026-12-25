// Couches vecteur de la visionneuse : lecture GeoJSON, KML et GPX, passage dans le SCR
// de la maquette et recherche de l'entité sous un point. Indépendant de three.js.
import { pointInPolygon } from './data.js';
import { xyFromLonLat } from './analysis.js';
import { tr } from './i18n.js';

/**
 * Entités simples : { type: 'Point' | 'LineString' | 'Polygon', coords, props }
 * coords : [x, y] pour un point, [[x, y], …] pour une ligne, [[[x, y], …], …] pour un polygone
 * (premier anneau = contour extérieur). Les géométries multiples sont éclatées.
 */
function pushGeometry(out, geom, props) {
  if (!geom) return;
  const c = geom.coordinates;
  switch (geom.type) {
    case 'Point': if (c && c.length >= 2) out.push({ type: 'Point', coords: c.slice(0, 3), props }); break;
    case 'MultiPoint': for (const p of c || []) pushGeometry(out, { type: 'Point', coordinates: p }, props); break;
    case 'LineString': if (c && c.length >= 2) out.push({ type: 'LineString', coords: c.map((p) => p.slice(0, 3)), props }); break;
    case 'MultiLineString': for (const l of c || []) pushGeometry(out, { type: 'LineString', coordinates: l }, props); break;
    case 'Polygon':
      if (c && c.length && c[0].length >= 3) out.push({ type: 'Polygon', coords: c.map((r) => r.map((p) => p.slice(0, 3))), props });
      break;
    case 'MultiPolygon': for (const p of c || []) pushGeometry(out, { type: 'Polygon', coordinates: p }, props); break;
    case 'GeometryCollection': for (const g of geom.geometries || []) pushGeometry(out, g, props); break;
    default: break;
  }
}

/** Code EPSG déclaré par un GeoJSON (membre « crs » des anciennes versions), ou null. */
export function geojsonEpsg(obj) {
  const name = obj && obj.crs && obj.crs.properties && obj.crs.properties.name;
  if (!name) return null;
  if (/CRS84$/i.test(name)) return 4326;
  const m = String(name).match(/EPSG:{1,2}(\d+)/i);
  return m ? Number(m[1]) : null;
}

export function parseGeoJSON(obj) {
  const out = [];
  if (!obj || typeof obj !== 'object') throw new Error(tr('Fichier GeoJSON invalide.'));
  if (obj.type === 'FeatureCollection') {
    for (const f of obj.features || []) pushGeometry(out, f && f.geometry, cleanProps(f && f.properties));
  } else if (obj.type === 'Feature') {
    pushGeometry(out, obj.geometry, cleanProps(obj.properties));
  } else {
    pushGeometry(out, obj, {});
  }
  return out;
}

function cleanProps(p) {
  const o = {};
  if (!p || typeof p !== 'object') return o;
  for (const [k, v] of Object.entries(p)) {
    if (v === null || v === undefined) continue;
    o[k] = typeof v === 'object' ? JSON.stringify(v) : v;
  }
  return o;
}

// ---------------------------------------------------------------- KML et GPX (DOM)

function byTag(node, name) { return [...node.getElementsByTagNameNS('*', name)]; }
function childByTag(node, name) { return [...node.children].filter((c) => c.localName === name); }
function text(node, name) {
  const e = childByTag(node, name)[0];
  return e ? e.textContent.trim() : '';
}

function kmlCoords(s) {
  return s.trim().split(/\s+/).map((t) => t.split(',').map(Number)).filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
}

function kmlGeometry(node, out, props) {
  for (const g of [...node.children]) {
    const name = g.localName;
    if (name === 'Point') {
      const c = kmlCoords(text(g, 'coordinates'));
      if (c.length) out.push({ type: 'Point', coords: c[0], props });
    } else if (name === 'LineString' || name === 'LinearRing') {
      const c = kmlCoords(text(g, 'coordinates'));
      if (c.length >= 2) out.push({ type: 'LineString', coords: c, props });
    } else if (name === 'Polygon') {
      const rings = [];
      for (const b of ['outerBoundaryIs', 'innerBoundaryIs']) {
        for (const bd of childByTag(g, b)) {
          for (const lr of childByTag(bd, 'LinearRing')) {
            const c = kmlCoords(text(lr, 'coordinates'));
            if (c.length >= 3) rings.push(c);
          }
        }
      }
      if (rings.length) out.push({ type: 'Polygon', coords: rings, props });
    } else if (name === 'MultiGeometry') {
      kmlGeometry(g, out, props);
    } else if (name === 'Track') {
      const c = byTag(g, 'coord').map((e) => e.textContent.trim().split(/\s+/).map(Number)).filter((p) => p.length >= 2);
      if (c.length >= 2) out.push({ type: 'LineString', coords: c, props });
    }
  }
}

/** Entités d'un document KML (coordonnées WGS84 longitude, latitude). */
export function parseKML(doc) {
  const out = [];
  for (const pm of byTag(doc, 'Placemark')) {
    const props = {};
    const name = text(pm, 'name'); if (name) props.name = name;
    const desc = text(pm, 'description'); if (desc) props.description = desc.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    for (const d of byTag(pm, 'Data')) {
      const k = d.getAttribute('name');
      const v = childByTag(d, 'value')[0];
      if (k && v) props[k] = v.textContent.trim();
    }
    for (const d of byTag(pm, 'SimpleData')) {
      const k = d.getAttribute('name');
      if (k) props[k] = d.textContent.trim();
    }
    kmlGeometry(pm, out, props);
  }
  return out;
}

/** Entités d'un fichier GPX : points de passage, traces et itinéraires. */
export function parseGPX(doc) {
  const out = [];
  const pt = (e) => {
    const p = [Number(e.getAttribute('lon')), Number(e.getAttribute('lat'))];
    const ele = text(e, 'ele');
    if (ele !== '' && Number.isFinite(Number(ele))) p.push(Number(ele));
    return p;
  };
  const meta = (e, extra = {}) => {
    const o = { ...extra };
    for (const k of ['name', 'desc', 'cmt', 'type', 'time', 'ele', 'sym']) {
      const v = text(e, k);
      if (v) o[k] = v;
    }
    return o;
  };
  for (const w of byTag(doc, 'wpt')) out.push({ type: 'Point', coords: pt(w), props: meta(w, { gpx: tr('point de passage') }) });
  for (const trk of byTag(doc, 'trk')) {
    const props = meta(trk, { gpx: tr('trace') });
    for (const seg of childByTag(trk, 'trkseg')) {
      const c = childByTag(seg, 'trkpt').map(pt);
      if (c.length >= 2) out.push({ type: 'LineString', coords: c, props });
    }
  }
  for (const rte of byTag(doc, 'rte')) {
    const c = childByTag(rte, 'rtept').map(pt);
    if (c.length >= 2) out.push({ type: 'LineString', coords: c, props: meta(rte, { gpx: tr('itinéraire') }) });
  }
  return out;
}

// ---------------------------------------------------------------- SCR

function eachCoord(f, fn) {
  if (f.type === 'Point') fn(f.coords);
  else if (f.type === 'LineString') f.coords.forEach(fn);
  else f.coords.forEach((r) => r.forEach(fn));
}

function bbox(features) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of features) {
    eachCoord(f, (p) => {
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]);
      b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    });
  }
  return b;
}

function looksLonLat(b) { return b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90; }

/**
 * Choisit l'interprétation des coordonnées : « wgs84 » (longitude, latitude) ou « native »
 * (SCR de la maquette). epsg : code déclaré par le fichier, ou null.
 */
export function detectCrs(scene, features, epsg = null) {
  const sceneEpsg = scene.crs && /^EPSG:(\d+)$/i.test(scene.crs.authid || '') ? Number(scene.crs.authid.split(':')[1]) : null;
  if (epsg !== null) {
    if (epsg === 4326 || epsg === 4171 || epsg === 4258) return 'wgs84';
    if (epsg === sceneEpsg) return 'native';
    throw new Error(sceneEpsg
      ? tr('SCR EPSG:{epsg} non pris en charge : exportez la couche en WGS84 (EPSG:4326) ou en EPSG:{scene}.', { epsg, scene: sceneEpsg })
      : tr('SCR EPSG:{epsg} non pris en charge : exportez la couche en WGS84 (EPSG:4326).', { epsg }));
  }
  const b = bbox(features);
  const sceneIsLonLat = looksLonLat(scene.extent);
  if (looksLonLat(b) && !sceneIsLonLat) return 'wgs84';
  return 'native';
}

/**
 * Passe les entités dans le SCR de la maquette. Les entités entièrement hors de l'emprise
 * sont écartées. Renvoie { features, outside, failed }.
 */
export function toScene(scene, features, mode) {
  const out = [];
  let outside = 0, failed = 0;
  const [xmin, ymin, xmax, ymax] = scene.extent;
  const conv = (p) => {
    if (mode === 'native') return [p[0], p[1]];
    const xy = xyFromLonLat(scene, p[0], p[1]);
    if (!xy) throw new Error('conversion');
    return xy;
  };
  for (const f of features) {
    let g;
    try {
      if (f.type === 'Point') g = conv(f.coords);
      else if (f.type === 'LineString') g = f.coords.map(conv);
      else g = f.coords.map((r) => r.map(conv));
    } catch (e) { failed++; continue; }
    const nf = { type: f.type, coords: g, props: f.props || {} };
    const b = bbox([nf]);
    if (b[2] < xmin || b[0] > xmax || b[3] < ymin || b[1] > ymax) { outside++; continue; }
    out.push(nf);
  }
  return { features: out, outside, failed };
}

/** Lit le texte d'un fichier vecteur selon son extension. DOMParser n'est requis que pour KML/GPX. */
export function parseVectorText(name, txt, DOMParserImpl = globalThis.DOMParser) {
  const ext = (name.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();
  if (ext === 'kmz' || ext === 'zip' || ext === 'shp') {
    throw new Error(tr('Format non pris en charge dans la page : exportez la couche en GeoJSON, KML ou GPX depuis QGIS.'));
  }
  if (ext === 'kml' || ext === 'gpx') {
    const doc = new DOMParserImpl().parseFromString(txt, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error(tr('Fichier {type} illisible.', { type: ext.toUpperCase() }));
    return { features: ext === 'kml' ? parseKML(doc) : parseGPX(doc), epsg: 4326 };
  }
  let obj;
  try { obj = JSON.parse(txt); } catch (e) { throw new Error(tr('Fichier GeoJSON illisible.')); }
  return { features: parseGeoJSON(obj), epsg: geojsonEpsg(obj) };
}

// ---------------------------------------------------------------- recherche

function distToSegment(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  let t = L ? ((x - a[0]) * dx + (y - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy));
}

/** Entité la plus proche du point X, Y dans la tolérance tol (unités du SCR), ou null. */
export function featureAt(features, X, Y, tol) {
  let best = null, bd = Infinity;
  for (const f of features) {
    let d = Infinity;
    if (f.type === 'Point') d = Math.hypot(X - f.coords[0], Y - f.coords[1]);
    else if (f.type === 'LineString') {
      for (let i = 1; i < f.coords.length; i++) d = Math.min(d, distToSegment(X, Y, f.coords[i - 1], f.coords[i]));
    } else {
      const inside = pointInPolygon(X, Y, f.coords[0]) && !f.coords.slice(1).some((h) => pointInPolygon(X, Y, h));
      if (inside) d = tol * 0.999; // priorité aux points et lignes posés sur le polygone
      else for (const r of f.coords) for (let i = 0; i < r.length; i++) d = Math.min(d, distToSegment(X, Y, r[i], r[(i + 1) % r.length]));
    }
    if (d <= tol && d < bd) { bd = d; best = f; }
  }
  return best;
}

/** Champs numériques communs (au moins une valeur numérique) : candidats pour l'extrusion. */
export function numericFields(features) {
  const seen = new Map();
  for (const f of features) {
    if (f.type !== 'Polygon') continue;
    for (const [k, v] of Object.entries(f.props || {})) {
      const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : NaN);
      if (Number.isFinite(n)) seen.set(k, (seen.get(k) || 0) + 1);
    }
  }
  return [...seen.keys()];
}

export function numericValue(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v.replace(',', '.')); return Number.isFinite(n) ? n : NaN; }
  return NaN;
}
