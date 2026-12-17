// Step-grid editor. Rows = drums, columns = slots. One beat is always the same width,
// whether it is split into 4 (sixteenths) or 6 (sextuplets / triplets).
import { activeInstruments } from './instruments.js';
import { findNote, cycleCell, setSubdivision, canModify } from './score.js';

const phone = () => window.matchMedia('screen and (max-width: 760px)').matches;
const beatWidth = () => (phone() ? 104 : 84);
const LABEL = { snare: 'Snare', t0: 'Spock', cym: 'Cymbals' };
const labelFor = (inst) => LABEL[inst.id] || (inst.part === 'tenors' ? 'Tenor ' : 'Bass ') + inst.id.slice(1);

function stateOf(n) {
  if (!n) return 'off';
  return n.choke ? 'choke' : n.accent ? 'accent' : 'hit';
}
function cellClass(n, slot) {
  return 'cell ' + stateOf(n) + (n && n.mod ? ' ' + n.mod : '') + (n && n.uncertain ? ' uncertain' : '') + (slot === 0 ? ' on-beat' : '');
}
function applyState(beat, slot, inst, state, mod) {
  const n = findNote(beat, slot, inst);
  if (state === 'off') { if (n) beat.notes.splice(beat.notes.indexOf(n), 1); return; }
  const target = n || (beat.notes.push({ slot, inst, accent: false, choke: false }), findNote(beat, slot, inst));
  target.accent = state === 'accent';
  target.choke = state === 'choke';
  if (mod && canModify(inst)) target.mod = mod;
  else delete target.mod;
  delete target.uncertain;
}

export class GridEditor {
  constructor(el, { onChange, onPreview, onSeek }) {
    this.el = el;
    this.onChange = onChange;
    this.onPreview = onPreview;
    this.onSeek = onSeek;
    this.paint = null;
    this.stroke = undefined; // undefined | 'diddle' | 'buzz'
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
    const BEAT_W = (this.beatW = beatWidth());
    el.innerHTML = '';
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.width = 'max-content';

    // header: measure numbers + beat subdivision toggles
    const head = document.createElement('div');
    head.className = 'grid-row grid-head';
    head.innerHTML = `<div class="grid-label">${phone() ? 'Beat' : 'Measure / beat'}</div>`;
    s.beats.forEach((b, bi) => {
      const h = document.createElement('button');
      h.className = 'beat-head' + (bi % bpm === 0 ? ' measure-start' : '');
      h.style.width = BEAT_W + 'px';
      h.title = 'Switch this beat between sixteenths and sextuplets/triplets (Alt-click: play from here)';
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
      label.textContent = labelFor(inst);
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
          c.className = cellClass(n, slot);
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

    // Mouse/pen: press toggles, drag paints. Touch: a drag scrolls, a clean tap toggles.
    const toggle = (c) => {
      const beat = s.beats[+c.dataset.beat];
      cycleCell(beat, +c.dataset.slot, c.dataset.inst, this.stroke);
      const n = findNote(beat, +c.dataset.slot, c.dataset.inst);
      if (n) delete n.uncertain;
      this.updateCell(c);
      if (n) this.onPreview(c.dataset.inst, n.accent);
      this.onChange();
      return n;
    };
    let tap = null;
    grid.addEventListener('pointerdown', (e) => {
      const c = e.target.closest('.cell');
      if (!c) return;
      if (e.pointerType === 'touch') { tap = { c, x: e.clientX, y: e.clientY }; return; }
      e.preventDefault();
      this.paint = stateOf(toggle(c));
    });
    grid.addEventListener('pointermove', (e) => {
      if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) tap = null;
    });
    grid.addEventListener('pointercancel', () => (tap = null));
    grid.addEventListener('pointerup', (e) => {
      if (!tap || e.pointerType !== 'touch') return;
      const c = tap.c;
      tap = null;
      toggle(c);
    });
    grid.addEventListener('pointerover', (e) => {
      if (!this.paint || e.pointerType === 'touch') return;
      const c = e.target.closest('.cell');
      if (!c) return;
      const beat = s.beats[+c.dataset.beat];
      const state = this.paint === 'choke' && c.dataset.inst !== 'cym' ? 'accent' : this.paint;
      const cur = findNote(beat, +c.dataset.slot, c.dataset.inst);
      if (stateOf(cur) === state && (state === 'off' || (cur.mod || undefined) === (canModify(c.dataset.inst) ? this.stroke : undefined))) return;
      applyState(beat, +c.dataset.slot, c.dataset.inst, state, this.stroke);
      this.updateCell(c);
      this.onChange();
    });
    el.appendChild(grid);
  }

  // Re-draw if the screen crossed the phone/desktop size (beat width changes).
  refit() {
    if (this.score && beatWidth() !== this.beatW) this.render();
  }

  updateCell(c) {
    const n = findNote(this.score.beats[+c.dataset.beat], +c.dataset.slot, c.dataset.inst);
    c.className = cellClass(n, +c.dataset.slot);
  }

  // beat index (float) -> playhead position
  setPlayhead(beat, frac) {
    if (!this.playheadEl) return;
    if (beat < 0) { this.playheadEl.style.display = 'none'; return; }
    const labelW = this.el.querySelector('.grid-label')?.offsetWidth || 120;
    const x = labelW + (beat + frac) * this.beatW;
    this.playheadEl.style.display = 'block';
    this.playheadEl.style.left = x + 'px';
    const view = this.el;
    if (x < view.scrollLeft + labelW || x > view.scrollLeft + view.clientWidth - 40) view.scrollLeft = x - labelW - 40;
  }

  scrollToBeat(beat) {
    this.el.scrollTo({ left: beat * this.beatW, behavior: 'smooth' });
  }
}
