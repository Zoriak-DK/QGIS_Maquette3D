"""Tests d'intégration avec le vrai QGIS (ignorés si python3-qgis n'est pas installé)."""

import base64
import json
import math
import re
import struct

import pytest

qgis_core = pytest.importorskip("qgis.core")
gdal = pytest.importorskip("osgeo.gdal")
gdal.UseExceptions()

from qgis.core import (  # noqa: E402
    QgsApplication,
    QgsCoordinateReferenceSystem,
    QgsFeature,
    QgsGeometry,
    QgsPointXY,
    QgsProject,
    QgsRasterLayer,
    QgsRectangle,
    QgsVectorLayer,
)

X0, Y0, PIX, SIZE = 650000.0, 6860000.0, 5.0, 200  # MNT de 1 km en Lambert-93


@pytest.fixture(scope="module")
def qgs():
    app = QgsApplication([], False)
    app.initQgis()
    yield app
    QgsProject.instance().clear()


@pytest.fixture(scope="module")
def dem_path(tmp_path_factory):
    path = str(tmp_path_factory.mktemp("dem") / "mnt.tif")
    ds = gdal.GetDriverByName("GTiff").Create(path, SIZE, SIZE, 1, gdal.GDT_Float32)
    ds.SetGeoTransform((X0, PIX, 0, Y0 + SIZE * PIX, 0, -PIX))
    srs = QgsCoordinateReferenceSystem("EPSG:2154")
    ds.SetProjection(srs.toWkt())
    band = ds.GetRasterBand(1)
    band.SetNoDataValue(-9999)
    rows = []
    for r in range(SIZE):
        y = Y0 + (SIZE - r - 0.5) * PIX
        row = []
        for c in range(SIZE):
            x = X0 + (c + 0.5) * PIX
            # Plan incliné : z = 100 + 0.1 * (x - X0)
            row.append(100.0 + 0.1 * (x - X0))
        rows.append(struct.pack(f"<{SIZE}f", *row))
    band.WriteRaster(0, 0, SIZE, SIZE, b"".join(rows))
    ds = None
    return path


def _buildings():
    layer = QgsVectorLayer("Polygon?crs=EPSG:2154&field=nom:string&field=hauteur:double", "bati", "memory")
    feats = []
    for i, (x, h) in enumerate([(650200, 12.0), (650600, None)]):
        f = QgsFeature(layer.fields())
        f.setGeometry(QgsGeometry.fromRect(QgsRectangle(x, 6860400, x + 20, 6860430)))
        f.setAttributes([f"B{i}", h])
        feats.append(f)
    layer.dataProvider().addFeatures(feats)
    return layer


def _settings(dem, **kw):
    from maquette3d.exporter import ExportSettings
    base = dict(
        geometry=QgsGeometry.fromRect(QgsRectangle(650100, 6860100, 650900, 6860700)),
        crs=QgsCoordinateReferenceSystem("EPSG:2154"),
        title="Test",
        dem_layer=dem,
        max_cells=80,
        drape_layers=[dem],
        texture_size=256,
    )
    base.update(kw)
    return ExportSettings(**base)


def _heights(scene):
    t = scene["terrain"]
    raw = base64.b64decode(t["heights"])
    return struct.unpack(f"<{t['nx'] * t['ny']}f", raw)


def test_export_rectangle_with_buildings_and_overlay(qgs, dem_path, tmp_path):
    from maquette3d.exporter import Exporter
    from maquette3d.html_writer import write_html

    dem = QgsRasterLayer(dem_path, "mnt")
    assert dem.isValid()
    bati = _buildings()
    QgsProject.instance().addMapLayers([dem, bati])
    s = _settings(dem, buildings_layer=bati, height_field="hauteur", default_height=6.0, overlay_layers=[dem])
    exp = Exporter(s, QgsProject.instance())
    scene = exp.run()

    t = scene["terrain"]
    assert (t["nx"], t["ny"]) == (81, 61)
    assert "mask" not in t
    h = _heights(scene)
    # Nœud nord-ouest (x = 650100) et sud-est (x = 650900) du plan incliné.
    assert h[0] == pytest.approx(110.0, abs=0.6)
    assert h[-1] == pytest.approx(190.0, abs=0.6)
    assert scene["texture"]["image"].startswith("data:image/jpeg;base64,")
    assert scene["texture"]["width"] == 256

    b = scene["buildings"]
    assert len(b) == 2
    assert b[0]["height"] == 12.0 and b[0]["attributes"]["nom"] == "B0"
    assert b[0]["base"] == pytest.approx(120.0, abs=0.6)
    assert b[1]["height"] == 6.0  # hauteur par défaut
    assert any("hauteur par défaut" in w for w in exp.warnings)

    kinds = [x["kind"] for x in scene["sources"]]
    assert kinds == ["relief", "batiments", "fond", "image"]
    assert scene["sources"][0]["name"].startswith("mnt (mnt.tif, EPSG:2154)")
    assert "/" not in scene["sources"][0]["name"]  # jamais le chemin complet
    assert len(scene["overlays"]) == 1
    assert scene["overlays"][0]["extent"] == pytest.approx([650100, 6860100, 650900, 6860700])

    # Grille WGS84 : le coin nord-ouest correspond à la conversion exacte par QGIS.
    from qgis.core import QgsCoordinateTransform, QgsPointXY
    geo = scene["geo"]
    assert geo["nx"] == 33 and len(geo["lon"]) == 33 * 33
    xf = QgsCoordinateTransform(QgsCoordinateReferenceSystem("EPSG:2154"), QgsCoordinateReferenceSystem("EPSG:4326"),
                                QgsProject.instance())
    nw = xf.transform(QgsPointXY(650100, 6860700))
    assert geo["lon"][0] == pytest.approx(nw.x(), abs=1e-8)
    assert geo["lat"][0] == pytest.approx(nw.y(), abs=1e-8)
    assert 2.0 < geo["lon"][0] < 2.5 and 48.5 < geo["lat"][0] < 49.0

    out = tmp_path / "maquette.html"
    write_html(str(out), scene)
    page = out.read_text(encoding="utf-8")
    payload = re.search(r'<script type="application/json" id="m3d-scene">(.*?)</script>', page, re.S).group(1)
    assert json.loads(payload)["crs"]["authid"] == "EPSG:2154"


def test_export_polygon_mask_and_reprojected_dem(qgs, dem_path):
    from maquette3d.exporter import Exporter

    dem = QgsRasterLayer(dem_path, "mnt")
    # Emprise triangulaire, SCR de sortie différent du MNT (UTM 31N) : reprojection à la volée.
    crs = QgsCoordinateReferenceSystem("EPSG:32631")
    from qgis.core import QgsCoordinateTransform
    xf = QgsCoordinateTransform(QgsCoordinateReferenceSystem("EPSG:2154"), crs, QgsProject.instance())
    tri = QgsGeometry.fromPolygonXY([[QgsPointXY(650200, 6860200), QgsPointXY(650800, 6860200),
                                      QgsPointXY(650500, 6860700)]])
    tri.transform(xf)
    scene = Exporter(_settings(dem, geometry=tri, crs=crs, drape_layers=[]), QgsProject.instance()).run()
    t = scene["terrain"]
    mask = base64.b64decode(t["mask"])
    inside = sum(mask)
    assert 0.35 < inside / len(mask) < 0.75
    h = [v for v in _heights(scene) if not math.isnan(v)]
    assert 115 < min(h) and max(h) < 185
    assert scene["texture"] is None


def test_flat_terrain_and_geographic_crs_rejected(qgs):
    from maquette3d.exporter import Exporter
    s = _settings(None, drape_layers=[], flat_altitude=42.0)
    scene = Exporter(s, QgsProject.instance()).run()
    assert set(_heights(scene)) == {42.0}
    assert scene["terrain"]["source"] == "Terrain plat"
    s = _settings(None, drape_layers=[], crs=QgsCoordinateReferenceSystem("EPSG:4326"))
    with pytest.raises(ValueError, match="géographique"):
        Exporter(s, QgsProject.instance()).run()


def test_dialog_and_map_tools_smoke(qgs, dem_path):
    """La fenêtre se construit et les outils de saisie renvoient une emprise."""
    from qgis.gui import QgsMapCanvas, QgsMessageBar
    from qgis.PyQt.QtWidgets import QMainWindow

    from maquette3d.export_dialog import ExportDialog
    from maquette3d.map_tools import PolygonTool, RectangleTool

    QgsProject.instance().setCrs(QgsCoordinateReferenceSystem("EPSG:2154"))
    dem = QgsRasterLayer(dem_path, "mnt")
    QgsProject.instance().addMapLayer(dem)
    win = QMainWindow()
    canvas = QgsMapCanvas(win)
    canvas.setDestinationCrs(QgsCoordinateReferenceSystem("EPSG:2154"))
    canvas.setLayers([dem])
    canvas.setExtent(dem.extent())
    bar = QgsMessageBar(win)

    class Iface:
        def mainWindow(self):
            return win

        def mapCanvas(self):
            return canvas

        def messageBar(self):
            return bar

        def activeLayer(self):
            return None

    dlg = ExportDialog(Iface())
    dlg.show()
    assert dlg.lst_overlays.count() >= 1
    dlg._use_view()
    assert dlg.geometry is not None and "Rectangle" in dlg.lbl_extent.text()
    dlg._start_capture(RectangleTool)
    assert isinstance(canvas.mapTool(), RectangleTool)
    tool = canvas.mapTool()
    tool.captured.emit(QgsGeometry.fromPolygonXY([[QgsPointXY(650100, 6860100), QgsPointXY(650500, 6860100),
                                                   QgsPointXY(650300, 6860500)]]))
    assert "Polygone" in dlg.lbl_extent.text()
    assert dlg.isVisible()
    dlg.rb_local.setChecked(True)
    assert dlg.cmb_dem.isEnabled() and not dlg.online_box.isEnabled()
    settings = dlg._settings()
    assert settings.drape_layers == [dem]
    dlg.rb_online.setChecked(True)
    assert not dlg.cmb_dem.isEnabled() and dlg.online_box.isEnabled()
    assert settings.crs.authid() == "EPSG:2154"
    assert settings.vector_layers == []  # aucune couche vecteur cochée par défaut
    PolygonTool(canvas)
    dlg.close()


def test_vector_layers_clipped_and_reprojected(qgs, dem_path):
    """Les couches vecteur sont découpées par l'emprise, reprojetées et gardent leurs attributs."""
    from maquette3d.exporter import Exporter, geojson_parts

    pts = QgsVectorLayer("Point?crs=EPSG:4326&field=nom:string&field=n:integer", "points", "memory")
    xf = __import__("qgis.core", fromlist=["QgsCoordinateTransform"]).QgsCoordinateTransform(
        QgsCoordinateReferenceSystem("EPSG:2154"), QgsCoordinateReferenceSystem("EPSG:4326"), QgsProject.instance())
    feats = []
    for nom, x, y in [("dedans", 650300, 6860300), ("dehors", 651500, 6860300)]:
        f = QgsFeature(pts.fields())
        f.setGeometry(QgsGeometry.fromPointXY(xf.transform(QgsPointXY(x, y))))
        f.setAttributes([nom, 3])
        feats.append(f)
    pts.dataProvider().addFeatures(feats)

    lines = QgsVectorLayer("LineString?crs=EPSG:2154&field=route:string", "routes", "memory")
    f = QgsFeature(lines.fields())
    f.setGeometry(QgsGeometry.fromPolylineXY([QgsPointXY(650000, 6860400), QgsPointXY(651000, 6860400)]))
    f.setAttributes(["D1"])
    lines.dataProvider().addFeatures([f])

    polys = QgsVectorLayer("MultiPolygon?crs=EPSG:2154&field=h:double", "projet", "memory")
    f = QgsFeature(polys.fields())
    f.setGeometry(QgsGeometry.fromWkt(
        "MultiPolygon(((650400 6860400, 650450 6860400, 650450 6860450, 650400 6860450, 650400 6860400)),"
        "((650600 6860400, 650650 6860400, 650650 6860450, 650600 6860400)))"))
    f.setAttributes([15.5])
    polys.dataProvider().addFeatures([f])

    scene = Exporter(_settings(None, drape_layers=[], vector_layers=[pts, lines, polys]), QgsProject.instance()).run()
    vecs = {v["name"]: v for v in scene["vectors"]}
    assert len(vecs["points"]["features"]) == 1
    p = vecs["points"]["features"][0]
    assert p["type"] == "Point" and p["props"] == {"nom": "dedans", "n": 3}
    assert abs(p["coords"][0] - 650300) < 0.05 and abs(p["coords"][1] - 6860300) < 0.05
    line = vecs["routes"]["features"][0]["coords"]
    assert min(c[0] for c in line) >= 650100 - 0.01 and max(c[0] for c in line) <= 650900 + 0.01
    poly = vecs["projet"]["features"]
    assert [x["type"] for x in poly] == ["Polygon", "Polygon"] and poly[0]["props"] == {"h": 15.5}
    assert poly[0]["coords"][0][0] != poly[0]["coords"][0][-1]  # anneau sans point de fermeture
    assert vecs["projet"]["color"].startswith("#")
    assert any(s["kind"] == "vecteur" for s in scene["sources"])
    assert list(geojson_parts({"type": "GeometryCollection", "geometries": [
        {"type": "Point", "coordinates": [1, 2]}, {"type": "LineString", "coordinates": [[0, 0]]}]})) == [("Point", [1, 2])]
