// Transforme docs/manuel.md en app/renderer/manual-content.js (manuel intégré, hors ligne).
// Markdown simple : « # partie », « ## section {#id} », paragraphes, listes « - » (et « - » en retrait), **gras**.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function output(md) {
  return '// Fichier créé par scripts/build-manual.mjs à partir de docs/manuel.md : ne pas modifier à la main.\n/* exported MANUAL */\nconst MANUAL = ' + JSON.stringify(build(md), null, 1) + ';\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const md = fs.readFileSync(path.join(root, 'docs', 'manuel.md'), 'utf8');
  fs.writeFileSync(path.join(root, 'app', 'renderer', 'manual-content.js'), output(md));
  console.log('Manuel : ' + build(md).length + ' sections.');
}
