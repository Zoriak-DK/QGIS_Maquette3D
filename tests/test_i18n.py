"""Traduction de l'interface : fichiers à jour, choix de la langue."""
import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import i18n_update  # noqa: E402
from maquette3d import i18n  # noqa: E402

TS = i18n_update.ts_path("en")


@pytest.fixture
def english(qgs):
    i18n.install("en_US")
    yield
    i18n.uninstall()


def test_every_text_is_translated():
    strings, translations = i18n_update.extract(), i18n_update.read_ts(TS)
    missing, fields = i18n_update.problems(strings, translations)
    assert not missing, f"Textes sans traduction (lancer scripts/i18n_update.py) : {missing[:5]}"
    assert not fields, f"Valeurs insérées différentes : {fields[:5]}"
    assert not set(translations) - set(strings), "Textes obsolètes (lancer scripts/i18n_update.py)"


def test_compiled_file_is_up_to_date(english):
    for text, translation in i18n_update.read_ts(TS).items():
        assert i18n.tr(text) == translation, "Recompiler le fichier .qm avec scripts/i18n_update.py"


@pytest.mark.parametrize("locale,expected", [
    ("fr_FR", None), ("fr", None), ("en_US", "en"), ("en", "en"), ("de_DE", "en"), ("C", "en"), ("", "en"),
])
def test_language_follows_qgis(locale, expected):
    path = i18n.translation_file(locale)
    assert path is None if expected is None else path.endswith(f"_{expected}.qm")


def test_window_and_page_in_english(english, monkeypatch, tmp_path):
    from qgis.core import QgsCoordinateReferenceSystem, QgsGeometry, QgsProject, QgsRectangle
    from qgis.gui import QgsMapCanvas

    import maquette3d
    from maquette3d.export_dialog import ExportDialog
    from maquette3d.exporter import Exporter, ExportSettings
    from maquette3d.html_writer import write_html
    from maquette3d.online_sources import ATTR_OSM, OnlineFetcher

    class Iface:
        canvas = QgsMapCanvas()

        def mainWindow(self):
            return None

        def mapCanvas(self):
            return self.canvas

    crs = QgsCoordinateReferenceSystem("EPSG:2154")
    QgsProject.instance().setCrs(crs)
    monkeypatch.setattr(i18n, "qgis_locale", lambda: "en_US")
    maquette3d.classFactory(Iface())        # charge la traduction, comme au démarrage de QGIS
    dialog = ExportDialog(Iface())
    assert dialog.windowTitle() == "3D model — HTML export" and dialog.btn_export.text() == "Export"
    geometry = QgsGeometry.fromRect(QgsRectangle(650000, 6860000, 650100, 6860100))
    dialog._set_geometry(geometry)
    assert dialog.lbl_extent.text().startswith("Rectangle, 100.0 × 100.0 m")

    scene = Exporter(ExportSettings(
        geometry=geometry, crs=crs, attributions=[ATTR_OSM],
        sources=[OnlineFetcher.basemap_source("world", "plan", ATTR_OSM)],
    ), QgsProject.instance()).run()
    assert scene["lang"] == "en" and scene["title"] == "3D model"
    assert scene["terrain"]["source"] == "Flat terrain"
    assert scene["attributions"] == ["© OpenStreetMap contributors (ODbL)"]
    source = scene["sources"][0]
    assert source["producer"] == "OpenStreetMap contributors" and source["date"][4] == "-"
    path = tmp_path / "model.html"
    write_html(str(path), scene)
    assert '<html lang="en">' in path.read_text(encoding="utf-8")


def test_page_language_is_french_by_default():
    from maquette3d.html_writer import build_html
    assert '<html lang="fr">' in build_html({"title": "Essai"})
