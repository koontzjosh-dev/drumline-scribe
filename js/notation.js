// Sheet music rendering with VexFlow (global `Vex`, loaded from vendor/vexflow.js).
import { PARTS, INSTRUMENTS, activeInstruments } from './instruments.js';
import { measureCount, ZONES } from './score.js';

const VF = () => window.Vex.Flow;

const LABELS = {
  snare: ['Snare', 'S.D.'],
  tenors: ['Tenors', 'Ten.'],
  bass: ['Bass', 'B.D.'],
  cymbal: ['Cymbals', 'Cym.'],
};
const STAFF_GAP = { 1: 92, 5: 112 }; // vertical space per staff by line count
const UNCERTAIN = '#d9480f';

// Split `len` slots into note values. sizes: { slots: duration } largest first.
function pieces(len, sizes) {
  const out = [];
  const keys = Object.keys(sizes).map(Number).sort((a, b) => b - a);
  while (len > 0) {
    const k = keys.find((s) => s <= len);
    out.push(sizes[k]);
    len -= k;
  }
  return out;
}

function makeNote(VF, part, keys, duration, opts = {}) {
  const isRest = duration.endsWith('r');
  const note = new VF.StaveNote({
    keys: isRest ? [duration === 'wr' && part.lines === 5 ? 'd/5' : 'b/4'] : keys,
    duration,
    stem_direction: 1,
    auto_stem: false,
    align_center: opts.alignCenter || false,
  });
  if (duration.replace('r', '').endsWith('d')) VF.Dot.buildAndAttach([note], { all: true });
  if (!isRest) {
    if (opts.accent) note.addModifier(new VF.Articulation('a>').setPosition(VF.Modifier.Position.ABOVE), 0);
    if (opts.choke) note.addModifier(new VF.Articulation('a.').setPosition(VF.Modifier.Position.ABOVE), 0);
    if (opts.uncertain) note.setStyle({ fillStyle: UNCERTAIN, strokeStyle: UNCERTAIN });
    if (opts.diddle) note.addModifier(new VF.Tremolo(1), 0); // one slash: two strokes in this note's value
    if (opts.buzz) note.buzz = true; // the "z" is drawn after formatting, see drawBuzzes
    // The gock's ^ and the zone text are drawn after beaming (see drawAbove), so they clear the beam.
    if (opts.gock) note.gock = true;
    if (opts.zone) note.zone = opts.zone;
    note.marked = !!(opts.accent || opts.choke);
  }
  return note;
}

// Notes for one part in one beat. Returns { notes, tuplet: [notes, num, occupied] | null }.
function beatNotes(VF, part, beat, instIds) {
  const flags = (ns) => noteFlags(ns, part);
  const bySlot = new Map();
  for (const n of beat.notes) {
    if (!instIds.has(n.inst)) continue;
    if (!bySlot.has(n.slot)) bySlot.set(n.slot, []);
    bySlot.get(n.slot).push(n);
  }
  if (!bySlot.size) return { notes: [makeNote(VF, part, null, 'qr')], tuplet: null };

  let slots = [...bySlot.keys()].sort((a, b) => a - b);
  let size = beat.sub, sizes, tuplet = null;
  if (beat.sub === 4) sizes = { 4: 'q', 3: '8d', 2: '8', 1: '16' };
  else if (slots.every((s) => s % 2 === 0) && !beat.notes.some((n) => instIds.has(n.inst) && n.mod === 'diddle')) {
    // only triplet positions: write as eighth-note triplets
    size = 3;
    sizes = { 2: 'q', 1: '8' };
    tuplet = [3, 2];
  } else {
    sizes = { 3: '8d', 2: '8', 1: '16' };
    tuplet = [6, 4];
  }
  const scale = beat.sub / size;
  const pos = slots.map((s) => s / scale);
  if (tuplet && pos.length === 1 && pos[0] === 0) tuplet = null; // a lone downbeat is just a quarter

  const notes = [];
  if (!tuplet && pos.length === 1 && pos[0] === 0 && !bySlot.get(slots[0]).some((n) => n.mod === 'diddle')) {
    const ns = bySlot.get(slots[0]);
    return { notes: [makeNote(VF, part, keysFor(ns), 'q', flags(ns))], tuplet: null };
  }
  if (pos[0] > 0) for (const d of pieces(pos[0], sizes)) notes.push(makeNote(VF, part, null, d + 'r'));
  pos.forEach((p, i) => {
    const end = i + 1 < pos.length ? pos[i + 1] : size;
    const ns = bySlot.get(slots[i]);
    // a diddle is written as one slot with a slash (e.g. a 16th = two 32nds), then rests
    const ds = ns.some((n) => n.mod === 'diddle') ? [sizes[1], ...(end - p > 1 ? pieces(end - p - 1, sizes) : [])] : pieces(end - p, sizes);
    notes.push(makeNote(VF, part, keysFor(ns), ds[0], flags(ns)));
    for (const d of ds.slice(1)) notes.push(makeNote(VF, part, null, d + 'r'));
  });
  return { notes, tuplet: tuplet ? [notes, ...tuplet] : null };
}

const INST_KEY = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, i.key + (i.kind === 'cymbal' ? '/x2' : '')]));
// Rim shot and gock: an x inside the notehead (a gock also gets ^ above the note).
const SHOT_HEAD = { rim: '/cx', gock: '/cx' };
function keysFor(ns) {
  return [...new Set(ns.map((n) => INST_KEY[n.inst] + (SHOT_HEAD[n.tech] || '')))];
}
const ZONE_TEXT = { center: 'Center', mid: 'Midway', top: 'To Top' };
// Playing zone (center / midway / top) is written as text above the note where it
// changes. A note with no zone is a center stroke; rim and gock shots leave it unchanged.
// part.zone carries the current zone from note to note, so notes must be built in order.
function zoneMark(ns, part) {
  const zones = [...new Set(ns.map((n) => (!n.tech ? 'center' : ZONES.has(n.tech) ? n.tech : null)).filter(Boolean))];
  if (!zones.length) return null;
  if (zones.length === 1 && zones[0] === part.zone) return null;
  part.zone = zones.length === 1 ? zones[0] : null;
  return zones.map((z) => ZONE_TEXT[z]).join(' / ');
}
function noteFlags(ns, part) {
  return {
    zone: zoneMark(ns, part),
    accent: ns.some((n) => n.accent), choke: ns.some((n) => n.choke), uncertain: ns.some((n) => n.uncertain),
    gock: ns.some((n) => n.tech === 'gock'),
    diddle: ns.some((n) => n.mod === 'diddle'), buzz: ns.some((n) => n.mod === 'buzz'),
  };
}

// Build everything VexFlow needs for one measure of one part (before formatting).
function measureVoice(VF, score, part, m, instIds) {
  const bpm = score.beatsPerMeasure;
  const beats = score.beats.slice(m * bpm, m * bpm + bpm);
  const silent = beats.every((b) => !b.notes.some((n) => instIds.has(n.inst)));
  const voice = new VF.Voice({ num_beats: bpm, beat_value: 4 }).setMode(VF.Voice.Mode.SOFT);
  const beams = [], tuplets = [];
  if (silent) {
    voice.addTickables([makeNote(VF, part, null, 'wr', { alignCenter: true })]);
    return { voice, beams, tuplets, count: 1 };
  }
  const all = [];
  for (const b of beats) {
    const { notes, tuplet } = beatNotes(VF, part, b, instIds);
    const tup = tuplet && new VF.Tuplet(tuplet[0], { num_notes: tuplet[1], notes_occupied: tuplet[2], ratioed: false, bracketed: !tuplet[0].every((n) => !n.isRest() && n.getDuration() !== 'q') });
    if (tup) tuplets.push(tup);
    const beamable = notes.filter((n) => !n.isRest() && ['8', '16'].includes(n.getDuration()));
    if (beamable.length >= 1 && notes.filter((n) => !n.isRest()).length >= 2) {
      beams.push(...VF.Beam.generateBeams(notes, { stem_direction: 1, beam_rests: false, maintain_stem_directions: true, groups: [new VF.Fraction(16, 4)] }));
    }
    // Beaming moves tuplet numbers to the stem side; on the 5-line staves that collides
    // with the staff above, so put them under the notes instead.
    if (tup) tup.setTupletLocation(part.lines === 5 ? VF.Tuplet.LOCATION_BOTTOM : VF.Tuplet.LOCATION_TOP);
    all.push(...notes);
  }
  voice.addTickables(all);
  return { voice, beams, tuplets, count: all.length };
}

// Buzz rolls: a "z" across the stem, halfway between notehead and stem end.
function drawBuzzes(ctx, voice) {
  for (const n of voice.getTickables()) {
    if (!n.buzz) continue;
    const { topY, baseY } = n.getStemExtents();
    const x = n.getStemX();
    const y = baseY + (topY - baseY) * 0.55;
    ctx.save();
    ctx.setFont('Times New Roman', 17, 'bold', 'italic');
    ctx.fillText('z', x - 4.5, y + 4);
    ctx.restore();
  }
}

// Gock ^ and zone text ("Center", "Midway", "To Top"), stacked above the stem tip or beam,
// any accent, and a tuplet number above the notes.
function drawAbove(ctx, voice, stave) {
  const V = VF();
  const notes = voice.getTickables().filter((n) => !n.isRest());
  // first pass: how high each note's own marks reach
  const tops = notes.map((n) => {
    let top = Math.min(n.getStemExtents().topY, stave.getYForLine(0)) - 4;
    if (n.marked) top -= 14;
    const tup = n.getTuplet && n.getTuplet();
    if (tup && tup.location === V.Tuplet.LOCATION_TOP && tup.y_pos) top = Math.min(top, tup.y_pos - 16);
    if (n.gock) {
      V.Glyph.renderGlyph(ctx, n.getAbsoluteX() + 1, top - 4, 32, 'articMarcatoAbove');
      top -= 18;
    }
    return top;
  });
  // second pass: zone text sits above everything under its width
  ctx.save();
  ctx.setFont('Arial', 10, 'bold');
  notes.forEach((n, k) => {
    if (!n.zone) return;
    const x = n.getAbsoluteX();
    const w = ctx.measureText(n.zone).width;
    let top = tops[k];
    notes.forEach((m, q) => { const mx = m.getAbsoluteX(); if (mx > x && mx < x + w + 4) top = Math.min(top, tops[q]); });
    ctx.fillText(n.zone, x + 1, top - 2);
  });
  ctx.restore();
}

/**
 * Render the score into `el`. Returns layout info: [{ measure, x, y, w, h }] in px
 * relative to `el`, for highlighting and click handling.
 */
export function renderScore(el, score, { width: w0, compact = false } = {}) {
  const V = VF();
  el.innerHTML = '';
  const width = w0 || Math.max(600, el.clientWidth || 900);
  const insts = activeInstruments(score.lineup);
  const parts = PARTS.filter((p) => insts.some((i) => i.part === p.id)).map((p) => ({
    ...p,
    ids: new Set(insts.filter((i) => i.part === p.id).map((i) => i.id)),
    zone: 'center',
  }));
  const M = measureCount(score);
  const LEFT = compact ? 78 : 112;
  const TOP = 30;

  // build voices for every measure so widths can be estimated
  const built = [];
  for (let m = 0; m < M; m++) built.push(parts.map((p) => measureVoice(V, score, p, m, p.ids)));
  const minW = built.map((ms) => Math.max(150, 46 + Math.max(...ms.map((x) => x.count)) * 26));

  // pack measures into systems
  const systems = [];
  let cur = [], used = 0;
  for (let m = 0; m < M; m++) {
    const extra = cur.length === 0 ? 70 : 0;
    if (cur.length && used + minW[m] + extra > width - LEFT - 10) { systems.push(cur); cur = []; used = 0; }
    cur.push(m);
    used += minW[m] + (cur.length === 1 ? 70 : 0);
  }
  if (cur.length) systems.push(cur);

  const systemHeight = parts.reduce((a, p) => a + STAFF_GAP[p.lines], 0) + 40;
  const renderer = new V.Renderer(el, V.Renderer.Backends.SVG);
  renderer.resize(width, TOP + systems.length * systemHeight + 10);
  const ctx = renderer.getContext();
  ctx.setFont('Arial', 10);
  const layout = [];

  systems.forEach((sys, si) => {
    const top = TOP + si * systemHeight;
    const natural = sys.reduce((a, m, i) => a + minW[m] + (i === 0 ? 70 : 0), 0);
    const avail = width - LEFT - 10;
    const stretch = si === systems.length - 1 && natural < avail * 0.7 ? 1 : avail / natural;
    let x = LEFT;
    sys.forEach((m, i) => {
      const w = (minW[m] + (i === 0 ? 70 : 0)) * stretch;
      let y = top;
      const staves = parts.map((p) => {
        const st = new V.Stave(x, y, w);
        if (p.lines === 1) st.setConfigForLines([0, 1, 2, 3, 4].map((l) => ({ visible: l === 2 })));
        if (i === 0) {
          st.addClef('percussion');
          if (si === 0) st.addTimeSignature(`${score.beatsPerMeasure}/4`);
          st.setText(LABELS[p.id][si === 0 && !compact ? 0 : 1], V.Modifier.Position.LEFT, { shift_x: -4 });
        }
        if (p === parts[0] && i === 0) st.setMeasure(m + 1);
        if (m === M - 1) st.setEndBarType(V.Barline.type.END);
        y += STAFF_GAP[p.lines];
        return st;
      });
      V.Stave.formatBegModifiers(staves);
      staves.forEach((st) => st.setContext(ctx).draw());
      if (i === 0) {
        new V.StaveConnector(staves[0], staves[staves.length - 1]).setType('bracket').setContext(ctx).draw();
        new V.StaveConnector(staves[0], staves[staves.length - 1]).setType('singleLeft').setContext(ctx).draw();
      }
      const vs = built[m];
      const voices = vs.map((v) => v.voice);
      voices.forEach((v, k) => v.setStave(staves[k]));
      const fmtW = Math.max(40, w - (staves[0].getNoteStartX() - x) - 14);
      const fmt = new V.Formatter();
      voices.forEach((v) => fmt.joinVoices([v]));
      fmt.format(voices, fmtW);
      voices.forEach((v, k) => v.draw(ctx, staves[k]));
      voices.forEach((v) => drawBuzzes(ctx, v));
      vs.forEach((v) => { v.beams.forEach((b) => b.setContext(ctx).draw()); v.tuplets.forEach((t) => t.setContext(ctx).draw()); });
      voices.forEach((v, k) => drawAbove(ctx, v, staves[k]));
      layout.push({ measure: m, x, y: top, w, h: y - top - 10 });
      x += w;
    });
  });
  return layout;
}
