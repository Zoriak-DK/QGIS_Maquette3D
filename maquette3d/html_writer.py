"""Assemblage de la page HTML autonome (sans dépendance à QGIS).

La page contient le modèle ``viewer/template.html``, la visionneuse
``viewer/viewer.js`` (three.js compris) et les données de la maquette en JSON.
"""

import base64
import html
import json
import math
import os
import re
import sys
from array import array

from .i18n import tr

VIEWER_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "viewer")
_PLACEHOLDER = re.compile(r"\{\{(LANG|TITLE|SCENE_JSON|VIEWER_JS)\}\}")


def grid_shape(width, height, max_cells):
    """Nombre de nœuds (nx, ny) d'une grille couvrant width × height avec au plus
    ``max_cells`` mailles sur le plus grand côté, et des mailles quasi carrées."""
    if width <= 0 or height <= 0:
        raise ValueError(tr("L'emprise doit avoir une largeur et une hauteur non nulles."))
    max_cells = max(int(max_cells), 1)
    cell = max(width, height) / max_cells
    nx = max(int(round(width / cell)), 1) + 1
    ny = max(int(round(height / cell)), 1) + 1
    return nx, ny


def encode_float32(values):
    """Encode une suite de flottants en base64 (Float32 little-endian, NaN = sans valeur)."""
    arr = array("f", (float("nan") if v is None else float(v) for v in values))
    if sys.byteorder != "little":
        arr.byteswap()
    return base64.b64encode(arr.tobytes()).decode("ascii")


def encode_mask(flags):
    """Encode une suite de booléens en base64 (un octet par nœud)."""
    return base64.b64encode(bytes(1 if f else 0 for f in flags)).decode("ascii")


def bilinear(heights, nx, ny, extent, x, y):
    """Altitude interpolée au point (x, y) d'une grille (ligne 0 = nord), ou None.

    Les nœuds sans valeur (None ou NaN) sont ignorés ; si aucun des quatre nœuds
    voisins n'a de valeur, renvoie None.
    """
    xmin, ymin, xmax, ymax = extent
    if nx < 2 or ny < 2:
        return None
    dx = (xmax - xmin) / (nx - 1)
    dy = (ymax - ymin) / (ny - 1)
    fc = (x - xmin) / dx
    fr = (ymax - y) / dy
    if fc < -1e-9 or fr < -1e-9 or fc > nx - 1 + 1e-9 or fr > ny - 1 + 1e-9:
        return None
    c0 = min(max(int(math.floor(fc)), 0), nx - 2)
    r0 = min(max(int(math.floor(fr)), 0), ny - 2)
    u = min(max(fc - c0, 0.0), 1.0)
    v = min(max(fr - r0, 0.0), 1.0)
    total = 0.0
    weight = 0.0
    for r, c, w in ((r0, c0, (1 - u) * (1 - v)), (r0, c0 + 1, u * (1 - v)),
                    (r0 + 1, c0, (1 - u) * v), (r0 + 1, c0 + 1, u * v)):
        z = heights[r * nx + c]
        if z is None or (isinstance(z, float) and math.isnan(z)):
            continue
        total += z * w
        weight += w
    if weight <= 1e-12:
        # Poids nuls (point exactement sur un nœud sans valeur voisin) : moyenne simple.
        vals = [heights[r * nx + c] for r in (r0, r0 + 1) for c in (c0, c0 + 1)]
        vals = [z for z in vals if z is not None and not (isinstance(z, float) and math.isnan(z))]
        return sum(vals) / len(vals) if vals else None
    return total / weight


def scene_to_json(scene):
    """JSON de la scène, sûr à placer dans une balise <script>."""
    text = json.dumps(scene, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    # « < » n'apparaît que dans des chaînes JSON : son échappement garde un JSON valide
    # et empêche toute fermeture prématurée de la balise <script>.
    return text.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def read_viewer_files(viewer_dir=VIEWER_DIR):
    with open(os.path.join(viewer_dir, "template.html"), encoding="utf-8") as f:
        template = f.read()
    with open(os.path.join(viewer_dir, "viewer.js"), encoding="utf-8") as f:
        viewer_js = f.read()
    return template, viewer_js


def build_html(scene, title=None, viewer_dir=VIEWER_DIR):
    """Renvoie la page HTML complète de la maquette."""
    template, viewer_js = read_viewer_files(viewer_dir)
    if re.search(r"</script", viewer_js, re.IGNORECASE):
        raise ValueError("viewer.js ne doit pas contenir « </script ».")
    values = {
        "LANG": "en" if scene.get("lang") == "en" else "fr",
        "TITLE": html.escape(title or scene.get("title") or tr("Maquette 3D")),
        "SCENE_JSON": scene_to_json(scene),
        "VIEWER_JS": viewer_js,
    }
    # Substitution en une seule passe : le contenu inséré n'est jamais réinterprété.
    return _PLACEHOLDER.sub(lambda m: values[m.group(1)], template)


def write_html(path, scene, title=None, viewer_dir=VIEWER_DIR):
    page = build_html(scene, title, viewer_dir)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(page)
    return len(page.encode("utf-8"))
