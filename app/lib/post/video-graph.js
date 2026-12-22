// Construction de l'image exportée (graphe de filtres FFmpeg) : montage des caméras (multicaméra,
// grille), coupes et passages insérés, flou ou fond de remplacement, retouches de l'image
// (rotation, recadrage, stabilisation, couleur), ralenti / accéléré, transitions, images fixes
// avec zoom, format vertical ou carré recadré sur la personne, bandeaux, logo, image dans l'image,
// fondus au noir, et audiogramme. Tout est facultatif : sans réglage, l'image est celle d'origine.
'use strict';
const { Timeline } = require('../../../shared/timeline');
const { EffectsLib } = require('../../../shared/effects');

const EPS = 1e-6;
const even = (x) => Math.max(2, Math.round(x / 2) * 2);
const num = (x) => (Math.round(x * 10000) / 10000).toString();
const colorOf = (c) => String(c || 'black').replace(/[^#\w]/g, '') || 'black';
const ffColor = (c) => { const s = colorOf(c); return s.startsWith('#') ? '0x' + s.slice(1) : s; };

// Taille d'une caméra après rotation et recadrage manuel.
function camSize(cam) {
  const a = cam.adj || {};
  const c = a.crop || {};
  let w = (cam.w || 1280) * (1 - (c.l || 0) / 100 - (c.r || 0) / 100);
  let h = (cam.h || 720) * (1 - (c.t || 0) / 100 - (c.b || 0) / 100);
  if (a.rotate === 90 || a.rotate === 270) [w, h] = [h, w];
  return { w: Math.max(2, w), h: Math.max(2, h) };
}

// Retouches d'une caméra (dans l'ordre : stabilisation, recadrage, rotation, miroir, couleur).
function adjFilters(adj) {
  const a = adj || {};
  const f = [];
  if (a.stabilize) f.push('deshake=rx=32:ry=32');
  const c = a.crop || {};
  if (c.l || c.r || c.t || c.b) {
    const L = (c.l || 0) / 100, R = (c.r || 0) / 100, Tt = (c.t || 0) / 100, B = (c.b || 0) / 100;
    f.push(`crop=w=trunc(iw*${num(1 - L - R)}/2)*2:h=trunc(ih*${num(1 - Tt - B)}/2)*2:x=iw*${num(L)}:y=ih*${num(Tt)}`);
  }
  if (a.rotate === 90) f.push('transpose=1');
  else if (a.rotate === 270) f.push('transpose=2');
  else if (a.rotate === 180) f.push('hflip,vflip');
  if (a.flip) f.push('hflip');
  const col = a.color || {};
  if (col.mode === 'auto') f.push('normalize=smoothing=50:independence=0:strength=0.6');
  else if (col.mode === 'manual') {
    const b = (+col.brightness || 0) / 100, ct = 1 + (+col.contrast || 0) / 100, s = 1 + (+col.saturation || 0) / 100;
    if (b || ct !== 1 || s !== 1) f.push(`eq=brightness=${num(b * 0.5)}:contrast=${num(ct)}:saturation=${num(s)}`);
    const tmp = +col.temperature || 0; // -100 (plus froid) à +100 (plus chaud)
    if (tmp) f.push(`colortemperature=temperature=${Math.round(6500 - tmp * 25)}`);
  }
  return f;
}

// Instants (temps du projet) où l'image peut changer de nature : coupures de plan, zones.
function zoneBounds(list) { const out = []; for (const z of list || []) out.push(z.s, z.e); return out; }

function camAt(v, S) {
  const shots = v.shots || [];
  let cam = v.trackId;
  for (const sh of shots) { if (sh.s <= S + EPS) cam = sh.cam; else break; }
  return cam;
}

function inZones(zones, S) { return !zones || zones.some((z) => S >= z.s - EPS && S < z.e - EPS); }

// Morceaux d'image, dans l'ordre de sortie, pour l'intervalle [t0, t1) du montage.
function buildPieces(v, { t0, t1, cuts, gaps }, force) {
  gaps = (gaps || []).slice().sort((a, b) => a.s - b.s);
  const segs = Timeline.segments(t0, t1, Timeline.normalize(cuts || []));
  const cams = v.cams || {};
  const shots = force ? [] : (v.shots || []).slice().sort((a, b) => a.s - b.s);
  const vv = { ...v, shots, trackId: force || v.trackId };
  const speeds = force ? [] : (v.speed || []);
  const pieces = [];
  segs.forEach((g, gi) => {
    const pts = new Set([g.src0, g.src1]);
    const add = (x) => { if (x > g.src0 + EPS && x < g.src1 - EPS) pts.add(x); };
    for (const gp of gaps) { add(gp.s); add(gp.e); }
    for (const sh of shots) add(sh.s);
    for (const z of speeds) { add(z.s); add(z.e); }
    for (const c of Object.values(cams)) if (c.bg && c.bg.mode !== 'none' && c.bg.zones) for (const x of zoneBounds(c.bg.zones)) add(x);
    for (const z of maskedFx(v)) { add(z.s); add(z.e); }
    const list = [...pts].sort((a, b) => a - b);
    for (let k = 0; k + 1 < list.length; k++) {
      const a = list[k], b = list[k + 1];
      if (b - a < 1e-4) continue;
      const mid = (a + b) / 2;
      const prevGap = k > 0 ? Timeline.inGap((list[k - 1] + a) / 2, gaps) : null;
      const gap = Timeline.inGap(mid, gaps);
      const join = k === 0 ? (gi > 0 ? 'cut' : null) : (!!gap !== !!prevGap || (gap && prevGap && gap !== prevGap)) ? 'insert' : null;
      const start = pieces.length;
      if (!gap) {
        const camId = camAt(vv, mid);
        if (camId === 'grid') {
          pieces.push({ kind: 'grid', sa: a, len: b - a, ids: (v.grid && v.grid.length ? v.grid : Object.keys(cams)).filter((id) => cams[id]) });
        } else {
          const cam = cams[camId] || { path: v.path, offset: v.offset || 0, duration: v.duration, w: v.width, h: v.height };
          const zone = speeds.find((z) => mid >= z.s && mid < z.e);
          const k2 = zone ? Math.max(0.1, Math.min(8, +zone.k || 1)) : 1;
          const bg = !!(cam.bg && cam.bg.mode && cam.bg.mode !== 'none' && cam.mask && inZones(cam.bg.zones, mid));
          if (zone) {
            const fz = zone.s - Timeline.gapsBefore(zone.s, gaps) - (cam.offset || 0);
            pieces.push({ kind: 'cam', cam: camId, sa: a, f0: fz + (a - zone.s) * k2, len: b - a, k: k2, bg });
          } else {
            const ps = Timeline.trackPieces({ offset: cam.offset || 0 }, a, b, gaps, cam.duration || 1e9);
            let cur = a;
            for (const p of ps) {
              if (p.s0 > cur + 1e-3) pieces.push({ kind: 'color', color: 'black', sa: cur, len: p.s0 - cur });
              pieces.push({ kind: 'cam', cam: camId, sa: p.s0, f0: p.f0, len: p.s1 - p.s0, k: 1, bg });
              cur = p.s1;
            }
            if (b > cur + 1e-3) pieces.push({ kind: 'color', color: 'black', sa: cur, len: b - cur });
          }
        }
      } else {
        const fill = (v.gapFills || []).find((f) => Math.abs(f.s - gap.s) < 1e-3) || { kind: 'color', color: 'black' };
        if (fill.kind === 'video') {
          const f0 = a - fill.anchor;
          pieces.push({ kind: 'clip', path: fill.path, sa: a, f0, len: b - a, fadeIn: fill.fadeIn && f0 < 1e-3 ? fill.fadeIn : 0, fadeOut: fill.fadeOut && Math.abs(f0 + (b - a) - fill.duration) < 0.05 ? fill.fadeOut : 0 });
        } else if (fill.kind === 'image' && fill.path) pieces.push({ kind: 'image', path: fill.path, zoom: fill.zoom || 'none', sa: a, len: b - a, t: a - gap.s, total: gap.e - gap.s });
        else pieces.push({ kind: 'color', color: fill.color || 'black', sa: a, len: b - a });
      }
      if (pieces.length > start) pieces[start].join = join;
    }
  });
  return pieces.filter((p) => p.len > 1e-4);
}

// Position de sortie de chaque morceau.
function layout(pieces) { let o = 0; for (const p of pieces) { p.out0 = o; o += p.len; } return o; }

// Intervalles de sortie couverts par [s, e) du temps du projet.
function outRanges(pieces, s, e) {
  const out = [];
  for (const p of pieces) {
    const a = Math.max(s, p.sa), b = Math.min(e, p.sa + p.len);
    if (b > a + 1e-4) {
      const r = [p.out0 + (a - p.sa), p.out0 + (b - p.sa)];
      const last = out[out.length - 1];
      if (last && Math.abs(last[1] - r[0]) < 1e-3) last[1] = r[1]; else out.push(r);
    }
  }
  return out;
}

class Graph {
  constructor() { this.inputs = []; this.lines = []; this.n = 0; this.cmdFiles = []; }
  input(key) { let i = this.inputs.indexOf(key); if (i < 0) { this.inputs.push(key); i = this.inputs.length - 1; } return i; }
  label(p = 'v') { return `${p}${this.n++}`; }
  add(s) { this.lines.push(s); }
}

// ---------- Bibliothèque d'effets vidéo ----------
// Effets limités à la personne ou au fond, et éléments animés placés derrière la personne :
// ils passent par le détourage (masque) de chaque caméra.
function maskedFx(v) {
  const ok = (z) => z && z.on !== false && Number.isFinite(+z.s) && Number.isFinite(+z.e) && z.e > z.s;
  const fx = (v.effects || []).filter((z) => ok(z) && (z.target === 'person' || z.target === 'background') && EffectsLib.videoById(z.fx));
  const an = (v.anims || []).filter((z) => ok(z) && z.behind && z.path).map((z) => ({ ...z, isAnim: true }));
  return [...fx, ...an];
}
// Applique un effet sur la fenêtre [a0, a1) d'un flux (temps de ce flux) : l'effet est calculé sur
// la fenêtre seulement, puis posé par-dessus avec son intensité et ses fondus d'entrée et de sortie.
function fxWindow(G, base, z, a0, a1, ctx, o = {}) {
  const item = EffectsLib.videoById(z.fx);
  const len = a1 - a0;
  if (!item || !item.build || len < 1 / ctx.fps) return base;
  const m = G.label('e'), f = G.label('e'), f0 = G.label('e'), f1 = G.label('e'), f2 = G.label('e'), out = G.label('e');
  G.add(`[${base}]split[${m}][${f}]`);
  G.add(`[${f}]trim=start=${num(a0)}:end=${num(a1)},setpts=PTS-STARTPTS${o.pre ? ',' + o.pre : ''}[${f0}]`);
  const P = { ...(z.params || {}), filePath: z.filePath };
  G.add(EffectsLib.videoGraph(z.fx, P, { W: ctx.W, H: ctx.H, fps: ctx.fps, len }, f0, f1, () => G.label('e')));
  const amt = Math.max(0, Math.min(1, z.amount === undefined ? 1 : +z.amount / 100));
  const fi = o.noFadeIn ? 0 : Math.min(len / 2, Math.max(0, +z.fadeIn || 0)), fo = o.noFadeOut ? 0 : Math.min(len / 2, Math.max(0, +z.fadeOut || 0));
  const al = [`scale=${ctx.W}:${ctx.H}`, 'setsar=1', 'format=yuva420p'];
  if (amt < 1) al.push(`lut=a='val*${num(amt)}'`);
  if (fi > 0) al.push(`fade=t=in:st=0:d=${num(fi)}:alpha=1`);
  if (fo > 0) al.push(`fade=t=out:st=${num(Math.max(0, len - fo))}:d=${num(fo)}:alpha=1`);
  al.push(`trim=duration=${num(len)}`, `setpts=PTS+${num(a0)}/TB`);
  G.add(`[${f1}]${al.join(',')}[${f2}]`);
  G.add(`[${m}][${f2}]overlay=eof_action=pass:format=auto,format=${o.fmt || 'yuv420p'}[${out}]`);
  return out;
}
// Élément animé (vidéo transparente rendue par l'app) posé sur un flux, à partir de l'instant a0.
function animLayer(G, base, an, a0, len, W, H, fps, off = 0, fmt = 'yuv420p') {
  const ai = G.input(an.path);
  const x = G.label('n'), out = G.label('n');
  const skip = Math.max(0, off), pad = Math.max(0, -off);
  G.add(`[${ai}:v]trim=start=${num(skip)}:duration=${num(len)},setpts=PTS-STARTPTS+${num(a0 + pad)}/TB,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,format=yuva420p[${x}]`);
  G.add(`[${base}][${x}]overlay=eof_action=pass:format=auto,format=${fmt}[${out}]`);
  return out;
}

// Une caméra pour un morceau : extrait, flou / fond, retouches, mise au format W×H.
function camChain(G, v, cam, p, W, H, fps) {
  const k = p.k || 1;
  const extL = p.extL || 0, extR = p.extR || 0;
  const len = p.len + extL + extR;
  let F0 = p.f0 - extL * k;
  const padStart = F0 < 0 ? -F0 / k : 0;
  F0 = Math.max(0, F0);
  const src = G.input(cam.path);
  const pts = k === 1 ? 'PTS-STARTPTS' : `(PTS-STARTPTS)/${num(k)}`;
  let cur = G.label();
  G.add(`[${src}:v]trim=start=${num(F0)}:duration=${num(len * k + 0.1)},setpts=${pts}${padStart ? `,tpad=start_mode=clone:start_duration=${num(padStart)}` : ''}[${cur}]`);
  // Effets limités à la personne ou au fond, éléments animés derrière la personne, sur ce morceau.
  const local = cam.mask ? maskedFx(v).filter((z) => z.s < p.sa + p.len - 1e-3 && z.e > p.sa + 1e-3) : [];
  if ((p.bg || local.length) && cam.mask) {
    const cw = even(cam.w || 1280), ch = even(cam.h || 720);
    const bg = p.bg ? cam.bg : { mode: 'keep' };
    const fg = G.label(), b0 = G.label(), bgv = G.label(), mk = G.label(), out = G.label();
    const prep = `scale=${cw}:${ch},setsar=1,fps=${fps},format=gbrp`;
    // L'image nette sert aussi de guide pour affiner le bord du masque sur les vrais contours.
    const fg0 = G.label(), gd = G.label();
    if (bg.mode === 'blur') {
      const r = Math.max(4, Math.round(((+bg.strength || 60) / 100) * ch / 18));
      G.add(`[${cur}]${prep},split=3[${fg0}][${b0}][${gd}]`);
      G.add(`[${b0}]boxblur=luma_radius=${r}:luma_power=2:chroma_radius=${r}:chroma_power=2[${bgv}]`);
    } else if (bg.mode === 'image' && bg.path) {
      const ii = G.input('IMG:' + bg.path);
      G.add(`[${cur}]${prep},split=2[${fg0}][${gd}]`);
      G.add(`[${ii}:v]scale=${cw}:${ch}:force_original_aspect_ratio=increase,crop=${cw}:${ch},setsar=1,fps=${fps},trim=duration=${num(len + 0.1)},setpts=PTS-STARTPTS,format=gbrp[${bgv}]`);
    } else if (bg.mode === 'keep') {
      // Pas de fond remplacé : le fond est l'image elle-même (pour les effets sur le fond).
      G.add(`[${cur}]${prep},split=3[${fg0}][${b0}][${gd}]`);
      G.add(`[${b0}]null[${bgv}]`);
    } else {
      G.add(`[${cur}]${prep},split=2[${fg0}][${gd}]`);
      G.add(`color=c=${ffColor(bg.color || '#1e3a5f')}:s=${cw}x${ch}:r=${fps}:d=${num(len + 0.1)},format=gbrp[${bgv}]`);
    }
    G.add(`[${fg0}]null[${fg}]`);
    // Effets du morceau, en temps de ce morceau (il commence extL secondes avant p.sa).
    let bgL = bgv, fgL = fg;
    const ctx = { W: cw, H: ch, fps };
    for (const z of local) {
      const a0 = Math.max(0, z.s - p.sa) + extL, a1 = Math.min(p.len, z.e - p.sa) + extL;
      if (!z.isAnim) {
        const o = { fmt: 'gbrp', noFadeIn: z.s < p.sa - 1e-3, noFadeOut: z.e > p.sa + p.len + 1e-3 };
        if (z.target === 'person') fgL = fxWindow(G, fgL, z, a0, a1, ctx, o); else bgL = fxWindow(G, bgL, z, a0, a1, ctx, o);
      } else bgL = animLayer(G, bgL, z, a0, a1 - a0, cw, ch, fps, p.sa - extL + a0 - z.s, 'gbrp');
    }
    const mi = G.input(cam.mask);
    const mstart = Math.max(0, p.f0 - extL * k);
    // Bord : lissé dans le temps (moins de scintillement), resserré ou élargi, puis affiné par le
    // filtre « guidé » sur l'image en pleine taille (suit les cheveux et l'épaule), puis adouci.
    const soft = Math.max(0, Math.min(100, bg.soft === undefined ? 40 : +bg.soft));
    const edge = Math.max(-2, Math.min(2, +bg.edge || 0));
    const radius = Math.max(2, Math.min(20, Math.round((ch / 720) * (3 + soft / 12))));
    const sigma = Math.max(0.5, (ch / 720) * (0.6 + soft / 40));
    const thr = 128 - edge * 22;
    const g1 = G.label(), m0 = G.label();
    G.add(`[${gd}]format=gray[${g1}]`);
    G.add(`[${mi}:v]trim=start=${num(mstart)}:duration=${num(len * k + 0.1)},setpts=${pts}${padStart ? `,tpad=start_mode=clone:start_duration=${num(padStart)}` : ''},scale=${cw}:${ch}:flags=bicubic,fps=${fps},format=gray,tmix=frames=3:weights='1 2 1',lut=y='clip((val-${thr})*1.6+128\\,0\\,255)'[${m0}]`);
    // Ordre des entrées de « guided » : d'abord l'image qui guide, puis le masque à affiner.
    G.add(`[${g1}][${m0}]guided=radius=${radius}:eps=0.001:mode=fast:sub=2:guidance=on,gblur=sigma=${num(sigma)},format=gbrp[${mk}]`);
    G.add(`[${bgL}][${fgL}][${mk}]maskedmerge,format=yuv420p[${out}]`);
    cur = out;
  }
  const adj = adjFilters(cam.adj);
  const out = G.label();
  const fx = p.fillX !== undefined && p.fillX !== null ? num(p.fillX) : '0.5';
  const fit = p.fill ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:x='max(0,min(iw-ow,iw*${fx}-ow/2))':y='(ih-oh)/2'` : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2`;
  G.add(`[${cur}]${adj.length ? adj.join(',') + ',' : ''}${fit},setsar=1,fps=${fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=${num(len)},trim=duration=${num(len)}[${out}]`);
  return out;
}

function pieceChain(G, v, p, W, H, fps, CW) {
  const cams = v.cams || {};
  const extL = p.extL || 0, extR = p.extR || 0;
  const len = p.len + extL + extR;
  const exact = `tpad=stop_mode=clone:stop_duration=${num(len)},trim=duration=${num(len)}`;
  // En vertical ou carré, ce qui n'est pas une caméra (carton, image, grille) tient dans le cadre.
  const FWi = CW || W;
  const norm = `scale=${FWi}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p`;
  const out = G.label('p');
  if (p.kind === 'cam') {
    const cam = cams[p.cam] || { path: v.path, offset: v.offset || 0, duration: v.duration, w: v.width, h: v.height };
    const l = camChain(G, v, cam, p, W, H, fps);
    G.add(`[${l}]null[${out}]`);
  } else if (p.kind === 'grid') {
    const ids = p.ids.slice(0, 4);
    const n = Math.max(1, ids.length);
    const tall = !!CW && n === 2;
    const cols = tall ? 1 : n <= 2 ? n : 2, rows = tall ? 2 : n <= 2 ? 1 : 2;
    const cw = even(FWi / cols), ch = even(H / rows);
    const cells = ids.map((id) => {
      const cam = cams[id];
      const fp = Timeline.trackPieces({ offset: cam.offset || 0 }, p.sa, p.sa + p.len, v.gaps || [], cam.duration || 1e9);
      if (fp.length === 1 && fp[0].s1 - fp[0].s0 > p.len - 0.05) {
      const cxs = (cam.cx || []).slice(Math.floor(fp[0].f0), Math.ceil(fp[0].f0 + p.len) + 1).filter((x) => x !== null && x !== undefined);
      const a = cam.adj || {};
      const fillX = cxs.length && !a.rotate && !(a.crop && (a.crop.l || a.crop.r)) ? (a.flip ? 1 - cxs.reduce((q, x) => q + x, 0) / cxs.length : cxs.reduce((q, x) => q + x, 0) / cxs.length) : null;
      return camChain(G, v, cam, { ...p, fill: true, fillX, f0: fp[0].f0, k: 1, bg: !!(cam.bg && cam.bg.mode !== 'none' && cam.mask && inZones(cam.bg.zones, p.sa + p.len / 2)) }, cw, ch, fps);
      }
      const l = G.label();
      G.add(`color=c=black:s=${cw}x${ch}:r=${fps}:d=${num(len)},format=yuv420p,setsar=1[${l}]`);
      return l;
    });
    if (n === 1) G.add(`[${cells[0]}]${norm}[${out}]`);
    else if (n === 2) G.add(`[${cells[0]}][${cells[1]}]${tall ? 'vstack' : 'hstack'}=inputs=2,${norm}[${out}]`);
    else {
      if (n === 3) { const l = G.label(); G.add(`color=c=black:s=${cw}x${ch}:r=${fps}:d=${num(len)},format=yuv420p,setsar=1[${l}]`); cells.push(l); }
      G.add(`${cells.map((c) => `[${c}]`).join('')}xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0,${norm}[${out}]`);
    }
  } else if (p.kind === 'clip') {
    const ci = G.input(p.path);
    let F0 = p.f0 - extL;
    const padStart = F0 < 0 ? -F0 : 0;
    F0 = Math.max(0, F0);
    const fx = [];
    if (p.fadeIn) fx.push(`fade=t=in:st=${num(extL)}:d=${p.fadeIn}`);
    if (p.fadeOut) fx.push(`fade=t=out:st=${num(Math.max(0, extL + p.len - p.fadeOut))}:d=${p.fadeOut}`);
    G.add(`[${ci}:v]trim=start=${num(F0)}:duration=${num(len + 0.1)},setpts=PTS-STARTPTS${padStart ? `,tpad=start_mode=clone:start_duration=${num(padStart)}` : ''},${norm}${fx.length ? ',' + fx.join(',') : ''},${exact}[${out}]`);
  } else if (p.kind === 'image') {
    if (p.zoom === 'in' || p.zoom === 'out') {
      const ii = G.input('ZIMG:' + p.path);
      const frames = Math.max(1, Math.round((p.total + extL + extR) * fps));
      const z0 = p.zoom === 'in' ? 1 : 1.25, z1 = p.zoom === 'in' ? 1.25 : 1;
      const skip = Math.max(0, Math.round((p.t - extL) * fps));
      const zw = FWi, zh = CW ? even(Math.min(H, CW * 9 / 16)) : H;
      G.add(`[${ii}:v]scale=${zw * 2}:${zh * 2}:force_original_aspect_ratio=decrease,pad=${zw * 2}:${zh * 2}:(ow-iw)/2:(oh-ih)/2,setsar=1,zoompan=z='${z0}+(${num(z1 - z0)})*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${zw}x${zh}:fps=${fps},trim=start_frame=${skip},setpts=PTS-STARTPTS,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,format=yuv420p,setsar=1,${exact}[${out}]`);
    } else {
      const ii = G.input('IMG:' + p.path);
      G.add(`[${ii}:v]trim=duration=${num(len + 0.1)},setpts=PTS-STARTPTS,${norm},${exact}[${out}]`);
    }
  } else {
    G.add(`color=c=${ffColor(p.color)}:s=${W}x${H}:r=${fps}:d=${num(len)},format=yuv420p,setsar=1[${out}]`);
  }
  return out;
}

// Transitions disponibles (filtre « xfade » de FFmpeg), par familles, comme dans Premiere Pro.
const XFADE = new Set(['fade', 'fadeblack', 'fadewhite', 'fadegrays', 'dissolve', 'distance', 'wipeleft', 'wiperight', 'wipeup', 'wipedown',
  'wipetl', 'wipetr', 'wipebl', 'wipebr', 'slideleft', 'slideright', 'slideup', 'slidedown', 'smoothleft', 'smoothright', 'smoothup', 'smoothdown',
  'coverleft', 'coverright', 'coverup', 'coverdown', 'revealleft', 'revealright', 'revealup', 'revealdown', 'circleopen', 'circleclose',
  'circlecrop', 'rectcrop', 'horzopen', 'horzclose', 'vertopen', 'vertclose', 'diagtl', 'diagtr', 'diagbl', 'diagbr', 'hlslice', 'hrslice',
  'vuslice', 'vdslice', 'radial', 'zoomin', 'squeezeh', 'squeezev', 'pixelize', 'hblur', 'hlwind', 'hrwind', 'vuwind', 'vdwind']);

// Transition d'une jonction : réglage propre à cette jonction (v.joinTr, clé = instant de la
// jonction dans le temps du projet), sinon la transition par défaut du projet.
function joinSpec(v, p, withTransitions) {
  if (!withTransitions || !p.join) return null;
  const own = v.joinTr && v.joinTr[(+p.sa).toFixed(2)];
  if (own) return own.name === 'none' || !(XFADE.has(own.name) || EffectsLib.is3dTransition(own.name)) ? null : { name: own.name, d: Math.max(0.1, Math.min(2, +own.d || 0.5)) };
  const t = v.transition;
  if (!t || !t.kind || t.kind === 'none') return null;
  if (t.kind === 'smooth') return p.join === 'cut' ? { name: 'fade', d: Math.min(0.4, +t.dur || 0.25) } : null;
  // « cuts » (ancien réglage) = à chaque coupe ET passage inséré ; « onlycuts » = coupes seulement.
  const at = t.at || 'inserts';
  if (!(at === 'all' || at === 'cuts' || (at === 'onlycuts' && p.join === 'cut') || (at === 'inserts' && p.join === 'insert'))) return null;
  const name = t.kind === 'crossfade' ? 'fade' : t.kind === 'black' ? 'fadeblack' : t.kind === 'xfade' && (XFADE.has(t.name) || EffectsLib.is3dTransition(t.name)) ? t.name : null;
  return name ? { name, d: Math.max(0.1, Math.min(2, +t.dur || 0.5)) } : null;
}

// Assemble les morceaux (avec transitions éventuelles) en un flux W×H.
function assemble(G, v, pieces, W, H, fps, withTransitions = true, CW = 0) {
  // Groupes séparés par les jonctions qui ont une transition (chacune avec la sienne).
  const groups = [[]];
  const bounds = [];
  pieces.forEach((p, i) => {
    const sp = i > 0 ? joinSpec(v, p, withTransitions) : null;
    if (sp && p.len > sp.d && pieces[i - 1].len > sp.d) { groups.push([]); bounds.push(sp); }
    groups[groups.length - 1].push(p);
  });
  groups.forEach((g, gi) => {
    if (gi > 0) g[0].extL = bounds[gi - 1].d / 2;
    if (gi < groups.length - 1) g[g.length - 1].extR = bounds[gi].d / 2;
  });
  const glabels = groups.map((g) => {
    const labels = g.map((p) => pieceChain(G, v, p, W, H, fps, CW));
    let l = labels[0];
    if (labels.length > 1) { l = G.label('g'); G.add(`${labels.map((x) => `[${x}]`).join('')}concat=n=${labels.length}:v=1:a=0[${l}]`); }
    if (groups.length > 1) { const o = G.label('g'); G.add(`[${l}]settb=AVTB,fps=${fps}[${o}]`); l = o; }
    return { l, len: g.reduce((s, p) => s + p.len + (p.extL || 0) + (p.extR || 0), 0) };
  });
  if (glabels.length === 1) return glabels[0].l;
  let cur = glabels[0].l, R = glabels[0].len;
  for (let i = 1; i < glabels.length; i++) {
    const { name, d } = bounds[i - 1];
    const o = G.label('x');
    if (EffectsLib.is3dTransition(name)) {
      // Transition 3D : la fin de l'image et le début de la suivante tournent dans l'espace.
      const c1 = G.label('x'), c2 = G.label('x'), ah = G.label('x'), at = G.label('x'), n1 = G.label('x'), n2 = G.label('x'), bh = G.label('x'), bt = G.label('x'), mx = G.label('x'), mx2 = G.label('x');
      G.add(`[${cur}]split[${c1}][${c2}]`);
      G.add(`[${c1}]trim=end=${num(R - d)},setpts=PTS-STARTPTS[${ah}]`);
      G.add(`[${c2}]trim=start=${num(R - d)},setpts=PTS-STARTPTS,trim=duration=${num(d)}[${at}]`);
      G.add(`[${glabels[i].l}]split[${n1}][${n2}]`);
      G.add(`[${n1}]trim=end=${num(d)},setpts=PTS-STARTPTS[${bh}]`);
      G.add(`[${n2}]trim=start=${num(d)},setpts=PTS-STARTPTS[${bt}]`);
      G.add(EffectsLib.transition3d(name, at, bh, mx, W, H, fps, d, () => G.label('x')));
      G.add(`[${mx}]trim=duration=${num(d)},setpts=PTS-STARTPTS,settb=AVTB,fps=${fps}[${mx2}]`);
      G.add(`[${ah}][${mx2}][${bt}]concat=n=3:v=1:a=0,settb=AVTB,fps=${fps}[${o}]`);
    } else G.add(`[${cur}][${glabels[i].l}]xfade=transition=${name}:duration=${num(d)}:offset=${num(R - d)}[${o}]`);
    R = R + glabels[i].len - d;
    cur = o;
  }
  return cur;
}

// Position horizontale de la personne (0 à 1 dans l'image composée W×H), pour chaque instant.
function faceX(v, pieces, tau, W, H) {
  const p = pieces.find((x) => tau >= x.out0 - EPS && tau < x.out0 + x.len + EPS);
  if (!p) return null;
  if (p.kind !== 'cam') return 0.5;
  const cam = (v.cams || {})[p.cam];
  if (!cam || !cam.cx || !cam.cx.length) return null;
  const a = cam.adj || {};
  if (a.rotate === 90 || a.rotate === 270) return null;
  const ft = p.f0 + (tau - p.out0) * (p.k || 1);
  let x = cam.cx[Math.max(0, Math.min(cam.cx.length - 1, Math.floor(ft)))];
  if (x === null || x === undefined) return null;
  const c = a.crop || {};
  const L = (c.l || 0) / 100, R = (c.r || 0) / 100;
  x = (x - L) / Math.max(0.05, 1 - L - R);
  if (a.rotate === 180) x = 1 - x;
  if (a.flip) x = 1 - x;
  x = Math.max(0, Math.min(1, x));
  const sz = camSize(cam);
  const ar = sz.w / sz.h;
  const dispW = ar > W / H ? W : H * ar;
  return ((W - dispW) / 2 + x * dispW) / W;
}

// Commandes de recadrage (une valeur toutes les demi-secondes, lissée, sans tremblement).
function reframeCommands(v, pieces, total, W, H, CW) {
  const step = 0.5;
  const raw = [], run = [];
  for (let t = 0; t < total + step; t += step) {
    const tt = Math.min(t, total - 1e-3);
    const p = pieces.find((x) => tt >= x.out0 - EPS && tt < x.out0 + x.len + EPS);
    let x = null;
    if (v.reframe === 'manual') x = +v.reframeX || 0.5;
    else if (v.reframe !== 'center') x = faceX(v, pieces, tt, W, H);
    raw.push(x);
    run.push(p ? (p.kind === 'cam' ? 'cam:' + p.cam : 'autre') : 'autre');
  }
  // Valeurs manquantes : on garde la dernière connue du même plan (sinon le centre).
  let last = 0.5;
  const filled = raw.map((x, i) => { if (i > 0 && run[i] !== run[i - 1]) last = 0.5; return x === null ? last : (last = x); });
  // Lissage limité au même plan : pas de glissement d'un plan à l'autre.
  const smooth = filled.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - 3); j <= Math.min(filled.length - 1, i + 3); j++) { if (run[j] === run[i]) { s += filled[j]; n++; } } return s / n; });
  const out = [];
  let cur = null;
  smooth.forEach((x, i) => {
    const px = Math.round(Math.max(0, Math.min(W - CW, x * W - CW / 2)) / 2) * 2;
    const change = i > 0 && run[i] !== run[i - 1];
    if (cur === null || change || Math.abs(px - cur) > CW * 0.06) { cur = px; out.push({ t: i * step, x: px }); }
  });
  return out;
}

const POS = {
  tl: (m) => [`${m}`, `${m}`], tr: (m) => [`main_w-overlay_w-${m}`, `${m}`],
  bl: (m) => [`${m}`, `main_h-overlay_h-${m}`], br: (m) => [`main_w-overlay_w-${m}`, `main_h-overlay_h-${m}`],
  bc: (m) => ['(main_w-overlay_w)/2', `main_h-overlay_h-${m}`], c: () => ['(main_w-overlay_w)/2', '(main_h-overlay_h)/2'],
  tc: (m) => ['(main_w-overlay_w)/2', `${m}`],
};

function enableExpr(ranges) { return ranges.map(([a, b]) => `between(t,${num(a)},${num(b)})`).join('+') || '0'; }

// Graphe complet. Renvoie { inputs, graph, W, H, FW, FH, total, pieces, cmds, audioFromGraph }.
// Les entrées « IMG:… » sont des images en boucle, « ZIMG:… » des images seules (zoom), « {AUDIO} »
// est remplacé par l'index de l'entrée son.
function buildGraph(v, range, opts = {}) {
  const G = new Graph();
  const fps = Math.max(10, Math.min(60, Math.round(opts.fps || v.fps) || 30));
  const total = range.t1 - range.t0;
  const aspect = v.aspect || '16:9';
  const vertical = aspect === '9:16', square = aspect === '1:1';
  const outH = opts.outH || (v.resolution === 'source' || !v.resolution ? (v.height || 720) : Number(v.resolution));
  // Taille de sortie.
  let FW, FH;
  if (vertical) { FW = even(Math.min(outH, 1080)); FH = even(FW * 16 / 9); } else if (square) { FW = FH = even(Math.min(outH, 1080)); } else {
    const main = (v.cams || {})[v.trackId];
    const sz = main ? camSize(main) : v.width && v.height ? { w: v.width, h: v.height } : { w: 16, h: 9 };
    const ar = v.audiogram ? 16 / 9 : sz.w / sz.h;
    FH = even(outH); FW = even(FH * ar);
  }
  let base, pieces = [];
  let W = FW, H = FH;
  if (v.audiogram) {
    const ag = v.audiogram;
    const bgl = G.label();
    if (ag.bg === 'image' && ag.image) {
      const ii = G.input('IMG:' + ag.image);
      G.add(`[${ii}:v]scale=${FW}:${FH}:force_original_aspect_ratio=increase,crop=${FW}:${FH},setsar=1,fps=${fps},trim=duration=${num(total)},setpts=PTS-STARTPTS,format=yuv420p[${bgl}]`);
    } else G.add(`color=c=${ffColor(ag.color || '#8a2c0f')}:s=${FW}x${FH}:r=${fps}:d=${num(total)},format=yuv420p,setsar=1[${bgl}]`);
    const ww = even(FW * 0.86), wh = even(FH * (vertical ? 0.16 : 0.24));
    const wl = G.label();
    G.add('[{AUDIO}:a]asplit=2[aw][aout]');
    if (ag.wave === 'bars') G.add(`[aw]showfreqs=s=${ww}x${wh}:mode=bar:ascale=sqrt:fscale=log:win_size=2048:colors=${ffColor(ag.waveColor || '#ffffff')},fps=${fps},format=rgba[${wl}]`);
    else G.add(`[aw]showwaves=s=${ww}x${wh}:mode=cline:rate=${fps}:scale=sqrt:colors=${ffColor(ag.waveColor || '#ffffff')},format=rgba[${wl}]`);
    const o = G.label();
    G.add(`[${bgl}][${wl}]overlay=x=(main_w-overlay_w)/2:y=main_h*${vertical ? '0.62' : '0.6'}:shortest=1[${o}]`);
    base = o;
  } else {
    pieces = buildPieces(v, range);
    if (!pieces.length) throw new Error('La partie à exporter est vide.');
    layout(pieces);
    if (vertical || square) {
      // Image composée en 16:9 (hauteur ≥ celle de la sortie), puis recadrée sur la personne.
      H = even(Math.max(FH * (square ? 1 : 1), 360));
      H = even(Math.min(H, Math.max(720, v.height || 720)));
      const main = (v.cams || {})[v.trackId];
      const sz = main ? camSize(main) : v.width && v.height ? { w: v.width, h: v.height } : { w: 16, h: 9 };
      W = even(H * Math.max(1, sz.w / sz.h));
    }
    const CW = vertical || square ? even(square ? H : H * 9 / 16) : 0;
    const vb = assemble(G, { ...v, gaps: range.gaps }, pieces, W, H, fps, !opts.noTransitions, CW);
    base = vb;
    if (vertical || square) {
      const cmds = reframeCommands(v, pieces, total, W, H, CW);
      const cmdName = `acc-cadrage-${process.pid}-${Date.now().toString(36)}.txt`;
      G.cmdFiles.push({ name: cmdName, text: cmds.map((c) => `${num(c.t)} crop@vr x ${c.x};`).join('\n') + '\n' });
      const o = G.label();
      G.add(`[${base}]sendcmd=f=${cmdName},crop@vr=w=${CW}:h=${H}:x=${cmds.length ? cmds[0].x : 0}:y=0,scale=${FW}:${FH},setsar=1[${o}]`);
      base = o;
    }
  }
  // Bibliothèque d'effets vidéo (toute l'image), puis éléments animés et titres 3D par-dessus.
  if (!v.audiogram) {
    const ctx = { W: FW, H: FH, fps };
    for (const z of v.effects || []) {
      if (z.on === false || !EffectsLib.videoById(z.fx) || !Number.isFinite(+z.s) || !Number.isFinite(+z.e)) continue;
      if ((z.target === 'person' || z.target === 'background') && Object.values(v.cams || {}).some((c) => c.mask)) continue;
      const it = EffectsLib.videoById(z.fx);
      const rs = outRanges(pieces, z.s, z.e);
      rs.forEach(([a0, a1], i) => {
        const b1 = it.maxLen ? Math.min(a1, a0 + it.maxLen) : a1;
        base = fxWindow(G, base, z, a0, b1, ctx, { noFadeIn: i > 0, noFadeOut: i < rs.length - 1 });
      });
    }
    for (const an of v.anims || []) {
      if (an.on === false || !an.path || !Number.isFinite(+an.s) || !Number.isFinite(+an.e) || (an.behind && Object.values(v.cams || {}).some((c) => c.mask))) continue;
      const rs = outRanges(pieces, an.s, an.e);
      if (!rs.length) continue;
      const a0 = rs[0][0], a1 = rs[rs.length - 1][1];
      base = animLayer(G, base, an, a0, a1 - a0, FW, FH, fps, Math.max(0, range.t0 - an.s));
    }
  }
  // Habillage : images dans l'image, bandeaux, images, logo.
  const margin = Math.round(Math.min(FW, FH) * 0.04);
  for (const ov of v.overlays || []) {
    const ranges = v.audiogram ? [[Math.max(0, ov.s - range.t0), Math.max(0, ov.e - range.t0)]].filter((r) => r[1] > r[0]) : outRanges(pieces, ov.s, ov.e);
    if (!ranges.length) continue;
    const frac = Math.max(0.05, Math.min(1, (+ov.size || 30) / 100 * (vertical && ov.kind !== 'pip' ? 1.7 : 1)));
    const ow = even(FW * Math.min(1, frac));
    const ol = G.label('o');
    const a0 = ranges[0][0], a1 = ranges[ranges.length - 1][1];
    const fades = [];
    if (+ov.fadeIn) fades.push(`fade=t=in:st=${num(a0)}:d=${num(+ov.fadeIn)}:alpha=1`);
    if (+ov.fadeOut) fades.push(`fade=t=out:st=${num(Math.max(a0, a1 - ov.fadeOut))}:d=${num(+ov.fadeOut)}:alpha=1`);
    const op = ov.opacity !== undefined && +ov.opacity < 100 ? `,colorchannelmixer=aa=${num(+ov.opacity / 100)}` : '';
    if (ov.kind === 'pip' && ov.cam && (v.cams || {})[ov.cam]) {
      const cam = v.cams[ov.cam];
      const sz = camSize(cam);
      const oh = even(ow * sz.h / sz.w);
      const pp = buildPieces({ ...v, overlays: [] }, range, ov.cam);
      layout(pp);
      const l = assemble(G, { ...v, gaps: range.gaps }, pp, ow, oh, fps, false);
      G.add(`[${l}]format=rgba${op}${fades.length ? ',' + fades.join(',') : ''}${ov.border ? `,pad=${ow + 8}:${oh + 8}:4:4:color=white` : ''}[${ol}]`);
    } else if (ov.path) {
      const ii = G.input('IMG:' + ov.path);
      G.add(`[${ii}:v]scale=${ow}:-2,format=rgba${op}${fades.length ? ',' + fades.join(',') : ''}[${ol}]`);
    } else continue;
    const [x, y] = (POS[ov.pos] || POS.bl)(margin);
    const o = G.label();
    G.add(`[${base}][${ol}]overlay=x=${x}:y=${y}:enable='${enableExpr(ranges)}':eof_action=pass[${o}]`);
    base = o;
  }
  if (v.logo && v.logo.path) {
    const lg = v.logo;
    const ii = G.input('IMG:' + lg.path);
    const lw = even(FW * Math.max(0.03, Math.min(0.5, (+lg.size || 12) / 100 * (vertical ? 1.6 : 1))));
    const ll = G.label('o');
    const op = lg.opacity !== undefined && +lg.opacity < 100 ? `,colorchannelmixer=aa=${num(+lg.opacity / 100)}` : '';
    G.add(`[${ii}:v]scale=${lw}:-2,format=rgba${op}[${ll}]`);
    const [x, y] = (POS[lg.pos] || POS.tr)(margin);
    const o = G.label();
    G.add(`[${base}][${ll}]overlay=x=${x}:y=${y}:shortest=1[${o}]`);
    base = o;
  }
  // Sous-titres incrustés : une suite d'images transparentes (une par sous-titre), en bas.
  if (v.subtitles && v.subtitles.burn && v.subtitles.burn.list) {
    const si = G.input('SUBS:' + v.subtitles.burn.list);
    const sl = G.label('o');
    G.add(`[${si}:v]scale=${FW}:-2,format=rgba[${sl}]`);
    const o = G.label();
    G.add(`[${base}][${sl}]overlay=x=0:y=main_h-overlay_h:eof_action=pass[${o}]`);
    base = o;
  }
  const fin = [];
  if (v.fade && +v.fade.start) fin.push(`fade=t=in:st=0:d=${num(+v.fade.start)}`);
  if (v.fade && +v.fade.end) fin.push(`fade=t=out:st=${num(Math.max(0, total - v.fade.end))}:d=${num(+v.fade.end)}`);
  // Plage de couleurs « limitée » (tv) imposée : une vidéo en plage complète (ProRes, certaines
  // caméras) faisait refuser l'image par l'encodeur matériel du Mac (h264_videotoolbox).
  fin.push(`trim=duration=${num(total)}`, 'scale=out_range=tv', 'format=yuv420p', 'setrange=tv');
  G.add(`[${base}]${fin.join(',')}[vout]`);
  return { inputs: G.inputs, graph: G.lines.join(';\n'), W, H, FW, FH, total, pieces, cmdFiles: G.cmdFiles, audioFromGraph: !!v.audiogram, fps };
}

// Arguments d'entrée FFmpeg pour la liste « inputs » du graphe.
function inputArgs(inputs, total) {
  const args = [];
  for (const inp of inputs) {
    if (inp.startsWith('IMG:')) args.push('-loop', '1', '-framerate', '25', '-t', String(Math.ceil(total + 2)), '-i', inp.slice(4));
    else if (inp.startsWith('ZIMG:')) args.push('-i', inp.slice(5));
    else if (inp.startsWith('SUBS:')) args.push('-f', 'concat', '-safe', '0', '-i', inp.slice(5));
    else args.push('-i', inp);
  }
  return args;
}

module.exports = { XFADE, fxWindow, maskedFx, joinSpec, buildGraph, buildPieces, inputArgs, adjFilters, camSize, reframeCommands, outRanges, layout };
