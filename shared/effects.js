// Bibliothèques d'effets (comme dans After Effects), en trois parties bien séparées :
//  - VideoFx : effets vidéo faits par FFmpeg (couleur, style, flou, caméra, lumière, temps, cadre, 3D) ;
//  - AnimFx : éléments animés et titres 3D, dessinés par l'app (particules, three.js) puis incrustés ;
//  - AudioFx : effets sur le son (voix, espace, style), calculés par le moteur de son de l'app.
// Chaque effet a un nom clair, une description lue au lecteur d'écran et ses réglages.
// Les effets vidéo donnent un petit graphe FFmpeg : {IN} et {OUT} sont l'entrée et la sortie,
// {a}, {b}… des étiquettes internes (rendues uniques par le moteur).
/* exported EffectsLib */
'use strict';
const EffectsLib = (() => {
  const num = (x) => (Math.round(x * 10000) / 10000).toString();
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const hex = (c, def) => { const s = String(c || def || '#ffffff').replace(/[^#0-9a-fA-F]/g, ''); return /^#[0-9a-fA-F]{6}$/.test(s) ? s : def || '#ffffff'; };
  const ffc = (c) => '0x' + hex(c).slice(1);
  const lin = (chain) => `{IN}${chain}{OUT}`;

  // Réglages réutilisés.
  const R = (k, label, min, max, def, step = 1, unit = '') => ({ type: 'range', k, label, min, max, def, step, unit });
  const S = (k, label, options, def) => ({ type: 'select', k, label, options, def: def === undefined ? options[0][0] : def });
  const C = (k, label, def) => ({ type: 'color', k, label, def });
  const TX = (k, label, def) => ({ type: 'text', k, label, def });
  const val = (item, P, k) => { const p = (item.params || []).find((x) => x.k === k); const v = P && P[k] !== undefined && P[k] !== '' ? P[k] : p ? p.def : undefined; return p && p.type === 'range' ? clamp(+v, p.min, p.max) : v; };

  // ---------- 3D : coins d'une image qui tourne dans l'espace (pour le filtre « perspective ») ----------
  // Point (x, y, z0) relatif au centre de rotation ; rotation ty autour de l'axe vertical, puis tx
  // autour de l'axe horizontal ; recul zc ; projection avec la focale f. Renvoie [X, Y] (expressions).
  function corner3d(x, y, z0, ty, tx, zc, f, cx, cy) {
    const x1 = `(${num(x)}*cos(${ty})+${num(z0)}*sin(${ty}))`;
    const z1 = `(${num(-x)}*sin(${ty})+${num(z0)}*cos(${ty}))`;
    const y2 = `(${num(y)}*cos(${tx})-${z1}*sin(${tx}))`;
    const z2 = `(${num(y)}*sin(${tx})+${z1}*cos(${tx}))`;
    const k = `(${num(f)}/(${num(f)}+${z2}+(${zc})))`;
    return [`${num(cx)}+${x1}*${k}`, `${num(cy)}+${y2}*${k}`];
  }
  // Filtre « perspective » qui place l'image (W×H, bordée de 4 px transparents) sur le quadrilatère
  // de l'image tournée. ty, tx, zc : expressions du temps (variable « in », numéro d'image).
  function perspective3d(W, H, ty, tx, zc, { z0 = 0, f = W * 1.6 } = {}) {
    const cx = W / 2 + 4, cy = H / 2 + 4;
    const pts = [[-W / 2, -H / 2], [W / 2, -H / 2], [-W / 2, H / 2], [W / 2, H / 2]].map(([x, y]) => corner3d(x, y, z0, ty, tx, zc, f, cx, cy));
    const o = pts.map(([X, Y], i) => `x${i}='${X}':y${i}='${Y}'`).join(':');
    return `format=yuva420p,pad=${W + 8}:${H + 8}:4:4:color=black@0,perspective=${o}:sense=destination:eval=frame:interpolation=linear,crop=${W}:${H}:4:4`;
  }
  const ease = (T, d) => `(clip(${T}/${num(d)},0,1)*clip(${T}/${num(d)},0,1)*(3-2*clip(${T}/${num(d)},0,1)))`;
  // Fond derrière une image en 3D : noir ou la vidéo floutée.
  function behind3d(P, item, W, H, fps, len) {
    return val(item, P, 'bg') === 'blur' ? '{IN}split{s}{f}; {s}gblur=sigma=30,eq=brightness=-0.12{bg};' : `{IN}null{f}; color=c=black:s=${W}x${H}:r=${fps}:d=${num(len + 0.2)},format=yuv420p{bg};`;
  }
  const BG3D = S('bg', 'Fond derrière', [['black', 'Noir'], ['blur', 'La vidéo floutée']], 'blur');

  // ---------- Effets vidéo ----------
  // needs : filtres FFmpeg nécessaires (l'effet n'est proposé que si le FFmpeg de l'ordinateur les a).
  // maskable : peut être limité à la personne ou au fond (détourage).
  const V = [
    ['Couleur et étalonnage', [
      { id: 'cinema', name: 'Look cinéma', desc: 'contraste doux, ombres bleutées et lumières chaudes, comme au cinéma', needs: ['eq', 'colorbalance'], maskable: true,
        build: () => lin('eq=contrast=1.08:saturation=0.92,colorbalance=rs=-0.04:bs=0.07:rh=0.07:bh=-0.05') },
      { id: 'tealorange', name: 'Teal & orange', desc: 'ombres bleu-vert et peau orangée, le look des films d’action', needs: ['colorbalance', 'eq'], maskable: true,
        params: [R('k', 'Force', 10, 100, 60, 5, ' %')],
        build: (P, c, it) => { const k = val(it, P, 'k') / 100; return lin(`colorbalance=rs=${num(-0.2 * k)}:gs=${num(-0.03 * k)}:bs=${num(0.2 * k)}:rh=${num(0.18 * k)}:gh=${num(0.03 * k)}:bh=${num(-0.18 * k)},eq=saturation=${num(1 + 0.25 * k)}`); } },
      { id: 'warm', name: 'Chaud', desc: 'image plus chaude, tons dorés', needs: ['colortemperature'], maskable: true,
        params: [R('k', 'Force', 10, 100, 50, 5, ' %')], build: (P, c, it) => lin(`colortemperature=temperature=${Math.round(6500 - val(it, P, 'k') * 30)}`) },
      { id: 'cold', name: 'Froid', desc: 'image plus froide, tons bleutés', needs: ['colortemperature'], maskable: true,
        params: [R('k', 'Force', 10, 100, 50, 5, ' %')], build: (P, c, it) => lin(`colortemperature=temperature=${Math.round(6500 + val(it, P, 'k') * 60)}`) },
      { id: 'vintage', name: 'Vintage', desc: 'couleurs passées et légèrement jaunies, comme une vieille photo', needs: ['curves', 'noise'], maskable: true,
        build: () => lin('curves=preset=vintage,noise=alls=6:allf=t') },
      { id: 'sepia', name: 'Sépia', desc: 'image brune comme une photo ancienne', needs: ['colorchannelmixer'], maskable: true,
        build: () => lin('colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131') },
      { id: 'bw', name: 'Noir et blanc', desc: 'image sans couleurs', needs: ['hue'], maskable: true, build: () => lin('hue=s=0') },
      { id: 'bwhard', name: 'Noir et blanc contrasté', desc: 'noir et blanc avec des noirs profonds, style reportage', needs: ['hue', 'eq'], maskable: true, build: () => lin('hue=s=0,eq=contrast=1.45:brightness=-0.03') },
      { id: 'duotone', name: 'Bichromie (duotone)', desc: 'image en deux couleurs : les ombres et les lumières', needs: ['hue', 'lutrgb'], maskable: true,
        params: [C('c1', 'Couleur des ombres', '#1b1464'), C('c2', 'Couleur des lumières', '#ff7a59')],
        build: (P, c, it) => { const a = hex(val(it, P, 'c1')), b = hex(val(it, P, 'c2')); const ch = (i) => [parseInt(a.substr(1 + i * 2, 2), 16), parseInt(b.substr(1 + i * 2, 2), 16)]; const [r, g, bl] = [0, 1, 2].map(ch); return lin(`format=rgb24,hue=s=0,lutrgb=r='${r[0]}+val*${num((r[1] - r[0]) / 255)}':g='${g[0]}+val*${num((g[1] - g[0]) / 255)}':b='${bl[0]}+val*${num((bl[1] - bl[0]) / 255)}'`); } },
      { id: 'adjust', name: 'Luminosité, contraste et saturation', desc: 'réglage simple de la luminosité, du contraste et des couleurs', needs: ['eq'], maskable: true,
        params: [R('b', 'Luminosité', -50, 50, 0, 1), R('ct', 'Contraste', -50, 50, 10, 1), R('s', 'Saturation (couleurs)', -100, 100, 15, 1)],
        build: (P, c, it) => lin(`eq=brightness=${num(val(it, P, 'b') / 200)}:contrast=${num(1 + val(it, P, 'ct') / 100)}:saturation=${num(1 + val(it, P, 's') / 100)}`) },
      { id: 'crossprocess', name: 'Développement croisé', desc: 'couleurs saturées et décalées, effet pellicule mal développée', needs: ['curves'], maskable: true, build: () => lin('curves=preset=cross_process') },
      { id: 'faded', name: 'Couleurs délavées', desc: 'noirs éclaircis et couleurs douces, style mode', needs: ['curves', 'eq'], maskable: true, build: () => lin("curves=all='0/0.12 0.5/0.52 1/0.95',eq=saturation=0.7") },
      { id: 'negative', name: 'Négatif', desc: 'couleurs inversées, comme un négatif photo', needs: ['negate'], maskable: true, build: () => lin('negate') },
      { id: 'lut', name: 'LUT importée (.cube)', desc: 'étalonnage tout fait importé depuis un fichier .cube', needs: ['lut3d'], maskable: true,
        params: [{ type: 'file', k: 'file', label: 'Fichier .cube', accept: ['cube', '3dl'] }],
        build: (P) => (P && P.filePath ? lin(`lut3d=file='${String(P.filePath).replace(/\\/g, '/').replace(/'/g, '')}'`) : lin('null')) },
    ]],
    ['Stylisation', [
      { id: 'grain', name: 'Grain de film', desc: 'léger grain animé, comme une pellicule', needs: ['noise'], maskable: true,
        params: [R('k', 'Grain', 5, 60, 18)], build: (P, c, it) => lin(`noise=alls=${val(it, P, 'k')}:allf=t`) },
      { id: 'vignette', name: 'Vignette', desc: 'coins assombris qui attirent le regard au centre', needs: ['vignette'], maskable: false,
        params: [R('k', 'Force', 10, 100, 50, 5, ' %')], build: (P, c, it) => lin(`vignette=angle=${num(0.25 + val(it, P, 'k') / 100 * 0.6)}`) },
      { id: 'vhs', name: 'VHS rétro', desc: 'couleurs qui bavent, grain et flou, comme une vieille cassette', needs: ['chromashift', 'noise', 'gblur', 'eq'], maskable: false,
        build: (P, c) => lin(`chromashift=cbh=${Math.round(c.W / 240)}:crh=${-Math.round(c.W / 240)},gblur=sigma=0.8,eq=saturation=1.35:contrast=1.05,noise=alls=14:allf=t`) },
      { id: 'glitch', name: 'Glitch', desc: 'image numérique qui se dédouble en couleurs et scintille', needs: ['rgbashift', 'noise'], maskable: false,
        params: [R('k', 'Force', 10, 100, 50, 5, ' %')],
        build: (P, c, it) => { const k = Math.round(c.W / 100 * val(it, P, 'k') / 50); return lin(`rgbashift=rh=${-k}:bh=${k}:gv=${Math.round(k / 2)},noise=c0s=${Math.round(val(it, P, 'k') / 3)}:allf=t+u`); } },
      { id: 'chroma', name: 'Aberration chromatique', desc: 'contours rouges et bleus décalés, comme un objectif imparfait', needs: ['rgbashift'], maskable: false,
        params: [R('k', 'Décalage', 1, 20, 4)], build: (P, c, it) => { const k = Math.round(val(it, P, 'k') * c.W / 1280); return lin(`rgbashift=rh=${-k}:bh=${k}`); } },
      { id: 'pixelize', name: 'Pixelisation', desc: 'image en gros carrés, par exemple pour cacher un visage', needs: ['pixelize'], maskable: true,
        params: [R('k', 'Taille des carrés', 4, 64, 16)], build: (P, c, it) => lin(`pixelize=width=${val(it, P, 'k')}:height=${val(it, P, 'k')}`) },
      { id: 'posterize', name: 'Postérisation', desc: 'couleurs en aplats, comme une affiche', needs: ['lutrgb'], maskable: true,
        params: [R('k', 'Nombre de teintes', 2, 8, 4)], build: (P, c, it) => { const n = val(it, P, 'k'); const s = num(256 / n); const e = `floor(val/${s})*${s}+${num(128 / n)}`; return lin(`format=rgb24,lutrgb=r='${e}':g='${e}':b='${e}'`); } },
      { id: 'cartoon', name: 'Dessin animé', desc: 'contours marqués et couleurs en aplats', needs: ['edgedetect'], maskable: true, build: () => lin('edgedetect=mode=colormix:low=0.05:high=0.15') },
      { id: 'sketch', name: 'Croquis au crayon', desc: 'traits sombres sur fond blanc, comme un dessin', needs: ['edgedetect', 'negate'], maskable: true, build: () => lin('edgedetect=low=0.06:high=0.18,negate') },
      { id: 'mirrorsplit', name: 'Kaléidoscope miroir', desc: "la moitié gauche de l'image se reflète à droite", needs: ['crop', 'hflip', 'hstack'], maskable: false,
        build: (P, c) => `{IN}crop=${Math.floor(c.W / 4) * 2}:${c.H}:0:0,split{l}{r}; {r}hflip{r2}; {l}{r2}hstack=inputs=2,scale=${c.W}:${c.H}{OUT}` },
    ]],
    ['Flou et netteté', [
      { id: 'blur', name: 'Flou', desc: 'image floue (par exemple pour cacher un décor)', needs: ['gblur'], maskable: true,
        params: [R('k', 'Force', 1, 60, 12)], build: (P, c, it) => lin(`gblur=sigma=${num(val(it, P, 'k') * c.H / 720)}`) },
      { id: 'dblur', name: 'Flou de mouvement', desc: "image qui file dans une direction, sensation de vitesse", needs: ['dblur'], maskable: true,
        params: [R('k', 'Force', 2, 60, 15), R('a', 'Direction', 0, 180, 0, 15, '°')], build: (P, c, it) => lin(`dblur=angle=${val(it, P, 'a')}:radius=${num(val(it, P, 'k') * c.H / 720)}`) },
      { id: 'sharpen', name: 'Netteté', desc: 'détails plus nets', needs: ['unsharp'], maskable: true,
        params: [R('k', 'Force', 10, 100, 40, 5, ' %')], build: (P, c, it) => lin(`unsharp=5:5:${num(val(it, P, 'k') / 50)}:5:5:0`) },
      { id: 'softskin', name: 'Peau adoucie', desc: 'lisse légèrement la peau en gardant les contours', needs: ['bilateral'], maskable: true,
        params: [R('k', 'Force', 10, 100, 40, 5, ' %')], build: (P, c, it) => lin(`bilateral=sigmaS=${num(2 + val(it, P, 'k') / 15)}:sigmaR=${num(0.03 + val(it, P, 'k') / 1000)}`) },
      { id: 'dreamy', name: 'Rêve (flou lumineux)', desc: 'halo doux et lumineux autour des formes', needs: ['gblur', 'blend'], maskable: false,
        build: (P, c) => `{IN}format=gbrp,split{a}{b}; {b}gblur=sigma=${num(14 * c.H / 720)}{g}; {a}{g}blend=all_mode=screen:all_opacity=0.6,format=yuv420p{OUT}` },
    ]],
    ['Mouvement de caméra', [
      { id: 'zoomin', name: 'Zoom avant lent', desc: "la caméra s'approche doucement", needs: ['perspective'], maskable: false,
        params: [R('k', 'Grossissement', 5, 60, 20, 5, ' %')],
        build: (P, c, it) => zoomGraph(c, `(1+${num(val(it, P, 'k') / 100)}*clip(in/${num(c.fps * Math.max(0.1, c.len))},0,1))`) },
      { id: 'zoomout', name: 'Zoom arrière lent', desc: "la caméra s'éloigne doucement", needs: ['perspective'], maskable: false,
        params: [R('k', 'Grossissement de départ', 5, 60, 20, 5, ' %')],
        build: (P, c, it) => zoomGraph(c, `(1+${num(val(it, P, 'k') / 100)}*(1-clip(in/${num(c.fps * Math.max(0.1, c.len))},0,1)))`) },
      { id: 'punch', name: 'Coup de zoom', desc: 'zoom rapide sur une phrase forte, puis on reste serré', needs: ['perspective'], maskable: false,
        params: [R('k', 'Grossissement', 10, 80, 30, 5, ' %')],
        build: (P, c, it) => zoomGraph(c, `(1+${num(val(it, P, 'k') / 100)}*${ease(`(in/${c.fps})`, 0.18)})`) },
      { id: 'shake', name: 'Tremblement', desc: 'la caméra tremble, comme un séisme ou une caméra à l’épaule', needs: ['perspective'], maskable: false,
        params: [R('k', 'Force', 5, 100, 35, 5, ' %')],
        build: (P, c, it) => { const a = num(c.W * 0.012 * val(it, P, 'k') / 50); const T = `(in/${c.fps})`; return zoomGraph(c, '1.06', `${a}*(sin(${T}*41)+0.6*sin(${T}*23+1))`, `${a}*(sin(${T}*37+2)+0.6*sin(${T}*29))`); } },
      { id: 'sway', name: 'Légère rotation', desc: "l'image se balance doucement", needs: ['perspective'], maskable: false,
        params: [R('k', 'Angle', 1, 10, 3, 1, '°')],
        build: (P, c, it) => zoomGraph(c, '1.1', '0', '0', `(${num(val(it, P, 'k') * Math.PI / 180)}*sin(in/${c.fps}*1.6))`) },
      { id: 'mirror', name: 'Miroir', desc: "l'image est retournée de gauche à droite", needs: ['hflip'], maskable: false, build: () => lin('hflip') },
      { id: 'upside', name: "À l'envers", desc: "l'image est retournée de haut en bas", needs: ['vflip'], maskable: false, build: () => lin('vflip') },
    ]],
    ['Lumière', [
      { id: 'glow', name: 'Lueur', desc: 'les zones claires rayonnent', needs: ['gblur', 'blend'], maskable: true,
        params: [R('k', 'Force', 10, 100, 50, 5, ' %')],
        build: (P, c, it) => `{IN}format=gbrp,split{a}{b}; {b}gblur=sigma=${num(10 * c.H / 720)},eq=brightness=0.04{g}; {a}{g}blend=all_mode=screen:all_opacity=${num(val(it, P, 'k') / 100)},format=yuv420p{OUT}` },
      { id: 'flash', name: 'Flash blanc', desc: "l'image part du blanc, comme un flash d'appareil photo", needs: ['fade'], maskable: false,
        params: [R('k', 'Durée', 0.1, 1.5, 0.4, 0.1, ' s')], build: (P, c, it) => lin(`fade=t=in:st=0:d=${num(val(it, P, 'k'))}:color=white`) },
      { id: 'leaks', name: 'Fuites de lumière', desc: 'taches de lumière chaude qui traversent l’image, comme une pellicule', needs: ['gradients', 'blend'], maskable: false,
        params: [C('c', 'Couleur', '#ff8a3c'), R('k', 'Force', 10, 100, 55, 5, ' %')],
        build: (P, c, it) => `{IN}format=gbrp{a}; gradients=s=${c.W}x${c.H}:r=${c.fps}:d=${num(c.len + 0.2)}:c0=${ffc(val(it, P, 'c'))}:c1=0x000000:c2=${ffc(val(it, P, 'c'))}:c3=0x000000:nb_colors=4:speed=0.012,format=gbrp{g}; {a}{g}blend=all_mode=screen:all_opacity=${num(val(it, P, 'k') / 100)}:shortest=1,format=yuv420p{OUT}` },
      { id: 'bright', name: 'Surexposition', desc: 'image très lumineuse, presque éblouissante', needs: ['eq'], maskable: true,
        params: [R('k', 'Force', 10, 100, 40, 5, ' %')], build: (P, c, it) => lin(`eq=brightness=${num(val(it, P, 'k') / 400)}:contrast=${num(1 - val(it, P, 'k') / 400)}:gamma=${num(1 + val(it, P, 'k') / 100)}`) },
      { id: 'night', name: 'Nuit', desc: 'image sombre et bleutée, comme filmée de nuit', needs: ['eq', 'colortemperature'], maskable: true,
        build: () => lin('eq=brightness=-0.12:saturation=0.55:gamma=0.8,colortemperature=temperature=11000') },
    ]],
    ['Temps', [
      { id: 'freeze', name: 'Arrêt sur image', desc: "l'image se fige pendant toute la durée de l'effet (le son continue)", needs: ['loop', 'select'], maskable: false, maxLen: 120,
        build: (P, c) => lin(`select='eq(n,0)',loop=loop=-1:size=1:start=0,setpts=N/${c.fps}/TB,fps=${c.fps},trim=duration=${num(c.len)}`) },
      { id: 'reverse', name: "Lecture à l'envers", desc: "l'image est jouée à l'envers (le son continue normalement)", needs: ['reverse'], maskable: false, maxLen: 20, build: () => lin('reverse') },
      { id: 'trails', name: 'Écho visuel (traînées)', desc: 'les mouvements laissent des traînées derrière eux', needs: ['lagfun'], maskable: false,
        params: [R('k', 'Longueur des traînées', 10, 98, 85, 1, ' %')], build: (P, c, it) => lin(`format=gbrp,lagfun=decay=${num(val(it, P, 'k') / 100)},format=yuv420p`) },
      { id: 'stutter', name: 'Saccades', desc: 'image qui avance par à-coups (moins d’images par seconde)', needs: ['fps'], maskable: false,
        params: [R('k', 'Images par seconde', 2, 15, 6)], build: (P, c, it) => lin(`fps=${val(it, P, 'k')},fps=${c.fps}`) },
    ]],
    ['Cadre', [
      { id: 'letterbox', name: 'Bandes cinéma', desc: "bandes noires en haut et en bas, format cinéma", needs: ['drawbox'], maskable: false,
        params: [R('k', 'Hauteur des bandes', 4, 20, 11, 1, ' %')], build: (P, c, it) => { const h = Math.round(c.H * val(it, P, 'k') / 100); return lin(`drawbox=x=0:y=0:w=iw:h=${h}:c=black:t=fill,drawbox=x=0:y=ih-${h}:w=iw:h=${h}:c=black:t=fill`); } },
      { id: 'border', name: 'Bordure', desc: "un cadre de couleur autour de l'image", needs: ['drawbox'], maskable: false,
        params: [C('c', 'Couleur', '#ffffff'), R('k', 'Épaisseur', 1, 10, 3, 1, ' %')], build: (P, c, it) => lin(`drawbox=x=0:y=0:w=iw:h=ih:c=${ffc(val(it, P, 'c'))}:t=${Math.max(2, Math.round(c.H * val(it, P, 'k') / 100))}`) },
      { id: 'floating', name: 'Cadre flottant', desc: "l'image réduite au centre, sur la même vidéo floutée", needs: ['gblur', 'overlay', 'scale'], maskable: false,
        params: [R('k', 'Taille', 50, 95, 78, 1, ' %')],
        build: (P, c, it) => { const w = Math.round(c.W * val(it, P, 'k') / 200) * 2; return `{IN}split{a}{b}; {b}gblur=sigma=${num(25 * c.H / 720)},eq=brightness=-0.1{bg}; {a}scale=${w}:-2{s}; {bg}{s}overlay=x=(W-w)/2:y=(H-h)/2{OUT}`; } },
      { id: 'polaroid', name: 'Photo instantanée', desc: 'image dans un cadre blanc légèrement penché, comme un Polaroid', needs: ['pad', 'rotate', 'overlay'], maskable: false,
        build: (P, c) => { const w = Math.round(c.W * 0.62 / 2) * 2, h = Math.round(c.H * 0.62 / 2) * 2, m = Math.round(c.H * 0.03); return `{IN}split{a}{b}; {b}gblur=sigma=${num(25 * c.H / 720)},eq=brightness=-0.15{bg}; {a}scale=${w}:${h},pad=${w + 2 * m}:${h + 5 * m}:${m}:${m}:white,format=rgba,rotate=-0.05:c=none:ow=rotw(0.05):oh=roth(0.05){p}; {bg}{p}overlay=x=(W-w)/2:y=(H-h)/2{OUT}`; } },
    ]],
    ['3D', [
      { id: 'tiltleft', name: 'Inclinaison 3D vers la gauche', desc: "l'image pivote en 3D et s'incline vers la gauche", needs: ['perspective', 'overlay'], maskable: false,
        params: [R('k', 'Angle', 5, 60, 25, 1, '°'), BG3D],
        build: (P, c, it) => g3d(P, it, c, `(${num(-val(it, P, 'k') * Math.PI / 180)}*${ease(`(in/${c.fps})`, 0.6)})`, '0', `(${num(c.W * 0.12)}*${ease(`(in/${c.fps})`, 0.6)})`) },
      { id: 'tiltright', name: 'Inclinaison 3D vers la droite', desc: "l'image pivote en 3D et s'incline vers la droite", needs: ['perspective', 'overlay'], maskable: false,
        params: [R('k', 'Angle', 5, 60, 25, 1, '°'), BG3D],
        build: (P, c, it) => g3d(P, it, c, `(${num(val(it, P, 'k') * Math.PI / 180)}*${ease(`(in/${c.fps})`, 0.6)})`, '0', `(${num(c.W * 0.12)}*${ease(`(in/${c.fps})`, 0.6)})`) },
      { id: 'tiltback', name: 'Bascule 3D vers l’arrière', desc: "le haut de l'image part vers l'arrière, comme un écran posé sur une table", needs: ['perspective', 'overlay'], maskable: false,
        params: [R('k', 'Angle', 5, 60, 30, 1, '°'), BG3D],
        build: (P, c, it) => g3d(P, it, c, '0', `(${num(val(it, P, 'k') * Math.PI / 180)}*${ease(`(in/${c.fps})`, 0.6)})`, `(${num(c.W * 0.1)}*${ease(`(in/${c.fps})`, 0.6)})`) },
      { id: 'spin3d', name: 'Rotation 3D complète', desc: "l'image fait un tour complet sur elle-même, comme une carte", needs: ['perspective', 'overlay'], maskable: false,
        params: [R('k', 'Nombre de tours', 1, 4, 1), BG3D],
        build: (P, c, it) => { const T = `clip(in/${num(c.fps * Math.max(0.2, c.len))},0,1)`; return g3d(P, it, c, `(${num(2 * Math.PI * val(it, P, 'k'))}*${T})`, '0', `(${num(c.W * 0.35)}*sin(PI*${T}))`); } },
      { id: 'float3d', name: 'Carte flottante 3D', desc: "l'image flotte et oscille doucement en 3D", needs: ['perspective', 'overlay'], maskable: false,
        params: [R('k', 'Amplitude', 2, 20, 10, 1, '°'), BG3D],
        build: (P, c, it) => { const a = val(it, P, 'k') * Math.PI / 180; const T = `(in/${c.fps})`; return g3d(P, it, c, `(${num(a)}*sin(${T}*1.3))`, `(${num(a * 0.5)}*sin(${T}*0.9+1))`, num(c.W * 0.1)); } },
    ]],
  ];
  // Zoom, décalage et rotation par le filtre « perspective » (mouvement sans à-coups).
  function zoomGraph(c, z, dx = '0', dy = '0', rot = '0') {
    const W = c.W, H = c.H, cx = W / 2, cy = H / 2;
    const pt = (sx, sy) => {
      const x = `(${num(sx * W / 2)})/${z}`, y = `(${num(sy * H / 2)})/${z}`;
      return [`${num(cx)}+${dx}+${x}*cos(${rot})-${y}*sin(${rot})`, `${num(cy)}+${dy}+${x}*sin(${rot})+${y}*cos(${rot})`];
    };
    const o = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b], i) => { const [X, Y] = pt(a, b); return `x${i}='${X}':y${i}='${Y}'`; }).join(':');
    return lin(`perspective=${o}:sense=source:eval=frame:interpolation=linear`);
  }
  function g3d(P, item, c, ty, tx, zc) {
    return `${behind3d(P, item, c.W, c.H, c.fps, c.len)} {f}${perspective3d(c.W, c.H, ty, tx, zc)}{p}; {bg}{p}overlay=x=0:y=0:format=auto,format=yuv420p{OUT}`;
  }

  // ---------- Éléments animés et titres 3D (dessinés par l'app, incrustés avec transparence) ----------
  const ZONE = S('zone', 'Où', [['bottom', 'En bas'], ['full', "Sur toute l'image"], ['top', 'En haut'], ['left', 'À gauche'], ['right', 'À droite'], ['center', 'Au centre']]);
  const DENS = R('density', 'Densité', 10, 100, 50, 5, ' %');
  const SIZE = R('size', 'Taille', 30, 250, 100, 10, ' %');
  const SPEED = R('speed', 'Vitesse', 30, 250, 100, 10, ' %');
  const COLOR = C('color', 'Couleur', '');
  const A = [
    ['Éléments animés', [
      { id: 'fire', name: 'Flammes', desc: 'des flammes qui dansent et montent', params: [{ ...ZONE, def: 'bottom' }, DENS, SIZE, SPEED] },
      { id: 'fireworks', name: "Feux d'artifice", desc: 'des fusées qui montent et éclatent en gerbes colorées', params: [{ ...ZONE, def: 'top' }, DENS, SIZE, COLOR] },
      { id: 'sparks', name: 'Étincelles', desc: 'une gerbe d’étincelles qui jaillit et retombe', params: [{ ...ZONE, def: 'bottom' }, DENS, SIZE, COLOR] },
      { id: 'confetti', name: 'Confettis', desc: 'une pluie de confettis colorés qui tournoient', params: [{ ...ZONE, def: 'full' }, DENS, SIZE, SPEED] },
      { id: 'snow', name: 'Neige', desc: 'des flocons qui tombent doucement', params: [{ ...ZONE, def: 'full' }, DENS, SIZE, SPEED] },
      { id: 'rain', name: 'Pluie', desc: 'des gouttes de pluie qui tombent en biais', params: [{ ...ZONE, def: 'full' }, DENS, SPEED] },
      { id: 'smoke', name: 'Fumée', desc: 'des volutes de fumée qui montent et se dissipent', params: [{ ...ZONE, def: 'bottom' }, DENS, SIZE, COLOR] },
      { id: 'bubbles', name: 'Bulles', desc: 'des bulles transparentes qui montent en ondulant', params: [{ ...ZONE, def: 'bottom' }, DENS, SIZE, SPEED] },
      { id: 'hearts', name: 'Cœurs', desc: 'des cœurs qui s’envolent', params: [{ ...ZONE, def: 'bottom' }, DENS, SIZE, COLOR] },
      { id: 'stars', name: 'Étoiles scintillantes', desc: 'des étoiles qui scintillent un peu partout', params: [{ ...ZONE, def: 'full' }, DENS, SIZE, COLOR] },
      { id: 'glitter', name: 'Paillettes', desc: 'de petites paillettes dorées qui brillent', params: [{ ...ZONE, def: 'full' }, DENS, COLOR] },
    ]],
    ['Titres 3D', [
      { id: 'title3d', name: 'Titre en 3D', desc: 'un texte en relief, éclairé, qui apparaît et bouge en 3D',
        params: [TX('text', 'Texte', 'À contre clichés'),
          S('font', 'Police', [['Anton', 'Anton (haute, impactante)'], ['BebasNeue', 'Bebas Neue (titres)'], ['Montserrat', 'Montserrat (moderne)'], ['Poppins-ExtraBold', 'Poppins (ronde, grasse)'], ['PlayfairDisplay', 'Playfair (élégante)'], ['Lexend', 'Lexend (très lisible)'], ['Pacifico', 'Pacifico (manuscrite)'], ['Caveat', 'Caveat (écriture)']], 'Anton'),
          C('color', 'Couleur de face', '#ffd166'), C('side', 'Couleur du relief', '#8a2c0f'),
          S('anim', 'Animation', [['spinin', 'Arrive en tournant'], ['zoomin', 'Arrive de loin (zoom)'], ['flipup', 'Se redresse (bascule)'], ['swing', 'Se balance'], ['turn', 'Tourne en continu']], 'spinin'),
          S('pos', 'Position', [['center', 'Au centre'], ['top', 'En haut'], ['bottom', 'En bas']], 'center'),
          R('size', 'Taille', 30, 200, 100, 10, ' %'), R('depth', 'Épaisseur du relief', 5, 100, 40, 5, ' %')] },
    ]],
  ];

  // ---------- Effets audio ----------
  const AU = [
    ['Voix', [
      { id: 'phone', name: 'Téléphone', desc: 'voix comme au téléphone : grave et aigus coupés' },
      { id: 'radio', name: 'Vieille radio', desc: 'voix étroite et un peu saturée, comme un poste ancien' },
      { id: 'walkie', name: 'Talkie-walkie', desc: 'voix très étroite et grésillante' },
      { id: 'megaphone', name: 'Mégaphone', desc: 'voix forte, nasale et saturée' },
      { id: 'robot', name: 'Robot', desc: 'voix métallique de robot', params: [R('k', 'Fréquence', 20, 120, 55, 5, ' Hz')] },
      { id: 'pitchdown', name: 'Voix plus grave', desc: 'la voix descend (le rythme ne change pas)', params: [R('k', 'Demi-tons', 1, 12, 4)] },
      { id: 'pitchup', name: 'Voix plus aiguë', desc: 'la voix monte (le rythme ne change pas)', params: [R('k', 'Demi-tons', 1, 12, 4)] },
    ]],
    ['Espace', [
      { id: 'echo', name: 'Écho', desc: 'la voix se répète en s’éloignant', params: [R('k', 'Délai', 80, 1000, 320, 20, ' ms'), R('fb', 'Répétitions', 10, 80, 45, 5, ' %')] },
      { id: 'room', name: 'Réverbération : petite pièce', desc: 'comme dans une petite pièce' },
      { id: 'hall', name: 'Réverbération : grande salle', desc: 'comme dans une salle de concert' },
      { id: 'cathedral', name: 'Réverbération : cathédrale', desc: 'très longue résonance, comme dans une église' },
      { id: 'underwater', name: 'Sous l’eau', desc: 'son étouffé et ondulant, comme sous l’eau' },
      { id: 'wall', name: 'À travers un mur', desc: 'son étouffé, comme chez les voisins' },
      { id: 'far', name: 'Voix lointaine', desc: 'la voix semble venir de loin, dans un grand espace' },
    ]],
    ['Style', [
      { id: 'distortion', name: 'Distorsion', desc: 'son saturé et agressif', params: [R('k', 'Force', 10, 100, 50, 5, ' %')] },
      { id: 'vinyl', name: 'Vieux disque', desc: 'son ancien avec craquements de vinyle' },
      { id: 'crusher', name: 'Jeu vidéo 8 bits', desc: 'son numérique très dégradé, comme une vieille console', params: [R('k', 'Dégradation', 10, 100, 50, 5, ' %')] },
      { id: 'tremolo', name: 'Trémolo', desc: 'le volume monte et descend très vite', params: [R('k', 'Vitesse', 2, 15, 6, 1, ' Hz')] },
      { id: 'chorus', name: 'Chorus', desc: 'la voix semble doublée, plus large' },
      { id: 'reverse', name: 'Son à l’envers', desc: "le passage est joué à l'envers (20 secondes au plus)" },
    ]],
  ];

  const mk = (F, kind) => F.map(([family, list]) => ({ family, items: list.map((x) => ({ params: [], ...x, family, kind })) }));
  const video = mk(V, 'video'), anim = mk(A, 'anim'), audio = mk(AU, 'audio');
  const vAll = [...video, ...anim].flatMap((f) => f.items), aAll = audio.flatMap((f) => f.items);
  const byId = (id) => vAll.find((x) => x.id === id) || aAll.find((x) => x.id === id) || null;
  const videoById = (id) => vAll.find((x) => x.id === id) || null;
  const audioById = (id) => aAll.find((x) => x.id === id) || null;
  const label = (id) => { const t = byId(id); return t ? t.name : id; };
  // Réglages complets (valeurs par défaut pour ceux qui manquent).
  function defaults(item, P) { const o = {}; for (const p of item.params || []) o[p.k] = val(item, P, p.k); return { ...(P || {}), ...o }; }
  // Graphe FFmpeg d'un effet vidéo, avec des étiquettes uniques.
  function videoGraph(id, P, ctx, inL, outL, uniq) {
    const item = videoById(id);
    if (!item || !item.build) return `[${inL}]null[${outL}]`;
    const g = item.build(P || {}, ctx, item);
    const map = {};
    return g.replace(/\{(\w+)\}/g, (_, k) => (k === 'IN' ? `[${inL}]` : k === 'OUT' ? `[${outL}]` : `[${map[k] || (map[k] = uniq())}]`)).replace(/\s*;\s*/g, ';');
  }
  // Transitions 3D (bibliothèque de transitions, famille « 3D ») : deux images qui tournent.
  const T3D = [
    ['cube3dl', 'Cube 3D vers la gauche', "l'image tourne comme la face d'un cube et la suivante arrive par la droite"],
    ['cube3dr', 'Cube 3D vers la droite', "l'image tourne comme la face d'un cube et la suivante arrive par la gauche"],
    ['flip3d', 'Carte qui se retourne', "l'image se retourne comme une carte et montre la suivante au dos"],
    ['flip3dv', 'Carte qui bascule', "l'image bascule de haut en bas et montre la suivante au dos"],
    ['door3d', 'Porte qui s’ouvre', "l'image s'ouvre comme une porte sur la suivante"],
    ['page3d', 'Page qui se tourne', "l'image se soulève comme une page et découvre la suivante"],
  ];
  // Graphe d'une transition 3D : [A] (fin de l'image) et [B] (début de la suivante), durée d.
  function transition3d(name, A_, B_, out, W, H, fps, d, uniq) {
    const L = () => uniq();
    const p = `clip(in/${num(Math.max(1, d * fps - 1))},0,1)`;
    const bg = L(), a = L(), b = L(), o1 = L();
    const lines = [`color=c=black:s=${W}x${H}:r=${fps}:d=${num(d + 0.2)},format=yuv420p[${bg}]`];
    const z = (k) => `(${num(W * k)}*sin(PI*${p}))`;
    let pa, pb, order = 'ab', enA = null, enB = null, base = bg;
    if (name === 'cube3dl' || name === 'cube3dr') {
      const s = name === 'cube3dl' ? 1 : -1;
      pa = perspective3d(W, H, `(${s}*PI/2*${p})`, '0', `(${num(W / 2)}+${z(0.25)})`, { z0: -W / 2 });
      pb = perspective3d(W, H, `(${s}*PI/2*(${p}-1))`, '0', `(${num(W / 2)}+${z(0.25)})`, { z0: -W / 2 });
    } else if (name === 'flip3d' || name === 'flip3dv') {
      const ax = name === 'flip3d';
      pa = perspective3d(W, H, ax ? `(PI*${p})` : '0', ax ? '0' : `(PI*${p})`, z(0.25));
      pb = perspective3d(W, H, ax ? `(PI*(${p}-1))` : '0', ax ? '0' : `(PI*(${p}-1))`, z(0.25));
      enA = `lt(t,${num(d / 2)})`; enB = `gte(t,${num(d / 2)})`;
    } else {
      // Porte et page : la suivante est déjà en place dessous, l'image s'ouvre par-dessus.
      // Porte : s'éloigne ; page : se soulève vers nous. Rotation autour du bord gauche.
      const ang = name === 'door3d' ? `(PI/2*0.98*${p})` : `(-PI/2*0.98*${p})`;
      pa = hingeLeft(W, H, ang);
      pb = null; order = 'ba';
      base = b;
    }
    if (order === 'ab') {
      lines.push(`[${A_}]${pa}[${a}]`, `[${B_}]${pb}[${b}]`);
      lines.push(`[${bg}][${a}]overlay=format=auto${enA ? `:enable='${enA}'` : ''}[${o1}]`, `[${o1}][${b}]overlay=format=auto${enB ? `:enable='${enB}'` : ''},format=yuv420p[${out}]`);
    } else {
      lines[0] = `[${B_}]format=yuv420p[${b}]`;
      lines.push(`[${A_}]${pa}[${a}]`, `[${base}][${a}]overlay=format=auto,format=yuv420p[${out}]`);
    }
    return lines.join(';');
  }
  // Image qui tourne autour de son bord gauche (porte, page).
  function hingeLeft(W, H, ang) {
    const f = W * 1.6, cx = W / 2 + 4, cy = H / 2 + 4;
    const pt = (u, y) => {
      // Point à la distance u du bord gauche (charnière en x = -W/2).
      const X = `(${num(-W / 2)}+${num(u)}*cos(${ang}))`, Z = `(${num(u)}*sin(${ang}))`;
      const k = `(${num(f)}/(${num(f)}+${Z}))`;
      return [`${num(cx)}+${X}*${k}`, `${num(cy)}+${num(y)}*${k}`];
    };
    const pts = [pt(0, -H / 2), pt(W, -H / 2), pt(0, H / 2), pt(W, H / 2)];
    return `format=yuva420p,pad=${W + 8}:${H + 8}:4:4:color=black@0,perspective=${pts.map(([X, Y], i) => `x${i}='${X}':y${i}='${Y}'`).join(':')}:sense=destination:eval=frame,crop=${W}:${H}:4:4`;
  }
  const is3dTransition = (n) => T3D.some((t) => t[0] === n);
  // Filtres FFmpeg nécessaires à tous les effets (pour vérifier ce que l'ordinateur sait faire).
  const neededFilters = () => [...new Set(vAll.flatMap((x) => x.needs || []).concat(['perspective', 'overlay']))];
  return { video, anim, audio, all: vAll, audioAll: aAll, byId, videoById, audioById, label, defaults, videoGraph, val, T3D, transition3d, is3dTransition, neededFilters, perspective3d };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = { EffectsLib };
