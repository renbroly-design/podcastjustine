// Capture du son d'un participant, échantillon par échantillon, sans aucune compression.
// Envoie des blocs de 4096 échantillons (mono, 48 kHz) avec leur position exacte dans le temps,
// ce qui garantit que toutes les pistes restent alignées.
/* global currentFrame, sampleRate, registerProcessor, AudioWorkletProcessor */
const BLOCK = 4096;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(BLOCK);
    this.fill = 0;
    this.start = -1;
    this.port.onmessage = (e) => {
      if (e.data === 'flush') this.flush();
    };
  }

  flush() {
    if (this.fill > 0) {
      const out = this.buf.slice(0, this.fill);
      this.port.postMessage({ frame: this.start, data: out }, [out.buffer]);
    }
    this.fill = 0;
    this.start = -1;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) {
      // Pas de son (participant parti) : on envoie ce qui reste ; le silence sera ajouté à l'écriture.
      if (this.fill > 0) this.flush();
      return true;
    }
    const n = input[0].length;
    // Rupture de continuité : on envoie le bloc en cours.
    if (this.start >= 0 && this.start + this.fill !== currentFrame) this.flush();
    if (this.start < 0) this.start = currentFrame;
    const chans = input.length;
    for (let i = 0; i < n; i++) {
      let v = input[0][i];
      if (chans > 1) {
        for (let c = 1; c < chans; c++) v += input[c][i];
        v /= chans;
      }
      this.buf[this.fill++] = v;
      if (this.fill === BLOCK) {
        const out = this.buf;
        this.port.postMessage({ frame: this.start, data: out }, [out.buffer]);
        this.buf = new Float32Array(BLOCK);
        this.fill = 0;
        this.start = currentFrame + i + 1;
      }
    }
    if (this.fill === 0) this.start = -1;
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);
