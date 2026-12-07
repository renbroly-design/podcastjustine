// Transforme docs/manuel.md en app/renderer/manual-content.js (manuel intégré, hors ligne).
// Markdown simple : « # partie », « ## section {#id} », paragraphes, listes « - » (et « - » en retrait), **gras**.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const Keys = createRequire(import.meta.url)('../shared/keys.js');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

export function build(md) {
  const sections = [];
  let part = '', cur = null, list = 0, para = [];
  const flushPara = () => { if (para.length && cur) cur.html.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const closeLists = (to = 0) => { while (list > to) { cur.html.push('</li></ul>'); list--; } };
  for (const raw of md.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    let m;
    if ((m = /^# (.+?)(?: \{#([\w-]+)\})?$/.exec(line))) { if (cur) { flushPara(); closeLists(); } part = m[1]; cur = null; continue; }
    if ((m = /^## (.+?) \{#([\w-]+)\}$/.exec(line))) {
      if (cur) { flushPara(); closeLists(); }
      cur = { id: m[2], title: m[1], part, html: [] };
      sections.push(cur);
      continue;
    }
    if (!cur) continue;
    if ((m = /^( *)- (.+)$/.exec(line))) {
      flushPara();
      const depth = Math.floor(m[1].length / 2) + 1;
      if (depth > list) { while (list < depth) { cur.html.push('<ul><li>'); list++; } } else { closeLists(depth); cur.html.push('</li><li>'); }
      cur.html.push(inline(m[2]));
      continue;
    }
    if (!line.trim()) { flushPara(); closeLists(); continue; }
    if (list) { cur.html.push(' ' + inline(line.trim())); continue; }
    para.push(line.trim());
  }
  if (cur) { flushPara(); closeLists(); }
  return sections.map((s) => {
    const html = s.html.join('').replace(/<ul><li><\/li><li>/g, '<ul><li>');
    return { id: s.id, title: s.title, part: s.part, html, text: html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim() };
  });
}

// Deux versions : Mac (Cmd, Option) et Windows (Ctrl, Alt) ; l'app choisit la sienne.
export function output(md) {
  const mac = build(Keys.adaptDoc(md, true)), win = build(Keys.adaptDoc(md, false));
  return '// Fichier créé par scripts/build-manual.mjs à partir de docs/manuel.md : ne pas modifier à la main.\n/* exported MANUAL */\n'
    + 'const MANUAL_MAC = ' + JSON.stringify(mac, null, 1) + ';\nconst MANUAL_WIN = ' + JSON.stringify(win, null, 1) + ';\n'
    + "const MANUAL = /^Mac/.test(navigator.platform || '') ? MANUAL_MAC : MANUAL_WIN;\n";
}

// Copie texte du manuel (fichier livré à côté de l'app), pour un système.
export function text(md, mac) {
  const out = ["À CONTRE CLICHÉS STUDIO — MANUEL D'UTILISATION (" + (mac ? 'MAC' : 'WINDOWS') + ')', '', "Ce manuel est aussi dans l'app : Aide › Manuel d'utilisation (F1 ouvre la bonne page).", ''];
  for (const l of Keys.adaptDoc(md, mac).split('\n')) {
    let m;
    if ((m = /^# (.+?)(?: \{#[\w-]+\})?$/.exec(l))) { const t = m[1].toUpperCase(); out.push('', '='.repeat(t.length), t, '='.repeat(t.length), ''); }
    else if ((m = /^## (.+?) \{#[\w-]+\}$/.exec(l))) { const t = m[1].toUpperCase(); out.push(t, '-'.repeat(t.length)); }
    else out.push(l.replace(/\*\*/g, ''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const md = fs.readFileSync(path.join(root, 'docs', 'manuel.md'), 'utf8');
  fs.writeFileSync(path.join(root, 'app', 'renderer', 'manual-content.js'), output(md));
  const dir = process.argv[2];
  if (dir) {
    fs.writeFileSync(path.join(dir, 'Manuel À contre clichés Studio - Windows.txt'), text(md, false));
    fs.writeFileSync(path.join(dir, 'Manuel À contre clichés Studio - Mac.txt'), text(md, true));
  }
  console.log('Manuel : ' + build(md).length + ' sections.');
}
