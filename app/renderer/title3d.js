// Titre en 3D (bibliothèque d'effets vidéo) : texte en relief, éclairé, animé, sur fond transparent.
// Dessiné avec three.js (bibliothèque libre, licence MIT) à partir des polices livrées avec l'app.
// Chaque image dépend seulement du temps : l'aperçu et l'export sont identiques.
import * as THREE from './three/three.module.js';
import { TTFLoader } from './three/TTFLoader.js';
import { Font } from './three/FontLoader.js';
import { TextGeometry } from './three/TextGeometry.js';

const fontCache = new Map();
const ease = (x) => { const q = Math.max(0, Math.min(1, x)); return 1 - Math.pow(1 - q, 3); };
const back = (x) => { const q = Math.max(0, Math.min(1, x)); const c = 1.7; return 1 + (c + 1) * Math.pow(q - 1, 3) + c * Math.pow(q - 1, 2); };

// fontBytes : contenu du fichier .ttf (ArrayBuffer). Renvoie { canvas, render(t), dispose() }.
export async function createTitle3D({ W, H, P, fontName, fontBytes, canvas }) {
  let json = fontCache.get(fontName);
  if (!json) { json = new TTFLoader().parse(fontBytes); fontCache.set(fontName, json); }
  const font = new Font(json);
  const cv = canvas || document.createElement('canvas');
  cv.width = W; cv.height = H;
  const renderer = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, W / H, 1, 20000);
  camera.position.set(0, 0, 1200);
  scene.add(new THREE.AmbientLight(0xffffff, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-400, 600, 900); scene.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, 0.9); rim.position.set(600, -200, 300); scene.add(rim);

  const text = String(P.text || 'Titre').slice(0, 80);
  const lines = text.split(/\s*\n\s*|\s*\|\s*/).filter(Boolean);
  const sizeK = Math.max(0.3, (+P.size || 100) / 100), depthK = Math.max(0.05, (+P.depth || 40) / 100);
  const fontSize = 100;
  const geos = lines.map((l) => {
    const g = new TextGeometry(l, { font, size: fontSize, depth: fontSize * 0.6 * depthK, curveSegments: 6, bevelEnabled: true, bevelThickness: 3, bevelSize: 2.2, bevelSegments: 3 });
    g.computeBoundingBox();
    return g;
  });
  const front = new THREE.MeshStandardMaterial({ color: new THREE.Color(P.color || '#ffd166'), roughness: 0.35, metalness: 0.15, transparent: true });
  const side = new THREE.MeshStandardMaterial({ color: new THREE.Color(P.side || '#8a2c0f'), roughness: 0.55, metalness: 0.1, transparent: true });
  const group = new THREE.Group();
  const lineH = fontSize * 1.25;
  let maxW = 1;
  geos.forEach((g, i) => {
    const bb = g.boundingBox;
    const w = bb.max.x - bb.min.x;
    maxW = Math.max(maxW, w);
    g.translate(-bb.min.x - w / 2, -(bb.max.y + bb.min.y) / 2 - (i - (geos.length - 1) / 2) * lineH, -(bb.max.z - bb.min.z) / 2);
    group.add(new THREE.Mesh(g, [front, side]));
  });
  scene.add(group);
  // Taille : le titre occupe environ 70 % de la largeur (taille 100 %), sans dépasser en hauteur.
  const visH = 2 * camera.position.z * Math.tan((camera.fov * Math.PI) / 360), visW = visH * (W / H);
  const base = Math.min((visW * 0.7) / maxW, (visH * 0.55) / (lineH * geos.length)) * sizeK;
  const posY = P.pos === 'top' ? visH * 0.28 : P.pos === 'bottom' ? -visH * 0.28 : 0;

  function render(t, dur) {
    const anim = P.anim || 'spinin';
    let rx = 0, ry = 0, s = base, z = 0, op = 1;
    if (anim === 'spinin') { const q = ease(t / 1.3); ry = (1 - q) * -Math.PI * 1.5; s = base * (0.25 + 0.75 * back(t / 1.3)); }
    else if (anim === 'zoomin') { const q = ease(t / 1.2); z = -6000 * (1 - q); op = Math.min(1, t / 0.4); }
    else if (anim === 'flipup') { rx = (1 - back(t / 1.1)) * (-Math.PI / 2); }
    else if (anim === 'swing') { ry = 0.38 * Math.sin(t * 1.6); rx = 0.08 * Math.sin(t * 1.1); s = base * Math.min(1, 0.6 + t / 1.5); }
    else if (anim === 'turn') { ry = t * 1.3; }
    // Disparition douce dans la dernière demi-seconde.
    if (dur && t > dur - 0.5) op *= Math.max(0, (dur - t) / 0.5);
    group.rotation.set(rx + 0.12 * Math.sin(t * 0.7), ry, 0);
    group.scale.setScalar(s);
    group.position.set(0, posY, z);
    front.opacity = side.opacity = op;
    renderer.render(scene, camera);
    return cv;
  }
  function dispose() {
    geos.forEach((g) => g.dispose()); front.dispose(); side.dispose(); renderer.dispose();
    try { renderer.forceContextLoss(); } catch (e) { /* rien */ }
  }
  return { canvas: cv, render, dispose };
}
