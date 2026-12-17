import { INSTRUMENTS, activeInstruments } from './instruments.js';
import { newScore, measureCount, padToMeasures, setMeasureCount, shiftStart, serialize, deserialize } from './score.js';
import { Kit, decodeToMono, recordMic } from './kit.js';
import { Player } from './player.js';
import { GridEditor } from './editor.js';
import { renderScore as renderSheet } from './notation.js';
import { renderScore as renderAudio, encodeWav } from './render.js';
import { quantize, resample } from './analysis.js';

const $ = (id) => document.getElementById(id);
const STORAGE = 'drumline-scribe-score';

const ctx = new (window.AudioContext || window.webkitAudioContext)();
const kit = new Kit(ctx);
const player = new Player(ctx, kit);

let score = loadSaved() || newScore();
let analysis = null; // last transcription, kept so the beat can be nudged
let analysisOpts = null;
let layout = [];
let playFrom = 0;
const undoStack = [], redoStack = [];
let lastSnapshot = serialize(score);

function loadSaved() {
  try {
    const t = localStorage.getItem(STORAGE);
    return t ? deserialize(t) : null;
  } catch { return null; }
}

function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// ---------- rendering ----------
let sheetTimer = null;
function renderAll() {
  editor.setScore(score);
  renderHeader();
  renderSheetNow();
}
function scheduleSheet() {
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(renderSheetNow, 120);
}
const isPhone = () => window.matchMedia('screen and (max-width: 760px)').matches;
let sheetDirty = false;
let sheetScale = 1;

function renderSheetNow() {
  const el = $('sheet');
  // Measure the space the sheet really has; if it is hidden (another tab), draw it later.
  const cs = getComputedStyle(el);
  const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  if (avail <= 0) { sheetDirty = true; return; }
  sheetDirty = false;
  // On narrow screens draw at a readable minimum width, then scale the drawing to fit.
  const compact = avail < 700;
  const drawWidth = Math.max(avail, compact ? 540 : 600);
  try {
    layout = renderSheet(el, score, { width: drawWidth, compact });
  } catch (err) {
    console.error(err);
    el.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'Could not draw the notation: ' + err.message;
    el.appendChild(p);
    layout = [];
    return;
  }
  const svg = el.querySelector('svg');
  sheetScale = avail / drawWidth;
  if (svg) {
    const w = +svg.getAttribute('width'), h = +svg.getAttribute('height');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.style.width = w * sheetScale + 'px';
    svg.style.height = h * sheetScale + 'px';
  }
  const hl = document.createElement('div');
  hl.className = 'measure-hl';
  hl.hidden = true;
  el.appendChild(hl);
  for (const m of layout) {
    const hit = document.createElement('div');
    hit.className = 'measure-hit';
    placeBox(hit, m);
    hit.title = `Measure ${m.measure + 1}: click to play from here`;
    hit.onclick = () => {
      playFrom = m.measure * score.beatsPerMeasure;
      editor.scrollToBeat(playFrom);
      startPlayback();
    };
    el.appendChild(hit);
  }
}
function placeBox(div, m) {
  const sheet = $('sheet');
  const svg = sheet.querySelector('svg');
  if (!svg) return;
  // SVG elements have no offsetLeft/Top, so measure against the sheet's box instead.
  const r = svg.getBoundingClientRect(), sr = sheet.getBoundingClientRect();
  const ox = r.left - sr.left + sheet.scrollLeft, oy = r.top - sr.top + sheet.scrollTop;
  const k = sheetScale;
  Object.assign(div.style, { left: ox + m.x * k + 'px', top: oy + (m.y - 4) * k + 'px', width: m.w * k + 'px', height: (m.h + 8) * k + 'px' });
}
function highlightMeasure(m) {
  const hl = $('sheet').querySelector('.measure-hl');
  if (!hl) return;
  const box = layout.find((x) => x.measure === m);
  if (!box) { hl.hidden = true; hl.dataset.m = ''; return; }
  hl.hidden = false;
  if (hl.dataset.m === String(m)) return;
  hl.dataset.m = m;
  placeBox(hl, box);
  // keep the playing measure on screen
  const sheet = $('sheet');
  const top = hl.offsetTop, bottom = top + hl.offsetHeight;
  if (top < sheet.scrollTop || bottom > sheet.scrollTop + sheet.clientHeight) sheet.scrollTo({ top: Math.max(0, top - 20), behavior: 'smooth' });
}

// ---------- phone: tabs and menu ----------
function showTab(tab) {
  document.body.dataset.tab = tab;
  document.querySelectorAll('.tabs button').forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (tab === 'sheet') requestAnimationFrame(() => { if (sheetDirty) renderSheetNow(); });
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
showTab('sheet');

function setMenu(open) {
  $('file-menu').classList.toggle('open', open);
  $('menu-btn').setAttribute('aria-expanded', String(open));
}
$('menu-btn').onclick = (e) => { e.stopPropagation(); setMenu(!$('file-menu').classList.contains('open')); };
document.addEventListener('click', (e) => {
  if (!$('file-menu').classList.contains('open')) return;
  if (!e.target.closest('#file-menu') || e.target.closest('button')) setMenu(false);
});

function renderHeader() {
  $('title').value = score.title;
  $('tempo').value = score.tempo;
  $('bpm').value = String(score.beatsPerMeasure);
  $('measures').value = measureCount(score);
  $('tempo-mark').innerHTML = `<span class="q">♩</span> = ${score.tempo}`;
  $('l-tenors').value = String(score.lineup.tenorHeads);
  $('l-basses').value = String(score.lineup.basses);
  $('l-cym').checked = score.lineup.cymbals;
  renderKit();
}

// ---------- change tracking / undo / autosave ----------
function changed({ structural = false } = {}) {
  const snap = serialize(score);
  if (snap !== lastSnapshot) {
    undoStack.push(lastSnapshot);
    if (undoStack.length > 100) undoStack.shift();
    redoStack.length = 0;
    lastSnapshot = snap;
    localStorage.setItem(STORAGE, snap);
  }
  if (structural) renderAll();
  else { scheduleSheet(); renderHeader(); }
}
function restore(snap) {
  score = deserialize(snap);
  lastSnapshot = snap;
  localStorage.setItem(STORAGE, snap);
  renderAll();
}
function undo() { if (undoStack.length) { redoStack.push(lastSnapshot); restore(undoStack.pop()); } }
function redo() { if (redoStack.length) { undoStack.push(lastSnapshot); restore(redoStack.pop()); } }

// ---------- editor ----------
const editor = new GridEditor($('grid'), {
  onChange: () => changed(),
  onPreview: (id, accent, tech) => player.preview(id, accent, tech),
  onSeek: (beat) => { playFrom = beat; startPlayback(); },
});

// ---------- playback ----------
function startPlayback() {
  player.loop = $('loop').checked;
  player.play(score, Math.min(playFrom, score.beats.length - 1));
  $('play').textContent = '■ Stop';
}
player.onPosition = (beat, frac) => {
  editor.setPlayhead(beat, frac);
  highlightMeasure(Math.floor(beat / score.beatsPerMeasure));
};
player.onStop = () => {
  $('play').textContent = '▶ Play';
  editor.setPlayhead(-1);
  highlightMeasure(-1);
};
$('play').onclick = () => (player.playing ? player.stop() : startPlayback());
$('loop').onchange = () => (player.loop = $('loop').checked);
document.querySelectorAll('[data-stroke]').forEach((b) => {
  b.onclick = () => {
    editor.stroke = b.dataset.stroke || undefined;
    document.querySelectorAll('[data-stroke]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  };
});
document.querySelectorAll('[data-mute]').forEach((cb) => {
  cb.onchange = () => (cb.checked ? player.muted.add(cb.dataset.mute) : player.muted.delete(cb.dataset.mute));
});
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
});

// ---------- header controls ----------
$('title').oninput = () => { score.title = $('title').value; changed(); };
$('tempo').onchange = () => { score.tempo = Math.max(30, Math.min(300, +$('tempo').value || 120)); changed(); };
$('bpm').onchange = () => {
  score.beatsPerMeasure = +$('bpm').value;
  padToMeasures(score);
  changed({ structural: true });
};
$('measures').onchange = () => {
  const n = Math.max(1, Math.min(400, +$('measures').value || 1));
  if (n < measureCount(score) && score.beats.slice(n * score.beatsPerMeasure).some((b) => b.notes.length) && !confirm('Remove the measures at the end, including their notes?')) {
    $('measures').value = measureCount(score);
    return;
  }
  setMeasureCount(score, n);
  changed({ structural: true });
};
$('l-tenors').onchange = () => { score.lineup.tenorHeads = +$('l-tenors').value; changed({ structural: true }); };
$('l-basses').onchange = () => { score.lineup.basses = +$('l-basses').value; changed({ structural: true }); };
$('l-cym').onchange = () => { score.lineup.cymbals = $('l-cym').checked; changed({ structural: true }); };
$('undo').onclick = undo;
$('redo').onclick = redo;

$('new').onclick = () => {
  if (!confirm('Start a new, empty score? (Save first if you want to keep this one.)')) return;
  const lineup = score.lineup;
  score = newScore();
  score.lineup = { ...lineup };
  analysis = null;
  $('t-result').hidden = true;
  changed({ structural: true });
};
$('save').onclick = () => {
  const blob = new Blob([serialize(score)], { type: 'application/json' });
  download(blob, (score.title || 'drumline').replace(/[^\w\- ]+/g, '') + '.drumline.json');
};
$('open').onclick = () => $('open-file').click();
$('open-file').onchange = async () => {
  const f = $('open-file').files[0];
  if (!f) return;
  try {
    score = deserialize(await f.text());
    analysis = null;
    $('t-result').hidden = true;
    changed({ structural: true });
  } catch (err) { toast('Could not open that file: ' + err.message); }
  $('open-file').value = '';
};
$('print').onclick = () => window.print();
$('wav').onclick = () => {
  const samples = Object.fromEntries(Object.entries(kit.sounds).map(([id, s]) => [id, s.samples]));
  const muted = new Set(INSTRUMENTS.filter((i) => player.muted.has(i.part)).map((i) => i.id));
  const audible = { ...score, beats: score.beats.map((b) => ({ ...b, notes: b.notes.filter((n) => !muted.has(n.inst)) })) };
  const x = renderAudio(audible, kit.sr, samples);
  download(new Blob([encodeWav(x, kit.sr)], { type: 'audio/wav' }), (score.title || 'drumline') + '.wav');
};
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- kit panel ----------
function renderKit() {
  const el = $('kit');
  const insts = activeInstruments(score.lineup);
  el.innerHTML = '';
  for (const inst of insts) {
    const s = kit.sounds[inst.id];
    const row = document.createElement('div');
    row.className = 'kit-row';
    row.innerHTML = `<span class="name">${inst.name.replace('Tenor – ', 'Tenor ')}<span class="src ${s.custom ? 'custom' : ''}">${s.custom ? '✓ ' + escapeHtml(s.label) : 'built-in sound'}</span></span>`;
    const btn = (label, title, fn, cls = '') => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = title;
      b.className = cls;
      b.onclick = fn;
      row.appendChild(b);
      return b;
    };
    btn('▶', 'Listen', () => player.preview(inst.id));
    const rec = btn('● Rec', 'Record one hit from the microphone (2 seconds)', async () => {
      rec.classList.add('recording');
      rec.textContent = 'Hit it!';
      try {
        const r = await recordMic(ctx, inst.id === 'cym' ? 2.5 : 1.6);
        await kit.setCustom(inst.id, r.samples, r.sampleRate, 'your recording');
        player.preview(inst.id);
      } catch (err) {
        toast(err.name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the browser, or use Upload.' : 'Recording failed: ' + err.message);
      }
      renderKit();
    }, 'rec');
    btn('Upload', 'Use a short audio file with one hit', () => {
      const input = $('kit-file');
      input.onchange = async () => {
        const f = input.files[0];
        input.value = '';
        if (!f) return;
        try {
          const r = await decodeToMono(ctx, await f.arrayBuffer());
          await kit.setCustom(inst.id, r.samples, r.sampleRate, f.name);
          player.preview(inst.id);
        } catch (err) { toast('Could not use that file: ' + err.message); }
        renderKit();
      };
      input.click();
    });
    if (s.custom) btn('↺', 'Go back to the built-in sound', async () => { await kit.reset(inst.id); renderKit(); });
    el.appendChild(row);
  }
  const n = kit.customCount(insts.map((i) => i.id));
  $('kit-status').textContent = n === insts.length ? 'All drums recorded.' : `${n} of ${insts.length} recorded.`;
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---------- transcription ----------
let audioFile = null;
function setAudioFile(f) {
  audioFile = f;
  $('drop-text').textContent = f.name;
  $('transcribe').disabled = false;
  const a = $('audio-preview');
  if (a.src) URL.revokeObjectURL(a.src);
  a.src = URL.createObjectURL(f);
  a.hidden = false;
}
$('audio-file').onchange = () => $('audio-file').files[0] && setAudioFile($('audio-file').files[0]);
const drop = $('drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f) setAudioFile(f);
};
$('t-sens').oninput = () => ($('t-sens-v').textContent = Number($('t-sens').value).toFixed(1));

function setProgress(stage, frac) {
  const p = $('progress');
  p.hidden = false;
  p.querySelector('div').style.width = Math.round(frac * 100) + '%';
  p.querySelector('span').textContent = stage + '…';
}

$('transcribe').onclick = async () => {
  if (!audioFile) return;
  const hasNotes = score.beats.some((b) => b.notes.length);
  if (hasNotes && !confirm('Replace the current score with the transcription? (Save first if you want to keep it.)')) return;
  $('transcribe').disabled = true;
  setProgress('Reading audio', 0.02);
  try {
    const { samples, sampleRate, duration } = await decodeToMono(ctx, await audioFile.arrayBuffer());
    if (duration > 600) throw new Error('Please use a recording shorter than 10 minutes.');
    const insts = activeInstruments(score.lineup);
    const kitData = kit.forAnalysis(insts.map((i) => i.id)).map((k) => ({ id: k.id, samples: resample(k.samples, kit.sr, sampleRate) }));
    const opts = {
      bpm: +$('t-bpm').value || 0,
      grid: $('t-grid').value,
      sensitivity: +$('t-sens').value,
      beatsPerMeasure: score.beatsPerMeasure,
    };
    const result = await runWorker({ audio: samples, sampleRate, kit: kitData, opts });
    analysis = result;
    analysisOpts = { grid: opts.grid, shift16: 0 };
    applyAnalysis(result);
    const recorded = kit.customCount(insts.map((i) => i.id));
    $('t-summary').textContent = `Found ${result.stats.notes} notes at about ${result.tempo} BPM. ${result.stats.uncertain} are marked uncertain.` +
      (recorded < insts.length ? ` Only ${recorded} of ${insts.length} drums are recorded in Your drums, so drum identification is approximate.` : '');
    $('t-result').hidden = false;
    $('progress').hidden = true;
    if (isPhone()) toast('Done. Open the Sheet tab to see it, or Edit to fix notes.', 5000);
  } catch (err) {
    console.error(err);
    $('progress').hidden = true;
    toast('Transcription failed: ' + err.message, 6000);
  }
  $('transcribe').disabled = false;
};

function applyAnalysis(q) {
  score.beats = q.beats.map((b) => ({ sub: b.sub, notes: b.notes }));
  score.tempo = q.tempo;
  padToMeasures(score);
  playFrom = 0;
  changed({ structural: true });
}
function requantize() {
  const q = quantize(analysis, analysisOpts);
  applyAnalysis(q);
}
$('n-early').onclick = () => { analysisOpts.shift16 -= 1; requantize(); };
$('n-late').onclick = () => { analysisOpts.shift16 += 1; requantize(); };
$('s-earlier').onclick = () => { shiftStart(score, 1); changed({ structural: true }); };
$('s-later').onclick = () => { shiftStart(score, -1); changed({ structural: true }); };
$('clear-unc').onclick = () => {
  score.beats.forEach((b) => b.notes.forEach((n) => delete n.uncertain));
  changed({ structural: true });
};

// Module addresses as the import map in index.html gives them (with their version stamp).
const moduleUrl = (p) => (import.meta.resolve ? import.meta.resolve(p) : new URL(p, import.meta.url).href);

function runWorker(msg) {
  return new Promise((resolve, reject) => {
    const w = new Worker(moduleUrl('./worker.js'), { type: 'module' });
    msg = { ...msg, analysisUrl: moduleUrl('./analysis.js') };
    w.onmessage = (e) => {
      if (e.data.type === 'progress') setProgress(e.data.stage, e.data.frac);
      else if (e.data.type === 'done') { w.terminate(); resolve(e.data.result); }
      else { w.terminate(); reject(new Error(e.data.message)); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'worker error')); };
    w.postMessage(msg);
  });
}

// ---------- start ----------
window.addEventListener('resize', () => { scheduleSheet(); editor.refit(); });
document.addEventListener('pointerdown', () => ctx.state === 'suspended' && ctx.resume(), { once: true });
renderAll();
kit.load().then(renderKit);
