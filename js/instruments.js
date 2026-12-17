// Instrument definitions for a marching battery.
// `key` is the VexFlow staff position (treble-clef note names used only as positions).
// Pitch numbers are only used by the built-in synthesized samples; real drums are
// matched against the user's own recorded hits (see kit.js).

export const PARTS = [
  { id: 'snare',  name: 'Snare',   lines: 1 },
  { id: 'tenors', name: 'Tenors',  lines: 5 },
  { id: 'bass',   name: 'Bass',    lines: 5 },
  { id: 'cymbal', name: 'Cymbals', lines: 1 },
];

export const INSTRUMENTS = [
  { id: 'snare', part: 'snare',  name: 'Snare',            short: 'SN', key: 'b/4', kind: 'snare', freq: 330 },

  { id: 't0',    part: 'tenors', name: 'Tenor – Spock',    short: 'Sp', key: 'g/5', kind: 'tom', freq: 620 },
  { id: 't1',    part: 'tenors', name: 'Tenor – Drum 1',   short: 'T1', key: 'e/5', kind: 'tom', freq: 440 },
  { id: 't2',    part: 'tenors', name: 'Tenor – Drum 2',   short: 'T2', key: 'c/5', kind: 'tom', freq: 370 },
  { id: 't3',    part: 'tenors', name: 'Tenor – Drum 3',   short: 'T3', key: 'a/4', kind: 'tom', freq: 300 },
  { id: 't4',    part: 'tenors', name: 'Tenor – Drum 4',   short: 'T4', key: 'f/4', kind: 'tom', freq: 245 },

  { id: 'b1',    part: 'bass',   name: 'Bass 1',           short: 'B1', key: 'e/5', kind: 'bass', freq: 123 },
  { id: 'b2',    part: 'bass',   name: 'Bass 2',           short: 'B2', key: 'c/5', kind: 'bass', freq: 98 },
  { id: 'b3',    part: 'bass',   name: 'Bass 3',           short: 'B3', key: 'a/4', kind: 'bass', freq: 82 },
  { id: 'b4',    part: 'bass',   name: 'Bass 4',           short: 'B4', key: 'f/4', kind: 'bass', freq: 69 },
  { id: 'b5',    part: 'bass',   name: 'Bass 5',           short: 'B5', key: 'd/4', kind: 'bass', freq: 55 },

  { id: 'cym',   part: 'cymbal', name: 'Cymbals',          short: 'Cy', key: 'b/4', kind: 'cymbal', freq: 0 },
];

export const INST_BY_ID = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, i]));

// Which instruments are active for a given line-up.
export function activeInstruments(lineup) {
  return INSTRUMENTS.filter((i) => {
    if (i.id === 't0') return lineup.tenorHeads >= 5;
    if (i.part === 'bass') return Number(i.id.slice(1)) <= lineup.basses;
    if (i.part === 'cymbal') return lineup.cymbals;
    return true;
  });
}

export const DEFAULT_LINEUP = { tenorHeads: 5, basses: 5, cymbals: true };
