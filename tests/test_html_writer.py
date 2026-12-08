import base64
import importlib.util
import json
import math
import os
import re
import struct

import pytest

# Import direct du module, sans passer par le paquet (qui n'a pas besoin de QGIS ici).
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("html_writer", os.path.join(ROOT, "maquette3d", "html_writer.py"))
hw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hw)


def test_grid_shape_square_cells():
    assert hw.grid_shape(1000, 500, 100) == (101, 51)
    assert hw.grid_shape(500, 1000, 100) == (51, 101)
    nx, ny = hw.grid_shape(10, 10, 1)
    assert (nx, ny) == (2, 2)
    with pytest.raises(ValueError):
        hw.grid_shape(0, 10, 10)


def test_encode_float32_roundtrip_with_nan():
    data = base64.b64decode(hw.encode_float32([1.5, None, -3.25]))
    values = struct.unpack("<3f", data)
    assert values[0] == 1.5 and math.isnan(values[1]) and values[2] == -3.25


def test_encode_mask():
    assert base64.b64decode(hw.encode_mask([True, False, True])) == b"\x01\x00\x01"


def test_bilinear():
    # Grille 2 × 2, ligne 0 = nord (y = 10)
    heights = [10.0, 20.0, 0.0, 10.0]
    ext = (0, 0, 10, 10)
    assert hw.bilinear(heights, 2, 2, ext, 0, 10) == pytest.approx(10)
    assert hw.bilinear(heights, 2, 2, ext, 10, 0) == pytest.approx(10)
    assert hw.bilinear(heights, 2, 2, ext, 5, 5) == pytest.approx(10)
    assert hw.bilinear(heights, 2, 2, ext, 10, 10) == pytest.approx(20)
    assert hw.bilinear(heights, 2, 2, ext, 11, 5) is None
    # Nœud sans valeur ignoré
    assert hw.bilinear([float("nan"), 20.0, 0.0, 10.0], 2, 2, ext, 10, 10) == pytest.approx(20)


def test_build_html_escapes_and_substitutes_once(tmp_path):
    (tmp_path / "template.html").write_text(
        "<title>{{TITLE}}</title><script type=application/json>{{SCENE_JSON}}</script><script>{{VIEWER_JS}}</script>",
        encoding="utf-8")
    (tmp_path / "viewer.js").write_text("console.log('ok')", encoding="utf-8")
    scene = {"title": "A & B </script> {{VIEWER_JS}}", "v": [1, 2]}
    page = hw.build_html(scene, viewer_dir=str(tmp_path))
    assert "<title>A &amp; B &lt;/script&gt; {{VIEWER_JS}}</title>" in page
    payload = re.search(r"<script type=application/json>(.*?)</script>", page, re.S).group(1)
    assert "</script" not in payload
    assert json.loads(payload) == scene
    assert page.count("console.log('ok')") == 1


def test_build_html_rejects_nan(tmp_path):
    (tmp_path / "template.html").write_text("{{SCENE_JSON}}", encoding="utf-8")
    (tmp_path / "viewer.js").write_text("", encoding="utf-8")
    with pytest.raises(ValueError):
        hw.build_html({"x": float("nan")}, viewer_dir=str(tmp_path))


def test_bundled_viewer_is_present_and_safe():
    template, viewer_js = hw.read_viewer_files()
    for key in ("{{TITLE}}", "{{SCENE_JSON}}", "{{VIEWER_JS}}", 'id="m3d-annotations"'):
        assert key in template
    assert "</script" not in viewer_js.lower()
    assert len(viewer_js) > 100000  # three.js embarqué
