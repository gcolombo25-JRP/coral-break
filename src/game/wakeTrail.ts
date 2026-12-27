import * as THREE from 'three';
import { sampleWaveNormal, sampleWavePoint, type WaveEvalParams } from './waveMath';

export interface WakeTrailVisuals {
  mesh: THREE.Mesh;
  update: (opts: {
    u: number;
    airborne: boolean;
    lean: number;
    speed: number;
    dt: number;
    waveParams: WaveEvalParams;
    baseZ?: number;
  }) => void;
  reset: () => void;
  dispose: () => void;
}

const TRAIL_POINTS = 18;

interface TrailSample {
  u: number;
  z: number;
  width: number;
  alpha: number;
}

/**
 * Dynamic foaming wake ribbon that trails along the exact 3D curling wave surface behind the surfer.
 * Reuses pooled TrailSample objects with zero per-frame allocations.
 */
export function createWakeTrail(): WakeTrailVisuals {
  const samples: TrailSample[] = [];
  for (let i = 0; i < TRAIL_POINTS; i++) {
    samples.push({ u: 0.34, z: i * 0.28, width: 0.22, alpha: 0 });
  }

  const vertCount = TRAIL_POINTS * 2;
  const positions = new Float32Array(vertCount * 3);
  const alphas = new Float32Array(vertCount);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let i = 0; i < TRAIL_POINTS; i++) {
    const v = i / (TRAIL_POINTS - 1);
    uvs[i * 4] = 0;
    uvs[i * 4 + 1] = v;
    uvs[i * 4 + 2] = 1;
    uvs[i * 4 + 3] = v;

    if (i < TRAIL_POINTS - 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const posAttr = new THREE.BufferAttribute(positions, 3);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('aAlpha', alphaAttr);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying float vAlpha;
      varying vec2 vUv;
      void main() {
        vAlpha = aAlpha;
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      varying vec2 vUv;
      void main() {
        // Soft frothy edge across ribbon width
        float edge = 1.0 - abs(vUv.x * 2.0 - 1.0);
        float ribbon = smoothstep(0.0, 0.35, edge);
        // Stronger white rails along the edges like real surfboard carving spray
        float centerDip = mix(0.62, 1.0, smoothstep(0.1, 0.85, abs(vUv.x * 2.0 - 1.0)));
        // Short, crisp tail fade so the wake hugs behind the board instead of stretching across the frame
        float tailFade = pow(max(0.0, 1.0 - vUv.y), 1.6);
        float alpha = vAlpha * ribbon * centerDip * tailFade;
        vec3 col = mix(vec3(0.76, 0.98, 0.99), vec3(1.0, 1.0, 1.0), edge);
        gl_FragColor = vec4(col, alpha * 0.86);
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  const _p = new THREE.Vector3();
  const _n = new THREE.Vector3();
  const _side = new THREE.Vector3();
  const _forward = new THREE.Vector3(0, 0, 1);

  let pushTimer = 0;

  function reset() {
    for (let i = 0; i < TRAIL_POINTS; i++) {
      samples[i].u = 0.34;
      samples[i].z = i * 0.28;
      samples[i].width = 0.22;
      samples[i].alpha = 0;
    }
    alphas.fill(0);
    alphaAttr.needsUpdate = true;
  }

  function update({
    u,
    airborne,
    lean,
    speed,
    dt,
    waveParams,
    baseZ = 0,
  }: {
    u: number;
    airborne: boolean;
    lean: number;
    speed: number;
    dt: number;
    waveParams: WaveEvalParams;
    baseZ?: number;
  }) {
    // Advance existing trail points backward with faster decay for a crisp, shorter wake
    const dz = speed * dt * 0.72;
    const dw = dt * 1.1;
    const da = dt * 3.1;
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const s = samples[i];
      s.z += dz;
      s.width += dw;
      s.alpha = Math.max(0, s.alpha - da);
    }

    // Recycle tail TrailSample object in-place (zero GC allocation!)
    pushTimer += dt;
    if (pushTimer >= 0.02) {
      pushTimer = 0;
      const recycled = samples.pop()!;
      recycled.u = u;
      recycled.z = baseZ + 0.65;
      recycled.width = 0.42 + Math.abs(lean) * 0.48;
      recycled.alpha = airborne ? 0 : 0.96;
      samples.unshift(recycled);
    } else if (!airborne) {
      const head = samples[0];
      head.u = u;
      head.z = baseZ + 0.65;
      head.alpha = 0.96;
    }

    let anyVisible = false;
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const s = samples[i];
      const i2 = i * 2;
      if (s.alpha <= 0.005) {
        alphas[i2] = 0;
        alphas[i2 + 1] = 0;
        continue;
      }

      anyVisible = true;
      sampleWavePoint(s.u, s.z, waveParams, _p);
      sampleWaveNormal(s.u, s.z, waveParams, _n);

      // Lift slightly off the wave face to avoid z-fighting
      _p.addScaledVector(_n, 0.06);
      _side.crossVectors(_forward, _n).normalize();
      const halfW = s.width * 0.5;

      const pIdx = i2 * 3;
      positions[pIdx] = _p.x - _side.x * halfW;
      positions[pIdx + 1] = _p.y - _side.y * halfW;
      positions[pIdx + 2] = _p.z - _side.z * halfW;
      positions[pIdx + 3] = _p.x + _side.x * halfW;
      positions[pIdx + 4] = _p.y + _side.y * halfW;
      positions[pIdx + 5] = _p.z + _side.z * halfW;
      alphas[i2] = s.alpha;
      alphas[i2 + 1] = s.alpha;
    }

    if (anyVisible) {
      posAttr.needsUpdate = true;
    }
    alphaAttr.needsUpdate = true;
  }

  function dispose() {
    geometry.dispose();
    material.dispose();
  }

  return { mesh, update, reset, dispose };
}
