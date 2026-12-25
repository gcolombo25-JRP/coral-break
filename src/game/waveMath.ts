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
 * Shared trough meander offset along X at the wave/outer-ocean seam (u = 0).
 * Mirror this exact formula in outerOcean's vertex shader so the seam curves
 * organically with zero gap.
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
 * Shared rolling Gerstner-style outer ocean swell height (world space).
 * Mirror this exact formula in outerOcean's vertex shader so u = 0 meets
 * the surrounding ocean cleanly with matching height and incoming swell trains.
 */
export function sampleOuterSwellHeight(
  x: number,
  worldZ: number,
  time: number,
  swellBoost = 0
): number {
  const swellScale = 1.0 + swellBoost * 0.5;
  // Strong onshore swell train marching toward the breaking wave (+X)
  const train = Math.sin(x * 0.115 - time * 2.05 + worldZ * 0.025) * 0.24;
  const g1 = Math.sin(x * 0.088 + worldZ * 0.068 - time * 1.55) * 0.22;
  const g2 = Math.sin(x * 0.052 - worldZ * 0.112 + time * 1.18 + 1.7) * 0.18;
  const g3 = Math.cos(x * 0.173 + worldZ * 0.149 - time * 2.35 + 0.6) * 0.1;
  const raw = (train + g1 + g2 + g3) * swellScale;
  const crest = Math.pow(Math.max(0.0, raw * 0.9 + 0.5), 1.38) - 0.5;
  return -0.06 + raw * 0.72 + (crest - raw) * 0.24;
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
  const jackBell = Math.exp(-Math.pow((dz + 12.5) / 14.5, 2));
  const jack = THREE.MathUtils.clamp(
    (jackBell * 0.92 + worldBf * 0.26) * sectionEnergy * liveBreath,
    0,
    1.25
  );

  // Sharp pitching / throwing lip peak right around peelZ
  const pitchBell = Math.exp(-Math.pow(dz / Math.max(4.5, peelWidth), 2));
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

const _profile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0 };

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
  const { travelDist, time, waveHeight, swellBoost = 0, sectionEnergy = 1.0 } = params;
  const worldZ = z - travelDist;
  const surge = getWaveSurgeFactor(z, travelDist, time, swellBoost);
  getWaveBreakProfile(z, params, _profile);

  const jack = _profile.jack;
  const pitch = _profile.pitch;
  const collapse = _profile.collapse;
  const bf = _profile.barrel;

  // Flowing S-curve meander along Z + live time undulation so the wall breathes visibly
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
  const meanderX = seamX + wallMeander * THREE.MathUtils.smoothstep(u, 0.0, 0.42);

  // Matching ocean height at the seam (u = 0)
  const seamY = sampleOuterSwellHeight(seamX, worldZ, time, swellBoost);

  // Diagonal cross-face ocean energy pulses & vigorous whitewater turbulence
  const p1 = worldZ * 0.19 + u * 6.0 - time * 2.95;
  const p2 = worldZ * 0.11 - u * 4.4 + time * 2.05 + 1.2;
  const p3 = worldZ * 0.31 + u * 8.6 - time * 3.85 + 2.6;
  const soupBoil = Math.sin(z * 0.55 - time * 5.2 + u * 9.5) * collapse * 0.26;

  const chopAmp = 1.0 + surge * 0.38 + swellBoost * 0.32 + collapse * 0.95 + pitch * 0.24;
  const rippleY =
    (Math.sin(p1) * 0.23 + Math.cos(p2) * 0.29 + Math.sin(p3) * 0.11) * chopAmp + soupBoil;
  const rippleX =
    (Math.cos(p1) * 0.20 - Math.sin(p2) * 0.23 + Math.cos(p3) * 0.09) * chopAmp - soupBoil * 0.6;

  // Dynamic wave height: lower green shoulder -> tall jack-up wall -> collapsing soup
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

  let x = 0;
  let y = 0;

  // Collapse pulls the upper wall downward into a churning forward-sloping ramp
  const collapsedDrop = collapse * THREE.MathUtils.smoothstep(u, 0.32, 1.0);

  if (u <= 0.68) {
    // Rideable face from trough seam (u=0) up to steep crest (u=0.68)
    const t = u / 0.68;
    // Open shoulder is gently sloped (1.38); jack-up & barrel scoop deeply concave (2.1+)
    const concaveExp = THREE.MathUtils.clamp(
      1.36 + 0.42 * jack + 0.38 * bf + 0.14 * surge - 0.36 * collapse,
      1.18,
      2.32
    );
    const heightCurve = Math.pow(t, concaveExp);
    y = seamY * (1.0 - t * 0.72) + baseHeight * heightCurve - collapsedDrop * 1.15;

    // Wall narrows and draws back as it jacks up, then spills outward when collapsing
    const spanX = 19.0 - 1.9 * bf - 1.1 * jack - 0.75 * surge + collapse * 1.65;
    const drawBack = Math.sin(t * Math.PI) * (0.18 * bf + 0.09 * jack + 0.05 * surge);
    x = meanderX + spanX * (t - drawBack) - collapsedDrop * 2.1;
  } else {
    // Upper curling arch / barrel lip (u: 0.68 -> 1.0)
    const t = (u - 0.68) / 0.32;
    const spanX = 19.0 - 1.9 * bf - 1.1 * jack - 0.75 * surge + collapse * 1.65;
    const spineX = meanderX + spanX;
    const spineY = seamY * 0.28 + baseHeight;

    // Rounded green shoulder lip vs dramatic pitching barrel arch vs collapsed foam tumble
    const curlTarget = THREE.MathUtils.clamp(bf * 0.85 + pitch * 0.48, 0, 1.18);
    const curlReach =
      THREE.MathUtils.lerp(1.55, 10.8, curlTarget) * (1.0 - collapse * 0.48) + surge * 0.7;
    const archPeak =
      THREE.MathUtils.lerp(0.32, 2.75, curlTarget) * (1.0 - collapse * 0.68) + jack * 0.4;
    const lipDrop =
      THREE.MathUtils.lerp(0.45, 5.55, curlTarget) + collapse * 2.35 + surge * 0.45;

    const theta = t * Math.PI * (0.48 + 0.62 * curlTarget - collapse * 0.25);
    x =
      spineX -
      Math.sin(theta) * curlReach -
      t * (curlReach * 0.24 + collapse * 4.4);
    y =
      spineY +
      Math.sin(t * Math.PI * 0.85) * archPeak -
      Math.pow(t, 1.48) * lipDrop -
      collapse * (0.8 + t * 1.6);
  }

  // Fade compound chop smoothly to 0 at u = 0 so the outerOcean seam stays airtight
  const edgeFade = THREE.MathUtils.smoothstep(u, 0.0, 0.22);
  const faceMod = 0.52 + 0.48 * (1 - Math.min(bf, 1) * 0.22);
  x += rippleX * edgeFade * faceMod;
  y += rippleY * edgeFade * faceMod;

  out.set(x, Math.max(-0.95, y), z);
  return bf;
}

/**
 * Estimates the surface normal on the wave face via finite differences.
 */
const _p0 = new THREE.Vector3();
const _pu = new THREE.Vector3();
const _pz = new THREE.Vector3();

export function sampleWaveNormal(
  u: number,
  z: number,
  params: WaveEvalParams,
  out: THREE.Vector3
): THREE.Vector3 {
  const epsU = 0.015;
  const epsZ = 0.35;
  sampleWavePoint(u, z, params, _p0);
  sampleWavePoint(Math.min(1, u + epsU), z, params, _pu);
  sampleWavePoint(u, z - epsZ, params, _pz);

  _pu.sub(_p0);
  _pz.sub(_p0);
  // Cross product pointing upward / toward open ocean (-X, +Y)
  out.crossVectors(_pz, _pu).normalize();
  if (out.y < 0) out.negate();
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
