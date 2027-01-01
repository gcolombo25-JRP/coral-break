import * as THREE from 'three';
import { WAVE_SEAM_X } from './constants';

export type WaveSectionKind =
  | 'forming'
  | 'shoulder'
  | 'jacking'
  | 'peeling'
  | 'barrel'
  | 'closeout'
  | 'dissipating';

export interface WaveEvalParams {
  travelDist: number;
  time: number;
  waveHeight: number;
  barrelStrength: number;    // Global multiplier (0.7..1.2)
  swellBoost?: number;       // 0..1 Big Swell event intensity
  peelZ?: number;            // Surfer-relative Z of active breaking lip front (z<0 ahead, z>0 behind)
  peelWidth?: number;        // Longitudinal span of the pitching lip zone
  sectionEnergy?: number;    // 0.65..1.35 height & curl multiplier for current section
  collapseStrength?: number; // 0..1 how strongly whitewater collapses behind peelZ
  lipWrapScale?: number;     // 0..1.24 how far the left lip wraps downward (low = open left side)
  lifeAmp?: number;          // 0..1 global wave height/curl lifecycle envelope (birth/dissipation)
  lifeFoam?: number;         // 0..1 foam persistence envelope (1 = intact, 0 = lacy erosion complete)
  barrelPhase?: number;      // 0..1 barrel hood openness/presence intensity
  barrelPinch?: number;      // 0..1 clamping pressure narrowing the barrel tube
  barrelClose?: number;      // 0..1 lip fully wraps down & lands on the water (closed tube)
  barrelSpit?: number;       // 0..1 decaying pressurized blowout glow pulse
  barrelCeilingRib?: number; // 0..1 interior suction-rib & chandelier emphasis
}

export interface WaveBreakProfile {
  jack: number;     // 0..1.25 green face standing up / jacking before break
  pitch: number;    // 0..1.25 active pitching / throwing lip peak
  collapse: number; // 0..1 broken whitewater soup collapsing behind peelZ
  barrel: number;   // 0..1.15 hollow tube curl intensity
  lipWrap: number;  // 0..1.24 left-edge wrap depth (0 = open crest, 0.5 = half-open hood, 1.0+ = deep/pinched barrel)
}

export interface WaveSample {
  x: number;
  y: number;
  z: number;
  barrelFactor: number; // 0 = open glassy face, 1 = full overhead curling barrel
  lipFoam: number;      // 0..1 intensity of breaking lip foam
}

/**
 * Zero-allocation unified surface sample output buffer.
 * Mirrors the GPU vertex shader math 1:1 with zero readback.
 */
export interface WaveSampleOut {
  pos: THREE.Vector3;
  normal: THREE.Vector3;
  barrel: number;
  pitch: number;
  collapse: number;
  foam: number;
  insideBarrel: boolean;
}

/**
 * Cached Z-row evaluation values so sampling multiple `u` points at the same `z`
 * avoids redundant trig, surge, meander, and seam evaluations.
 */
export interface WaveRowCache {
  z: number;
  worldZ: number;
  time: number;
  swellBoost: number;
  surge: number;
  env: number;
  jack: number;
  pitch: number;
  collapse: number;
  barrel: number;
  lipWrap: number;
  seamX: number;
  seamY: number;
  wallMeander: number;
  chopAmp: number;
  baseHeight: number;
  wallCup: number;
  spanX: number;
  curlOn: number;
  archRx: number;
  archRy: number;
  phiMax: number;
  closeK: number;
  faceMod: number;
}

/**
 * Gerstner swell wave definition shared between CPU seam sampling and GPU outerOcean shader.
 * Mirror these exact constants in `OUTER_OCEAN_VERTEX_SHADER`.
 */
export interface GerstnerSwellWave {
  dirX: number;
  dirZ: number;
  amplitude: number;
  wavelength: number;
  steepness: number;
  speedScale: number;
}

const GRAVITY = 9.81;
const TWO_PI = Math.PI * 2;

export const OUTER_SWELL_WAVES: readonly GerstnerSwellWave[] = [
  { dirX: 0.96, dirZ: 0.28, amplitude: 0.34, wavelength: 42.0, steepness: 0.48, speedScale: 0.92 },
  { dirX: 0.85, dirZ: -0.53, amplitude: 0.25, wavelength: 26.5, steepness: 0.42, speedScale: 1.0 },
  { dirX: 0.93, dirZ: -0.36, amplitude: 0.16, wavelength: 15.8, steepness: 0.38, speedScale: 1.1 },
  { dirX: 0.68, dirZ: 0.73, amplitude: 0.09, wavelength: 9.2, steepness: 0.3, speedScale: 1.2 },
];

// Pre-normalized wave parameters for fast zero-allocation CPU evaluation
const _swellK = OUTER_SWELL_WAVES.map((w) => TWO_PI / Math.max(0.5, w.wavelength));
const _swellC = OUTER_SWELL_WAVES.map((w, i) => Math.sqrt(GRAVITY / _swellK[i]) * w.speedScale);
const _swellDx = OUTER_SWELL_WAVES.map((w) => w.dirX / (Math.hypot(w.dirX, w.dirZ) || 1));
const _swellDz = OUTER_SWELL_WAVES.map((w) => w.dirZ / (Math.hypot(w.dirX, w.dirZ) || 1));
const _swellQ = OUTER_SWELL_WAVES.map((w, i) => Math.min(w.amplitude, w.steepness / _swellK[i]));

/**
 * Shared trough meander offset along X at the wave/outer-ocean seam (u = 0).
 * Mirror this exact formula in outerOcean's vertex shader and waveMesh's vertex shader
 * so the seam curves organically with zero gap.
 */
export function getTroughMeanderX(
  worldZ: number,
  time: number,
  swellBoost = 0
): number {
  const amp = 1.0 + swellBoost * 0.34;
  return (
    (Math.sin(worldZ * 0.037 + time * 0.22) * 1.15 +
      Math.sin(worldZ * 0.019 - time * 0.14 + 1.4) * 0.72 +
      Math.cos(worldZ * 0.061 + time * 0.31) * 0.28) *
    amp
  );
}

/**
 * Shared dispersion-based 4-wave Gerstner outer ocean swell height (world space).
 * Mirror this exact formula in outerOcean's vertex shader and waveMesh's vertex shader
 * so u = 0 meets the surrounding ocean cleanly with matching height and incoming swell trains.
 */
export function sampleOuterSwellHeight(
  x: number,
  worldZ: number,
  time: number,
  swellBoost = 0
): number {
  const swellScale = 0.76 + swellBoost * 0.38;
  let y = 0;
  for (let i = 0; i < OUTER_SWELL_WAVES.length; i++) {
    const k = _swellK[i];
    const f = k * (_swellDx[i] * x + _swellDz[i] * worldZ - _swellC[i] * time);
    y += _swellQ[i] * Math.sin(f);
  }
  return -0.06 + y * swellScale;
}

/**
 * Coprime-frequency surge/double-up factor (0..1) that creates unpredictable
 * steeper, taller, faster-breaking sections with live time breathing.
 */
export function getWaveSurgeFactor(
  z: number,
  travelDist: number,
  time: number,
  swellBoost = 0
): number {
  const worldZ = z - travelDist;
  const s1 = Math.sin(worldZ * 0.043 - time * 0.58 + 0.9);
  const s2 = Math.cos(worldZ * 0.029 + time * 0.41 - 0.4);
  const s3 = Math.sin(worldZ * 0.0173 - time * 0.26 + 2.3);
  const raw = s1 * 0.46 + s2 * 0.34 + s3 * 0.28 + swellBoost * 0.4;
  return THREE.MathUtils.clamp(THREE.MathUtils.smoothstep(raw, 0.1, 0.9), 0, 1);
}

/**
 * Returns baseline barrel curl tendency along the wave line (world coordinate `z`).
 * Combined with the live `peelZ` breaking front in `getWaveBreakProfile`.
 */
export function getLocalBarrelFactor(
  z: number,
  travelDist: number,
  time: number,
  barrelStrength = 1.0,
  swellBoost = 0
): number {
  const worldZ = z - travelDist;
  const primary = Math.sin(worldZ * 0.068 - time * 0.34 + 0.6);
  const secondary = Math.sin(worldZ * 0.041 + time * 0.29 + 1.9) * 0.45;
  const harmonic = Math.cos(worldZ * 0.113 - time * 0.22 - 0.7) * 0.26;
  const surge = getWaveSurgeFactor(z, travelDist, time, swellBoost);
  const raw = primary + secondary + harmonic + surge * 0.32;
  const smooth = THREE.MathUtils.smoothstep(raw, 0.08, 0.92);
  return THREE.MathUtils.clamp(
    smooth * barrelStrength * (1.0 + swellBoost * 0.18),
    0,
    1.14
  );
}

/**
 * Evaluates the live breaking lifecycle at surfer-relative `z`:
 * - Ahead of peelZ (dz < 0): unbroken green shoulder -> jacking up steeply (barrel start)
 * - At peelZ (dz ≈ 0): active pitching / throwing lip & cavernous hollow barrel pocket
 * - Behind peelZ (dz > 0): lip collapses into churning whitewater bore (barrel end)
 *
 * Writes directly into `out` to avoid per-frame allocations.
 */
export function getWaveBreakProfile(
  z: number,
  params: WaveEvalParams,
  out: WaveBreakProfile
): void {
  const {
    travelDist,
    time,
    barrelStrength,
    swellBoost = 0,
    peelZ = 9.0,
    peelWidth = 11.5,
    sectionEnergy = 1.0,
    collapseStrength = 0.85,
    lipWrapScale = 1.0,
    lifeAmp = 1.0,
    barrelPinch = 0.0,
  } = params;

  const safeLifeAmp = THREE.MathUtils.clamp(lifeAmp, 0, 1);
  const safePinch = THREE.MathUtils.clamp(barrelPinch, 0, 1);
  const birth = THREE.MathUtils.smoothstep(z, -95.0, -52.0);
  const env = birth * safeLifeAmp;
  const jackEnv = THREE.MathUtils.smoothstep(env, 0.14, 0.55);
  const curlEnv = THREE.MathUtils.smoothstep(env, 0.32, 0.72);
  const collapseEnv = THREE.MathUtils.smoothstep(env, 0.08, 0.45);

  const worldZ = z - travelDist;
  const dz = z - peelZ;
  const worldBf = getLocalBarrelFactor(z, travelDist, time, barrelStrength, swellBoost);
  const liveBreath = 0.86 + 0.14 * Math.sin(time * 1.45 + z * 0.062);

  // Jack-up wave energy swelling ahead of the active breaking point (barrel start)
  const jackArg = (dz + 15.0) / 12.5;
  const jackBell = Math.exp(-jackArg * jackArg);
  const rawJack = THREE.MathUtils.clamp(
    (jackBell * 0.96 + worldBf * 0.22) * sectionEnergy * liveBreath,
    0,
    1.25
  );
  const jack = rawJack * jackEnv;

  // Sharp pitching / throwing lip peak right around peelZ
  const pitchArg = (dz + 2.0) / Math.max(5.0, peelWidth * 0.92);
  const pitchBell = Math.exp(-pitchArg * pitchArg);
  const aheadMask = 1.0 - THREE.MathUtils.smoothstep(dz, 6.0, 18.0);
  const rawPitch = THREE.MathUtils.clamp(
    (pitchBell * 0.98 + worldBf * 0.16 * aheadMask) * sectionEnergy * liveBreath,
    0,
    1.25
  );
  const pitch = rawPitch * curlEnv;

  // Broken whitewater bore surging behind the peeling lip (barrel end)
  const behind = THREE.MathUtils.smoothstep(dz, 1.5, 14.0);
  // Secondary localized whitewater pockets down the line even far behind/ahead
  const secondaryBreak =
    THREE.MathUtils.smoothstep(worldBf, 0.84, 1.08) *
    THREE.MathUtils.smoothstep(dz, -24.0, -10.0) *
    0.30;
  const rawCollapse = THREE.MathUtils.clamp(
    (behind * collapseStrength + secondaryBreak) * (0.88 + 0.18 * swellBoost),
    0,
    1.0
  );
  const collapse = rawCollapse * collapseEnv;

  // Effective barrel curl: unbroken shoulder stays clean, jack/pitch zone hollows deeply, ends dissolve smoothly
  const formationWindow = THREE.MathUtils.smoothstep(dz, -30.0, -7.0);
  const decayWindow = 1.0 - THREE.MathUtils.smoothstep(dz, 4.5, 17.0) * collapseStrength * 0.78;
  const dynamicCurl =
    (worldBf * THREE.MathUtils.lerp(0.08, 0.38, formationWindow) + rawPitch * 0.78 + rawJack * 0.26) *
      decayWindow -
    rawCollapse * 0.38;
  const barrel =
    THREE.MathUtils.clamp(dynamicCurl * barrelStrength * (1.0 + swellBoost * 0.16), 0, 1.15) *
    curlEnv;

  // Decoupled left-lip wrap: keeps barrel start, exit mouth, and peeling/jacking sections genuinely open on the left
  const wrapArg = (dz + 0.5) / Math.max(4.5, peelWidth * 0.74);
  const wrapCore = Math.exp(-wrapArg * wrapArg);
  const openMod = 0.84 + 0.16 * Math.sin(worldZ * 0.048 - time * 0.26 + 0.7);
  const rawWrap =
    (wrapCore * 0.86 + barrel * 0.28 * THREE.MathUtils.smoothstep(dz, -16.0, -4.0)) *
    lipWrapScale *
    openMod *
    (1.0 - rawCollapse * 0.35);
  const lipWrap = THREE.MathUtils.clamp(
    (rawWrap + safePinch * 0.24 * (1.0 - rawCollapse)) * curlEnv,
    0,
    1.24
  );

  out.jack = jack;
  out.pitch = pitch;
  out.collapse = collapse;
  out.barrel = barrel;
  out.lipWrap = lipWrap;
}

const _rowProfile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0, lipWrap: 0 };

/**
 * Prepares all Z-dependent wave cross-section coefficients into `out` once per row.
 */
export function prepareWaveRow(
  z: number,
  params: WaveEvalParams,
  out: WaveRowCache
): WaveRowCache {
  const {
    travelDist,
    time,
    waveHeight,
    swellBoost = 0,
    sectionEnergy = 1.0,
    lifeAmp = 1.0,
    barrelPinch = 0.0,
    barrelClose = 0.0,
  } = params;
  const worldZ = z - travelDist;
  const safeLifeAmp = THREE.MathUtils.clamp(lifeAmp, 0, 1);
  const safePinch = THREE.MathUtils.clamp(barrelPinch, 0, 1);
  const birth = THREE.MathUtils.smoothstep(z, -95.0, -52.0);
  const env = birth * safeLifeAmp;
  const cupEnv = THREE.MathUtils.smoothstep(env, 0.15, 0.65);
  const curlEnv = THREE.MathUtils.smoothstep(env, 0.32, 0.72);

  const surge = getWaveSurgeFactor(z, travelDist, time, swellBoost);
  getWaveBreakProfile(z, params, _rowProfile);

  const jack = _rowProfile.jack;
  const pitch = _rowProfile.pitch;
  const collapse = _rowProfile.collapse;
  const bf = _rowProfile.barrel;
  const lipWrap = _rowProfile.lipWrap;

  const troughMeander = getTroughMeanderX(worldZ, time, swellBoost);
  const liveSway =
    Math.sin(time * 0.92 + z * 0.052) * 1.15 +
    Math.cos(time * 0.61 - z * 0.031 + 0.8) * 0.75;
  const wallMeander =
    (Math.sin(worldZ * 0.041 + time * 0.34 + 0.3) * 1.85 +
      Math.cos(worldZ * 0.023 - time * 0.24 + 2.1) * 1.15 +
      Math.sin(worldZ * 0.079 - time * 0.48 + 0.8) * 0.42 +
      liveSway) *
    (1.0 + swellBoost * 0.28);

  const seamX = WAVE_SEAM_X + troughMeander;
  const seamY = sampleOuterSwellHeight(seamX, worldZ, time, swellBoost);

  const coprimeHeight =
    Math.sin(worldZ * 0.053 - time * 0.38 + 0.4) * 0.46 +
    Math.cos(worldZ * 0.027 + time * 0.26 + 1.3) * 0.36;
  const liveReefPulse = Math.sin(time * 0.85 + z * 0.038) * 0.48;
  const rawBaseHeight =
    waveHeight *
      (0.64 +
        0.18 * (sectionEnergy - 1.0) +
        0.30 * jack +
        0.24 * pitch +
        0.12 * surge -
        0.28 * collapse) +
    (coprimeHeight + liveReefPulse) * (1.0 + swellBoost * 0.35);
  const baseHeight = rawBaseHeight * env;

  const rawWallCup = THREE.MathUtils.clamp(
    (bf * 0.68 + jack * 0.38 + surge * 0.10) * (1.0 - collapse * 0.68),
    0.08,
    0.92
  );
  const wallCup = rawWallCup * cupEnv;
  const spanX = 16.4 - 2.6 * wallCup - 0.5 * surge + collapse * 2.0;
  // Keeps broken lip forward as a whitewater bore instead of flipping over the back (+X)
  const curlSignal = Math.max(bf * 0.74 + pitch * 0.42, collapse * 0.88);
  const rawCurlOn = THREE.MathUtils.smoothstep(curlSignal, 0.16, 0.58);
  const curlOn = rawCurlOn * curlEnv;
  const rawArchRx =
    THREE.MathUtils.lerp(0.65, 4.75, THREE.MathUtils.clamp(bf * 0.76 + pitch * 0.34, 0, 1.05)) *
      (1.0 - collapse * 0.44) +
    surge * 0.35;
  const archRx = rawArchRx * THREE.MathUtils.lerp(0.35, 1.0, env) * (1.0 - safePinch * 0.24);
  const rawArchRy =
    THREE.MathUtils.lerp(0.40, 3.25, THREE.MathUtils.clamp(bf * 0.78 + jack * 0.24, 0, 1.05)) *
      (1.0 - collapse * 0.86) +
    surge * 0.22;
  const archRy = rawArchRy * env * (1.0 - safePinch * 0.30);
  const phiBase = Math.PI * THREE.MathUtils.lerp(0.10, 1.36, THREE.MathUtils.clamp(lipWrap, 0, 1.15));
  // Full wrap: lip keeps curling down until it lands on the water (closed tube), only in the hollow wrap zone
  const closeK =
    THREE.MathUtils.clamp(barrelClose, 0, 1) *
    THREE.MathUtils.smoothstep(lipWrap, 0.35, 0.9) *
    (1.0 - THREE.MathUtils.smoothstep(collapse, 0.25, 0.92));
  const phiWrapped = Math.max(phiBase, THREE.MathUtils.lerp(phiBase, Math.PI * 1.58, closeK));
  const phiMax = THREE.MathUtils.lerp(
    phiWrapped,
    Math.PI * 0.82,
    THREE.MathUtils.smoothstep(collapse, 0.25, 0.92)
  );
  const rawChopAmp = 1.0 + surge * 0.38 + swellBoost * 0.32 + collapse * 0.95 + pitch * 0.24;

  out.z = z;
  out.worldZ = worldZ;
  out.time = time;
  out.swellBoost = swellBoost;
  out.surge = surge;
  out.env = env;
  out.jack = jack;
  out.pitch = pitch;
  out.collapse = collapse;
  out.barrel = bf;
  out.lipWrap = lipWrap;
  out.seamX = seamX;
  out.seamY = seamY;
  out.wallMeander = wallMeander;
  out.chopAmp = THREE.MathUtils.lerp(0.55, rawChopAmp, env);
  out.baseHeight = baseHeight;
  out.wallCup = wallCup;
  out.spanX = spanX;
  out.curlOn = curlOn;
  out.archRx = archRx;
  out.archRy = archRy;
  out.phiMax = phiMax;
  out.closeK = closeK;
  out.faceMod = 0.52 + 0.48 * (1 - Math.min(bf, 1) * 0.22);

  return out;
}

/**
 * Evaluates a point `(x, y, z)` on a precomputed `WaveRowCache`.
 */
export function sampleWaveRowPoint(
  u: number,
  row: WaveRowCache,
  out: THREE.Vector3
): number {
  const meanderX = row.seamX + row.wallMeander * THREE.MathUtils.smoothstep(u, 0.0, 0.42);
  const worldZ = row.worldZ;
  const tTime = row.time;

  const p1 = worldZ * 0.19 + u * 6.0 - tTime * 2.95;
  const p2 = worldZ * 0.11 - u * 4.4 + tTime * 2.05 + 1.2;
  const p3 = worldZ * 0.31 + u * 8.6 - tTime * 3.85 + 2.6;
  const soupBoil = Math.sin(row.z * 0.55 - tTime * 5.2 + u * 9.5) * row.collapse * 0.26;

  const rippleY =
    (Math.sin(p1) * 0.23 + Math.cos(p2) * 0.29 + Math.sin(p3) * 0.11) * row.chopAmp + soupBoil;
  const rippleX =
    (Math.cos(p1) * 0.2 - Math.sin(p2) * 0.23 + Math.cos(p3) * 0.09) * row.chopAmp - soupBoil * 0.6;

  let x = 0;
  let y = 0;
  let hitFloor = false;
  const env = row.env;
  const collapsedDrop = row.collapse * THREE.MathUtils.smoothstep(u, 0.35, 1.0);

  if (u <= 0.68) {
    const t = u / 0.68;
    const xCurve = THREE.MathUtils.lerp(t, Math.sin(t * Math.PI * 0.5), row.wallCup);
    const yCurve = THREE.MathUtils.lerp(
      Math.pow(t, 1.42),
      1.0 - Math.cos(t * Math.PI * 0.5),
      row.wallCup
    );
    x = meanderX + row.spanX * xCurve - collapsedDrop * 1.4 * env;
    y = row.seamY * (1.0 - t * 0.72 * env) + row.baseHeight * yCurve - collapsedDrop * 0.85 * env;
  } else {
    const t = (u - 0.68) / 0.32;
    const spineX = meanderX + row.spanX - row.collapse * 1.4 * env;
    const spineY = row.seamY * (1.0 - 0.72 * env) + row.baseHeight - row.collapse * 0.85 * env;

    // Unbroken green swell crest rounds smoothly down the back (+X) to back-ocean sea level
    const xBack = spineX + t * 7.5;
    const yBack =
      THREE.MathUtils.lerp(spineY, row.seamY, Math.pow(t, 1.35)) +
      Math.sin(t * Math.PI) * 0.42 * env;

    // C1-continuous elliptical-ballistic arch: NEVER folds backward (+X)!
    const phi = t * row.phiMax;
    const phiC = Math.min(phi, Math.PI);
    const ex = Math.max(0, phi - Math.PI);
    const arcX = 1.0 - Math.cos(phiC) + (0.28 - 0.14 * row.closeK) * ex * ex;
    const arcY = Math.sin(phiC) - ex * (1.0 + 0.6 * row.closeK) - 0.28 * ex * ex;

    const boreSlide = row.collapse * t * 3.8;
    const boreDrop = row.collapse * (0.25 + t * 2.15) * env;
    const xCurl = spineX - arcX * row.archRx - boreSlide;
    const yCurl = spineY + arcY * row.archRy - boreDrop;

    x = THREE.MathUtils.lerp(xBack, xCurl, row.curlOn);
    y = THREE.MathUtils.lerp(yBack, yCurl, row.curlOn);
    const floorY = row.collapse > 0.35 ? row.seamY + 0.18 * env : row.seamY - 0.06;
    hitFloor = y < floorY;
    if (hitFloor) y = floorY;
  }

  const backEdgeFade = 1.0 - THREE.MathUtils.smoothstep(u, 0.82, 1.0) * (1.0 - row.curlOn);
  const floorRippleFade = u > 0.68 && hitFloor ? 0.25 : 1.0;
  const edgeFade = THREE.MathUtils.smoothstep(u, 0.0, 0.22) * backEdgeFade * floorRippleFade;
  x += rippleX * edgeFade * row.faceMod * Math.max(0.15, env);
  y += rippleY * edgeFade * row.faceMod * env;

  out.set(x, Math.max(-0.95, y), row.z);
  return row.barrel;
}

const _sharedRow: WaveRowCache = {
  z: 0,
  worldZ: 0,
  time: 0,
  swellBoost: 0,
  surge: 0,
  env: 1,
  jack: 0,
  pitch: 0,
  collapse: 0,
  barrel: 0,
  lipWrap: 0,
  seamX: WAVE_SEAM_X,
  seamY: 0,
  wallMeander: 0,
  chopAmp: 1,
  baseHeight: 6,
  wallCup: 0.4,
  spanX: 16.4,
  curlOn: 0,
  archRx: 2.0,
  archRy: 0.6,
  phiMax: Math.PI * 0.5,
  closeK: 0,
  faceMod: 1,
};

/**
 * Evaluates a point (x, y, z) on the living 3D breaking wave cross-section.
 *
 * u = 0.0  -> outer ocean seam / trough on the left (x ≈ -15 + troughMeanderX)
 * u = 0.15 -> bottom transition curve (rideable bottom turn zone)
 * u = 0.50 -> steep glassy mid-face (prime barrel pocket zone)
 * u = 0.72 -> high upper face / launch lip
 * u = 0.88 -> curling crest arching over the surfer
 * u = 1.00 -> descending foam lip tip (collapses downward into soup behind peelZ)
 */
export function sampleWavePoint(
  u: number,
  z: number,
  params: WaveEvalParams,
  out: THREE.Vector3
): number {
  prepareWaveRow(z, params, _sharedRow);
  return sampleWaveRowPoint(u, _sharedRow, out);
}

/**
 * Estimates the outward surface normal (`-X, +Y` on rideable face) via finite differences.
 * Reuses the row cache for the `u` and `u + epsU` pair to avoid redundant trig/profile work.
 */
const _p0 = new THREE.Vector3();
const _pu = new THREE.Vector3();
const _pz = new THREE.Vector3();
const _rowAhead: WaveRowCache = { ..._sharedRow };

export function sampleWaveNormal(
  u: number,
  z: number,
  params: WaveEvalParams,
  out: THREE.Vector3
): THREE.Vector3 {
  const epsU = 0.015;
  const epsZ = 0.35;
  prepareWaveRow(z, params, _sharedRow);
  sampleWaveRowPoint(u, _sharedRow, _p0);
  sampleWaveRowPoint(Math.min(1, u + epsU), _sharedRow, _pu);
  prepareWaveRow(z - epsZ, params, _rowAhead);
  sampleWaveRowPoint(u, _rowAhead, _pz);

  _pu.sub(_p0);
  _pz.sub(_p0);
  // du x dz points outward toward open ocean (-X, +Y) on rideable face
  out.crossVectors(_pu, _pz).normalize();
  if (u <= 0.68 && out.y < 0) out.negate();
  return out;
}

/**
 * Unified zero-allocation wave surface sampler returning position, outward normal,
 * break profile metrics, foam intensity, and barrel containment in a single pass.
 */
export function sampleWaveSurface(
  u: number,
  z: number,
  params: WaveEvalParams,
  out: WaveSampleOut
): WaveSampleOut {
  const epsU = 0.015;
  const epsZ = 0.35;
  prepareWaveRow(z, params, _sharedRow);
  sampleWaveRowPoint(u, _sharedRow, out.pos);
  sampleWaveRowPoint(Math.min(1, u + epsU), _sharedRow, _pu);
  prepareWaveRow(z - epsZ, params, _rowAhead);
  sampleWaveRowPoint(u, _rowAhead, _pz);

  _pu.sub(out.pos);
  _pz.sub(out.pos);
  out.normal.crossVectors(_pu, _pz).normalize();
  if (u <= 0.68 && out.normal.y < 0) out.normal.negate();

  out.barrel = _sharedRow.barrel;
  out.pitch = _sharedRow.pitch;
  out.collapse = _sharedRow.collapse;

  if (_sharedRow.collapse < 0.28) {
    out.foam = 0;
  } else {
    const reachU = THREE.MathUtils.lerp(0.68, 0.14, _sharedRow.collapse);
    const coverage = THREE.MathUtils.smoothstep(u, reachU - 0.1, reachU + 0.16);
    out.foam = THREE.MathUtils.clamp((_sharedRow.collapse - 0.25) * 1.45 * coverage, 0, 1);
  }

  out.insideBarrel =
    _sharedRow.barrel >= 0.48 &&
    _sharedRow.lipWrap >= 0.36 &&
    _sharedRow.collapse <= 0.72 &&
    u >= 0.24 &&
    u <= 0.64;

  return out;
}

/**
 * Determines whether the surfer at (u, airOffset, z) is cleanly tucked inside a barrel tube.
 */
const _barrelCheck: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0, lipWrap: 0 };

export function isSurferInBarrel(
  u: number,
  airOffset: number,
  z: number,
  params: WaveEvalParams
): boolean {
  getWaveBreakProfile(z, params, _barrelCheck);
  if (_barrelCheck.barrel < 0.48 || _barrelCheck.lipWrap < 0.36 || _barrelCheck.collapse > 0.72) {
    return false;
  }
  // Sweet spot inside the emerald cathedral: mid-low to mid-high face, grounded or very low skim
  return u >= 0.24 && u <= 0.64 && airOffset < 1.15;
}

/**
 * Returns how strongly the surfer at (u, z) is being engulfed by collapsing whitewater soup (0..1).
 */
export function getWhitewaterAtSurfer(
  u: number,
  z: number,
  airOffset: number,
  params: WaveEvalParams
): number {
  if (airOffset > 1.25) return 0;
  getWaveBreakProfile(z, params, _barrelCheck);
  if (_barrelCheck.collapse < 0.28) return 0;
  // Foam wall pours down from the crest and surges across the face
  const reachU = THREE.MathUtils.lerp(0.68, 0.14, _barrelCheck.collapse);
  const coverage = THREE.MathUtils.smoothstep(u, reachU - 0.1, reachU + 0.16);
  return THREE.MathUtils.clamp((_barrelCheck.collapse - 0.25) * 1.45 * coverage, 0, 1);
}

const _camSamplePt = new THREE.Vector3();

/**
 * Zero-allocation lookup of the ocean or wave-face surface Y at world X on a prepared row.
 * Uses outer Gerstner swell left of `seamX` and a 10-step binary search on `u ∈ [0, 0.68]`.
 */
export function sampleWaterSurfaceYAtX(x: number, row: WaveRowCache): number {
  if (x <= row.seamX) {
    return sampleOuterSwellHeight(x, row.worldZ, row.time, row.swellBoost);
  }
  sampleWaveRowPoint(0.68, row, _camSamplePt);
  if (x >= _camSamplePt.x) return _camSamplePt.y;
  let lo = 0;
  let hi = 0.68;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) * 0.5;
    sampleWaveRowPoint(mid, row, _camSamplePt);
    if (_camSamplePt.x < x) lo = mid;
    else hi = mid;
  }
  sampleWaveRowPoint((lo + hi) * 0.5, row, _camSamplePt);
  return _camSamplePt.y;
}

/**
 * Zero-allocation lookup of the concave wave-face X coordinate at a given height `targetY`.
 */
export function sampleFaceXAtY(targetY: number, row: WaveRowCache): number {
  sampleWaveRowPoint(0.68, row, _camSamplePt);
  if (targetY >= _camSamplePt.y) return _camSamplePt.x;
  if (targetY <= row.seamY) return row.seamX;
  let lo = 0;
  let hi = 0.68;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) * 0.5;
    sampleWaveRowPoint(mid, row, _camSamplePt);
    if (_camSamplePt.y < targetY) lo = mid;
    else hi = mid;
  }
  sampleWaveRowPoint((lo + hi) * 0.5, row, _camSamplePt);
  return _camSamplePt.x;
}
