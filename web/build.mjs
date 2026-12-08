// Construit maquette3d/viewer/viewer.js : three.js + la visionneuse, en un seul
// script IIFE minifié, embarqué tel quel dans chaque page HTML exportée.
import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  legalComments: 'inline',
  outfile: '../maquette3d/viewer/viewer.js',
});
copyFileSync('node_modules/three/LICENSE', '../maquette3d/viewer/THREE_LICENSE.txt');
console.log('viewer.js construit');
