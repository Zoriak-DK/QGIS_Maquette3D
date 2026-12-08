"""Configuration de pytest.

Les tests de ``test_html_writer.py`` n'ont besoin que de Python. Ceux de
``test_exporter_qgis.py`` utilisent le vrai QGIS (paquet python3-qgis) et sont
ignorés s'il n'est pas installé.
"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
