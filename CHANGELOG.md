# Historique

## 1.0.0

- Première version : saisie de l'emprise (rectangle, polygone, sélection, vue), relief depuis un MNT/MNS reprojeté à la volée, drapé des couches visibles, bâtiments extrudés, images géoréférencées.
- Page HTML autonome (three.js embarqué) : coordonnées, longueurs, hauteurs, surfaces, export GeoJSON, ajout d'images géoréférencées et enregistrement de la page avec ses annotations.
- Téléchargement automatique des données 3D depuis des sources ouvertes : IGN Géoplateforme en France (RGE ALTI, BD TOPO, orthophoto, Plan IGN), AWS Terrain Tiles, OpenStreetMap et Sentinel-2 cloudless ailleurs.
- Page au style modernisé (3D plein écran, panneaux flottants, mode sombre, mobile), relief coloré par altitude sans drapé, mentions des sources.
- Coordonnées affichées en WGS84 (latitude, longitude, DMS) avec l'altitude en mètres ; CSV et GeoJSON en WGS84.
- Onglet « Sources » : références des données téléchargées ou des couches du projet utilisées (producteur, licence, service, résolution, date).
