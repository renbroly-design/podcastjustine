// Le moteur RNNoise vérifie qu'il tourne « dans une page » : on le lui indique dans l'AudioWorklet.
globalThis.window = globalThis;
