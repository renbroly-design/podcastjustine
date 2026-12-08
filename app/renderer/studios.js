// Studios graphiques : « Studio de miniature » (YouTube, Shorts, podcast, TikTok, Instagram) et
// « Studio de générique » (animé, avec musique et bruitages). Deux fenêtres séparées, même moteur :
// calques (textes, photos, formes, émojis), retouches, mise en page à la souris et au clavier,
// annuler / rétablir, charte graphique. Tout est réglable au lecteur d'écran (liste des éléments +
// formulaire des réglages), la zone de dessin est décrite et pilotable au clavier.
/* global studio, icon, TransitionLib */
/* exported Studios */
'use strict';
const Studios = (() => {
  const FONTS = [
    ['Montserrat', 'Montserrat.ttf'], ['Anton', 'Anton.ttf'], ['Bebas Neue', 'BebasNeue.ttf'], ['Poppins', 'Poppins-ExtraBold.ttf'],
    ['Playfair Display', 'PlayfairDisplay.ttf'], ['Pacifico', 'Pacifico.ttf'], ['Caveat', 'Caveat.ttf'], ['Lexend', 'Lexend.ttf'],
  ];
  let fontsReady = null;
  function loadFonts() {
    if (!fontsReady) {
      fontsReady = Promise.all(FONTS.map(([name, file]) => {
        try { const f = new FontFace(name, `url("fonts/${file}")`); document.fonts.add(f); return f.load().catch(() => null); } catch (e) { return null; }
      }));
    }
    return fontsReady;
  }

  // Réseaux : taille d'export, poids maximal, zones recadrées ou masquées (fractions de l'image).
  const NETS = {
    youtube: { name: 'YouTube (vidéo, 16:9)', w: 1920, h: 1080, max: 2 * 1024 * 1024, zones: [{ label: 'durée de la vidéo (coin masqué)', x: 0.8, y: 0.86, w: 0.2, h: 0.14, kind: 'hide' }] },
    shorts: { name: 'YouTube Shorts (9:16)', w: 1080, h: 1920, max: 2 * 1024 * 1024, zones: [{ label: 'boutons et titre en bas', x: 0, y: 0.8, w: 1, h: 0.2, kind: 'hide' }, { label: 'boutons à droite', x: 0.84, y: 0.45, w: 0.16, h: 0.4, kind: 'hide' }] },
    podcast: { name: 'Podcast YouTube (carré)', w: 1280, h: 1280, max: 2 * 1024 * 1024, zones: [] },
    tiktok: { name: 'TikTok (couverture 9:16)', w: 1080, h: 1920, max: 5 * 1024 * 1024, zones: [{ label: 'recadrage de la grille du profil (garder le titre au centre)', x: 0, y: 0, w: 1, h: 0.125, kind: 'crop' }, { label: 'recadrage de la grille du profil', x: 0, y: 0.875, w: 1, h: 0.125, kind: 'crop' }] },
    reels: { name: 'Instagram Reels (9:16)', w: 1080, h: 1920, max: 8 * 1024 * 1024, zones: [{ label: 'hors du fil (4:5)', x: 0, y: 0, w: 1, h: 0.148, kind: 'crop' }, { label: 'hors du fil (4:5)', x: 0, y: 0.852, w: 1, h: 0.148, kind: 'crop' }] },
  };
  const EMOJIS = ['😂', '😮', '🔥', '❤️', '👏', '🎙️', '💡', '✨', '👉', '❓', '⚠️', '✅', '🙌', '😍', '🤔', '🎧'];
  const ANIMS_IN = [['none', 'Aucune (apparaît d’un coup)'], ['fade', 'Fondu'], ['left', 'Glisse depuis la gauche'], ['right', 'Glisse depuis la droite'], ['up', 'Monte depuis le bas'], ['down', 'Descend depuis le haut'], ['zoom', 'Zoom'], ['pop', 'Apparition avec rebond'], ['words', 'Mot par mot (textes)']];
  const ANIMS_OUT = [['none', 'Aucune'], ['fade', 'Fondu'], ['left', 'Part vers la gauche'], ['right', 'Part vers la droite'], ['up', 'Part vers le haut'], ['zoom', 'Zoom arrière']];

  const uid = () => 'l' + Math.random().toString(36).slice(2, 9);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const easeBack = (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
  const pct = (v) => `${Math.round(v * 100)} %`;
  const imgCache = new Map();
  function img(url) {
    if (!url) return null;
    let e = imgCache.get(url);
    if (!e) { e = { im: new Image(), ok: false }; e.im.onload = () => { e.ok = true; if (e.cb) e.cb(); }; e.im.src = url; imgCache.set(url, e); }
    return e;
  }
  function lum(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 0.5;
    const n = parseInt(m[1], 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

  // ---------- Dessin ----------
  function posOf(l, net) { return { ...(l.pos.base || {}), ...((l.pos[net]) || {}) }; }
  function layerVisible(l, t) { if (l.hidden) return false; if (t === undefined || t === null) return true; return t >= (+l.tin || 0) - 1e-6 && t <= (l.tout === undefined || l.tout === null ? 1e9 : +l.tout); }
  // État d'animation d'un calque à l'instant t : décalage, échelle, opacité, mots visibles.
  function animState(l, t, W, H) {
    const s = { dx: 0, dy: 0, sc: 1, a: 1, words: null };
    if (t === undefined || t === null) return s;
    const din = +l.animInDur || 0.6, dout = +l.animOutDur || 0.5;
    const pin = clamp((t - (+l.tin || 0)) / din, 0, 1), e = easeOut(pin);
    switch (l.animIn) {
      case 'fade': s.a *= e; break;
      case 'left': s.dx -= (1 - e) * W * 0.4; s.a *= Math.min(1, pin * 2); break;
      case 'right': s.dx += (1 - e) * W * 0.4; s.a *= Math.min(1, pin * 2); break;
      case 'up': s.dy += (1 - e) * H * 0.3; s.a *= Math.min(1, pin * 2); break;
      case 'down': s.dy -= (1 - e) * H * 0.3; s.a *= Math.min(1, pin * 2); break;
      case 'zoom': s.sc *= 0.5 + 0.5 * e; s.a *= e; break;
      case 'pop': s.sc *= pin >= 1 ? 1 : Math.max(0.01, easeBack(pin)); s.a *= Math.min(1, pin * 3); break;
      case 'words': s.words = Math.max(0, (t - (+l.tin || 0)) / Math.max(0.15, +l.wordDelay || 0.3)); break;
      default: break;
    }
    if (l.tout !== undefined && l.tout !== null && l.animOut && l.animOut !== 'none') {
      const pout = clamp(((+l.tout) - t) / dout, 0, 1), f = easeOut(pout);
      if (pout < 1) {
        if (l.animOut === 'fade') s.a *= f;
        else if (l.animOut === 'left') s.dx -= (1 - f) * W * 0.4;
        else if (l.animOut === 'right') s.dx += (1 - f) * W * 0.4;
        else if (l.animOut === 'up') s.dy -= (1 - f) * H * 0.3;
        else if (l.animOut === 'zoom') { s.sc *= 0.5 + 0.5 * f; s.a *= f; }
      }
    }
    return s;
  }
  function drawBackground(ctx, doc, W, H, extra) {
    const bg = doc.bg || {};
    ctx.save();
    const adj = bg.adjust || {};
    const filt = `brightness(${100 + (+adj.brightness || 0)}%) contrast(${100 + (+adj.contrast || 0)}%) saturate(${100 + (+adj.saturation || 0)}%)${+adj.blur ? ` blur(${Math.round(adj.blur * W / 1920)}px)` : ''}`;
    if ((bg.kind === 'image' || bg.kind === 'frame') && bg.url) {
      const e = img(bg.url);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      if (e && e.ok) {
        const im = e.im, sc = Math.max(W / im.width, H / im.height);
        ctx.filter = filt;
        const ox = ((bg.focusX === undefined ? 0.5 : bg.focusX)) * (W - im.width * sc);
        ctx.drawImage(im, ox, (H - im.height * sc) / 2, im.width * sc, im.height * sc);
        ctx.filter = 'none';
      }
    } else if (bg.kind === 'video' && extra && extra.video) {
      const v = extra.video, sc = Math.max(W / (v.videoWidth || 16), H / (v.videoHeight || 9));
      ctx.filter = bg.blur ? `${filt} blur(${Math.round(W / 60)}px)` : filt;
      ctx.drawImage(v, (W - v.videoWidth * sc) / 2, (H - v.videoHeight * sc) / 2, v.videoWidth * sc, v.videoHeight * sc);
      ctx.filter = 'none';
    } else if (bg.kind === 'gradient') {
      const a = ((+bg.angle || 135) * Math.PI) / 180, cx = W / 2, cy = H / 2, r = Math.hypot(W, H) / 2;
      const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      g.addColorStop(0, bg.color || '#8a2c0f'); g.addColorStop(1, bg.color2 || '#1e3a5f');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    } else { ctx.fillStyle = bg.color || '#8a2c0f'; ctx.fillRect(0, 0, W, H); }
    if (+adj.vignette) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${clamp(+adj.vignette / 100, 0, 0.9)})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  }
  function textLines(l) { return String(l.text || '').split('\n'); }
  function fontOf(l, px) { return `${l.italic ? 'italic ' : ''}${l.bold === false ? '400' : '800'} ${Math.round(px)}px "${l.font || 'Montserrat'}", system-ui, sans-serif`; }
  // Boîte d'un calque (pour la sélection, l'alignement et le contrôle de lisibilité).
  function bbox(ctx, l, W, H, net) {
    const p = posOf(l, net), U = Math.min(W, H);
    if (l.type === 'text') {
      const px = (+p.size || 0.08) * U;
      ctx.font = fontOf(l, px);
      const lines = textLines(l), w = Math.max(10, ...lines.map((x) => ctx.measureText(x).width));
      const h = lines.length * px * 1.15;
      return { x: p.x * W - w / 2 - px * 0.3, y: p.y * H - h / 2 - px * 0.2, w: w + px * 0.6, h: h + px * 0.4 };
    }
    if (l.type === 'scroll') return { x: 0, y: 0, w: W, h: H };
    const w = (+p.w || 0.3) * W;
    let h = w;
    if (l.type === 'image') { const e = img(l.url); if (e && e.ok) { const c = l.crop || {}; const iw = e.im.width * (1 - (+c.l || 0) - (+c.r || 0)), ih = e.im.height * (1 - (+c.t || 0) - (+c.b || 0)); h = l.shape === 'circle' ? w : w * ih / Math.max(1, iw); } }
    if (l.type === 'shape' && (l.kind === 'rect')) h = w * (+l.ratio || 0.5);
    if (l.type === 'shape' && l.kind === 'arrow') h = w * 0.45;
    return { x: p.x * W - w / 2, y: p.y * H - h / 2, w, h };
  }
  function drawText(ctx, l, W, H, net, st) {
    const p = posOf(l, net), U = Math.min(W, H), px = (+p.size || 0.08) * U;
    ctx.font = fontOf(l, px);
    ctx.textBaseline = 'middle';
    const lines = textLines(l);
    let shown = st && st.words !== null ? Math.floor(st.words) + 1 : Infinity;
    const lh = px * 1.15, total = lines.length * lh;
    const widths = lines.map((x) => ctx.measureText(x).width);
    const maxw = Math.max(1, ...widths);
    const align = l.align || 'center';
    const left = p.x * W - (align === 'center' ? maxw / 2 : align === 'right' ? maxw : 0);
    if (l.band && l.band.on) {
      const pad = px * 0.35;
      ctx.save(); ctx.globalAlpha *= clamp((+l.band.opacity || 80) / 100, 0, 1);
      ctx.fillStyle = l.band.color || '#000000';
      const r = (+l.band.radius || 0) / 100 * px;
      const bx = left - pad, by = p.y * H - total / 2 - pad * 0.6, bw = maxw + pad * 2, bh = total + pad * 1.2;
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, r); else ctx.rect(bx, by, bw, bh); ctx.fill();
      ctx.restore();
    }
    lines.forEach((line, i) => {
      const y = p.y * H - total / 2 + lh * (i + 0.5);
      const lw = widths[i];
      let x = align === 'center' ? p.x * W - lw / 2 : align === 'right' ? p.x * W - lw : p.x * W;
      const words = line.split(/(\s+)/);
      for (const w of words) {
        if (!w) continue;
        if (/\S/.test(w)) { if (shown <= 0) return; shown--; }
        const ww = ctx.measureText(w).width;
        const hl = l.highlight && l.highlight.word && w.replace(/[.,!?;:«»"']/g, '').toLowerCase() === String(l.highlight.word).toLowerCase();
        ctx.save();
        if (l.glow && l.glow.on) { ctx.shadowColor = l.glow.color || '#ffd400'; ctx.shadowBlur = px * 0.5; }
        else if (l.shadow && l.shadow.on) { ctx.shadowColor = 'rgba(0,0,0,0.65)'; ctx.shadowBlur = px * 0.18; ctx.shadowOffsetX = px * 0.06; ctx.shadowOffsetY = px * 0.08; }
        ctx.lineJoin = 'round';
        if (l.outline2 && +l.outline2.w) { ctx.strokeStyle = l.outline2.color || '#000000'; ctx.lineWidth = (+(l.outline && l.outline.w) || 0) * px / 50 + (+l.outline2.w) * px / 50 * 2; ctx.strokeText(w, x, y); }
        if (l.outline && +l.outline.w) { ctx.strokeStyle = l.outline.color || '#000000'; ctx.lineWidth = (+l.outline.w) * px / 50; ctx.strokeText(w, x, y); }
        ctx.shadowColor = 'transparent';
        if (hl) ctx.fillStyle = l.highlight.color || '#ffd400';
        else if (l.gradient && l.gradient.on) { const g = ctx.createLinearGradient(0, y - px / 2, 0, y + px / 2); g.addColorStop(0, l.color || '#ffffff'); g.addColorStop(1, l.gradient.color2 || '#ffd400'); ctx.fillStyle = g; }
        else ctx.fillStyle = l.color || '#ffffff';
        ctx.fillText(w, x, y);
        ctx.restore();
        x += ww;
      }
    });
  }
  function silhouette(im, sw, sh, color) {
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw)); c.height = Math.max(1, Math.round(sh));
    const x = c.getContext('2d'); x.drawImage(im, 0, 0, c.width, c.height); x.globalCompositeOperation = 'source-in'; x.fillStyle = color; x.fillRect(0, 0, c.width, c.height);
    return c;
  }
  function drawImageLayer(ctx, l, W, H, net) {
    const e = img(l.url);
    if (!e || !e.ok) return;
    const b = bbox(ctx, l, W, H, net), im = e.im, c = l.crop || {};
    const sx = im.width * (+c.l || 0), sy = im.height * (+c.t || 0), sw = im.width * (1 - (+c.l || 0) - (+c.r || 0)), sh = im.height * (1 - (+c.t || 0) - (+c.b || 0));
    const a = l.adjust || {};
    ctx.save();
    if (l.flip) { ctx.translate(b.x + b.w / 2, 0); ctx.scale(-1, 1); ctx.translate(-(b.x + b.w / 2), 0); }
    // Contour façon autocollant (sur les images détourées surtout) : silhouette colorée tout autour.
    if (l.sticker && +l.sticker.w) {
      const r = (+l.sticker.w) * b.w / 400;
      const sil = silhouette(im, b.w, b.h, l.sticker.color || '#ffffff');
      for (let k = 0; k < 16; k++) { const ang = (k / 16) * Math.PI * 2; ctx.drawImage(sil, sx * 0 + b.x + Math.cos(ang) * r, b.y + Math.sin(ang) * r, b.w, b.h); }
    }
    if (l.shadow && l.shadow.on) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = b.w * 0.04; ctx.shadowOffsetX = b.w * 0.015; ctx.shadowOffsetY = b.w * 0.02; }
    ctx.beginPath();
    const rr = l.shape === 'rounded' ? b.w * 0.08 : 0;
    if (l.shape === 'circle') ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
    else if (ctx.roundRect) ctx.roundRect(b.x, b.y, b.w, b.h, rr); else ctx.rect(b.x, b.y, b.w, b.h);
    if (l.shape === 'circle' || l.shape === 'rounded' || (l.border && +l.border.w)) {
      if (l.shadow && l.shadow.on) { ctx.fillStyle = 'rgba(0,0,0,0.01)'; ctx.fill(); }
      ctx.shadowColor = 'transparent';
      ctx.save(); ctx.clip();
      ctx.filter = `brightness(${100 + (+a.brightness || 0)}%) contrast(${100 + (+a.contrast || 0)}%) saturate(${100 + (+a.saturation || 0)}%)`;
      ctx.drawImage(im, sx, sy, sw, sh, b.x, b.y, b.w, b.h);
      ctx.restore();
      if (l.border && +l.border.w) { ctx.lineWidth = (+l.border.w) * b.w / 300; ctx.strokeStyle = l.border.color || '#ffffff'; ctx.stroke(); }
    } else {
      ctx.filter = `brightness(${100 + (+a.brightness || 0)}%) contrast(${100 + (+a.contrast || 0)}%) saturate(${100 + (+a.saturation || 0)}%)`;
      ctx.drawImage(im, sx, sy, sw, sh, b.x, b.y, b.w, b.h);
    }
    ctx.restore();
  }
  function drawShape(ctx, l, W, H, net) {
    const b = bbox(ctx, l, W, H, net);
    ctx.save();
    ctx.fillStyle = l.color || '#ffd400'; ctx.strokeStyle = l.color || '#ffd400';
    if (l.shadow && l.shadow.on) { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = b.w * 0.05; ctx.shadowOffsetY = b.w * 0.02; }
    if (l.kind === 'circle') { ctx.beginPath(); ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2); ctx.fill(); }
    else if (l.kind === 'ring') { ctx.beginPath(); ctx.lineWidth = Math.max(2, b.w * 0.06); ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2 - ctx.lineWidth / 2, b.h / 2 - ctx.lineWidth / 2, 0, 0, Math.PI * 2); ctx.stroke(); }
    else if (l.kind === 'arrow') {
      const x0 = b.x, x1 = b.x + b.w, cy = b.y + b.h / 2, t = b.h * 0.28, hw = b.w * 0.35;
      ctx.beginPath(); ctx.moveTo(x0, cy - t / 2); ctx.lineTo(x1 - hw, cy - t / 2); ctx.lineTo(x1 - hw, b.y); ctx.lineTo(x1, cy); ctx.lineTo(x1 - hw, b.y + b.h); ctx.lineTo(x1 - hw, cy + t / 2); ctx.lineTo(x0, cy + t / 2); ctx.closePath(); ctx.fill();
    } else if (l.kind === 'emoji') {
      ctx.font = `${Math.round(b.w * 0.85)}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(l.emoji || '🔥', b.x + b.w / 2, b.y + b.h / 2);
    } else { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(b.x, b.y, b.w, b.h, (+l.radius || 0) / 100 * b.h); else ctx.rect(b.x, b.y, b.w, b.h); ctx.fill(); }
    ctx.restore();
  }
  function drawScroll(ctx, l, W, H, t) {
    const lines = String(l.text || '').split('\n');
    const px = (+((l.pos.base || {}).size) || 0.045) * Math.min(W, H), lh = px * 1.5;
    const totalH = lines.length * lh;
    const tin = +l.tin || 0, tout = l.tout === undefined || l.tout === null ? tin + 10 : +l.tout;
    const p = t === undefined || t === null ? 0.25 : clamp((t - tin) / Math.max(0.5, tout - tin), 0, 1);
    const y0 = H - p * (H + totalH);
    ctx.save(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      const y = y0 + i * lh;
      if (y < -lh || y > H + lh) return;
      const title = /^#\s*/.test(line);
      ctx.font = fontOf({ ...l, bold: title || l.bold }, title ? px * 1.3 : px);
      ctx.fillStyle = title ? (l.color2 || l.color || '#ffd400') : (l.color || '#ffffff');
      if (l.shadow && l.shadow.on) { ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = px * 0.2; }
      ctx.fillText(line.replace(/^#\s*/, ''), W / 2, y);
    });
    ctx.restore();
  }
  // Dessine tout le document (t : instant du générique, absent pour une miniature).
  function render(ctx, doc, W, H, net, t, extra = {}) {
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    drawBackground(ctx, doc, W, H, extra);
    for (const l of doc.layers) {
      if (!layerVisible(l, t)) continue;
      const st = animState(l, t, W, H);
      if (st.a <= 0.001 || st.sc <= 0.001) continue;
      const p = posOf(l, net);
      ctx.save();
      ctx.globalAlpha = clamp((l.opacity === undefined ? 100 : +l.opacity) / 100, 0, 1) * st.a;
      const cx = p.x * W + st.dx, cy = p.y * H + st.dy;
      ctx.translate(cx, cy);
      if (+l.rotation) ctx.rotate(((+l.rotation) * Math.PI) / 180);
      if (st.sc !== 1) ctx.scale(st.sc, st.sc);
      ctx.translate(-p.x * W, -p.y * H);
      if (l.type === 'text') drawText(ctx, l, W, H, net, st);
      else if (l.type === 'image') drawImageLayer(ctx, l, W, H, net);
      else if (l.type === 'shape') drawShape(ctx, l, W, H, net);
      else if (l.type === 'scroll') drawScroll(ctx, l, W, H, t);
      ctx.restore();
    }
    ctx.restore();
  }

  // ---------- Fenêtre d'un studio ----------
  function create(kind, api) {
    const isThumb = kind === 'thumb';
    const P = isThumb ? 'ts' : 'gs';
    const el = api.el;
    let doc = null, variants = null, vi = 0, net = 'youtube', selId = null, hist = [], hi = -1, dlg = null, cv = null, ctx = null;
    let playT = null, playing = null, video = null, replaceId = null;
    const W = () => (isThumb ? NETS[net].w : (doc.format === '9:16' ? 1080 : 1920));
    const H = () => (isThumb ? NETS[net].h : (doc.format === '9:16' ? 1920 : 1080));
    const netKey = () => (isThumb ? net : 'base');
    const sel = () => doc.layers.find((l) => l.id === selId) || null;
    const $ = (id) => dlg.querySelector('#' + P + '-' + id);

    function newDoc() {
      const brand = api.prefs().brand || {};
      if (isThumb) {
        return { kind: 'thumb', bg: { kind: 'color', color: (brand.colors || [])[0] || '#8a2c0f', adjust: {} }, layers: [
          { id: uid(), type: 'text', name: 'Titre', text: api.title() || 'Titre de l’épisode', font: brand.font || 'Montserrat', color: '#ffffff', outline: { w: 6, color: '#000000' }, shadow: { on: true }, align: 'center', pos: { base: { x: 0.5, y: 0.78, size: 0.11 } } },
        ] };
      }
      return { kind: 'credits', format: '16:9', dur: 8, bg: { kind: 'gradient', color: (brand.colors || [])[0] || '#8a2c0f', color2: (brand.colors || [])[1] || '#1e3a5f', angle: 135, adjust: {} }, music: null, sounds: [], layers: [
        { id: uid(), type: 'text', name: 'Nom du podcast', text: 'À contre clichés', font: brand.font || 'Montserrat', color: '#ffffff', shadow: { on: true }, align: 'center', tin: 0.5, tout: 7.5, animIn: 'pop', animOut: 'fade', pos: { base: { x: 0.5, y: 0.45, size: 0.14 } } },
        { id: uid(), type: 'text', name: 'Sous-titre', text: api.title() || 'Épisode', font: brand.font || 'Montserrat', bold: false, color: '#ffffff', align: 'center', tin: 1.5, tout: 7.5, animIn: 'words', animOut: 'fade', pos: { base: { x: 0.5, y: 0.62, size: 0.06 } } },
      ] };
    }
    function describe() {
      const n = doc.layers.length;
      return `${isThumb ? `Miniature ${NETS[net].name}` : `Générique ${doc.format}, ${doc.dur} secondes`} : ${n} élément${n > 1 ? 's' : ''}${n ? ' — ' + doc.layers.map((l) => l.name || l.type).join(', ') : ''}.`;
    }
    function snapshot() { hist = hist.slice(0, hi + 1); hist.push(JSON.stringify({ doc, net })); if (hist.length > 60) hist.shift(); hi = hist.length - 1; }
    function change(label) { snapshot(); draw(); refreshList(); if (label) api.announce(label); }
    function undo(dir) {
      const k = hi + dir;
      if (k < 0 || k >= hist.length) { api.announce(dir < 0 ? 'Rien à annuler.' : 'Rien à rétablir.'); return; }
      hi = k; const s = JSON.parse(hist[k]); doc = s.doc; if (variants) variants[vi] = doc;
      draw(); refreshList(); renderProps(); api.announce(dir < 0 ? 'Annulé.' : 'Rétabli.');
    }
    function draw(t) {
      if (!cv) return;
      cv.width = W(); cv.height = H();
      render(ctx, doc, cv.width, cv.height, netKey(), isThumb ? null : (t === undefined ? playT : t), { video });
      // Repères : zones recadrées ou masquées par la plateforme, sélection.
      if (isThumb && $('zones').checked) {
        ctx.save(); ctx.setLineDash([16, 10]); ctx.lineWidth = 4;
        for (const z of NETS[net].zones) { ctx.strokeStyle = z.kind === 'hide' ? '#ff3b30' : '#ffd400'; ctx.strokeRect(z.x * cv.width, z.y * cv.height, z.w * cv.width, z.h * cv.height); }
        ctx.restore();
      }
      const l = sel();
      if (l && l.type !== 'scroll') {
        const b = bbox(ctx, l, cv.width, cv.height, netKey());
        ctx.save(); ctx.strokeStyle = '#00a2ff'; ctx.lineWidth = Math.max(2, cv.width / 480); ctx.setLineDash([10, 6]); ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.setLineDash([]); ctx.fillStyle = '#00a2ff'; const hs = cv.width / 60; ctx.fillRect(b.x + b.w - hs / 2, b.y + b.h - hs / 2, hs, hs); ctx.restore();
      }
      cv.setAttribute('aria-label', `Zone de dessin. ${describe()}${l ? ` Élément choisi : ${l.name || l.type}, à ${pct(posOf(l, netKey()).x)} de la largeur et ${pct(posOf(l, netKey()).y)} de la hauteur. Flèches : déplacer (Maj : plus vite) ; Alt + flèches : taille ; Suppr : retirer.` : ''}`);
      if (isThumb) drawMini();
    }
    // Aperçu « comme sur la plateforme » : en petit, sur fond clair et sombre, avec la durée.
    function drawMini() {
      for (const mode of ['light', 'dark']) {
        const c = $('mini-' + mode); if (!c) continue;
        const w = 240, h = Math.round(240 * H() / W());
        c.width = w; c.height = h;
        const x = c.getContext('2d');
        x.fillStyle = mode === 'dark' ? '#0f0f0f' : '#ffffff'; x.fillRect(0, 0, w, h);
        x.drawImage(cv, 0, 0, w, h);
        if (net === 'youtube') { x.fillStyle = 'rgba(0,0,0,0.8)'; x.fillRect(w - 44, h - 20, 40, 16); x.fillStyle = '#fff'; x.font = '600 11px system-ui'; x.fillText(api.durText(), w - 40, h - 8); }
      }
    }
    // Lisibilité : contraste du texte sur ce qui est derrière lui.
    function contrastReport() {
      const c = document.createElement('canvas'); c.width = W(); c.height = H();
      const x = c.getContext('2d');
      drawBackground(x, doc, c.width, c.height, { video });
      const out = [];
      for (const l of doc.layers.filter((y) => y.type === 'text' && !y.hidden)) {
        const b = bbox(x, l, c.width, c.height, netKey());
        const d = x.getImageData(clamp(Math.round(b.x), 0, c.width - 1), clamp(Math.round(b.y), 0, c.height - 1), clamp(Math.round(b.w), 1, c.width), clamp(Math.round(b.h), 1, c.height)).data;
        let r = 0, g = 0, bl = 0, n = 0;
        for (let i = 0; i < d.length; i += 40) { r += d[i]; g += d[i + 1]; bl += d[i + 2]; n++; }
        const hex = '#' + [r, g, bl].map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('');
        const back = l.band && l.band.on ? (l.band.color || '#000000') : hex;
        const ro = ratio(lum(l.color || '#ffffff'), lum(back));
        const outlined = (l.outline && +l.outline.w >= 4) || (l.band && l.band.on && +l.band.opacity >= 70);
        if (ro < 3 && !outlined) out.push(`« ${l.name || l.text} » : contraste faible (${ro.toFixed(1)} pour 1) ; ajoutez un contour, un bandeau ou changez la couleur.`);
        if (isThumb) for (const z of NETS[net].zones) {
          const zx = z.x * c.width, zy = z.y * c.height, zw = z.w * c.width, zh = z.h * c.height;
          if (b.x < zx + zw && b.x + b.w > zx && b.y < zy + zh && b.y + b.h > zy) out.push(`« ${l.name || l.text} » touche la zone « ${z.label} ».`);
        }
      }
      return out;
    }
    function refreshList() {
      const s = $('layers');
      if (!s) return;
      const keep = selId;
      s.textContent = '';
      doc.layers.slice().reverse().forEach((l) => s.appendChild(el('option', { value: l.id, text: `${l.name || l.type}${l.hidden ? ' (masqué)' : ''}${l.locked ? ' (verrouillé)' : ''}${l.group ? ' (groupe)' : ''}${!isThumb && l.tin !== undefined ? ` — de ${(+l.tin).toFixed(1)} à ${l.tout === undefined || l.tout === null ? 'la fin' : (+l.tout).toFixed(1)} s` : ''}` })));
      if (keep && doc.layers.some((l) => l.id === keep)) s.value = keep;
      $('count').textContent = describe();
      if (isThumb) { const w = contrastReport(); $('check').textContent = w.length ? 'À vérifier : ' + w.join(' ') : 'Lisibilité : bonne. Aucun texte dans les zones masquées.'; }
    }
    function select(id, say) { selId = id; if ($('layers')) $('layers').value = id || ''; renderProps(); draw(); if (say && sel()) api.announce(`${sel().name || sel().type} choisi.`); }

    // ---------- Réglages de l'élément choisi (formulaire accessible) ----------
    function field(label, input) { const id = `${P}-p-${Math.random().toString(36).slice(2, 7)}`; input.id = id; return el('div', { class: input.type === 'checkbox' ? 'field check' : 'field' }, input.type === 'checkbox' ? input : null, el('label', { for: id, text: label }), input.type === 'checkbox' ? null : input); }
    function num(v, min, max, step, on) { const i = el('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(v) }); i.addEventListener('change', () => on(clamp(parseFloat(String(i.value).replace(',', '.')) || 0, min, max))); return i; }
    function color(v, on) { const i = el('input', { type: 'color', value: v || '#ffffff' }); i.addEventListener('change', () => on(i.value)); return i; }
    function check(v, on) { const i = el('input', { type: 'checkbox' }); i.checked = !!v; i.addEventListener('change', () => on(i.checked)); return i; }
    function choice(v, opts, on) { const s = el('select', {}); for (const [k, t] of opts) s.appendChild(el('option', { value: k, text: t })); s.value = v; s.addEventListener('change', () => on(s.value)); return s; }
    function textIn(v, on, area) { const i = el(area ? 'textarea' : 'input', area ? { rows: '3' } : { type: 'text' }); i.value = v || ''; i.addEventListener('change', () => on(i.value)); return i; }
    function setPos(l, k, v) { l.pos[netKey()] = { ...(l.pos[netKey()] || {}), [k]: v }; }
    function renderProps() {
      const box = $('props');
      box.textContent = '';
      const l = sel();
      if (!l) { box.appendChild(el('p', { class: 'help', text: 'Choisissez un élément dans la liste, ou ajoutez-en un.' })); return; }
      const p = posOf(l, netKey());
      const up = (label) => change(label);
      const g = (title, ...kids) => { const fs = el('fieldset', {}, el('legend', { text: title })); for (const k of kids) if (k) fs.appendChild(k); box.appendChild(fs); };
      g('Élément', field('Nom', textIn(l.name, (v) => { l.name = v; up('Renommé.'); })),
        l.type !== 'scroll' ? field('Position horizontale (%)', num(Math.round(p.x * 100), -50, 150, 1, (v) => { setPos(l, 'x', v / 100); up(`Position horizontale : ${v} %.`); })) : null,
        l.type !== 'scroll' ? field('Position verticale (%)', num(Math.round(p.y * 100), -50, 150, 1, (v) => { setPos(l, 'y', v / 100); up(`Position verticale : ${v} %.`); })) : null,
        l.type === 'text' || l.type === 'scroll' ? field('Taille du texte (% de l’image)', num(Math.round((+p.size || 0.08) * 1000) / 10, 1, 40, 0.5, (v) => { setPos(l, 'size', v / 100); up(`Taille : ${v} %.`); }))
          : field('Largeur (% de l’image)', num(Math.round((+p.w || 0.3) * 100), 2, 200, 1, (v) => { setPos(l, 'w', v / 100); up(`Largeur : ${v} %.`); })),
        l.type !== 'scroll' ? field('Rotation (degrés)', num(+l.rotation || 0, -180, 180, 1, (v) => { l.rotation = v; up(`Rotation : ${v} degrés.`); })) : null,
        field('Opacité (%)', num(l.opacity === undefined ? 100 : +l.opacity, 0, 100, 5, (v) => { l.opacity = v; up(`Opacité : ${v} %.`); })));
      if (!isThumb) g('Mouvement (générique)',
        field('Apparaît à (secondes)', num(+l.tin || 0, 0, 120, 0.1, (v) => { l.tin = v; up(`Apparaît à ${v} s.`); })),
        field('Disparaît à (secondes, vide = jusqu’à la fin)', num(l.tout === undefined || l.tout === null ? doc.dur : +l.tout, 0, 120, 0.1, (v) => { l.tout = v; up(`Disparaît à ${v} s.`); })),
        l.type !== 'scroll' ? field('Animation d’entrée', choice(l.animIn || 'fade', ANIMS_IN, (v) => { l.animIn = v; up('Animation d’entrée choisie.'); })) : null,
        l.type !== 'scroll' ? field('Animation de sortie', choice(l.animOut || 'fade', ANIMS_OUT, (v) => { l.animOut = v; up('Animation de sortie choisie.'); })) : null,
        l.animIn === 'words' ? field('Délai entre les mots (secondes)', num(+l.wordDelay || 0.3, 0.1, 2, 0.05, (v) => { l.wordDelay = v; up('Délai réglé.'); })) : null);
      if (l.type === 'text' || l.type === 'scroll') {
        g('Texte', field(l.type === 'scroll' ? 'Lignes qui défilent (une par ligne ; « # » devant = titre)' : 'Texte (Entrée = nouvelle ligne)', textIn(l.text, (v) => { l.text = v; up('Texte modifié.'); }, true)),
          field('Police', choice(l.font || 'Montserrat', FONTS.map(([n]) => [n, n]), (v) => { l.font = v; up(`Police : ${v}.`); })),
          field('Gras', check(l.bold !== false, (v) => { l.bold = v; up(v ? 'Gras.' : 'Normal.'); })),
          field('Italique', check(!!l.italic, (v) => { l.italic = v; up(v ? 'Italique.' : 'Droit.'); })),
          field('Couleur', color(l.color, (v) => { l.color = v; up('Couleur choisie.'); })),
          l.type === 'scroll' ? field('Couleur des titres', color(l.color2 || '#ffd400', (v) => { l.color2 = v; up('Couleur des titres choisie.'); })) : null,
          l.type === 'text' ? field('Alignement', choice(l.align || 'center', [['left', 'À gauche'], ['center', 'Centré'], ['right', 'À droite']], (v) => { l.align = v; up('Alignement choisi.'); })) : null,
          field('Ombre portée', check(l.shadow && l.shadow.on, (v) => { l.shadow = { on: v }; up(v ? 'Ombre.' : 'Sans ombre.'); })));
        if (l.type === 'text') {
          g('Effets du texte',
            field('Dégradé de couleur', check(l.gradient && l.gradient.on, (v) => { l.gradient = { ...(l.gradient || {}), on: v }; up(v ? 'Dégradé.' : 'Sans dégradé.'); })),
            field('Seconde couleur du dégradé', color((l.gradient || {}).color2 || '#ffd400', (v) => { l.gradient = { ...(l.gradient || {}), color2: v }; up('Couleur du dégradé choisie.'); })),
            field('Épaisseur du contour (0 = aucun)', num((l.outline || {}).w || 0, 0, 30, 1, (v) => { l.outline = { ...(l.outline || {}), w: v }; up(`Contour : ${v}.`); })),
            field('Couleur du contour', color((l.outline || {}).color || '#000000', (v) => { l.outline = { ...(l.outline || {}), color: v }; up('Couleur du contour choisie.'); })),
            field('Second contour (épaisseur, 0 = aucun)', num((l.outline2 || {}).w || 0, 0, 30, 1, (v) => { l.outline2 = { ...(l.outline2 || {}), w: v }; up(`Second contour : ${v}.`); })),
            field('Couleur du second contour', color((l.outline2 || {}).color || '#ffffff', (v) => { l.outline2 = { ...(l.outline2 || {}), color: v }; up('Couleur choisie.'); })),
            field('Lueur', check(l.glow && l.glow.on, (v) => { l.glow = { ...(l.glow || {}), on: v }; up(v ? 'Lueur.' : 'Sans lueur.'); })),
            field('Couleur de la lueur', color((l.glow || {}).color || '#ffd400', (v) => { l.glow = { ...(l.glow || {}), color: v }; up('Couleur de la lueur choisie.'); })),
            field('Mot mis en valeur', textIn((l.highlight || {}).word || '', (v) => { l.highlight = { ...(l.highlight || {}), word: v.trim() }; up(v.trim() ? `« ${v.trim()} » mis en valeur.` : 'Plus de mot mis en valeur.'); })),
            field('Couleur du mot mis en valeur', color((l.highlight || {}).color || '#ffd400', (v) => { l.highlight = { ...(l.highlight || {}), color: v }; up('Couleur choisie.'); })),
            field('Bandeau derrière le texte', check(l.band && l.band.on, (v) => { l.band = { ...(l.band || {}), on: v }; up(v ? 'Bandeau.' : 'Sans bandeau.'); })),
            field('Couleur du bandeau', color((l.band || {}).color || '#000000', (v) => { l.band = { ...(l.band || {}), color: v }; up('Couleur du bandeau choisie.'); })),
            field('Opacité du bandeau (%)', num((l.band || {}).opacity ?? 80, 0, 100, 5, (v) => { l.band = { ...(l.band || {}), opacity: v }; up(`Bandeau : ${v} %.`); })),
            field('Arrondi du bandeau (%)', num((l.band || {}).radius || 0, 0, 100, 5, (v) => { l.band = { ...(l.band || {}), radius: v }; up(`Arrondi : ${v} %.`); })));
        }
      } else if (l.type === 'image') {
        const c = l.crop || {};
        g('Photo ou image',
          field('Description (lue au lecteur d’écran)', textIn(l.alt || '', (v) => { l.alt = v; up('Description enregistrée.'); })),
          field('Forme', choice(l.shape || 'rect', [['rect', 'Rectangle'], ['rounded', 'Coins arrondis'], ['circle', 'Rond']], (v) => { l.shape = v; up('Forme choisie.'); })),
          ...['l', 'r', 't', 'b'].map((k) => field(`Recadrer ${{ l: 'à gauche', r: 'à droite', t: 'en haut', b: 'en bas' }[k]} (%)`, num(Math.round((+c[k] || 0) * 100), 0, 45, 1, (v) => { l.crop = { ...(l.crop || {}), [k]: v / 100 }; up(`Recadrage : ${v} %.`); }))),
          field('Bordure (épaisseur, 0 = aucune)', num((l.border || {}).w || 0, 0, 40, 1, (v) => { l.border = { ...(l.border || {}), w: v }; up(`Bordure : ${v}.`); })),
          field('Couleur de la bordure', color((l.border || {}).color || '#ffffff', (v) => { l.border = { ...(l.border || {}), color: v }; up('Couleur choisie.'); })),
          field('Contour façon autocollant (épaisseur, 0 = aucun)', num((l.sticker || {}).w || 0, 0, 40, 1, (v) => { l.sticker = { ...(l.sticker || {}), w: v }; up(`Contour autocollant : ${v}.`); })),
          field('Couleur du contour autocollant', color((l.sticker || {}).color || '#ffffff', (v) => { l.sticker = { ...(l.sticker || {}), color: v }; up('Couleur choisie.'); })),
          field('Ombre portée', check(l.shadow && l.shadow.on, (v) => { l.shadow = { on: v }; up(v ? 'Ombre.' : 'Sans ombre.'); })),
          field('Retourner (miroir)', check(!!l.flip, (v) => { l.flip = v; up(v ? 'Retournée.' : 'À l’endroit.'); })),
          ...[['brightness', 'Luminosité'], ['contrast', 'Contraste'], ['saturation', 'Couleurs']].map(([k, n]) => field(`${n} (−100 à 100)`, num((l.adjust || {})[k] || 0, -100, 100, 5, (v) => { l.adjust = { ...(l.adjust || {}), [k]: v }; up(`${n} : ${v}.`); }))));
        const b = el('button', { type: 'button', text: 'Détourer la personne (retirer le fond de cette image)' });
        b.addEventListener('click', () => cutoutLayer(l));
        box.appendChild(el('div', { class: 'actions' }, b));
      } else if (l.type === 'shape') {
        g('Forme', field('Type', choice(l.kind || 'rect', [['rect', 'Rectangle'], ['circle', 'Cercle plein'], ['ring', 'Cercle d’attention'], ['arrow', 'Flèche'], ['emoji', 'Émoji']], (v) => { l.kind = v; up('Type choisi.'); })),
          l.kind === 'emoji' ? field('Émoji', choice(l.emoji || '🔥', EMOJIS.map((e) => [e, e]), (v) => { l.emoji = v; up(`Émoji ${v}.`); })) : field('Couleur', color(l.color || '#ffd400', (v) => { l.color = v; up('Couleur choisie.'); })),
          l.kind === 'rect' ? field('Hauteur (en % de la largeur)', num(Math.round((+l.ratio || 0.5) * 100), 5, 300, 5, (v) => { l.ratio = v / 100; up(`Hauteur : ${v} %.`); })) : null,
          l.kind === 'rect' ? field('Arrondi (%)', num(+l.radius || 0, 0, 50, 5, (v) => { l.radius = v; up(`Arrondi : ${v} %.`); })) : null,
          field('Ombre portée', check(l.shadow && l.shadow.on, (v) => { l.shadow = { on: v }; up(v ? 'Ombre.' : 'Sans ombre.'); })));
      }
      api.decorate(box);
    }

    // ---------- Actions ----------
    function add(l, label) { l.id = uid(); l.pos = l.pos || { base: { x: 0.5, y: 0.5 } }; if (!isThumb && l.tin === undefined) { l.tin = playT || 0; l.tout = doc.dur; l.animIn = l.animIn || 'fade'; l.animOut = l.animOut || 'fade'; } doc.layers.push(l); selId = l.id; change(label); renderProps(); }
    function addText() { const b = api.prefs().brand || {}; add({ type: 'text', name: 'Texte', text: 'Votre texte', font: b.font || 'Montserrat', color: '#ffffff', outline: { w: 5, color: '#000000' }, align: 'center', pos: { base: { x: 0.5, y: 0.5, size: 0.08 } } }, 'Texte ajouté au centre.'); }
    async function addImage() {
      const r = await studio.post.pickImage('Photo ou image à incruster');
      if (!r) return;
      const e = img(r.url); e.cb = () => draw();
      add({ type: 'image', name: r.name, url: r.url, rel: r.rel, shape: 'rect', pos: { base: { x: 0.5, y: 0.5, w: 0.35 } } }, `Image « ${r.name} » ajoutée au centre.`);
    }
    function addShape(k) { add({ type: 'shape', name: { rect: 'Rectangle', circle: 'Cercle', ring: 'Cercle d’attention', arrow: 'Flèche', emoji: 'Émoji' }[k], kind: k, color: '#ffd400', emoji: '🔥', pos: { base: { x: 0.5, y: 0.5, w: k === 'emoji' ? 0.12 : 0.2 } } }, `${{ rect: 'Rectangle', circle: 'Cercle', ring: 'Cercle d’attention', arrow: 'Flèche', emoji: 'Émoji' }[k]} ajouté.`); }
    function addScroll() { add({ type: 'scroll', name: 'Générique qui défile', text: '# À contre clichés\nAnimé par Justine\n\n# Invitée\nPrénom Nom\n\n# Merci de votre écoute', font: 'Montserrat', color: '#ffffff', color2: '#ffd400', shadow: { on: true }, tin: 0, tout: doc.dur, pos: { base: { x: 0.5, y: 0.5, size: 0.05 } } }, 'Générique qui défile ajouté.'); }
    async function frameBackground(cut) {
      api.announce('Image de la vidéo à la tête de lecture…');
      const f = await api.frameAt();
      if (!f) return;
      if (!cut) { doc.bg = { ...doc.bg, kind: 'frame', url: f.url, rel: f.file }; const e = img(f.url); e.cb = () => draw(); change('Fond : image de la vidéo à la tête de lecture.'); return; }
      api.announce('Détourage de la personne (IA sur l’ordinateur)…');
      const r = await studio.post.cutout(f.file);
      if (!r.ok) { api.announce('Détourage impossible : ' + r.message, true); return; }
      const e = img(r.url); e.cb = () => draw();
      add({ type: 'image', name: 'Personne détourée', url: r.url, rel: r.rel, sticker: { w: 10, color: '#ffffff' }, shadow: { on: true }, pos: { base: { x: 0.7, y: 0.55, w: 0.55 } } }, 'Personne détourée ajoutée, avec un contour blanc façon autocollant et une ombre.');
    }
    async function cutoutLayer(l) {
      if (!l.rel && !l.url) return;
      api.announce('Détourage de la personne sur l’image (IA sur l’ordinateur)…');
      const r = await studio.post.cutout(l.rel || decodeURIComponent(String(l.url).replace(/^file:\/\//, '')));
      if (!r.ok) { api.announce('Détourage impossible : ' + r.message, true); return; }
      l.url = r.url; l.rel = r.rel; l.sticker = l.sticker && +l.sticker.w ? l.sticker : { w: 10, color: '#ffffff' };
      const e = img(r.url); e.cb = () => draw();
      change('Fond retiré, contour façon autocollant ajouté.'); renderProps();
    }
    function moveSel(dx, dy, big) {
      const l = sel(); if (!l || l.locked) { if (l) api.announce('Élément verrouillé.'); return; }
      const step = big ? 0.05 : 0.01;
      const items = l.group ? doc.layers.filter((y) => y.group === l.group && !y.locked) : [l];
      for (const y of items) { const p = posOf(y, netKey()); setPos(y, 'x', p.x + dx * step); setPos(y, 'y', p.y + dy * step); }
      const p = posOf(l, netKey());
      change(`${pct(p.x)}, ${pct(p.y)}.`);
    }
    function resizeSel(d) {
      const l = sel(); if (!l || l.locked) return;
      const p = posOf(l, netKey());
      if (l.type === 'text' || l.type === 'scroll') { setPos(l, 'size', clamp((+p.size || 0.08) * (1 + d * 0.06), 0.01, 0.4)); change(`Taille ${(posOf(l, netKey()).size * 100).toFixed(1)} %.`); }
      else { setPos(l, 'w', clamp((+p.w || 0.3) * (1 + d * 0.06), 0.02, 2)); change(`Largeur ${pct(posOf(l, netKey()).w)}.`); }
    }
    function align(how) {
      const l = sel(); if (!l) return;
      const c = document.createElement('canvas').getContext('2d');
      const b = bbox(c, l, W(), H(), netKey()), p = posOf(l, netKey());
      const hw = b.w / W() / 2, hh = b.h / H() / 2;
      const m = 0.04;
      const set = { hcenter: ['x', 0.5], vcenter: ['y', 0.5], left: ['x', m + hw], right: ['x', 1 - m - hw], top: ['y', m + hh], bottom: ['y', 1 - m - hh] }[how];
      if (!set) return;
      setPos(l, set[0], set[1]);
      change({ hcenter: 'Centré horizontalement.', vcenter: 'Centré verticalement.', left: 'Aligné à gauche.', right: 'Aligné à droite.', top: 'Aligné en haut.', bottom: 'Aligné en bas.' }[how]);
      void p;
    }
    function reorder(d) {
      const i = doc.layers.findIndex((l) => l.id === selId), j = i + d;
      if (i < 0 || j < 0 || j >= doc.layers.length) { api.announce(d > 0 ? 'Déjà au premier plan.' : 'Déjà à l’arrière-plan.'); return; }
      [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]];
      change(d > 0 ? 'Avancé d’un plan.' : 'Reculé d’un plan.');
    }
    function act(a) {
      const l = sel();
      switch (a) {
        case 'text': addText(); break;
        case 'image': addImage(); break;
        case 'rect': case 'circle': case 'ring': case 'arrow': case 'emoji': addShape(a); break;
        case 'scroll': addScroll(); break;
        case 'frame': frameBackground(false); break;
        case 'person': frameBackground(true); break;
        case 'dup': if (l) { const c = JSON.parse(JSON.stringify(l)); c.id = uid(); c.name = (l.name || '') + ' (copie)'; for (const k of Object.keys(c.pos)) c.pos[k] = { ...c.pos[k], x: (c.pos[k].x ?? 0.5) + 0.03, y: (c.pos[k].y ?? 0.5) + 0.03 }; doc.layers.push(c); selId = c.id; change('Dupliqué.'); renderProps(); } break;
        case 'del': if (l) { doc.layers = doc.layers.filter((y) => y.id !== l.id); selId = null; change(`« ${l.name || l.type} » retiré.`); renderProps(); } break;
        case 'up': reorder(1); break;
        case 'down': reorder(-1); break;
        case 'lock': if (l) { l.locked = !l.locked; change(l.locked ? 'Verrouillé.' : 'Déverrouillé.'); } break;
        case 'hide': if (l) { l.hidden = !l.hidden; change(l.hidden ? 'Masqué.' : 'Affiché.'); } break;
        case 'group': if (l) { const i = doc.layers.indexOf(l), nx = doc.layers[i - 1]; if (l.group) { const g = l.group; doc.layers.forEach((y) => { if (y.group === g) delete y.group; }); change('Groupe défait.'); } else if (nx) { const g = 'g' + uid(); l.group = g; nx.group = g; change(`Groupé avec « ${nx.name || nx.type} » : ils bougent ensemble.`); } } break;
        case 'undo': undo(-1); break;
        case 'redo': undo(1); break;
        default: if (a.startsWith('align:')) align(a.slice(6));
      }
    }

    // ---------- Construction de la fenêtre ----------
    function ib(id, ico, label) { return el('button', { type: 'button', class: 'ib', id: `${P}-${id}`, 'data-icon': ico, 'aria-label': label, 'data-tip': label }, el('span', { class: 'lbl', text: label })); }
    function build() {
      dlg = el('dialog', { id: `${P}-dialog`, class: 'wide studio', 'aria-labelledby': `${P}-title` });
      const form = el('form', { method: 'dialog' });
      dlg.appendChild(form);
      form.appendChild(el('h2', { id: `${P}-title`, text: isThumb ? 'Studio de miniature' : 'Studio de générique' }));
      form.appendChild(el('p', { class: 'help', text: isThumb ? 'Une miniature pour chaque réseau : créez-la une fois, elle se décline dans tous les formats (chaque format reste modifiable). Zone de dessin : flèches pour déplacer, Alt + flèches pour la taille, Suppr pour retirer ; à la souris, glisser pour déplacer et tirer le carré bleu pour la taille.' : 'Un générique animé : textes, photos, logo, formes, émojis, fond (couleur, dégradé, image ou extrait de l’épisode), mouvement de chaque élément, musique et bruitages. Il est enregistré dans la bibliothèque de génériques, et se rouvre pour être modifié.' }));
      const tools = el('div', { class: 'actions studio-tools' },
        ib('a-text', 'type', 'Ajouter un texte'), ib('a-image', 'image', 'Ajouter une photo, un logo ou une image'),
        ib('a-rect', 'square', 'Ajouter un rectangle'), ib('a-circle', 'circle', 'Ajouter un cercle'), ib('a-ring', 'circle-help', 'Ajouter un cercle d’attention'), ib('a-arrow', 'arrow-up-right', 'Ajouter une flèche'), ib('a-emoji', 'smile', 'Ajouter un émoji'),
        isThumb ? ib('a-frame', 'monitor-play', 'Fond : image de la vidéo à la tête de lecture') : ib('a-scroll', 'list', 'Ajouter un générique qui défile'),
        isThumb ? ib('a-person', 'wand-sparkles', 'Personne de la vidéo détourée (fond retiré)') : null,
        ib('a-dup', 'copy', 'Dupliquer l’élément'), ib('a-del', 'trash-2', 'Retirer l’élément'), ib('a-up', 'bring-to-front', 'Avancer d’un plan'), ib('a-down', 'send-to-back', 'Reculer d’un plan'),
        ib('a-lock', 'lock', 'Verrouiller ou déverrouiller'), ib('a-hide', 'eye-off', 'Masquer ou afficher'), ib('a-group', 'group', 'Grouper avec l’élément en dessous (ou défaire)'),
        ib('a-undo', 'undo-2', 'Annuler (Cmd/Ctrl + Z)'), ib('a-redo', 'redo-2', 'Rétablir'));
      form.appendChild(tools);
      const alignSel = el('select', { id: `${P}-align` }, el('option', { value: '', text: 'Aligner l’élément…' }), ...[['hcenter', 'Centrer horizontalement'], ['vcenter', 'Centrer verticalement'], ['left', 'À gauche'], ['right', 'À droite'], ['top', 'En haut'], ['bottom', 'En bas']].map(([v, t]) => el('option', { value: v, text: t })));
      form.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-align`, text: 'Aligner' }), alignSel));
      cv = el('canvas', { id: `${P}-canvas`, class: 'studio-canvas', tabindex: '0', role: 'img' });
      ctx = cv.getContext('2d');
      const side = el('div', { class: 'studio-side' },
        el('div', { class: 'field' }, el('label', { for: `${P}-layers`, text: 'Éléments (du premier plan à l’arrière-plan)' }), el('select', { id: `${P}-layers`, size: '8' })),
        el('p', { id: `${P}-count`, class: 'help', 'aria-live': 'polite' }),
        el('div', { id: `${P}-props`, class: 'studio-props' }));
      form.appendChild(el('div', { class: 'studio-grid' }, el('div', { class: 'studio-stage' }, cv), side));
      // Réglages du document.
      const docBox = el('fieldset', {}, el('legend', { text: isThumb ? 'Format et fond' : 'Générique : durée, format, fond, son' }));
      if (isThumb) {
        docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-net`, text: 'Réseau (format, taille et zones à respecter)' }), el('select', { id: `${P}-net` }, ...Object.entries(NETS).map(([k, n]) => el('option', { value: k, text: n.name })))));
        const z = el('input', { type: 'checkbox', id: `${P}-zones` }); z.checked = true;
        docBox.appendChild(el('div', { class: 'field check' }, z, el('label', { for: `${P}-zones`, text: 'Afficher les zones recadrées (jaune) ou masquées (rouge) par la plateforme' })));
        docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-variant`, text: 'Version à comparer' }), el('select', { id: `${P}-variant` }, ...['A', 'B', 'C'].map((v, i) => el('option', { value: String(i), text: `Version ${v}` })))));
      } else {
        docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-name`, text: 'Nom dans la bibliothèque' }), el('input', { id: `${P}-name`, type: 'text', maxlength: '80' })));
        docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-dur`, text: 'Durée (secondes)' }), el('input', { id: `${P}-dur`, type: 'number', min: '1', max: '120', step: '0.5' })));
        docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-format`, text: 'Format' }), el('select', { id: `${P}-format` }, el('option', { value: '16:9', text: 'Horizontal 16:9 (YouTube)' }), el('option', { value: '9:16', text: 'Vertical 9:16 (extraits pour les réseaux)' }))));
      }
      docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-bg`, text: 'Fond' }), el('select', { id: `${P}-bg` }, el('option', { value: 'color', text: 'Couleur unie' }), el('option', { value: 'gradient', text: 'Dégradé' }), el('option', { value: 'image', text: 'Image choisie' }), isThumb ? el('option', { value: 'frame', text: 'Image de la vidéo (bouton ci-dessus)' }) : el('option', { value: 'video', text: 'Extrait de l’épisode (à la tête de lecture)' }))));
      docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-c1`, text: 'Couleur du fond' }), el('input', { id: `${P}-c1`, type: 'color' })));
      docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-c2`, text: 'Seconde couleur du dégradé' }), el('input', { id: `${P}-c2`, type: 'color' })));
      if (!isThumb) { const b = el('input', { type: 'checkbox', id: `${P}-vblur` }); docBox.appendChild(el('div', { class: 'field check' }, b, el('label', { for: `${P}-vblur`, text: 'Extrait de l’épisode flouté' }))); }
      for (const [k, n] of [['brightness', 'Luminosité du fond'], ['contrast', 'Contraste du fond'], ['saturation', 'Couleurs plus vives'], ['vignette', 'Assombrir les bords'], ['blur', 'Flou du fond']]) docBox.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-adj-${k}`, text: `${n} (${k === 'vignette' || k === 'blur' ? '0 à 100' : '−100 à 100'})` }), el('input', { id: `${P}-adj-${k}`, type: 'number', min: k === 'vignette' || k === 'blur' ? '0' : '-100', max: '100', step: '5' })));
      docBox.appendChild(el('div', { class: 'actions' }, el('button', { type: 'button', id: `${P}-bgimg`, text: 'Choisir l’image de fond…' })));
      form.appendChild(docBox);
      if (!isThumb) {
        const snd = el('fieldset', {}, el('legend', { text: 'Musique et bruitages' }),
          el('p', { id: `${P}-music-name`, class: 'help', text: 'Sans musique.' }),
          el('div', { class: 'actions' }, el('button', { type: 'button', id: `${P}-music`, text: 'Choisir une musique…' }), el('button', { type: 'button', id: `${P}-music-clear`, text: 'Sans musique' }), el('button', { type: 'button', id: `${P}-fitmusic`, text: 'Durée du générique = durée de la musique' })),
          el('div', { class: 'field' }, el('label', { for: `${P}-mfi`, text: 'Fondu d’entrée de la musique (secondes)' }), el('input', { id: `${P}-mfi`, type: 'number', min: '0', max: '10', step: '0.5' })),
          el('div', { class: 'field' }, el('label', { for: `${P}-mfo`, text: 'Fondu de sortie de la musique (secondes)' }), el('input', { id: `${P}-mfo`, type: 'number', min: '0', max: '10', step: '0.5' })),
          el('div', { class: 'field' }, el('label', { for: `${P}-sfxq`, text: 'Bruitage à placer (recherche dans la bibliothèque de bruitages)' }), el('input', { id: `${P}-sfxq`, type: 'search', placeholder: 'whoosh, applaudissements…' })),
          el('div', { class: 'field' }, el('label', { for: `${P}-sfxlist`, text: 'Bruitages trouvés' }), el('select', { id: `${P}-sfxlist`, size: '4' })),
          el('div', { class: 'actions' }, el('button', { type: 'button', id: `${P}-sfxadd`, text: 'Placer ce bruitage au moment affiché' })),
          el('div', { class: 'field' }, el('label', { for: `${P}-sounds`, text: 'Bruitages placés (Suppr pour retirer)' }), el('select', { id: `${P}-sounds`, size: '3' })));
        form.appendChild(snd);
        form.appendChild(el('div', { class: 'field' }, el('label', { for: `${P}-time`, text: 'Moment affiché (secondes)' }), el('input', { id: `${P}-time`, type: 'range', min: '0', max: '8', step: '0.1', value: '0' })));
      } else {
        form.appendChild(el('div', { class: 'studio-mini' }, el('p', { class: 'help', text: 'Aperçu comme sur la plateforme (fond clair et sombre) :' }), el('canvas', { id: `${P}-mini-light`, 'aria-hidden': 'true' }), el('canvas', { id: `${P}-mini-dark`, 'aria-hidden': 'true' })));
      }
      form.appendChild(el('p', { id: `${P}-check`, class: 'summary', 'aria-live': 'polite' }));
      const brand = el('div', { class: 'actions' },
        el('button', { type: 'button', id: `${P}-brand-save`, text: 'Enregistrer la charte (couleurs, police, logo)' }),
        el('button', { type: 'button', id: `${P}-brand-apply`, text: 'Appliquer la charte du podcast' }),
        isThumb ? el('button', { type: 'button', id: `${P}-tpl-save`, text: 'Enregistrer comme modèle…' }) : null,
        isThumb ? el('select', { id: `${P}-tpl`, 'aria-label': 'Modèles de miniature' }) : null);
      form.appendChild(brand);
      form.appendChild(el('div', { class: 'actions' },
        isThumb ? el('button', { type: 'button', class: 'primary', id: `${P}-export`, text: 'Exporter pour ce réseau' }) : el('button', { type: 'button', id: `${P}-play`, text: 'Aperçu animé' }),
        isThumb ? el('button', { type: 'button', id: `${P}-export-all`, text: 'Exporter pour tous les réseaux' }) : el('button', { type: 'button', class: 'primary', id: `${P}-save`, text: 'Enregistrer dans la bibliothèque de génériques' }),
        isThumb ? el('button', { type: 'button', id: `${P}-yt`, text: 'Utiliser pour YouTube' }) : null,
        el('button', { type: 'submit', value: 'close', text: 'Fermer' })));
      document.body.appendChild(dlg);
      wire();
      api.decorate(dlg);
    }

    function syncDocFields() {
      if (isThumb) { $('net').value = net; $('variant').value = String(vi); }
      else { $('name').value = doc.name || 'Générique'; $('dur').value = String(doc.dur); $('format').value = doc.format || '16:9'; $('vblur').checked = !!doc.bg.blur; $('time').max = String(doc.dur); $('mfi').value = String((doc.music || {}).fadeIn ?? 1); $('mfo').value = String((doc.music || {}).fadeOut ?? 2); $('music-name').textContent = doc.music ? `Musique : ${doc.music.name}.` : 'Sans musique.'; renderSounds(); }
      $('bg').value = doc.bg.kind || 'color'; $('c1').value = doc.bg.color || '#8a2c0f'; $('c2').value = doc.bg.color2 || '#1e3a5f';
      for (const k of ['brightness', 'contrast', 'saturation', 'vignette', 'blur']) $('adj-' + k).value = String((doc.bg.adjust || {})[k] || 0);
      if (isThumb) { const t = $('tpl'); t.textContent = ''; t.appendChild(el('option', { value: '', text: 'Modèles…' })); (api.prefs().thumbTemplates || []).forEach((m, i) => t.appendChild(el('option', { value: String(i), text: m.name }))); }
    }
    function renderSounds() {
      const s = $('sounds'); s.textContent = '';
      (doc.sounds || []).forEach((x, i) => s.appendChild(el('option', { value: String(i), text: `${x.name} à ${(+x.at).toFixed(1)} s` })));
    }
    function wire() {
      const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
      for (const a of ['text', 'image', 'rect', 'circle', 'ring', 'arrow', 'emoji', 'dup', 'del', 'up', 'down', 'lock', 'hide', 'group', 'undo', 'redo']) on('a-' + a, 'click', () => act(a));
      if (isThumb) { on('a-frame', 'click', () => act('frame')); on('a-person', 'click', () => act('person')); } else on('a-scroll', 'click', () => act('scroll'));
      on('align', 'change', () => { const v = $('align').value; $('align').value = ''; if (v) act('align:' + v); });
      on('layers', 'change', () => select($('layers').value, true));
      on('layers', 'keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); act('del'); } });
      // Clavier sur la zone de dessin.
      cv.addEventListener('keydown', (e) => {
        const k = e.key, mod = e.metaKey || e.ctrlKey;
        if (mod && k.toLowerCase() === 'z') { e.preventDefault(); act(e.shiftKey ? 'redo' : 'undo'); return; }
        if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); act('del'); return; }
        if (k === 'Tab' || !sel()) return;
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
        if (!d) return;
        e.preventDefault();
        if (e.altKey) resizeSel(d[0] || -d[1]); else moveSel(d[0], d[1], e.shiftKey);
      });
      // Souris : clic pour choisir, glisser pour déplacer (avec aimantation au centre et aux bords), carré bleu pour la taille.
      let drag = null;
      const pt = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * cv.width, y: (e.clientY - r.top) / r.height * cv.height }; };
      cv.addEventListener('pointerdown', (e) => {
        const p = pt(e);
        const c2 = cv.getContext('2d');
        const hit = doc.layers.slice().reverse().find((l) => { if (l.hidden || l.type === 'scroll') return false; const b = bbox(c2, l, cv.width, cv.height, netKey()); return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h; });
        const cur = sel();
        if (cur) { const b = bbox(c2, cur, cv.width, cv.height, netKey()); const hs = cv.width / 40; if (Math.abs(p.x - (b.x + b.w)) < hs && Math.abs(p.y - (b.y + b.h)) < hs && !cur.locked) { drag = { mode: 'size', l: cur, start: p, p0: posOf(cur, netKey()) }; cv.setPointerCapture(e.pointerId); return; } }
        if (!hit) { select(null); return; }
        select(hit.id, true);
        if (hit.locked) return;
        drag = { mode: 'move', l: hit, start: p, p0: posOf(hit, netKey()), grp: hit.group ? doc.layers.filter((y) => y.group === hit.group && y !== hit).map((y) => ({ y, p: posOf(y, netKey()) })) : [] };
        cv.setPointerCapture(e.pointerId);
      });
      cv.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const p = pt(e), dx = (p.x - drag.start.x) / cv.width, dy = (p.y - drag.start.y) / cv.height;
        if (drag.mode === 'size') {
          const f = 1 + (dx + dy);
          if (drag.l.type === 'text') setPos(drag.l, 'size', clamp((+drag.p0.size || 0.08) * f, 0.01, 0.4)); else setPos(drag.l, 'w', clamp((+drag.p0.w || 0.3) * f, 0.02, 2));
        } else {
          let nx = drag.p0.x + dx, ny = drag.p0.y + dy;
          const snap = 0.015; drag.snapped = '';
          if (Math.abs(nx - 0.5) < snap) { nx = 0.5; drag.snapped = 'centre'; }
          if (Math.abs(ny - 0.5) < snap) { ny = 0.5; drag.snapped = 'centre'; }
          for (const o of doc.layers) { if (o === drag.l || o.hidden) continue; const q = posOf(o, netKey()); if (Math.abs(nx - q.x) < snap) { nx = q.x; drag.snapped = `« ${o.name || o.type} »`; } if (Math.abs(ny - q.y) < snap) { ny = q.y; drag.snapped = `« ${o.name || o.type} »`; } }
          setPos(drag.l, 'x', nx); setPos(drag.l, 'y', ny);
          for (const g of drag.grp) { setPos(g.y, 'x', g.p.x + (nx - drag.p0.x)); setPos(g.y, 'y', g.p.y + (ny - drag.p0.y)); }
        }
        draw();
      });
      cv.addEventListener('pointerup', () => { if (!drag) return; const d = drag; drag = null; const p = posOf(d.l, netKey()); change(d.mode === 'size' ? 'Taille changée.' : `Déplacé : ${pct(p.x)}, ${pct(p.y)}${d.snapped ? `, aimanté à ${d.snapped}` : ''}.`); renderProps(); });
      // Document.
      on('bg', 'change', async () => { const k = $('bg').value; if (k === 'image' && !doc.bg.url) await pickBg(); doc.bg.kind = k; if (k === 'video') await loadVideo(); change('Fond choisi.'); });
      on('c1', 'change', () => { doc.bg.color = $('c1').value; change('Couleur du fond choisie.'); });
      on('c2', 'change', () => { doc.bg.color2 = $('c2').value; change('Couleur choisie.'); });
      for (const k of ['brightness', 'contrast', 'saturation', 'vignette', 'blur']) on('adj-' + k, 'change', () => { doc.bg.adjust = { ...(doc.bg.adjust || {}), [k]: +$('adj-' + k).value || 0 }; change('Retouche du fond appliquée.'); });
      on('bgimg', 'click', async () => { if (await pickBg()) { doc.bg.kind = 'image'; $('bg').value = 'image'; change('Image de fond choisie.'); } });
      on('brand-save', 'click', () => {
        const colors = [doc.bg.color, doc.bg.color2, ...doc.layers.filter((l) => l.type === 'text').map((l) => l.color)].filter(Boolean).slice(0, 5);
        const t = doc.layers.find((l) => l.type === 'text'), logo = doc.layers.find((l) => l.type === 'image' && /logo/i.test(l.name || ''));
        api.setPref('brand', { colors, font: t ? t.font : 'Montserrat', logo: logo ? { url: logo.url, rel: logo.rel, name: logo.name } : (api.prefs().brand || {}).logo });
        api.announce('Charte du podcast enregistrée : elle sert pour les miniatures, les génériques et les cartons.');
      });
      on('brand-apply', 'click', () => {
        const b = api.prefs().brand;
        if (!b) { api.announce('Aucune charte enregistrée : « Enregistrer la charte » d’abord.', true); return; }
        if (b.colors && b.colors[0]) doc.bg.color = b.colors[0];
        if (b.colors && b.colors[1]) doc.bg.color2 = b.colors[1];
        for (const l of doc.layers) if (l.type === 'text' || l.type === 'scroll') l.font = b.font || l.font;
        if (b.logo && b.logo.url && !doc.layers.some((l) => l.url === b.logo.url)) { const e = img(b.logo.url); e.cb = () => draw(); doc.layers.push({ id: uid(), type: 'image', name: 'Logo', url: b.logo.url, rel: b.logo.rel, pos: { base: { x: 0.88, y: 0.14, w: 0.14 } }, ...(isThumb ? {} : { tin: 0.3, tout: doc.dur, animIn: 'pop', animOut: 'fade' }) }); }
        syncDocFields(); change('Charte appliquée : couleurs, police et logo.');
      });
      if (isThumb) {
        on('net', 'change', () => { net = $('net').value; change(`Format : ${NETS[net].name}, ${NETS[net].w} × ${NETS[net].h}. Les éléments gardent leur place relative ; ajustez si besoin, ce format garde ses propres réglages.`); renderProps(); });
        on('zones', 'change', () => draw());
        on('variant', 'change', () => {
          const k = +$('variant').value;
          if (!variants[k]) variants[k] = JSON.parse(JSON.stringify(doc));
          vi = k; doc = variants[k]; selId = null; hist = []; hi = -1; snapshot(); syncDocFields(); draw(); refreshList(); renderProps();
          api.announce(`Version ${'ABC'[k]}${variants[k] ? '' : ' (copie de la précédente)'} : modifiez-la, puis exportez-la pour la comparer dans YouTube Studio.`);
        });
        on('export', 'click', () => exportNets([net]));
        on('export-all', 'click', () => exportNets(Object.keys(NETS)));
        on('yt', 'click', async () => { const f = await exportNets(['youtube'], true); if (f) { api.useForYouTube(f); api.announce('Miniature prête pour « Publier sur YouTube ».'); } });
        on('tpl-save', 'click', () => {
          const first = doc.layers.find((l) => l.type === 'text');
          const name = `Modèle ${(api.prefs().thumbTemplates || []).length + 1}${first ? ` (« ${String(first.text).split('\n')[0].slice(0, 30)} »)` : ''}`;
          const list = [...(api.prefs().thumbTemplates || []), { name, doc: JSON.parse(JSON.stringify(doc)) }].slice(-12);
          api.setPref('thumbTemplates', list); syncDocFields(); api.announce(`Modèle « ${name} » enregistré.`);
        });
        on('tpl', 'change', () => { const m = (api.prefs().thumbTemplates || [])[+$('tpl').value]; if (!m) return; doc = JSON.parse(JSON.stringify(m.doc)); variants[vi] = doc; for (const l of doc.layers) if (l.url) img(l.url).cb = () => draw(); syncDocFields(); change(`Modèle « ${m.name} » appliqué.`); });
      } else {
        on('dur', 'change', () => { doc.dur = clamp(+$('dur').value || 8, 1, 120); $('time').max = String(doc.dur); change(`Durée : ${doc.dur} secondes.`); });
        on('format', 'change', () => { doc.format = $('format').value; change(`Format ${doc.format}.`); });
        on('vblur', 'change', () => { doc.bg.blur = $('vblur').checked; change(doc.bg.blur ? 'Extrait flouté.' : 'Extrait net.'); });
        on('name', 'change', () => { doc.name = $('name').value.trim(); });
        on('time', 'input', () => { playT = +$('time').value; draw(); });
        on('time', 'change', () => api.announce(`Moment : ${(+$('time').value).toFixed(1)} s.`));
        on('music', 'click', async () => {
          const r = await studio.post.insertPrepare();
          if (!r || !r.ok) { if (r && !r.canceled) api.announce('Musique impossible : ' + r.message, true); return; }
          doc.music = { file: r.track.convertFrom || r.source || r.track.file, name: r.track.name, dur: r.duration, fadeIn: +$('mfi').value || 1, fadeOut: +$('mfo').value || 2 };
          syncDocFields(); change(`Musique : ${r.track.name} (${r.duration.toFixed(1)} s).`);
        });
        on('music-clear', 'click', () => { doc.music = null; syncDocFields(); change('Sans musique.'); });
        on('fitmusic', 'click', () => { if (!doc.music) { api.announce('Choisissez d’abord une musique.'); return; } doc.dur = Math.round(doc.music.dur * 10) / 10; for (const l of doc.layers) if (+l.tout > doc.dur || l.tout === undefined) l.tout = doc.dur; syncDocFields(); change(`Durée calée sur la musique : ${doc.dur} secondes.`); });
        on('mfi', 'change', () => { if (doc.music) doc.music.fadeIn = +$('mfi').value || 0; });
        on('mfo', 'change', () => { if (doc.music) doc.music.fadeOut = +$('mfo').value || 0; });
        let tm = null;
        on('sfxq', 'input', () => { clearTimeout(tm); tm = setTimeout(async () => { const list = await studio.post.sfxSearch($('sfxq').value, ''); const s = $('sfxlist'); s.textContent = ''; for (const x of list.slice(0, 60)) s.appendChild(el('option', { value: x.file, text: `${x.name} — ${x.catName}` })); api.announce(`${list.length} bruitage${list.length > 1 ? 's' : ''}.`); }, 300); });
        on('sfxadd', 'click', () => { const o = $('sfxlist').selectedOptions[0]; if (!o) { api.announce('Choisissez un bruitage.'); return; } doc.sounds = [...(doc.sounds || []), { file: o.value, name: o.textContent.split(' — ')[0], at: playT || 0, gainDb: 0 }]; renderSounds(); change(`Bruitage « ${o.textContent.split(' — ')[0]} » placé à ${(playT || 0).toFixed(1)} s.`); });
        on('sounds', 'keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); const i = +$('sounds').value; if (Number.isNaN(i)) return; const x = doc.sounds[i]; doc.sounds.splice(i, 1); renderSounds(); change(`Bruitage « ${x.name} » retiré.`); } });
        on('play', 'click', () => preview());
        on('save', 'click', () => saveCredits());
      }
      dlg.addEventListener('close', () => { stopPreview(); api.closed(); });
    }
    async function pickBg() {
      const r = await studio.post.pickImage('Image de fond');
      if (!r) return false;
      doc.bg.url = r.url; doc.bg.rel = r.rel;
      const e = img(r.url); e.cb = () => draw();
      return true;
    }
    async function loadVideo() {
      const v = await api.videoAt();
      if (!v) { api.announce('Pas de vidéo dans le projet : fond en couleur.', true); doc.bg.kind = 'color'; return; }
      doc.bg.video = { url: v.url, t0: v.t0 };
      video = document.createElement('video'); video.muted = true; video.playsInline = true; video.src = v.url;
      await new Promise((ok) => { video.onloadeddata = ok; video.onerror = ok; setTimeout(ok, 4000); });
      try { video.currentTime = v.t0; } catch (e) { /* rien */ }
      await new Promise((ok) => { video.onseeked = ok; setTimeout(ok, 1500); });
    }
    function stopPreview() { if (playing) { cancelAnimationFrame(playing.raf); playing = null; if (video) video.pause(); } }
    function preview() {
      if (playing) { stopPreview(); api.announce('Aperçu arrêté.'); return; }
      const t0 = performance.now();
      if (video && doc.bg.video) { try { video.currentTime = doc.bg.video.t0; video.play(); } catch (e) { /* rien */ } }
      playing = { raf: 0 };
      const step = () => { const t = (performance.now() - t0) / 1000; playT = Math.min(doc.dur, t); $('time').value = String(playT); draw(); if (t < doc.dur && playing) playing.raf = requestAnimationFrame(step); else stopPreview(); };
      api.announce('Aperçu animé (sans le son).');
      playing.raf = requestAnimationFrame(step);
    }
    // Rendu du générique : dessin image par image en temps réel, enregistré, puis musique et bruitages ajoutés.
    async function saveCredits() {
      stopPreview();
      doc.name = ($('name').value || doc.name || 'Générique').trim();
      if (doc.bg.kind === 'video' && !video) await loadVideo();
      const c = document.createElement('canvas'); c.width = W(); c.height = H();
      const x = c.getContext('2d');
      const stream = c.captureStream(30);
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      if (!mime) { api.announce('Enregistrement vidéo impossible sur cet ordinateur.', true); return; }
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 16e6 });
      const chunks = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const done = new Promise((ok) => { rec.onstop = ok; });
      api.announce(`Création du générique (${doc.dur} secondes, il se dessine en temps réel)…`);
      if (video && doc.bg.video) { try { video.currentTime = doc.bg.video.t0; await new Promise((ok) => { video.onseeked = ok; setTimeout(ok, 1500); }); video.play(); } catch (e) { /* rien */ } }
      render(x, doc, c.width, c.height, 'base', 0, { video });
      rec.start(250);
      const t0 = performance.now();
      await new Promise((ok) => {
        const step = () => { const t = (performance.now() - t0) / 1000; render(x, doc, c.width, c.height, 'base', Math.min(t, doc.dur), { video }); if (t < doc.dur + 0.2) requestAnimationFrame(step); else ok(); };
        requestAnimationFrame(step);
      });
      rec.stop(); await done;
      if (video) video.pause();
      const webm = new Uint8Array(await new Blob(chunks, { type: mime }).arrayBuffer());
      api.announce('Ajout de la musique et des bruitages…');
      const sounds = (doc.sounds || []).map((s) => ({ ...s }));
      const r = await studio.post.creditsRender({ webm, dur: doc.dur, w: c.width, h: c.height, name: doc.name, music: doc.music, sounds, doc, replaceId });
      if (!r.ok) { api.announce('Générique impossible : ' + r.message, true); return; }
      replaceId = r.item.id;
      api.beep('done');
      api.announce(`Générique « ${r.item.name} » enregistré dans la bibliothèque de génériques (${r.item.duration.toFixed(1)} s). Insérez-le depuis la bibliothèque, ou rouvrez-le ici pour le modifier.`);
    }
    async function exportNets(list, keepFile) {
      let last = null;
      const keep = net;
      for (const n of list) {
        net = n;
        const c = document.createElement('canvas'); c.width = NETS[n].w; c.height = NETS[n].h;
        render(c.getContext('2d'), doc, c.width, c.height, n, null, { video });
        let q = 0.92, blob;
        do { blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', q)); q -= 0.08; } while (blob.size > NETS[n].max && q > 0.4);
        const r = await studio.post.saveExport(`${api.title() || 'Miniature'} - miniature ${NETS[n].name.split(' (')[0]}${variants.filter(Boolean).length > 1 ? ' ' + 'ABC'[vi] : ''}`, 'jpg', new Uint8Array(await blob.arrayBuffer()));
        if (r.ok) last = r.file;
      }
      net = keep; draw();
      api.beep('done');
      api.announce(list.length > 1 ? `${list.length} miniatures exportées dans le dossier « Exports » du projet.` : `Miniature exportée : ${last}.`);
      return keepFile ? last : null;
    }

    async function open(opts = {}) {
      await loadFonts();
      if (!dlg) build();
      replaceId = opts.replaceId || null;
      if (opts.doc) doc = opts.doc;
      else if (!doc) doc = newDoc();
      if (isThumb && !variants) variants = [doc, null, null];
      for (const l of doc.layers) if (l.url) { const e = img(l.url); e.cb = () => draw(); }
      if (doc.bg && doc.bg.url) { const e = img(doc.bg.url); e.cb = () => draw(); }
      if (!isThumb && doc.bg.kind === 'video') await loadVideo();
      hist = []; hi = -1; snapshot();
      playT = 0;
      syncDocFields(); refreshList(); renderProps(); draw();
      dlg.showModal();
      cv.focus();
      api.announce(`${isThumb ? 'Studio de miniature' : 'Studio de générique'}. ${describe()}`);
    }
    return { open, render: (c, t) => render(c.getContext('2d'), doc, c.width, c.height, netKey(), t) };
  }

  return { create, render, NETS, FONTS, bbox, animState, loadFonts };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = { Studios };
