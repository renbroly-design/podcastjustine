// Éléments animés (bibliothèque d'effets vidéo) : flammes, feux d'artifice, étincelles, confettis,
// neige, pluie, fumée, bulles, cœurs, étoiles, paillettes. Chaque image est calculée à partir du
// temps seulement (même résultat à chaque rendu, aperçu fidèle à l'export), sur fond transparent.
/* exported Particles */
'use strict';
const Particles = (() => {
  const fr = (x) => x - Math.floor(x);
  const rnd = (i, k) => fr(Math.sin(i * 12.9898 + k * 78.233 + 0.5) * 43758.5453);
  const ZONES = { bottom: [0, 1, 0.62, 1], top: [0, 1, 0, 0.45], full: [0, 1, 0, 1], left: [0, 0.33, 0, 1], right: [0.67, 1, 0, 1], center: [0.25, 0.75, 0.2, 0.8] };
  const PALETTE = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93', '#ff924c', '#ffffff', '#f15bb5'];
  const hexRgb = (h) => { const s = String(h || '').replace('#', ''); if (!/^[0-9a-f]{6}$/i.test(s)) return null; return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]; };
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  const pick = (i, k, list) => list[Math.floor(rnd(i, k) * list.length) % list.length];

  // Parcourt les particules nées pendant [t - life, t] au rythme `rate` (par seconde).
  function each(t, rate, life, prewarm, fn) {
    const first = Math.floor((t - life) * rate), last = Math.floor(t * rate);
    for (let i = prewarm ? first : Math.max(0, first); i <= last; i++) {
      const age = t - i / rate;
      if (age < 0 || age > life) continue;
      fn(i, age);
    }
  }
  function heart(ctx, x, y, s) {
    ctx.beginPath();
    ctx.moveTo(x, y + s * 0.3);
    ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3);
    ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.75, x, y + s);
    ctx.bezierCurveTo(x, y + s * 0.75, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
    ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3);
    ctx.fill();
  }
  function sparkle(ctx, x, y, s) {
    ctx.beginPath();
    ctx.moveTo(x, y - s); ctx.quadraticCurveTo(x, y, x + s, y); ctx.quadraticCurveTo(x, y, x, y + s);
    ctx.quadraticCurveTo(x, y, x - s, y); ctx.quadraticCurveTo(x, y, x, y - s);
    ctx.fill();
  }

  // Dessine l'élément `id` à l'instant t (secondes) sur un contexte 2D de W×H (effacé avant).
  function draw(ctx, id, P, t, W, H) {
    P = P || {};
    const d = Math.max(0.1, (+P.density || 50) / 50), sz = Math.max(0.2, (+P.size || 100) / 100), sp = Math.max(0.2, (+P.speed || 100) / 100);
    const z = ZONES[P.zone] || ZONES.full;
    const X0 = z[0] * W, X1 = z[1] * W, Y0 = z[2] * H, Y1 = z[3] * H;
    const u = H / 720; // unité : 1 pixel d'une image en 720 lignes
    const col = hexRgb(P.color);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    switch (id) {
      case 'fire': {
        // Flammes : particules allongées qui montent vite, du blanc-jaune au rouge, en mode additif.
        ctx.globalCompositeOperation = 'lighter';
        const life = 1.25 / Math.sqrt(sp);
        each(t, 150 * d * (X1 - X0) / W, life, true, (i, age) => {
          const a = age / life;
          const lane = X0 + rnd(i, 1) * (X1 - X0);
          const x = lane + Math.sin(age * 7 + i) * 14 * u * a;
          const y = Y1 + 15 * u - age * (200 + 140 * rnd(i, 2)) * sp * u * sz;
          const r = (40 + 36 * rnd(i, 3)) * sz * u * (1 - a * 0.7);
          const c = a < 0.15 ? [255, 245, 200] : a < 0.4 ? [255, 175, 50] : a < 0.7 ? [245, 90, 20] : [160, 30, 10];
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(0.75, 1.5);
          const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
          g.addColorStop(0, rgba(c, 0.6 * Math.pow(1 - a, 1.2)));
          g.addColorStop(0.5, rgba(c, 0.25 * Math.pow(1 - a, 1.2)));
          g.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = g;
          ctx.fillRect(-r, -r, 2 * r, 2 * r);
          ctx.restore();
        });
        break;
      }
      case 'fireworks': {
        ctx.globalCompositeOperation = 'lighter';
        const every = 0.7 / d, rise = 0.9, burst = 1.9;
        const k0 = Math.max(0, Math.floor((t - rise - burst) / every)), k1 = Math.floor(t / every);
        for (let k = k0; k <= k1; k++) {
          const t0 = k * every + rnd(k, 9) * every * 0.5;
          const age = t - t0;
          if (age < 0 || age > rise + burst) continue;
          const bx = X0 + (0.1 + 0.8 * rnd(k, 1)) * (X1 - X0), by = Y0 + (0.15 + 0.6 * rnd(k, 2)) * (Y1 - Y0);
          const c = col || hexRgb(pick(k, 3, PALETTE));
          if (age < rise) {
            const q = age / rise, e = 1 - (1 - q) * (1 - q);
            const y = H + 10 * u - (H + 10 * u - by) * e;
            ctx.fillStyle = 'rgba(255,230,180,0.9)';
            ctx.beginPath(); ctx.arc(bx, y, 3 * u, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = 'rgba(255,180,80,0.35)';
            ctx.fillRect(bx - 1.5 * u, y, 3 * u, 40 * u);
            continue;
          }
          const b = age - rise, n = Math.round(90 * Math.sqrt(sz));
          const fade = Math.pow(1 - b / burst, 0.9);
          for (let j = 0; j < n; j++) {
            const ang = (j / n) * Math.PI * 2 + rnd(k, j) * 0.2, v = (150 + 140 * rnd(j, k + 5)) * sz * u;
            const x = bx + Math.cos(ang) * v * b * (1 - b * 0.25), y = by + Math.sin(ang) * v * b * (1 - b * 0.25) + 70 * u * b * b;
            const tw = 0.6 + 0.4 * Math.sin(b * 25 + j);
            const vx = Math.cos(ang) * v, vy = Math.sin(ang) * v + 140 * u * b;
            ctx.strokeStyle = rgba(c, fade * tw * 0.6);
            ctx.lineWidth = 2 * u * sz;
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - vx * 0.05, y - vy * 0.05); ctx.stroke();
            ctx.fillStyle = rgba([255, 255, 255].map((w, q) => Math.round((w + c[q]) / 2)), fade * tw);
            ctx.beginPath(); ctx.arc(x, y, 3.2 * u * sz, 0, Math.PI * 2); ctx.fill();
          }
          if (b < 0.15) { const g = ctx.createRadialGradient(bx, by, 0, bx, by, 90 * u * sz); g.addColorStop(0, rgba(c, 0.5 * (1 - b / 0.15))); g.addColorStop(1, rgba(c, 0)); ctx.fillStyle = g; ctx.fillRect(bx - 90 * u * sz, by - 90 * u * sz, 180 * u * sz, 180 * u * sz); }
        }
        break;
      }
      case 'sparks': {
        ctx.globalCompositeOperation = 'lighter';
        const c = col || [255, 204, 102];
        const ex = (X0 + X1) / 2, ey = P.zone === 'top' ? Y0 : Y1;
        const up = P.zone === 'top' ? 1 : -1, life = 1.3;
        ctx.lineCap = 'round';
        each(t, 160 * d, life, true, (i, age) => {
          const ang = (rnd(i, 1) - 0.5) * 1.2, v = (380 + 260 * rnd(i, 2)) * u * Math.sqrt(sz);
          const vx = Math.sin(ang) * v, vy = up * Math.cos(ang) * v;
          const x = ex + vx * age, y = ey + vy * age + 0.5 * 700 * u * age * age;
          const dx = vx * 0.02, dy = (vy + 700 * u * age) * 0.02;
          ctx.strokeStyle = rgba(c, 1 - age / life);
          ctx.lineWidth = 2.2 * u * sz;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - dx, y - dy); ctx.stroke();
        });
        break;
      }
      case 'confetti': {
        const life = (H + 60 * u) / (150 * sp * u);
        each(t, 45 * d * (X1 - X0) / W, life, true, (i, age) => {
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(age * 2 + i) * 30 * u;
          const y = -20 * u + age * (120 + 80 * rnd(i, 2)) * sp * u;
          if (y > H + 20 * u) return;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(age * (2 + 3 * rnd(i, 3)) + i);
          ctx.scale(1, Math.cos(age * (5 + 4 * rnd(i, 4)) + i));
          ctx.fillStyle = pick(i, 5, PALETTE);
          ctx.fillRect(-6 * sz * u, -3.5 * sz * u, 12 * sz * u, 7 * sz * u);
          ctx.restore();
        });
        break;
      }
      case 'snow': {
        const life = (H + 40 * u) / (55 * sp * u);
        each(t, 55 * d * (X1 - X0) / W, life, true, (i, age) => {
          const r = (2 + 4 * rnd(i, 2)) * sz * u;
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(age * (0.8 + rnd(i, 3)) + i) * 25 * u;
          const y = -10 * u + age * (35 + 40 * rnd(i, 4)) * sp * u * (r / (4 * u * sz));
          if (y > H + 10 * u) return;
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, 'rgba(255,255,255,0.95)'); g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        });
        break;
      }
      case 'rain': {
        const life = (H + 80 * u) / (950 * sp * u);
        ctx.strokeStyle = 'rgba(190,210,255,0.45)';
        ctx.lineWidth = 1.6 * u;
        ctx.beginPath();
        each(t, 320 * d * (X1 - X0) / W, life, true, (i, age) => {
          const v = (900 + 300 * rnd(i, 2)) * sp * u;
          const x = X0 + rnd(i, 1) * (X1 - X0 + 200 * u) - age * v * 0.18;
          const y = -40 * u + age * v;
          const L = (20 + 15 * rnd(i, 3)) * u;
          ctx.moveTo(x, y); ctx.lineTo(x + L * 0.18, y - L);
        });
        ctx.stroke();
        break;
      }
      case 'smoke': {
        const c = col || [190, 190, 195];
        const life = 5;
        each(t, 7 * d * (X1 - X0) / W, life, true, (i, age) => {
          const a = age / life;
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(age * 0.7 + i) * 40 * u + age * 15 * u;
          const y = Y1 + 40 * u - age * (35 + 20 * rnd(i, 2)) * u;
          const r = (50 + 170 * a) * sz * u;
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, rgba(c, 0.28 * Math.sin(Math.PI * Math.min(1, a * 1.2))));
          g.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = g; ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        });
        break;
      }
      case 'bubbles': {
        const life = (H * 0.9) / (80 * sp * u);
        each(t, 12 * d * (X1 - X0) / W, life, true, (i, age) => {
          const r = (8 + 22 * rnd(i, 2)) * sz * u;
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(age * 2 + i) * 18 * u;
          const y = Y1 + r - age * (60 + 60 * rnd(i, 3)) * sp * u;
          if (y < -r) return;
          const al = Math.min(1, age * 2) * 0.8;
          ctx.strokeStyle = `rgba(220,240,255,${al.toFixed(3)})`;
          ctx.lineWidth = 1.5 * u;
          ctx.fillStyle = `rgba(200,230,255,${(al * 0.12).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = `rgba(255,255,255,${(al * 0.8).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.18, 0, Math.PI * 2); ctx.fill();
        });
        break;
      }
      case 'hearts': {
        const life = 4;
        each(t, 6 * d * (X1 - X0) / W, life, true, (i, age) => {
          const a = age / life;
          const s = (22 + 26 * rnd(i, 2)) * sz * u;
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(age * 1.8 + i) * 25 * u;
          const y = Y1 - age * (80 + 50 * rnd(i, 3)) * u;
          const c = col || hexRgb(pick(i, 4, ['#ff4d6d', '#ff758f', '#c9184a', '#ff8fa3']));
          ctx.fillStyle = rgba(c, Math.min(1, age * 3) * (1 - a) * 0.95);
          heart(ctx, x, y, s);
        });
        break;
      }
      case 'stars': {
        ctx.globalCompositeOperation = 'lighter';
        const n = Math.round(40 * d);
        for (let i = 0; i < n; i++) {
          const x = X0 + rnd(i, 1) * (X1 - X0), y = Y0 + rnd(i, 2) * (Y1 - Y0);
          const tw = Math.max(0, Math.sin(t * (1.5 + 2.5 * rnd(i, 3)) + i * 7));
          const s = (9 + 14 * rnd(i, 4)) * sz * u * (0.6 + 0.4 * tw);
          const c = col || hexRgb(pick(i, 5, ['#ffffff', '#fff3b0', '#ffd166']));
          ctx.fillStyle = rgba(c, tw);
          sparkle(ctx, x, y, s);
          const g = ctx.createRadialGradient(x, y, 0, x, y, s * 1.6);
          g.addColorStop(0, rgba(c, 0.35 * tw)); g.addColorStop(1, rgba(c, 0));
          ctx.fillStyle = g; ctx.fillRect(x - s * 1.6, y - s * 1.6, s * 3.2, s * 3.2);
        }
        break;
      }
      case 'glitter': {
        ctx.globalCompositeOperation = 'lighter';
        const n = Math.round(160 * d);
        const c = col || [255, 215, 120];
        for (let i = 0; i < n; i++) {
          const x = X0 + rnd(i, 1) * (X1 - X0) + Math.sin(t * 0.5 + i) * 6 * u, y = Y0 + rnd(i, 2) * (Y1 - Y0) + t * 8 * u * rnd(i, 6);
          const tw = Math.pow(Math.max(0, Math.sin(t * (4 + 6 * rnd(i, 3)) + i * 3)), 3);
          if (tw < 0.02) continue;
          ctx.fillStyle = rgba(c, tw);
          sparkle(ctx, x, y % H, (3 + 6 * rnd(i, 4)) * u * (0.5 + tw));
        }
        break;
      }
      default: break;
    }
    ctx.restore();
  }
  const ids = ['fire', 'fireworks', 'sparks', 'confetti', 'snow', 'rain', 'smoke', 'bubbles', 'hearts', 'stars', 'glitter'];
  return { draw, ids, ZONES };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = { Particles };
