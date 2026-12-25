"""Fenêtre d'export de la maquette 3D."""

import os
import re

from qgis.core import (
    QgsCoordinateTransform,
    QgsFeedback,
    QgsGeometry,
    QgsMapLayer,
    QgsProject,
    QgsRasterLayer,
    QgsSettings,
    QgsVectorLayer,
)
from qgis.gui import QgsFieldComboBox, QgsFileWidget, QgsMapLayerComboBox, QgsRasterBandComboBox
from qgis.PyQt.QtCore import Qt, QUrl
from qgis.PyQt.QtGui import QDesktopServices
from qgis.PyQt.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QDoubleSpinBox,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QProgressDialog,
    QPushButton,
    QRadioButton,
    QScrollArea,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

from .compat import first_attr, polygon_geometry_type, polygon_layer_filter, raster_layer_filter
from .exporter import ExportCanceled, Exporter, ExportSettings
from .html_writer import grid_shape, write_html
from .i18n import tr
from .map_tools import PolygonTool, RectangleTool
from .online_sources import DownloadError, OnlineFetcher, OnlineOptions

SETTINGS_PREFIX = "maquette3d/"
CHECKED = first_attr((Qt, "CheckState.Checked"), (Qt, "Checked"))
UNCHECKED = first_attr((Qt, "CheckState.Unchecked"), (Qt, "Unchecked"))
ITEM_CHECKABLE = first_attr((Qt, "ItemFlag.ItemIsUserCheckable"), (Qt, "ItemIsUserCheckable"))
ITEM_ENABLED = first_attr((Qt, "ItemFlag.ItemIsEnabled"), (Qt, "ItemIsEnabled"))
USER_ROLE = first_attr((Qt, "ItemDataRole.UserRole"), (Qt, "UserRole"))
WINDOW_MODAL = first_attr((Qt, "WindowModality.WindowModal"), (Qt, "WindowModal"))
SAVE_FILE = first_attr((QgsFileWidget, "StorageMode.SaveFile"), (QgsFileWidget, "SaveFile"))
HEIGHT_FIELD_PATTERN = re.compile(r"^(hauteur|height|haut|h|hauteur_bati|building_height|bldg_h)$", re.IGNORECASE)


class ExportDialog(QDialog):
    def __init__(self, iface, parent=None):
        super().__init__(parent or iface.mainWindow())
        self.iface = iface
        self.canvas = iface.mapCanvas()
        self.project = QgsProject.instance()
        self.geometry = None          # emprise dans le SCR du projet
        self._previous_tool = None
        self._tool = None
        self.setWindowTitle(tr("Maquette 3D — export HTML"))
        self.setMinimumWidth(520)
        self._build_ui()
        self._load_settings()
        self.project.layersAdded.connect(self._refresh_overlay_list)
        self.project.layersRemoved.connect(self._refresh_overlay_list)

    # ------------------------------------------------------------------ interface

    def _build_ui(self):
        outer = QVBoxLayout(self)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        body = QWidget()
        lay = QVBoxLayout(body)
        scroll.setWidget(body)
        outer.addWidget(scroll)

        # Emprise
        box = QGroupBox(tr("1. Emprise de la maquette"))
        v = QVBoxLayout(box)
        row = QHBoxLayout()
        self.btn_rect = QPushButton(tr("Dessiner un rectangle"))
        self.btn_poly = QPushButton(tr("Dessiner un polygone"))
        self.btn_sel = QPushButton(tr("Entités sélectionnées"))
        self.btn_view = QPushButton(tr("Vue actuelle"))
        for b in (self.btn_rect, self.btn_poly, self.btn_sel, self.btn_view):
            row.addWidget(b)
        v.addLayout(row)
        self.lbl_extent = QLabel(tr("Aucune emprise. Dessinez-la sur la carte ou utilisez la sélection."))
        self.lbl_extent.setWordWrap(True)
        v.addWidget(self.lbl_extent)
        self.btn_rect.clicked.connect(lambda: self._start_capture(RectangleTool))
        self.btn_poly.clicked.connect(lambda: self._start_capture(PolygonTool))
        self.btn_sel.clicked.connect(self._use_selection)
        self.btn_view.clicked.connect(self._use_view)
        lay.addWidget(box)

        # Source des données
        box = QGroupBox(tr("Données 3D"))
        v = QVBoxLayout(box)
        self.rb_online = QRadioButton(
            tr("Télécharger en ligne depuis des sources ouvertes (aucune donnée locale nécessaire)"))
        self.rb_local = QRadioButton(tr("Utiliser les couches du projet"))
        self.rb_online.setChecked(True)
        v.addWidget(self.rb_online)
        self.online_box = QWidget()
        f = QFormLayout(self.online_box)
        f.setContentsMargins(22, 0, 0, 0)
        self.cmb_provider = QComboBox()
        self.cmb_provider.addItem(tr("Automatique : IGN en France, sinon mondial"), "auto")
        self.cmb_provider.addItem(tr("IGN Géoplateforme (France et outre-mer)"), "ign")
        self.cmb_provider.addItem(tr("Mondial : AWS Terrain Tiles et OpenStreetMap"), "world")
        self.chk_online_relief = QCheckBox(tr("Relief (IGN RGE ALTI 1 m ou relief mondial ~30 m)"))
        self.chk_online_relief.setChecked(True)
        self.chk_online_bld = QCheckBox(tr("Bâtiments (IGN BD TOPO ou OpenStreetMap)"))
        self.chk_online_bld.setChecked(True)
        self.cmb_basemap = QComboBox()
        self.cmb_basemap.addItem(tr("Orthophoto IGN / imagerie Sentinel-2"), "ortho")
        self.cmb_basemap.addItem(tr("Plan IGN / carte OpenStreetMap"), "plan")
        self.cmb_basemap.addItem(tr("Aucun"), "none")
        self.chk_online_project = QCheckBox(tr("Ajouter les couches visibles du projet par-dessus le fond"))
        f.addRow(tr("Source"), self.cmb_provider)
        f.addRow(self.chk_online_relief)
        f.addRow(self.chk_online_bld)
        f.addRow(tr("Fond drapé"), self.cmb_basemap)
        f.addRow(self.chk_online_project)
        v.addWidget(self.online_box)
        v.addWidget(self.rb_local)
        self.rb_online.toggled.connect(self._update_source_mode)
        lay.addWidget(box)

        # Relief
        box = QGroupBox(tr("2. Relief"))
        f = QFormLayout(box)
        self.cmb_dem = QgsMapLayerComboBox()
        self.cmb_dem.setFilters(raster_layer_filter())
        self.cmb_dem.setAllowEmptyLayer(True)
        try:
            self.cmb_dem.setAllowEmptyLayer(True, tr("Aucun (terrain plat)"))
        except TypeError:
            pass
        self.cmb_band = QgsRasterBandComboBox()
        self.cmb_dem.layerChanged.connect(self._dem_changed)
        self.spn_flat = QDoubleSpinBox()
        self.spn_flat.setRange(-1000, 10000)
        self.spn_flat.setSuffix(" m")
        self.spn_cells = QSpinBox()
        self.spn_cells.setRange(20, 1500)
        self.spn_cells.setValue(300)
        self.spn_cells.setToolTip(tr("Nombre maximal de mailles du terrain sur le plus grand côté de l'emprise."))
        self.spn_cells.valueChanged.connect(self._update_extent_label)
        self.spn_exag = QDoubleSpinBox()
        self.spn_exag.setRange(0.5, 10)
        self.spn_exag.setSingleStep(0.5)
        self.spn_exag.setValue(1.0)
        self.spn_exag.setPrefix("× ")
        f.addRow(tr("Modèle numérique (MNT / MNS)"), self.cmb_dem)
        f.addRow(tr("Bande"), self.cmb_band)
        f.addRow(tr("Altitude si terrain plat"), self.spn_flat)
        f.addRow(tr("Finesse de la grille"), self.spn_cells)
        f.addRow(tr("Exagération verticale initiale"), self.spn_exag)
        lay.addWidget(box)

        # Drapé
        box = QGroupBox(tr("3. Drapé"))
        self.grp_drape = box
        f = QFormLayout(box)
        self.chk_drape = QCheckBox(tr("Draper les couches visibles de la carte sur le relief"))
        self.chk_drape.setChecked(True)
        self.cmb_tex = QComboBox()
        for px in (1024, 2048, 4096, 8192):
            self.cmb_tex.addItem(f"{px} px", px)
        self.cmb_tex.setCurrentIndex(1)
        self.cmb_tex.setToolTip(
            tr("Taille de l'image drapée sur le plus grand côté. 4096 px et plus alourdissent la page."))
        f.addRow(self.chk_drape)
        f.addRow(tr("Résolution du drapé"), self.cmb_tex)
        lay.addWidget(box)

        # Bâtiments
        self.grp_bld = QGroupBox(tr("4. Bâtiments extrudés"))
        self.grp_bld.setCheckable(True)
        self.grp_bld.setChecked(False)
        f = QFormLayout(self.grp_bld)
        self.cmb_bld = QgsMapLayerComboBox()
        self.cmb_bld.setFilters(polygon_layer_filter())
        self.cmb_field = QgsFieldComboBox()
        self.cmb_field.setAllowEmptyFieldName(True)
        self.cmb_bld.layerChanged.connect(self._buildings_layer_changed)
        self.cmb_mode = QComboBox()
        self.cmb_mode.addItem(tr("Hauteur du bâtiment"), False)
        self.cmb_mode.addItem(tr("Altitude du sommet"), True)
        self.spn_height = QDoubleSpinBox()
        self.spn_height.setRange(0.5, 1000)
        self.spn_height.setValue(6.0)
        self.spn_height.setSuffix(" m")
        f.addRow(tr("Couche de polygones"), self.cmb_bld)
        f.addRow(tr("Champ de hauteur"), self.cmb_field)
        f.addRow(tr("Le champ contient"), self.cmb_mode)
        f.addRow(tr("Hauteur par défaut"), self.spn_height)
        lay.addWidget(self.grp_bld)

        # Images géoréférencées
        box = QGroupBox(tr("5. Calques de la page : images géoréférencées et couches vecteur"))
        v = QVBoxLayout(box)
        label = QLabel(tr("Couches raster à exporter comme images séparées (plans, photos aériennes…). "
                          "D'autres images pourront être ajoutées directement dans la page."))
        label.setWordWrap(True)
        v.addWidget(label)
        self.lst_overlays = QListWidget()
        self.lst_overlays.setMaximumHeight(110)
        v.addWidget(self.lst_overlays)
        label = QLabel(tr("Couches vecteur à intégrer (points, lignes, polygones avec leurs attributs). "
                          "Les polygones pourront être extrudés dans la page selon un champ de hauteur."))
        label.setWordWrap(True)
        v.addWidget(label)
        self.lst_vectors = QListWidget()
        self.lst_vectors.setMaximumHeight(110)
        v.addWidget(self.lst_vectors)
        lay.addWidget(box)

        # Page
        box = QGroupBox(tr("6. Page HTML"))
        f = QFormLayout(box)
        self.txt_title = QLineEdit()
        self.file_out = QgsFileWidget()
        self.file_out.setStorageMode(SAVE_FILE)
        self.file_out.setFilter(tr("Page HTML (*.html *.htm)"))
        self.file_out.setDialogTitle(tr("Enregistrer la maquette 3D"))
        self.chk_open = QCheckBox(tr("Ouvrir la page dans le navigateur après l'export"))
        self.chk_open.setChecked(True)
        f.addRow(tr("Titre"), self.txt_title)
        f.addRow(tr("Fichier"), self.file_out)
        f.addRow(self.chk_open)
        lay.addWidget(box)
        lay.addStretch(1)

        buttons = QDialogButtonBox()
        self.btn_export = buttons.addButton(tr("Exporter"), first_attr(
            (QDialogButtonBox, "ButtonRole.AcceptRole"), (QDialogButtonBox, "AcceptRole")))
        close = buttons.addButton(tr("Fermer"), first_attr(
            (QDialogButtonBox, "ButtonRole.RejectRole"), (QDialogButtonBox, "RejectRole")))
        self.btn_export.clicked.connect(self.export)
        close.clicked.connect(self.close)
        outer.addWidget(buttons)
        self.resize(560, 760)

    def showEvent(self, event):
        self._refresh_overlay_list()
        if not self.txt_title.text():
            self.txt_title.setText(self.project.title() or self.project.baseName() or tr("Maquette 3D"))
        super().showEvent(event)

    def _dem_changed(self, layer):
        self.cmb_band.setLayer(layer)
        self._update_source_mode()

    def _update_source_mode(self, *args):
        online = self.rb_online.isChecked()
        self.online_box.setEnabled(online)
        for w in (self.cmb_dem, self.cmb_band):
            w.setEnabled(not online)
        self.spn_flat.setEnabled(not online and self.cmb_dem.currentLayer() is None)
        self.chk_drape.setEnabled(not online)
        self.grp_bld.setEnabled(not online)

    def _buildings_layer_changed(self, layer):
        self.cmb_field.setLayer(layer)
        if layer is None:
            return
        for fld in layer.fields():
            if HEIGHT_FIELD_PATTERN.match(fld.name()):
                self.cmb_field.setField(fld.name())
                return

    def _refresh_overlay_list(self, *args):
        checked = {self.lst_overlays.item(i).data(USER_ROLE) for i in range(self.lst_overlays.count())
                   if self.lst_overlays.item(i).checkState() == CHECKED}
        self.lst_overlays.clear()
        for layer in self.project.mapLayers().values():
            if not isinstance(layer, QgsRasterLayer) or not layer.isValid():
                continue
            item = QListWidgetItem(layer.name())
            item.setData(USER_ROLE, layer.id())
            item.setFlags(ITEM_CHECKABLE | ITEM_ENABLED)
            item.setCheckState(CHECKED if layer.id() in checked else UNCHECKED)
            self.lst_overlays.addItem(item)
        checked = {self.lst_vectors.item(i).data(USER_ROLE) for i in range(self.lst_vectors.count())
                   if self.lst_vectors.item(i).checkState() == CHECKED}
        self.lst_vectors.clear()
        for layer in self.project.mapLayers().values():
            if not isinstance(layer, QgsVectorLayer) or not layer.isValid() or not layer.isSpatial():
                continue
            item = QListWidgetItem(layer.name())
            item.setData(USER_ROLE, layer.id())
            item.setFlags(ITEM_CHECKABLE | ITEM_ENABLED)
            item.setCheckState(CHECKED if layer.id() in checked else UNCHECKED)
            self.lst_vectors.addItem(item)

    # ------------------------------------------------------------------ emprise

    def _start_capture(self, tool_class):
        self._previous_tool = self.canvas.mapTool()
        self._tool = tool_class(self.canvas)
        self._tool.captured.connect(self._captured)
        self._tool.canceled.connect(self._capture_done)
        # Si l'utilisateur change d'outil sans terminer, on réaffiche la fenêtre.
        self._tool.deactivated.connect(self._tool_deactivated)
        self.canvas.setMapTool(self._tool)
        if tool_class is RectangleTool:
            msg = tr("Cliquez-glissez sur la carte pour dessiner l'emprise (Échap pour annuler).")
        else:
            msg = (tr("Cliquez les sommets de l'emprise ; clic droit ou Entrée pour terminer, "
                      "Retour arrière pour supprimer le dernier sommet, Échap pour annuler."))
        self.iface.messageBar().pushInfo(tr("Maquette 3D"), msg)
        self.hide()

    def _captured(self, geometry):
        canvas_crs = self.canvas.mapSettings().destinationCrs()
        geom = QgsGeometry(geometry)
        if canvas_crs != self.project.crs():
            geom.transform(QgsCoordinateTransform(canvas_crs, self.project.crs(), self.project))
        self._set_geometry(geom)
        self._capture_done()

    def _capture_done(self):
        tool, self._tool = self._tool, None
        if tool is not None:
            self.canvas.unsetMapTool(tool)
        if self._previous_tool is not None:
            self.canvas.setMapTool(self._previous_tool)
        self.iface.messageBar().clearWidgets()
        self.show()
        self.raise_()
        self.activateWindow()

    def _tool_deactivated(self):
        self._tool = None
        if not self.isVisible():
            self.show()

    def _use_selection(self):
        layer = self.iface.activeLayer()
        if layer is None or layer.type() != first_attr((QgsMapLayer, "LayerType.VectorLayer"),
                                                       (QgsMapLayer, "VectorLayer")) \
                or layer.selectedFeatureCount() == 0:
            QMessageBox.information(self, tr("Maquette 3D"),
                                    tr("Sélectionnez une ou plusieurs entités dans la couche active."))
            return
        xform = QgsCoordinateTransform(layer.crs(), self.project.crs(), self.project)
        geoms = []
        for feat in layer.selectedFeatures():
            g = QgsGeometry(feat.geometry())
            if g.isEmpty():
                continue
            g.transform(xform)
            geoms.append(g)
        if not geoms:
            return
        merged = QgsGeometry.unaryUnion(geoms)
        if merged.type() != polygon_geometry_type():
            # Points ou lignes : on prend l'emprise englobante.
            bbox = merged.boundingBox()
            if bbox.width() <= 0 or bbox.height() <= 0:
                bbox.grow(50)
            merged = QgsGeometry.fromRect(bbox)
        self._set_geometry(merged)

    def _use_view(self):
        rect = self.canvas.extent()
        geom = QgsGeometry.fromRect(rect)
        canvas_crs = self.canvas.mapSettings().destinationCrs()
        if canvas_crs != self.project.crs():
            geom.transform(QgsCoordinateTransform(canvas_crs, self.project.crs(), self.project))
        self._set_geometry(geom)

    def _set_geometry(self, geom):
        self.geometry = geom
        self._update_extent_label()

    def _update_extent_label(self):
        if self.geometry is None:
            return
        b = self.geometry.boundingBox()
        is_rect = self.geometry.area() >= b.width() * b.height() * 0.999
        try:
            nx, ny = grid_shape(b.width(), b.height(), self.spn_cells.value())
            cell = max(b.width() / (nx - 1), b.height() / (ny - 1))
            grid = tr(" — grille {nx} × {ny} nœuds, maille ≈ {cell:.2f} m").format(nx=nx, ny=ny, cell=cell)
        except ValueError:
            grid = ""
        kind = tr("Rectangle") if is_rect else tr("Polygone")
        self.lbl_extent.setText(tr("{kind} de {width} × {height} m ({area} ha){grid}.").format(
            kind=kind, width=f"{b.width():.1f}", height=f"{b.height():.1f}",
            area=f"{self.geometry.area() / 1e4:.2f}", grid=grid))

    # ------------------------------------------------------------------ export

    def _download(self, settings, progress):
        """Télécharge relief, bâtiments et fond, et les branche sur les réglages d'export."""
        opts = OnlineOptions(
            provider=self.cmb_provider.currentData(),
            relief=self.chk_online_relief.isChecked(),
            buildings=self.chk_online_bld.isChecked(),
            basemap=self.cmb_basemap.currentData(),
        )
        b = self.geometry.boundingBox()
        target_cell = max(b.width(), b.height()) / max(self.spn_cells.value(), 1)
        fetcher = OnlineFetcher(self.geometry, settings.crs, opts, self.project, progress=progress)
        try:
            res = fetcher.run(target_cell)
        except DownloadError as exc:
            raise RuntimeError(tr("Téléchargement impossible : {exc}\nVérifiez la connexion Internet (et le "
                                  "proxy dans Préférences › Réseau de QGIS).").format(exc=exc)) from exc
        settings.dem_layer = res.dem_layer
        settings.dem_band = 1
        settings.buildings_layer = res.buildings_layer
        settings.height_field = res.height_field
        settings.height_is_top_altitude = False
        layers = []
        if self.chk_online_project.isChecked():
            layers.extend(lyr for lyr in self.canvas.layers() if lyr is not None)
        if res.basemap_layer is not None:
            layers.append(res.basemap_layer)
        settings.drape_layers = layers
        settings.attributions = res.attributions
        settings.sources = res.sources
        return res

    def _settings(self):
        crs = self.project.crs()
        canvas_layers = [lyr for lyr in self.canvas.layers() if lyr is not None]
        overlay_ids = [self.lst_overlays.item(i).data(USER_ROLE) for i in range(self.lst_overlays.count())
                       if self.lst_overlays.item(i).checkState() == CHECKED]
        overlays = [self.project.mapLayer(i) for i in overlay_ids if self.project.mapLayer(i)]
        vector_ids = [self.lst_vectors.item(i).data(USER_ROLE) for i in range(self.lst_vectors.count())
                      if self.lst_vectors.item(i).checkState() == CHECKED]
        vectors = [self.project.mapLayer(i) for i in vector_ids if self.project.mapLayer(i)]
        dem = self.cmb_dem.currentLayer()
        buildings = self.cmb_bld.currentLayer() if self.grp_bld.isChecked() else None
        return ExportSettings(
            geometry=self.geometry,
            crs=crs,
            title=self.txt_title.text().strip() or tr("Maquette 3D"),
            dem_layer=dem,
            dem_band=max(self.cmb_band.currentBand(), 1) if dem else 1,
            flat_altitude=self.spn_flat.value(),
            max_cells=self.spn_cells.value(),
            drape_layers=canvas_layers if self.chk_drape.isChecked() else [],
            texture_size=int(self.cmb_tex.currentData()),
            base_map_settings=self.canvas.mapSettings(),
            buildings_layer=buildings,
            height_field=self.cmb_field.currentField() if buildings else "",
            height_is_top_altitude=bool(self.cmb_mode.currentData()),
            default_height=self.spn_height.value(),
            overlay_layers=overlays,
            vector_layers=vectors,
            exaggeration=self.spn_exag.value(),
        )

    def export(self):
        if self.geometry is None:
            QMessageBox.warning(self, tr("Maquette 3D"), tr("Définissez d'abord l'emprise de la maquette."))
            return
        if self.project.crs().isGeographic() or not self.project.crs().isValid():
            QMessageBox.warning(self, tr("Maquette 3D"),
                                tr("Le SCR du projet doit être un SCR projeté en mètres (par exemple "
                                   "Lambert-93, EPSG:2154) pour que les coordonnées et les mesures aient un sens."))
            return
        if self.rb_local.isChecked() and self.grp_bld.isChecked() and self.cmb_bld.currentLayer() is None:
            QMessageBox.warning(self, tr("Maquette 3D"),
                                tr("Choisissez la couche des bâtiments ou décochez cette option."))
            return
        path = self.file_out.filePath().strip()
        if not path:
            QMessageBox.warning(self, tr("Maquette 3D"), tr("Choisissez le fichier HTML de sortie."))
            return
        if not path.lower().endswith((".html", ".htm")):
            path += ".html"
        self._save_settings()

        feedback = QgsFeedback()
        progress = QProgressDialog(tr("Export de la maquette 3D…"), tr("Annuler"), 0, 100, self)
        progress.setWindowModality(WINDOW_MODAL)
        progress.setMinimumDuration(0)
        progress.canceled.connect(feedback.cancel)
        progress.show()
        QApplication.processEvents()
        settings = self._settings()
        warnings = []
        try:
            if self.rb_online.isChecked():
                def online_progress(value, message=None):
                    if progress.wasCanceled():
                        raise ExportCanceled()
                    if message:
                        progress.setLabelText(message + "…")
                    progress.setValue(int(value))
                    QApplication.processEvents()

                online = self._download(settings, online_progress)
                warnings.extend(online.warnings)
            progress.setLabelText(tr("Construction de la maquette…"))
            feedback.progressChanged.connect(lambda v: (progress.setValue(int(v)), QApplication.processEvents()))
            exporter = Exporter(settings, self.project, feedback)
            scene = exporter.run()
            warnings.extend(exporter.warnings)
            size = write_html(path, scene)
        except ExportCanceled:
            progress.close()
            self.iface.messageBar().pushInfo(tr("Maquette 3D"), tr("Export annulé."))
            return
        except Exception as exc:  # noqa: BLE001 - message à l'utilisateur
            progress.close()
            QMessageBox.critical(self, tr("Maquette 3D"), tr("L'export a échoué :\n{exc}").format(exc=exc))
            return
        progress.close()
        message = tr("Maquette exportée : {path} ({v:.1f} Mo).").format(path=path, v=size / 1e6)
        if warnings:
            message += " " + " ".join(warnings)
        self.iface.messageBar().pushSuccess(tr("Maquette 3D"), message)
        if self.chk_open.isChecked():
            QDesktopServices.openUrl(QUrl.fromLocalFile(os.path.abspath(path)))

    # ------------------------------------------------------------------ préférences

    def _save_settings(self):
        st = QgsSettings()
        st.setValue(SETTINGS_PREFIX + "max_cells", self.spn_cells.value())
        st.setValue(SETTINGS_PREFIX + "texture_index", self.cmb_tex.currentIndex())
        st.setValue(SETTINGS_PREFIX + "default_height", self.spn_height.value())
        st.setValue(SETTINGS_PREFIX + "open_browser", self.chk_open.isChecked())
        st.setValue(SETTINGS_PREFIX + "online", self.rb_online.isChecked())
        st.setValue(SETTINGS_PREFIX + "provider", self.cmb_provider.currentIndex())
        st.setValue(SETTINGS_PREFIX + "basemap", self.cmb_basemap.currentIndex())
        st.setValue(SETTINGS_PREFIX + "last_dir", os.path.dirname(self.file_out.filePath()))

    def _load_settings(self):
        st = QgsSettings()
        self.spn_cells.setValue(int(st.value(SETTINGS_PREFIX + "max_cells", 300)))
        self.cmb_tex.setCurrentIndex(int(st.value(SETTINGS_PREFIX + "texture_index", 1)))
        self.spn_height.setValue(float(st.value(SETTINGS_PREFIX + "default_height", 6.0)))
        self.chk_open.setChecked(str(st.value(SETTINGS_PREFIX + "open_browser", True)).lower() in ("true", "1"))
        online = str(st.value(SETTINGS_PREFIX + "online", True)).lower() in ("true", "1")
        (self.rb_online if online else self.rb_local).setChecked(True)
        self.cmb_provider.setCurrentIndex(int(st.value(SETTINGS_PREFIX + "provider", 0)))
        self.cmb_basemap.setCurrentIndex(int(st.value(SETTINGS_PREFIX + "basemap", 0)))
        last_dir = st.value(SETTINGS_PREFIX + "last_dir", "")
        if last_dir:
            self.file_out.setDefaultRoot(last_dir)
        self._dem_changed(self.cmb_dem.currentLayer())
        self._buildings_layer_changed(self.cmb_bld.currentLayer())

    def closeEvent(self, event):
        if self._tool is not None:
            self.canvas.unsetMapTool(self._tool)
            self._tool = None
        super().closeEvent(event)
