// Détection de la silhouette (MediaPipe Selfie Segmentation, licence Apache 2.0, tourne sans
// Internet) : reçoit des images réduites, renvoie un masque (personne = blanc, fond = noir)
// et la position horizontale de la personne (pour le recadrage vertical automatique).
/* global SelfieSegmentation, seg */
(async () => {
  const inC = document.getElementById('in');
  const outC = document.getElementById('out');
  const inX = inC.getContext('2d');
  const outX = outC.getContext('2d', { willReadFrequently: true });
  const ss = new SelfieSegmentation({ locateFile: (f) => `acc://app/node_modules/@mediapipe/selfie_segmentation/${f}` });
  ss.setOptions({ modelSelection: 1, selfieMode: false });
  let pending = null;
  ss.onResults((r) => { if (pending) { const p = pending; pending = null; p(r); } });
  try {
    await ss.initialize();
  } catch (e) {
    seg.error('initialisation : ' + (e && e.message ? e.message : e));
    return;
  }
  seg.onFrame(async ({ i, w, h, data }) => {
    try {
      if (inC.width !== w || inC.height !== h) { inC.width = outC.width = w; inC.height = outC.height = h; }
      inX.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
      const done = new Promise((res) => { pending = res; });
      await ss.send({ image: inC });
      const r = await done;
      outX.clearRect(0, 0, w, h);
      outX.drawImage(r.segmentationMask, 0, 0, w, h);
      const px = outX.getImageData(0, 0, w, h).data;
      const mask = new Uint8Array(w * h);
      let sx = 0, sum = 0;
      for (let k = 0, p = 0; k < mask.length; k++, p += 4) {
        // Le masque est dans le canal rouge ou alpha selon le moteur graphique.
        const v = Math.max(px[p], px[p + 3] < 255 ? px[p + 3] : 0);
        mask[k] = v;
        if (v > 127) { sx += k % w; sum++; }
      }
      seg.sendMask({ i, mask, cx: sum > w * h * 0.01 ? sx / sum / w : null });
    } catch (e) {
      seg.error('image ' + i + ' : ' + (e && e.message ? e.message : e));
    }
  });
  seg.ready();
})();
