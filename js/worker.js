// Runs the transcription off the main thread so the page stays responsive.
// The page's import map does not reach workers, so the page sends the (version-stamped)
// address of analysis.js with each job.
self.onmessage = async (e) => {
  const { audio, sampleRate, kit, opts, analysisUrl } = e.data;
  try {
    const { transcribe } = await import(analysisUrl || './analysis.js');
    const result = transcribe(audio, sampleRate, kit, opts, (stage, frac) => self.postMessage({ type: 'progress', stage, frac }));
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: err.message || String(err) });
  }
};
