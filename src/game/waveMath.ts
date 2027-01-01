import * as THREE from 'three';
import { WAVE_SEAM_X } from './constants';

export type WaveSectionKind = 'shoulder' | 'jacking' | 'peeling' | 'barrel' | 'closeout';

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
}

export interface WaveBreakProfile {
  jack: number;     // 0..1.25 green face standing up / jacking before break
  pitch: number;    // 0..1.25 active pitching / throwing lip peak
  collapse: number; // 0..1 broken whitewater soup collapsing behind peelZ
  barrel: number;   // 0..1.18 hollow tube curl intensity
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
  jack: number;
  pitch: number;
  collapse: number;
  barrel: number;
  seamX: number;
  seamY: number;
  wallMeander: number;
  chopAmp: number;
  baseHeight: number;
  concaveExp: number;
  spanX: number;
  drawBackAmp: number;
  curlTarget: number;
  curlReach: number;
  archPeak: number;
  lipDrop: number;
  thetaMax: number;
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
  const smooth = THREE.MathUtils.smoothstep(raw, -0.14, 0.78);
  return THREE.MathUtils.clamp(
    smooth * barrelStrength * (1.0 + swellBoost * 0.18),
    0,
    1.14
  );
}

/**
 * Evaluates the live breaking lifecycle at surfer-relative `z`:
 * - Ahead of peelZ (dz < 0): unbroken green shoulder -> jacking up steeply
 * - At peelZ (dz ≈ 0): active pitching / throwing lip & hollow barrel pocket
 * - Behind peelZ (dz > 0): lip collapses into churning whitewater soup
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
  } = params;

  const dz = z - peelZ;
  const worldBf = getLocalBarrelFactor(z, travelDist, time, barrelStrength, swellBoost);
  const liveBreath = 0.84 + 0.16 * Math.sin(time * 1.45 + z * 0.062);

  // Jack-up wave energy swelling ahead of the active breaking point
  const jackArg = (dz + 12.5) / 14.5;
  const jackBell = Math.exp(-jackArg * jackArg);
  const jack = THREE.MathUtils.clamp(
    (jackBell * 0.92 + worldBf * 0.26) * sectionEnergy * liveBreath,
    0,
    1.25
  );

  // Sharp pitching / throwing lip peak right around peelZ
  const pitchArg = dz / Math.max(4.5, peelWidth);
  const pitchBell = Math.exp(-pitchArg * pitchArg);
  const pitch = THREE.MathUtils.clamp(
    (pitchBell * 0.95 + worldBf * 0.34 * (1 - THREE.MathUtils.smoothstep(dz, 8, 22))) *
      sectionEnergy *
      liveBreath,
    0,
    1.25
  );

  // Broken whitewater soup surging behind the peeling lip
  const behind = THREE.MathUtils.smoothstep(dz, -2.5, 11.0);
  // Secondary localized whitewater pockets down the line even far behind/ahead
  const secondaryBreak =
    THREE.MathUtils.smoothstep(worldBf, 0.78, 1.08) *
    THREE.MathUtils.smoothstep(dz, -30, -14) *
    0.45;
  const collapse = THREE.MathUtils.clamp(
    (behind * collapseStrength + secondaryBreak) * (0.88 + 0.18 * swellBoost),
    0,
    1.0
  );

  // Effective barrel curl: open shoulder stays friendly, jack/pitch zone hollows deeply
  const shoulderBlend = THREE.MathUtils.smoothstep(dz, -28, -4);
  const dynamicCurl =
    worldBf * THREE.MathUtils.lerp(0.28, 0.78, shoulderBlend) +
    pitch * 0.74 +
    jack * 0.24 -
    collapse * 0.42;
  const barrel = THREE.MathUtils.clamp(
    dynamicCurl * barrelStrength * (1.0 + swellBoost * 0.18),
    0,
    1.18
  );

  out.jack = jack;
  out.pitch = pitch;
  out.collapse = collapse;
  out.barrel = barrel;
}

const _rowProfile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0 };

/**
 * Prepares all Z-dependent wave cross-section coefficients into `out` once per row.
 */
export function prepareWaveRow(
  z: number,
  params: WaveEvalParams,
  out: WaveRowCache
): WaveRowCache {
  const { travelDist, time, waveHeight, swellBoost = 0, sectionEnergy = 1.0 } = params;
  const worldZ = z - travelDist;
  const surge = getWaveSurgeFactor(z, travelDist, time, swellBoost);
  getWaveBreakProfile(z, params, _rowProfile);

  const jack = _rowProfile.jack;
  const pitch = _rowProfile.pitch;
  const collapse = _rowProfile.collapse;
  const bf = _rowProfile.barrel;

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
  const baseHeight =
    waveHeight *
      (0.72 +
        0.18 * (sectionEnergy - 1.0) +
        0.26 * jack +
        0.19 * pitch +
        0.13 * surge -
        0.22 * collapse) +
    (coprimeHeight + liveReefPulse) * (1.0 + swellBoost * 0.35);

  const curlTarget = THREE.MathUtils.clamp(bf * 0.85 + pitch * 0.48, 0, 1.18);

  out.z = z;
  out.worldZ = worldZ;
  out.time = time;
  out.swellBoost = swellBoost;
  out.surge = surge;
  out.jack = jack;
  out.pitch = pitch;
  out.collapse = collapse;
  out.barrel = bf;
  out.seamX = seamX;
  out.seamY = seamY;
  out.wallMeander = wallMeander;
  out.chopAmp = 1.0 + surge * 0.38 + swellBoost * 0.32 + collapse * 0.95 + pitch * 0.24;
  out.baseHeight = baseHeight;
  out.concaveExp = THREE.MathUtils.clamp(
    1.36 + 0.42 * jack + 0.38 * bf + 0.14 * surge - 0.36 * collapse,
    1.18,
    2.32
  );
  out.spanX = 19.0 - 1.9 * bf - 1.1 * jack - 0.75 * surge + collapse * 1.65;
  out.drawBackAmp = 0.18 * bf + 0.09 * jack + 0.05 * surge;
  out.curlTarget = curlTarget;
  out.curlReach =
    THREE.MathUtils.lerp(1.55, 10.8, curlTarget) * (1.0 - collapse * 0.48) + surge * 0.7;
  out.archPeak =
    THREE.MathUtils.lerp(0.32, 2.75, curlTarget) * (1.0 - collapse * 0.68) + jack * 0.4;
  out.lipDrop =
    THREE.MathUtils.lerp(0.45, 5.55, curlTarget) + collapse * 2.35 + surge * 0.45;
  out.thetaMax = Math.PI * (0.48 + 0.62 * curlTarget - collapse * 0.25);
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
  const collapsedDrop = row.collapse * THREE.MathUtils.smoothstep(u, 0.32, 1.0);

  if (u <= 0.68) {
    const t = u / 0.68;
    const heightCurve = Math.pow(t, row.concaveExp);
    y = row.seamY * (1.0 - t * 0.72) + row.baseHeight * heightCurve - collapsedDrop * 1.15;
    const drawBack = Math.sin(t * Math.PI) * row.drawBackAmp;
    x = meanderX + row.spanX * (t - drawBack) - collapsedDrop * 2.1;
  } else {
    const t = (u - 0.68) / 0.32;
    const spineX = meanderX + row.spanX;
    const spineY = row.seamY * 0.28 + row.baseHeight;
    const theta = t * row.thetaMax;
    const archBoost = Math.sin(t * Math.PI * 0.88) * row.archPeak * 1.15;
    const throwExt = t * (row.curlReach * 0.24 + row.collapse * 4.4);
    x = spineX - Math.sin(theta) * row.curlReach - throwExt;
    y =
      spineY +
      archBoost -
      Math.pow(t, 1.56) * row.lipDrop -
      row.collapse * (0.8 + t * 1.6);
  }

  const edgeFade = THREE.MathUtils.smoothstep(u, 0.0, 0.22);
  x += rippleX * edgeFade * row.faceMod;
  y += rippleY * edgeFade * row.faceMod;

  out.set(x, Math.max(-0.95, y), row.z);
  return row.barrel;
}

const _sharedRow: WaveRowCache = {
  z: 0,
  worldZ: 0,
  time: 0,
  swellBoost: 0,
  surge: 0,
  jack: 0,
  pitch: 0,
  collapse: 0,
  barrel: 0,
  seamX: WAVE_SEAM_X,
  seamY: 0,
  wallMeander: 0,
  chopAmp: 1,
  baseHeight: 6,
  concaveExp: 1.5,
  spanX: 19,
  drawBackAmp: 0,
  curlTarget: 0,
  curlReach: 2,
  archPeak: 0.5,
  lipDrop: 1,
  thetaMax: Math.PI * 0.5,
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
    _sharedRow.collapse <= 0.72 &&
    u >= 0.24 &&
    u <= 0.64;

  return out;
}

/**
 * Determines whether the surfer at (u, airOffset, z) is cleanly tucked inside a barrel tube.
 */
const _barrelCheck: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0 };

export function isSurferInBarrel(
  u: number,
  airOffset: number,
  z: number,
  params: WaveEvalParams
): boolean {
  getWaveBreakProfile(z, params, _barrelCheck);
  if (_barrelCheck.barrel < 0.48 || _barrelCheck.collapse > 0.72) return false;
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
