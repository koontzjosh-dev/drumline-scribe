// Audio -> drumline score transcription.
//
// Pipeline
//  1. Onset detection: band-wise spectral flux, peak picking, sample-accurate refinement.
//  2. Hit identification: the spectrum just after each onset is explained as a
//     non-negative mix of the kit's reference hits (one template per drum). This
//     handles unisons (several drums at once). The still-ringing tails of earlier
//     hits are predicted from the same templates and subtracted first, so a bass
//     ringing into the next sixteenth is not reported again.
//  3. Beat tracking: tempo by autocorrelation, beats by dynamic programming
//     (follows a drifting tempo, so no click track is needed).
//  4. Quantization: each beat picks sixteenths (4) or sextuplets/triplets (6),
//     whichever fits the hits in it, and hits snap to the nearest slot.
//
// Pure JS, no DOM: runs in a Web Worker and in Node tests.

// ---------- FFT ----------
const fftCache = new Map();
function fftTables(n) {
  if (fftCache.has(n)) return fftCache.get(n);
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  const t = { rev, cos, sin };
  fftCache.set(n, t);
  return t;
}
// In-place complex FFT.
function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = fftTables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k];
        const ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

// ---------- helpers ----------
export function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor((x.length * to) / from);
  const out = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * r, i0 = Math.floor(p), f = p - i0;
    out[i] = (x[i0] || 0) * (1 - f) + (x[i0 + 1] || 0) * f;
  }
  return out;
}

// Cut a single hit out of a recording: from just before its attack, `seconds` long.
export function extractHit(x, sr, seconds = 1.0) {
  let peak = 0, peakAt = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) { peak = a; peakAt = i; } }
  if (peak === 0) return null;
  let start = 0;
  for (let i = 0; i <= peakAt; i++) if (Math.abs(x[i]) > 0.1 * peak) { start = i; break; }
  start = Math.max(0, start - Math.floor(sr * 0.002));
  const out = x.slice(start, Math.min(x.length, start + Math.floor(sr * seconds)));
  let mean = 0;
  for (const v of out) mean += v;
  mean /= out.length;
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - mean) * (0.9 / peak);
  // fade the end
  const fade = Math.min(out.length, Math.floor(sr * 0.05));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return out;
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

// ---------- 1. onset detection ----------
// Complex-domain onset function for the low band: catches a bass re-struck while it
// is still ringing (the loudness barely changes, but the phase jumps).
function lowBandOnsets(x, sr, hop, frames, N) {
  const L = sr > 50000 ? 8192 : 4096;
  const win = new Float64Array(L);
  for (let i = 0; i < L; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / L);
  const binHz = sr / L;
  const k0 = Math.max(1, Math.round(30 / binHz)), k1 = Math.round(260 / binHz);
  const out = new Float64Array(frames);
  const re = new Float64Array(L), im = new Float64Array(L);
  let m1 = null, p1 = null, p2 = null;
  for (let f = 0; f < frames; f++) {
    // centre the long window on the short frame's centre, but look slightly ahead
    const c = f * hop - N + N / 2;
    const off = c - L / 2;
    for (let i = 0; i < L; i++) { const j = off + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; im[i] = 0; }
    fft(re, im);
    const mag = new Float64Array(k1 + 1), ph = new Float64Array(k1 + 1);
    let s = 0;
    for (let k = k0; k <= k1; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      ph[k] = Math.atan2(im[k], re[k]);
      if (m1 && p2 && mag[k] >= m1[k] * 0.9) {
        const pp = 2 * p1[k] - p2[k];
        const dr = mag[k] - m1[k] * Math.cos(ph[k] - pp), di = -m1[k] * Math.sin(ph[k] - pp);
        s += Math.hypot(dr, di);
      }
    }
    out[f] = s;
    p2 = p1; p1 = ph; m1 = mag;
  }
  return out;
}

// The signal is treated as if N samples of silence came first, so a hit at t = 0 is found.
function onsetEnvelope(x, sr) {
  const N = sr > 50000 ? 2048 : 1024;
  const hop = N / 4;
  const frames = Math.max(0, Math.floor(x.length / hop) + 1);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const binHz = sr / N;
  const bands = [[200, 2000], [2000, sr / 2]].map(([a, b]) => [Math.max(1, Math.round(a / binHz)), Math.min(N / 2, Math.round(b / binHz))]);
  const hiStart = Math.round(6000 / binHz);
  const flux = bands.map(() => new Float64Array(frames));
  const hiEnergy = new Float64Array(frames);
  let prev = new Float64Array(N / 2 + 1);
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const off = f * hop - N;
    for (let i = 0; i < N; i++) { const j = off + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; im[i] = 0; }
    fft(re, im);
    const cur = new Float64Array(N / 2 + 1);
    let he = 0;
    for (let k = 0; k <= N / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      cur[k] = Math.log1p(100 * Math.sqrt(p));
      if (k >= hiStart) he += p;
    }
    hiEnergy[f] = he;
    bands.forEach(([a, b], bi) => {
      let s = 0;
      for (let k = a; k < b; k++) { const d = cur[k] - prev[k]; if (d > 0) s += d; }
      flux[bi][f] = s;
    });
    prev = cur;
  }
  flux.unshift(lowBandOnsets(x, sr, hop, frames, N));
  // normalize each band so quiet low-frequency basses count as much as bright snares
  const env = new Float64Array(frames);
  for (const fl of flux) {
    const scale = percentile(fl, 0.98) || 1;
    for (let f = 0; f < frames; f++) env[f] += Math.min(fl[f] / scale, 3);
  }
  return { env, hop, N, hiEnergy, frameRate: sr / hop };
}

// Time (seconds) of the centre of onset frame f.
const frameTime = (f, hop, N, sr) => (f * hop - N + N / 2 - hop / 2) / sr;

function pickOnsets(env, frameRate, sensitivity) {
  const w = Math.max(2, Math.round(0.05 * frameRate));
  const near = Math.max(1, Math.round(0.022 * frameRate));
  const sorted = Array.from(env).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || 1;
  const delta = (0.12 / sensitivity) * (p95 - median);
  const peaks = [];
  for (let i = 1; i < env.length - 1; i++) {
    let isMax = true;
    for (let j = Math.max(0, i - near); j <= Math.min(env.length - 1, i + near); j++) {
      if (env[j] > env[i] || (env[j] === env[i] && j < i)) { isMax = false; break; }
    }
    if (!isMax) continue;
    let mean = 0, c = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(env.length - 1, i + w); j++) { mean += env[j]; c++; }
    mean /= c;
    if (env[i] > mean + delta && env[i] > median + delta) peaks.push(i);
  }
  return peaks;
}

// Move the onset to the attack in the waveform (2 ms blocks). `hp` is the signal with
// the low end removed, so the cycles of a ringing bass do not look like attacks.
function refineOnset(hp, sr, approx) {
  const B = Math.max(16, Math.round(sr * 0.002));
  const from = Math.max(B, approx - Math.round(sr * 0.02));
  const to = Math.min(hp.length - B, approx + Math.round(sr * 0.012));
  let best = approx, bestRise = -Infinity, prevE = null;
  for (let s = from; s < to; s += B / 2) {
    let e = 0;
    for (let i = s; i < s + B; i++) e += hp[i] * hp[i];
    e = Math.sqrt(e / B);
    if (prevE !== null) {
      const rise = e - prevE;
      if (rise > bestRise) { bestRise = rise; best = s - B / 2; }
    }
    prevE = e;
  }
  return Math.max(0, best);
}

function highpassCopy(x, sr, fc) {
  const a = Math.exp((-2 * Math.PI * fc) / sr);
  const out = new Float32Array(x.length);
  let py = 0, px = 0;
  for (let i = 0; i < x.length; i++) { const y = a * (py + x[i] - px); px = x[i]; py = y; out[i] = y; }
  return out;
}

// ---------- 2. hit identification ----------
const NFFT = 16384;
const PRE = 0.003; // seconds of pre-roll in every analysis window

function makeBands(sr) {
  const bands = [];
  const top = Math.min(16000, sr * 0.45);
  for (let f = 35; f < top; f *= Math.pow(2, 1 / 12)) bands.push([f, f * Math.pow(2, 1 / 12)]);
  return bands;
}

// Magnitude per semitone band of x[start .. start+len), Hann-tapered tail.
function bandSpectrum(x, start, len, bands, sr) {
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  const n = Math.min(len, NFFT);
  const ramp = Math.max(1, Math.round(sr * PRE));
  const tailStart = Math.floor(n * 0.6);
  for (let i = 0; i < n; i++) {
    const j = start + i;
    if (j < 0 || j >= x.length) continue;
    let w = 1;
    if (i < ramp) w = i / ramp;
    else if (i > tailStart) w = 0.5 + 0.5 * Math.cos((Math.PI * (i - tailStart)) / (n - tailStart));
    re[i] = x[j] * w;
  }
  fft(re, im);
  const binHz = sr / NFFT;
  const out = new Float64Array(bands.length);
  for (let b = 0; b < bands.length; b++) {
    const k0 = Math.ceil(bands[b][0] / binHz), k1 = Math.floor(bands[b][1] / binHz);
    let s = 0;
    if (k1 < k0) {
      const k = Math.round(((bands[b][0] + bands[b][1]) / 2) / binHz);
      s = (re[k] * re[k] + im[k] * im[k]) * ((bands[b][1] - bands[b][0]) / binHz);
    } else {
      for (let k = k0; k <= k1; k++) s += re[k] * re[k] + im[k] * im[k];
    }
    out[b] = Math.sqrt(s);
  }
  return out;
}

class TemplateBank {
  constructor(kit, sr, bands) {
    this.kit = kit; // [{ id, samples: Float32Array }], samples start at the attack
    this.sr = sr;
    this.bands = bands;
    this.cache = new Map();
  }
  // Spectrum of instrument i's sample from `offset` to `offset+len` (seconds, 10 ms buckets).
  get(i, offset, len) {
    const o = Math.round(offset * 100), l = Math.round(len * 100);
    const key = i + ':' + o + ':' + l;
    let v = this.cache.get(key);
    if (!v) {
      const pre = Math.round(this.sr * PRE);
      v = bandSpectrum(this.kit[i].samples, Math.round((o / 100) * this.sr) - pre, Math.round((l / 100) * this.sr) + pre, this.bands, this.sr);
      this.cache.set(key, v);
    }
    return v;
  }
}

// Non-negative least squares by multiplicative updates (few templates, cheap).
function nnls(W, v, weights, iters = 400) {
  const K = W.length, B = v.length;
  const h = new Float64Array(K).fill(0.3);
  const Wtv = new Float64Array(K);
  for (let k = 0; k < K; k++) { let s = 0; for (let b = 0; b < B; b++) s += W[k][b] * v[b] * weights[b]; Wtv[k] = s; }
  const WtW = Array.from({ length: K }, (_, a) => {
    const row = new Float64Array(K);
    for (let c = 0; c < K; c++) { let s = 0; for (let b = 0; b < B; b++) s += W[a][b] * W[c][b] * weights[b]; row[c] = s; }
    return row;
  });
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < K; k++) {
      let d = 0;
      for (let c = 0; c < K; c++) d += WtW[k][c] * h[c];
      h[k] *= Wtv[k] / (d + 1e-12);
    }
  }
  return h;
}

// ---------- 3. beat tracking ----------
// Marching battery music sits on a steady sixteenth (or sextuplet) grid, so instead of
// chasing individual loud hits we look for the grid that the hits line up with.

function gridScore(ts, ws, from, to, origin, P, sigma = 0.012) {
  const g = P / 4;
  let s = 0;
  for (let i = from; i < to; i++) {
    const r = (ts[i] - origin) / g;
    const d = Math.abs(r - Math.round(r)) * g;
    s += ws[i] * Math.exp((-d * d) / (2 * sigma * sigma));
  }
  return s;
}

// Best (P, origin) for P within ±span of P0. origin is a sixteenth-grid point.
function fitGrid(ts, ws, P0, span = 0.04, steps = 120) {
  let best = { score: -1, P: P0, origin: 0 };
  for (let k = 0; k <= steps; k++) {
    const P = P0 * (1 - span + (2 * span * k) / steps);
    const g = P / 4;
    for (let o = 0; o < g; o += 0.0015) {
      const sc = gridScore(ts, ws, 0, ts.length, (ts[0] || 0) + o, P);
      if (sc > best.score) best = { score: sc, P, origin: (ts[0] || 0) + o };
    }
  }
  return best;
}

function tempoCandidates(env, frameRate) {
  const lo = Math.floor((60 / 220) * frameRate), hi = Math.ceil((60 / 50) * frameRate);
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const ac = [];
  for (let lag = 0; lag <= hi + 1; lag++) {
    let s = 0;
    for (let i = lag; i < env.length; i++) s += (env[i] - mean) * (env[i - lag] - mean);
    ac[lag] = s / (env.length - lag);
  }
  const peaks = [];
  for (let lag = Math.max(lo, 1); lag <= hi; lag++) if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1]) peaks.push({ lag, v: ac[lag] });
  peaks.sort((a, b) => b.v - a.v);
  return peaks.slice(0, 8).map((p) => p.lag / frameRate);
}

function findBeats(ts, ws, env, frameRate, bpm) {
  const cands = bpm ? [60 / bpm] : tempoCandidates(env, frameRate);
  if (!cands.length) cands.push(0.5);
  const fits = cands.map((P0) => {
    const f = fitGrid(ts, ws, P0, bpm ? 0.03 : 0.04);
    // Share of hits on the sixteenth grid. A diddle's second stroke (on the 32nd just after
    // another hit) counts neither way, so diddles don't make double tempo look better; and
    // since a finer grid catches stray hits (buzz bounces) by chance, that share is discounted.
    const g = f.P / 4, tol = 0.015;
    let near = 0, tot = 0;
    for (let i = 0; i < ts.length; i++) {
      const r = (ts[i] - f.origin) / g, e = Math.abs(r - Math.round(r)) * g;
      if (e < tol) { near += ws[i]; tot += ws[i]; continue; }
      const r2 = 2 * r, e2 = Math.abs(r2 - Math.round(r2)) * g / 2;
      if (e2 < tol && i > 0 && ts[i] - ts[i - 1] < g / 2 + tol) continue;
      tot += ws[i];
    }
    const chance = Math.min(0.95, (2 * tol) / g);
    const bpmF = 60 / f.P;
    return { ...f, frac: (near / (tot || 1) - chance) / (1 - chance), prior: Math.exp(-0.5 * Math.pow(Math.log2(bpmF / 120) / 0.6, 2)) };
  });
  const maxFrac = Math.max(...fits.map((f) => f.frac));
  const fit = fits.filter((f) => f.frac >= 0.92 * maxFrac).sort((a, b) => b.prior - a.prior)[0];
  const P = fit.P, g = P / 4;

  // Which of the four sixteenths is the beat? The one where the most (and heaviest) hits land.
  const S = [0, 0, 0, 0];
  for (let i = 0; i < ts.length; i++) {
    const rr = (ts[i] - fit.origin) / g, r = Math.round(rr);
    if (Math.abs(rr - r) * g > 0.015) continue; // off the sixteenth grid (e.g. sextuplets)
    S[((r % 4) + 4) % 4] += ws[i] * ws[i];
  }
  const q = S.indexOf(Math.max(...S));
  let b = fit.origin + q * g;
  const first = ts[0] || 0, last = ts[ts.length - 1] || 0;
  while (b > first - g / 2) b -= P;
  while (b + P <= first - g / 2) b += P;

  // Walk forward beat by beat, letting phase and tempo drift slowly.
  const beats = [b];
  let Pk = P, lo = 0;
  while (b < last + P) {
    while (lo < ts.length && ts[lo] < b - P) lo++;
    let hi = lo;
    while (hi < ts.length && ts[hi] < b + 6 * P) hi++;
    let best = { sc: -1, d: 0, P: Pk };
    if (hi - lo >= 3) {
      for (let pk = -6; pk <= 6; pk++) {
        const Pt = Pk * (1 + pk * 0.0025);
        for (let d = -0.012; d <= 0.0121; d += 0.002) {
          const sc = gridScore(ts, ws, lo, hi, b + d, Pt) * (1 - 2 * Math.abs(d)) * (1 - 0.5 * Math.abs(pk * 0.0025));
          if (sc > best.sc) best = { sc, d, P: Pt };
        }
      }
    }
    b += best.d;
    beats[beats.length - 1] = b;
    Pk = 0.7 * Pk + 0.3 * best.P;
    if (Math.abs(Pk - P) > 0.1 * P) Pk = P;
    b += Pk;
    beats.push(b);
  }
  return beats;
}

// ---------- 4. main ----------
/**
 * @param x Float32Array mono audio
 * @param sr sample rate
 * @param kit [{ id, samples: Float32Array (at sr), allowChoke? }]
 * @param opts { bpm (0 = auto), beatsPerMeasure, sensitivity (1 = normal), grid: 'auto'|'16'|'6' }
 */
export function transcribe(x, sr, kit, opts = {}, progress = () => {}) {
  const sensitivity = opts.sensitivity || 1;
  progress('Finding hits', 0.05);
  const { env, hop, N, hiEnergy, frameRate } = onsetEnvelope(x, sr);
  const peaks = pickOnsets(env, frameRate, sensitivity);
  const hp = highpassCopy(x, sr, 250);
  const onsets = peaks.map((f) => refineOnset(hp, sr, Math.round(frameTime(f, hop, N, sr) * sr)) / sr);
  // de-duplicate (refinement can collapse neighbours)
  const times = [];
  for (const t of onsets.sort((a, b) => a - b)) if (!times.length || t - times[times.length - 1] > 0.028) times.push(t);

  progress('Identifying drums', 0.2);
  const bands = makeBands(sr);
  const bank = new TemplateBank(kit, sr, bands);
  // band weights: flatten the spectral tilt so high bands (snare, cymbal) matter too
  const weights = new Float64Array(bands.length);
  for (let i = 0; i < kit.length; i++) {
    const t = bank.get(i, 0, 0.1);
    for (let b = 0; b < bands.length; b++) weights[b] = Math.max(weights[b], t[b]);
  }
  for (let b = 0; b < bands.length; b++) weights[b] = 1 / (weights[b] * weights[b] + 1e-9);

  const hits = []; // { t, h: Float64Array }
  for (let k = 0; k < times.length; k++) {
    const t = times[k];
    const gap = k + 1 < times.length ? times[k + 1] - t : 0.15;
    const len = Math.min(0.15, Math.max(0.04, gap - 0.004));
    const pre = Math.round(sr * PRE);
    const v = bandSpectrum(x, Math.round(t * sr) - pre, Math.round(len * sr) + pre, bands, sr);
    // subtract predicted ringing of earlier hits (tails add as power, not magnitude)
    const tailPow = new Float64Array(v.length);
    for (let j = hits.length - 1; j >= 0 && t - hits[j].t < 2.2; j--) {
      const dt = t - hits[j].t;
      for (let i = 0; i < kit.length; i++) {
        const a = hits[j].h[i];
        if (a < 0.02) continue;
        const tail = bank.get(i, dt, len);
        for (let b = 0; b < v.length; b++) tailPow[b] += a * a * tail[b] * tail[b];
      }
    }
    for (let b = 0; b < v.length; b++) v[b] = Math.max(0, v[b] - 0.9 * Math.sqrt(tailPow[b]));
    const W = kit.map((_, i) => bank.get(i, 0, len));
    const h = nnls(W, v, weights);
    hits.push({ t, h });
    if (k % 50 === 0) progress('Identifying drums', 0.2 + 0.6 * (k / times.length));
  }

  // decide which drums actually played at each onset
  const maxes = hits.map((x) => Math.max(...x.h));
  const ref = percentile(maxes, 0.5) || 1;
  const absThr = (0.4 / sensitivity) * ref;
  const events = []; // { t, inst, level, uncertain }
  for (const hit of hits) {
    const m = Math.max(...hit.h);
    for (let i = 0; i < kit.length; i++) {
      const a = hit.h[i];
      if (a > absThr && a > 0.3 * m) events.push({ t: hit.t, inst: i, level: a, uncertain: a < absThr * 1.5 || a < 0.45 * m });
    }
  }

  // accents: clearly louder than that drum's usual level
  for (let i = 0; i < kit.length; i++) {
    const lv = events.filter((e) => e.inst === i).map((e) => e.level);
    if (lv.length < 4) continue;
    const med = percentile(lv, 0.5);
    for (const e of events) if (e.inst === i && e.level > 1.65 * med) e.accent = true;
  }

  // cymbal chokes: high-frequency energy dies within ~250 ms
  const cymIdx = kit.findIndex((k) => k.id === 'cym');
  if (cymIdx >= 0) {
    const cymTimes = events.filter((e) => e.inst === cymIdx).map((e) => e.t);
    for (const e of events) {
      if (e.inst !== cymIdx) continue;
      const nextCym = cymTimes.find((t) => t > e.t + 0.01);
      if (nextCym !== undefined && nextCym - e.t < 0.32) continue;
      const f = (t) => Math.min(hiEnergy.length - 1, Math.max(0, Math.round((t * sr + N / 2 + hop / 2) / hop)));
      let e1 = 0;
      for (let q = f(e.t); q <= f(e.t + 0.04); q++) e1 = Math.max(e1, hiEnergy[q]);
      let e2 = Infinity;
      for (let q = f(e.t + 0.15); q <= f(e.t + 0.3); q++) e2 = Math.min(e2, hiEnergy[q]);
      if (e1 > 0 && e2 < e1 * 0.006) e.choke = true;
    }
  }

  // ---- sustain (for buzz rolls) ----
  // A single stroke's high frequencies die away within a few tens of ms; a buzz keeps
  // re-sounding, so its energy stays up. Measured relative to the level just before the
  // hit, so a cymbal that is already ringing does not count. Used by quantize().
  {
    const fr = (t) => Math.min(hiEnergy.length - 1, Math.max(0, Math.round((t * sr + N / 2 + hop / 2) / hop)));
    const maxIn = (a, b) => { let m = 0; for (let q = fr(a); q <= fr(b); q++) m = Math.max(m, hiEnergy[q]); return m; };
    const minIn = (a, b) => { let m = Infinity; for (let q = fr(a); q <= fr(b); q++) m = Math.min(m, hiEnergy[q]); return m; };
    for (const e of events) {
      if (!(kit[e.inst].id === 'snare' || /^t\d$/.test(kit[e.inst].id))) continue;
      const pre = minIn(e.t - 0.02, e.t - 0.004);
      const peak = maxIn(e.t, e.t + 0.02);
      e.sustain = peak > pre * 1.5 ? (minIn(e.t + 0.025, e.t + 0.11) - pre) / (peak - pre) : 0;
    }
  }

  // ---- beats ----
  progress('Finding the beat', 0.85);
  const ts = [], ws = [];
  for (const hit of hits) {
    const sum = hit.h.reduce((a, b) => a + b, 0);
    if (Math.max(...hit.h) > absThr) { ts.push(hit.t); ws.push(Math.sqrt(sum)); }
  }
  // Buzz bounces and grace notes land between grid positions; leave the weaker of two
  // hits under 45 ms apart out of the tempo search.
  for (let i = ts.length - 1; i > 0; i--) {
    if (ts[i] - ts[i - 1] < 0.045) {
      const k = ws[i] < ws[i - 1] ? i : i - 1;
      ts.splice(k, 1); ws.splice(k, 1);
    }
  }
  const beats = ts.length ? findBeats(ts, ws, env, frameRate, opts.bpm) : [0, 0.5];

  progress('Done', 1);
  const analysis = {
    events: events.map((e) => ({ t: e.t, inst: kit[e.inst].id, accent: !!e.accent, choke: !!e.choke, uncertain: !!e.uncertain, level: e.level / absThr, sustain: e.sustain || 0 })),
    beatTimes: beats,
    stats: { onsets: times.length, notes: events.length, uncertain: events.filter((e) => e.uncertain).length },
  };
  return { ...analysis, ...quantize(analysis, opts) };
}

/**
 * Snap analysed hits to beats. Cheap, so the app can re-run it when the user nudges
 * the beat (shift16 = move every beat by that many sixteenths) or changes the grid.
 * opts: { grid: 'auto'|'16'|'6', shift16: integer }
 */
export function quantize(analysis, opts = {}) {
  const shift = opts.shift16 || 0;
  let beats = analysis.beatTimes;
  if (shift) {
    const src = beats;
    beats = src.map((b, i) => {
      const P = i + 1 < src.length ? src[i + 1] - b : b - src[i - 1];
      return b + (shift * P) / 4;
    });
    // keep the grid covering the first and last hits
    const P0 = beats[1] - beats[0], PN = beats[beats.length - 1] - beats[beats.length - 2];
    const ev = analysis.events;
    if (ev.length) {
      while (beats[0] > ev[0].t - 0.02) beats.unshift(beats[0] - P0);
      while (beats[beats.length - 1] < ev[ev.length - 1].t + PN) beats.push(beats[beats.length - 1] + PN);
    }
  }
  // Where an event sits relative to the beat: { I: beat length, ph: 0..1 through the beat }.
  const where = (t) => {
    let i = 0;
    while (i + 2 < beats.length && beats[i + 1] <= t) i++;
    const I = beats[i + 1] - beats[i];
    return { I, ph: (t - beats[i]) / I };
  };
  const onGrid = (ph, sub, tol = 0.22) => Math.abs(ph * sub - Math.round(ph * sub)) < tol;
  const evs = analysis.events.map((e) => ({ ...e }));
  const byInst = new Map();
  for (const e of evs) { if (!byInst.has(e.inst)) byInst.set(e.inst, []); byInst.get(e.inst).push(e); }
  const drop = new Set();
  const cymTimes = evs.filter((e) => e.inst === 'cym').map((e) => e.t);
  for (const [inst, list] of byInst) {
    if (inst === 'cym') continue;
    list.sort((a, b) => a.t - b.t);
    // Buzz rolls: a stroke whose sound does not die away, followed by soft bounces (or by
    // nothing). Bounces are dropped; a full stroke that is itself followed by bounces
    // (e.g. a buzz re-struck on the next beat) continues the roll as another buzz note.
    const lv = list.map((e) => e.level).sort((a, b) => a - b);
    // compare with a full stroke's level (bounces and ghost notes pull a median down)
    const full = lv[Math.floor(lv.length * 0.75)] || 1;
    const soft = (x) => x.level < 0.8 * full;
    const isDiddle = (a, b) => {
      const { I, ph } = where(a.t);
      const gap = (b.t - a.t) / I;
      // (on sixteenths, tighter: a sextuplet run is 2/3 of a sixteenth apart)
      return [4, 6].some((sub) => onGrid(ph, sub) && Math.abs(gap * sub - 0.5) < (sub === 4 ? 0.15 : 0.2));
    };
    for (let k = 0; k < list.length; k++) {
      const e = list[k];
      if (!(e.sustain >= 0.2)) continue;
      if (cymTimes.some((t) => t > e.t - 0.015 && t < e.t + 0.11)) continue; // a crash's ring is not a buzz
      const W = Math.max(0.3 * where(e.t).I, 0.16); // bounces are detected sparsely at fast tempos
      const next = list[k + 1];
      if (next && next.t - e.t < W && !soft(next)) continue;
      // A single, fairly strong follower halfway to the next position is a diddle.
      if (next && next.t - e.t < W && isDiddle(e, next) && next.level >= 0.55 * e.level &&
          !(list[k + 2] && list[k + 2].t - next.t < W && soft(list[k + 2]))) continue;
      const roll = [e], heads = [e];
      let j = k + 1, last = e.t;
      while (j < list.length && list[j].t - last < W) {
        const x = list[j], nx = list[j + 1];
        if (soft(x)) roll.push(x);
        else if (nx && nx.t - x.t < W && soft(nx)) { roll.push(x); heads.push(x); }
        else break;
        last = x.t;
        j++;
      }
      // Evenly spaced on a 32nd (or sextuplet 32nd) grid: that is diddles, not a buzz.
      if (roll.length >= 3 && [8, 12].some((g) => roll.every((x) => onGrid(where(x.t).ph, g, 0.15)))) continue;
      for (const x of roll) {
        if (heads.includes(x)) x.mod = 'buzz';
        else drop.add(x);
      }
      k = j - 1;
    }
    // Diddles: a stroke on a grid position followed by another on the same drum halfway to
    // the next position. A soft stroke just before a louder one is a flam's grace note.
    const rest = list.filter((e) => !drop.has(e) && !e.mod);
    for (let k = 0; k + 1 < rest.length; k++) {
      const a = rest[k], b = rest[k + 1];
      // b must be a real stroke: not much softer than a; a doubtful detection only if strong
      if (isDiddle(a, b) && a.level >= 0.5 * b.level && b.level >= (b.uncertain ? 0.65 : 0.5) * a.level) {
        a.mod = 'diddle';
        drop.add(b);
        k++;
      }
    }
  }
  const perBeat = beats.map(() => []);
  for (const e of evs.filter((x) => !drop.has(x))) {
    let i = 0;
    while (i + 1 < beats.length && beats[i + 1] <= e.t) i++;
    const I = beats[i + 1] - beats[i];
    perBeat[i].push({ ...e, p: Math.max(0, (e.t - beats[i]) / I) });
  }
  const outBeats = beats.slice(0, -1).map(() => ({ sub: 4, notes: [] }));
  const carry = [];
  for (let i = 0; i < outBeats.length; i++) {
    const evs = perBeat[i].concat(carry.splice(0));
    let sub = 4;
    if (opts.grid === '6') sub = 6;
    else if (opts.grid !== '16') {
      const ps = [...new Set(evs.map((e) => e.p.toFixed(3)))].map(Number);
      const err = (s) => ps.reduce((a, p) => a + Math.abs(p * s - Math.round(p * s)) / s, 0);
      if (ps.length && err(6) + 0.02 * ps.length < err(4)) sub = 6;
    }
    outBeats[i].sub = sub;
    for (const e of evs) {
      const slot = Math.round(e.p * sub);
      if (slot >= sub) { if (i + 1 < outBeats.length) carry.push({ ...e, p: 0 }); continue; }
      const existing = outBeats[i].notes.find((n) => n.slot === slot && n.inst === e.inst);
      if (existing) { existing.accent = existing.accent || e.accent; if (e.mod && !existing.mod) existing.mod = e.mod; continue; }
      const note = { slot, inst: e.inst, accent: e.accent, choke: e.choke };
      if (e.mod) note.mod = e.mod;
      if (e.uncertain) note.uncertain = true;
      outBeats[i].notes.push(note);
    }
  }
  // start at the first beat that has a note
  const firstBeat = Math.max(0, outBeats.findIndex((b) => b.notes.length));
  const trimmed = outBeats.slice(firstBeat);
  while (trimmed.length > 1 && !trimmed[trimmed.length - 1].notes.length) trimmed.pop();
  const used = beats.slice(firstBeat, firstBeat + trimmed.length + 1);
  const tempo = Math.round(60 / ((used[used.length - 1] - used[0]) / Math.max(1, used.length - 1)));
  return { beats: trimmed, tempo, usedBeatTimes: used };
}
