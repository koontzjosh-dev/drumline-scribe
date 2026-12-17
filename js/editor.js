// Step-grid editor. Rows = drums, columns = slots. One beat is always the same width,
// whether it is split into 4 (sixteenths) or 6 (sextuplets / triplets).
import { activeInstruments } from './instruments.js';
import { findNote, cycleCell, setSubdivision } from './score.js';

const BEAT_W = 84;

function stateOf(n) {
  if (!n) return 'off';
  return n.choke ? 'choke' : n.accent ? 'accent' : 'hit';
}
function applyState(beat, slot, inst, state) {
  const n = findNote(beat, slot, inst);
  if (state === 'off') { if (n) beat.notes.splice(beat.notes.indexOf(n), 1); return; }
  const target = n || (beat.notes.push({ slot, inst, accent: false, choke: false }), findNote(beat, slot, inst));
  target.accent = state === 'accent';
  target.choke = state === 'choke';
  delete target.uncertain;
}

export class GridEditor {
  constructor(el, { onChange, onPreview, onSeek }) {
    this.el = el;
    this.onChange = onChange;
    this.onPreview = onPreview;
    this.onSeek = onSeek;
    this.paint = null;
    window.addEventListener('pointerup', () => (this.paint = null));
  }

  setScore(score) {
    this.score = score;
    this.render();
  }

  render() {
    const s = this.score;
    const insts = activeInstruments(s.lineup);
    const bpm = s.beatsPerMeasure;
    const el = this.el;
    el.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.width = 120 + s.beats.length * BEAT_W + 'px';

    // header: measure numbers + beat subdivision toggles
    const head = document.createElement('div');
    head.className = 'grid-row grid-head';
    head.innerHTML = '<div class="grid-label">Measure / beat</div>';
    s.beats.forEach((b, bi) => {
      const h = document.createElement('button');
      h.className = 'beat-head' + (bi % bpm === 0 ? ' measure-start' : '');
      h.style.width = BEAT_W + 'px';
      h.title = 'Switch this beat between sixteenths and sextuplets/triplets';
      h.innerHTML = (bi % bpm === 0 ? `<b>${bi / bpm + 1}</b> ` : '') + `<span>${(bi % bpm) + 1}</span><small>${b.sub === 4 ? '16ths' : '6-let'}</small>`;
      h.onclick = (e) => {
        if (e.altKey) return this.onSeek(bi);
        setSubdivision(b, b.sub === 4 ? 6 : 4);
        this.render();
        this.onChange();
      };
      head.appendChild(h);
    });
    grid.appendChild(head);

    let lastPart = null;
    for (const inst of insts) {
      const row = document.createElement('div');
      row.className = 'grid-row part-' + inst.part + (inst.part !== lastPart ? ' part-start' : '');
      lastPart = inst.part;
      const label = document.createElement('button');
      label.className = 'grid-label';
      label.textContent = inst.name.replace('Tenor – ', 'Tenor ');
      label.title = 'Play this sound';
      label.onclick = () => this.onPreview(inst.id);
      row.appendChild(label);
      s.beats.forEach((b, bi) => {
        const beatEl = document.createElement('div');
        beatEl.className = 'beat' + (bi % bpm === 0 ? ' measure-start' : '');
        beatEl.style.width = BEAT_W + 'px';
        for (let slot = 0; slot < b.sub; slot++) {
          const c = document.createElement('div');
          const n = findNote(b, slot, inst.id);
          c.className = 'cell ' + stateOf(n) + (n && n.uncertain ? ' uncertain' : '') + (slot === 0 ? ' on-beat' : '');
          c.dataset.beat = bi;
          c.dataset.slot = slot;
          c.dataset.inst = inst.id;
          beatEl.appendChild(c);
        }
        row.appendChild(beatEl);
      });
      grid.appendChild(row);
    }
    const playhead = document.createElement('div');
    playhead.className = 'playhead';
    grid.appendChild(playhead);
    this.playheadEl = playhead;

    grid.addEventListener('pointerdown', (e) => {
      const c = e.target.closest('.cell');
      if (!c) return;
      e.preventDefault();
      const beat = s.beats[+c.dataset.beat];
      cycleCell(beat, +c.dataset.slot, c.dataset.inst);
      const n = findNote(beat, +c.dataset.slot, c.dataset.inst);
      if (n) delete n.uncertain;
      this.paint = stateOf(n);
      this.updateCell(c);
      if (n) this.onPreview(c.dataset.inst, n.accent);
      this.onChange();
    });
    grid.addEventListener('pointerover', (e) => {
      if (!this.paint) return;
      const c = e.target.closest('.cell');
      if (!c) return;
      const beat = s.beats[+c.dataset.beat];
      const state = this.paint === 'choke' && c.dataset.inst !== 'cym' ? 'accent' : this.paint;
      if (stateOf(findNote(beat, +c.dataset.slot, c.dataset.inst)) === state) return;
      applyState(beat, +c.dataset.slot, c.dataset.inst, state);
      this.updateCell(c);
      this.onChange();
    });
    el.appendChild(grid);
  }

  updateCell(c) {
    const n = findNote(this.score.beats[+c.dataset.beat], +c.dataset.slot, c.dataset.inst);
    c.className = 'cell ' + stateOf(n) + (n && n.uncertain ? ' uncertain' : '') + (+c.dataset.slot === 0 ? ' on-beat' : '');
  }

  // beat index (float) -> playhead position
  setPlayhead(beat, frac) {
    if (!this.playheadEl) return;
    if (beat < 0) { this.playheadEl.style.display = 'none'; return; }
    const x = 120 + (beat + frac) * BEAT_W;
    this.playheadEl.style.display = 'block';
    this.playheadEl.style.left = x + 'px';
    const view = this.el;
    if (x < view.scrollLeft + 120 || x > view.scrollLeft + view.clientWidth - 40) view.scrollLeft = x - 160;
  }

  scrollToBeat(beat) {
    this.el.scrollTo({ left: beat * BEAT_W, behavior: 'smooth' });
  }
}
