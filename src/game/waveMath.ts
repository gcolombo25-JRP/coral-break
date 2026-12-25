import * as THREE from 'three';

export interface WaveEvalParams {
  travelDist: number;
  time: number;
  waveHeight: number;
  barrelStrength: number; // Global multiplier (0.7..1.2)
}

export interface WaveSample {
  x: number;
  y: number;
  z: number;
  barrelFactor: number; // 0 = open glassy face, 1 = full overhead curling barrel
  lipFoam: number;      // 0..1 intensity of breaking lip foam
}

/**
 * Returns how deeply the wave curls into a barrel at world coordinate `z`.
 * Repeating barrel sections roll down the line so players can anticipate
 * approaching tubes and ride cleanly through them.
 */
export function getLocalBarrelFactor(
  z: number,
  travelDist: number,
  time: number,
  barrelStrength = 1.0
): number {
  const worldZ = z - travelDist;
  // ~78m wave section cycle: ~42% dramatic barrel, ~58% open carve/air face
  const sectionWave = Math.sin(worldZ * 0.082 + 0.6);
  const subSwell = Math.sin(worldZ * 0.031 - time * 0.25) * 0.22;
  const raw = sectionWave + subSwell;
  const smooth = THREE.MathUtils.smoothstep(raw, -0.08, 0.72);
  return THREE.MathUtils.clamp(smooth * barrelStrength, 0, 1.08);
}

/**
 * Evaluates a point (x, y, z) on the 3D breaking wave cross-section.
 *
 * u = 0.0  -> flat emerald lagoon / trough on the left (x ≈ -16)
 * u = 0.15 -> bottom transition curve (rideable bottom turn zone)
 * u = 0.50 -> steep glassy mid-face (prime barrel pocket zone)
 * u = 0.72 -> high upper face / launch lip
 * u = 0.88 -> curling crest arching over the surfer
 * u = 1.00 -> descending foam lip tip
 */
export function sampleWavePoint(
  u: number,
  z: number,
  params: WaveEvalParams,
  out: THREE.Vector3
): number {
  const { travelDist, time, waveHeight, barrelStrength } = params;
  const worldZ = z - travelDist;
  const bf = getLocalBarrelFactor(z, travelDist, time, barrelStrength);

  // Subtle organic swell variation along the wave length
  const ripple =
    Math.sin(worldZ * 0.16 + u * 5.0 - time * 2.2) * 0.14 +
    Math.cos(worldZ * 0.07 - u * 3.0 + time * 1.1) * 0.22;

  const baseHeight = waveHeight * (0.86 + 0.22 * bf) + Math.sin(worldZ * 0.05) * 0.35;

  let x = 0;
  let y = 0;

  if (u <= 0.68) {
    // Rideable face from flat trough (u=0) up to steep crest (u=0.68)
    const t = u / 0.68;
    // Slight concave scoop so bottom turn feels silky and upper face gets steep
    const heightCurve = Math.pow(t, 1.68 + 0.38 * bf);
    y = baseHeight * heightCurve;

    // Horizontal span from x = -15 (lagoon) to x = +3.2 (wave wall spine)
    const spanX = 18.2 - 1.6 * bf;
    x = -15.0 + spanX * (t - 0.18 * Math.sin(t * Math.PI) * bf);
  } else {
    // Upper curling arch / barrel lip (u: 0.68 -> 1.0)
    const t = (u - 0.68) / 0.32;
    const spineX = -15.0 + (18.2 - 1.6 * bf);
    const spineY = baseHeight;

    // Arch swings dramatically over to the left (-X) and curls downward into a tube
    const curlReach = THREE.MathUtils.lerp(2.4, 9.6, bf);
    const archPeak = THREE.MathUtils.lerp(0.5, 2.35, bf);
    const lipDrop = THREE.MathUtils.lerp(0.6, 4.9, bf);

    const theta = t * Math.PI * (0.58 + 0.56 * bf);
    x = spineX - Math.sin(theta) * curlReach - t * curlReach * 0.22;
    y = spineY + Math.sin(t * Math.PI * 0.85) * archPeak - Math.pow(t, 1.55) * lipDrop;
  }

  // Soften ripple at the trough edge so it blends smoothly with the outer ocean plane
  const edgeFade = THREE.MathUtils.smoothstep(u, 0.0, 0.18);
  y += ripple * edgeFade * (0.4 + 0.6 * (1 - bf * 0.35));

  // Taper off any subtle gap at extreme distance
  out.set(x, Math.max(-0.25, y), z);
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
  sampleWavePoint(z === undefined ? u : u, z - epsZ, params, _pz);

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
export function isSurferInBarrel(
  u: number,
  airOffset: number,
  z: number,
  params: WaveEvalParams
): boolean {
  const bf = getLocalBarrelFactor(z, params.travelDist, params.time, params.barrelStrength);
  if (bf < 0.48) return false;
  // Sweet spot inside the emerald cathedral: mid-low to mid-high face, grounded or very low skim
  return u >= 0.24 && u <= 0.62 && airOffset < 1.15;
}
