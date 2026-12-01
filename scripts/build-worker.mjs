// Assemble le service Cloudflare en un seul fichier :
//  - worker/dist/worker.js           (pour les tests locaux avec wrangler)
//  - app/generated/worker-bundle.cjs (embarqué dans l'app, qui l'installe sur le compte de Justine)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const css = read('worker/guest/guest.css');
const scripts = ['shared/sdp.js', 'shared/mesh.js', 'shared/ducker.js', 'shared/leveler.js', 'shared/chat-ui.js', 'worker/guest/guest.js']
  .map((p) => `// ---- ${p} ----\n${read(p)}`)
  .join('\n')
  .replace(/<\/script/gi, '<\\/script');

const html = read('worker/guest/index.html')
  .replace('/*__CSS__*/', () => css)
  .replace('/*__SCRIPTS__*/', () => scripts);

const source = read('worker/src/worker.js');

// Filtre d'écoute pour la page invités : même module, moteur RNNoise chargé depuis jsDelivr.
const RNNOISE_VERSION = JSON.parse(read('node_modules/@shiguredo/rnnoise-wasm/package.json')).version;
const worklets = {
  'shim.js': read('shared/worklets/shim.js'),
  'denoise.js': read('shared/worklets/denoise.js').replace(
    "'../../app/vendor/rnnoise.js'",
    `'https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@${RNNOISE_VERSION}/dist/rnnoise.js'`,
  ),
};
if (!worklets['denoise.js'].includes('cdn.jsdelivr.net')) throw new Error('Import RNNoise introuvable dans denoise.js');

// Copie locale du moteur RNNoise pour l'app (filtre d'écoute en direct).
mkdirSync(join(root, 'app/vendor'), { recursive: true });
writeFileSync(join(root, 'app/vendor/rnnoise.js'), read('node_modules/@shiguredo/rnnoise-wasm/dist/rnnoise.js'));
const version = createHash('sha256').update(html).update(source).update(JSON.stringify(worklets)).digest('hex').slice(0, 12);
const importLine = "import { DurableObject } from 'cloudflare:workers';";
if (!source.includes(importLine)) throw new Error('Ligne import introuvable dans worker.js');

const bundle = source.replace(
  importLine,
  `${importLine}\nconst GUEST_HTML = ${JSON.stringify(html)};\nconst WORKER_VERSION = ${JSON.stringify(version)};\nconst WORKLETS = ${JSON.stringify(worklets)};`,
);

mkdirSync(join(root, 'worker/dist'), { recursive: true });
writeFileSync(join(root, 'worker/dist/worker.js'), bundle);
mkdirSync(join(root, 'app/generated'), { recursive: true });
writeFileSync(
  join(root, 'app/generated/worker-bundle.cjs'),
  `// Fichier généré par scripts/build-worker.mjs : ne pas modifier.\nmodule.exports = { version: ${JSON.stringify(version)}, code: ${JSON.stringify(bundle)} };\n`,
);
console.log(`Service assemblé (version ${version}, ${Math.round(bundle.length / 1024)} Ko).`);
