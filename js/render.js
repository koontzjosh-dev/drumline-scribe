// Offline rendering of a score to audio (used for WAV export and for tests).
export function noteEvents(score) {
  const spb = 60 / score.tempo;
  const events = [];
  score.beats.forEach((beat, bi) => {
    for (const n of beat.notes) {
      events.push({ time: (bi + n.slot / beat.sub) * spb, inst: n.inst, accent: n.accent, choke: n.choke, beat: bi });
    }
  });
  return events.sort((a, b) => a.time - b.time);
}

export const NORMAL_GAIN = 0.55;
export const ACCENT_GAIN = 1.0;

// samples: { instId: Float32Array }, all at `sr`
export function renderScore(score, sr, samples, { gainJitter = 0, timeJitter = 0, rand = Math.random } = {}) {
  const events = noteEvents(score);
  const total = (score.beats.length * 60) / score.tempo + 2.5;
  const out = new Float32Array(Math.ceil(total * sr));
  for (const e of events) {
    const s = samples[e.inst];
    if (!s) continue;
    const g = (e.accent ? ACCENT_GAIN : NORMAL_GAIN) * (1 + gainJitter * rand());
    const start = Math.max(0, Math.round((e.time + timeJitter * rand()) * sr));
    const len = e.choke ? Math.min(s.length, Math.round(0.12 * sr)) : s.length;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const fade = e.choke && i > len - 200 ? (len - i) / 200 : 1;
      out[start + i] += g * fade * s[i];
    }
  }
  return out;
}

export function encodeWav(x, sr) {
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const scale = peak > 0.99 ? 0.99 / peak : 1;
  const buf = new ArrayBuffer(44 + x.length * 2);
  const dv = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + x.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, 'data'); dv.setUint32(40, x.length * 2, true);
  for (let i = 0; i < x.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] * scale)) * 32767, true);
  return buf;
}
