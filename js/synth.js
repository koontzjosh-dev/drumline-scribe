// Built-in drum sounds, synthesized so the app works with no sample files.
// Pure functions returning Float32Array so they can run in the page, a worker or Node.

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
}

// One-pole filters for shaping noise.
function highpass(x, sr, fc) {
  const a = Math.exp((-2 * Math.PI * fc) / sr);
  let py = 0, px = 0;
  for (let i = 0; i < x.length; i++) {
    const y = a * (py + x[i] - px);
    px = x[i]; py = y; x[i] = y;
  }
  return x;
}
function lowpass(x, sr, fc) {
  const a = Math.exp((-2 * Math.PI * fc) / sr);
  let y = 0;
  for (let i = 0; i < x.length; i++) { y = (1 - a) * x[i] + a * y; x[i] = y; }
  return x;
}

function normalize(x, peak = 0.9) {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  return x;
}

// opts: { detune: ratio (1 = as defined), seed }
export function synthesize(inst, sr, opts = {}) {
  const detune = opts.detune ?? 1;
  const rand = rng(opts.seed ?? (inst.id.charCodeAt(0) * 131 + inst.id.length * 7 + (inst.id.charCodeAt(1) || 0)));
  const TAU = 2 * Math.PI;

  if (inst.kind === 'bass') {
    const len = Math.floor(sr * 0.9);
    const out = new Float32Array(len);
    const f0 = inst.freq * detune;
    let ph = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const f = f0 * (1 + 0.15 * Math.exp(-t * 40)); // slight pitch drop after the beater hits
      ph += (TAU * f) / sr;
      out[i] = Math.exp(-t * 5) * (Math.sin(ph) + 0.35 * Math.sin(ph * 1.5 + 0.3) * Math.exp(-t * 9));
    }
    const click = new Float32Array(Math.floor(sr * 0.02));
    for (let i = 0; i < click.length; i++) click[i] = rand() * Math.exp(-i / (sr * 0.003));
    lowpass(click, sr, 2500);
    for (let i = 0; i < click.length; i++) out[i] += 0.6 * click[i];
    return normalize(out);
  }

  if (inst.kind === 'tom') {
    const len = Math.floor(sr * 0.5);
    const out = new Float32Array(len);
    const f0 = inst.freq * detune;
    const modes = [[1, 1, 9], [1.59, 0.45, 14], [2.14, 0.25, 18], [2.3, 0.15, 22]];
    for (const [r, a, d] of modes) {
      let ph = rand() * TAU;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        ph += (TAU * f0 * r * (1 + 0.04 * Math.exp(-t * 60))) / sr;
        out[i] += a * Math.exp(-t * d) * Math.sin(ph);
      }
    }
    const click = new Float32Array(Math.floor(sr * 0.015));
    for (let i = 0; i < click.length; i++) click[i] = rand() * Math.exp(-i / (sr * 0.002));
    highpass(click, sr, 1500);
    for (let i = 0; i < click.length; i++) out[i] += 0.5 * click[i];
    return normalize(out);
  }

  if (inst.kind === 'snare') {
    const len = Math.floor(sr * 0.35);
    const out = new Float32Array(len);
    const noise = new Float32Array(len);
    for (let i = 0; i < len; i++) noise[i] = rand();
    highpass(noise, sr, 1800);
    const f0 = inst.freq * detune;
    let ph = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      ph += (TAU * f0) / sr;
      out[i] = 0.7 * Math.sin(ph) * Math.exp(-t * 30) + 0.25 * Math.sin(ph * 1.7) * Math.exp(-t * 35) + 1.1 * noise[i] * Math.exp(-t * 16);
    }
    return normalize(out);
  }

  if (inst.kind === 'cymbal') {
    const len = Math.floor(sr * 2.2);
    const out = new Float32Array(len);
    // a cloud of inharmonic partials plus noise
    const partials = [];
    for (let k = 0; k < 40; k++) partials.push([600 * detune * Math.pow(18, (rand() + 1) / 2), rand() * TAU]);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let s = 0;
      for (const p of partials) s += Math.sin(p[1] + TAU * p[0] * t);
      out[i] = (s / 12 + rand() * 0.9) * Math.exp(-t * 2.2) * (1 - Math.exp(-t * 400));
    }
    highpass(out, sr, 3000);
    return normalize(out, 0.8);
  }
  throw new Error('unknown instrument kind ' + inst.kind);
}
