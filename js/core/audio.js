// Every sound is synthesised with WebAudio — no audio files needed.

export class Audio {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.last = {};
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.7;
    this.master.connect(this.ctx.destination);
    // shared noise buffer
    const len = this.ctx.sampleRate * 2;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // crowd ambience
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 700;
    f.Q.value = 0.6;
    this.crowdGain = this.ctx.createGain();
    this.crowdGain.gain.value = 0.05;
    src.connect(f).connect(this.crowdGain).connect(this.master);
    src.start();
    this.crowdFilter = f;
  }

  setMuted(m) {
    this.enabled = !m;
    if (this.master) this.master.gain.value = m ? 0 : 0.7;
  }

  setCrowd(excitement) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.crowdGain.gain.setTargetAtTime(0.045 + excitement * 0.22, t, 0.3);
    this.crowdFilter.frequency.setTargetAtTime(600 + excitement * 900, t, 0.3);
  }

  noiseBurst({ dur = 0.08, freq = 2000, q = 1, type = 'bandpass', gain = 0.5, attack = 0.002, delay = 0 }) {
    const c = this.ctx;
    const t = c.currentTime + delay;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  tone({ freq = 440, dur = 0.3, type = 'sine', gain = 0.3, attack = 0.005, delay = 0, slide = 0 }) {
    const c = this.ctx;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
    return o;
  }

  play(name, opts) {
    opts = opts || {};
    if (!this.ctx || !this.enabled) return;
    // rate-limit repeated sounds
    const now = performance.now();
    const minGap = { boards: 60, stick: 50, hit: 80, pad: 60, spray: 120, glass: 80 }[name] || 0;
    if (minGap && this.last[name] && now - this.last[name] < minGap) return;
    this.last[name] = now;
    const p = Math.min(1, (opts.power || 5) / 20);
    switch (name) {
      case 'shot':
        this.noiseBurst({ dur: 0.07, freq: 2600, q: 2, gain: 0.5 });
        this.tone({ freq: 180, dur: 0.06, type: 'triangle', gain: 0.3 });
        break;
      case 'slap':
        this.noiseBurst({ dur: 0.12, freq: 1800, q: 0.8, gain: 0.9 });
        this.tone({ freq: 120, dur: 0.1, type: 'square', gain: 0.25, slide: 0.5 });
        break;
      case 'pass':
        this.noiseBurst({ dur: 0.05, freq: 3000, q: 3, gain: 0.3 });
        break;
      case 'stick':
        this.noiseBurst({ dur: 0.04, freq: opts.soft ? 1800 : 2600, q: 4, gain: opts.soft ? 0.12 : 0.3 });
        break;
      case 'boards':
        this.noiseBurst({ dur: 0.18, freq: 180, q: 0.7, type: 'lowpass', gain: 0.25 + p * 0.6 });
        this.tone({ freq: 70, dur: 0.15, type: 'sine', gain: 0.2 + p * 0.3 });
        break;
      case 'glass':
        this.noiseBurst({ dur: 0.25, freq: 900, q: 1.5, gain: 0.35 + p * 0.3 });
        break;
      case 'post':
        this.tone({ freq: 1870, dur: 0.6, gain: 0.35 });
        this.tone({ freq: 2810, dur: 0.45, gain: 0.2 });
        this.tone({ freq: 4120, dur: 0.25, gain: 0.08 });
        break;
      case 'netBack':
        // soft swish of the mesh catching the puck
        this.noiseBurst({ dur: 0.22, freq: 1400, q: 0.6, gain: 0.12 + p * 0.25 });
        this.noiseBurst({ dur: 0.12, freq: 260, q: 0.8, type: 'lowpass', gain: 0.1 + p * 0.2 });
        break;
      case 'pad':
        this.noiseBurst({ dur: 0.1, freq: 600, q: 1, gain: 0.5 });
        break;
      case 'glove':
        this.noiseBurst({ dur: 0.08, freq: 900, q: 1, gain: 0.6 });
        this.tone({ freq: 140, dur: 0.08, gain: 0.3 });
        break;
      case 'hit':
        this.noiseBurst({ dur: 0.22, freq: 160, q: 0.5, type: 'lowpass', gain: 0.4 + p * 0.6 });
        this.tone({ freq: 60, dur: 0.2, gain: 0.4 });
        break;
      case 'whoosh':
        this.noiseBurst({ dur: 0.25, freq: 1200, q: 0.6, gain: 0.12, attack: 0.08 });
        break;
      case 'spray':
        this.noiseBurst({ dur: 0.3, freq: 5000, q: 0.5, type: 'highpass', gain: 0.18, attack: 0.02 });
        break;
      case 'drop':
        this.noiseBurst({ dur: 0.05, freq: 1500, q: 2, gain: 0.25 });
        break;
      case 'whistle': {
        const dur = opts.short ? 0.25 : 0.55;
        const o = this.tone({ freq: 2850, dur, type: 'sine', gain: 0.22, attack: 0.02 });
        const lfo = this.ctx.createOscillator();
        lfo.frequency.value = 38;
        const lg = this.ctx.createGain();
        lg.gain.value = 120;
        lfo.connect(lg).connect(o.frequency);
        lfo.start();
        lfo.stop(this.ctx.currentTime + dur + 0.05);
        this.tone({ freq: 3000, dur, type: 'sine', gain: 0.1, attack: 0.02 });
        break;
      }
      case 'ref':
        this.tone({ freq: 2850, dur: 0.15, gain: 0.12 });
        break;
      case 'horn':
        for (const f of [174, 220, 261]) this.tone({ freq: f, dur: 2.4, type: 'sawtooth', gain: 0.09, attack: 0.05 });
        break;
      case 'goal':
        this.noiseBurst({ dur: 3.5, freq: 900, q: 0.4, gain: opts.home ? 0.7 : 0.3, attack: 0.25 });
        break;
      case 'click':
        this.tone({ freq: 880, dur: 0.05, type: 'square', gain: 0.06 });
        break;
      default:
        break;
    }
  }
}
