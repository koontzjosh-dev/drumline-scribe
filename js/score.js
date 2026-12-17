// Score model.
// A score is a list of beats. Each beat has its own subdivision (4 = sixteenths,
// 6 = sextuplets / triplets) and a list of notes placed on slots of that beat.
//
// score = {
//   title, tempo, beatsPerMeasure,
//   lineup: { tenorHeads, basses, cymbals },
//   beats: [ { sub: 4, notes: [ { slot, inst, accent, choke } ] } ]
// }

import { DEFAULT_LINEUP } from './instruments.js';

export function emptyBeat(sub = 4) {
  return { sub, notes: [] };
}

export function newScore({ measures = 4, beatsPerMeasure = 4, tempo = 120, title = 'Untitled Cadence' } = {}) {
  return {
    title,
    tempo,
    beatsPerMeasure,
    lineup: { ...DEFAULT_LINEUP },
    beats: Array.from({ length: measures * beatsPerMeasure }, () => emptyBeat(4)),
  };
}

export function measureCount(score) {
  return Math.ceil(score.beats.length / score.beatsPerMeasure);
}

// Pad the beat list so it fills whole measures.
export function padToMeasures(score) {
  const n = measureCount(score) * score.beatsPerMeasure;
  while (score.beats.length < n) score.beats.push(emptyBeat(4));
  return score;
}

export function findNote(beat, slot, inst) {
  return beat.notes.find((n) => n.slot === slot && n.inst === inst);
}

// Cycle a cell: off -> hit -> accent -> (choke, cymbals only) -> off
export function cycleCell(beat, slot, inst) {
  const n = findNote(beat, slot, inst);
  if (!n) {
    beat.notes.push({ slot, inst, accent: false, choke: false });
  } else if (!n.accent && !n.choke) {
    n.accent = true;
  } else if (n.accent && inst === 'cym') {
    n.accent = false;
    n.choke = true;
  } else {
    beat.notes.splice(beat.notes.indexOf(n), 1);
  }
}

// Change a beat's subdivision, moving notes to the nearest new slot.
export function setSubdivision(beat, sub) {
  if (beat.sub === sub) return;
  const moved = new Map();
  for (const n of beat.notes) {
    const slot = Math.min(sub - 1, Math.round((n.slot / beat.sub) * sub));
    const k = slot + ':' + n.inst;
    if (!moved.has(k)) moved.set(k, { ...n, slot });
  }
  beat.sub = sub;
  beat.notes = [...moved.values()];
}

// Remove (n < 0) or insert (n > 0) empty beats at the start.
export function shiftStart(score, n) {
  if (n < 0) score.beats.splice(0, Math.min(-n, score.beats.length - 1));
  else for (let i = 0; i < n; i++) score.beats.unshift(emptyBeat(4));
  // trim trailing empty measures beyond the content, then pad
  padToMeasures(score);
  return score;
}

export function setMeasureCount(score, measures) {
  const n = measures * score.beatsPerMeasure;
  if (score.beats.length > n) score.beats.length = n;
  while (score.beats.length < n) score.beats.push(emptyBeat(4));
}

export function serialize(score) {
  return JSON.stringify({ app: 'drumline-scribe', version: 1, score }, null, 1);
}

export function deserialize(text) {
  const data = JSON.parse(text);
  const s = data.score || data;
  if (!Array.isArray(s.beats)) throw new Error('Not a drumline score file');
  s.lineup = { ...DEFAULT_LINEUP, ...(s.lineup || {}) };
  return padToMeasures(s);
}
