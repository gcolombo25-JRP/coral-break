import * as THREE from 'three';
import type { ControllerCalibration, PulseEvent } from './IControllerInputProvider';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAX_ROLL_DEG = 36;
const MAX_PITCH_DEG = 30;
const SPIKE_CLAMP_DEG = 24;
const FILTER_ALPHA = 0.24;

export interface ProcessedOrientation {
  rollDeg: number;
  pitchDeg: number;
  yawDeg: number;
  rollNormalized: number;
  pitchNormalized: number;
  cadence: PulseEvent;
}

/**
 * Quaternion-based orientation processor isolating Roll, Pitch, and Yaw around
 * world gravity without gimbal lock or cross-axis interference.
 * Zero-allocation scratch objects keep 60Hz sampling completely GC-free.
 */
export class SensorMathProcessor {
  private readonly zeroInvQ = new THREE.Quaternion();
  private hasZero = false;

  // Multi-sample zero calibration accumulator
  private calActive = false;
  private calSamples = 0;
  private calQx = 0;
  private calQy = 0;
  private calQz = 0;
  private calQw = 0;
  private calRefQ = new THREE.Quaternion();

  // Filtered angles
  private filteredRollDeg = 0;
  private filteredPitchDeg = 0;
  private filteredYawDeg = 0;
  private prevRawYawDeg = 0;
  private prevYawInitialized = false;

  // Off-center relative peak/trough pump rhythm detector
  private swingExtremeDeg = 0;
  private swingDir: -1 | 0 | 1 = 0;
  private lastPulseTime = 0;
  private lastIntervalSec = 0;
  private waggleStreak = 0;

  // Scratch objects (zero GC)
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _qDevice = new THREE.Quaternion();
  private readonly _qScreen = new THREE.Quaternion();
  private readonly _qCorr = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90deg around X
  private readonly _qRel = new THREE.Quaternion();
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();

  private readonly _out: ProcessedOrientation = {
    rollDeg: 0,
    pitchDeg: 0,
    yawDeg: 0,
    rollNormalized: 0,
    pitchNormalized: 0,
    cadence: {
      pulse: 0,
      quality: 0,
      isWaggle: false,
      lastIntervalSec: 0,
    },
  };

  public calibrateZero(): void {
    this.hasZero = false;
    this.filteredRollDeg = 0;
    this.filteredPitchDeg = 0;
    this.filteredYawDeg = 0;
    this.prevYawInitialized = false;
    this.swingExtremeDeg = 0;
    this.swingDir = 0;
  }

  public beginMultiSampleCalibration(): void {
    this.calActive = true;
    this.calSamples = 0;
    this.calQx = 0;
    this.calQy = 0;
    this.calQz = 0;
    this.calQw = 0;
  }

  public finishMultiSampleCalibration(): boolean {
    if (!this.calActive || this.calSamples === 0) {
      this.calActive = false;
      return false;
    }
    this.calActive = false;
    this.zeroInvQ.set(this.calQx, this.calQy, this.calQz, this.calQw).normalize().invert();
    this.hasZero = true;
    this.filteredRollDeg = 0;
    this.filteredPitchDeg = 0;
    this.filteredYawDeg = 0;
    this.prevYawInitialized = false;
    this.swingExtremeDeg = 0;
    this.swingDir = 0;
    return true;
  }

  public cancelMultiSampleCalibration(): void {
    this.calActive = false;
    this.calSamples = 0;
  }

  public process(
    alphaDeg: number,
    betaDeg: number,
    gammaDeg: number,
    screenAngleDeg: number,
    nowSec: number,
    cal: ControllerCalibration
  ): ProcessedOrientation {
    // 1) W3C DeviceOrientation Euler (Z-X'-Y'') -> Three.js Quaternion
    this._euler.set(betaDeg * DEG2RAD, alphaDeg * DEG2RAD, -gammaDeg * DEG2RAD, 'YXZ');
    this._qDevice.setFromEuler(this._euler);
    this._qDevice.multiply(this._qCorr);
    this._qScreen.setFromAxisAngle(this._zAxis, -screenAngleDeg * DEG2RAD);
    this._qDevice.multiply(this._qScreen);

    // Optional multi-sample zero calibration averaging (hemisphere aligned)
    if (this.calActive) {
      if (this.calSamples === 0) {
        this.calRefQ.copy(this._qDevice);
      }
      const sign = this._qDevice.dot(this.calRefQ) < 0 ? -1 : 1;
      this.calQx += this._qDevice.x * sign;
      this.calQy += this._qDevice.y * sign;
      this.calQz += this._qDevice.z * sign;
      this.calQw += this._qDevice.w * sign;
      this.calSamples += 1;
    }

    if (!this.hasZero) {
      this.zeroInvQ.copy(this._qDevice).invert();
      this.hasZero = true;
    }

    // 2) Relative orientation from calibrated neutral hold
    this._qRel.copy(this.zeroInvQ).multiply(this._qDevice);
    this._forward.set(0, 0, -1).applyQuaternion(this._qRel);
    this._right.set(1, 0, 0).applyQuaternion(this._qRel);

    // Roll: tilting left produces negative value
    const rawRollDeg =
      -Math.asin(THREE.MathUtils.clamp(this._right.y, -1, 1)) * RAD2DEG * (cal.invertRoll ? -1 : 1);

    // Pitch: pushing nose forward/down produces positive relative delta
    const rawPitchDeg =
      -Math.asin(THREE.MathUtils.clamp(this._forward.y, -1, 1)) * RAD2DEG * (cal.invertPitch ? -1 : 1);

    // Yaw: singularity guard when holding phone nearly straight vertical
    const horizMag = Math.hypot(this._forward.x, this._forward.z);
    let rawYawDeg = this.filteredYawDeg;
    if (horizMag > 0.18) {
      rawYawDeg =
        Math.atan2(-this._forward.x, -this._forward.z) * RAD2DEG * (cal.invertYaw ? -1 : 1);
    }

    // Spike clamping with shortest-angle wrap (±180 -> ±24)
    if (!this.prevYawInitialized) {
      this.prevRawYawDeg = rawYawDeg;
      this.filteredYawDeg = rawYawDeg;
      this.prevYawInitialized = true;
    }
    const yawDiff = THREE.MathUtils.clamp(wrapDeg180(rawYawDeg - this.prevRawYawDeg), -SPIKE_CLAMP_DEG, SPIKE_CLAMP_DEG);
    this.prevRawYawDeg = rawYawDeg;

    this.filteredRollDeg += (rawRollDeg - this.filteredRollDeg) * FILTER_ALPHA;
    this.filteredPitchDeg += (rawPitchDeg - this.filteredPitchDeg) * FILTER_ALPHA;
    this.filteredYawDeg += yawDiff * FILTER_ALPHA;

    // 3) Deadzone & sensitivity normalization
    const rollNorm = applyDeadzone(
      this.filteredRollDeg * cal.rollSensitivity,
      cal.deadzoneDeg,
      MAX_ROLL_DEG
    );
    const pitchNorm = applyDeadzone(
      this.filteredPitchDeg * cal.pitchSensitivity,
      Math.max(cal.deadzoneDeg, 4.5),
      MAX_PITCH_DEG
    );

    // 4) Off-center relative peak/trough pump rhythm detector
    let pulse = 0;
    let quality = 0;
    let isWaggle = false;
    const deltaFromExtreme = this.filteredYawDeg - this.swingExtremeDeg;
    const thresh = cal.pumpThreshDeg;

    if (this.swingDir === 0) {
      if (Math.abs(deltaFromExtreme) >= thresh) {
        this.swingDir = deltaFromExtreme > 0 ? 1 : -1;
        this.swingExtremeDeg = this.filteredYawDeg;
      }
    } else if (this.swingDir === 1) {
      if (this.filteredYawDeg > this.swingExtremeDeg) {
        this.swingExtremeDeg = this.filteredYawDeg;
      } else if (this.swingExtremeDeg - this.filteredYawDeg >= thresh) {
        const dtPulse = this.lastPulseTime > 0 ? nowSec - this.lastPulseTime : 0.6;
        if (dtPulse < 0.22) {
          this.waggleStreak = Math.min(5, this.waggleStreak + 1);
          isWaggle = this.waggleStreak >= 2;
        } else {
          this.waggleStreak = Math.max(0, this.waggleStreak - 1);
          this.lastIntervalSec = dtPulse;
          this.lastPulseTime = nowSec;
          pulse = THREE.MathUtils.clamp((this.swingExtremeDeg - this.filteredYawDeg) / (thresh * 1.6), 0.55, 1.0);
          quality = dtPulse >= 0.35 && dtPulse <= 1.25 ? 1.0 : 0.72;
        }
        this.swingDir = -1;
        this.swingExtremeDeg = this.filteredYawDeg;
      }
    } else {
      if (this.filteredYawDeg < this.swingExtremeDeg) {
        this.swingExtremeDeg = this.filteredYawDeg;
      } else if (this.filteredYawDeg - this.swingExtremeDeg >= thresh) {
        const dtPulse = this.lastPulseTime > 0 ? nowSec - this.lastPulseTime : 0.6;
        if (dtPulse < 0.22) {
          this.waggleStreak = Math.min(5, this.waggleStreak + 1);
          isWaggle = this.waggleStreak >= 2;
        } else {
          this.waggleStreak = Math.max(0, this.waggleStreak - 1);
          this.lastIntervalSec = dtPulse;
          this.lastPulseTime = nowSec;
          pulse = THREE.MathUtils.clamp((this.filteredYawDeg - this.swingExtremeDeg) / (thresh * 1.6), 0.55, 1.0);
          quality = dtPulse >= 0.35 && dtPulse <= 1.25 ? 1.0 : 0.72;
        }
        this.swingDir = 1;
        this.swingExtremeDeg = this.filteredYawDeg;
      }
    }

    this._out.rollDeg = this.filteredRollDeg;
    this._out.pitchDeg = this.filteredPitchDeg;
    this._out.yawDeg = this.filteredYawDeg;
    this._out.rollNormalized = rollNorm;
    this._out.pitchNormalized = pitchNorm;
    this._out.cadence.pulse = pulse;
    this._out.cadence.quality = quality;
    this._out.cadence.isWaggle = isWaggle;
    this._out.cadence.lastIntervalSec = this.lastIntervalSec;
    return this._out;
  }
}

function wrapDeg180(deg: number): number {
  let d = (deg + 180) % 360;
  if (d < 0) d += 360;
  return d - 180;
}

function applyDeadzone(val: number, deadzone: number, maxVal: number): number {
  const abs = Math.abs(val);
  if (abs <= deadzone) return 0;
  const scaled = (abs - deadzone) / Math.max(1, maxVal - deadzone);
  return Math.sign(val) * THREE.MathUtils.clamp(scaled, 0, 1);
}
