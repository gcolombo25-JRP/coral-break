/**
 * Rich procedural Web Audio synthesizer for realistic stereo ocean surf ambiance
 * and tactile coastal scoring / penalty SFX. Zero external audio assets needed.
 */
export class SurfAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;

  // Pre-baked reusable stereo noise buffers (zero GC per splash!)
  private pinkBuffer: AudioBuffer | null = null;
  private whiteBuffer: AudioBuffer | null = null;

  // 4-layer living ocean ambiance
  private surfFilter: BiquadFilterNode | null = null;
  private surfGain: GainNode | null = null;
  private surfPan: StereoPannerNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private lipFilter: BiquadFilterNode | null = null;
  private lipGain: GainNode | null = null;
  private fizzFilter: BiquadFilterNode | null = null;
  private fizzGain: GainNode | null = null;
  private swellLfoGain: GainNode | null = null;

  private muted = false;
  private unlocked = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();

      // Master bus with gentle limiter so big swells + crashes + chimes never clip
      this.limiter = this.ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -10;
      this.limiter.knee.value = 18;
      this.limiter.ratio.value = 6;
      this.limiter.attack.value = 0.006;
      this.limiter.release.value = 0.14;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.46;

      this.limiter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      // Build stereo pink-ish ocean body noise buffer (4s looping, smooth crossfade at wrap)
      const sr = this.ctx.sampleRate;
      const pinkLen = sr * 4;
      this.pinkBuffer = this.ctx.createBuffer(2, pinkLen, sr);
      for (let ch = 0; ch < 2; ch++) {
        const out = this.pinkBuffer.getChannelData(ch);
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        let b3 = 0;
        for (let i = 0; i < pinkLen; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.95 * b2 + white * 0.048;
          b3 = 0.85 * b3 + white * 0.075;
          out[i] = (b0 + b1 + b2 + b3 + white * 0.05) * 0.44;
        }
        // Subtle 40ms tail crossfade to eliminate loop click
        const fadeLen = Math.min(Math.floor(sr * 0.04), Math.floor(pinkLen / 4));
        for (let i = 0; i < fadeLen; i++) {
          const t = i / fadeLen;
          out[pinkLen - fadeLen + i] = out[pinkLen - fadeLen + i] * (1 - t) + out[i] * t;
        }
      }

      // Reusable crisp stereo spray/foam noise buffer (2.5s)
      const whiteLen = Math.floor(sr * 2.5);
      this.whiteBuffer = this.ctx.createBuffer(2, whiteLen, sr);
      for (let ch = 0; ch < 2; ch++) {
        const out = this.whiteBuffer.getChannelData(ch);
        let prev = 0;
        for (let i = 0; i < whiteLen; i++) {
          const w = Math.random() * 2 - 1;
          out[i] = w * 0.7 + prev * 0.3;
          prev = w;
        }
      }

      // Slow ocean swell breathing LFO (0.14 Hz)
      const lfo = this.ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 0.14;
      this.swellLfoGain = this.ctx.createGain();
      this.swellLfoGain.gain.value = 110;
      lfo.connect(this.swellLfoGain);
      lfo.start();

      // Layer 1: Rolling mid-body surf roar (with subtle stereo spread + LFO breathing)
      const surfSrc = this.ctx.createBufferSource();
      surfSrc.buffer = this.pinkBuffer;
      surfSrc.loop = true;

      this.surfFilter = this.ctx.createBiquadFilter();
      this.surfFilter.type = 'lowpass';
      this.surfFilter.frequency.value = 500;
      this.surfFilter.Q.value = 0.75;
      this.swellLfoGain.connect(this.surfFilter.frequency);

      this.surfPan = this.ctx.createStereoPanner();
      this.surfPan.pan.value = 0.08;

      this.surfGain = this.ctx.createGain();
      this.surfGain.gain.value = 0.22;

      surfSrc.connect(this.surfFilter);
      this.surfFilter.connect(this.surfPan);
      this.surfPan.connect(this.surfGain);
      this.surfGain.connect(this.limiter);
      surfSrc.start();

      // Layer 2: Deep reef-break sub-rumble
      const rumbleSrc = this.ctx.createBufferSource();
      rumbleSrc.buffer = this.pinkBuffer;
      rumbleSrc.loop = true;
      rumbleSrc.playbackRate.value = 0.42;

      this.rumbleFilter = this.ctx.createBiquadFilter();
      this.rumbleFilter.type = 'lowpass';
      this.rumbleFilter.frequency.value = 92;
      this.rumbleFilter.Q.value = 1.75;

      this.rumbleGain = this.ctx.createGain();
      this.rumbleGain.gain.value = 0.12;

      rumbleSrc.connect(this.rumbleFilter);
      this.rumbleFilter.connect(this.rumbleGain);
      this.rumbleGain.connect(this.limiter);
      rumbleSrc.start();

      // Layer 3: Churning lip-crash & whitewater spray hiss (slightly right-panned toward the breaking wall)
      const lipSrc = this.ctx.createBufferSource();
      lipSrc.buffer = this.pinkBuffer;
      lipSrc.loop = true;
      lipSrc.playbackRate.value = 1.38;

      this.lipFilter = this.ctx.createBiquadFilter();
      this.lipFilter.type = 'bandpass';
      this.lipFilter.frequency.value = 1150;
      this.lipFilter.Q.value = 0.6;

      const lipPan = this.ctx.createStereoPanner();
      lipPan.pan.value = 0.28;

      this.lipGain = this.ctx.createGain();
      this.lipGain.gain.value = 0.05;

      lipSrc.connect(this.lipFilter);
      this.lipFilter.connect(lipPan);
      lipPan.connect(this.lipGain);
      this.lipGain.connect(this.limiter);
      lipSrc.start();

      // Layer 4: Delicate high-frequency seafoam fizz / rail carve shimmer
      const fizzSrc = this.ctx.createBufferSource();
      fizzSrc.buffer = this.whiteBuffer;
      fizzSrc.loop = true;

      this.fizzFilter = this.ctx.createBiquadFilter();
      this.fizzFilter.type = 'highpass';
      this.fizzFilter.frequency.value = 3100;
      this.fizzFilter.Q.value = 0.7;

      this.fizzGain = this.ctx.createGain();
      this.fizzGain.gain.value = 0.015;

      fizzSrc.connect(this.fizzFilter);
      this.fizzFilter.connect(this.fizzGain);
      this.fizzGain.connect(this.limiter);
      fizzSrc.start();

      this.unlocked = true;
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(mute ? 0 : 0.46, this.ctx.currentTime, 0.06);
    }
  }

  public updateAmbiance(
    inBarrel: boolean,
    speedRatio: number,
    paused: boolean,
    waveEnergy = 0,
    surgeFactor = 0,
    lipBreak = 0,
    waveFade = 0,
    catchPressure = 0,
    barrelPinch = 0
  ): void {
    if (!this.ctx || !this.surfFilter || !this.surfGain) return;
    const now = this.ctx.currentTime;
    const e = clamp01(waveEnergy);
    const s = clamp01(surgeFactor);
    const l = clamp01(lipBreak);
    const fade = clamp01(waveFade);
    const pressure = clamp01(catchPressure);
    const pinch = clamp01(barrelPinch);
    const energyMul = 1 - fade * 0.62;

    // Barrel creates an unmistakable enclosed cathedral resonance!
    const targetFreq = paused
      ? 200
      : inBarrel
      ? 290 + s * 80 + e * 65 + pressure * 110 - pinch * 45
      : (450 + speedRatio * 460 + s * 150 + l * 180 + pressure * 240) * (1 - fade * 0.35);
    const targetQ = paused ? 0.6 : inBarrel ? 2.4 + pinch * 1.15 : 0.75 + pressure * 0.65;
    const targetGain = paused
      ? 0.06
      : (inBarrel ? 0.42 + e * 0.12 + pinch * 0.06 : 0.19 + speedRatio * 0.11 + e * 0.09 + pressure * 0.16) *
        energyMul;
    this.surfFilter.frequency.setTargetAtTime(targetFreq, now, 0.14);
    this.surfFilter.Q.setTargetAtTime(targetQ, now, 0.16);
    this.surfGain.gain.setTargetAtTime(targetGain, now, 0.14);

    if (this.swellLfoGain) {
      this.swellLfoGain.gain.setTargetAtTime(paused ? 20 : 90 + e * 85 + s * 55, now, 0.25);
    }

    if (this.surfPan) {
      this.surfPan.pan.setTargetAtTime(inBarrel ? 0.22 : 0.08 + pressure * 0.16, now, 0.2);
    }

    if (this.rumbleFilter && this.rumbleGain) {
      const rumbleFreq = paused
        ? 60
        : (72 + e * 68 + s * 42 + pressure * 60 + (inBarrel ? 26 : 0) + pinch * 18) *
          (1 - fade * 0.25);
      const rumbleVol = paused
        ? 0.025
        : (0.1 + e * 0.2 + s * 0.11 + pressure * 0.22 + (inBarrel ? 0.15 + pinch * 0.08 : 0)) *
          energyMul;
      this.rumbleFilter.frequency.setTargetAtTime(rumbleFreq, now, 0.16);
      this.rumbleGain.gain.setTargetAtTime(rumbleVol, now, 0.16);
    }

    if (this.lipFilter && this.lipGain) {
      const lipFreq = paused ? 680 : 920 + l * 1250 + speedRatio * 460 + pressure * 520;
      const lipVol = paused
        ? 0.008
        : (0.028 + l * 0.16 + pressure * 0.14 + (inBarrel ? 0.08 + pinch * 0.05 : 0)) * energyMul;
      this.lipFilter.frequency.setTargetAtTime(lipFreq, now, 0.12);
      this.lipGain.gain.setTargetAtTime(lipVol, now, 0.12);
    }

    if (this.fizzFilter && this.fizzGain) {
      const fizzFreq = paused ? 2400 : 2800 + speedRatio * 1400 + l * 900;
      const fizzVol = paused
        ? 0.004
        : (0.012 + speedRatio * 0.042 + l * 0.036 + pressure * 0.04) * energyMul;
      this.fizzFilter.frequency.setTargetAtTime(fizzFreq, now, 0.1);
      this.fizzGain.gain.setTargetAtTime(fizzVol, now, 0.1);
    }
  }

  public playSwellWarning(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Deep rising reef groan
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(58, now);
    osc.frequency.exponentialRampToValueAtTime(98, now + 0.85);
    osc.frequency.exponentialRampToValueAtTime(50, now + 1.85);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.5);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.9);
    osc.connect(gain);
    gain.connect(this.limiter);
    osc.start(now);
    osc.stop(now + 1.95);
    this.noiseSweep(0.9, 260, 720, 0.16, 'lowpass', 0.18, 0.12);
    this.noiseSweep(1.2, 1600, 520, 0.1, 'bandpass', 0.35, 0.3);
  }

  public playLipCrash(intensity = 0.7): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const c = Math.max(0.2, Math.min(1, intensity));
    const now = this.ctx.currentTime;
    // Hydraulic low sub-thump
    this.pitchDrop(86 + c * 28, 30, 0.34 + c * 0.24, 'sine', 0.18 + c * 0.18, now);
    // Mid water slap + roar
    this.noiseSweep(0.32 + c * 0.26, 1200 + c * 500, 220, 0.16 + c * 0.14, 'lowpass', 0.22, 0);
    // Delayed foaming hiss decay
    this.noiseSweep(0.55 + c * 0.35, 3200, 900, 0.08 + c * 0.08, 'highpass', 0.26, 0.06);
  }

  public playWaveOvertakeWarning(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Tense looming swell roar behind the surfer
    this.pitchDrop(118, 52, 0.52, 'triangle', 0.16, now);
    this.noiseSweep(0.55, 320, 1450, 0.18, 'bandpass', 0.08, 0);
  }

  public playWaveFade(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    // Soft descending water sigh when a smaller wave flattens beneath a stalled surfer
    this.noiseSweep(0.65, 920, 210, 0.11, 'lowpass', 0.0, 0);
  }

  public playBarrelSpit(intensity = 0.85): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const c = Math.max(0.25, Math.min(1.0, intensity));
    const now = this.ctx.currentTime;
    // Short pressurized hydraulic air-thump
    this.pitchDrop(110, 42, 0.24, 'sine', 0.16 * c, now);
    // Expanding bandpass whoosh blowing out the tube mouth
    this.noiseSweep(0.42, 480, 2300, 0.22 * c, 'bandpass', 0.1, 0);
    // Bright trailing mist spray hiss
    this.noiseSweep(0.55, 3600, 1400, 0.12 * c, 'highpass', 0.15, 0.05);
  }

  public playShell(combo: number): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Bright tropical major pentatonic scale (D5 -> E5 -> F#5 -> A5 -> B5 -> D6 -> E6 -> F#6)
    const scale = [587.33, 659.25, 739.99, 880.0, 987.77, 1174.66, 1318.51, 1479.98];
    const base = scale[Math.min(Math.max(0, combo - 1), scale.length - 1)];
    // Marimba/kalimba pearl body + shimmering octave overtone + subtle droplet pluck
    this.tone(base, 'triangle', 0.2, 0.2, now);
    this.tone(base * 2.0, 'sine', 0.16, 0.1, now + 0.012);
    this.tone(base * 3.0, 'sine', 0.11, 0.045, now + 0.025);
    this.pitchDrop(base * 0.65, base * 1.15, 0.06, 'sine', 0.06, now);
  }

  public playRing(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Sunlit harp-like major 9th chord arpeggio + sparkling splash shimmer
    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98];
    notes.forEach((f, i) => {
      this.tone(f, i % 2 === 0 ? 'triangle' : 'sine', 0.3, 0.14 - i * 0.012, now + i * 0.042);
    });
    this.noiseSweep(0.26, 2600, 5200, 0.065, 'highpass', 0.15, 0.02);
  }

  public playSetUp(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    const fanfare = [392.0, 523.25, 659.25, 783.99, 1046.5];
    fanfare.forEach((f, i) => {
      this.tone(f, 'triangle', 0.36, 0.15, now + i * 0.075);
      this.tone(f * 2, 'sine', 0.22, 0.05, now + i * 0.075 + 0.015);
    });
    this.noiseSweep(0.45, 900, 2800, 0.11, 'bandpass', 0.2, 0.08);
  }

  public playJump(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Crisp board pop off the water + airy upward whoosh
    this.pitchDrop(165, 410, 0.16, 'sine', 0.12, now);
    this.noiseSweep(0.18, 700, 2600, 0.11, 'bandpass', 0.0, 0);
  }

  public playTrick(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    this.noiseSweep(0.16, 1200, 3200, 0.08, 'bandpass', 0.0, 0);
    this.tone(493.88, 'triangle', 0.16, 0.13, now);
    this.tone(739.99, 'sine', 0.24, 0.16, now + 0.05);
  }

  public playCutbackSnap(isUpward: boolean): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Pressurized carving rail-slice water spray + crisp tail bite
    if (isUpward) {
      this.noiseSweep(0.28, 620, 2900, 0.16, 'bandpass', 0.14, 0);
      this.pitchDrop(110, 260, 0.18, 'sine', 0.11, now);
    } else {
      this.noiseSweep(0.32, 2600, 860, 0.18, 'bandpass', -0.14, 0);
      this.pitchDrop(240, 95, 0.2, 'triangle', 0.1, now);
    }
  }

  public playLand(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Tight board slap on water + crisp spray tail
    this.pitchDrop(165, 62, 0.12, 'sine', 0.18, now);
    this.noiseSweep(0.24, 1500, 480, 0.19, 'bandpass', 0.0, 0);
    this.noiseSweep(0.32, 3400, 1200, 0.075, 'highpass', 0.0, 0.03);
  }

  public playBarrelClear(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    const chord = [523.25, 659.25, 783.99, 987.77, 1318.51];
    chord.forEach((f, i) => {
      this.tone(f, 'triangle', 0.42, 0.15, now + i * 0.052);
      this.tone(f * 1.5, 'sine', 0.26, 0.045, now + i * 0.052 + 0.02);
    });
    // Exit spit burst rushing out of the tube!
    this.noiseSweep(0.42, 600, 3200, 0.16, 'bandpass', 0.25, 0);
    this.noiseSweep(0.48, 2800, 950, 0.11, 'highpass', 0.1, 0.08);
  }

  public playWipeout(): void {
    if (!this.ctx || !this.limiter || this.muted) return;
    const now = this.ctx.currentTime;
    // Visceral underwater plunge + sub boom + churning foam + descending penalty cue + bubble pops
    this.pitchDrop(142, 34, 0.42, 'sine', 0.3, now);
    this.pitchDrop(210, 88, 0.28, 'sawtooth', 0.085, now);
    this.tone(246.94, 'triangle', 0.2, 0.1, now + 0.04); // B3 -> F3 dissonant penalty drop
    this.tone(174.61, 'triangle', 0.32, 0.12, now + 0.15);

    this.noiseSweep(0.55, 2100, 190, 0.34, 'lowpass', 0.0, 0);
    this.noiseSweep(0.68, 2600, 620, 0.14, 'bandpass', -0.2, 0.06);

    // Rising underwater bubble pops
    for (let i = 0; i < 4; i++) {
      const t = now + 0.09 + i * 0.065;
      const startF = 240 + Math.random() * 140;
      this.pitchDrop(startF, startF * 2.1, 0.065, 'sine', 0.07, t);
    }
  }

  private tone(freq: number, type: OscillatorType, dur: number, vol: number, start: number): void {
    if (!this.ctx || !this.limiter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(vol, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(this.limiter);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private pitchDrop(
    f0: number,
    f1: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    start: number
  ): void {
    if (!this.ctx || !this.limiter) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, f0), start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(vol, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(this.limiter);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private noiseSweep(
    dur: number,
    startFreq: number,
    endFreq: number,
    vol: number,
    filterType: BiquadFilterType,
    pan: number,
    delay: number
  ): void {
    if (!this.ctx || !this.limiter || !this.whiteBuffer) return;
    const start = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuffer;
    const offset = Math.random() * Math.max(0.1, this.whiteBuffer.duration - dur);

    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(Math.max(60, startFreq), start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, endFreq), start + dur);
    filter.Q.value = filterType === 'bandpass' ? 0.95 : 0.7;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(vol, start + Math.min(0.04, dur * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.limiter);
    src.start(start, offset, dur + 0.02);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
