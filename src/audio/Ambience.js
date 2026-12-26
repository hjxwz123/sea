// Procedural soundscape (no audio files): rolling surf built from filtered noise with wave-like
// envelopes, wash/fizz on the shore, and gusty wind. Loudness follows the distance to the shoreline.
export class Ambience {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.coast = 0;
    this.height = 0;
  }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const len = ctx.sampleRate * 4;
    const makeNoise = (type) => {
      const b = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const d = b.getChannelData(ch);
        let last = 0, b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          if (type === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
          else { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.12; }
        }
      }
      const src = ctx.createBufferSource();
      src.buffer = b; src.loop = true;
      src.start(0, Math.random() * 3);
      return src;
    };
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // deep surf
    const surf = makeNoise('brown');
    this.surfFilter = ctx.createBiquadFilter();
    this.surfFilter.type = 'lowpass';
    this.surfFilter.frequency.value = 500;
    this.surfGain = ctx.createGain();
    this.surfGain.gain.value = 0;
    surf.connect(this.surfFilter).connect(this.surfGain).connect(this.master);
    // fizz / wash
    const wash = makeNoise('pink');
    this.washFilter = ctx.createBiquadFilter();
    this.washFilter.type = 'bandpass';
    this.washFilter.frequency.value = 2400;
    this.washFilter.Q.value = 0.6;
    this.washGain = ctx.createGain();
    this.washGain.gain.value = 0;
    wash.connect(this.washFilter).connect(this.washGain).connect(this.master);
    // wind
    const wind = makeNoise('pink');
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 600;
    this.windFilter.Q.value = 0.9;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.05;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    this.t = 0;
    this.master.gain.setTargetAtTime(this.enabled ? 0.8 : 0, ctx.currentTime, 1.5);
    { const nb = makeNoise('pink'); nb.stop(); this._noiseBuf = nb.buffer; }
    this._buildEngine();
  }

  // --- seaplane engine: a lumpy radial (sawtooth + sub-harmonic through a waveshaper and a low-pass),
  // propeller wash, wind and water rush. Muffled inside the cockpit.
  _buildEngine() {
    const ctx = this.ctx;
    this.vbus = ctx.createGain();
    this.vbus.gain.value = 0;
    this.vfilter = ctx.createBiquadFilter();
    this.vfilter.type = 'lowpass';
    this.vfilter.frequency.value = 18000;
    this.vbus.connect(this.vfilter).connect(this.master);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const sub = ctx.createOscillator();
    sub.type = 'square';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    const oscGain = ctx.createGain(); oscGain.gain.value = 0.35;
    const subGain = ctx.createGain(); subGain.gain.value = 0.25;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 600; lp.Q.value = 2.5;
    const trem = ctx.createGain(); trem.gain.value = 0.8;
    const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 9;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.25;
    lfo.connect(lfoGain).connect(trem.gain);
    osc.connect(oscGain).connect(shaper);
    sub.connect(subGain).connect(shaper);
    shaper.connect(lp).connect(trem);
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    trem.connect(this.engGain).connect(this.vbus);
    const mkNoise = (type, f, q) => {
      const src = ctx.createBufferSource(); src.buffer = this._noiseBuf; src.loop = true; src.start(0, Math.random() * 3);
      const bp = ctx.createBiquadFilter(); bp.type = type; bp.frequency.value = f; bp.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(bp).connect(g).connect(this.vbus);
      return { bp, g };
    };
    this.propN = mkNoise('bandpass', 140, 1.2);
    this.windN = mkNoise('bandpass', 900, 0.7);
    this.waterN = mkNoise('bandpass', 1100, 0.8);
    osc.start(); sub.start(); lfo.start();
    this.engOsc = osc; this.engSub = sub; this.engLp = lp; this.engLfo = lfo;
  }

  // v: { active, rpm 0..1, airspeed m/s, waterSpeed m/s, inside }
  setVehicle(v) {
    if (!this.ctx || !this.vbus) return;
    const t = this.ctx.currentTime;
    const on = v.active ? 1 : 0;
    this.vbus.gain.setTargetAtTime(on * (v.inside ? 0.9 : 0.75), t, 0.25);
    this.vfilter.frequency.setTargetAtTime(v.inside ? 900 : 16000, t, 0.2);
    const running = v.rpm > 0.01;
    const rev = 9 + v.rpm * 31; // revolutions per second
    const f0 = rev * 4.5;       // nine cylinders: firing frequency
    this.engOsc.frequency.setTargetAtTime(Math.max(f0, 20), t, 0.08);
    this.engSub.frequency.setTargetAtTime(Math.max(f0 * 0.5, 10), t, 0.08);
    this.engLfo.frequency.setTargetAtTime(rev * 0.5, t, 0.1);
    this.engLp.frequency.setTargetAtTime(220 + v.rpm * 1600, t, 0.1);
    this.engGain.gain.setTargetAtTime(running ? 0.16 + 0.22 * v.rpm : 0, t, 0.15);
    this.propN.bp.frequency.setTargetAtTime(rev * 3 * 1.5, t, 0.1);
    this.propN.g.gain.setTargetAtTime(running ? 0.05 + 0.25 * v.rpm * v.rpm : 0, t, 0.15);
    const air = Math.min(1, v.airspeed / 75);
    this.windN.bp.frequency.setTargetAtTime(500 + air * 1400, t, 0.3);
    this.windN.g.gain.setTargetAtTime(air * air * 0.35, t, 0.3);
    const water = Math.min(1, v.waterSpeed / 20);
    this.waterN.g.gain.setTargetAtTime(water * 0.3, t, 0.15);
  }

  // short filtered noise burst
  _burst(freq, q, dur, gain, type = 'bandpass', delay = 0) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const src = ctx.createBufferSource(); src.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 3, dur + 0.05);
  }

  footstep(surface) {
    const r = 0.85 + Math.random() * 0.3;
    if (surface === 'water') { this._burst(700 * r, 0.8, 0.28, 0.16); this._burst(2200 * r, 1.5, 0.12, 0.05, 'bandpass', 0.03); }
    else if (surface === 'wood') { this._burst(220 * r, 2.0, 0.12, 0.28, 'lowpass'); this._burst(1400 * r, 3, 0.05, 0.06); }
    else if (surface === 'rock') { this._burst(2600 * r, 2.5, 0.06, 0.07); this._burst(500 * r, 1, 0.08, 0.06); }
    else if (surface === 'grass') { this._burst(3200 * r, 0.8, 0.14, 0.035); }
    else { this._burst(1600 * r, 0.7, 0.16, 0.06); } // sand
  }

  splash(strength = 1) {
    this._burst(500, 0.6, 0.6 + strength * 0.5, 0.25 * Math.min(2, strength), 'lowpass');
    this._burst(1800, 0.9, 0.5 + strength * 0.4, 0.12 * Math.min(2, strength), 'bandpass', 0.04);
  }

  crash() {
    this._burst(180, 0.5, 1.6, 0.6, 'lowpass');
    this._burst(1200, 0.6, 1.2, 0.3, 'bandpass', 0.05);
  }

  chime() {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = ctx.currentTime;
    [523.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = ctx.createGain();
      const t0 = t + i * 0.11;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.07, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0004, t0 + 1.6);
      o.connect(g).connect(this.master);
      o.start(t0); o.stop(t0 + 1.7);
    });
  }

  click() { this._burst(3000, 2, 0.03, 0.04); }

  setEnabled(on) {
    this.enabled = on;
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0.8 : 0, this.ctx.currentTime, 0.4);
  }

  update(dt, coastProximity, heightAboveSea, waveTime) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // wave cycle ~7-9 s with irregular strength
    const cyc = waveTime / 7.8;
    const ph = cyc - Math.floor(cyc);
    const strength = 0.65 + 0.35 * Math.sin(Math.floor(cyc) * 12.9898) ** 2;
    const crash = Math.exp(-((ph - 0.12) ** 2) / 0.006) * strength;
    const draw = Math.exp(-((ph - 0.45) ** 2) / 0.03) * strength;
    const near = coastProximity * Math.max(0, 1 - Math.max(0, heightAboveSea - 2) / 60);
    const base = 0.25 + 0.75 * near;
    this.surfGain.gain.setTargetAtTime((0.18 + 0.55 * crash + 0.15 * draw) * base, t, 0.15);
    this.surfFilter.frequency.setTargetAtTime(380 + 900 * crash * near, t, 0.2);
    this.washGain.gain.setTargetAtTime((0.04 + 0.22 * draw + 0.12 * crash) * near * near, t, 0.2);
    const gust = 0.5 + 0.5 * Math.sin(t * 0.13) * Math.sin(t * 0.31 + 1.0);
    this.windGain.gain.setTargetAtTime(0.03 + 0.07 * gust + Math.min(0.1, heightAboveSea / 600), t, 0.6);
    this.windFilter.frequency.setTargetAtTime(420 + 500 * gust, t, 0.6);
  }
}
