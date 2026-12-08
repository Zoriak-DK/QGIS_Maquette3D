"""Téléchargement des données en ligne : services simulés (et un essai réel facultatif)."""

import json
import os
import struct
from urllib.parse import parse_qs, urlparse

import pytest

pytest.importorskip("qgis.core")
gdal = pytest.importorskip("osgeo.gdal")
gdal.UseExceptions()

from qgis.core import (  # noqa: E402
    QgsApplication,
    QgsCoordinateReferenceSystem,
    QgsGeometry,
    QgsProject,
    QgsRectangle,
)



def _l93():
    # Créé après l'initialisation de QGIS (pas à l'import du module).
    return QgsCoordinateReferenceSystem("EPSG:2154")


@pytest.fixture(scope="module")
def qgs():
    app = QgsApplication([], False)
    app.initQgis()
    yield app


def _terrarium_png(elev):
    from qgis.PyQt.QtCore import QBuffer, QByteArray, QIODevice
    from qgis.PyQt.QtGui import QColor, QImage
    from maquette3d.compat import first_attr
    img = QImage(256, 256, first_attr((QImage, "Format.Format_RGB32"), (QImage, "Format_RGB32")))
    v = elev + 32768
    img.fill(QColor(int(v // 256), int(v % 256), int((v - int(v)) * 256)))
    data = QByteArray()
    buf = QBuffer(data)
    buf.open(first_attr((QIODevice, "OpenModeFlag.WriteOnly"), (QIODevice, "WriteOnly")))
    img.save(buf, "PNG")
    return bytes(data)


def _geotiff_bytes(tmp_path, w, h, value):
    p = str(tmp_path / "wms.tif")
    ds = gdal.GetDriverByName("GTiff").Create(p, w, h, 1, gdal.GDT_Float32)
    ds.GetRasterBand(1).WriteRaster(0, 0, w, h, struct.pack(f"<{w * h}f", *([value] * (w * h))))
    ds = None
    return open(p, "rb").read()


def test_helpers():
    from maquette3d.online_sources import (decode_terrarium, in_ign_coverage, lonlat_to_tile,
                                           overpass_to_geojson, parse_height, terrarium_zoom)
    assert decode_terrarium([(128, 0, 0), (128, 100, 128)]) == [0.0, 100.5]
    assert in_ign_coverage(2.35, 48.85) and in_ign_coverage(55.5, -21.1) and not in_ign_coverage(13.4, 52.5)
    x, y = lonlat_to_tile(0, 0, 1)
    assert (x, y) == (1.0, 1.0)
    assert parse_height({"height": "12,5 m"}) == 12.5
    assert parse_height({"building:levels": "3"}) == 9.0
    assert parse_height({"height": "30 ft"}) == pytest.approx(9.144)
    assert parse_height({"building": "yes"}) is None
    z = terrarium_zoom(2.30, 48.84, 2.32, 48.86, 10)
    assert 12 <= z <= 15
    fc = overpass_to_geojson({"elements": [
        {"type": "way", "id": 1, "tags": {"building": "yes", "height": "10"},
         "geometry": [{"lon": 0, "lat": 0}, {"lon": 1, "lat": 0}, {"lon": 1, "lat": 1}, {"lon": 0, "lat": 0}]},
        {"type": "way", "id": 2, "tags": {"building": "yes"}, "geometry": [{"lon": 0, "lat": 0}, {"lon": 1, "lat": 0}]},
    ]})
    assert len(fc["features"]) == 1 and fc["features"][0]["properties"]["hauteur"] == 10.0


def test_ign_download_with_simulated_services(qgs, tmp_path):
    from maquette3d.exporter import Exporter, ExportSettings
    from maquette3d.online_sources import OnlineFetcher, OnlineOptions

    calls = []
    building = {"type": "Feature", "properties": {"hauteur": 15.0, "nature": "Indifférenciée"},
                "geometry": {"type": "Polygon", "coordinates": [[[652000, 6862000], [652020, 6862000],
                                                                 [652020, 6862030], [652000, 6862000]]]}}

    def http_get(url, data=None):
        calls.append(url)
        q = {k.upper(): v[0] for k, v in parse_qs(urlparse(url).query).items()}
        if q.get("REQUEST") == "GetMap":
            return _geotiff_bytes(tmp_path, int(q["WIDTH"]), int(q["HEIGHT"]), 321.0)
        if q.get("REQUEST") == "GetFeature":
            assert q["TYPENAMES"] == "BDTOPO_V3:batiment"
            return json.dumps({"type": "FeatureCollection", "features": [building]}).encode()
        raise AssertionError(url)

    geom = QgsGeometry.fromRect(QgsRectangle(651900, 6861900, 652300, 6862200))  # Paris, Lambert-93
    f = OnlineFetcher(geom, _l93(), OnlineOptions(provider="auto", basemap="none"), QgsProject.instance(),
                      http_get=http_get, folder=str(tmp_path))
    res = f.run(target_cell=2.0)
    assert res.provider == "ign"
    assert res.dem_layer.isValid() and res.buildings_layer.featureCount() == 1
    assert res.warnings == []
    kinds = {x["kind"]: x for x in res.sources}
    assert "RGE ALTI" in kinds["relief"]["name"] and kinds["relief"]["licence"] == "Licence Ouverte Etalab 2.0"
    assert "BD TOPO" in kinds["batiments"]["name"] and "1 bâtiment" in kinds["batiments"]["details"]
    scene = Exporter(ExportSettings(geometry=geom, crs=_l93(), dem_layer=res.dem_layer, max_cells=50,
                                    buildings_layer=res.buildings_layer, height_field="hauteur", sources=res.sources),
                     QgsProject.instance()).run()
    assert scene["terrain"]["zmin"] == pytest.approx(321.0)
    assert scene["buildings"][0]["height"] == 15.0
    assert scene["buildings"][0]["base"] == pytest.approx(321.0)
    assert [x["kind"] for x in scene["sources"]] == ["relief", "batiments"]
    assert "1 exporté" in scene["sources"][1]["details"]


def test_ign_error_falls_back_to_terrarium(qgs, tmp_path):
    from maquette3d.online_sources import OnlineFetcher, OnlineOptions

    def http_get(url, data=None):
        if "data.geopf.fr" in url:
            return b'<?xml version="1.0"?><ServiceExceptionReport><ServiceException>Layer inconnu</ServiceException></ServiceExceptionReport>'
        if "terrarium" in url:
            return _terrarium_png(150.0)
        raise AssertionError(url)

    geom = QgsGeometry.fromRect(QgsRectangle(651900, 6861900, 652300, 6862200))
    res = OnlineFetcher(geom, _l93(), OnlineOptions(provider="ign", buildings=False, basemap="none"),
                        QgsProject.instance(), http_get=http_get, folder=str(tmp_path)).run(2.0)
    assert "Layer inconnu" in res.warnings[0]
    assert "Terrain Tiles" in res.sources[0]["name"] and "zoom" in res.sources[0]["details"]
    assert res.dem_layer.isValid() and "Terrarium" in res.dem_layer.name()


def test_world_osm_buildings_simulated(qgs, tmp_path):
    from maquette3d.online_sources import OnlineFetcher, OnlineOptions

    def http_get(url, data=None):
        if "terrarium" in url:
            return _terrarium_png(34.0)
        if "overpass" in url:
            assert b"building" in data
            return json.dumps({"elements": [{"type": "way", "id": 7, "tags": {"building": "yes", "building:levels": "4"},
                                             "geometry": [{"lon": 13.4000, "lat": 52.5000}, {"lon": 13.4002, "lat": 52.5000},
                                                          {"lon": 13.4002, "lat": 52.5002}, {"lon": 13.4000, "lat": 52.5000}]}]}).encode()
        raise AssertionError(url)

    crs = QgsCoordinateReferenceSystem("EPSG:25833")  # Berlin
    geom = QgsGeometry.fromRect(QgsRectangle(391600, 5819800, 392000, 5820200))
    res = OnlineFetcher(geom, crs, OnlineOptions(basemap="none"), QgsProject.instance(),
                        http_get=http_get, folder=str(tmp_path)).run(4.0)
    assert res.provider == "world"
    assert res.buildings_layer.featureCount() == 1
    feat = next(res.buildings_layer.getFeatures())
    assert feat["hauteur"] == 12.0


@pytest.mark.skipif(os.environ.get("MAQUETTE3D_ONLINE_TESTS") != "1", reason="essai réseau réel facultatif")
def test_real_terrarium_download(qgs, tmp_path):
    from maquette3d.online_sources import OnlineFetcher, OnlineOptions
    geom = QgsGeometry.fromRect(QgsRectangle(940000, 6535000, 942000, 6537000))  # Mont Ventoux environ
    res = OnlineFetcher(geom, _l93(), OnlineOptions(provider="world", buildings=False, basemap="none"),
                        QgsProject.instance(), folder=str(tmp_path)).run(10.0)
    assert res.dem_layer.isValid()
