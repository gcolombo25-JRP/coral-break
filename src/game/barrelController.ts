import type { WaveSectionKind } from './waveMath';

export type BarrelSubPhase =
  | 'none'
  | 'forming'
  | 'open'
  | 'pinching'
  | 'reopening'
  | 'collapsing';

export type BarrelArchetype =
  | 'quick_cover'
  | 'classic_tube'
  | 'double_up'
  | 'heavy_clamp';

export type BarrelLengthClass = 'long' | 'short';

export type BarrelExitKind = 'clamp_spit' | 'open_out';

/** 8:2 barrel vs non-barrel probability on breaking transitions. */
export const BARREL_SPAWN_PROBABILITY = 0.8;

/** 6:4 long vs short barrel sustain probability. */
export const BARREL_LONG_PROBABILITY = 0.6;

/**
 * Selects the next wave section using the 8:2 barrel entry ratio
 * on breaking sections (`jacking` and `peeling`).
 */
export function pickNextWaveSection(
  current: WaveSectionKind,
  rng: () => number = Math.random
): WaveSectionKind {
  if (current === 'forming') return rng() < 0.75 ? 'jacking' : 'shoulder';
  if (current === 'shoulder') return 'jacking';
  if (current === 'jacking') {
    return rng() < BARREL_SPAWN_PROBABILITY ? 'barrel' : 'peeling';
  }
  if (current === 'peeling') {
    return rng() < BARREL_SPAWN_PROBABILITY
      ? 'barrel'
      : rng() < 0.5
      ? 'jacking'
      : 'shoulder';
  }
  if (current === 'closeout') {
    return rng() < 0.75 ? 'dissipating' : rng() < 0.5 ? 'peeling' : 'shoulder';
  }
  return 'forming';
}

export interface BarrelStepInput {
  dt: number;
  elapsedTime: number;
  inBarrel: boolean;
  surferSpeed: number;
  baseSpeed: number;
  crouching: boolean;
  waveSet: number;
  swellBoost: number;
}

export interface BarrelStepOutput {
  subPhase: BarrelSubPhase;
  archetype: BarrelArchetype;
  lengthClass: BarrelLengthClass;
  active: boolean;
  completed: boolean;
  nextSectionHint: 'shoulder' | 'peeling' | 'closeout';
  targetPeelZ: number;
  targetPeelWidth: number;
  targetEnergy: number;
  targetCollapse: number;
  targetLipWrap: number;
  peelLerp: number;
  barrelPhase: number;
  barrelPinch: number;
  barrelClose: number;
  barrelSpit: number;
  barrelCeilingRib: number;
  holdSeconds: number;
  spitTriggered: boolean;
  reopenTriggered: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * Manages the barrel lifecycle:
 * formation -> randomized sustain (6:4 long vs short, breathing + double-up reopen chains + mid-tube spit)
 * -> collapse (`clamp_spit` blowout or clean `open_out`).
 * Zero allocations during `step()`.
 */
export class BarrelController {
  private subPhase: BarrelSubPhase = 'none';
  private archetype: BarrelArchetype = 'classic_tube';
  private lengthClass: BarrelLengthClass = 'long';
  private exitKind: BarrelExitKind = 'clamp_spit';

  private phaseTimer = 0;
  private phaseDuration = 1;
  private holdSeconds = 0;
  private reopenCount = 0;
  private maxReopens = 0;
  private spitCooldown = 2.6;

  private peelZCursor = 10;
  private barrelPhase = 0;
  private barrelPinch = 0;
  private barrelClose = 0;
  private closeLevel = 0.5;
  private fullWrap = false;
  private barrelSpit = 0;
  private barrelCeilingRib = 0.7;

  private seedA = 0.7;
  private seedB = 1.9;
  private freqA = 0.95;
  private freqB = 0.58;
  private baseWidth = 12.6;
  private baseEnergy = 1.24;
  private ribEmphasis = 0.75;
  private nextSectionHint: 'shoulder' | 'peeling' | 'closeout' = 'peeling';

  public reset(): void {
    this.subPhase = 'none';
    this.archetype = 'classic_tube';
    this.lengthClass = 'long';
    this.exitKind = 'clamp_spit';
    this.phaseTimer = 0;
    this.phaseDuration = 1;
    this.holdSeconds = 0;
    this.reopenCount = 0;
    this.maxReopens = 0;
    this.spitCooldown = 2.6;
    this.peelZCursor = 10;
    this.barrelPhase = 0;
    this.barrelPinch = 0;
    this.barrelClose = 0;
    this.closeLevel = 0.5;
    this.fullWrap = false;
    this.barrelSpit = 0;
    this.barrelCeilingRib = 0.65;
    this.nextSectionHint = 'peeling';
  }

  public isActive(): boolean {
    return this.subPhase !== 'none';
  }

  public getSubPhase(): BarrelSubPhase {
    return this.subPhase;
  }

  public isFullWrap(): boolean {
    return this.fullWrap;
  }

  public getLengthClass(): BarrelLengthClass {
    return this.lengthClass;
  }

  public start(
    waveSet: number,
    swellBoost: number,
    initialPeelZ: number,
    rng: () => number = Math.random
  ): void {
    // Roll 6:4 long vs short sustain bucket first for clean bimodal duration separation
    const isLong = rng() < BARREL_LONG_PROBABILITY;
    this.lengthClass = isLong ? 'long' : 'short';
    const boost = clamp((waveSet - 1) * 0.04 + swellBoost * 0.12, 0, 0.22);

    if (!isLong) {
      if (rng() < Math.max(0.55, 0.66 - boost * 0.4)) {
        this.archetype = 'quick_cover';
        this.maxReopens = 0;
        this.exitKind = rng() < 0.72 ? 'open_out' : 'clamp_spit';
        this.baseWidth = 11.4 + rng() * 1.4;
        this.baseEnergy = 1.18 + rng() * 0.08;
        this.ribEmphasis = 0.6 + rng() * 0.18;
      } else {
        this.archetype = 'heavy_clamp';
        this.maxReopens = 0;
        this.exitKind = rng() < 0.88 ? 'clamp_spit' : 'open_out';
        this.baseWidth = 11.8 + rng() * 1.5;
        this.baseEnergy = 1.3 + rng() * 0.09;
        this.ribEmphasis = 0.9 + rng() * 0.1;
      }
      this.phaseDuration = 1.0 + rng() * 0.5;
    } else {
      if (rng() < Math.max(0.38, 0.52 - boost * 0.45)) {
        this.archetype = 'classic_tube';
        this.maxReopens = rng() < 0.45 ? 1 : 0;
        this.exitKind = rng() < 0.55 ? 'clamp_spit' : 'open_out';
        this.baseWidth = 12.6 + rng() * 1.6;
        this.baseEnergy = 1.24 + rng() * 0.08;
        this.ribEmphasis = 0.76 + rng() * 0.16;
      } else {
        this.archetype = 'double_up';
        this.maxReopens = rng() < 0.5 ? 2 : 1;
        this.exitKind = rng() < 0.7 ? 'clamp_spit' : 'open_out';
        this.baseWidth = 13.0 + rng() * 1.8;
        this.baseEnergy = 1.27 + rng() * 0.08;
        this.ribEmphasis = 0.85 + rng() * 0.15;
      }
      this.phaseDuration = 1.2 + rng() * 0.65;
    }

    // Wrap style: ~half of barrels curl all the way over and land on the water (closed tube)
    const fullWrapChance =
      this.archetype === 'heavy_clamp' ? 0.7 : this.archetype === 'double_up' ? 0.55 : 0.45;
    this.fullWrap = rng() < fullWrapChance;
    this.closeLevel = this.fullWrap ? 0.86 + rng() * 0.14 : 0.16 + rng() * 0.3;
    this.barrelClose = 0;

    this.nextSectionHint =
      this.exitKind === 'clamp_spit'
        ? 'closeout'
        : rng() < 0.45
        ? 'shoulder'
        : 'peeling';

    this.subPhase = 'forming';
    this.phaseTimer = this.phaseDuration;
    this.holdSeconds = 0;
    this.reopenCount = 0;
    this.spitCooldown = 2.4 + rng() * 2.1;
    this.peelZCursor = clamp(initialPeelZ, 4, 18);
    this.barrelPhase = 0.25;
    this.barrelPinch = 0.05;
    this.barrelSpit = 0;
    this.barrelCeilingRib = this.ribEmphasis * 0.65;

    this.seedA = rng() * Math.PI * 2;
    this.seedB = rng() * Math.PI * 2;
    this.freqA = 0.75 + rng() * 0.55;
    this.freqB = 0.38 + rng() * 0.38;
  }

  private rollOpenDuration(rng: () => number): number {
    if (this.lengthClass === 'short') {
      if (this.archetype === 'quick_cover') return 1.8 + rng() * 1.4;
      return 2.3 + rng() * 1.3;
    }
    if (this.archetype === 'classic_tube') return 5.4 + rng() * 2.8;
    return 5.2 + rng() * 1.8;
  }

  private getReopenChance(inBarrel: boolean, speedAboveBase: boolean): number {
    let base =
      this.archetype === 'double_up'
        ? 0.78
        : this.archetype === 'classic_tube'
        ? 0.45
        : 0;
    if (inBarrel && speedAboveBase && base > 0) {
      base += 0.12;
    }
    return clamp(base, 0, 0.88);
  }

  public step(
    input: BarrelStepInput,
    out: BarrelStepOutput,
    rng: () => number = Math.random
  ): BarrelStepOutput {
    const dt = Math.max(0, input.dt);
    const t = input.elapsedTime;
    const swell = clamp(input.swellBoost, 0, 1);

    out.completed = false;
    out.spitTriggered = false;
    out.reopenTriggered = false;

    this.barrelSpit = Math.max(0, this.barrelSpit - dt * 1.65);

    if (this.subPhase === 'none') {
      this.barrelPhase = Math.max(0, this.barrelPhase - dt * 1.4);
      this.barrelPinch = Math.max(0, this.barrelPinch - dt * 1.8);
      this.barrelCeilingRib = lerp(this.barrelCeilingRib, 0.65, dt * 1.2);
      out.subPhase = 'none';
      out.archetype = this.archetype;
      out.lengthClass = this.lengthClass;
      out.active = false;
      out.nextSectionHint = this.nextSectionHint;
      out.targetPeelZ = 9.0;
      out.targetPeelWidth = 12.2;
      out.targetEnergy = 1.05;
      out.targetCollapse = 0.65;
      out.targetLipWrap = 0.6;
      out.peelLerp = 1.1;
      out.barrelPhase = this.barrelPhase;
      this.barrelClose = Math.max(0, this.barrelClose - dt * 1.6);
      out.barrelPinch = this.barrelPinch;
      out.barrelClose = this.barrelClose;
      out.barrelSpit = this.barrelSpit;
      out.barrelCeilingRib = this.barrelCeilingRib;
      out.holdSeconds = this.holdSeconds;
      return out;
    }

    const breathA = Math.sin(t * this.freqA + this.seedA);
    const breathB = Math.cos(t * this.freqB + this.seedB);
    const progress = clamp(1 - this.phaseTimer / Math.max(0.01, this.phaseDuration), 0, 1);

    let targetPeelZ = 4.0;
    let targetPeelWidth = this.baseWidth;
    let targetEnergy = this.baseEnergy + swell * 0.12;
    let targetCollapse = 0.72;
    let targetLipWrap = 1.12;
    let peelLerp = 1.45;
    let targetClose = 0;

    if (this.subPhase === 'forming') {
      this.phaseTimer -= dt;
      targetPeelZ = lerp(13.0, 4.6 + breathA * 0.7, progress);
      targetPeelWidth = lerp(13.6, this.baseWidth, progress);
      targetEnergy = lerp(1.16, this.baseEnergy, progress) + swell * 0.12;
      targetCollapse = lerp(0.38, 0.7, progress);
      targetLipWrap = lerp(0.55, 1.12, progress);
      peelLerp = 1.5;
      targetClose = this.closeLevel * (0.25 + 0.6 * progress);

      this.barrelPhase = lerp(0.25, 0.88, progress);
      this.barrelPinch = 0.05;
      this.barrelCeilingRib = lerp(0.65, this.ribEmphasis * 0.9, progress);
      this.peelZCursor = lerp(this.peelZCursor, targetPeelZ, Math.min(1, dt * 1.5));

      if (this.phaseTimer <= 0) {
        this.subPhase = 'open';
        this.phaseDuration = this.rollOpenDuration(rng);
        this.phaseTimer = this.phaseDuration;
      }
    } else if (this.subPhase === 'open') {
      this.holdSeconds += dt;
      const skilledTuck =
        input.inBarrel && (input.crouching || input.surferSpeed >= input.baseSpeed + 2.0);
      this.phaseTimer -= dt * (skilledTuck ? 0.86 : 1.0);

      targetPeelZ = clamp(4.0 + breathA * 1.85 + breathB * 0.85, 1.5, 6.8);
      targetPeelWidth = clamp(this.baseWidth + breathB * 1.6 + breathA * 0.7, 11.0, 15.6);
      targetEnergy = this.baseEnergy + breathA * 0.05 + swell * 0.14;
      targetCollapse = clamp(0.72 + breathA * 0.08, 0.62, 0.84);
      targetLipWrap = clamp(1.08 + breathA * 0.09 + breathB * 0.04, 0.94, 1.2);
      peelLerp = 1.35;
      targetClose = this.closeLevel + breathA * 0.05;

      this.barrelPhase = lerp(this.barrelPhase, 0.94 + breathA * 0.06, Math.min(1, dt * 3.0));
      this.barrelPinch = clamp(0.14 + (breathA * 0.5 + 0.5) * 0.12, 0.04, 0.28);
      this.barrelCeilingRib = lerp(this.barrelCeilingRib, this.ribEmphasis, Math.min(1, dt * 2.5));
      this.peelZCursor = lerp(this.peelZCursor, targetPeelZ, Math.min(1, dt * peelLerp));

      // Random mid-tube pressurized spit after barrel settles
      if (this.holdSeconds > 1.8) {
        this.spitCooldown -= dt;
        if (this.spitCooldown <= 0) {
          this.spitCooldown = 2.4 + rng() * 2.1;
          this.barrelSpit = 1.0;
          out.spitTriggered = true;
        }
      }

      if (this.phaseTimer <= 0) {
        if (this.archetype === 'quick_cover' && this.exitKind === 'open_out') {
          this.subPhase = 'collapsing';
          this.phaseDuration = 1.25 + rng() * 0.55;
          this.phaseTimer = this.phaseDuration;
        } else {
          this.subPhase = 'pinching';
          this.phaseDuration = 0.85 + rng() * 0.6;
          this.phaseTimer = this.phaseDuration;
        }
      }
    } else if (this.subPhase === 'pinching') {
      this.phaseTimer -= dt;
      this.barrelPinch = lerp(0.26, 0.78, progress);
      this.barrelPhase = lerp(0.92, 0.74, progress);
      this.barrelCeilingRib = clamp(this.ribEmphasis + 0.12 * progress, 0.6, 1.0);

      targetPeelZ = clamp(2.8 - progress * 1.1 + breathA * 0.45, 0.9, 4.4);
      targetPeelWidth = lerp(11.3, 9.8, progress);
      targetEnergy = this.baseEnergy + 0.05;
      targetCollapse = lerp(0.76, 0.88, progress);
      targetLipWrap = 1.22;
      peelLerp = 1.8;
      targetClose = this.fullWrap
        ? lerp(this.closeLevel, 1.0, progress)
        : this.closeLevel + 0.3 * progress;
      this.peelZCursor = lerp(this.peelZCursor, targetPeelZ, Math.min(1, dt * peelLerp));

      if (this.phaseTimer <= 0) {
        const canReopen = this.reopenCount < this.maxReopens;
        const speedAboveBase = input.surferSpeed >= input.baseSpeed;
        const reopenChance = this.getReopenChance(input.inBarrel, speedAboveBase);
        if (canReopen && rng() < reopenChance) {
          this.reopenCount += 1;
          this.subPhase = 'reopening';
          this.phaseDuration = 2.3 + rng() * 1.7;
          this.phaseTimer = this.phaseDuration;
          out.reopenTriggered = true;
        } else {
          this.subPhase = 'collapsing';
          this.phaseDuration = 1.3 + rng() * 0.8;
          this.phaseTimer = this.phaseDuration;
          if (this.exitKind === 'clamp_spit') {
            this.barrelSpit = 1.0;
            out.spitTriggered = true;
          }
        }
      }
    } else if (this.subPhase === 'reopening') {
      this.holdSeconds += dt;
      this.phaseTimer -= dt;
      this.barrelPinch = lerp(this.barrelPinch, 0.05, Math.min(1, dt * 4.5));
      this.barrelPhase = 1.0;
      this.barrelCeilingRib = clamp(this.ribEmphasis + 0.08, 0.7, 1.0);

      targetPeelZ = clamp(5.2 + breathA * 1.4, 2.8, 7.2);
      targetPeelWidth = clamp(14.8 + breathB * 1.2, 13.6, 16.2);
      targetEnergy = 1.32 + swell * 0.12;
      targetCollapse = 0.62;
      targetLipWrap = 1.16;
      peelLerp = 1.5;
      targetClose = this.closeLevel * 0.55;
      this.peelZCursor = lerp(this.peelZCursor, targetPeelZ, Math.min(1, dt * peelLerp));

      if (this.phaseTimer <= 0) {
        if (this.reopenCount < this.maxReopens) {
          this.subPhase = 'pinching';
          this.phaseDuration = 0.85 + rng() * 0.55;
          this.phaseTimer = this.phaseDuration;
        } else {
          this.subPhase = 'collapsing';
          this.phaseDuration = 1.3 + rng() * 0.75;
          this.phaseTimer = this.phaseDuration;
          if (this.exitKind === 'clamp_spit') {
            this.barrelSpit = 1.0;
            out.spitTriggered = true;
          }
        }
      }
    } else {
      // collapsing
      this.phaseTimer -= dt;
      if (this.exitKind === 'clamp_spit') {
        this.barrelPinch = lerp(0.78, 0.98, progress);
        this.barrelPhase = lerp(0.74, 0.15, progress);
        const speedAdv = clamp(
          (input.surferSpeed - input.baseSpeed * 0.98) / Math.max(4.0, input.baseSpeed * 0.35),
          -0.45,
          0.62
        );
        const collapseSweep = 4.8 * (1 - speedAdv * 0.58);
        this.peelZCursor = Math.max(-14.0, this.peelZCursor - dt * collapseSweep);
        targetPeelZ = this.peelZCursor;
        targetPeelWidth = lerp(10.2, 9.4, progress);
        targetEnergy = lerp(1.24, 1.12, progress);
        targetCollapse = lerp(0.86, 1.0, progress);
        targetLipWrap = lerp(1.18, 0.86, progress);
        peelLerp = 0;
        targetClose = 1.0;
        this.nextSectionHint = 'closeout';
      } else {
        this.barrelPinch = lerp(this.barrelPinch, 0.0, Math.min(1, dt * 3.0));
        this.barrelPhase = lerp(0.74, 0.0, progress);
        targetPeelZ = lerp(this.peelZCursor, 13.5, progress);
        targetPeelWidth = lerp(12.2, 13.8, progress);
        targetEnergy = lerp(1.16, 0.92, progress);
        targetCollapse = lerp(0.62, 0.42, progress);
        targetLipWrap = lerp(1.05, 0.32, progress);
        peelLerp = 1.25;
        targetClose = lerp(this.closeLevel, 0, progress);
        this.peelZCursor = lerp(this.peelZCursor, targetPeelZ, Math.min(1, dt * peelLerp));
      }

      if (this.phaseTimer <= 0) {
        this.subPhase = 'none';
        out.completed = true;
      }
    }

    out.subPhase = this.subPhase;
    out.archetype = this.archetype;
    out.lengthClass = this.lengthClass;
    out.active = this.subPhase !== 'none';
    out.nextSectionHint = this.nextSectionHint;
    out.targetPeelZ = targetPeelZ;
    out.targetPeelWidth = targetPeelWidth;
    out.targetEnergy = targetEnergy;
    out.targetCollapse = targetCollapse;
    out.targetLipWrap = targetLipWrap;
    out.peelLerp = peelLerp;
    out.barrelPhase = this.barrelPhase;
    this.barrelClose = lerp(this.barrelClose, clamp(targetClose, 0, 1), Math.min(1, dt * 2.4));
    out.barrelPinch = this.barrelPinch;
    out.barrelClose = this.barrelClose;
    out.barrelSpit = this.barrelSpit;
    out.barrelCeilingRib = this.barrelCeilingRib;
    out.holdSeconds = this.holdSeconds;
    return out;
  }
}
