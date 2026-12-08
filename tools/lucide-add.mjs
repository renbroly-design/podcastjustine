// Ajoute des icônes Lucide (licence ISC) à app/renderer/icons.js : node tools/lucide-add.mjs nom1 nom2…
import fs from 'node:fs';
const file = new URL('../app/renderer/icons.js', import.meta.url);
let src = fs.readFileSync(file, 'utf8');
for (const name of process.argv.slice(2)) {
  if (src.includes(`\n "${name}":`)) continue;
  const r = await fetch(`https://raw.githubusercontent.com/lucide-icons/lucide/main/icons/${name}.svg`);
  if (!r.ok) { console.error('introuvable :', name); continue; }
  const svg = await r.text();
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/\s*\n\s*/g, '').trim();
  src = src.replace(/\n};\nfunction icon/, `,\n "${name}": ${JSON.stringify(inner)}\n};\nfunction icon`);
  console.log('ajoutée :', name);
}
fs.writeFileSync(file, src);
