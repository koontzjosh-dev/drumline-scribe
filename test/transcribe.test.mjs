// End-to-end check: render a known score with synthesized drums, transcribe it, compare.
// Run: node test/transcribe.test.mjs
import { INSTRUMENTS, activeInstruments, DEFAULT_LINEUP } from '../js/instruments.js';
import { synthesize } from '../js/synth.js';
import { renderScore, noteEvents } from '../js/render.js';
import { transcribe } from '../js/analysis.js';
import { stamped } from '../scripts/stamp.mjs';
import { readFileSync } from 'node:fs';

const SR = 44100;

function rng(seed) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function makeScore(seed, { sextuplets = true, tempo = 132, rudiments = false } = {}) {
  const r = rng(seed);
  const beats = [];
  for (let b = 0; b < 32; b++) {
    const sub = sextuplets && r() < 0.15 ? 6 : 4;
    const notes = [];
    const add = (slot, inst, accent = false, choke = false) => {
      if (!notes.find((n) => n.slot === slot && n.inst === inst)) notes.push({ slot, inst, accent, choke });
    };
    for (let s = 0; s < sub; s++) {
      if (b === 0 && s === 0) add(0, 'snare', true);
      const onBeat = s === 0;
      if (r() < (onBeat ? 0.85 : 0.5)) add(s, 'snare', r() < (onBeat ? 0.5 : 0.1));
      if (r() < 0.35) add(s, 't' + Math.floor(r() * 5), r() < 0.2);
      if (r() < (onBeat ? 0.55 : 0.25)) {
        // bass split or unison
        if (r() < 0.25) for (const k of [1, 2, 3, 4, 5]) add(s, 'b' + k);
        else add(s, 'b' + (1 + Math.floor(r() * 5)));
      }
    }
    if (b % 8 === 0) add(0, 'cym', true, b % 16 === 8);
    if (rudiments && b % 8 !== 0) {
      if (r() < 0.12) {
        // a buzz on the beat: the snare plays only that in this beat
        for (let k = notes.length - 1; k >= 0; k--) if (notes[k].inst === 'snare') notes.splice(k, 1);
        notes.push({ slot: 0, inst: 'snare', accent: false, choke: false, mod: 'buzz' });
      } else {
        for (const n of notes) if ((n.inst === 'snare' || n.inst[0] === 't') && r() < 0.25) n.mod = 'diddle';
      }
    }
    beats.push({ sub, notes });
  }
  return { title: 't', tempo, beatsPerMeasure: 4, lineup: DEFAULT_LINEUP, beats };
}

function compare(truth, got) {
  const stats = {};
  const key = (b, n, sub) => `${b}|${(n.slot / sub).toFixed(3)}|${n.inst}`;
  const T = new Map(), G = new Map();
  truth.beats.forEach((bt, i) => bt.notes.forEach((n) => T.set(key(i, n, bt.sub), n)));
  got.beats.forEach((bt, i) => bt.notes.forEach((n) => G.set(key(i, n, bt.sub), n)));
  let tp = 0, accOK = 0, accTot = 0;
  for (const inst of INSTRUMENTS) stats[inst.id] = { tp: 0, fn: 0, fp: 0 };
  for (const [k, n] of T) {
    if (G.has(k)) { tp++; stats[n.inst].tp++; accTot++; if (!!G.get(k).accent === !!n.accent) accOK++; }
    else stats[n.inst].fn++;
  }
  for (const [k, n] of G) if (!T.has(k)) stats[n.inst].fp++;
  // diddles and buzzes, among notes found at the right place
  const mods = { tp: 0, fp: 0, fn: 0 };
  for (const [k, n] of T) {
    const g = G.get(k);
    if (!g) continue;
    if (n.mod && g.mod === n.mod) mods.tp++;
    else if (n.mod) mods.fn++;
    else if (g.mod) mods.fp++;
  }
  let subOK = 0;
  truth.beats.forEach((b, i) => { if (got.beats[i] && got.beats[i].sub === b.sub) subOK++; });
  const fp = [...G.keys()].filter((k) => !T.has(k)).length;
  return { precision: tp / (tp + fp), recall: tp / T.size, accent: accOK / accTot, sub: subOK / truth.beats.length, stats, mods };
}

function run(name, { detune, noise, seed, sextuplets, rudiments = false, tempo = 132 }) {
  const insts = activeInstruments(DEFAULT_LINEUP);
  const kitSamples = Object.fromEntries(insts.map((i) => [i.id, synthesize(i, SR)]));
  // the "real" drums: slightly different tuning and a different random seed from the kit
  const realSamples = Object.fromEntries(insts.map((i) => [i.id, synthesize(i, SR, { detune, seed: 999 + i.id.charCodeAt(1 % i.id.length) })]));
  const truth = makeScore(seed, { sextuplets, rudiments, tempo });
  const r = rng(seed + 1);
  const audio = renderScore(truth, SR, realSamples, { gainJitter: 0.15, timeJitter: 0.008, rand: () => r() * 2 - 1 });
  for (let i = 0; i < audio.length; i++) audio[i] += noise * (r() * 2 - 1);
  const kit = insts.map((i) => ({ id: i.id, samples: kitSamples[i.id] }));
  const t0 = Date.now();
  const got = transcribe(audio, SR, kit, { beatsPerMeasure: 4 });
  const ms = Date.now() - t0;
  const c = compare(truth, got);
  // identification only (time-based, ignores the grid)
  const tEv = noteEvents(truth);
  const used = new Set();
  let idTp = 0;
  for (const e of tEv) {
    const m = got.events.findIndex((g, gi) => !used.has(gi) && g.inst === e.inst && Math.abs(g.t - e.time) < 0.03);
    if (m >= 0) { used.add(m); idTp++; }
  }
  const fpByInst = {};
  got.events.forEach((g, gi) => {
    if (used.has(gi)) return;
    const near = tEv.filter((e) => Math.abs(e.time - g.t) < 0.03).map((e) => e.inst);
    const k = g.inst + (near.length ? '<' + (near.includes(g.inst) ? 'dup' : near.join('+')) : '<none');
    fpByInst[k] = (fpByInst[k] || 0) + 1;
  });
  if (process.env.VERBOSE) {
    const q = (a) => { a.sort((x, y) => x - y); return [0.1, 0.25, 0.5, 0.75].map((p) => (a[Math.floor(p * a.length)] || 0).toFixed(2)).join(' '); };
    console.log('level/threshold  true hits:', q(got.events.filter((_, gi) => used.has(gi)).map((e) => e.level)), '  spurious:', q(got.events.filter((g, gi) => !used.has(gi) && !tEv.some((e) => Math.abs(e.time - g.t) < 0.03)).map((e) => e.level)), '  confusions:', q(got.events.filter((g, gi) => !used.has(gi) && tEv.some((e) => Math.abs(e.time - g.t) < 0.03)).map((e) => e.level)));
  }
  if (process.env.VERBOSE) console.log('false hits:', Object.entries(fpByInst).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' x' + v).join(', '));
  console.log(`identification: recall ${(100*idTp/tEv.length).toFixed(1)}%  precision ${(100*idTp/got.events.length).toFixed(1)}%`);
  const off = got.usedBeatTimes[0];
  console.log('first beat at', off.toFixed(3), 'beat period', ((got.usedBeatTimes.at(-1)-got.usedBeatTimes[0])/(got.usedBeatTimes.length-1)).toFixed(4), 'truth', (60/truth.tempo).toFixed(4), 'nBeats', got.beats.length);
  console.log('beat times', got.usedBeatTimes.slice(0,12).map(t=>t.toFixed(3)).join(' '));
  console.log(`\n== ${name}  (${(audio.length / SR).toFixed(1)}s audio, ${ms} ms)  tempo truth ${truth.tempo} got ${got.tempo}`);
  console.log(`precision ${(c.precision * 100).toFixed(1)}%  recall ${(c.recall * 100).toFixed(1)}%  accents ${(c.accent * 100).toFixed(1)}%  beat grid ${(c.sub * 100).toFixed(1)}%  uncertain ${got.stats.uncertain}`);
  if (rudiments) console.log(`diddles/buzzes: ${c.mods.tp} right, ${c.mods.fn} missed or wrong type, ${c.mods.fp} added where there were none`);
  console.log(Object.entries(c.stats).map(([k, s]) => `${k}: ${s.tp}/${s.tp + s.fn} fp${s.fp}`).join('  '));
  return c;
}

const results = [
  run('Calibrated kit, 16ths only', { detune: 1.0, noise: 0.002, seed: 7, sextuplets: false }),
  run('Calibrated kit, with sextuplets', { detune: 1.0, noise: 0.002, seed: 11, sextuplets: true }),
  run('Drums 3% off from kit', { detune: 1.03, noise: 0.005, seed: 21, sextuplets: true }),
  run('Diddles and buzzes, 112 BPM', { detune: 1.0, noise: 0.002, seed: 31, sextuplets: false, rudiments: true, tempo: 112 }),
  run('Diddles and buzzes, 144 BPM', { detune: 1.0, noise: 0.002, seed: 41, sextuplets: true, rudiments: true, tempo: 144 }),
  run('Diddles and buzzes, 168 BPM, drums 3% off', { detune: 1.03, noise: 0.005, seed: 51, sextuplets: false, rudiments: true, tempo: 168 }),
];
const bad = results.filter((r) => r.recall < 0.8 || r.precision < 0.8);
// index.html must carry the current version stamps, or browsers may keep old files.
if (readFileSync(new URL('../index.html', import.meta.url), 'utf8') !== stamped()) {
  console.log('\nindex.html has old version stamps: run `npm run stamp`.');
  bad.push('stamp');
}
process.exit(bad.length ? 1 : 0);
