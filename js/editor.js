// Step-grid editor. Rows = drums, columns = slots. One beat is always the same width,
// whether it is split into 4 (sixteenths) or 6 (sextuplets / triplets).
import { activeInstruments } from './instruments.js';
import { findNote, cycleCell, setSubdivision, canModify, TECHS, canTech } from './score.js';

const TECH_SHORT = Object.fromEntries(TECHS.map((t) => [t.id, t.short]));
const OPEN_KEY = 'drumline-scribe-open-rows';

const phone = () => window.matchMedia('screen and (max-width: 760px)').matches;
const beatWidth = () => (phone() ? 104 : 84);
const LABEL = { snare: 'Snare', t0: 'Spock', cym: 'Cymbals' };
const labelFor = (inst) => LABEL[inst.id] || (inst.part === 'tenors' ? 'Tenor ' : 'Bass ') + inst.id.slice(1);

function stateOf(n) {
  if (!n) return 'off';
  return n.choke ? 'choke' : n.accent ? 'accent' : 'hit';
}
// The note as a row shows it: a strike sub-row shows only notes with its strike.
const rowNote = (n, tech) => (tech ? (n && n.tech === tech ? n : null) : n);
function cellClass(n, slot, tech) {
  n = rowNote(n, tech);
  return 'cell ' + stateOf(n) + (n && n.mod ? ' ' + n.mod : '') + (n && n.uncertain ? ' uncertain' : '') + (slot === 0 ? ' on-beat' : '');
}
function applyState(beat, slot, inst, state, mod, tech) {
  const n = findNote(beat, slot, inst);
  if (state === 'off') {
    if (n && (!tech || n.tech === tech)) beat.notes.splice(beat.notes.indexOf(n), 1);
    return;
  }
  const target = n || (beat.notes.push({ slot, inst, accent: false, choke: false }), findNote(beat, slot, inst));
  target.accent = state === 'accent';
  target.choke = state === 'choke';
  if (mod && canModify(inst)) target.mod = mod;
  else delete target.mod;
  if (tech && canTech(inst)) target.tech = tech;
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
    try { this.open = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')); } catch { this.open = new Set(); }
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
    const addRow = (inst, tech) => {
      const row = document.createElement('div');
      row.className = 'grid-row part-' + inst.part + (tech ? ' sub-row' : '') + (!tech && inst.part !== lastPart ? ' part-start' : '');
      lastPart = inst.part;
      const label = document.createElement('div');
      label.className = 'grid-label';
      if (tech) {
        label.textContent = TECHS.find((t) => t.id === tech).label;
        label.title = 'Click a cell here for a ' + label.textContent.toLowerCase() + ' stroke';
      } else {
        const name = document.createElement('button');
        name.className = 'name';
        name.textContent = labelFor(inst);
        name.title = 'Play this sound';
        name.onclick = () => this.onPreview(inst.id);
        if (canTech(inst.id)) {
          const open = this.open.has(inst.id);
          const tw = document.createElement('button');
          tw.className = 'twisty';
          tw.textContent = open ? '▾' : '▸';
          tw.title = (open ? 'Hide' : 'Show') + ' center / midway / top / rim shot / gock rows';
          tw.setAttribute('aria-expanded', open);
          tw.onclick = () => {
            if (open) this.open.delete(inst.id);
            else this.open.add(inst.id);
            localStorage.setItem(OPEN_KEY, JSON.stringify([...this.open]));
            const left = this.el.scrollLeft;
            this.render();
            this.el.scrollLeft = left;
          };
          label.appendChild(tw);
        } else label.classList.add('no-twisty');
        label.appendChild(name);
      }
      row.appendChild(label);
      s.beats.forEach((b, bi) => {
        const beatEl = document.createElement('div');
        beatEl.className = 'beat' + (bi % bpm === 0 ? ' measure-start' : '');
        beatEl.style.width = BEAT_W + 'px';
        for (let slot = 0; slot < b.sub; slot++) {
          const c = document.createElement('div');
          const n = findNote(b, slot, inst.id);
          c.className = cellClass(n, slot, tech);
          c.dataset.beat = bi;
          c.dataset.slot = slot;
          c.dataset.inst = inst.id;
          if (tech) c.dataset.tech = tech;
          else if (n && n.tech) c.dataset.t = TECH_SHORT[n.tech];
          beatEl.appendChild(c);
        }
        row.appendChild(beatEl);
      });
      grid.appendChild(row);
    };
    for (const inst of insts) {
      addRow(inst);
      if (this.open.has(inst.id) && canTech(inst.id)) for (const t of TECHS) addRow(inst, t.id);
    }
    const playhead = document.createElement('div');
    playhead.className = 'playhead';
    grid.appendChild(playhead);
    this.playheadEl = playhead;

    // Mouse/pen: press toggles, drag paints. Touch: a drag scrolls, a clean tap toggles.
    const toggle = (c) => {
      const beat = s.beats[+c.dataset.beat];
      const tech = c.dataset.tech;
      cycleCell(beat, +c.dataset.slot, c.dataset.inst, this.stroke, tech);
      const n = findNote(beat, +c.dataset.slot, c.dataset.inst);
      if (n) delete n.uncertain;
      this.updateCell(c);
      if (n) this.onPreview(c.dataset.inst, n.accent, n.tech);
      this.onChange();
      return rowNote(n, tech);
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
      const tech = c.dataset.tech;
      const cur = rowNote(findNote(beat, +c.dataset.slot, c.dataset.inst), tech);
      if (stateOf(cur) === state && (state === 'off' || (cur.mod || undefined) === (canModify(c.dataset.inst) ? this.stroke : undefined))) return;
      applyState(beat, +c.dataset.slot, c.dataset.inst, state, this.stroke, tech);
      this.updateCell(c);
      this.onChange();
    });
    el.appendChild(grid);
  }

  // Re-draw if the screen crossed the phone/desktop size (beat width changes).
  refit() {
    if (this.score && beatWidth() !== this.beatW) this.render();
  }

  // Refresh a cell and its siblings for the same note (main row and strike sub-rows).
  updateCell(c) {
    const { beat, slot, inst } = c.dataset;
    const n = findNote(this.score.beats[+beat], +slot, inst);
    for (const x of this.el.querySelectorAll(`.cell[data-beat="${beat}"][data-slot="${slot}"][data-inst="${inst}"]`)) {
      x.className = cellClass(n, +slot, x.dataset.tech);
      if (!x.dataset.tech) {
        if (n && n.tech) x.dataset.t = TECH_SHORT[n.tech];
        else delete x.dataset.t;
      }
    }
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
