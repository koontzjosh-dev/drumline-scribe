// Score playback with the Web Audio API (look-ahead scheduler).
import { INST_BY_ID } from './instruments.js';
import { NORMAL_GAIN, ACCENT_GAIN, beatStrokes } from './render.js';

export class Player {
  constructor(ctx, kit) {
    this.ctx = ctx;
    this.kit = kit;
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    this.master.connect(ctx.destination);
    this.muted = new Set(); // part ids
    this.playing = false;
    this.loop = false;
    this.onPosition = () => {};
    this.onStop = () => {};
  }

  play(score, fromBeat = 0, toBeat = score.beats.length) {
    this.stop();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.score = score;
    this.range = [fromBeat, toBeat];
    this.playing = true;
    this.beat = fromBeat;
    this.nextBeatTime = this.ctx.currentTime + 0.08;
    this.queue = []; // [time, beat] for the playhead
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
    const tick = () => {
      if (!this.playing) return;
      const now = this.ctx.currentTime;
      while (this.queue.length > 1 && this.queue[1][0] <= now) this.queue.shift();
      const q = this.queue[0];
      if (q && q[0] <= now) this.onPosition(q[1], Math.min(1, (now - q[0]) / q[2]));
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  schedule() {
    const ahead = this.ctx.currentTime + 0.15;
    while (this.playing && this.nextBeatTime < ahead) {
      if (this.beat >= this.range[1]) {
        if (this.loop) this.beat = this.range[0];
        else {
          const end = this.nextBeatTime;
          clearInterval(this.timer);
          setTimeout(() => { if (this.playing) this.stop(); }, Math.max(0, (end - this.ctx.currentTime) * 1000 + 300));
          return;
        }
      }
      const spb = 60 / this.score.tempo;
      const beat = this.score.beats[this.beat];
      for (const st of beatStrokes(beat, spb)) {
        if (this.muted.has(INST_BY_ID[st.inst].part)) continue;
        this.hit(st, this.nextBeatTime + st.offset);
      }
      this.queue.push([this.nextBeatTime, this.beat, spb]);
      this.nextBeatTime += spb;
      this.beat++;
    }
  }

  hit(note, when) {
    const sound = this.kit.sound(note.inst, note.tech);
    if (!sound) return;
    const src = this.ctx.createBufferSource();
    src.buffer = sound.buffer;
    const g = this.ctx.createGain();
    g.gain.value = note.gain ?? (note.accent ? ACCENT_GAIN : NORMAL_GAIN);
    if (note.choke) {
      g.gain.setValueAtTime(g.gain.value, when + 0.1);
      g.gain.linearRampToValueAtTime(0, when + 0.13);
    }
    src.connect(g).connect(this.master);
    src.start(when);
    if (note.choke) src.stop(when + 0.15);
  }

  preview(instId, accent = false, tech) {
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.hit({ inst: instId, accent, tech }, this.ctx.currentTime + 0.01);
  }

  stop() {
    const was = this.playing;
    this.playing = false;
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    if (was) this.onStop();
  }
}
