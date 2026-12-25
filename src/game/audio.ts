/**
 * Lightweight Web Audio synthesizer for ocean surf ambiance & tactile SFX.
 * Zero external audio assets needed — everything unlocks on first user gesture.
 */
export class SurfAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private surfFilter: BiquadFilterNode | null = null;
  private surfGain: GainNode | null = null;
  private rumbleFilter: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private lipFilter: BiquadFilterNode | null = null;
  private lipGain: GainNode | null = null;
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
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      // Continuous ocean surf bed using filtered looping pink-ish noise
      const bufferSize = this.ctx.sampleRate * 3;
      const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        output[i] = (b0 + b1 + b2 + white * 0.08) * 0.45;
      }

      const surfSrc = this.ctx.createBufferSource();
      surfSrc.buffer = noiseBuffer;
      surfSrc.loop = true;

      this.surfFilter = this.ctx.createBiquadFilter();
      this.surfFilter.type = 'lowpass';
      this.surfFilter.frequency.value = 520;
      this.surfFilter.Q.value = 0.7;

      this.surfGain = this.ctx.createGain();
      this.surfGain.gain.value = 0.24;

      surfSrc.connect(this.surfFilter);
      this.surfFilter.connect(this.surfGain);
      this.surfGain.connect(this.masterGain);
      surfSrc.start();

      // Deep ocean sub-rumble layer responding to wave height, surge & Big Swell
      const rumbleSrc = this.ctx.createBufferSource();
      rumbleSrc.buffer = noiseBuffer;
      rumbleSrc.loop = true;
      rumbleSrc.playbackRate.value = 0.42;

      this.rumbleFilter = this.ctx.createBiquadFilter();
      this.rumbleFilter.type = 'lowpass';
      this.rumbleFilter.frequency.value = 95;
      this.rumbleFilter.Q.value = 1.6;

      this.rumbleGain = this.ctx.createGain();
      this.rumbleGain.gain.value = 0.14;

      rumbleSrc.connect(this.rumbleFilter);
      this.rumbleFilter.connect(this.rumbleGain);
      this.rumbleGain.connect(this.masterGain);
      rumbleSrc.start();

      // Airy lip-crash / spray hiss layer responding to curling lip intensity
      const lipSrc = this.ctx.createBufferSource();
      lipSrc.buffer = noiseBuffer;
      lipSrc.loop = true;
      lipSrc.playbackRate.value = 1.32;

      this.lipFilter = this.ctx.createBiquadFilter();
      this.lipFilter.type = 'bandpass';
      this.lipFilter.frequency.value = 1150;
      this.lipFilter.Q.value = 0.65;

      this.lipGain = this.ctx.createGain();
      this.lipGain.gain.value = 0.05;

      lipSrc.connect(this.lipFilter);
      this.lipFilter.connect(this.lipGain);
      this.lipGain.connect(this.masterGain);
      lipSrc.start();

      this.unlocked = true;
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(mute ? 0 : 0.42, this.ctx.currentTime, 0.06);
    }
  }

  public updateAmbiance(
    inBarrel: boolean,
    speedRatio: number,
    paused: boolean,
    waveEnergy = 0,
    surgeFactor = 0,
    lipBreak = 0
  ): void {
    if (!this.ctx || !this.surfFilter || !this.surfGain) return;
    const now = this.ctx.currentTime;
    const clampedEnergy = Math.max(0, Math.min(1, waveEnergy));
    const clampedSurge = Math.max(0, Math.min(1, surgeFactor));
    const clampedLip = Math.max(0, Math.min(1, lipBreak));

    const targetFreq = paused
      ? 220
      : inBarrel
      ? 250 + clampedSurge * 80 + clampedEnergy * 60
      : 470 + speedRatio * 420 + clampedSurge * 140 + clampedLip * 160;
    const targetGain = paused
      ? 0.08
      : inBarrel
      ? 0.42 + clampedEnergy * 0.1
      : 0.2 + speedRatio * 0.12 + clampedEnergy * 0.08;
    this.surfFilter.frequency.setTargetAtTime(targetFreq, now, 0.14);
    this.surfGain.gain.setTargetAtTime(targetGain, now, 0.14);

    if (this.rumbleFilter && this.rumbleGain) {
      const rumbleFreq = paused ? 65 : 78 + clampedEnergy * 68 + clampedSurge * 36 + (inBarrel ? 28 : 0);
      const rumbleVol = paused ? 0.03 : 0.1 + clampedEnergy * 0.2 + clampedSurge * 0.1 + (inBarrel ? 0.14 : 0);
      this.rumbleFilter.frequency.setTargetAtTime(rumbleFreq, now, 0.18);
      this.rumbleGain.gain.setTargetAtTime(rumbleVol, now, 0.18);
    }

    if (this.lipFilter && this.lipGain) {
      const lipFreq = paused ? 700 : 950 + clampedLip * 1150 + speedRatio * 420;
      const lipVol = paused ? 0.01 : 0.03 + clampedLip * 0.14 + (inBarrel ? 0.08 : 0);
      this.lipFilter.frequency.setTargetAtTime(lipFreq, now, 0.12);
      this.lipGain.gain.setTargetAtTime(lipVol, now, 0.12);
    }
  }

  public playSwellWarning(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(68, now);
    osc.frequency.exponentialRampToValueAtTime(104, now + 0.9);
    osc.frequency.exponentialRampToValueAtTime(58, now + 1.65);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.45);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 1.7);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 1.75);
    this.splashBurst(0.65, 340, 0.2);
  }

  public playLipCrash(intensity = 0.7): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const clamped = Math.max(0.2, Math.min(1, intensity));
    this.splashBurst(0.28 + clamped * 0.18, 420 + clamped * 520, 0.1 + clamped * 0.12);
  }

  public playShell(combo: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const baseFreq = 587.33 * Math.pow(1.06, Math.min(combo, 10)); // D5 ascending
    this.tone(baseFreq, 'sine', 0.18, 0.22, now);
    this.tone(baseFreq * 1.5, 'triangle', 0.16, 0.14, now + 0.045);
  }

  public playRing(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this.tone(f, 'triangle', 0.24, 0.16, now + i * 0.045);
    });
  }

  public playJump(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.16);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  public playTrick(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    this.tone(440, 'triangle', 0.18, 0.14, now);
    this.tone(659.25, 'sine', 0.24, 0.16, now + 0.05);
  }

  public playLand(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    this.splashBurst(0.18, 950, 0.18);
  }

  public playBarrelClear(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99, 987.77, 1318.5].forEach((f, i) => {
      this.tone(f, 'sine', 0.34, 0.15, now + i * 0.055);
    });
  }

  public playWipeout(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    this.splashBurst(0.45, 520, 0.42);
    this.tone(180, 'sawtooth', 0.22, 0.12, this.ctx.currentTime);
  }

  private tone(freq: number, type: OscillatorType, dur: number, vol: number, start: number): void {
    if (!this.ctx || !this.masterGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(vol, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  private splashBurst(dur: number, cutoff: number, vol: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = cutoff;
    filter.Q.value = 0.8;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
