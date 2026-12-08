# Maquette 3D HTML pour QGIS

Plugin QGIS qui exporte une zone du projet en **maquette 3D interactive** dans une **page HTML unique** : relief issu d'un MNT ou d'un MNS, couches de la carte drapées dessus, bâtiments extrudés et images géoréférencées. La page s'ouvre dans n'importe quel navigateur récent, sans serveur ni connexion Internet, et peut être envoyée telle quelle par courriel ou déposée sur un partage.

Compatible QGIS 3.28 et suivants, y compris QGIS 4 (Qt6).

## Dans QGIS

Menu **Extensions › Maquette 3D › Exporter une maquette 3D en HTML…** (ou le bouton de la barre d'outils).

1. **Emprise** : dessinez un rectangle (cliquer-glisser) ou un polygone (clic gauche pour chaque sommet, clic droit ou Entrée pour terminer), ou prenez l'emprise des entités sélectionnées ou de la vue courante. Une emprise polygonale découpe la maquette.
2. **Relief** : choisissez un MNT ou un MNS (n'importe quel raster, reprojeté à la volée si son SCR diffère de celui du projet). Sans raster, le terrain est plat à l'altitude indiquée. La finesse de la grille fixe le nombre de mailles sur le plus grand côté (300 par défaut).
3. **Drapé** : les couches visibles de la carte, avec leur style, sont rendues en une image posée sur le relief (2048 px par défaut).
4. **Bâtiments** (facultatif) : une couche de polygones, un champ de hauteur (ou d'altitude du sommet) et une hauteur par défaut. Les attributs sont conservés et s'affichent en cliquant sur un bâtiment.
5. **Images géoréférencées** : cochez les couches raster à exporter comme calques séparés, activables et réglables en opacité dans la page.
6. **Page** : titre et fichier `.html` de sortie.

Le SCR du projet doit être projeté (par exemple Lambert-93, EPSG:2154) : toutes les coordonnées et mesures de la page sont exprimées dans ce SCR.

## Dans la page HTML

- **Navigation** : glisser pour déplacer, clic droit (ou Ctrl + glisser) pour tourner, molette pour zoomer. Les coordonnées X, Y, Z sous le curseur s'affichent en bas.
- **Coordonnées** : chaque clic relève un point (X, Y dans le SCR du projet, Z), avec sa hauteur au-dessus du terrain s'il est sur un bâtiment. Copie individuelle ou de tous les points en CSV.
- **Longueur** : longueur horizontale, 3D et suivant le terrain, dénivelé.
- **Hauteur** : entre deux points (par exemple pied et toit d'un bâtiment) : ΔZ, distance horizontale et inclinée, pente.
- **Surface** : surface horizontale, surface 3D du polygone, surface développée du terrain, périmètres.
- **Images géoréférencées** : ajoutez une image (JPEG, PNG, WebP…) avec son fichier de géoréférencement (`.jgw`, `.pgw`, `.tfw`, `.wld`, rotation comprise), par son emprise saisie, ou en cliquant deux coins sur la maquette. Les images sont drapées sur le relief.
- **Affichage** : exagération verticale, drapé, bâtiments, socle, étiquettes, vue de dessus, capture PNG.
- **Export GeoJSON** des mesures (SCR du projet) et **Enregistrer la page** : télécharge une copie de la page avec les mesures et les images ajoutées.

Raccourcis pendant une mesure : double-clic ou Entrée pour terminer, Retour arrière pour retirer le dernier point, Échap pour abandonner.

## Installation

Téléchargez le ZIP produit par GitHub Actions (onglet **Actions**, dernière exécution réussie, artefact `Maquette3D_HTML_v…`), puis dans QGIS : **Extensions › Installer/Gérer les extensions › Installer depuis un ZIP**.

Ou copiez le dossier `maquette3d` dans le dossier des extensions de votre profil QGIS (`…/profiles/default/python/plugins/`).

## Développement

```
maquette3d/            le plugin
  plugin.py            menu et barre d'outils
  export_dialog.py     fenêtre d'export
  map_tools.py         saisie de l'emprise (rectangle, polygone)
  exporter.py          extraction : relief, drapé, bâtiments, images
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

Tests Python : `python3 -m pytest tests` (les tests d'intégration nécessitent `python3-qgis`, par exemple sur Ubuntu : `apt install python3-qgis qgis-providers python3-gdal`).

## Licences

Plugin sous licence GPL v2 ou ultérieure (voir `LICENSE`). La visionneuse embarque [three.js](https://threejs.org) (licence MIT, voir `maquette3d/viewer/THREE_LICENSE.txt`).
