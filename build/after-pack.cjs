// Signature « ad hoc » de l'app Mac (gratuite, sans certificat Apple).
// Sans elle, macOS sur puce Apple (M1, M2…) refuse d'ouvrir l'app en la disant « endommagée ».
// Avec elle, macOS affiche seulement l'avertissement habituel, que l'on valide une fois
// dans Réglages Système > Confidentialité et sécurité > « Ouvrir quand même ».
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = context.packager.appInfo.productFilename + '.app';
  const appPath = path.join(context.appOutDir, appName);
  console.log('Signature ad hoc de', appPath);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
