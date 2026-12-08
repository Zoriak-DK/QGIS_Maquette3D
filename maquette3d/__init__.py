"""Maquette 3D : export d'une zone du projet QGIS en maquette 3D dans une page HTML autonome."""


def classFactory(iface):  # noqa: N802 - nom imposé par QGIS
    from .plugin import Maquette3DPlugin
    return Maquette3DPlugin(iface)
