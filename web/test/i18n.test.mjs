// Traduction de la page : chaque texte français du code et du modèle a sa version anglaise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EN } from '../src/en.js';
import { language, setLanguage, tr, trn } from '../src/i18n.js';
import * as D from '../src/data.js';

const SRC = new URL('../src/', import.meta.url);
const TEMPLATE = readFileSync(new URL('../../maquette3d/viewer/template.html', import.meta.url), 'utf8');
const LITERAL = "'((?:[^'\\\\\\n]|\\\\.)*)'";
const unescape = (s) => s.replace(/\\(.)/g, '$1');
// Textes définis dans une constante ou choisis par une expression, traduits à l'affichage.
const ACCENT = /[À-ÖØ-öø-ÿŒœ«»]/;

function codeTexts() {
  const texts = new Set();
  for (const file of readdirSync(SRC).filter((f) => f.endsWith('.js') && !['en.js', 'i18n.js'].includes(f))) {
    const code = readFileSync(new URL(file, SRC), 'utf8').split('\n')
      .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
    for (const m of code.matchAll(new RegExp(`\\btr\\(${LITERAL}`, 'g'))) texts.add(unescape(m[1]));
    for (const m of code.matchAll(new RegExp(`\\btrn\\([^']*?${LITERAL}, ${LITERAL}`, 'g'))) {
      texts.add(unescape(m[1])); texts.add(unescape(m[2]));
    }
    // Un texte accentué est un texte affiché : il doit être traduisible où qu'il soit.
    for (const m of code.matchAll(new RegExp(LITERAL, 'g'))) if (ACCENT.test(m[1])) texts.add(unescape(m[1]));
  }
  return texts;
}

function templateTexts() {
  const texts = new Set();
  const body = TEMPLATE.slice(TEMPLATE.indexOf('<body')).replace(/<script[\s\S]*?<\/script>/g, '');
  const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  for (const m of body.matchAll(/\stitle="([^"]*)"/g)) texts.add(decode(m[1]));
  for (const m of body.matchAll(/>([^<]+)</g)) texts.add(decode(m[1]).trim());
  return texts;
}

test('tous les textes de la page sont traduits en anglais', () => {
  const same = /^(|[^A-Za-zÀ-ÿ]+|\.\w+|GeoJSON|X|Y|×[\d.]+|\{\{TITLE\}\})$/;
  const missing = [...codeTexts(), ...templateTexts()].filter((s) => !same.test(s) && !(s in EN));
  assert.deepEqual(missing, []);
});

test('les valeurs insérées sont les mêmes dans la traduction', () => {
  const fields = (s) => (s.match(/\{\w+\}/g) || []).sort();
  for (const [fr, en] of Object.entries(EN)) assert.deepEqual(fields(en), fields(fr), fr);
});

test('langue de la page, pluriels et points cardinaux', () => {
  assert.equal(language(), 'fr');
  assert.equal(trn(2, '{n} bâtiment', '{n} bâtiments'), '2 bâtiments');
  assert.match(D.fmtLon(-1.5), /O$/);
  setLanguage('en');
  assert.equal(trn(1, '{n} bâtiment', '{n} bâtiments'), '1 building');
  assert.equal(tr('« {name} » : {error}', { name: '$& {n}', error: 'x' }), '“$& {n}”: x');
  assert.match(D.fmtLon(-1.5), /W$/);
  setLanguage('de');
  assert.equal(language(), 'fr');
});
