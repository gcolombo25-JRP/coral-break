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
  rawRollDeg: number;
  rawPitchDeg: number;
  rawYawDeg: number;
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

  // Calibrated reference axes (computed once at zero calibration)
  private refRollDeg = 0;
  private refHeadingDeg = 0;
  private yawUseBackAxis = false;

  // Filtered angles
  private filteredRollDeg = 0;
  private filteredPitchDeg = 0;
  private filteredYawDeg = 0;
  private unwrappedYawDeg = 0;
  private prevRawYawDeg = 0;
  private prevYawInitialized = false;

  // Off-center relative peak/trough pump rhythm detector
  private swingExtremeDeg = 0;
  private swingDir: -1 | 0 | 1 = 0;
  private lastPulseTime = 0;
  private lastIntervalSec = 0;
  private waggleStreak = 0;

  // Scratch objects (zero GC)
  private readonly _euler = new THREE.Euler(0, 0, 0, 'ZXY');
  private readonly _relEuler = new THREE.Euler(0, 0, 0, 'XZY');
  private readonly _qDevice = new THREE.Quaternion();
  private readonly _qWorld = new THREE.Quaternion();
  private readonly _qScreen = new THREE.Quaternion();
  // Maps W3C Earth world (X=East, Y=North, Z=Sky) -> Three.js world (X=East, Y=Sky, Z=South)
  private readonly _qCorr = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
  private readonly _qRel = new THREE.Quaternion();
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _up = new THREE.Vector3();
  private readonly _back = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();

  private readonly _out: ProcessedOrientation = {
    rollDeg: 0,
    pitchDeg: 0,
    yawDeg: 0,
    rawRollDeg: 0,
    rawPitchDeg: 0,
    rawYawDeg: 0,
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
    this.refRollDeg = 0;
    this.refHeadingDeg = 0;
    this.filteredRollDeg = 0;
    this.filteredPitchDeg = 0;
    this.filteredYawDeg = 0;
    this.unwrappedYawDeg = 0;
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
    this.calRefQ.set(this.calQx, this.calQy, this.calQz, this.calQw).normalize();
    this.captureZeroFrom(this.calRefQ);
    return true;
  }

  public cancelMultiSampleCalibration(): void {
    this.calActive = false;
    this.calSamples = 0;
  }

  private captureZeroFrom(qNeutral: THREE.Quaternion): void {
    this.zeroInvQ.copy(qNeutral).invert();
    this._right.set(1, 0, 0).applyQuaternion(qNeutral);
    this._up.set(0, 1, 0).applyQuaternion(qNeutral);
    this._back.set(0, 0, -1).applyQuaternion(qNeutral);
    this.refRollDeg = -Math.asin(THREE.MathUtils.clamp(this._right.y, -1, 1)) * RAD2DEG;
    // Lock which screen axis projects horizontally so yaw never flips mid-ride
    this.yawUseBackAxis = Math.abs(this._up.y) >= 0.7;
    const h = this.yawUseBackAxis ? this._back : this._up;
    this.refHeadingDeg = Math.atan2(h.x, -h.z) * RAD2DEG;
    this.hasZero = true;
    this.filteredRollDeg = 0;
    this.filteredPitchDeg = 0;
    this.filteredYawDeg = 0;
    this.unwrappedYawDeg = 0;
    this.prevYawInitialized = false;
    this.swingExtremeDeg = 0;
    this.swingDir = 0;
  }

  public process(
    alphaDeg: number,
    betaDeg: number,
    gammaDeg: number,
    screenAngleDeg: number,
    nowSec: number,
    cal: ControllerCalibration
  ): ProcessedOrientation {
    // 1) Exact W3C DeviceOrientation intrinsic Z-X'-Y'' rotation: Rz(alpha) * Rx(beta) * Ry(gamma)
    //    Three.js Euler('ZXY') with (x=beta, y=gamma, z=alpha) produces Rz(alpha)*Rx(beta)*Ry(gamma).
    this._euler.set(betaDeg * DEG2RAD, gammaDeg * DEG2RAD, alphaDeg * DEG2RAD, 'ZXY');
    this._qDevice.setFromEuler(this._euler);
    // Compensate landscape/portrait screen orientation in device-screen Z axis
    this._qScreen.setFromAxisAngle(this._zAxis, -screenAngleDeg * DEG2RAD);
    this._qDevice.multiply(this._qScreen);
    // Transform W3C Earth world -> Three.js world (East=+X, Sky=+Y, South=+Z toward player)
    this._qWorld.copy(this._qCorr).multiply(this._qDevice);

    // Optional multi-sample zero calibration averaging (hemisphere aligned)
    if (this.calActive) {
      if (this.calSamples === 0) {
        this.calRefQ.copy(this._qWorld);
      }
      const sign = this._qWorld.dot(this.calRefQ) < 0 ? -1 : 1;
      this.calQx += this._qWorld.x * sign;
      this.calQy += this._qWorld.y * sign;
      this.calQz += this._qWorld.z * sign;
      this.calQw += this._qWorld.w * sign;
      this.calSamples += 1;
    }

    if (!this.hasZero) {
      this.captureZeroFrom(this._qWorld);
    }

    // 2) Gravity-aligned Roll: tilting left thumb down = negative (left carve), right thumb down = positive (right carve)
    //    Works accurately whether held flat (0°), comfortably angled (45°), or near-vertical (80°)!
    this._right.set(1, 0, 0).applyQuaternion(this._qWorld);
    const absRollDeg = -Math.asin(THREE.MathUtils.clamp(this._right.y, -1, 1)) * RAD2DEG;
    const rawRollDeg = (absRollDeg - this.refRollDeg) * (cal.invertRoll ? -1 : 1);

    // 3) Screen-local Pitch: pushing top edge away/forward = positive (accelerate), pulling back = negative (brake/cutback)
    this._qRel.copy(this.zeroInvQ).multiply(this._qWorld);
    this._relEuler.setFromQuaternion(this._qRel, 'XZY');
    const rawPitchDeg = -this._relEuler.x * RAD2DEG * (cal.invertPitch ? -1 : 1);

    // 4) World-gravity Yaw around locked horizontal axis (for rhythmic pumping)
    this._up.set(0, 1, 0).applyQuaternion(this._qWorld);
    this._back.set(0, 0, -1).applyQuaternion(this._qWorld);
    const h = this.yawUseBackAxis ? this._back : this._up;
    const horizMag = Math.hypot(h.x, h.z);
    let rawYawDeg = this.unwrappedYawDeg;
    if (horizMag > 0.18) {
      const headingDeg = Math.atan2(h.x, -h.z) * RAD2DEG;
      rawYawDeg = wrapDeg180(headingDeg - this.refHeadingDeg) * (cal.invertYaw ? -1 : 1);
    }

    // Unwrap ±180° discontinuity with spike clamping, then low-pass filter toward the unwrapped angle
    if (!this.prevYawInitialized) {
      this.prevRawYawDeg = rawYawDeg;
      this.unwrappedYawDeg = rawYawDeg;
      this.filteredYawDeg = rawYawDeg;
      this.prevYawInitialized = true;
    }
    const yawDiff = THREE.MathUtils.clamp(
      wrapDeg180(rawYawDeg - this.prevRawYawDeg),
      -SPIKE_CLAMP_DEG,
      SPIKE_CLAMP_DEG
    );
    this.prevRawYawDeg = rawYawDeg;
    this.unwrappedYawDeg += yawDiff;

    this.filteredRollDeg += (rawRollDeg - this.filteredRollDeg) * FILTER_ALPHA;
    this.filteredPitchDeg += (rawPitchDeg - this.filteredPitchDeg) * FILTER_ALPHA;
    this.filteredYawDeg += (this.unwrappedYawDeg - this.filteredYawDeg) * FILTER_ALPHA;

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
    this._out.rawRollDeg = this.filteredRollDeg * (cal.invertRoll ? -1 : 1);
    this._out.rawPitchDeg = this.filteredPitchDeg * (cal.invertPitch ? -1 : 1);
    this._out.rawYawDeg = this.filteredYawDeg * (cal.invertYaw ? -1 : 1);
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
