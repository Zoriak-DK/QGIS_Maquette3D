# Historique

## 1.2.0

- Interface en anglais quand QGIS n'est pas en français (*English interface when QGIS is not in French*).
- La page exportée est dans la même langue que QGIS au moment de l'export : outils, mesures, messages et références des données.
- Fenêtre d'export : les textes longs passent à la ligne, au lieu d'imposer un défilement horizontal.

## 1.1.1

- Code mis en conformité avec les contrôles de plugins.qgis.org (Bandit, flake8, Qt6) et option `supportsQt6`, devenue inutile, retirée des métadonnées.
- Couches vecteur : les entités illisibles sont signalées à la fin de l'export au lieu d'être ignorées en silence.

## 1.1.0

- Nouveaux outils d'analyse dans la page : profil en long (graphique synchronisé avec la maquette), intervisibilité entre deux points et champ de vision depuis un point (relief et bâtiments), cubature déblai/remblai, pente et orientation au point relevé.
- Couches vecteur : import GeoJSON, KML et GPX dans la page (ou glisser-déposer), intégration de couches vecteur de QGIS à l'export, drapé sur le relief, couleurs, étiquettes, extrusion selon un attribut et consultation des attributs par clic (bâtiments compris).
- Soleil et ombres portées pour une date et une heure, avec animation de la journée.
- Les images drapées sont éclairées comme le relief.

## 1.0.0

- Première version : saisie de l'emprise (rectangle, polygone, sélection, vue), relief depuis un MNT/MNS reprojeté à la volée, drapé des couches visibles, bâtiments extrudés, images géoréférencées.
- Page HTML autonome (three.js embarqué) : coordonnées, longueurs, hauteurs, surfaces, export GeoJSON, ajout d'images géoréférencées et enregistrement de la page avec ses annotations.
- Téléchargement automatique des données 3D depuis des sources ouvertes : IGN Géoplateforme en France (RGE ALTI, BD TOPO, orthophoto, Plan IGN), AWS Terrain Tiles, OpenStreetMap et Sentinel-2 cloudless ailleurs.
- Page au style modernisé (3D plein écran, panneaux flottants, mode sombre, mobile), relief coloré par altitude sans drapé, mentions des sources.
- Coordonnées affichées en WGS84 (latitude, longitude, DMS) avec l'altitude en mètres ; CSV et GeoJSON en WGS84.
- Onglet « Sources » : références des données téléchargées ou des couches du projet utilisées (producteur, licence, service, résolution, date).
