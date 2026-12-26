import {
  createEmptyControllerInput,
  type ControllerInput,
} from './IControllerInputProvider';

/**
 * PC mouse/touch virtual phone input provider sharing the exact same
 * `ControllerInput` contract and one-shot event buffer as real phones.
 */
export class VirtualPhoneInputProvider {
  private readonly latest: ControllerInput = createEmptyControllerInput('granted');
  private readonly output: ControllerInput = createEmptyControllerInput('granted');
  private pendingAction = false;
  private pendingPulse = 0;
  private lastActionMs = 0;
  private lastPumpMs = 0;
  private active = false;

  public setActive(on: boolean): void {
    this.active = on;
    if (!on) this.reset();
  }

  public isActive(): boolean {
    return this.active;
  }

  public setTilt(rollNorm: number, pitchNorm: number): void {
    const r = clamp(rollNorm, -1, 1);
    const p = clamp(pitchNorm, -1, 1);
    this.latest.rollNormalized = r;
    this.latest.pitchNormalized = p;
    this.latest.rollDeg = r * 32;
    this.latest.pitchDeg = p * 26;
    this.latest.rawRollDeg = this.latest.rollDeg;
    this.latest.rawPitchDeg = this.latest.pitchDeg;
    this.latest.hasGyroSignal = true;
  }

  public setCrouchHeld(held: boolean): void {
    this.latest.crouchHeld = held;
  }

  public setPumpHeld(held: boolean): void {
    this.latest.pumpHeld = held;
  }

  public triggerPumpPulse(strength = 0.92): void {
    if (strength > this.pendingPulse) this.pendingPulse = strength;
    this.latest.yawDeg = this.latest.yawDeg >= 0 ? -18 : 18;
    this.latest.rawYawDeg = this.latest.yawDeg;
    this.lastPumpMs = performance.now();
  }

  public triggerAction(): void {
    this.pendingAction = true;
    this.lastActionMs = performance.now();
  }

  public peekLatest(): Readonly<ControllerInput> {
    return this.latest;
  }

  public peekMeta(): { lastActionMs: number; lastPumpMs: number } {
    return { lastActionMs: this.lastActionMs, lastPumpMs: this.lastPumpMs };
  }

  public sample(): ControllerInput {
    this.output.rollDeg = this.latest.rollDeg;
    this.output.yawDeg = this.latest.yawDeg;
    this.output.pitchDeg = this.latest.pitchDeg;
    this.output.rawRollDeg = this.latest.rawRollDeg;
    this.output.rawPitchDeg = this.latest.rawPitchDeg;
    this.output.rawYawDeg = this.latest.rawYawDeg;
    this.output.rollNormalized = this.latest.rollNormalized;
    this.output.pitchNormalized = this.latest.pitchNormalized;
    this.output.crouchHeld = this.latest.crouchHeld;
    this.output.pumpHeld = this.latest.pumpHeld;
    this.output.actionTriggered = this.pendingAction;
    this.output.hasGyroSignal = this.latest.hasGyroSignal;
    this.output.permissionState = 'granted';
    this.output.cadence.pulse = this.pendingPulse;
    this.output.cadence.quality = this.pendingPulse > 0 ? 1 : 0;
    this.output.cadence.isWaggle = false;
    this.output.cadence.lastIntervalSec = 0.45;

    this.pendingAction = false;
    this.pendingPulse = 0;
    return this.output;
  }

  public reset(): void {
    this.latest.rollDeg = 0;
    this.latest.yawDeg = 0;
    this.latest.pitchDeg = 0;
    this.latest.rawRollDeg = 0;
    this.latest.rawPitchDeg = 0;
    this.latest.rawYawDeg = 0;
    this.latest.rollNormalized = 0;
    this.latest.pitchNormalized = 0;
    this.latest.crouchHeld = false;
    this.latest.pumpHeld = false;
    this.pendingAction = false;
    this.pendingPulse = 0;
    this.lastActionMs = 0;
    this.lastPumpMs = 0;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
