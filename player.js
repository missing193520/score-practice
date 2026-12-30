// Reads notes from MusicXML and plays them with the browser's own synthesiser.
// Times are in quarter-note beats, so changing the speed never changes the pitch.

export function readScore(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("bad score");
  const step = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const num = (el, sel, or) => { const x = el.querySelector(sel); return x ? Number(x.textContent) : or; };
  const notes = [], bars = [];
  let div = 1, beatsPerBar = 4, beatType = 4, start = 0;
  const bpm = Number(doc.querySelector("sound[tempo]")?.getAttribute("tempo")) || 80;
  for (const m of doc.querySelector("part").children) {
    if (m.tagName !== "measure") continue;
    let at = 0, longest = 0, last = 0;
    for (const el of m.children) {
      if (el.tagName === "attributes") {
        div = num(el, "divisions", div);
        beatsPerBar = num(el, "time > beats", beatsPerBar);
        beatType = num(el, "time > beat-type", beatType);
      } else if (el.tagName === "backup") at -= num(el, "duration", 0) / div;
      else if (el.tagName === "forward") at += num(el, "duration", 0) / div;
      else if (el.tagName === "note") {
        const len = num(el, "duration", 0) / div;
        const inChord = !!el.querySelector(":scope > chord");
        const when = inChord ? last : at;
        const p = el.querySelector(":scope > pitch");
        if (p && len > 0) {
          const midi = 12 * (num(p, "octave", 4) + 1) + step[p.querySelector("step").textContent] + num(p, "alter", 0);
          const ties = [...el.querySelectorAll(":scope > tie")].map(t => t.getAttribute("type"));
          const held = ties.includes("stop") &&
            notes.findLast(n => n.midi === midi && Math.abs(n.beat + n.len - (start + when)) < 0.01);
          if (held) held.len += len;
          else notes.push({ beat: start + when, len, midi });
        }
        if (!inChord) { last = at; at += len; }
      }
      longest = Math.max(longest, at);
    }
    bars.push({ start, len: longest || beatsPerBar * 4 / beatType, pulse: 4 / beatType, count: beatsPerBar });
    start += bars.at(-1).len;
  }
  notes.sort((a, b) => a.beat - b.beat);
  return { notes, bars, bpm, end: start };
}

export class Player {
  constructor(onStop) {
    this.onStop = onStop;
    this.speed = 1; this.click = false; this.countIn = true; this.loop = null;
    this.score = null; this.playing = false; this.rest = 0;
  }

  setScore(score) { this.pause(); this.score = score; this.rest = Math.min(this.rest, score.end); }

  get rate() { return this.score.bpm * this.speed / 60; } // beats per second

  // `marks` maps audio time to beats; a loop or a speed change adds a mark.
  beatAt(time) {
    let m = this.marks[0];
    for (const x of this.marks) if (x.time <= time) m = x;
    return m.beat + Math.max(0, time - m.time) * m.rate;
  }

  get beat() { return this.playing ? this.beatAt(this.ctx.currentTime) : this.rest; }
  get counting() { return this.playing && this.ctx.currentTime < this.marks[0].time; }

  async play(countIn = this.countIn) {
    if (this.playing || !this.score) return;
    if (navigator.audioSession) navigator.audioSession.type = "playback"; // heard even with the iPad on silent
    this.ctx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state !== "running") await this.ctx.resume();
    if (this.playing) return;
    this.out = this.ctx.createGain();
    this.out.gain.value = 0.8;
    this.out.connect(this.ctx.destination);
    let from = this.rest;
    if (from >= this.score.end - 0.01) from = 0;
    if (this.loop && (from < this.loop.from - 0.01 || from >= this.loop.to - 0.01)) from = this.loop.from;
    let begin = this.ctx.currentTime + 0.12;
    if (countIn) {
      const bar = this.score.bars.findLast(b => b.start <= from + 0.001) ?? this.score.bars[0];
      const gap = bar.pulse / this.rate;
      for (let i = 0; i < bar.count; i++) this.tick(begin + i * gap, i === 0);
      begin += bar.count * gap;
    }
    this.marks = [{ time: begin, beat: from, rate: this.rate }];
    this.done = from;
    this.counted = countIn;
    this.playing = true;
    this.timer = setInterval(() => this.fill(), 40);
    this.fill();
  }

  pause() {
    if (!this.playing) return;
    this.rest = Math.min(this.beat, this.score.end);
    this.silence();
  }

  silence() {
    clearInterval(this.timer);
    this.playing = false;
    const out = this.out;
    out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.015);
    setTimeout(() => out.disconnect(), 150);
    this.onStop?.();
  }

  seek(beat) {
    const go = this.playing;
    if (go) this.silence();
    this.rest = Math.max(0, Math.min(beat, this.score.end));
    if (go) this.play(false);
  }

  // Restart from the current spot so notes already queued at the old speed are dropped.
  change(fn) {
    const go = this.playing, again = this.counting && this.counted, was = this.beat;
    if (go) this.silence();
    fn();
    if (go) { this.rest = was; this.play(again); }
  }

  // Queue everything due in the next moment.
  fill() {
    const ahead = this.ctx.currentTime + 0.25;
    for (let guard = 0; guard < 50; guard++) {
      const m = this.marks.at(-1);
      const stop = this.loop && this.done < this.loop.to ? this.loop.to : this.score.end;
      const reach = Math.min(stop, m.beat + (ahead - m.time) * m.rate);
      const when = b => m.time + (b - m.beat) / m.rate;
      if (reach > this.done) {
        for (const n of this.score.notes)
          if (n.beat >= this.done - 1e-6 && n.beat < reach - 1e-6)
            this.sound(n.midi, when(n.beat), Math.min(n.len, stop - n.beat) / m.rate);
        if (this.click)
          for (const b of this.score.bars) {
            if (b.start >= reach || b.start + b.len <= this.done) continue;
            for (let i = 0; i * b.pulse < b.len - 1e-6; i++) {
              const x = b.start + i * b.pulse;
              if (x >= this.done - 1e-6 && x < reach - 1e-6) this.tick(when(x), i === 0);
            }
          }
        this.done = reach;
      }
      if (this.done < stop - 1e-6) return;
      if (this.loop && stop === this.loop.to) {
        this.marks.push({ time: when(stop), beat: this.loop.from, rate: m.rate });
        if (this.marks.length > 4) this.marks.shift();
        this.done = this.loop.from;
        continue;
      }
      if (this.ctx.currentTime >= when(stop)) { this.rest = 0; this.silence(); }
      return;
    }
  }

  tick(time, strong) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = strong ? 1760 : 1175;
    g.gain.setValueAtTime(strong ? 0.35 : 0.2, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    o.connect(g).connect(this.out);
    o.start(time); o.stop(time + 0.06);
  }

  sound(midi, time, len) {
    const c = this.ctx, f = 440 * 2 ** ((midi - 69) / 12);
    const g = c.createGain(), low = c.createBiquadFilter();
    low.type = "lowpass"; low.frequency.value = Math.min(9000, f * 5);
    const end = time + Math.max(0.06, len * 0.96), attack = Math.min(0.035, len / 3);
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(0.22, time + attack);
    g.gain.setTargetAtTime(0.16, time + attack, 0.2);
    g.gain.setTargetAtTime(0, end - 0.02, 0.025);
    for (const [type, level] of [["sawtooth", 0.35], ["triangle", 0.65]]) {
      const o = c.createOscillator(), v = c.createGain();
      o.type = type; o.frequency.value = f; v.gain.value = level;
      o.connect(v).connect(low);
      o.start(time); o.stop(end + 0.15);
    }
    low.connect(g).connect(this.out);
  }
}
