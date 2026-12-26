import {
  DEFAULT_CALIBRATION,
  createEmptyControllerInput,
  type ControllerCalibration,
  type ControllerInput,
  type GyroPermissionState,
} from './IControllerInputProvider';
import { SensorMathProcessor } from './SensorMathProcessor';

type OrientationConstructor = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

/**
 * Mobile DeviceOrientation collector applying 3 real-device stability rules:
 * 1) iOS Safari permission request triggered strictly inside a user gesture.
 * 2) Prefer relative `deviceorientation` over `deviceorientationabsolute` (no compass drift).
 * 3) Lock `screen.orientation.angle` at zero calibration to prevent sudden L/R flips.
 */
export class LocalGyroInputProvider {
  private readonly math = new SensorMathProcessor();
  private permissionState: GyroPermissionState = 'unknown';
  private hasRelativeSignal = false;
  private hasSignal = false;
  private latestAlpha = 0;
  private latestBeta = 0;
  private latestGamma = 0;
  private lockedScreenAngle = 0;
  private listening = false;

  private readonly _result: ControllerInput = createEmptyControllerInput('unknown');

  public getPermissionState(): GyroPermissionState {
    return this.permissionState;
  }

  public hasGyroSignal(): boolean {
    return this.hasSignal;
  }

  public async requestPermissionAndStart(): Promise<GyroPermissionState> {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.permissionState = 'unsupported';
      return this.permissionState;
    }

    const DOE = window.DeviceOrientationEvent as OrientationConstructor;
    if (typeof DOE.requestPermission === 'function') {
      try {
        const res = await DOE.requestPermission();
        this.permissionState = res === 'granted' ? 'granted' : 'denied';
      } catch {
        this.permissionState = 'denied';
      }
    } else {
      this.permissionState = 'granted';
    }

    if (this.permissionState === 'granted') {
      this.startListening();
      this.calibrateZero();
    }
    return this.permissionState;
  }

  public startListening(): void {
    if (this.listening || typeof window === 'undefined') return;
    window.addEventListener('deviceorientation', this.onRelativeOrientation);
    window.addEventListener('deviceorientationabsolute', this.onAbsoluteOrientation as EventListener);
    this.listening = true;
    this.lockedScreenAngle = this.readScreenAngle();
  }

  public stopListening(): void {
    if (!this.listening || typeof window === 'undefined') return;
    window.removeEventListener('deviceorientation', this.onRelativeOrientation);
    window.removeEventListener('deviceorientationabsolute', this.onAbsoluteOrientation as EventListener);
    this.listening = false;
  }

  public calibrateZero(): void {
    this.lockedScreenAngle = this.readScreenAngle();
    this.math.calibrateZero();
  }

  public beginMultiSampleCalibration(): void {
    this.lockedScreenAngle = this.readScreenAngle();
    this.math.beginMultiSampleCalibration();
  }

  public finishMultiSampleCalibration(): boolean {
    return this.math.finishMultiSampleCalibration();
  }

  public cancelMultiSampleCalibration(): void {
    this.math.cancelMultiSampleCalibration();
  }

  public sample(nowSec: number, cal: ControllerCalibration = DEFAULT_CALIBRATION): ControllerInput {
    this._result.hasGyroSignal = this.hasSignal;
    this._result.permissionState = this.permissionState;

    if (!this.hasSignal) {
      this._result.rollDeg = 0;
      this._result.pitchDeg = 0;
      this._result.yawDeg = 0;
      this._result.rollNormalized = 0;
      this._result.pitchNormalized = 0;
      this._result.cadence.pulse = 0;
      this._result.cadence.quality = 0;
      this._result.cadence.isWaggle = false;
      return this._result;
    }

    const out = this.math.process(
      this.latestAlpha,
      this.latestBeta,
      this.latestGamma,
      this.lockedScreenAngle,
      nowSec,
      cal
    );

    this._result.rollDeg = out.rollDeg;
    this._result.pitchDeg = out.pitchDeg;
    this._result.yawDeg = out.yawDeg;
    this._result.rawRollDeg = out.rawRollDeg;
    this._result.rawPitchDeg = out.rawPitchDeg;
    this._result.rawYawDeg = out.rawYawDeg;
    this._result.rollNormalized = out.rollNormalized;
    this._result.pitchNormalized = out.pitchNormalized;
    this._result.cadence.pulse = out.cadence.pulse;
    this._result.cadence.quality = out.cadence.quality;
    this._result.cadence.isWaggle = out.cadence.isWaggle;
    this._result.cadence.lastIntervalSec = out.cadence.lastIntervalSec;
    return this._result;
  }

  private readScreenAngle(): number {
    if (typeof window === 'undefined') return 0;
    const angle = window.screen?.orientation?.angle;
    if (typeof angle === 'number') return angle;
    const legacy = (window as Window & { orientation?: number }).orientation;
    return typeof legacy === 'number' ? legacy : 0;
  }

  private onRelativeOrientation = (e: DeviceOrientationEvent): void => {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.hasRelativeSignal = true;
    this.hasSignal = true;
    this.latestAlpha = e.alpha;
    this.latestBeta = e.beta;
    this.latestGamma = e.gamma;
  };

  private onAbsoluteOrientation = (e: DeviceOrientationEvent): void => {
    if (this.hasRelativeSignal) return;
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    this.hasSignal = true;
    this.latestAlpha = e.alpha;
    this.latestBeta = e.beta;
    this.latestGamma = e.gamma;
  };
}
