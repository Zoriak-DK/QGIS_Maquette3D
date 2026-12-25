// Langue de la page. Les textes sont écrits en français dans le code et dans
// template.html ; ce module donne leur traduction anglaise. La langue est celle de
// l'attribut <html lang>, écrit par le plugin selon la langue de QGIS.
//
// tr('… {x} …', { x }) traduit un texte et y insère des valeurs ; trn(n, un, plusieurs)
// choisit le singulier ou le pluriel. test/i18n.test.mjs vérifie que rien ne manque.
import { EN } from './en.js';

let lang = 'fr';

export function setLanguage(code) { lang = /^en\b/i.test(code || '') ? 'en' : 'fr'; }
export function language() { return lang; }

export function tr(text, values = {}) {
  const s = (lang === 'en' && EN[text]) || text;
  return s.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
}

export function trn(n, one, many, values = {}) { return tr(n > 1 ? many : one, { n, ...values }); }

/** Traduit les textes et infobulles écrits dans la page (sauf data-i18n="off"). */
export function translatePage(root) {
  if (lang === 'fr') return;
  const visit = (node) => {
    if (node.nodeType === 3) {
      const text = node.data.trim();
      if (text && EN[text]) node.data = node.data.replace(text, () => EN[text]);
      return;
    }
    if (node.nodeType !== 1 || /^(script|style)$/i.test(node.tagName) || node.dataset?.i18n === 'off') return;
    const title = node.getAttribute('title');
    if (title && EN[title]) node.setAttribute('title', EN[title]);
    node.childNodes.forEach(visit);
  };
  visit(root);
}
