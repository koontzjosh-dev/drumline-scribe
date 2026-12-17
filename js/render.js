// Offline rendering of a score to audio (used for WAV export and for tests).
import { INST_BY_ID } from './instruments.js';
import { strikeVariant } from './synth.js';

export const NORMAL_GAIN = 0.55;
export const ACCENT_GAIN = 1.0;

// Slots from `note` to the next note of the same part in this beat (or the beat's end).
export function noteSpan(beat, note) {
  const part = INST_BY_ID[note.inst].part;
  let next = beat.sub;
  for (const n of beat.notes) if (n.slot > note.slot && n.slot < next && INST_BY_ID[n.inst].part === part) next = n.slot;
  return next - note.slot;
}

// Small deterministic jitter so buzzes sound like bounces, not a machine gun.
function jitter(i, seed) {
  const x = Math.sin((i + 1) * 12.9898 + seed * 78.233) * 43758.5453;
  return x - Math.floor(x) - 0.5;
}

/**
 * The strokes actually played for one beat: [{ offset (s from beat start), inst, gain, choke }].
 * diddle = two even strokes inside the note's slot; buzz = a press roll lasting until the
 * next note of the same part.
 */
export function beatStrokes(beat, spb) {
  const slot = spb / beat.sub;
  const out = [];
  for (const n of beat.notes) {
    const t = n.slot * slot;
    const g = n.accent ? ACCENT_GAIN : NORMAL_GAIN;
    const tech = n.tech;
    out.push({ offset: t, inst: n.inst, gain: g, choke: n.choke, tech });
    if (n.mod === 'diddle') {
      out.push({ offset: t + slot / 2, inst: n.inst, gain: g * 0.85, choke: n.choke, tech });
    } else if (n.mod === 'buzz') {
      const end = t + noteSpan(beat, n) * slot - 0.012;
      let k = 0;
      for (let u = t + 0.026; u < end; u += 0.024 + 0.006 * jitter(k, n.slot)) {
        out.push({ offset: u, inst: n.inst, gain: g * (0.42 + 0.08 * jitter(k + 50, n.slot)), choke: false, tech });
        k++;
      }
    }
  }
  return out;
}

export function noteEvents(score) {
  const spb = 60 / score.tempo;
  const events = [];
  score.beats.forEach((beat, bi) => {
    for (const s of beatStrokes(beat, spb)) events.push({ time: bi * spb + s.offset, inst: s.inst, gain: s.gain, choke: s.choke, tech: s.tech, beat: bi });
  });
  return events.sort((a, b) => a.time - b.time);
}

// samples: { instId: Float32Array }, all at `sr`
export function renderScore(score, sr, samples, { gainJitter = 0, timeJitter = 0, rand = Math.random } = {}) {
  const events = noteEvents(score);
  const total = (score.beats.length * 60) / score.tempo + 2.5;
  const out = new Float32Array(Math.ceil(total * sr));
  const variants = new Map();
  for (const e of events) {
    let s = samples[e.inst];
    if (!s) continue;
    if (e.tech && e.tech !== 'center') {
      const k = e.inst + ':' + e.tech;
      if (!variants.has(k)) variants.set(k, strikeVariant(s, sr, e.tech));
      s = variants.get(k);
    }
    const g = e.gain * (1 + gainJitter * rand());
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
