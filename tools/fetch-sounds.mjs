// Paquet de bruitages livré avec l'app (CI) : sons CC0 de BigSoundBank, quelques-uns par
// catégorie utile pour un podcast. Rangés dans vendor/bruitages (copié dans les ressources).
// Un échec réseau n'empêche pas la construction : l'app propose alors de télécharger les sons.
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SFX = require('../app/lib/sfx.js');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'vendor');
fs.mkdirSync(out, { recursive: true });
const lib = SFX.create({ userDir: out, bundledDir: null, log: console.log });
const PER = { SWSH: 13, UI: 8, BEEP: 10, BELL: 10, TOON: 14, CRWD: 12, HMN: 12, MUSC: 10, GAME: 10, TOY: 6, WHST: 6, ALRM: 6, CLOCK: 6, COM: 10, DOOR: 8, FEET: 6, PAPR: 8, OBJ: 6, GLAS: 6, FOOD: 8, WATR: 6, RAIN: 4, WIND: 4, BIRD: 6, ANML: 8, AMB: 8, CMPT: 6, FRWK: 4 };
let total = 0;
for (const [cat, max] of Object.entries(PER)) {
  try { const r = await lib.downloadCategory(cat, { max }); total += r.added; console.log(`${cat} : ${r.added}`); } catch (e) { console.log(`${cat} : échec (${e.message})`); }
}
console.log(`Bruitages livrés : ${total}`);
