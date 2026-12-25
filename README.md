# Maquette 3D HTML pour QGIS

*[English description](#english)*

Plugin QGIS qui exporte une zone en **maquette 3D interactive** dans une **page HTML unique** : relief, fond de carte ou orthophoto drapé dessus, bâtiments extrudés et images géoréférencées. Les données 3D sont **téléchargées automatiquement depuis des sources ouvertes** : il suffit de dessiner l'emprise. Les couches du projet peuvent aussi être utilisées. La page s'ouvre dans n'importe quel navigateur récent, sans serveur ni connexion Internet, et peut être envoyée telle quelle par courriel ou déposée sur un partage.

Compatible QGIS 3.28 et suivants, y compris QGIS 4 (Qt6). L'interface suit la langue de QGIS : en français si QGIS est en français, en anglais pour toutes les autres langues. La page exportée prend la langue de QGIS au moment de l'export.

## English

**Maquette 3D HTML** is a QGIS plugin that exports an area as an **interactive 3D model in a single HTML page**: terrain, draped basemap or orthophoto, extruded buildings and georeferenced images. Draw an extent and the plugin downloads the 3D data from open sources (IGN in France, AWS Terrain Tiles and OpenStreetMap elsewhere), or uses the layers in your project. The page opens in any recent browser, with no server or Internet connection.

In the HTML page you can:

- read WGS84 coordinates and elevations, and measure lengths, heights, slopes and areas
- draw elevation profiles, check line of sight, compute viewsheds and cut/fill volumes
- show sun position and cast shadows for any date and time
- add vector layers (GeoJSON, KML, GPX) and georeferenced images
- export measurements as GeoJSON and save the page with your annotations

**Requirements**: QGIS 3.28 or later, including QGIS 4, and a project in a projected CRS.

**Installation**: download the `Maquette3D_HTML_v…` artifact from the latest successful run in the **Actions** tab, then in QGIS open **Plugins › Manage and Install Plugins › Install from ZIP**. The plugin is then in **Plugins › 3D Model HTML**.

The interface and the exported page follow the QGIS language: French if QGIS is in French, English otherwise. The detailed documentation below is in French. License: GPL v2 or later.

## Dans QGIS

Menu **Extensions › Maquette 3D › Exporter une maquette 3D en HTML…** (ou le bouton de la barre d'outils).

1. **Emprise** : dessinez un rectangle (cliquer-glisser) ou un polygone (clic gauche pour chaque sommet, clic droit ou Entrée pour terminer), ou prenez l'emprise des entités sélectionnées ou de la vue courante. Une emprise polygonale découpe la maquette.
2. **Données 3D** : par défaut, **téléchargement en ligne** depuis des sources ouvertes (voir ci-dessous). Choisissez la source (automatique, IGN ou mondiale), le relief, les bâtiments et le fond drapé (orthophoto/imagerie satellite, plan, ou aucun). Les couches visibles du projet peuvent être ajoutées par-dessus le fond. Sinon, choisissez « Utiliser les couches du projet » et réglez les sections suivantes.
3. **Relief** (couches du projet) : choisissez un MNT ou un MNS (n'importe quel raster, reprojeté à la volée si son SCR diffère de celui du projet). Sans raster, le terrain est plat à l'altitude indiquée. La finesse de la grille fixe le nombre de mailles sur le plus grand côté (300 par défaut).
4. **Drapé** (couches du projet) : les couches visibles de la carte, avec leur style, sont rendues en une image posée sur le relief (2048 px par défaut).
5. **Bâtiments** (couches du projet, facultatif) : une couche de polygones, un champ de hauteur (ou d'altitude du sommet) et une hauteur par défaut. Les attributs sont conservés et s'affichent en cliquant sur un bâtiment.
6. **Calques de la page** : cochez les couches raster à exporter comme images séparées (activables, opacité réglable) et les couches vecteur à intégrer avec leurs attributs (découpées par l'emprise, reprojetées, 20 000 entités au plus par couche).
7. **Page** : titre et fichier `.html` de sortie.

### Sources ouvertes utilisées en ligne

| Données | France (métropole et outre-mer) | Reste du monde (et repli) |
|---|---|---|
| Relief | IGN RGE ALTI, Géoplateforme (WMS raster, GeoTIFF 32 bits), pas de 1 m | AWS Terrain Tiles (Terrarium : SRTM, Copernicus DEM, ETOPO1…), ~30 m selon les zones |
| Bâtiments | IGN BD TOPO, Géoplateforme (WFS, champ `hauteur`) | OpenStreetMap via l'API Overpass (`height`, `building:levels` × 3 m) |
| Fond drapé | Orthophoto ou Plan IGN (WMS) | Sentinel-2 cloudless 2016 (EOX, 10 m) ou carte OpenStreetMap |

En mode automatique, l'IGN est utilisé si le centre de l'emprise est en France. Si le relief IGN ne répond pas, le relief mondial prend le relais. Les mentions de sources sont reprises dans la page. Les téléchargements passent par le réseau de QGIS (proxy configuré dans *Préférences › Réseau*). Les données téléchargées restent dans un dossier temporaire et ne sont pas ajoutées au projet.

Le SCR du projet doit être projeté (par exemple Lambert-93, EPSG:2154) : les longueurs et surfaces sont calculées dans ce SCR, les coordonnées affichées sont en WGS84.

## Dans la page HTML

- **Navigation** : glisser pour déplacer, clic droit (ou Ctrl + glisser) pour tourner, molette pour zoomer. La latitude, la longitude (WGS84) et l'altitude en mètres sous le curseur s'affichent en haut à gauche.
- **Coordonnées** : chaque clic relève un point en coordonnées géographiques WGS84 (degrés décimaux et degrés-minutes-secondes) avec son altitude en mètres, et sa hauteur au-dessus du terrain s'il est sur un bâtiment. Copie individuelle (« lat, lon, altitude ») ou de tous les points en CSV. La conversion est calculée par QGIS à l'export (grille intégrée à la page), sans connexion.
- **Longueur** : longueur horizontale, 3D et suivant le terrain, dénivelé.
- **Hauteur** : entre deux points (par exemple pied et toit d'un bâtiment) : ΔZ, distance horizontale et inclinée, pente.
- **Surface** : surface horizontale, surface 3D du polygone, surface développée du terrain, périmètres.
- **Profil en long** : tracé de plusieurs segments ; altitudes min et max, dénivelés cumulés positif et négatif, pentes moyenne et maximale, graphique du relief et des toits traversés. Le survol du graphique situe le point sur la maquette.
- **Intervisibilité** : l'observateur (hauteur de l'œil réglable) voit-il la cible (hauteur réglable) ? Le relief et les bâtiments font obstacle. La ligne de visée est verte jusqu'au premier obstacle puis rouge ; le sol vu ou caché le long de la visée est coloré ; la fiche donne la distance, l'angle de site, l'obstacle et le profil.
- **Champ de vision** : zones visibles (vert) et masquées (rouge) depuis un point dans un rayon donné, en tenant compte du relief et des bâtiments ; surface et pourcentage visibles.
- **Volume (cubature)** : volumes de déblai et de remblai du terrain par rapport à une altitude de référence modifiable, dans un polygone.
- **Pente** : le relevé d'un point donne aussi la pente du terrain et son orientation.
- **Couches vecteur** : importez des fichiers GeoJSON, KML ou GPX (WGS84, ou SCR de la maquette pour le GeoJSON), ou intégrez-les depuis QGIS. Points, lignes et polygones sont drapés sur le relief ; couleur, étiquettes et extrusion des polygones selon un attribut de hauteur (pour insérer un projet de construction). En mode Naviguer, un clic sur une entité ou un bâtiment affiche ses attributs. Les fichiers peuvent aussi être glissés-déposés sur la maquette.
- **Soleil et ombres portées** : position réelle du soleil pour une date et une heure (heure de l'ordinateur), ombres du relief et des bâtiments, animation de la journée.
- **Images géoréférencées** : ajoutez une image (JPEG, PNG, WebP…) avec son fichier de géoréférencement (`.jgw`, `.pgw`, `.tfw`, `.wld`, rotation comprise), par son emprise saisie, ou en cliquant deux coins sur la maquette. Les images sont drapées sur le relief.
- **Sources** : fiche de référence de chaque donnée utilisée (relief, bâtiments, fond drapé, images) avec producteur, jeu de données, licence, service, résolution, mention à reproduire et date de téléchargement ; bouton pour copier toutes les références.
- **Affichage** : exagération verticale, drapé, bâtiments, socle, étiquettes, vue de dessus, capture PNG.
- **Export GeoJSON** des mesures et analyses (WGS84, altitude en mètres) et **Enregistrer la page** : télécharge une copie de la page avec les mesures, analyses, images, couches vecteur et réglages du soleil.

Raccourcis pendant une mesure : double-clic ou Entrée pour terminer, Retour arrière pour retirer le dernier point, Échap pour abandonner.

## Installation

1. Téléchargez `Maquette3D_HTML_v….zip` depuis la page **Releases** du dépôt (ou, pour une version de développement, l'artefact `Maquette3D_HTML_v…` de la dernière exécution réussie dans l'onglet **Actions**).
2. Dans QGIS : **Extensions › Installer/Gérer les extensions › Installer depuis un ZIP**, choisissez ce fichier tel quel.

Le ZIP doit contenir le dossier `maquette3d/` à sa racine. Sur Mac, Safari décompresse automatiquement les ZIP téléchargés (option « Ouvrir les fichiers fiables après le téléchargement ») : dans ce cas, ne recompressez pas avec le Finder, qui ajoute un dossier `__MACOSX` gênant ; copiez plutôt le dossier `maquette3d` obtenu dans le dossier des extensions de votre profil QGIS (`~/Library/Application Support/QGIS/QGIS4/profiles/default/python/plugins/`), puis activez l'extension.

Pour publier une version : mettez à jour `version=` dans `maquette3d/metadata.txt`, puis poussez un tag `vX.Y.Z` identique : GitHub Actions crée la release avec le ZIP.

## Développement

```
maquette3d/            le plugin
  plugin.py            menu et barre d'outils
  export_dialog.py     fenêtre d'export
  map_tools.py         saisie de l'emprise (rectangle, polygone)
  exporter.py          extraction : relief, drapé, bâtiments, images
  online_sources.py    téléchargement depuis l'IGN, AWS Terrain Tiles et OpenStreetMap
  html_writer.py       assemblage de la page (sans dépendance à QGIS)
  viewer/template.html modèle de la page
  viewer/viewer.js     visionneuse construite (three.js compris), à ne pas modifier à la main
web/                   sources de la visionneuse
  src/main.js          interface et outils de mesure
  src/world.js         scène three.js (terrain, socle, bâtiments, images drapées)
  src/data.js          calculs (interpolation, longueurs, surfaces, fichiers world)
tests/                 tests Python (le vrai QGIS est utilisé s'il est installé)
```

Après une modification de `web/src`, reconstruisez la visionneuse :

```
cd web
npm ci
npm test
npm run build
```

Tests Python : `python3 -m pytest tests` (les tests d'intégration nécessitent `python3-qgis`, par exemple sur Ubuntu : `apt install python3-qgis qgis-providers python3-gdal`). Les services en ligne y sont simulés ; `MAQUETTE3D_ONLINE_TESTS=1` ajoute un vrai téléchargement de relief.

Les textes sont écrits en français dans le code, avec `tr("…")`, et traduits dans `maquette3d/i18n/`. Après avoir modifié un texte, lancez `python3 scripts/i18n_update.py` (il demande l'outil Qt `lrelease`), complétez les traductions signalées dans le fichier `.ts`, puis relancez-le. Un test échoue s'il en manque une. Les textes de la page exportée sont traduits dans `web/src/en.js`.

## Licences

Plugin sous licence GPL v2 ou ultérieure (voir `LICENSE`). La visionneuse embarque [three.js](https://threejs.org) (licence MIT, voir `maquette3d/viewer/THREE_LICENSE.txt`).
