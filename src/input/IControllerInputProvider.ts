export type GyroPermissionState = 'unknown' | 'granted' | 'denied' | 'unsupported';

export type RemoteTransportMode = 'auto' | 'ws' | 'peer' | 'supabase';

export interface PulseEvent {
  /** One-shot trigger strength (0..1). Consumers MUST reset to 0 after consuming once! */
  pulse: number;
  quality: number;
  isWaggle: boolean;
  lastIntervalSec: number;
}

export interface ControllerInput {
  /** Side-to-side tilt (deg): negative = left (carve down/left), positive = right (up the wave face) */
  rollDeg: number;
  /** Gravity-axis twist (deg): rhythmic pumping / paddling oscillation */
  yawDeg: number;
  /** Relative forward/back tilt from calibrated zero (deg): positive = nose down (speed/pump) */
  pitchDeg: number;
  /** Deadzone-applied normalized steering (-1..1) */
  rollNormalized: number;
  /** Deadzone-applied normalized pitch (-1..1): positive = accelerate, negative = stall/cutback */
  pitchNormalized: number;
  /** Left thumb hold: barrel tuck / crouch stance (lower center of gravity, barrel stability) */
  crouchHeld: boolean;
  /** Optional thumb hold: manual pumping / boost (for non-gyro or touch assist) */
  pumpHeld: boolean;
  /** Right thumb tap: jump (air) on wave face or air flip in mid-air (one-shot!) */
  actionTriggered: boolean;
  /** Rhythmic pump / paddle pulse detected from yaw oscillation (one-shot!) */
  cadence: PulseEvent;
  hasGyroSignal: boolean;
  permissionState: GyroPermissionState;
  /** Un-inverted filtered angles (deg) for accurate guided calibration auto-invert */
  rawRollDeg?: number;
  rawPitchDeg?: number;
  rawYawDeg?: number;
}

export interface RemoteSensorPacket extends Omit<ControllerInput, 'permissionState'> {
  type: 'sensor';
  playerId?: number;
  ts?: number;
}

export type CalibrationHostAction = 'begin_zero' | 'finish_zero' | 'apply_cal' | 'step' | 'stop';

export interface RemoteHostEvent {
  type: 'haptic' | 'phase' | 'cal_cmd';
  playerId?: number;
  pattern?: number[];
  phase?: 'title' | 'playing' | 'practice' | 'paused' | 'gameover';
  totalRacers?: number;
  rank?: number;
  calAction?: CalibrationHostAction;
  calStep?: string;
  calLabel?: string;
  calibration?: Partial<ControllerCalibration>;
}

export interface RemoteRoomConfigPacket {
  type: 'room_config';
  playerId?: number;
  totalRacers: number;
}

export interface ControllerCalibration {
  rollSensitivity: number; // 0.6..2.2 (multiplier)
  pitchSensitivity: number; // 0.5..2.0
  deadzoneDeg: number; // 1..10
  pumpThreshDeg: number; // 8..28
  invertRoll: boolean;
  invertPitch: boolean;
  invertYaw: boolean;
}

export const DEFAULT_CALIBRATION: ControllerCalibration = {
  rollSensitivity: 1.25,
  pitchSensitivity: 1.0,
  deadzoneDeg: 3.5,
  pumpThreshDeg: 14,
  invertRoll: false,
  invertPitch: false,
  invertYaw: false,
};

export const CALIBRATION_STORAGE_KEY = 'coral_break_phone_cal_v1';

export function createEmptyControllerInput(
  permissionState: GyroPermissionState = 'unknown'
): ControllerInput {
  return {
    rollDeg: 0,
    yawDeg: 0,
    pitchDeg: 0,
    rollNormalized: 0,
    pitchNormalized: 0,
    crouchHeld: false,
    pumpHeld: false,
    actionTriggered: false,
    cadence: {
      pulse: 0,
      quality: 0,
      isWaggle: false,
      lastIntervalSec: 0,
    },
    hasGyroSignal: false,
    permissionState,
  };
}

export function loadCalibration(): ControllerCalibration {
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CALIBRATION };
    const parsed = JSON.parse(raw) as Partial<ControllerCalibration>;
    return {
      rollSensitivity: clamp(parsed.rollSensitivity ?? DEFAULT_CALIBRATION.rollSensitivity, 0.6, 2.2),
      pitchSensitivity: clamp(parsed.pitchSensitivity ?? DEFAULT_CALIBRATION.pitchSensitivity, 0.5, 2.0),
      deadzoneDeg: clamp(parsed.deadzoneDeg ?? DEFAULT_CALIBRATION.deadzoneDeg, 1, 10),
      pumpThreshDeg: clamp(parsed.pumpThreshDeg ?? DEFAULT_CALIBRATION.pumpThreshDeg, 8, 28),
      invertRoll: Boolean(parsed.invertRoll),
      invertPitch: Boolean(parsed.invertPitch),
      invertYaw: Boolean(parsed.invertYaw),
    };
  } catch {
    return { ...DEFAULT_CALIBRATION };
  }
}

export function saveCalibration(cal: ControllerCalibration): void {
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(cal));
  } catch {
    // Ignore storage quota errors
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
