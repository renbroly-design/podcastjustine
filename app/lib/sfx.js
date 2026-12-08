// Bibliothèque de bruitages : sons CC0 (domaine public) de BigSoundBank (Joseph Sardin).
// - Un paquet de base est livré avec l'app (dossier « bruitages » des ressources), utilisable
//   sans Internet ni compte ;
// - d'autres sons se téléchargent par catégorie depuis l'app, toujours sans compte ;
// - ses propres sons (Mixkit, Pixabay…) s'importent dans « Mes sons ».
// Tout est rangé dans le dossier de l'app (bruitages/) : catalogue.json + fichiers MP3.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SITE = 'https://bigsoundbank.com';
// Catégories utiles pour un podcast (code UCS de BigSoundBank → nom en français).
const CATEGORIES = [
  ['SWSH', 'Transitions (whoosh)'], ['UI', 'Interface'], ['BEEP', 'Bips'], ['BELL', 'Cloches et sonnettes'],
  ['TOON', 'Dessin animé'], ['CRWD', 'Foules et applaudissements'], ['HMN', 'Humain (rires, souffles…)'], ['VOX', 'Voix'],
  ['MUSC', 'Musical'], ['GAME', 'Jeux'], ['TOY', 'Jouets'], ['WHST', 'Sifflets'], ['ALRM', 'Alarmes'], ['CLOCK', 'Horloges'],
  ['COM', 'Téléphones et communications'], ['DOOR', 'Portes'], ['FEET', 'Pas'], ['PAPR', 'Papier'], ['OBJ', 'Objets'],
  ['GLAS', 'Verre'], ['FOOD', 'Cuisine et boissons'], ['WATR', 'Eau'], ['RAIN', 'Pluie'], ['WIND', 'Vent'], ['WTHR', 'Météo'],
  ['BIRD', 'Oiseaux'], ['ANML', 'Animaux'], ['AMB', 'Ambiances'], ['CMPT', 'Ordinateurs'], ['MACH', 'Machines'],
  ['VEH', 'Véhicules'], ['TRN', 'Trains'], ['FRWK', "Feux d'artifice"], ['SCI', 'Science-fiction'], ['ROBT', 'Robots'],
];
const CAT_NAME = Object.fromEntries(CATEGORIES);
CAT_NAME.MINE = 'Mes sons';

// Recherche en français : mots courants → mots anglais des titres BigSoundBank.
const FR = {
  applaudissement: 'applause clap', applaudissements: 'applause clap', bravo: 'applause cheer', rire: 'laugh', rires: 'laugh laughter', foule: 'crowd',
  porte: 'door', portes: 'door', pas: 'footstep steps walk', marche: 'walk steps', cloche: 'bell', sonnette: 'doorbell bell', sonnerie: 'ring ringtone',
  telephone: 'phone telephone', téléphone: 'phone telephone', horloge: 'clock tick', tictac: 'tick clock', 'tic-tac': 'tick clock', bip: 'beep', alarme: 'alarm',
  sifflet: 'whistle', pluie: 'rain', orage: 'thunder storm', tonnerre: 'thunder', vent: 'wind', eau: 'water', vague: 'wave sea', mer: 'sea wave', riviere: 'river stream',
  rivière: 'river stream', oiseau: 'bird', oiseaux: 'birds bird', chien: 'dog', chat: 'cat', vache: 'cow', coq: 'rooster', voiture: 'car', train: 'train', avion: 'plane aircraft',
  klaxon: 'horn', papier: 'paper', page: 'page paper', livre: 'book', verre: 'glass', bouteille: 'bottle', cafe: 'coffee', café: 'coffee', tasse: 'cup', cuisine: 'kitchen cooking',
  clavier: 'keyboard typing', ordinateur: 'computer', souris: 'mouse click', clic: 'click', transition: 'whoosh swoosh swish', whoosh: 'whoosh swoosh', souffle: 'breath blow',
  respiration: 'breath breathing', toux: 'cough', bisou: 'kiss', baiser: 'kiss', bebe: 'baby', bébé: 'baby', enfant: 'child kid', enfants: 'children kids', cri: 'scream shout',
  surprise: 'surprise', magie: 'magic sparkle', cartoon: 'cartoon toon', boing: 'boing spring', jeu: 'game', victoire: 'win victory', erreur: 'error wrong', gong: 'gong',
  tambour: 'drum', piano: 'piano', guitare: 'guitar', feu: 'fire', 'feux': 'fireworks fire', robot: 'robot', ambiance: 'ambience atmosphere', ville: 'city street', rue: 'street',
  foret: 'forest', forêt: 'forest', nuit: 'night', grillon: 'cricket', grillons: 'crickets', cuillere: 'spoon', cuillère: 'spoon', fourchette: 'fork', bouchon: 'cork pop',
  champagne: 'champagne cork', pop: 'pop', tiroir: 'drawer', fenetre: 'window', fenêtre: 'window', cle: 'key keys', clé: 'key keys', clefs: 'keys',
};
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

function create({ userDir, bundledDir, fetchImpl = globalThis.fetch, log = () => {} }) {
  const myDir = path.join(userDir, 'bruitages');
  const catFile = path.join(myDir, 'catalogue.json');
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };

  function list() {
    const out = [];
    const add = (dir, read) => {
      const c = readJson(path.join(dir, 'catalogue.json'), { sounds: [] });
      for (const s of c.sounds || []) {
        const file = path.join(dir, s.file);
        if (fs.existsSync(file)) out.push({ ...s, file, bundled: read, catName: CAT_NAME[s.cat] || s.cat });
      }
    };
    if (bundledDir && fs.existsSync(bundledDir)) add(bundledDir, true);
    if (fs.existsSync(myDir)) add(myDir, false);
    // Un même son (même numéro BigSoundBank) n'apparaît qu'une fois.
    const seen = new Set();
    return out.filter((s) => { const k = s.id ? 'b' + s.id : s.file; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  function search(q, cat) {
    const all = list().filter((s) => !cat || s.cat === cat);
    const words = norm(q).split(/[\s,;]+/).filter((w) => w.length > 1);
    if (!words.length) return all.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    const scored = [];
    for (const s of all) {
      const hay = norm(`${s.name} ${s.catName} ${s.tags || ''}`);
      let score = 0;
      for (const w of words) {
        const alts = [w, ...(FR[w] ? FR[w].split(' ') : [])];
        if (alts.some((a) => hay.includes(a))) score += 1;
      }
      if (score) scored.push({ s, score });
    }
    return scored.sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name, 'fr')).map((x) => x.s);
  }

  // Titres et numéros des sons d'une page de recherche BigSoundBank (liens « …-sNNNN.html »).
  function parseSearch(html) {
    const out = new Map();
    for (const m of String(html).matchAll(/href=["'](?:https?:\/\/(?:www\.)?bigsoundbank\.com)?\/(?:[a-z]{2}\/)?([a-z0-9-]+)-s(\d{3,5})\.html["'][^>]*>([^<]{0,120})/gi)) {
      const id = m[2].padStart(4, '0');
      const text = m[3].replace(/\s+/g, ' ').trim();
      const fromSlug = m[1].replace(/-/g, ' ');
      if (!out.has(id) || (text && !out.get(id).text)) out.set(id, { id, text, slug: fromSlug });
    }
    return [...out.values()].map((x) => ({ id: x.id, name: (x.text && x.text.length > 2 ? x.text : x.slug).replace(/^\w/, (c) => c.toUpperCase()) }));
  }

  async function categorySounds(cat) {
    const r = await fetchImpl(`${SITE}/search?CatID=${encodeURIComponent(cat)}`, { headers: { 'user-agent': 'AContreClichesStudio/1.0' } });
    if (!r.ok) throw new Error(`BigSoundBank ne répond pas (${r.status}).`);
    return parseSearch(await r.text());
  }

  // Télécharge les sons d'une catégorie (au plus « max ») dans le dossier de l'app.
  async function downloadCategory(cat, { max = 40, onProgress } = {}) {
    if (!CAT_NAME[cat]) throw new Error('Catégorie inconnue.');
    const found = (await categorySounds(cat)).slice(0, max);
    if (!found.length) throw new Error('Aucun son trouvé pour cette catégorie (le site a peut-être changé).');
    fs.mkdirSync(path.join(myDir, cat), { recursive: true });
    const c = readJson(catFile, { sounds: [] });
    const have = new Set([...list().map((s) => s.id)]);
    let n = 0, i = 0;
    for (const s of found) {
      i++;
      if (onProgress) onProgress(i / found.length);
      if (have.has(s.id)) continue;
      const r = await fetchImpl(`${SITE}/UPLOAD/mp3/${s.id}.mp3`, { headers: { 'user-agent': 'AContreClichesStudio/1.0' } });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 1000) continue;
      const rel = path.join(cat, `${s.id}.mp3`);
      fs.writeFileSync(path.join(myDir, rel), buf);
      c.sounds.push({ id: s.id, name: s.name, cat, file: rel, source: 'BigSoundBank', licence: 'CC0' });
      n++;
    }
    fs.mkdirSync(myDir, { recursive: true });
    fs.writeFileSync(catFile, JSON.stringify(c, null, 1));
    log(`bruitages : ${n} son(s) téléchargé(s) (${CAT_NAME[cat]})`);
    return { added: n, total: found.length };
  }

  // Ses propres sons (déjà libres de droits) : copiés dans « Mes sons ».
  function importFiles(files) {
    fs.mkdirSync(path.join(myDir, 'MINE'), { recursive: true });
    const c = readJson(catFile, { sounds: [] });
    let n = 0;
    for (const f of files) {
      const ext = path.extname(f), base = path.basename(f, ext);
      let rel = path.join('MINE', base + ext);
      for (let k = 2; fs.existsSync(path.join(myDir, rel)); k++) rel = path.join('MINE', `${base} ${k}${ext}`);
      fs.copyFileSync(f, path.join(myDir, rel));
      c.sounds.push({ name: base, cat: 'MINE', file: rel, source: 'import' });
      n++;
    }
    fs.writeFileSync(catFile, JSON.stringify(c, null, 1));
    return n;
  }

  return { list, search, parseSearch, categorySounds, downloadCategory, importFiles, dir: myDir };
}

module.exports = { create, CATEGORIES, CAT_NAME, FR, norm };
