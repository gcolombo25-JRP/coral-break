export type QualityTier = 0 | 1 | 2 | 3;

export interface QualitySettings {
  tier: QualityTier;
  maxBirds: number;
  foamPrimaryCount: number;
  foamChaseCount: number;
  particleRateScale: number;
  detailScale: number;
  effectsEnabled: boolean;
  targetDpr: number;
  allowLipDiscard: boolean;
}

export interface QualityStats {
  fpsEma: number;
  fps1Low: number;
  frameMs: number;
  tier: QualityTier;
}

interface TierSpec {
  maxBirds: number;
  foamPrimaryCount: number;
  foamChaseCount: number;
  particleRateScale: number;
  detailScale: number;
  effectsEnabled: boolean;
  dprCap: number;
}

const TIER_SPECS: readonly TierSpec[] = [
  {
    maxBirds: 6,
    foamPrimaryCount: 46,
    foamChaseCount: 14,
    particleRateScale: 0.5,
    detailScale: 0.5,
    effectsEnabled: false,
    dprCap: 0.85,
  },
  {
    maxBirds: 9,
    foamPrimaryCount: 70,
    foamChaseCount: 20,
    particleRateScale: 0.68,
    detailScale: 0.68,
    effectsEnabled: true,
    dprCap: 1.0,
  },
  {
    maxBirds: 12,
    foamPrimaryCount: 94,
    foamChaseCount: 28,
    particleRateScale: 0.85,
    detailScale: 0.85,
    effectsEnabled: true,
    dprCap: 1.25,
  },
  {
    maxBirds: 16,
    foamPrimaryCount: 116,
    foamChaseCount: 36,
    particleRateScale: 1.0,
    detailScale: 1.0,
    effectsEnabled: true,
    dprCap: 1.5,
  },
];

const FRAME_BUFFER_SIZE = 120;
const WARMUP_FRAMES = 90;
const EMA_ALPHA = 0.1;
const DOWNGRADE_MS = 0.02;
const DOWNGRADE_HOLD_SEC = 1.5;
const UPGRADE_MS = 0.014;
const UPGRADE_HOLD_SEC = 8.0;

function detectLowSpecDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
  return coarse && cores <= 4;
}

function readDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1;
  return Math.max(0.75, window.devicePixelRatio || 1);
}

/**
 * Zero-hitch adaptive quality controller.
 * - Shader variant (`allowLipDiscard`) is locked ONCE at construction to prevent recompilation stalls.
 * - Mid-play adjustments ONLY touch uniforms and instance counts (no `renderer.setSize`).
 * - DPR changes are queued in `pendingDpr` and applied exclusively at safe phase boundaries.
 */
export class QualityController {
  public readonly settings: QualitySettings;
  private tier: QualityTier;
  private readonly deviceDpr: number;
  private readonly allowLipDiscard: boolean;

  private emaDt = 1 / 60;
  private slowTimer = 0;
  private fastTimer = 0;
  private warmupFrames = 0;
  private warmupEvaluated = false;
  private pendingDpr: number | null = null;
  private lockedByDebug = false;

  // Fixed ring buffer & scratch array for zero-allocation 1% low calculation
  private readonly frameSamples = new Float32Array(FRAME_BUFFER_SIZE);
  private readonly sortScratch = new Float32Array(FRAME_BUFFER_SIZE);
  private sampleCursor = 0;
  private sampleCount = 0;

  constructor(opts?: { isLowSpec?: boolean; deviceDpr?: number; initialTier?: QualityTier }) {
    const lowSpec = opts?.isLowSpec ?? detectLowSpecDevice();
    this.deviceDpr = Math.max(0.75, opts?.deviceDpr ?? readDevicePixelRatio());
    this.allowLipDiscard = !lowSpec;
    this.tier = opts?.initialTier ?? (lowSpec ? 2 : 3);
    this.settings = this.buildSettings(this.tier);
  }

  private buildSettings(tier: QualityTier): QualitySettings {
    const spec = TIER_SPECS[tier];
    const targetDpr = tier === 0 ? spec.dprCap : Math.min(this.deviceDpr, spec.dprCap);
    return {
      tier,
      maxBirds: spec.maxBirds,
      foamPrimaryCount: spec.foamPrimaryCount,
      foamChaseCount: spec.foamChaseCount,
      particleRateScale: spec.particleRateScale,
      detailScale: spec.detailScale,
      effectsEnabled: spec.effectsEnabled,
      targetDpr,
      allowLipDiscard: this.allowLipDiscard,
    };
  }

  private applyTier(nextTier: QualityTier): void {
    this.tier = nextTier;
    const spec = TIER_SPECS[nextTier];
    const nextDpr = nextTier === 0 ? spec.dprCap : Math.min(this.deviceDpr, spec.dprCap);
    this.settings.tier = nextTier;
    this.settings.maxBirds = spec.maxBirds;
    this.settings.foamPrimaryCount = spec.foamPrimaryCount;
    this.settings.foamChaseCount = spec.foamChaseCount;
    this.settings.particleRateScale = spec.particleRateScale;
    this.settings.detailScale = spec.detailScale;
    this.settings.effectsEnabled = spec.effectsEnabled;
    if (Math.abs(nextDpr - this.settings.targetDpr) > 0.02) {
      this.pendingDpr = nextDpr;
    }
    this.settings.targetDpr = nextDpr;
    this.slowTimer = 0;
    this.fastTimer = 0;
  }

  /**
   * Records a rendered frame delta in seconds.
   * Returns `true` when quality tier changed and uniform/count knobs should update.
   */
  public recordFrame(rawDt: number, isPlaying: boolean): boolean {
    if (rawDt <= 0 || rawDt >= 0.25) return false;

    if (this.sampleCount === 0) {
      this.emaDt = rawDt;
    } else {
      this.emaDt = this.emaDt + (rawDt - this.emaDt) * EMA_ALPHA;
    }

    this.frameSamples[this.sampleCursor] = rawDt;
    this.sampleCursor = (this.sampleCursor + 1) % FRAME_BUFFER_SIZE;
    if (this.sampleCount < FRAME_BUFFER_SIZE) {
      this.sampleCount += 1;
    }

    if (this.lockedByDebug) return false;

    // One-shot startup evaluation during title screen warmup
    if (!this.warmupEvaluated && !isPlaying) {
      this.warmupFrames += 1;
      if (this.warmupFrames >= WARMUP_FRAMES) {
        this.warmupEvaluated = true;
        if (this.emaDt > 0.026 && this.tier > 0) {
          this.applyTier((this.tier - 1) as QualityTier);
          return true;
        }
      }
      return false;
    }

    if (!isPlaying) return false;

    if (this.emaDt > DOWNGRADE_MS) {
      this.slowTimer += rawDt;
      this.fastTimer = 0;
      if (this.slowTimer >= DOWNGRADE_HOLD_SEC && this.tier > 0) {
        this.applyTier((this.tier - 1) as QualityTier);
        return true;
      }
    } else if (this.emaDt < UPGRADE_MS) {
      this.fastTimer += rawDt;
      this.slowTimer = Math.max(0, this.slowTimer - rawDt * 0.5);
      if (this.fastTimer >= UPGRADE_HOLD_SEC && this.tier < 3) {
        this.applyTier((this.tier + 1) as QualityTier);
        return true;
      }
    } else {
      this.slowTimer = Math.max(0, this.slowTimer - rawDt * 0.5);
      this.fastTimer = Math.max(0, this.fastTimer - rawDt * 0.5);
    }

    return false;
  }

  /**
   * Returns a deferred DPR target if one is queued and clears the queue.
   * Call ONLY at safe moments (warmup end, startGame, waveSet up, wipeout, pause, gameover).
   */
  public consumePendingDpr(): number | null {
    const dpr = this.pendingDpr;
    this.pendingDpr = null;
    return dpr;
  }

  public isWarmupComplete(): boolean {
    return this.warmupEvaluated;
  }

  public forceTier(tier: QualityTier, lock = true): void {
    this.lockedByDebug = lock;
    this.applyTier(tier);
  }

  public getStats(out: QualityStats): void {
    out.tier = this.tier;
    out.frameMs = this.emaDt * 1000;
    out.fpsEma = this.emaDt > 1e-4 ? Math.min(240, 1 / this.emaDt) : 60;

    if (this.sampleCount === 0) {
      out.fps1Low = out.fpsEma;
      return;
    }

    for (let i = 0; i < this.sampleCount; i++) {
      this.sortScratch[i] = this.frameSamples[i];
    }
    const view = this.sortScratch.subarray(0, this.sampleCount);
    view.sort();
    // 99th percentile frame time -> 1% low FPS
    const p99Index = Math.min(this.sampleCount - 1, Math.floor(this.sampleCount * 0.99));
    const slowDt = view[p99Index];
    out.fps1Low = slowDt > 1e-4 ? Math.min(240, 1 / slowDt) : out.fpsEma;
  }
}
