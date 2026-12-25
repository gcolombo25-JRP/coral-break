import * as THREE from 'three';
import { WAVE_SEGMENTS_U, WAVE_SEGMENTS_Z, WAVE_Z_MAX, WAVE_Z_MIN } from './constants';
import { sampleWavePoint, type WaveEvalParams } from './waveMath';
import type { AtmosphereTheme } from './themes';

export interface WaveVisuals {
  group: THREE.Group;
  waveMesh: THREE.Mesh;
  outerOcean: THREE.Mesh;
  update: (params: WaveEvalParams, theme: AtmosphereTheme) => void;
  dispose: () => void;
}

const WAVE_VERTEX_SHADER = /* glsl */ `
  attribute float aBarrel;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;

  void main() {
    vUv = uv;
    vBarrel = aBarrel;
    vNormal = normalize(normalMatrix * normal);
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const WAVE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uGlowColor;
  uniform vec3 uMintColor;
  uniform vec3 uFogColor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p = p * 2.04 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float u = vUv.x;
    float worldZ = vWorldPos.z - uTravel;
    vec3 foamWhite = vec3(0.98, 1.0, 1.0);

    // Animated caustic / water streak UV flowing along the wave face
    vec2 flowUv = vec2(u * 11.0, worldZ * 0.14);
    float n1 = fbm(flowUv + vec2(0.0, -uTime * 0.28));
    float n2 = fbm(flowUv * 1.9 + vec2(uTime * 0.2, 2.3));
    float caustics = smoothstep(0.54, 0.85, n1 * 0.6 + n2 * 0.55);

    // Crisp illustrated water-contour lines
    float faceLines = sin(worldZ * 0.58 + n1 * 3.4) * 0.5 + 0.5;
    float streakMask = smoothstep(0.10, 0.68, u) * (1.0 - smoothstep(0.75, 0.92, u));

    // Dynamic themed gradient up the wave face
    vec3 baseColor = mix(uDeepColor, uMidColor, smoothstep(0.0, 0.44, u));
    baseColor = mix(baseColor, uGlowColor, smoothstep(0.30, 0.72, u));

    // Subsurface sunlight shining THROUGH the thin curling barrel wall
    float sssMask = smoothstep(0.34, 0.78, u) * (1.0 - smoothstep(0.84, 1.0, u));
    float sunThrough = pow(max(0.0, dot(normalize(uSunDir), vec3(0.5, 0.7, -0.3))), 1.4);
    baseColor = mix(baseColor, uMintColor, sssMask * (0.38 + 0.46 * vBarrel) * (0.7 + 0.3 * sunThrough));

    // Caustic & speed streaks
    baseColor += vec3(0.14, 0.28, 0.26) * caustics * (0.45 + 0.6 * streakMask);
    baseColor += vec3(0.04, 0.11, 0.12) * smoothstep(0.70, 0.98, faceLines) * streakMask;

    // Slight dramatic shading deep inside the barrel pocket
    float pocketShade = smoothstep(0.24, 0.62, u) * vBarrel * (1.0 - smoothstep(0.62, 0.86, u));
    baseColor = mix(baseColor, uDeepColor * 0.72, pocketShade * 0.26);

    // Subtle soft cel/toon shading bands for illustrated anime-inspired clarity
    vec3 N = normalize(vNormal);
    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);

    float ndl = max(0.0, dot(N, L));
    float toonBand = mix(
      ndl,
      smoothstep(0.22, 0.28, ndl) * 0.45 + smoothstep(0.60, 0.68, ndl) * 0.55,
      0.52
    );

    float spec = pow(max(0.0, dot(N, H)), 46.0);
    float crispSparkle = smoothstep(0.52, 0.72, spec);
    float fresnel = pow(1.0 - max(0.0, abs(dot(N, V))), 2.5);

    vec3 lit = baseColor * (0.76 + 0.36 * toonBand);
    lit += uSunColor * crispSparkle * 0.62;
    lit += uMintColor * fresnel * 0.22;

    // Crisp scalloped whitewater foam along the curling lip
    float lipNoise = fbm(vec2(worldZ * 0.25, u * 13.0 - uTime * 1.55));
    float lipEdge = mix(0.84, 0.72, vBarrel) - lipNoise * 0.16;
    float lipFoam = smoothstep(lipEdge, lipEdge + 0.08, u);

    // Trailing lacy foam wisps running down the upper wall
    float dripMask = smoothstep(0.58, 0.84, u) * smoothstep(0.64, 0.88, n1) * vBarrel;
    // Soft lagoon shoreline ripples on the left (u < 0.12)
    float lagoonLace = smoothstep(0.68, 0.90, n2) * (1.0 - smoothstep(0.0, 0.22, u));

    float totalFoam = clamp(
      lipFoam * (0.62 + 0.52 * vBarrel) + dripMask * 0.42 + lagoonLace * 0.34,
      0.0,
      1.0
    );

    vec3 finalColor = mix(lit, foamWhite, totalFoam);

    // Blend smoothly with horizon atmosphere fog
    float fogFactor = smoothstep(38.0, 108.0, length(cameraPosition.xz - vWorldPos.xz));
    finalColor = mix(finalColor, uFogColor, fogFactor * 0.84);

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

const FOAM_PUFF_COUNT = 52;
const GOD_RAY_COUNT = 4;

export function createWaveVisuals(): WaveVisuals {
  const group = new THREE.Group();

  const uCount = WAVE_SEGMENTS_U + 1;
  const zCount = WAVE_SEGMENTS_Z + 1;
  const vertCount = uCount * zCount;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const barrelAttr = new Float32Array(vertCount);
  const indices: number[] = [];

  for (let iz = 0; iz <= WAVE_SEGMENTS_Z; iz++) {
    const vz = iz / WAVE_SEGMENTS_Z;
    for (let iu = 0; iu <= WAVE_SEGMENTS_U; iu++) {
      const vu = iu / WAVE_SEGMENTS_U;
      const idx = iz * uCount + iu;
      uvs[idx * 2] = vu;
      uvs[idx * 2 + 1] = vz;
    }
  }

  for (let iz = 0; iz < WAVE_SEGMENTS_Z; iz++) {
    for (let iu = 0; iu < WAVE_SEGMENTS_U; iu++) {
      const a = iz * uCount + iu;
      const b = a + 1;
      const c = a + uCount;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('aBarrel', new THREE.BufferAttribute(barrelAttr, 1));
  geometry.setIndex(indices);

  const waveMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uDeepColor: { value: new THREE.Color(0x077fa1) },
      uMidColor: { value: new THREE.Color(0x0ab8b0) },
      uGlowColor: { value: new THREE.Color(0x2ee8d9) },
      uMintColor: { value: new THREE.Color(0x94faed) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
    },
    vertexShader: WAVE_VERTEX_SHADER,
    fragmentShader: WAVE_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
  });

  const waveMesh = new THREE.Mesh(geometry, waveMaterial);
  waveMesh.frustumCulled = false;
  group.add(waveMesh);

  // Outer sparkling lagoon plane with distant reef foam line
  const outerGeo = new THREE.PlaneGeometry(250, 270, 1, 1);
  outerGeo.rotateX(-Math.PI / 2);
  const outerMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uDeepColor: { value: new THREE.Color(0x077fa1) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uTravel;
      uniform vec3 uDeepColor;
      uniform vec3 uFogColor;
      uniform vec3 uSunColor;
      varying vec3 vWorldPos;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec2 p = vec2(vWorldPos.x * 0.22, (vWorldPos.z - uTravel) * 0.16);
        float w1 = noise(p + vec2(0.0, -uTime * 0.22));
        float w2 = noise(p * 2.1 + vec2(uTime * 0.16, 1.7));
        float sparkle = smoothstep(0.72, 0.92, w1 * 0.55 + w2 * 0.55);

        // Seamless lagoon gradient blending directly into uDeepColor at x = -15
        vec3 farLagoon = uDeepColor * vec3(0.82, 0.96, 1.04);
        vec3 base = mix(farLagoon, uDeepColor, smoothstep(-85.0, -15.0, vWorldPos.x));
        base += uSunColor * sparkle * 0.28;

        // Subtle distant whitewater swell bands rolling gently across the lagoon
        float swellBand = sin(vWorldPos.x * 0.22 + w1 * 2.4 + uTime * 1.1);
        float reefLine = smoothstep(0.86, 0.98, swellBand) * smoothstep(-75.0, -24.0, vWorldPos.x) * (1.0 - smoothstep(-22.0, -15.0, vWorldPos.x));
        base = mix(base, vec3(0.95, 1.0, 1.0), reefLine * 0.28);

        float fogFactor = smoothstep(32.0, 125.0, length(cameraPosition.xz - vWorldPos.xz));
        vec3 col = mix(base, uFogColor, fogFactor * 0.88);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const outerOcean = new THREE.Mesh(outerGeo, outerMat);
  outerOcean.position.set(-100, -0.08, -55);
  group.add(outerOcean);

  // 3D Volumetric Lip Foam Rollers tumbling along the curling crest!
  const foamGeo = new THREE.IcosahedronGeometry(1.0, 1);
  const foamMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xe6fbff,
    emissiveIntensity: 0.58,
    roughness: 0.92,
    flatShading: true,
  });
  const foamRollers = new THREE.InstancedMesh(foamGeo, foamMat, FOAM_PUFF_COUNT);
  foamRollers.frustumCulled = false;
  group.add(foamRollers);

  const foamSeeds = Array.from({ length: FOAM_PUFF_COUNT }, (_, i) => ({
    u: 0.86 + (i % 3) * 0.055,
    phase: Math.random() * Math.PI * 2,
    baseScale: 0.58 + Math.random() * 0.52,
    offsetZ: (i / FOAM_PUFF_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  // Soft Additive Cathedral God-Rays streaming down inside curling barrel sections
  const rayGeo = new THREE.PlaneGeometry(3.4, 14.0);
  const rayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0x9ffef5) },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float across = sin(vUv.x * 3.14159);
        float vertical = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float shimmer = 0.8 + 0.2 * sin(uTime * 2.2 + vUv.y * 5.0);
        float alpha = pow(across, 2.2) * vertical * 0.16 * shimmer;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });

  const godRays: THREE.Mesh[] = [];
  for (let i = 0; i < GOD_RAY_COUNT; i++) {
    const m = new THREE.Mesh(rayGeo, rayMat);
    m.rotation.z = 0.52;
    m.rotation.y = -0.35;
    godRays.push(m);
    group.add(m);
  }

  const tmpPos = new THREE.Vector3();
  const dummy = new THREE.Object3D();

  function update(params: WaveEvalParams, theme: AtmosphereTheme) {
    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const bAttr = geometry.getAttribute('aBarrel') as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const bArr = bAttr.array as Float32Array;

    for (let iz = 0; iz <= WAVE_SEGMENTS_Z; iz++) {
      const vz = iz / WAVE_SEGMENTS_Z;
      const z = THREE.MathUtils.lerp(WAVE_Z_MAX, WAVE_Z_MIN, vz);
      for (let iu = 0; iu <= WAVE_SEGMENTS_U; iu++) {
        const u = iu / WAVE_SEGMENTS_U;
        const idx = iz * uCount + iu;
        const bf = sampleWavePoint(u, z, params, tmpPos);
        posArr[idx * 3] = tmpPos.x;
        posArr[idx * 3 + 1] = tmpPos.y;
        posArr[idx * 3 + 2] = tmpPos.z;
        bArr[idx] = bf;
      }
    }

    posAttr.needsUpdate = true;
    bAttr.needsUpdate = true;
    geometry.computeVertexNormals();

    // Update volumetric lip foam rollers
    const zSpan = WAVE_Z_MAX - WAVE_Z_MIN;
    for (let i = 0; i < FOAM_PUFF_COUNT; i++) {
      const seed = foamSeeds[i];
      const relZ = ((seed.offsetZ + params.travelDist) % zSpan + zSpan) % zSpan;
      const z = WAVE_Z_MIN + relZ;
      const bf = sampleWavePoint(seed.u, z, params, tmpPos);

      const pulse = 0.88 + Math.sin(params.time * 4.2 + seed.phase) * 0.16;
      const s = seed.baseScale * pulse * (0.3 + bf * 0.72);

      dummy.position.set(
        tmpPos.x + Math.sin(params.time * 2.5 + seed.phase) * 0.14,
        tmpPos.y + Math.cos(params.time * 3.1 + seed.phase) * 0.08 - 0.12,
        z
      );
      dummy.rotation.set(params.time * 1.4 + seed.phase, seed.phase, params.time * 0.9);
      dummy.scale.set(s * 1.15, s * 0.65, s * 1.35);
      dummy.updateMatrix();
      foamRollers.setMatrixAt(i, dummy.matrix);
    }
    foamRollers.instanceMatrix.needsUpdate = true;

    // Position God-Rays inside approaching curling barrels
    for (let i = 0; i < GOD_RAY_COUNT; i++) {
      const rayZ = -8 - i * 20;
      const bf = sampleWavePoint(0.56, rayZ, params, tmpPos);
      const ray = godRays[i];
      ray.visible = bf > 0.42;
      if (ray.visible) {
        ray.position.set(tmpPos.x - 1.4, tmpPos.y + 1.8, rayZ);
        ray.scale.setScalar(0.85 + bf * 0.45);
      }
    }

    // Update shader uniforms from dynamic theme
    waveMaterial.uniforms.uTime.value = params.time;
    waveMaterial.uniforms.uTravel.value = params.travelDist;
    waveMaterial.uniforms.uSunDir.value.copy(theme.sunDir);
    waveMaterial.uniforms.uSunColor.value.copy(theme.sunColor);
    waveMaterial.uniforms.uDeepColor.value.copy(theme.waveDeep);
    waveMaterial.uniforms.uMidColor.value.copy(theme.waveMid);
    waveMaterial.uniforms.uGlowColor.value.copy(theme.waveGlow);
    waveMaterial.uniforms.uMintColor.value.copy(theme.waveMint);
    waveMaterial.uniforms.uFogColor.value.copy(theme.fogColor);

    outerMat.uniforms.uTime.value = params.time;
    outerMat.uniforms.uTravel.value = params.travelDist;
    outerMat.uniforms.uDeepColor.value.copy(theme.waveDeep);
    outerMat.uniforms.uFogColor.value.copy(theme.fogColor);
    outerMat.uniforms.uSunColor.value.copy(theme.sunColor);

    rayMat.uniforms.uTime.value = params.time;
    rayMat.uniforms.uColor.value.copy(theme.waveMint);
    foamMat.emissive.copy(theme.cloudTint);
  }

  function dispose() {
    geometry.dispose();
    waveMaterial.dispose();
    outerGeo.dispose();
    outerMat.dispose();
    foamGeo.dispose();
    foamMat.dispose();
    rayGeo.dispose();
    rayMat.dispose();
  }

  return { group, waveMesh, outerOcean, update, dispose };
}
