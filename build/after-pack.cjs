// Signature « ad hoc » de l'app Mac (gratuite, sans certificat Apple).
// Sans elle, macOS sur puce Apple (M1, M2…) refuse d'ouvrir l'app en la disant « endommagée ».
// Avec elle, macOS affiche seulement l'avertissement habituel, que l'on valide une fois
// dans Réglages Système > Confidentialité et sécurité > « Ouvrir quand même ».
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = context.packager.appInfo.productFilename + '.app';
  const appPath = path.join(context.appOutDir, appName);
  // FFmpeg est un programme à part, rangé dans les ressources : on le signe d'abord lui-même.
  const ffmpeg = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg');
  if (fs.existsSync(ffmpeg)) {
    console.log('Signature ad hoc de', ffmpeg);
    execFileSync('codesign', ['--force', '--sign', '-', ffmpeg], { stdio: 'inherit' });
  }
  // Moteur de transcription (whisper.cpp), lui aussi programme à part.
  for (const prog of ['whisper-cli', 'acc-devices']) {
    const f = path.join(appPath, 'Contents', 'Resources', 'whisper', prog);
    if (fs.existsSync(f)) {
      console.log('Signature ad hoc de', f);
      execFileSync('codesign', ['--force', '--sign', '-', f], { stdio: 'inherit' });
    }
  }
  console.log('Signature ad hoc de', appPath);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
