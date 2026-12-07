// Tests de l'étape 9 : Chef assistant (recherche par le sens), publication YouTube (faux Google).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const root = path.join(__dirname, '..', '..');
const S = require(path.join(root, 'shared/assistant-search.js'));
const YT = require(path.join(root, 'app/lib/youtube.js'));

function corpus() {
  const src = fs.readFileSync(path.join(root, 'app/renderer/manual-content.js'), 'utf8');
  const MAN = new Function('navigator', src + ';return MANUAL_WIN;')({ platform: 'Win32' });
  const main = fs.readFileSync(path.join(root, 'app/main.js'), 'utf8');
  const cmds = [...main.matchAll(/label: ['"`]([^'"`]+)['"`],(?: accelerator: acc\('[^']+', '([^']+)'\),)? click: (?:postAction|menuAction)\('([^']+)'\)/g)]
    .map((m) => ({ id: 'cmd:' + m[3], kind: 'command', title: m[1], text: m[1] + (m[2] ? ' raccourci ' + m[2] : ''), action: m[3] }));
  return S.build(S.manualDocs(MAN).concat(cmds));
}

test('Chef assistant : comprend des questions posées autrement que dans le manuel', () => {
  const ix = corpus();
  const top = (q, n = 3) => S.search(ix, q).results.slice(0, n).map((r) => `${r.doc.title} ${r.doc.text}`).join(' || ');
  const cases = [
    ['je me suis trompé', /Annuler/],
    ['enlever les euh', /hésitation/i],
    ['raccourci pour exporter', /[Ee]xporter/],
    ['flouter le fond', /flou/i],
    ["l'app a planté pendant l'enregistrement", /arrêt|répar|suite/i],
    ['mettre la vidéo sur youtube', /YouTube/],
    ['comment inviter quelqu un', /[Ii]nvit/],
    ['déplacer la fenêtre sur l autre écran', /écran/i],
    ['faire un short pour tiktok', /TikTok|vertical|réseaux/i],
    ['supprmer le bruit', /bruit/i],
    ['comment couper un passage', /[Cc]oup/],
    ['plus fort', /[Vv]olume|[Nn]iveau/],
  ];
  for (const [q, re] of cases) assert.match(top(q), re, q);
  // Les accents, majuscules et fautes ne gênent pas.
  assert.match(top('SOUS TITRES'), /[Ss]ous-titres/);
  // Une question hors sujet ne donne pas une réponse « sûre ».
  assert.strictEqual(S.search(ix, 'recette de la tarte aux pommes').confident, false);
});

test('YouTube : connexion (navigateur simulé), envoi par morceaux, sous-titres, miniature', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-yt-'));
  const video = path.join(tmp, 'episode.mp4');
  fs.writeFileSync(video, Buffer.alloc(9 * 1024 * 1024 + 123, 7));
  const thumb = path.join(tmp, 'mini.jpg');
  fs.writeFileSync(thumb, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  let saved = { clientId: 'x.apps.googleusercontent.com', clientSecret: 'secret-de-test', refreshToken: '', channel: '' };
  const store = { get: () => saved, set: (p) => { saved = { ...saved, ...p }; } };
  const calls = [];
  let received = 0, captionBody = '';
  // Faux Google : jetons, chaîne, envoi reprenable, sous-titres, miniature.
  const fakeFetch = async (url, opts = {}) => {
    calls.push(`${opts.method || 'GET'} ${url.split('?')[0]}`);
    const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') { assert.ok(p.get('code_verifier')); assert.strictEqual(p.get('code'), 'CODE'); return json({ access_token: 'A1', refresh_token: 'R1', expires_in: 3600 }); }
      return json({ access_token: 'A2', expires_in: 3600 });
    }
    if (url.includes('/channels')) return json({ items: [{ snippet: { title: 'À contre clichés' } }] });
    if (url.includes('/upload/youtube/v3/videos')) { assert.match(opts.headers['x-upload-content-length'], /^\d+$/); return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } }); }
    if (url === 'https://upload.example/session') {
      const [a, b, total] = opts.headers['content-range'].match(/bytes (\d+)-(\d+)\/(\d+)/).slice(1).map(Number);
      assert.strictEqual(a, received);
      received = b + 1;
      return received < total ? new Response('', { status: 308, headers: { range: `bytes=0-${b}` } }) : json({ id: 'VID123' });
    }
    if (url.includes('/captions')) { captionBody = Buffer.from(opts.body).toString('utf8'); return json({ id: 'C1' }); }
    if (url.includes('/thumbnails/set')) return json({});
    return json({ error: { message: 'inconnu' } }, 404);
  };
  let opened = '';
  const yt = YT.create({ store, fetch: fakeFetch, openExternal: (u) => { opened = u; } });
  assert.deepStrictEqual(yt.status(), { configured: true, connected: false, channel: '' });
  const p = yt.connect({ timeoutMs: 5000 });
  await new Promise((r) => setTimeout(r, 100));
  const u = new URL(opened);
  assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('scope'), /youtube\.upload/);
  // Le « navigateur » revient sur l'adresse locale avec le code.
  const back = `${u.searchParams.get('redirect_uri')}?code=CODE&state=${u.searchParams.get('state')}`;
  const page = await new Promise((resolve) => http.get(back, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(d)); }));
  assert.match(page, /Connecté à YouTube/);
  const r = await p;
  assert.strictEqual(r.channel, 'À contre clichés');
  assert.strictEqual(saved.refreshToken, 'R1');
  const ratios = [];
  const up = await yt.upload({ file: video, title: 'Épisode 1', description: 'Chapitres :\n00:00 Début', privacy: 'unlisted', captions: '1\n00:00:00,000 --> 00:00:01,000\nBonjour\n', thumbnail: thumb }, (x) => ratios.push(x));
  assert.strictEqual(up.url, 'https://youtu.be/VID123');
  assert.deepStrictEqual(up.warnings, []);
  assert.strictEqual(received, 9 * 1024 * 1024 + 123);
  assert.ok(ratios.length === 2 && ratios[1] === 1);
  assert.match(captionBody, /"videoId":"VID123"/);
  assert.match(captionBody, /Bonjour/);
  assert.ok(calls.some((c) => c.includes('thumbnails/set')));
  // Annulation : l'envoi s'arrête proprement.
  received = 0;
  await assert.rejects(yt.upload({ file: video, title: 'x' }, () => {}, { canceled: true }), /annulé/);
  yt.disconnect();
  assert.strictEqual(yt.status().connected, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});
