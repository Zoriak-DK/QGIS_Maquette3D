"""Téléchargement des données 3D depuis des sources ouvertes en ligne.

- France (métropole et outre-mer) : Géoplateforme de l'IGN
  relief RGE ALTI (WMS raster en GeoTIFF flottant), bâtiments BD TOPO (WFS,
  champ « hauteur »), orthophotographie ou Plan IGN (WMS).
- Reste du monde (et repli si l'IGN ne répond pas) : relief AWS Terrain Tiles
  (Terrarium, dérivé notamment de SRTM et Copernicus), bâtiments OpenStreetMap
  (API Overpass), fond OpenStreetMap ou imagerie Sentinel-2 cloudless (EOX).

Les données sont écrites dans un dossier temporaire et ouvertes comme couches
QGIS (non ajoutées au projet) que l'export utilise comme des couches locales.
"""

import json
import math
import os
import re
import struct
import tempfile
from dataclasses import dataclass, field
from urllib.parse import urlencode

from qgis.core import (
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsProject,
    QgsRasterLayer,
    QgsRectangle,
    QgsVectorLayer,
)

from .i18n import N_, date_format, tr

IGN_WMS_R = "https://data.geopf.fr/wms-r/wms"
IGN_WFS = "https://data.geopf.fr/wfs/ows"
IGN_ELEVATION_LAYER = "ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES"
IGN_BUILDINGS_TYPENAME = "BDTOPO_V3:batiment"
IGN_ORTHO_LAYER = "ORTHOIMAGERY.ORTHOPHOTOS"
IGN_PLAN_LAYER = "GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
OVERPASS_URL = "https://overpass-api.de/api/interpreter"
OSM_XYZ = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
S2_XYZ = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg"

ATTR_IGN = N_("© IGN – Géoplateforme (Licence Ouverte Etalab 2.0)")
ATTR_TERRARIUM = N_("Relief : AWS Terrain Tiles / Mapzen (SRTM, Copernicus DEM, ETOPO1…)")
ATTR_OSM = N_("© les contributeurs d'OpenStreetMap (ODbL)")
ATTR_S2 = (N_("Sentinel-2 cloudless – s2maps.eu par EOX IT Services GmbH "
              "(données Copernicus Sentinel 2016 modifiées, CC BY 4.0)"))

ETALAB = (N_("Licence Ouverte Etalab 2.0"), "https://www.etalab.gouv.fr/licence-ouverte-open-licence/")
ODBL = ("Open Database License (ODbL) 1.0", "https://www.openstreetmap.org/copyright")
CC_BY_4 = ("Creative Commons BY 4.0", "https://creativecommons.org/licenses/by/4.0/")
TERRARIUM_LICENCE = (N_("Données ouvertes, attribution des sources requise"),
                     "https://github.com/tilezen/joerd/blob/master/docs/attribution.md")
IGN_PRODUCER = N_("IGN – Institut national de l'information géographique et forestière (Géoplateforme)")

MAX_IGN_BUILDINGS = 30000
MAX_TERRARIUM_TILES = 64
WEB_MERCATOR_HALF = 20037508.342789244

# Emprises (lon_min, lat_min, lon_max, lat_max) couvertes par la Géoplateforme.
IGN_COVERAGE = [
    (-5.5, 41.2, 10.0, 51.3),     # France métropolitaine et Corse
    (-61.9, 15.8, -60.9, 16.6),   # Guadeloupe
    (-61.3, 14.3, -60.7, 15.0),   # Martinique
    (-54.7, 2.0, -51.5, 6.0),     # Guyane
    (55.1, -21.5, 55.9, -20.8),   # La Réunion
    (44.9, -13.1, 45.4, -12.5),   # Mayotte
    (-56.5, 46.7, -56.1, 47.2),   # Saint-Pierre-et-Miquelon
    (-63.2, 17.8, -62.7, 18.2),   # Saint-Martin, Saint-Barthélemy
]


class DownloadError(Exception):
    pass


@dataclass
class OnlineOptions:
    provider: str = "auto"        # auto | ign | world
    relief: bool = True
    buildings: bool = True
    basemap: str = "ortho"        # ortho | plan | none


@dataclass
class OnlineResult:
    provider: str = ""
    dem_layer: object = None
    buildings_layer: object = None
    height_field: str = "hauteur"
    basemap_layer: object = None
    attributions: list = field(default_factory=list)
    sources: list = field(default_factory=list)   # fiches de référence des données téléchargées
    warnings: list = field(default_factory=list)
    folder: str = ""


# ---------------------------------------------------------------------- réseau

def qgis_http_get(url, data=None, feedback=None):
    """Requête HTTP via QGIS (respecte le proxy et l'authentification configurés dans QGIS)."""
    from qgis.core import QgsBlockingNetworkRequest
    from qgis.PyQt.QtCore import QByteArray, QUrl
    from qgis.PyQt.QtNetwork import QNetworkRequest

    from .compat import first_attr

    req = QNetworkRequest(QUrl(url))
    blocking = QgsBlockingNetworkRequest()
    if data is not None:
        req.setHeader(first_attr((QNetworkRequest, "KnownHeaders.ContentTypeHeader"),
                                 (QNetworkRequest, "ContentTypeHeader")), "application/x-www-form-urlencoded")
        err = blocking.post(req, QByteArray(data), False, feedback)
    else:
        err = blocking.get(req, False, feedback)
    no_error = first_attr((QgsBlockingNetworkRequest, "ErrorCode.NoError"), (QgsBlockingNetworkRequest, "NoError"))
    if err != no_error:
        raise DownloadError(f"{blocking.errorMessage()} ({url.split('?')[0]})")
    return bytes(blocking.reply().content())


# ---------------------------------------------------------------------- géométrie

def source_entry(kind, name, producer, licence, service, resolution=None, details=None, attribution=None):
    """Fiche de référence d'une donnée, affichée dans l'onglet « Sources » de la page."""
    from datetime import date
    return {
        "kind": kind, "name": name, "producer": tr(producer),
        "licence": tr(licence[0]), "licence_url": licence[1],
        "service": service, "resolution": resolution, "details": details,
        "attribution": tr(attribution), "date": date.today().strftime(date_format()),
    }


def lonlat_bbox(rect, crs, project=None):
    xf = QgsCoordinateTransform(crs, QgsCoordinateReferenceSystem("EPSG:4326"),
                                (project or QgsProject.instance()).transformContext())
    r = xf.transformBoundingBox(rect)
    return r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum()


def in_ign_coverage(lon, lat):
    return any(a <= lon <= c and b <= lat <= d for a, b, c, d in IGN_COVERAGE)


def lonlat_to_tile(lon, lat, z):
    lat = max(min(lat, 85.05112878), -85.05112878)
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * n
    return x, y


def tile_bounds_3857(x, y, z):
    size = 2 * WEB_MERCATOR_HALF / (2 ** z)
    xmin = -WEB_MERCATOR_HALF + x * size
    ymax = WEB_MERCATOR_HALF - y * size
    return xmin, ymax - size, xmin + size, ymax


def terrarium_zoom(lon_min, lat_min, lon_max, lat_max, target_res_m, max_tiles=MAX_TERRARIUM_TILES):
    """Zoom Terrarium (≤ 15) dont la résolution approche ``target_res_m`` sans dépasser ``max_tiles`` tuiles."""
    lat = (lat_min + lat_max) / 2
    best = 0
    for z in range(0, 16):
        res = 2 * math.pi * 6378137 * math.cos(math.radians(lat)) / (256 * 2 ** z)
        x0, y0 = lonlat_to_tile(lon_min, lat_max, z)
        x1, y1 = lonlat_to_tile(lon_max, lat_min, z)
        count = (int(x1) - int(x0) + 1) * (int(y1) - int(y0) + 1)
        if count > max_tiles:
            break
        best = z
        if res <= target_res_m:
            break
    return best


def decode_terrarium(rgb_bytes_iter):
    """Altitudes à partir de triplets (R, G, B) au format Terrarium."""
    return [r * 256.0 + g + b / 256.0 - 32768.0 for r, g, b in rgb_bytes_iter]


def parse_height(tags):
    """Hauteur d'un bâtiment OpenStreetMap en mètres (height, building:height ou niveaux × 3 m)."""
    for key in ("height", "building:height"):
        v = tags.get(key)
        if v:
            m = re.match(r"^\s*([0-9]+(?:[.,][0-9]+)?)\s*(m|meters?|mètres?)?\s*$", str(v), re.IGNORECASE)
            if m:
                return float(m.group(1).replace(",", "."))
            m = re.match(r"^\s*([0-9]+(?:[.,][0-9]+)?)\s*(ft|feet|')\s*$", str(v), re.IGNORECASE)
            if m:
                return float(m.group(1).replace(",", ".")) * 0.3048
    levels = tags.get("building:levels")
    if levels:
        try:
            lv = float(str(levels).replace(",", "."))
            roof = float(str(tags.get("roof:levels", 0)).replace(",", ".") or 0)
            if lv > 0:
                return round((lv + roof * 0.5) * 3.0, 1)
        except ValueError:
            pass
    return None


def overpass_to_geojson(data):
    """Convertit une réponse Overpass (``out geom``) en GeoJSON de polygones."""
    features = []
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        rings_outer, rings_inner = [], []
        if el.get("type") == "way" and el.get("geometry"):
            rings_outer.append([[p["lon"], p["lat"]] for p in el["geometry"]])
        elif el.get("type") == "relation":
            for m in el.get("members", []):
                if m.get("type") != "way" or not m.get("geometry"):
                    continue
                ring = [[p["lon"], p["lat"]] for p in m["geometry"]]
                (rings_inner if m.get("role") == "inner" else rings_outer).append(ring)
        outers = [r for r in rings_outer if len(r) >= 4 and r[0] == r[-1]]
        inners = [r for r in rings_inner if len(r) >= 4 and r[0] == r[-1]]
        if not outers:
            continue
        if len(outers) == 1:
            geom = {"type": "Polygon", "coordinates": [outers[0]] + inners}
        else:
            geom = {"type": "MultiPolygon", "coordinates": [[o] for o in outers]}
        props = {
            "osm_id": f"{el.get('type')}/{el.get('id')}",
            "hauteur": parse_height(tags),
            "type": tags.get("building"),
            "nom": tags.get("name"),
            "niveaux": tags.get("building:levels"),
        }
        features.append({"type": "Feature", "geometry": geom, "properties": props})
    return {"type": "FeatureCollection", "features": features}


# ---------------------------------------------------------------------- téléchargement

class OnlineFetcher:
    def __init__(self, geometry, crs, options, project=None, http_get=None, progress=None, folder=None):
        self.geometry = geometry
        self.crs = crs
        self.options = options
        self.project = project or QgsProject.instance()
        self.http_get = http_get or qgis_http_get
        self.progress = progress or (lambda value, message=None: None)
        self.folder = folder or tempfile.mkdtemp(prefix="maquette3d_")

    def _xf(self, dest):
        return QgsCoordinateTransform(self.crs, QgsCoordinateReferenceSystem(dest), self.project.transformContext())

    def choose_provider(self):
        if self.options.provider in ("ign", "world"):
            return self.options.provider
        b = self.geometry.boundingBox()
        lon0, lat0, lon1, lat1 = lonlat_bbox(b, self.crs, self.project)
        return "ign" if in_ign_coverage((lon0 + lon1) / 2, (lat0 + lat1) / 2) else "world"

    def run(self, target_cell):
        res = OnlineResult(folder=self.folder)
        res.provider = self.choose_provider()
        o = self.options
        if o.relief:
            self.progress(5, tr("Téléchargement du relief"))
            if res.provider == "ign":
                try:
                    res.dem_layer = self.ign_elevation(target_cell)
                    res.attributions.append(ATTR_IGN)
                    res.sources.append(source_entry(
                        "relief", tr("RGE ALTI® – modèle numérique de terrain"), IGN_PRODUCER, ETALAB,
                        tr("WMS raster {ign_wms_r}, couche {ign_elevation_layer} (GeoTIFF 32 bits, EPSG:2154)").format(
                            ign_wms_r=IGN_WMS_R, ign_elevation_layer=IGN_ELEVATION_LAYER),
                        tr("{dem_res:.1f} m (source : 1 m)").format(dem_res=self._dem_res), self._dem_detail, ATTR_IGN))
                except DownloadError as exc:
                    res.warnings.append(tr("Relief IGN indisponible ({exc}) : relief mondial utilisé.").format(
                        exc=exc))
            if res.dem_layer is None:
                res.dem_layer = self.terrarium_elevation(target_cell)
                res.attributions.append(ATTR_TERRARIUM)
                res.sources.append(source_entry(
                    "relief", tr("Terrain Tiles (format Terrarium) – SRTM, Copernicus DEM, GMTED, ETOPO1… "
                                 "selon les zones"),
                    N_("Mapzen / Amazon Web Services (Registry of Open Data on AWS)"), TERRARIUM_LICENCE,
                    tr("Tuiles https://s3.amazonaws.com/elevation-tiles-prod/terrarium/"),
                    f"≈ {self._dem_res:.0f} m", self._dem_detail, ATTR_TERRARIUM))
        if o.buildings:
            self.progress(25, tr("Téléchargement des bâtiments"))
            try:
                if res.provider == "ign":
                    res.buildings_layer = self.ign_buildings()
                    if ATTR_IGN not in res.attributions:
                        res.attributions.append(ATTR_IGN)
                    res.sources.append(source_entry(
                        "batiments", tr("BD TOPO® – classe Bâtiment (champ « hauteur »)"), IGN_PRODUCER, ETALAB,
                        tr("WFS {ign_wfs}, type {ign_buildings_typename} (GeoJSON, EPSG:2154)").format(
                            ign_wfs=IGN_WFS, ign_buildings_typename=IGN_BUILDINGS_TYPENAME), tr("métrique"),
                        _count_text(res.buildings_layer), ATTR_IGN))
                else:
                    res.buildings_layer = self.osm_buildings()
                    res.attributions.append(ATTR_OSM)
                    res.sources.append(source_entry(
                        "batiments",
                        tr("Bâtiments OpenStreetMap (hauteur : height, building:height ou building:levels × 3 m)"),
                        N_("Contributeurs OpenStreetMap"), ODBL, tr("API Overpass {overpass_url}").format(
                            overpass_url=OVERPASS_URL), None,
                        _count_text(res.buildings_layer), ATTR_OSM))
            except DownloadError as exc:
                res.warnings.append(tr("Bâtiments non téléchargés : {exc}").format(exc=exc))
        if o.basemap != "none":
            res.basemap_layer, attribution = self.basemap(res.provider, o.basemap)
            if res.basemap_layer is not None:
                if attribution not in res.attributions:
                    res.attributions.append(attribution)
                res.sources.append(self.basemap_source(res.provider, o.basemap, attribution))
            else:
                res.warnings.append(tr("Fond de carte en ligne indisponible."))
        self.progress(35)
        return res

    # -------------------------------------------------- relief

    def ign_elevation(self, target_cell):
        from osgeo import gdal

        b = self._xf("EPSG:2154").transformBoundingBox(self.geometry.boundingBox())
        pad = max(target_cell * 2, 10)
        b = QgsRectangle(b.xMinimum() - pad, b.yMinimum() - pad, b.xMaximum() + pad, b.yMaximum() + pad)
        # Résolution : celle demandée par la grille, sans descendre sous 1 m (RGE ALTI) ni dépasser 2048 px.
        res = max(1.0, target_cell / 2, max(b.width(), b.height()) / 2048)
        w = max(int(math.ceil(b.width() / res)), 2)
        h = max(int(math.ceil(b.height() / res)), 2)
        self._dem_res = res
        self._dem_detail = tr("Image de {w} × {h} pixels").format(w=w, h=h)
        params = {
            "SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": "GetMap",
            "LAYERS": IGN_ELEVATION_LAYER, "STYLES": "", "FORMAT": "image/geotiff",
            "CRS": "EPSG:2154", "BBOX": f"{b.xMinimum()},{b.yMinimum()},{b.xMaximum()},{b.yMaximum()}",
            "WIDTH": w, "HEIGHT": h,
        }
        content = self.http_get(f"{IGN_WMS_R}?{urlencode(params)}")
        if not (content[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")):
            raise DownloadError(_short_error(content))
        raw = os.path.join(self.folder, "ign_mnt_brut.tif")
        with open(raw, "wb") as f:
            f.write(content)
        out = os.path.join(self.folder, "ign_mnt.tif")
        src = gdal.Open(raw)
        if src is None:
            raise DownloadError(tr("GeoTIFF illisible"))
        band = src.GetRasterBand(1)
        values = list(struct.unpack(f"<{src.RasterXSize * src.RasterYSize}f",
                                    band.ReadRaster(0, 0, src.RasterXSize, src.RasterYSize, buf_type=gdal.GDT_Float32)))
        nodata = band.GetNoDataValue()
        cleaned = [-99999.0 if (v < -1000 or v > 9000 or (nodata is not None and v == nodata) or math.isnan(v)) else v
                   for v in values]
        if all(v == -99999.0 for v in cleaned):
            raise DownloadError(tr("pas de relief IGN sur cette emprise"))
        _write_float_tiff(out, src.RasterXSize, src.RasterYSize, cleaned,
                          (b.xMinimum(), (b.xMaximum() - b.xMinimum()) / src.RasterXSize, 0,
                           b.yMaximum(), 0, -(b.yMaximum() - b.yMinimum()) / src.RasterYSize),
                          QgsCoordinateReferenceSystem("EPSG:2154").toWkt())
        src = None
        layer = QgsRasterLayer(out, tr("Relief IGN (RGE ALTI)"))
        if not layer.isValid():
            raise DownloadError(tr("relief IGN illisible"))
        return layer

    def terrarium_elevation(self, target_cell):
        from qgis.PyQt.QtGui import QImage

        lon0, lat0, lon1, lat1 = lonlat_bbox(self.geometry.boundingBox(), self.crs, self.project)
        z = terrarium_zoom(lon0, lat0, lon1, lat1, target_cell)
        self._dem_res = 2 * math.pi * 6378137 * math.cos(math.radians((lat0 + lat1) / 2)) / (256 * 2 ** z)
        fx0, fy0 = lonlat_to_tile(lon0, lat1, z)
        fx1, fy1 = lonlat_to_tile(lon1, lat0, z)
        tx0, ty0, tx1, ty1 = int(fx0), int(fy0), int(fx1), int(fy1)
        nx, ny = tx1 - tx0 + 1, ty1 - ty0 + 1
        width, height = nx * 256, ny * 256
        values = [0.0] * (width * height)
        fmt = getattr(QImage, "Format_RGB32", None) or QImage.Format.Format_RGB32
        total = nx * ny
        for j, ty in enumerate(range(ty0, ty1 + 1)):
            for i, tx in enumerate(range(tx0, tx1 + 1)):
                self.progress(5 + int(18 * (j * nx + i) / total))
                content = self.http_get(TERRARIUM_URL.format(z=z, x=tx, y=ty))
                img = QImage.fromData(content)
                if img.isNull():
                    raise DownloadError(tr("tuile de relief {z}/{tx}/{ty} illisible").format(z=z, tx=tx, ty=ty))
                img = img.convertToFormat(fmt)
                buf = _image_bytes(img)
                stride = img.bytesPerLine()
                for r in range(256):
                    row = buf[r * stride: r * stride + 1024]
                    base = (j * 256 + r) * width + i * 256
                    # Format RGB32 en mémoire : B, G, R, A (petit-boutiste)
                    for c in range(256):
                        values[base + c] = row[c * 4 + 2] * 256.0 + row[c * 4 + 1] + row[c * 4] / 256.0 - 32768.0
        self._dem_detail = tr("{v} tuile(s) au niveau de zoom {z}").format(v=nx * ny, z=z)
        xmin, _, _, ymax = tile_bounds_3857(tx0, ty0, z)
        _, ymin, xmax, _ = tile_bounds_3857(tx1, ty1, z)
        out = os.path.join(self.folder, "terrarium_mnt.tif")
        _write_float_tiff(out, width, height, values,
                          (xmin, (xmax - xmin) / width, 0, ymax, 0, -(ymax - ymin) / height),
                          QgsCoordinateReferenceSystem("EPSG:3857").toWkt())
        layer = QgsRasterLayer(out, tr("Relief mondial (Terrarium z{z})").format(z=z))
        if not layer.isValid():
            raise DownloadError(tr("relief mondial illisible"))
        return layer

    # -------------------------------------------------- bâtiments

    def ign_buildings(self):
        b = self._xf("EPSG:2154").transformBoundingBox(self.geometry.boundingBox())
        features = []
        start, page = 0, 5000
        while True:
            params = {
                "SERVICE": "WFS", "VERSION": "2.0.0", "REQUEST": "GetFeature",
                "TYPENAMES": IGN_BUILDINGS_TYPENAME, "OUTPUTFORMAT": "application/json",
                "SRSNAME": "EPSG:2154",
                "BBOX": f"{b.xMinimum()},{b.yMinimum()},{b.xMaximum()},{b.yMaximum()},urn:ogc:def:crs:EPSG::2154",
                "COUNT": page, "STARTINDEX": start,
            }
            content = self.http_get(f"{IGN_WFS}?{urlencode(params)}")
            try:
                data = json.loads(content.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise DownloadError(_short_error(content)) from None
            batch = data.get("features", [])
            features.extend(batch)
            self.progress(25 + min(len(features) // 2000, 8))
            if len(batch) < page or len(features) >= MAX_IGN_BUILDINGS:
                break
            start += page
        return self._geojson_layer(features, "EPSG:2154", "batiments_ign.geojson", tr("Bâtiments IGN (BD TOPO)"))

    def osm_buildings(self):
        lon0, lat0, lon1, lat1 = lonlat_bbox(self.geometry.boundingBox(), self.crs, self.project)
        bbox = f"{lat0},{lon0},{lat1},{lon1}"
        query = (f'[out:json][timeout:90];(way["building"]({bbox});'
                 f'relation["building"]["type"="multipolygon"]({bbox}););out geom;')
        content = self.http_get(OVERPASS_URL, data=urlencode({"data": query}).encode("utf-8"))
        try:
            data = json.loads(content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise DownloadError(_short_error(content)) from None
        fc = overpass_to_geojson(data)
        return self._geojson_layer(fc["features"], "EPSG:4326", "batiments_osm.geojson", tr("Bâtiments OpenStreetMap"))

    def _geojson_layer(self, features, authid, filename, name):
        if not features:
            return None
        path = os.path.join(self.folder, filename)
        fc = {"type": "FeatureCollection", "features": features}
        if authid != "EPSG:4326":
            fc["crs"] = {"type": "name", "properties": {"name": f"urn:ogc:def:crs:{authid.replace(':', '::')}"}}
        with open(path, "w", encoding="utf-8") as f:
            json.dump(fc, f)
        layer = QgsVectorLayer(path, name, "ogr")
        if not layer.isValid():
            raise DownloadError(tr("{name} : données illisibles").format(name=name))
        if layer.crs().authid() != authid:
            layer.setCrs(QgsCoordinateReferenceSystem(authid))
        return layer

    # -------------------------------------------------- fond de carte

    @staticmethod
    def basemap_source(provider, kind, attribution):
        render = tr("Rendu sur l'emprise à la résolution du drapé")
        if provider == "ign":
            if kind == "ortho":
                return source_entry("fond", tr("BD ORTHO® – orthophotographies (ORTHOIMAGERY.ORTHOPHOTOS)"),
                                    IGN_PRODUCER, ETALAB, tr("WMS raster {ign_wms_r}, couche {ign_ortho_layer}").format(
                                        ign_wms_r=IGN_WMS_R, ign_ortho_layer=IGN_ORTHO_LAYER),
                                    tr("20 à 50 cm selon les zones"), render, attribution)
            return source_entry("fond", tr("Plan IGN v2"), IGN_PRODUCER, ETALAB,
                                tr("WMS raster {ign_wms_r}, couche {ign_plan_layer}").format(
                                    ign_wms_r=IGN_WMS_R, ign_plan_layer=IGN_PLAN_LAYER), None, render, attribution)
        if kind == "ortho":
            return source_entry("fond", tr("Sentinel-2 cloudless 2016 (mosaïque sans nuages)"),
                                tr("EOX IT Services GmbH, à partir des données Copernicus Sentinel-2 (2016)"), CC_BY_4,
                                tr("Tuiles https://tiles.maps.eox.at (s2cloudless_3857)"), "10 m", render, attribution)
        return source_entry("fond", tr("Carte OpenStreetMap (rendu standard)"),
                            N_("Contributeurs OpenStreetMap"), ODBL,
                            tr("Tuiles https://tile.openstreetmap.org"), None, render, attribution)

    @staticmethod
    def basemap(provider, kind):
        if provider == "ign":
            name = IGN_ORTHO_LAYER if kind == "ortho" else IGN_PLAN_LAYER
            fmt = "image/jpeg" if kind == "ortho" else "image/png"
            uri = (f"contextualWMSLegend=0&crs=EPSG:3857&dpiMode=7&featureCount=10&format={fmt}"
                   f"&layers={name}&styles&url={IGN_WMS_R}")
            layer = QgsRasterLayer(uri, tr("Orthophoto IGN") if kind == "ortho" else tr("Plan IGN"), "wms")
            return (layer if layer.isValid() else None), ATTR_IGN
        url = S2_XYZ if kind == "ortho" else OSM_XYZ
        zmax = 14 if kind == "ortho" else 19
        uri = f"type=xyz&url={_encode_xyz(url)}&zmax={zmax}&zmin=0"
        layer = QgsRasterLayer(uri, "Sentinel-2 cloudless" if kind == "ortho" else "OpenStreetMap", "wms")
        return (layer if layer.isValid() else None), (ATTR_S2 if kind == "ortho" else ATTR_OSM)


# ---------------------------------------------------------------------- utilitaires

def _count_text(layer):
    n = layer.featureCount() if layer is not None else 0
    return (tr("{n} bâtiments téléchargés") if n > 1 else tr("{n} bâtiment téléchargé")).format(n=n)


def _encode_xyz(url):
    return url.replace("&", "%26").replace("=", "%3D")


def _short_error(content):
    text = content[:600].decode("utf-8", "replace")
    m = re.search(r"<(?:ows:)?ExceptionText>(.*?)</|<ServiceException[^>]*>(.*?)</", text, re.S)
    msg = (m.group(1) or m.group(2)) if m else re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", text))
    return msg.strip()[:200] or tr("réponse inattendue du service")


def _image_bytes(img):
    ptr = img.constBits()
    size = img.sizeInBytes() if hasattr(img, "sizeInBytes") else img.byteCount()
    try:
        ptr.setsize(size)
    except AttributeError:
        pass
    return bytes(ptr)[:size] if not isinstance(ptr, (bytes, bytearray)) else bytes(ptr)


def _write_float_tiff(path, width, height, values, geotransform, wkt, nodata=-99999.0):
    from osgeo import gdal

    ds = gdal.GetDriverByName("GTiff").Create(path, width, height, 1, gdal.GDT_Float32, ["COMPRESS=DEFLATE"])
    ds.SetGeoTransform(geotransform)
    ds.SetProjection(wkt)
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(nodata)
    band.WriteRaster(0, 0, width, height, struct.pack(f"<{width * height}f", *values))
    band.FlushCache()
    ds = None
