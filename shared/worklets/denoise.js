// Filtre anti-bruit RNNoise en direct, pour l'écoute (AudioWorklet).
// Le son enregistré, lui, reste brut : ce filtre ne change que ce que l'on entend.
// Nécessite que shim.js ait été chargé avant (addModule).
import { Rnnoise } from '../../app/vendor/rnnoise.js';

const FRAME = 480; // 10 ms à 48 kHz
let enginePromise = null;

class DenoiseProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.inBuf = new Float32Array(FRAME * 4);
    this.inLen = 0;
    this.ring = new Float32Array(FRAME * 16);
    this.rRead = 0;
    this.rCount = 0;
    this.frame = new Float32Array(FRAME);
    this.state = null;
    this.primed = false;
    if (!enginePromise) enginePromise = Rnnoise.load();
    enginePromise.then((r) => {
      if (r.frameSize !== FRAME) throw new Error('taille de trame inattendue');
      this.state = r.createDenoiseState();
      this.port.postMessage('ready');
    }).catch((e) => this.port.postMessage('error:' + e));
  }

  push(v) {
    if (this.rCount === this.ring.length) { this.rRead = (this.rRead + 1) % this.ring.length; this.rCount--; }
    this.ring[(this.rRead + this.rCount) % this.ring.length] = v;
    this.rCount++;
  }

  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const input = inputs[0];
    const chans = input ? input.length : 0;
    const n = out.length;
    if (!this.state) {
      // Moteur pas encore prêt : le son passe tel quel.
      if (chans) out.set(input[0]); else out.fill(0);
      return true;
    }
    if (!chans) { out.fill(0); return true; }
    for (let i = 0; i < n; i++) {
      let v = input[0][i];
      if (chans > 1) { for (let c = 1; c < chans; c++) v += input[c][i]; v /= chans; }
      this.inBuf[this.inLen++] = v;
      if (this.inLen === FRAME) {
        for (let k = 0; k < FRAME; k++) this.frame[k] = this.inBuf[k] * 32768;
        this.state.processFrame(this.frame);
        for (let k = 0; k < FRAME; k++) this.push(this.frame[k] / 32768);
        this.inLen = 0;
      }
    }
    if (!this.primed) {
      if (this.rCount >= FRAME) this.primed = true;
      else { out.fill(0); return true; }
    }
    for (let i = 0; i < n; i++) {
      if (this.rCount > 0) {
        out[i] = this.ring[this.rRead];
        this.rRead = (this.rRead + 1) % this.ring.length;
        this.rCount--;
      } else out[i] = 0;
    }
    return true;
  }
}

registerProcessor('denoise', DenoiseProcessor);
