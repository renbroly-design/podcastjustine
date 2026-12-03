#!/usr/bin/env node
// Doublure de whisper-cli pour les tests : même options, même sortie JSON (-ojf).
'use strict';
const fs = require('fs');
const a = process.argv.slice(2);
const arg = (k) => a[a.indexOf(k) + 1];
if (!fs.existsSync(arg('-m')) || !fs.existsSync(arg('-f'))) { console.error('fichier absent'); process.exit(2); }
if (process.env.ACC_FAKE_ARGS) fs.appendFileSync(process.env.ACC_FAKE_ARGS, a.join(' ') + '\n');
if (process.env.ACC_FAKE_GPU_FAIL && !a.includes('-ng')) { console.error('ggml_vulkan: device lost'); process.exit(3); }
for (const p of [10, 50, 100]) process.stderr.write(`whisper_print_progress_callback: progress = ${p}%\n`);
const tok = (text, f, t, p = 0.9) => ({ text, timestamps: {}, offsets: { from: f, to: t }, id: 1, p, t_dtw: -1 });
const json = {
  systeminfo: '', model: {}, params: { language: arg('-l') }, result: { language: arg('-l') },
  transcription: [
    { timestamps: {}, offsets: { from: 500, to: 2600 }, text: ' Bonjour, euh, bienvenue dans le podcast.', tokens: [tok('[_BEG_]', 500, 500), tok(' Bonjour', 500, 1000), tok(',', 1000, 1050), tok(' euh', 1100, 1400), tok(',', 1400, 1420), tok(' bien', 1500, 1700), tok('venue', 1700, 1900), tok(' dans', 1900, 2050), tok(' le', 2050, 2150), tok(' podcast', 2150, 2500), tok('.', 2500, 2600), tok('[_TT_130]', 2600, 2600)] },
    { timestamps: {}, offsets: { from: 3000, to: 4500 }, text: ' Sous-titrage ST\' 501', tokens: [tok(' Sous', 3000, 3500, 0.2), tok('-titrage', 3500, 4000, 0.2), tok(' ST\' 501', 4000, 4500, 0.1)] },
  ],
};
fs.writeFileSync(arg('-of') + '.json', JSON.stringify(json));
