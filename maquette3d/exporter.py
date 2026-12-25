"""Extraction de la maquette 3D d'une emprise : relief, drapé, bâtiments, images.

Toutes les coordonnées sont exprimées dans le SCR de sortie (celui du projet).
"""

import base64
import contextlib
import json
import math
from dataclasses import dataclass, field
from datetime import datetime

from qgis.core import (
    Qgis,
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsFeatureRequest,
    QgsGeometry,
    QgsMapRendererParallelJob,
    QgsMapSettings,
    QgsPointXY,
    QgsProject,
    QgsRasterDataProvider,
    QgsRasterLayer,
    QgsRasterProjector,
    QgsRectangle,
    QgsRenderContext,
    QgsUnitTypes,
)
from qgis.PyQt.QtCore import QBuffer, QByteArray, QIODevice, QSize
from qgis.PyQt.QtGui import QColor

from .compat import first_attr, is_null, polygon_geometry_type
from .html_writer import bilinear, encode_float32, encode_mask, grid_shape
from .i18n import date_format, page_language, tr

MAX_BUILDING_PARTS = 50000
MAX_ATTRIBUTES = 12
MAX_VECTOR_FEATURES = 20000
MAX_VECTOR_ATTRIBUTES = 30


class ExportCanceled(Exception):
    pass


@dataclass
class ExportSettings:
    geometry: QgsGeometry                      # emprise, dans le SCR de sortie
    crs: QgsCoordinateReferenceSystem          # SCR de sortie (celui du projet)
    title: str = ""
    dem_layer: QgsRasterLayer = None           # None = terrain plat
    dem_band: int = 1
    flat_altitude: float = 0.0
    max_cells: int = 300
    drape_layers: list = field(default_factory=list)   # couches rendues sur le terrain (ordre de la carte)
    texture_size: int = 2048
    base_map_settings: QgsMapSettings = None  # réglages de rendu du canevas (étiquettes, DPI…)
    buildings_layer: object = None
    height_field: str = ""
    height_is_top_altitude: bool = False
    default_height: float = 6.0
    overlay_layers: list = field(default_factory=list)  # images géoréférencées séparées
    overlay_opacity: float = 0.8
    vector_layers: list = field(default_factory=list)   # couches vecteur intégrées comme calques
    exaggeration: float = 1.0
    attributions: list = field(default_factory=list)  # mentions des sources de données
    sources: list = field(default_factory=list)       # fiches de référence (voir online_sources.source_entry)


class Exporter:
    def __init__(self, settings, project=None, feedback=None):
        self.s = settings
        self.project = project or QgsProject.instance()
        self.feedback = feedback
        self.warnings = []

    # ------------------------------------------------------------------ utilitaires

    def _progress(self, value, message=None):
        if self.feedback is None:
            return
        if self.feedback.isCanceled():
            raise ExportCanceled()
        self.feedback.setProgress(value)
        if message and hasattr(self.feedback, "pushInfo"):
            self.feedback.pushInfo(message)

    def _transform(self, src_crs):
        return QgsCoordinateTransform(src_crs, self.s.crs, self.project.transformContext())

    # ------------------------------------------------------------------ point d'entrée

    def run(self):
        s = self.s
        if s.geometry is None or s.geometry.isEmpty():
            raise ValueError(tr("Aucune emprise n'a été définie."))
        if s.crs.isGeographic():
            raise ValueError(
                tr("Le SCR du projet est géographique (degrés). Choisissez un SCR projeté "
                   "(par exemple Lambert-93, EPSG:2154) pour que les mesures soient en mètres."))
        bbox = s.geometry.boundingBox()
        if bbox.width() <= 0 or bbox.height() <= 0:
            raise ValueError(tr("L'emprise est vide."))
        is_rect = s.geometry.area() >= bbox.width() * bbox.height() * 0.999
        nx, ny = grid_shape(bbox.width(), bbox.height(), s.max_cells)
        extent = [bbox.xMinimum(), bbox.yMinimum(), bbox.xMaximum(), bbox.yMaximum()]

        self._progress(2, tr("Lecture du relief"))
        heights, source = self.sample_terrain(extent, nx, ny)
        mask = None
        if not is_rect:
            self._progress(25, tr("Découpage de l'emprise"))
            mask = self.polygon_mask(extent, nx, ny)

        texture = None
        if s.drape_layers:
            self._progress(35, tr("Rendu des couches drapées"))
            texture = self.render_texture(extent, s.drape_layers, s.texture_size, background=QColor(255, 255, 255))

        overlays = []
        for i, layer in enumerate(s.overlay_layers):
            self._progress(55 + int(15 * i / max(len(s.overlay_layers), 1)), tr("Image « {name} »").format(
                name=layer.name()))
            ov = self.render_overlay(layer, extent)
            if ov:
                overlays.append(ov)

        vectors = []
        for layer in s.vector_layers:
            self._progress(70, tr("Couche vecteur « {name} »").format(name=layer.name()))
            vec = self.extract_vectors(layer)
            if vec["features"]:
                vectors.append(vec)
            else:
                self.warnings.append(tr("Couche « {name} » : aucune entité dans l'emprise.").format(
                    name=layer.name()))

        buildings = []
        if s.buildings_layer is not None:
            self._progress(72, tr("Extraction des bâtiments"))
            buildings = self.extract_buildings(extent, heights, nx, ny)

        self._progress(95, tr("Écriture de la page"))
        try:
            unit = QgsUnitTypes.toAbbreviatedString(s.crs.mapUnits())
        except Exception:  # noqa: BLE001
            unit = "m"
        valid = [z for z in heights if z is not None and not math.isnan(z)]
        scene = {
            "version": 1,
            "title": s.title or tr("Maquette 3D"),
            "lang": page_language(),
            "created": datetime.now().strftime(f"{date_format()} %H:%M"),
            "generator": f"Maquette 3D pour QGIS {Qgis.QGIS_VERSION}",
            "crs": {"authid": s.crs.authid(), "description": s.crs.description(), "unit_symbol": unit or "m"},
            "extent": extent,
            "origin": [round((extent[0] + extent[2]) / 2, 3), round((extent[1] + extent[3]) / 2, 3)],
            "terrain": {
                "nx": nx, "ny": ny,
                "heights": encode_float32(heights),
                "source": source,
                "zmin": min(valid) if valid else None,
                "zmax": max(valid) if valid else None,
            },
            "texture": texture,
            "buildings": buildings,
            "overlays": overlays,
            "vectors": vectors,
            "options": {"exaggeration": s.exaggeration},
            "attributions": [tr(a) for a in s.attributions],
            "sources": self.sources_with_local_layers(len(buildings)),
        }
        if mask is not None:
            scene["terrain"]["mask"] = encode_mask(mask)
        geo = self.wgs84_grid(extent)
        if geo:
            scene["geo"] = geo
        self._progress(100)
        return scene

    # ------------------------------------------------------------------ références

    def sources_with_local_layers(self, n_buildings):
        """Fiches des données téléchargées, complétées par celles des couches du projet utilisées."""
        from .online_sources import source_entry
        s = self.s
        sources = [dict(x) for x in s.sources]
        downloaded = {x["kind"] for x in sources}
        local = (tr("À préciser selon le producteur de la couche"), "")

        def layer_info(layer):
            src = layer.source().split("|")[0].split("?")[0].replace("\\", "/")
            # Nom du fichier seulement (jamais le chemin complet du poste).
            name = src.rsplit("/", 1)[-1] if "/" in src else layer.providerType()
            return f"{layer.name()} ({name}, {layer.crs().authid()})"

        if s.dem_layer is not None and "relief" not in downloaded:
            res = None
            if hasattr(s.dem_layer, "rasterUnitsPerPixelX"):
                res = (f"{s.dem_layer.rasterUnitsPerPixelX():.2f} × {s.dem_layer.rasterUnitsPerPixelY():.2f} "
                       + tr("(unités du SCR)"))
            sources.append(source_entry("relief", layer_info(s.dem_layer), tr("Projet QGIS"), local,
                                        tr("Couche locale"), res))
        if s.buildings_layer is not None and "batiments" not in downloaded:
            sources.append(source_entry("batiments", layer_info(s.buildings_layer), tr("Projet QGIS"), local,
                                        tr("Couche locale"), None,
                                        tr("Champ de hauteur : {field}").format(
                                            field=s.height_field or tr("(hauteur par défaut)"))))
        for layer in s.drape_layers:
            if self.project.mapLayer(layer.id()) is not None:
                sources.append(source_entry("fond", layer_info(layer), tr("Projet QGIS"), local,
                                            tr("Couche locale drapée")))
        for layer in s.overlay_layers:
            sources.append(source_entry("image", layer_info(layer), tr("Projet QGIS"), local,
                                        tr("Couche raster exportée en image géoréférencée")))
        for layer in s.vector_layers:
            sources.append(source_entry("vecteur", layer_info(layer), tr("Projet QGIS"), local,
                                        tr("Couche vecteur intégrée comme calque")))
        for x in sources:
            if x["kind"] == "batiments":
                extra = (tr("{n} exportés dans la maquette") if n_buildings > 1
                         else tr("{n} exporté dans la maquette")).format(n=n_buildings)
                x["details"] = f"{x['details']} · {extra}" if x.get("details") else extra
        return sources

    # ------------------------------------------------------------------ WGS84

    def wgs84_grid(self, extent, n=33):
        """Longitudes et latitudes WGS84 d'une grille n × n couvrant l'emprise (ligne 0 = nord).

        La page interpole cette grille pour afficher des coordonnées géographiques sans
        bibliothèque de projection : la conversion exacte est faite ici par QGIS (PROJ).
        """
        xf = QgsCoordinateTransform(self.s.crs, QgsCoordinateReferenceSystem("EPSG:4326"),
                                    self.project.transformContext())
        xmin, ymin, xmax, ymax = extent
        lon, lat = [], []
        try:
            for r in range(n):
                y = ymax - (ymax - ymin) * r / (n - 1)
                for c in range(n):
                    x = xmin + (xmax - xmin) * c / (n - 1)
                    p = xf.transform(QgsPointXY(x, y))
                    lon.append(round(p.x(), 9))
                    lat.append(round(p.y(), 9))
        except Exception as exc:  # noqa: BLE001 - la page affichera les coordonnées du SCR
            self.warnings.append(tr("Conversion en WGS84 impossible ({exc}) : coordonnées du SCR du projet "
                                    "affichées.").format(exc=exc))
            return None
        return {"nx": n, "ny": n, "lon": lon, "lat": lat}

    # ------------------------------------------------------------------ relief

    def sample_terrain(self, extent, nx, ny):
        """Altitudes aux nœuds de la grille (ligne 0 = nord), NaN hors MNT."""
        s = self.s
        if s.dem_layer is None:
            return [float(s.flat_altitude)] * (nx * ny), tr("Terrain plat")
        layer = s.dem_layer.clone()  # pour régler le rééchantillonnage sans toucher à la couche de l'utilisateur
        provider = layer.dataProvider()
        # Sans effet pour un fournisseur sans rééchantillonnage (WCS…).
        with contextlib.suppress(Exception):
            bilinear_method = first_attr((QgsRasterDataProvider, "ResamplingMethod.Bilinear"),
                                         (Qgis, "RasterResamplingMethod.Bilinear"))
            provider.enableProviderResampling(True)
            provider.setZoomedInResamplingMethod(bilinear_method)
            provider.setZoomedOutResamplingMethod(bilinear_method)
        xmin, ymin, xmax, ymax = extent
        dx = (xmax - xmin) / (nx - 1)
        dy = (ymax - ymin) / (ny - 1)
        # Les centres des pixels du bloc tombent exactement sur les nœuds de la grille.
        rect = QgsRectangle(xmin - dx / 2, ymin - dy / 2, xmax + dx / 2, ymax + dy / 2)
        source = provider
        projector = None
        if layer.crs() != s.crs:
            projector = QgsRasterProjector()
            projector.setCrs(layer.crs(), s.crs, self.project.transformContext())
            projector.setInput(provider)
            source = projector
        block = source.block(s.dem_band, rect, nx, ny)
        if block is None or not block.isValid():
            raise ValueError(tr("Impossible de lire le MNT « {name} » sur cette emprise.").format(
                name=s.dem_layer.name()))
        heights = []
        nodata_count = 0
        for r in range(ny):
            if r % 64 == 0:
                self._progress(2 + int(20 * r / ny))
            for c in range(nx):
                if block.isNoData(r, c):
                    heights.append(float("nan"))
                    nodata_count += 1
                else:
                    heights.append(float(block.value(r, c)))
        if nodata_count == nx * ny:
            raise ValueError(tr("Le MNT « {name} » ne couvre pas l'emprise choisie.").format(
                name=s.dem_layer.name()))
        if nodata_count:
            self.warnings.append(
                tr("{nodata_count} nœud(s) de la grille sont hors du MNT ou sans valeur : ils sont masqués.").format(
                    nodata_count=nodata_count))
        return heights, s.dem_layer.name()

    def polygon_mask(self, extent, nx, ny):
        """Nœuds de la grille à l'intérieur de l'emprise (légèrement élargie d'une maille)."""
        xmin, ymin, xmax, ymax = extent
        dx = (xmax - xmin) / (nx - 1)
        dy = (ymax - ymin) / (ny - 1)
        geom = self.s.geometry.buffer(max(dx, dy) * 0.75, 4)
        engine = QgsGeometry.createGeometryEngine(geom.constGet())
        engine.prepareGeometry()
        mask = []
        for r in range(ny):
            y = ymax - r * dy
            # Intersection de la ligne avec l'emprise pour éviter un test par nœud.
            line = QgsGeometry.fromPolylineXY([QgsPointXY(xmin - dx, y), QgsPointXY(xmax + dx, y)])
            inter = geom.intersection(line)
            spans = []
            if not inter.isEmpty():
                for part in inter.constParts():
                    xs = [part.xAt(i) for i in range(part.numPoints())] if hasattr(part, "xAt") else []
                    if xs:
                        spans.append((min(xs), max(xs)))
            for c in range(nx):
                x = xmin + c * dx
                mask.append(any(a - 1e-9 <= x <= b + 1e-9 for a, b in spans))
        if not any(mask):
            # Emprise plus petite qu'une maille : on garde tout.
            return None
        return mask

    # ------------------------------------------------------------------ rendu des couches

    def _map_settings(self, extent, layers, size, background):
        base = self.s.base_map_settings
        ms = QgsMapSettings(base) if base is not None else QgsMapSettings()
        ms.setLayers(layers)
        ms.setDestinationCrs(self.s.crs)
        ms.setTransformContext(self.project.transformContext())
        ms.setRotation(0)
        ms.setOutputSize(size)
        ms.setExtent(QgsRectangle(*extent))
        ms.setBackgroundColor(background)
        try:
            ms.setFlag(first_attr((Qgis, "MapSettingsFlag.Antialiasing"), (QgsMapSettings, "Antialiasing")), True)
        except AttributeError:
            pass
        return ms

    def _render(self, ms):
        job = QgsMapRendererParallelJob(ms)
        job.start()
        job.waitForFinished()
        return job.renderedImage()

    @staticmethod
    def _output_size(extent, max_px):
        w = extent[2] - extent[0]
        h = extent[3] - extent[1]
        max_px = max(int(max_px), 16)
        if w >= h:
            return QSize(max_px, max(int(round(max_px * h / w)), 2))
        return QSize(max(int(round(max_px * w / h)), 2), max_px)

    @staticmethod
    def _encode_image(img, fmt, quality=-1):
        data = QByteArray()
        buf = QBuffer(data)
        buf.open(first_attr((QIODevice, "OpenModeFlag.WriteOnly"), (QIODevice, "WriteOnly")))
        img.save(buf, fmt, quality)
        buf.close()
        mime = "image/jpeg" if fmt == "JPG" else "image/png"
        return f"data:{mime};base64," + base64.b64encode(bytes(data)).decode("ascii")

    def render_texture(self, extent, layers, max_px, background):
        size = self._output_size(extent, max_px)
        img = self._render(self._map_settings(extent, layers, size, background))
        return {"image": self._encode_image(img, "JPG", 88), "width": img.width(), "height": img.height()}

    def render_overlay(self, layer, extent):
        """Image géoréférencée séparée (rendu de la couche sur son emprise dans la maquette)."""
        try:
            lext = self._transform(layer.crs()).transformBoundingBox(layer.extent())
        except Exception:  # noqa: BLE001
            self.warnings.append(tr("Emprise de « {name} » impossible à reprojeter : image ignorée.").format(
                name=layer.name()))
            return None
        inter = lext.intersect(QgsRectangle(*extent))
        if inter.isEmpty() or inter.width() <= 0 or inter.height() <= 0:
            self.warnings.append(tr("« {name} » est hors de l'emprise : image ignorée.").format(
                name=layer.name()))
            return None
        ext = [inter.xMinimum(), inter.yMinimum(), inter.xMaximum(), inter.yMaximum()]
        max_px = self.s.texture_size
        if isinstance(layer, QgsRasterLayer) and layer.width() > 0 and lext.width() > 0:
            native = layer.width() * inter.width() / lext.width()
            native_h = layer.height() * inter.height() / max(lext.height(), 1e-12)
            max_px = min(max_px, max(int(max(native, native_h)), 64))
        size = self._output_size(ext, max_px)
        img = self._render(self._map_settings(ext, [layer], size, QColor(0, 0, 0, 0)))
        fmt = "PNG" if self._has_transparency(img) else "JPG"
        return {"name": layer.name(), "extent": ext, "image": self._encode_image(img, fmt, 90),
                "opacity": self.s.overlay_opacity}

    @staticmethod
    def _has_transparency(img):
        if not img.hasAlphaChannel():
            return False
        w, h = img.width(), img.height()
        steps = 48
        for j in range(steps + 1):
            for i in range(steps + 1):
                x = min(int(i * (w - 1) / steps), w - 1)
                y = min(int(j * (h - 1) / steps), h - 1)
                if QColor(img.pixelColor(x, y)).alpha() < 250:
                    return True
        return False

    # ------------------------------------------------------------------ bâtiments

    def extract_buildings(self, extent, heights, nx, ny):
        s = self.s
        layer = s.buildings_layer
        to_out = self._transform(layer.crs())
        bbox = QgsRectangle(*extent)
        request = QgsFeatureRequest()
        # Emprise non reprojetable : toutes les entités sont lues, puis découpées une à une.
        with contextlib.suppress(Exception):
            request.setFilterRect(to_out.transformBoundingBox(bbox, first_attr(
                (Qgis, "TransformDirection.Reverse"), (QgsCoordinateTransform, "ReverseTransform"))))
        fields = layer.fields()
        field_idx = fields.indexOf(s.height_field) if s.height_field else -1
        attr_names = [f.name() for f in fields][:MAX_ATTRIBUTES]
        polygon_type = polygon_geometry_type()
        out = []
        missing_height = 0
        total = max(layer.featureCount(), 1)
        for n, feat in enumerate(layer.getFeatures(request)):
            if n % 200 == 0:
                self._progress(72 + int(20 * min(n / total, 1)))
            geom = QgsGeometry(feat.geometry())
            if geom.isEmpty():
                continue
            geom.transform(to_out)
            geom = geom.intersection(s.geometry)
            if geom.isEmpty():
                continue
            if geom.type() != polygon_type:
                geom = geom.convertToType(polygon_type, True)
                if geom is None or geom.isEmpty():
                    continue
            value = feat.attribute(field_idx) if field_idx >= 0 else None
            number = _to_float(value)
            attrs = {}
            for name in attr_names:
                v = feat.attribute(name)
                if not is_null(v):
                    attrs[name] = str(v)
            polygons = geom.asMultiPolygon() if geom.isMultipart() else [geom.asPolygon()]
            for poly in polygons:
                if not poly or len(poly[0]) < 4:
                    continue
                rings = [[[round(p.x(), 2), round(p.y(), 2)] for p in ring[:-1]] for ring in poly]
                base_values = [bilinear(heights, nx, ny, extent, x, y) for x, y in rings[0]]
                base_values = [b for b in base_values if b is not None and not math.isnan(b)]
                if not base_values:
                    continue
                base = min(base_values)
                if number is None:
                    missing_height += 1
                    height = s.default_height
                elif s.height_is_top_altitude:
                    height = number - base
                else:
                    height = number
                if not height or height <= 0:
                    continue
                out.append({"rings": rings, "base": round(base, 2), "height": round(height, 2), "attributes": attrs})
                if len(out) >= MAX_BUILDING_PARTS:
                    self.warnings.append(tr("Plus de {max_building_parts} bâtiments : seuls les premiers "
                                            "sont exportés.").format(max_building_parts=MAX_BUILDING_PARTS))
                    return out
        if missing_height:
            self.warnings.append(
                tr("{missing_height} bâtiment(s) sans hauteur renseignée : hauteur par défaut de "
                   "{default_height} m.").format(missing_height=missing_height, default_height=s.default_height))
        return out

    # ------------------------------------------------------------------ couches vecteur

    def extract_vectors(self, layer):
        """Entités d'une couche vecteur découpées par l'emprise, dans le SCR de sortie :
        {name, color, features: [{type, coords, props}]} (format lu par la visionneuse)."""
        s = self.s
        to_out = self._transform(layer.crs())
        request = QgsFeatureRequest()
        # Emprise non reprojetable : toutes les entités sont lues, puis découpées une à une.
        with contextlib.suppress(Exception):
            request.setFilterRect(to_out.transformBoundingBox(s.geometry.boundingBox(), first_attr(
                (Qgis, "TransformDirection.Reverse"), (QgsCoordinateTransform, "ReverseTransform"))))
        names = [f.name() for f in layer.fields()][:MAX_VECTOR_ATTRIBUTES]
        features = []
        skipped = 0
        for feat in layer.getFeatures(request):
            geom = QgsGeometry(feat.geometry())
            if geom.isEmpty():
                continue
            try:
                geom.transform(to_out)
            except Exception:  # noqa: BLE001
                skipped += 1
                continue
            geom = geom.intersection(s.geometry)
            if geom.isEmpty():
                continue
            props = {}
            for name in names:
                v = feat.attribute(name)
                if is_null(v):
                    continue
                if isinstance(v, bool):
                    props[name] = v
                elif isinstance(v, (int, float)) and math.isfinite(float(v)):
                    props[name] = v
                else:
                    props[name] = str(v)
            try:
                gj = json.loads(geom.asJson(2))
            except Exception:  # noqa: BLE001
                skipped += 1
                continue
            for kind, coords in geojson_parts(gj):
                features.append({"type": kind, "coords": coords, "props": props})
            if len(features) >= MAX_VECTOR_FEATURES:
                self.warnings.append(tr("Couche « {name} » : seules les {max_vector_features} premières "
                                        "entités sont intégrées.").format(
                    name=layer.name(), max_vector_features=MAX_VECTOR_FEATURES))
                break
        if skipped:
            self.warnings.append(tr("Couche « {name} » : {skipped} entité(s) illisible(s) ignorée(s).").format(
                name=layer.name(), skipped=skipped))
        return {"name": layer.name(), "color": layer_color(layer), "features": features}


def geojson_parts(g):
    """Éclate une géométrie GeoJSON en parties simples (Point, LineString, Polygon) en 2D.
    Les anneaux des polygones sont renvoyés sans le point de fermeture."""
    t = g.get("type") if isinstance(g, dict) else None
    c = g.get("coordinates") if t else None

    def xy(p):
        return [round(float(p[0]), 2), round(float(p[1]), 2)]

    def ring(r):
        pts = [xy(p) for p in r]
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts = pts[:-1]
        return pts

    if t == "Point" and c:
        yield "Point", xy(c)
    elif t == "MultiPoint":
        for p in c or []:
            yield "Point", xy(p)
    elif t == "LineString" and c and len(c) >= 2:
        yield "LineString", [xy(p) for p in c]
    elif t == "MultiLineString":
        for line in c or []:
            if len(line) >= 2:
                yield "LineString", [xy(p) for p in line]
    elif t == "Polygon" and c:
        rings = [ring(r) for r in c if len(r) >= 4]
        if rings:
            yield "Polygon", rings
    elif t == "MultiPolygon":
        for poly in c or []:
            rings = [ring(r) for r in poly if len(r) >= 4]
            if rings:
                yield "Polygon", rings
    elif t == "GeometryCollection":
        for sub in g.get("geometries") or []:
            yield from geojson_parts(sub)


def layer_color(layer):
    """Couleur principale du style de la couche (symbole unique), ou None."""
    # Style sans symbole exploitable : la visionneuse choisit la couleur.
    with contextlib.suppress(Exception):
        renderer = layer.renderer()
        symbol = renderer.symbol() if hasattr(renderer, "symbol") else None
        if symbol is None:
            symbols = renderer.symbols(QgsRenderContext())
            symbol = symbols[0] if symbols else None
        if symbol is not None:
            return symbol.color().name()
    return None


def _to_float(value):
    if is_null(value):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(float(value)) else None
    try:
        v = float(str(value).strip().replace(",", "."))
    except ValueError:
        return None
    return v if math.isfinite(v) else None
