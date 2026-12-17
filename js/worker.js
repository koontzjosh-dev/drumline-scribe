// Runs the transcription off the main thread so the page stays responsive.
import { transcribe } from './analysis.js';

self.onmessage = (e) => {
  const { audio, sampleRate, kit, opts } = e.data;
  try {
    const result = transcribe(audio, sampleRate, kit, opts, (stage, frac) => self.postMessage({ type: 'progress', stage, frac }));
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message || String(err) });
  }
};
