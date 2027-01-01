import * as THREE from 'three';

function modInt(value: number, period: number): number {
  const m = value % period;
  return m < 0 ? m + period : m;
}

function hash2DPeriodic(ix: number, iy: number, period: number, seed: number): number {
  const x = modInt(ix, period);
  const y = modInt(iy, period);
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function periodicValueNoise(
  u: number,
  v: number,
  period: number,
  seed: number
): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);

  const a = hash2DPeriodic(ix, iy, period, seed);
  const b = hash2DPeriodic(ix + 1, iy, period, seed);
  const c = hash2DPeriodic(ix, iy + 1, period, seed);
  const d = hash2DPeriodic(ix + 1, iy + 1, period, seed);

  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

function periodicFbm(
  u: number,
  v: number,
  periods: readonly [number, number, number],
  seed: number
): number {
  const n0 = periodicValueNoise(u, v, periods[0], seed);
  const n1 = periodicValueNoise(u, v, periods[1], seed + 17);
  const n2 = periodicValueNoise(u, v, periods[2], seed + 43);
  return n0 * 0.56 + n1 * 0.29 + n2 * 0.15;
}

/**
 * Tileable Worley/Voronoi edge-web lace (high along cell borders, low inside cells).
 * Used for lacy foam erosion, barrel interior webbing, and underwater caustic veins.
 */
function periodicWorleyEdge(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);

  let d1 = 8;
  let d2 = 8;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const cy = iy + oy;
      const jx = hash2DPeriodic(cx, cy, period, seed) * 0.8 + 0.1;
      const jy = hash2DPeriodic(cx, cy, period, seed + 97) * 0.8 + 0.1;
      const dx = cx + jx - x;
      const dy = cy + jy - y;
      const dist = Math.hypot(dx, dy);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }

  // Emphasize soft organic bubbly ridges between cells
  const edge = Math.max(0, Math.min(1, 1 - (d2 - d1) * 1.45));
  return edge * edge * (3 - 2 * edge);
}

function normalizeChannel(buf: Float32Array): void {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] < minVal) minVal = buf[i];
    if (buf[i] > maxVal) maxVal = buf[i];
  }
  const span = Math.max(1e-5, maxVal - minVal);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Math.max(0, Math.min(1, (buf[i] - minVal) / span));
  }
}

/**
 * Generates a single seamless tileable RGBA DataTexture (256x256 default) once at startup
 * so wave/outer-ocean fragment shaders replace costly procedural noise() loops with fast fetches.
 *
 * Channels:
 * - R: 3-octave low-freq fBm (periods 4, 8, 16) — billowing foam clouds & domain warp X
 * - G: 3-octave mid/high-freq fBm (periods 8, 16, 32) — streaks, lip tears & domain warp Y
 * - B: Soft cellular/fBm lace blend — organic dissipation erosion & barrel caustics
 * - A: High-freq sparkle/micro noise (periods 32, 64) — glints & suction groove warp
 */
export function createWaveNoiseTexture(size = 256): THREE.DataTexture {
  const count = size * size;
  const rBuf = new Float32Array(count);
  const gBuf = new Float32Array(count);
  const bBuf = new Float32Array(count);
  const aBuf = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = row + x;
      rBuf[idx] = periodicFbm(u, v, [4, 8, 16], 11);
      gBuf[idx] = periodicFbm(u, v, [8, 16, 32], 101);
      const web1 = periodicWorleyEdge(u, v, 10, 211);
      const web2 = periodicWorleyEdge(u, v, 20, 307);
      bBuf[idx] =
        (web1 * 0.65 + web2 * 0.35) * 0.58 +
        periodicFbm(u, v, [6, 12, 24], 251) * 0.42;
      aBuf[idx] =
        periodicValueNoise(u, v, 32, 409) * 0.62 +
        periodicValueNoise(u, v, 64, 523) * 0.38;
    }
  }

  normalizeChannel(rBuf);
  normalizeChannel(gBuf);
  normalizeChannel(bBuf);
  normalizeChannel(aBuf);

  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    data[o] = Math.round(rBuf[i] * 255);
    data[o + 1] = Math.round(gBuf[i] * 255);
    data[o + 2] = Math.round(bBuf[i] * 255);
    data[o + 3] = Math.round(aBuf[i] * 255);
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}
