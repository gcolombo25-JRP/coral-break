import * as THREE from 'three';
import {
  OUTER_OCEAN_MIN_X,
  OUTER_OCEAN_SEGMENTS_X,
  OUTER_OCEAN_SEGMENTS_Z,
  OUTER_OCEAN_Z_MAX,
  OUTER_OCEAN_Z_MIN,
  WAVE_SEAM_X,
  WAVE_SEGMENTS_U,
  WAVE_SEGMENTS_Z,
  WAVE_Z_MAX,
  WAVE_Z_MIN,
} from './constants';
import {
  getWaveBreakProfile,
  getWaveSurgeFactor,
  sampleWaveNormal,
  sampleWavePoint,
  type WaveBreakProfile,
  type WaveEvalParams,
} from './waveMath';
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
  attribute float aSurge;
  attribute float aPitch;
  attribute float aCollapse;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;
  varying float vSurge;
  varying float vPitch;
  varying float vCollapse;

  void main() {
    vUv = uv;
    vBarrel = aBarrel;
    vSurge = aSurge;
    vPitch = aPitch;
    vCollapse = aCollapse;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const WAVE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uGlowColor;
  uniform vec3 uMintColor;
  uniform vec3 uFogColor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;
  varying float vSurge;
  varying float vPitch;
  varying float vCollapse;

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

  // Smooth multi-directional capillary ripple field for liquid micro-normals
  float waveRippleHeight(float u, float worldZ, float t) {
    // Long silky suction ribs swept upward along the curved wave face
    float r1 = sin(worldZ * 0.85 + u * 2.4 - t * 1.45) * 0.34;
    float r2 = sin(worldZ * 1.65 - u * 3.8 - t * 2.15 + 1.1) * 0.20;
    // Fine diagonal wind/chop shimmer across the glass
    float r3 = sin(worldZ * 0.52 + u * 16.5 - t * 2.8) * 0.16;
    float r4 = noise(vec2(u * 14.0 - t * 0.45, worldZ * 0.55 - t * 0.35)) * 0.42;
    return r1 + r2 + r3 + r4;
  }

  // Crisp lacy seafoam filament pattern (cobweb veins instead of round gray blobs)
  float lacyFoamWeb(vec2 p) {
    float n = noise(p * 1.35);
    vec2 q = p + vec2(n * 0.72, -n * 0.58);
    float v1 = 1.0 - abs(sin(q.x * 3.1 + sin(q.y * 2.4) * 1.1));
    float v2 = 1.0 - abs(sin(q.y * 2.8 - sin(q.x * 2.1) * 0.95));
    float web = max(pow(v1, 4.2), pow(v2, 3.8));
    float bubble = smoothstep(0.42, 0.88, noise(p * 4.2));
    return clamp(web * 0.82 + bubble * 0.28, 0.0, 1.0);
  }

  // Sample procedural sky dome reflection so water reads unmistakably wet & glossy
  vec3 sampleSky(vec3 dir) {
    float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.45, 0.95, h));
    float sunAmt = max(0.0, dot(normalize(dir), normalize(uSunDir)));
    sky += uSunColor * (pow(sunAmt, 10.0) * 0.28 + pow(sunAmt, 96.0) * 0.95);
    return sky;
  }

  void main() {
    float u = vUv.x;
    float worldZ = vWorldPos.z - uTravel;
    float distCam = length(cameraPosition.xz - vWorldPos.xz);

    // Distance fade on high-frequency ripples prevents horizon aliasing/sparkle crawl
    float detailFade = 1.0 - smoothstep(26.0, 92.0, distCam);
    float glassyMask = 1.0 - vCollapse * 0.55;

    // 1. Perturb geometric normal with fine upward suction ribs & capillary ripples
    vec3 baseN = normalize(vNormal);
    float epsU = 0.025;
    float epsZ = 0.35;
    float h0 = waveRippleHeight(u, worldZ, uTime);
    float hu = waveRippleHeight(u + epsU, worldZ, uTime);
    float hz = waveRippleHeight(u, worldZ - epsZ, uTime);
    float ripAmp = (0.14 + 0.06 * vPitch + 0.05 * vSurge) * detailFade * glassyMask;
    // Construct tangent frame along the wave wall (roughly +Z line and tangent up-slope)
    vec3 tangentZ = normalize(vec3(0.0, 0.0, -1.0) - baseN * (-baseN.z));
    vec3 tangentU = normalize(cross(tangentZ, baseN));
    vec3 N = normalize(baseN + tangentU * (h0 - hu) * ripAmp * 3.8 + tangentZ * (h0 - hz) * ripAmp * 1.4);

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);
    vec3 R = reflect(-V, N);

    // 2. Schlick air-water Fresnel (IOR 1.333 -> F0 ≈ 0.02)
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.2);

    // 3. Vivid Beer-Lambert-inspired tropical water body (zero muddy gray concrete!)
    float depthHue = smoothstep(0.0, 0.42, u);
    vec3 deepGlass = mix(uDeepColor * vec3(0.76, 0.94, 1.08), uDeepColor, depthHue);
    vec3 midGlass = mix(deepGlass, uMidColor * vec3(0.95, 1.08, 1.08), smoothstep(0.08, 0.56, u));
    vec3 waterBody = mix(midGlass, uGlowColor * vec3(0.98, 1.08, 1.06), smoothstep(0.32, 0.78, u));

    // Silky subsurface emerald/aqua window lit from behind inside the hollowing face
    float sssHeight = smoothstep(0.28, 0.76, u) * (1.0 - smoothstep(0.84, 1.0, u));
    float backLight = pow(clamp(dot(-V, L) * 0.5 + 0.5, 0.0, 1.0), 2.2);
    float thinness = clamp(0.26 + 0.44 * vBarrel + 0.42 * vPitch + 0.14 * uSwellBoost, 0.0, 1.15);
    vec3 sssTint = mix(uGlowColor, uMintColor, 0.62);
    waterBody += sssTint * sssHeight * thinness * (0.24 + 0.34 * backLight) * glassyMask;

    // Crisp upward liquid suction ribs (light refraction lines curving into the lip)
    float suctionWarp = noise(vec2(worldZ * 0.18, u * 5.0 - uTime * 0.35)) * 0.9;
    float suctionRibs = sin(worldZ * 0.92 + suctionWarp + u * 2.2 - uTime * 1.1) * 0.5 + 0.5;
    float fineLines = sin(worldZ * 2.4 - u * 4.0 + suctionWarp * 1.4 - uTime * 1.8) * 0.5 + 0.5;
    float ribMask = smoothstep(0.08, 0.72, u) * (1.0 - smoothstep(0.78, 0.94, u)) * glassyMask;
    waterBody += uGlowColor * pow(suctionRibs, 3.2) * 0.11 * ribMask * detailFade;
    waterBody += uMintColor * pow(fineLines, 5.0) * 0.07 * ribMask * detailFade;

    // Clean deep-barrel interior depth (keeps saturated sapphire/emerald, never brown-gray)
    float pocketDepth = smoothstep(0.22, 0.60, u) * vBarrel * (1.0 - smoothstep(0.62, 0.86, u));
    waterBody = mix(waterBody, uDeepColor * vec3(0.46, 0.74, 0.92), pocketDepth * 0.38);

    // 4. Crisp sky mirror reflection + sharp sun glitter (GGX-like dual-lobe specular)
    float ndl = max(0.0, dot(N, L));
    vec3 skyRefl = sampleSky(R);
    vec3 liquidColor = waterBody * (0.76 + 0.28 * ndl);
    liquidColor = mix(liquidColor, skyRefl, clamp(fresnel * 0.62 * glassyMask, 0.0, 0.62));

    float specBroad = pow(max(0.0, dot(N, H)), 38.0) * 0.10;
    float specSharp = pow(max(0.0, dot(N, H)), 220.0) * 0.78;
    liquidColor += uSunColor * (specBroad + specSharp) * (0.75 + 0.40 * detailFade) * glassyMask;
    // Translucent cyan rim along the thinning steep crest edge
    liquidColor += uMintColor * pow(1.0 - ndv, 3.0) * smoothstep(0.35, 0.82, u) * 0.18;

    // 5. Real lacy seafoam webbing & feathering pitching lip (pure crisp sunlit ivory/aqua!)
    vec3 foamWhite = vec3(0.97, 0.995, 1.0);
    vec3 foamAqua = mix(uMintColor, vec3(0.76, 0.95, 0.99), 0.58);

    // Lip breakup: calm glossy green edge on open shoulder, crisp feathery crest on pitch/barrel
    float lipWarp = noise(vec2(worldZ * 0.24 - uTime * 0.3, u * 10.0 - uTime * 1.4));
    float lipWeb = lacyFoamWeb(vec2(worldZ * 0.36 - uTime * 0.4, u * 7.2 - uTime * 1.35));
    float lipEdge = mix(0.93, 0.67, clamp(vBarrel * 0.65 + vPitch * 0.58 + vSurge * 0.14, 0.0, 1.15)) - lipWarp * 0.11;
    float lipCrest = smoothstep(lipEdge, lipEdge + 0.09, u) * smoothstep(0.16, 0.62, vBarrel + vPitch + vCollapse * 0.55);
    float lipFeather = smoothstep(lipEdge - 0.12, lipEdge + 0.06, u) * lipWeb * (0.35 + 0.65 * (vBarrel + vPitch));

    // Delicate stretched foam veins swept down behind the pitching lip (lacy cobwebs, not blobs!)
    float veinField = lacyFoamWeb(vec2(worldZ * 0.28 + u * 1.4 - uTime * 0.28, u * 4.8 - uTime * 0.65));
    float veinMask =
      smoothstep(0.26, 0.82, u) *
      smoothstep(0.45, 0.85, veinField) *
      (vPitch * 0.48 + vBarrel * 0.34);

    // Dynamic whitewater soup avalanche behind peelZ: crisp bright foam crest + lacy aqua apron
    float soupWeb = lacyFoamWeb(vec2(worldZ * 0.42 - uTime * 0.85, u * 8.2 + uTime * 1.25));
    float soupCore = smoothstep(mix(0.84, 0.26, vCollapse) - soupWeb * 0.16, mix(0.92, 0.34, vCollapse), u) * smoothstep(0.16, 0.48, vCollapse);
    float soupApron = smoothstep(mix(0.76, 0.10, vCollapse) - soupWeb * 0.18, mix(0.86, 0.22, vCollapse), u) * soupWeb * smoothstep(0.12, 0.42, vCollapse);
    vec3 soupCol = mix(foamAqua, foamWhite, clamp(soupCore * 0.9 + smoothstep(0.45, 0.92, soupWeb) * 0.55 + u * 0.22, 0.0, 1.0));

    // Ultra-delicate trough webbing near the outer ocean seam
    float troughWeb = lacyFoamWeb(vec2(worldZ * 0.22, u * 5.0 - uTime * 0.3)) * (1.0 - smoothstep(0.0, 0.22, u));
    float troughFoam = smoothstep(0.62, 0.95, troughWeb) * (0.12 + 0.18 * vCollapse);

    float totalFoam = clamp(
      lipCrest * 0.92 + lipFeather * 0.62 + veinMask * 0.42 + troughFoam,
      0.0,
      1.0
    );
    vec3 foamTint = mix(foamAqua, foamWhite, clamp(lipCrest * 0.85 + smoothstep(0.5, 0.9, lipWeb) * 0.45, 0.0, 1.0));
    vec3 finalColor = mix(liquidColor, foamTint, totalFoam);
    finalColor = mix(finalColor, soupCol, clamp(max(soupCore * 0.92, soupApron * 0.72), 0.0, 0.94));

    // Smooth color/reflection match at u = 0 seam with outerOcean
    float seamBlend = 1.0 - smoothstep(0.0, 0.075, u);
    vec3 seamWater = mix(uDeepColor * vec3(0.76, 0.94, 1.08), uMidColor, 0.12) * (0.78 + 0.28 * ndl);
    seamWater = mix(seamWater, skyRefl, clamp(fresnel * 0.62, 0.0, 0.62));
    seamWater += uSunColor * (specBroad + specSharp * 0.8);
    finalColor = mix(finalColor, seamWater, seamBlend * 0.72);

    // Blend seamlessly into sunlit horizon atmosphere fog
    float fogFactor = smoothstep(38.0, 118.0, distCam);
    finalColor = mix(finalColor, uFogColor, fogFactor * 0.94);

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

const OUTER_OCEAN_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;

  attribute float aSeamFactor; // 1.0 at x = WAVE_SEAM_X, 0.0 at far left horizon

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vSeamFactor;

  float getTroughMeanderX(float worldZ, float t, float swellBoost) {
    float amp = 1.0 + swellBoost * 0.34;
    return (
      sin(worldZ * 0.037 + t * 0.22) * 1.15 +
      sin(worldZ * 0.019 - t * 0.14 + 1.4) * 0.72 +
      cos(worldZ * 0.061 + t * 0.31) * 0.28
    ) * amp;
  }

  float sampleOuterSwellHeight(float x, float worldZ, float t, float swellBoost) {
    float swellScale = 1.0 + swellBoost * 0.5;
    // Strong onshore swell train marching toward the breaking wave (+X)
    float train = sin(x * 0.115 - t * 2.05 + worldZ * 0.025) * 0.24;
    float g1 = sin(x * 0.088 + worldZ * 0.068 - t * 1.55) * 0.22;
    float g2 = sin(x * 0.052 - worldZ * 0.112 + t * 1.18 + 1.7) * 0.18;
    float g3 = cos(x * 0.173 + worldZ * 0.149 - t * 2.35 + 0.6) * 0.10;
    float raw = (train + g1 + g2 + g3) * swellScale;
    float crest = pow(max(0.0, raw * 0.9 + 0.5), 1.38) - 0.5;
    return -0.06 + raw * 0.72 + (crest - raw) * 0.24;
  }

  void main() {
    float worldZ = position.z - uTravel;
    float meander = getTroughMeanderX(worldZ, uTime, uSwellBoost);

    // Seamless curve matching waveMesh u = 0 right edge, decaying far out to sea
    float x = position.x + meander * aSeamFactor;

    // Gentle extra lateral Gerstner sway away from the exact seam so crests feel alive
    float innerMask = 1.0 - smoothstep(0.75, 1.0, aSeamFactor);
    float gSwayX = (
      cos(x * 0.115 - uTime * 2.05 + worldZ * 0.025) * 0.24 +
      cos(x * 0.088 + worldZ * 0.068 - uTime * 1.55) * 0.22 +
      cos(x * 0.052 - worldZ * 0.112 + uTime * 1.18 + 1.7) * 0.16
    ) * (1.0 + uSwellBoost * 0.45) * innerMask;
    x += gSwayX;

    float y = sampleOuterSwellHeight(x, worldZ, uTime, uSwellBoost);

    // Finite-difference normal for crisp specular sparkles across rolling swells
    float eps = 0.65;
    float yx = sampleOuterSwellHeight(x + eps, worldZ, uTime, uSwellBoost);
    float yz = sampleOuterSwellHeight(x, worldZ - eps, uTime, uSwellBoost);
    vec3 n = normalize(vec3(y - yx, eps, yz - y));

    vWorldPos = vec3(x, y, position.z);
    vNormal = n;
    vWaveHeight = y;
    vSeamFactor = aSeamFactor;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const OUTER_OCEAN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;
  uniform vec3 uSunDir;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uFogColor;
  uniform vec3 uSunColor;
  uniform vec3 uMintColor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vSeamFactor;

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

  float outerRipple(vec2 p, float t) {
    float r1 = sin(p.x * 1.4 + p.y * 0.65 - t * 1.8) * 0.32;
    float r2 = sin(p.x * 0.78 - p.y * 1.85 + t * 1.45 + 1.2) * 0.24;
    float r3 = cos(p.x * 2.35 + p.y * 1.9 - t * 2.6 + 0.5) * 0.14;
    float r4 = noise(p * 0.85 + vec2(-t * 0.25, t * 0.18)) * 0.38;
    return r1 + r2 + r3 + r4;
  }

  vec3 sampleSky(vec3 dir) {
    float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.45, 0.95, h));
    float sunAmt = max(0.0, dot(normalize(dir), normalize(uSunDir)));
    sky += uSunColor * (pow(sunAmt, 10.0) * 0.28 + pow(sunAmt, 96.0) * 0.95);
    return sky;
  }

  void main() {
    float worldZ = vWorldPos.z - uTravel;
    float distCam = length(cameraPosition.xz - vWorldPos.xz);
    float detailFade = 1.0 - smoothstep(26.0, 110.0, distCam);

    // Multi-scale liquid capillary micro-normal perturbation (zero flat gray blotches!)
    vec2 rp = vec2(vWorldPos.x * 0.55, worldZ * 0.52);
    float eps = 0.22;
    float h0 = outerRipple(rp, uTime);
    float hx = outerRipple(rp + vec2(eps, 0.0), uTime);
    float hz = outerRipple(rp + vec2(0.0, -eps), uTime);
    vec3 baseN = normalize(vNormal);
    vec3 N = normalize(baseN + vec3((h0 - hx) * 0.95 * detailFade, 0.0, (hz - h0) * 0.95 * detailFade));

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);
    vec3 R = reflect(-V, N);

    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.2);
    float ndl = max(0.0, dot(N, L));

    // Clear sunlit tropical ocean body matching waveMesh seam seamlessly
    vec3 farLagoon = uDeepColor * vec3(0.68, 0.88, 1.08);
    vec3 swellTint = mix(farLagoon, uDeepColor * vec3(0.76, 0.94, 1.08), smoothstep(-105.0, -15.0, vWorldPos.x));
    float crestMask = smoothstep(0.08, 0.48, vWaveHeight);
    vec3 base = mix(swellTint, uMidColor * vec3(0.92, 1.06, 1.08), crestMask * (0.28 + 0.14 * uSwellBoost));
    base *= (0.78 + 0.28 * ndl);

    // Crisp Fresnel sky reflection & sparkling directional sun glitter ribbons
    vec3 skyRefl = sampleSky(R);
    vec3 col = mix(base, skyRefl, clamp(fresnel * 0.62, 0.0, 0.64));

    float specBroad = pow(max(0.0, dot(N, H)), 38.0) * 0.10;
    float specSharp = pow(max(0.0, dot(N, H)), 220.0) * 0.78;
    col += uSunColor * (specBroad + specSharp) * (0.68 + 0.40 * detailFade);
    col += uMintColor * crestMask * 0.06;

    // Organic whitecap foam wisps ONLY on peak rolling swells & right beside the breaking wave
    float n1 = noise(vec2(vWorldPos.x * 0.28, worldZ * 0.24 - uTime * 0.24));
    float n2 = noise(vec2(vWorldPos.x * 0.72 + n1 * 1.4, worldZ * 0.65 - uTime * 0.38));
    float organicFroth = smoothstep(0.56, 0.88, n1 * 0.58 + n2 * 0.52);
    float peakCrest = smoothstep(0.32 - uSwellBoost * 0.08, 0.58 - uSwellBoost * 0.08, vWaveHeight);
    float whitecap = peakCrest * organicFroth * (0.28 + 0.34 * uSwellBoost);
    float seamLace = smoothstep(0.90, 1.0, vSeamFactor) * organicFroth * 0.16;
    float foam = clamp(whitecap + seamLace, 0.0, 0.55);
    col = mix(col, vec3(0.96, 0.995, 1.0), foam * detailFade);

    // Smoothly melt into horizon sky fog before far mesh boundaries
    float fogFactor = smoothstep(34.0, 118.0, distCam);
    float edgeFadeZ = smoothstep(-88.0, -135.0, vWorldPos.z);
    float edgeFadeX = smoothstep(-105.0, -175.0, vWorldPos.x);
    float finalFog = clamp(max(fogFactor * 0.96, max(edgeFadeZ, edgeFadeX)), 0.0, 1.0);
    col = mix(col, uFogColor, finalFog);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const FOAM_PUFF_COUNT = 72;
const CHASING_FOAM_COUNT = 60;
const GOD_RAY_COUNT = 4;

export function createWaveVisuals(): WaveVisuals {
  const group = new THREE.Group();

  // ---- Main dynamic wave mesh ----
  const uCount = WAVE_SEGMENTS_U + 1;
  const zCount = WAVE_SEGMENTS_Z + 1;
  const vertCount = uCount * zCount;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const barrelAttr = new Float32Array(vertCount);
  const surgeAttr = new Float32Array(vertCount);
  const pitchAttr = new Float32Array(vertCount);
  const collapseAttr = new Float32Array(vertCount);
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
  geometry.setAttribute('aSurge', new THREE.BufferAttribute(surgeAttr, 1));
  geometry.setAttribute('aPitch', new THREE.BufferAttribute(pitchAttr, 1));
  geometry.setAttribute('aCollapse', new THREE.BufferAttribute(collapseAttr, 1));
  geometry.setIndex(indices);

  const waveMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSwellBoost: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uSkyZenith: { value: new THREE.Color(0x1f8fe3) },
      uSkyHorizon: { value: new THREE.Color(0xc4f5fa) },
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

  // ---- Living segmented outer ocean with Gerstner swells & seamless edge ----
  const oxCount = OUTER_OCEAN_SEGMENTS_X + 1;
  const ozCount = OUTER_OCEAN_SEGMENTS_Z + 1;
  const oVertCount = oxCount * ozCount;
  const oPos = new Float32Array(oVertCount * 3);
  const oSeam = new Float32Array(oVertCount);
  const oIndices: number[] = [];

  for (let iz = 0; iz <= OUTER_OCEAN_SEGMENTS_Z; iz++) {
    const vz = iz / OUTER_OCEAN_SEGMENTS_Z;
    const z = THREE.MathUtils.lerp(OUTER_OCEAN_Z_MAX, OUTER_OCEAN_Z_MIN, vz);
    for (let ix = 0; ix <= OUTER_OCEAN_SEGMENTS_X; ix++) {
      // Concentrate mesh density closer to the breaking wave seam (x = WAVE_SEAM_X)
      const t = ix / OUTER_OCEAN_SEGMENTS_X;
      const eased = 1.0 - Math.pow(1.0 - t, 1.85);
      const x = THREE.MathUtils.lerp(OUTER_OCEAN_MIN_X, WAVE_SEAM_X, eased);
      const idx = iz * oxCount + ix;
      oPos[idx * 3] = x;
      oPos[idx * 3 + 1] = 0;
      oPos[idx * 3 + 2] = z;
      // Exact 1.0 at the seam edge, tapering gently to 0 far out on the horizon
      oSeam[idx] = Math.pow(eased, 1.35);
    }
  }

  for (let iz = 0; iz < OUTER_OCEAN_SEGMENTS_Z; iz++) {
    for (let ix = 0; ix < OUTER_OCEAN_SEGMENTS_X; ix++) {
      const a = iz * oxCount + ix;
      const b = a + 1;
      const c = a + oxCount;
      const d = c + 1;
      // Upward (+Y) winding
      oIndices.push(a, b, c);
      oIndices.push(b, d, c);
    }
  }

  const outerGeo = new THREE.BufferGeometry();
  outerGeo.setAttribute('position', new THREE.BufferAttribute(oPos, 3));
  outerGeo.setAttribute('aSeamFactor', new THREE.BufferAttribute(oSeam, 1));
  outerGeo.setIndex(oIndices);

  const outerMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSwellBoost: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSkyZenith: { value: new THREE.Color(0x1f8fe3) },
      uSkyHorizon: { value: new THREE.Color(0xc4f5fa) },
      uDeepColor: { value: new THREE.Color(0x077fa1) },
      uMidColor: { value: new THREE.Color(0x0ab8b0) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
    },
    vertexShader: OUTER_OCEAN_VERTEX_SHADER,
    fragmentShader: OUTER_OCEAN_FRAGMENT_SHADER,
    side: THREE.FrontSide,
  });

  const outerOcean = new THREE.Mesh(outerGeo, outerMat);
  outerOcean.frustumCulled = false;
  group.add(outerOcean);

  // ---- Soft backlit feathery seafoam plumes (ZERO flat polygons, ZERO gray rock shadows!) ----
  const foamGeo = new THREE.SphereGeometry(1.0, 12, 9);
  const FOAM_CLOUD_VERT = /* glsl */ `
    uniform float uTime;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec3 vLocalPos;

    void main() {
      // Gentle organic billowing displacement per vertex (works cleanly with InstancedMesh)
      float wobble = sin(position.x * 3.1 + uTime * 2.8) * cos(position.z * 2.9 - uTime * 2.3) * 0.14
                   + sin(position.y * 3.7 + uTime * 3.4) * 0.08;
      vec3 displaced = position * (1.0 + wobble);
      vec4 worldPos = modelMatrix * instanceMatrix * vec4(displaced, 1.0);
      vWorldPos = worldPos.xyz;
      vLocalPos = position;
      vNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `;
  const FOAM_CLOUD_FRAG = /* glsl */ `
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uMintColor;
    uniform vec3 uFogColor;
    uniform float uTime;
    uniform float uOpacity;

    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec3 vLocalPos;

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
      vec3 N = normalize(vNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);
      vec3 L = normalize(uSunDir);

      // Soft silhouette fade so overlapping plumes melt seamlessly into continuous spray mist
      float ndv = clamp(dot(N, V), 0.0, 1.0);
      float softEdge = pow(ndv, 2.05);
      float puffNoise = noise(vLocalPos.xz * 2.8 + vec2(uTime * 0.65, -uTime * 0.45));
      float erode = smoothstep(0.20, 0.88, softEdge * 0.92 + puffNoise * 0.38);

      // Pure sunlit snowy ivory crest with delicate backlit aqua bounce underneath (never gray!)
      float topLight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
      float sunWrap = clamp(dot(N, L) * 0.45 + 0.68, 0.0, 1.0);
      vec3 underTint = mix(uMintColor, vec3(0.84, 0.98, 1.0), 0.65);
      vec3 crestTint = mix(vec3(0.96, 0.995, 1.0), uSunColor, 0.14);
      vec3 col = mix(underTint, crestTint, smoothstep(0.22, 0.82, topLight * sunWrap));

      float fogFactor = smoothstep(38.0, 118.0, length(cameraPosition.xz - vWorldPos.xz));
      col = mix(col, uFogColor, fogFactor * 0.88);

      float alpha = erode * uOpacity * (1.0 - fogFactor * 0.55);
      if (alpha < 0.02) discard;
      gl_FragColor = vec4(col, alpha);
    }
  `;

  const foamMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uOpacity: { value: 0.58 },
    },
    vertexShader: FOAM_CLOUD_VERT,
    fragmentShader: FOAM_CLOUD_FRAG,
    transparent: true,
    depthWrite: false,
  });
  const foamRollers = new THREE.InstancedMesh(foamGeo, foamMat, FOAM_PUFF_COUNT);
  foamRollers.frustumCulled = false;
  foamRollers.renderOrder = 3;
  group.add(foamRollers);

  const foamSeeds = Array.from({ length: FOAM_PUFF_COUNT }, (_, i) => ({
    u: 0.85 + (i % 3) * 0.055,
    phase: Math.random() * Math.PI * 2,
    baseScale: 0.62 + Math.random() * 0.58,
    offsetZ: (i / FOAM_PUFF_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  // ---- Soft backlit tumbling whitewater mist behind peelZ ----
  const chaseMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uOpacity: { value: 0.42 },
    },
    vertexShader: FOAM_CLOUD_VERT,
    fragmentShader: FOAM_CLOUD_FRAG,
    transparent: true,
    depthWrite: false,
  });
  const chasingFoam = new THREE.InstancedMesh(foamGeo, chaseMat, CHASING_FOAM_COUNT);
  chasingFoam.frustumCulled = false;
  chasingFoam.renderOrder = 2;
  group.add(chasingFoam);

  const chaseSeeds = Array.from({ length: CHASING_FOAM_COUNT }, (_, i) => ({
    u: 0.14 + (i % 5) * 0.13,
    phase: Math.random() * Math.PI * 2,
    baseScale: 0.62 + Math.random() * 0.68,
    offsetZ: (i / CHASING_FOAM_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  // ---- Soft Additive Cathedral God-Rays streaming down inside curling barrels ----
  const rayGeo = new THREE.PlaneGeometry(3.4, 14.0);
  const rayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0x9ffef5) },
      uTime: { value: 0 },
      uBoost: { value: 0 },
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
      uniform float uBoost;
      varying vec2 vUv;
      void main() {
        float across = sin(vUv.x * 3.14159);
        float vertical = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float shimmer = 0.8 + 0.2 * sin(uTime * 2.2 + vUv.y * 5.0);
        float alpha = pow(across, 2.2) * vertical * (0.16 + 0.05 * uBoost) * shimmer;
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

  // Scratch objects to keep frame loop GC-free
  const tmpPos = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();
  const dummy = new THREE.Object3D();
  const tmpProfile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0 };

  function update(params: WaveEvalParams, theme: AtmosphereTheme) {
    const swellBoost = params.swellBoost ?? 0;
    const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
    const bAttr = geometry.getAttribute('aBarrel') as THREE.BufferAttribute;
    const sAttr = geometry.getAttribute('aSurge') as THREE.BufferAttribute;
    const pAttr = geometry.getAttribute('aPitch') as THREE.BufferAttribute;
    const cAttr = geometry.getAttribute('aCollapse') as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const bArr = bAttr.array as Float32Array;
    const sArr = sAttr.array as Float32Array;
    const pArr = pAttr.array as Float32Array;
    const cArr = cAttr.array as Float32Array;

    for (let iz = 0; iz <= WAVE_SEGMENTS_Z; iz++) {
      const vz = iz / WAVE_SEGMENTS_Z;
      const z = THREE.MathUtils.lerp(WAVE_Z_MAX, WAVE_Z_MIN, vz);
      const surge = getWaveSurgeFactor(z, params.travelDist, params.time, swellBoost);
      getWaveBreakProfile(z, params, tmpProfile);
      for (let iu = 0; iu <= WAVE_SEGMENTS_U; iu++) {
        const u = iu / WAVE_SEGMENTS_U;
        const idx = iz * uCount + iu;
        const bf = sampleWavePoint(u, z, params, tmpPos);
        posArr[idx * 3] = tmpPos.x;
        posArr[idx * 3 + 1] = tmpPos.y;
        posArr[idx * 3 + 2] = tmpPos.z;
        bArr[idx] = bf;
        sArr[idx] = surge;
        pArr[idx] = tmpProfile.pitch;
        cArr[idx] = tmpProfile.collapse;
      }
    }

    posAttr.needsUpdate = true;
    bAttr.needsUpdate = true;
    sAttr.needsUpdate = true;
    pAttr.needsUpdate = true;
    cAttr.needsUpdate = true;
    geometry.computeVertexNormals();

    // Update volumetric lip foam rollers concentrated at pitching lips & curling crests
    const zSpan = WAVE_Z_MAX - WAVE_Z_MIN;
    for (let i = 0; i < FOAM_PUFF_COUNT; i++) {
      const seed = foamSeeds[i];
      const relZ = ((seed.offsetZ + params.travelDist) % zSpan + zSpan) % zSpan;
      const z = WAVE_Z_MIN + relZ;
      getWaveBreakProfile(z, params, tmpProfile);
      const bf = sampleWavePoint(seed.u, z, params, tmpPos);
      const surge = getWaveSurgeFactor(z, params.travelDist, params.time, swellBoost);

      const lipActive = Math.max(bf, tmpProfile.pitch * 1.1, tmpProfile.collapse * 0.72);
      if (lipActive < 0.22) {
        dummy.scale.setScalar(0.001);
        dummy.position.set(tmpPos.x, -5, z);
      } else {
        const pulse = 0.84 + Math.sin(params.time * 4.8 + seed.phase) * 0.19;
        const s =
          seed.baseScale *
          pulse *
          (0.22 + tmpProfile.pitch * 0.65 + bf * 0.48 + surge * 0.18 + swellBoost * 0.14);

        dummy.position.set(
          tmpPos.x + Math.sin(params.time * 3.1 + seed.phase) * 0.22,
          tmpPos.y + Math.cos(params.time * 3.6 + seed.phase) * 0.12 - 0.14,
          z
        );
        dummy.rotation.set(params.time * 0.9 + seed.phase, seed.phase, params.time * 0.6);
        dummy.scale.set(s * 1.38, s * 0.72, s * 1.72);
      }
      dummy.updateMatrix();
      foamRollers.setMatrixAt(i, dummy.matrix);
    }
    foamRollers.instanceMatrix.needsUpdate = true;

    // Update chasing whitewater soup boiling dynamically across collapsed sections behind peelZ
    for (let i = 0; i < CHASING_FOAM_COUNT; i++) {
      const seed = chaseSeeds[i];
      const relZ = ((seed.offsetZ + params.travelDist * 1.06) % zSpan + zSpan) % zSpan;
      const z = WAVE_Z_MIN + relZ;
      getWaveBreakProfile(z, params, tmpProfile);

      const soupActive = Math.max(
        THREE.MathUtils.smoothstep(tmpProfile.collapse, 0.2, 0.78),
        THREE.MathUtils.smoothstep(tmpProfile.barrel, 0.62, 1.02) * (seed.u < 0.34 ? 0.68 : 0.0)
      );
      if (soupActive <= 0.03) {
        dummy.scale.setScalar(0.001);
        dummy.position.set(0, -5, z);
      } else {
        sampleWavePoint(seed.u, z, params, tmpPos);
        sampleWaveNormal(seed.u, z, params, tmpNorm);
        const surge = getWaveSurgeFactor(z, params.travelDist, params.time, swellBoost);
        const boil = 0.8 + Math.sin(params.time * 6.0 + seed.phase) * 0.25;
        const s = seed.baseScale * soupActive * boil * (0.9 + surge * 0.3 + swellBoost * 0.24);
        dummy.position.set(
          tmpPos.x + tmpNorm.x * s * 0.24,
          tmpPos.y + tmpNorm.y * s * 0.20 + 0.04,
          z
        );
        dummy.rotation.set(params.time * 1.3 + seed.phase, seed.phase * 1.4, params.time * 0.8);
        dummy.scale.set(s * 1.55, s * 0.58, s * 1.82);
      }
      dummy.updateMatrix();
      chasingFoam.setMatrixAt(i, dummy.matrix);
    }
    chasingFoam.instanceMatrix.needsUpdate = true;

    // Position God-Rays inside approaching curling barrels
    for (let i = 0; i < GOD_RAY_COUNT; i++) {
      const rayZ = -8 - i * 20;
      const bf = sampleWavePoint(0.56, rayZ, params, tmpPos);
      const ray = godRays[i];
      ray.visible = bf > 0.42;
      if (ray.visible) {
        ray.position.set(tmpPos.x - 1.4, tmpPos.y + 1.8, rayZ);
        ray.scale.setScalar(0.85 + bf * 0.45 + swellBoost * 0.18);
      }
    }

    // Update shader uniforms from dynamic theme & swell state
    waveMaterial.uniforms.uTime.value = params.time;
    waveMaterial.uniforms.uTravel.value = params.travelDist;
    waveMaterial.uniforms.uSwellBoost.value = swellBoost;
    waveMaterial.uniforms.uSunDir.value.copy(theme.sunDir);
    waveMaterial.uniforms.uSunColor.value.copy(theme.sunColor);
    waveMaterial.uniforms.uSkyZenith.value.copy(theme.skyZenith);
    waveMaterial.uniforms.uSkyHorizon.value.copy(theme.skyHorizon);
    waveMaterial.uniforms.uDeepColor.value.copy(theme.waveDeep);
    waveMaterial.uniforms.uMidColor.value.copy(theme.waveMid);
    waveMaterial.uniforms.uGlowColor.value.copy(theme.waveGlow);
    waveMaterial.uniforms.uMintColor.value.copy(theme.waveMint);
    waveMaterial.uniforms.uFogColor.value.copy(theme.fogColor);

    outerMat.uniforms.uTime.value = params.time;
    outerMat.uniforms.uTravel.value = params.travelDist;
    outerMat.uniforms.uSwellBoost.value = swellBoost;
    outerMat.uniforms.uSunDir.value.copy(theme.sunDir);
    outerMat.uniforms.uSkyZenith.value.copy(theme.skyZenith);
    outerMat.uniforms.uSkyHorizon.value.copy(theme.skyHorizon);
    outerMat.uniforms.uDeepColor.value.copy(theme.waveDeep);
    outerMat.uniforms.uMidColor.value.copy(theme.waveMid);
    outerMat.uniforms.uFogColor.value.copy(theme.fogColor);
    outerMat.uniforms.uSunColor.value.copy(theme.sunColor);
    outerMat.uniforms.uMintColor.value.copy(theme.waveMint);

    foamMat.uniforms.uTime.value = params.time;
    foamMat.uniforms.uSunDir.value.copy(theme.sunDir);
    foamMat.uniforms.uSunColor.value.copy(theme.sunColor);
    foamMat.uniforms.uMintColor.value.copy(theme.waveMint);
    foamMat.uniforms.uFogColor.value.copy(theme.fogColor);

    chaseMat.uniforms.uTime.value = params.time;
    chaseMat.uniforms.uSunDir.value.copy(theme.sunDir);
    chaseMat.uniforms.uSunColor.value.copy(theme.sunColor);
    chaseMat.uniforms.uMintColor.value.copy(theme.waveMint);
    chaseMat.uniforms.uFogColor.value.copy(theme.fogColor);

    rayMat.uniforms.uTime.value = params.time;
    rayMat.uniforms.uBoost.value = swellBoost;
    rayMat.uniforms.uColor.value.copy(theme.waveMint);
  }

  function dispose() {
    geometry.dispose();
    waveMaterial.dispose();
    outerGeo.dispose();
    outerMat.dispose();
    foamGeo.dispose();
    foamMat.dispose();
    chaseMat.dispose();
    rayGeo.dispose();
    rayMat.dispose();
  }

  return { group, waveMesh, outerOcean, update, dispose };
}
