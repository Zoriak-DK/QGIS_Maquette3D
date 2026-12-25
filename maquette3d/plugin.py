"""Point d'entrée du plugin : action de menu et de barre d'outils."""

import os

from qgis.PyQt.QtGui import QIcon
from qgis.PyQt.QtWidgets import QAction

from . import i18n
from .i18n import N_, tr

MENU = N_("&Maquette 3D")


class Maquette3DPlugin:
    def __init__(self, iface):
        i18n.install()   # avant tout texte : l'interface suit la langue de QGIS
        self.iface = iface
        self.action = None
        self.dialog = None

    def initGui(self):  # noqa: N802 - nom imposé par QGIS
        icon = QIcon(os.path.join(os.path.dirname(__file__), "icons", "icon.svg"))
        self.action = QAction(icon, tr("Exporter une maquette 3D en HTML…"), self.iface.mainWindow())
        self.action.setToolTip(tr("Exporter une zone en maquette 3D interactive (page HTML autonome)"))
        self.action.triggered.connect(self.show_dialog)
        self.iface.addToolBarIcon(self.action)
        self.iface.addPluginToMenu(tr(MENU), self.action)

    def unload(self):
        if self.dialog is not None:
            self.dialog.close()
            self.dialog.deleteLater()
            self.dialog = None
        if self.action is not None:
            self.iface.removePluginMenu(tr(MENU), self.action)
            self.iface.removeToolBarIcon(self.action)
            self.action.deleteLater()
            self.action = None
        i18n.uninstall()

    def show_dialog(self):
        if self.dialog is None:
            from .export_dialog import ExportDialog
            self.dialog = ExportDialog(self.iface)
        self.dialog.show()
        self.dialog.raise_()
        self.dialog.activateWindow()
