// The drum kit: one sound per drum. Built-in synthesized sounds by default; the user can
// replace any of them with a hit recorded or uploaded from their own drums. The same
// sound is used for playback and as the reference the transcriber listens for.
import { INSTRUMENTS } from './instruments.js';
import { synthesize } from './synth.js';
import { extractHit, resample } from './analysis.js';

const DB = 'drumline-scribe';
const STORE = 'kit';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function dbOp(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
  });
}

export class Kit {
  constructor(ctx) {
    this.ctx = ctx;
    this.sr = ctx.sampleRate;
    this.sounds = {}; // id -> { custom: bool, label, samples: Float32Array @ this.sr, buffer: AudioBuffer }
    for (const inst of INSTRUMENTS) this.setSamples(inst.id, synthesize(inst, this.sr), false, 'Built-in');
  }

  setSamples(id, samples, custom, label) {
    const buffer = this.ctx.createBuffer(1, samples.length, this.sr);
    buffer.copyToChannel(samples, 0);
    this.sounds[id] = { custom, label, samples, buffer };
  }

  async load() {
    try {
      const entries = await dbOp('readonly', (s) => s.getAll());
      const keys = await dbOp('readonly', (s) => s.getAllKeys());
      keys.forEach((id, i) => {
        const e = entries[i];
        if (e && INSTRUMENTS.some((x) => x.id === id)) this.setSamples(id, resample(e.samples, e.sr, this.sr), true, e.label);
      });
    } catch (err) {
      console.warn('Could not load saved kit', err);
    }
  }

  // raw: Float32Array of a recording containing one hit
  async setCustom(id, raw, rawRate, label) {
    const hit = extractHit(raw, rawRate, id === 'cym' ? 2.0 : 1.0);
    if (!hit) throw new Error('No sound found in that recording');
    const samples = resample(hit, rawRate, this.sr);
    this.setSamples(id, samples, true, label);
    await dbOp('readwrite', (s) => s.put({ samples, sr: this.sr, label }, id));
  }

  async reset(id) {
    const inst = INSTRUMENTS.find((i) => i.id === id);
    this.setSamples(id, synthesize(inst, this.sr), false, 'Built-in');
    await dbOp('readwrite', (s) => s.delete(id));
  }

  customCount(ids) {
    return ids.filter((id) => this.sounds[id].custom).length;
  }

  forAnalysis(ids) {
    return ids.map((id) => ({ id, samples: this.sounds[id].samples }));
  }
}

// Decode any audio file (wav, mp3, m4a, ogg, webm) to mono Float32Array.
export async function decodeToMono(ctx, arrayBuffer) {
  const mp4 = isMp4(arrayBuffer); // check before decoding: decodeAudioData detaches the buffer
  let buf;
  try {
    buf = await ctx.decodeAudioData(arrayBuffer);
  } catch (err) {
    throw new Error(mp4
      ? 'this browser cannot read this M4A. It is probably Apple Lossless (ALAC), which only Safari can decode. Open the app in Safari, or export the recording as AAC, MP3 or WAV.'
      : 'this browser cannot read this audio format. Try WAV, MP3 or M4A.');
  }
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return { samples: out, sampleRate: buf.sampleRate, duration: buf.duration };
}

// M4A/MP4 files carry an 'ftyp' box at byte 4.
function isMp4(arrayBuffer) {
  if (arrayBuffer.byteLength < 8) return false;
  const b = new Uint8Array(arrayBuffer, 4, 4);
  return String.fromCharCode(...b) === 'ftyp';
}

// Record from the microphone for `seconds`, return mono samples.
export async function recordMic(ctx, seconds = 2) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  try {
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    rec.start();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    rec.stop();
    await done;
    const blob = new Blob(chunks, { type: rec.mimeType });
    return decodeToMono(ctx, await blob.arrayBuffer());
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}
