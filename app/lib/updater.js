// Mises à jour : récupère la dernière version publiée sur GitHub et l'installe.
// - Windows : lance l'installateur en mode silencieux, qui rouvre l'app.
// - Mac : remplace l'app dans son dossier (Applications) puis la rouvre.
//   Le fichier étant téléchargé par l'app elle-même, macOS ne redemande pas « Ouvrir quand même ».
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const REPO = 'renbroly-design/podcastjustine';

function parseVersion(v) {
  return String(v || '').replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
}

function isNewer(remote, local) {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function assetMatcher(platform, arch) {
  if (platform === 'darwin') return (name) => name.endsWith(`-mac-${arch}.dmg`);
  if (platform === 'win32') return (name) => name.endsWith('-win-x64.exe');
  return () => false;
}

async function latestRelease(platform = process.platform, arch = process.arch) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AContreClicheStudio' },
    cache: 'no-store',
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub a répondu ${r.status}`);
  const data = await r.json();
  const match = assetMatcher(platform, arch);
  const asset = (data.assets || []).find((a) => match(a.name));
  return {
    version: String(data.tag_name || '').replace(/^v/i, ''),
    name: asset ? asset.name : null,
    url: asset ? asset.browser_download_url : null,
    size: asset ? asset.size : 0,
    page: data.html_url,
  };
}

async function download(info, destDir, onProgress) {
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, info.name);
  const part = dest + '.part';
  const r = await fetch(info.url, { headers: { 'User-Agent': 'AContreClicheStudio' } });
  if (!r.ok || !r.body) throw new Error(`Téléchargement impossible (${r.status})`);
  const total = Number(r.headers.get('content-length')) || info.size || 0;
  const fd = fs.openSync(part, 'w');
  let got = 0;
  let lastStep = -1;
  try {
    for await (const chunk of r.body) {
      fs.writeSync(fd, chunk);
      got += chunk.length;
      const step = total ? Math.floor((got / total) * 4) : -1;
      if (step !== lastStep && onProgress) { lastStep = step; onProgress(total ? got / total : 0); }
    }
  } finally {
    fs.closeSync(fd);
  }
  if (total && got !== total) throw new Error('Téléchargement incomplet');
  fs.renameSync(part, dest);
  return dest;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
  });
}

// Prépare l'installation. Renvoie une fonction à appeler juste avant de quitter l'app,
// ou { manual: true } si l'installation automatique est impossible (le fichier est alors ouvert).
async function prepareInstall(file) {
  if (process.platform === 'win32') {
    return {
      manual: false,
      launch: () => spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref(),
    };
  }
  if (process.platform === 'darwin') {
    const appPath = path.resolve(process.execPath, '..', '..', '..');
    let writable = appPath.endsWith('.app');
    try { fs.accessSync(path.dirname(appPath), fs.constants.W_OK); } catch (e) { writable = false; }
    if (!writable) return { manual: true };
    const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-maj-'));
    await run('hdiutil', ['attach', file, '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount]);
    const newApp = fs.readdirSync(mount).find((n) => n.endsWith('.app'));
    if (!newApp) {
      await run('hdiutil', ['detach', mount, '-quiet']).catch(() => {});
      return { manual: true };
    }
    const script = path.join(os.tmpdir(), `acc-maj-${Date.now()}.sh`);
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done`,
      `APP=${q(appPath)}`,
      `NEW=${q(path.join(mount, newApp))}`,
      'rm -rf "$APP.ancien"',
      'if mv "$APP" "$APP.ancien" && ditto "$NEW" "$APP"; then rm -rf "$APP.ancien"; else rm -rf "$APP"; mv "$APP.ancien" "$APP"; fi',
      `hdiutil detach ${q(mount)} -quiet`,
      'open "$APP"',
      `rm -f ${q(script)}`,
      '',
    ].join('\n'), { mode: 0o755 });
    return {
      manual: false,
      launch: () => spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref(),
    };
  }
  return { manual: true };
}

module.exports = { latestRelease, download, prepareInstall, isNewer, parseVersion, REPO };
