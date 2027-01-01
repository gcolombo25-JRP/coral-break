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
  OUTER_SWELL_WAVES,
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
  update: (params: WaveEvalParams, theme: AtmosphereTheme, inBarrelBlend?: number) => void;
  dispose: () => void;
}

const SHARED_SWELL_GLSL = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;
  uniform float uSeamX;
  uniform vec4 uSwell[4];     // xy: dir, z: amplitude, w: wavelength
  uniform vec2 uSwellMeta[4]; // x: steepness, y: speedScale

  const float PI = 3.14159265359;
  const float TWO_PI = 6.28318530718;
  const float GRAVITY = 9.81;

  float getTroughMeanderX(float worldZ, float t, float swellBoost) {
    float amp = 1.0 + swellBoost * 0.34;
    return (
      sin(worldZ * 0.037 + t * 0.22) * 1.15 +
      sin(worldZ * 0.019 - t * 0.14 + 1.4) * 0.72 +
      cos(worldZ * 0.061 + t * 0.31) * 0.28
    ) * amp;
  }

  float sampleOuterSwellHeight(float x, float worldZ, float t, float swellBoost) {
    float swellScale = 0.76 + swellBoost * 0.38;
    float y = 0.0;
    for (int i = 0; i < 4; i++) {
      float wl = max(0.5, uSwell[i].w);
      float k = TWO_PI / wl;
      float c = sqrt(GRAVITY / k) * uSwellMeta[i].y;
      vec2 d = normalize(uSwell[i].xy);
      float q = min(uSwell[i].z, uSwellMeta[i].x / k);
      float f = k * (d.x * x + d.y * worldZ - c * t);
      y += q * sin(f);
    }
    return -0.06 + y * swellScale;
  }
`;

/**
 * GPU vertex shader mirroring `src/game/waveMath.ts` 1:1 (zero CPU vertex loop, zero readback).
 * Static mesh stores parametric `u` in `position.x` and surfer-relative `z` in `position.z`.
 */
const WAVE_VERTEX_SHADER = /* glsl */ `
  uniform float uWaveHeight;
  uniform float uBarrelStrength;
  uniform float uPeelZ;
  uniform float uPeelWidth;
  uniform float uSectionEnergy;
  uniform float uCollapseStrength;
  uniform float uLipWrapScale;

  ${SHARED_SWELL_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;
  varying float vSurge;
  varying float vPitch;
  varying float vCollapse;
  varying float vCurlOn;

  float getWaveSurgeFactor(float z, float travelDist, float t, float swellBoost) {
    float worldZ = z - travelDist;
    float s1 = sin(worldZ * 0.043 - t * 0.58 + 0.9);
    float s2 = cos(worldZ * 0.029 + t * 0.41 - 0.4);
    float s3 = sin(worldZ * 0.0173 - t * 0.26 + 2.3);
    float raw = s1 * 0.46 + s2 * 0.34 + s3 * 0.28 + swellBoost * 0.4;
    return clamp(smoothstep(0.1, 0.9, raw), 0.0, 1.0);
  }

  float getLocalBarrelFactor(float z, float travelDist, float t, float barrelStrength, float swellBoost, float surge) {
    float worldZ = z - travelDist;
    float primary = sin(worldZ * 0.068 - t * 0.34 + 0.6);
    float secondary = sin(worldZ * 0.041 + t * 0.29 + 1.9) * 0.45;
    float harmonic = cos(worldZ * 0.113 - t * 0.22 - 0.7) * 0.26;
    float raw = primary + secondary + harmonic + surge * 0.32;
    float sm = smoothstep(0.08, 0.92, raw);
    return clamp(sm * barrelStrength * (1.0 + swellBoost * 0.18), 0.0, 1.14);
  }

  struct WaveRow {
    float z;
    float worldZ;
    float surge;
    float jack;
    float pitch;
    float collapse;
    float barrel;
    float lipWrap;
    float seamX;
    float seamY;
    float wallMeander;
    float chopAmp;
    float baseHeight;
    float wallCup;
    float spanX;
    float curlOn;
    float archRx;
    float archRy;
    float phiMax;
    float faceMod;
  };

  WaveRow evalRow(float z) {
    WaveRow r;
    r.z = z;
    r.worldZ = z - uTravel;
    r.surge = getWaveSurgeFactor(z, uTravel, uTime, uSwellBoost);

    float dz = z - uPeelZ;
    float worldBf = getLocalBarrelFactor(z, uTravel, uTime, uBarrelStrength, uSwellBoost, r.surge);
    float liveBreath = 0.86 + 0.14 * sin(uTime * 1.45 + z * 0.062);

    float jackArg = (dz + 15.0) / 12.5;
    float jackBell = exp(-jackArg * jackArg);
    r.jack = clamp((jackBell * 0.96 + worldBf * 0.22) * uSectionEnergy * liveBreath, 0.0, 1.25);

    float pitchArg = (dz + 2.0) / max(5.0, uPeelWidth * 0.92);
    float pitchBell = exp(-pitchArg * pitchArg);
    float aheadMask = 1.0 - smoothstep(6.0, 18.0, dz);
    r.pitch = clamp((pitchBell * 0.98 + worldBf * 0.16 * aheadMask) * uSectionEnergy * liveBreath, 0.0, 1.25);

    float behind = smoothstep(1.5, 14.0, dz);
    float secondaryBreak =
      smoothstep(0.84, 1.08, worldBf) * smoothstep(-24.0, -10.0, dz) * 0.30;
    r.collapse = clamp((behind * uCollapseStrength + secondaryBreak) * (0.88 + 0.18 * uSwellBoost), 0.0, 1.0);

    float formationWindow = smoothstep(-30.0, -7.0, dz);
    float decayWindow = 1.0 - smoothstep(4.5, 17.0, dz) * uCollapseStrength * 0.78;
    float dynamicCurl =
      (worldBf * mix(0.08, 0.38, formationWindow) + r.pitch * 0.78 + r.jack * 0.26) *
        decayWindow -
      r.collapse * 0.38;
    r.barrel = clamp(dynamicCurl * uBarrelStrength * (1.0 + uSwellBoost * 0.16), 0.0, 1.15);

    float wrapArg = (dz + 0.5) / max(4.5, uPeelWidth * 0.74);
    float wrapCore = exp(-wrapArg * wrapArg);
    float openMod = 0.84 + 0.16 * sin(r.worldZ * 0.048 - uTime * 0.26 + 0.7);
    float rawWrap =
      (wrapCore * 0.86 + r.barrel * 0.28 * smoothstep(-16.0, -4.0, dz)) *
      uLipWrapScale *
      openMod *
      (1.0 - r.collapse * 0.35);
    r.lipWrap = clamp(rawWrap, 0.0, 1.12);

    float troughMeander = getTroughMeanderX(r.worldZ, uTime, uSwellBoost);
    float liveSway =
      sin(uTime * 0.92 + z * 0.052) * 1.15 + cos(uTime * 0.61 - z * 0.031 + 0.8) * 0.75;
    r.wallMeander = (
      sin(r.worldZ * 0.041 + uTime * 0.34 + 0.3) * 1.85 +
      cos(r.worldZ * 0.023 - uTime * 0.24 + 2.1) * 1.15 +
      sin(r.worldZ * 0.079 - uTime * 0.48 + 0.8) * 0.42 +
      liveSway
    ) * (1.0 + uSwellBoost * 0.28);

    r.seamX = uSeamX + troughMeander;
    r.seamY = sampleOuterSwellHeight(r.seamX, r.worldZ, uTime, uSwellBoost);

    float coprimeHeight =
      sin(r.worldZ * 0.053 - uTime * 0.38 + 0.4) * 0.46 +
      cos(r.worldZ * 0.027 + uTime * 0.26 + 1.3) * 0.36;
    float liveReefPulse = sin(uTime * 0.85 + z * 0.038) * 0.48;
    r.baseHeight =
      uWaveHeight *
        (0.64 +
          0.18 * (uSectionEnergy - 1.0) +
          0.30 * r.jack +
          0.24 * r.pitch +
          0.12 * r.surge -
          0.28 * r.collapse) +
      (coprimeHeight + liveReefPulse) * (1.0 + uSwellBoost * 0.35);

    r.chopAmp = 1.0 + r.surge * 0.38 + uSwellBoost * 0.32 + r.collapse * 0.95 + r.pitch * 0.24;
    r.wallCup = clamp((r.barrel * 0.68 + r.jack * 0.38 + r.surge * 0.10) * (1.0 - r.collapse * 0.68), 0.08, 0.92);
    r.spanX = 16.4 - 2.6 * r.wallCup - 0.5 * r.surge + r.collapse * 2.0;
    float curlSignal = max(r.barrel * 0.74 + r.pitch * 0.42, r.collapse * 0.88);
    r.curlOn = smoothstep(0.16, 0.58, curlSignal);
    r.archRx = mix(0.65, 4.75, clamp(r.barrel * 0.76 + r.pitch * 0.34, 0.0, 1.05)) * (1.0 - r.collapse * 0.44) + r.surge * 0.35;
    r.archRy = mix(0.40, 3.25, clamp(r.barrel * 0.78 + r.jack * 0.24, 0.0, 1.05)) * (1.0 - r.collapse * 0.86) + r.surge * 0.22;
    float phiBase = PI * mix(0.10, 1.36, clamp(r.lipWrap, 0.0, 1.0));
    r.phiMax = mix(phiBase, PI * 0.82, smoothstep(0.25, 0.92, r.collapse));
    r.faceMod = 0.52 + 0.48 * (1.0 - min(r.barrel, 1.0) * 0.22);
    return r;
  }

  vec3 evalRowPoint(float u, WaveRow r) {
    float meanderX = r.seamX + r.wallMeander * smoothstep(0.0, 0.42, u);
    float p1 = r.worldZ * 0.19 + u * 6.0 - uTime * 2.95;
    float p2 = r.worldZ * 0.11 - u * 4.4 + uTime * 2.05 + 1.2;
    float p3 = r.worldZ * 0.31 + u * 8.6 - uTime * 3.85 + 2.6;
    float soupBoil = sin(r.z * 0.55 - uTime * 5.2 + u * 9.5) * r.collapse * 0.26;

    float rippleY = (sin(p1) * 0.23 + cos(p2) * 0.29 + sin(p3) * 0.11) * r.chopAmp + soupBoil;
    float rippleX = (cos(p1) * 0.20 - sin(p2) * 0.23 + cos(p3) * 0.09) * r.chopAmp - soupBoil * 0.6;

    float x = 0.0;
    float y = 0.0;
    float collapsedDrop = r.collapse * smoothstep(0.35, 1.0, u);

    if (u <= 0.68) {
      float t = max(u / 0.68, 0.0);
      float xCurve = mix(t, sin(t * PI * 0.5), r.wallCup);
      float yLin = t > 0.0001 ? pow(t, 1.42) : 0.0;
      float yCurve = mix(yLin, 1.0 - cos(t * PI * 0.5), r.wallCup);
      x = meanderX + r.spanX * xCurve - collapsedDrop * 1.4;
      y = r.seamY * (1.0 - t * 0.72) + r.baseHeight * yCurve - collapsedDrop * 0.85;
    } else {
      float t = clamp((u - 0.68) / 0.32, 0.0, 1.0);
      float spineX = meanderX + r.spanX - r.collapse * 1.4;
      float spineY = r.seamY * 0.28 + r.baseHeight - r.collapse * 0.85;

      // Unbroken green swell crest rounds gently down the back (+X)
      float xBack = spineX + t * 3.4;
      float yBack = spineY + sin(t * PI * 0.72) * 0.55 - t * t * 1.45;

      // C1-continuous elliptical-ballistic arch: NEVER folds backward (+X)!
      float phi = t * r.phiMax;
      float phiC = min(phi, PI);
      float ex = max(0.0, phi - PI);
      float arcX = 1.0 - cos(phiC) + 0.28 * ex * ex;
      float arcY = sin(phiC) - ex - 0.28 * ex * ex;

      float boreSlide = r.collapse * t * 3.8;
      float boreDrop = r.collapse * (0.25 + t * 2.15);
      float xCurl = spineX - arcX * r.archRx - boreSlide;
      float yCurl = spineY + arcY * r.archRy - boreDrop;

      x = mix(xBack, xCurl, r.curlOn);
      y = mix(yBack, yCurl, r.curlOn);
      float floorY = r.collapse > 0.35 ? r.seamY + 0.18 : r.seamY - 0.22;
      y = max(floorY, y);

      // Organic visual-only chandelier scalloping along the overhanging lip tip (low-freq to avoid Nyquist sawtooth)
      float edgeScallop = smoothstep(0.82, 1.0, u) * r.curlOn * clamp(r.barrel + r.pitch * 0.5, 0.0, 1.0);
      float scallop = sin(r.worldZ * 0.28 + uTime * 1.3) * 0.26
                    + cos(r.worldZ * 0.52 - uTime * 1.7 + 1.1) * 0.14;
      y -= scallop * edgeScallop * 0.45;
      x -= scallop * edgeScallop * 0.30;
    }

    float edgeFade = smoothstep(0.0, 0.22, u);
    x += rippleX * edgeFade * r.faceMod;
    y += rippleY * edgeFade * r.faceMod;

    return vec3(x, max(-0.95, y), r.z);
  }

  void main() {
    float u = position.x;
    float z = position.z;

    WaveRow row = evalRow(z);
    WaveRow rowAhead = evalRow(z - 0.38);

    vec3 p0 = evalRowPoint(u, row);
    float duSign = u > 0.985 ? -1.0 : 1.0;
    float uNext = clamp(u + duSign * 0.014, 0.0, 1.0);
    vec3 pu = evalRowPoint(uNext, row);
    vec3 pz = evalRowPoint(u, rowAhead);

    vec3 dU = (pu - p0) * duSign;
    vec3 dZ = pz - p0;
    vec3 n = normalize(cross(dU, dZ));

    vUv = uv;
    vBarrel = row.barrel;
    vSurge = row.surge;
    vPitch = row.pitch;
    vCollapse = row.collapse;
    vCurlOn = row.curlOn;
    vNormal = normalize(mat3(modelMatrix) * n);

    vec4 worldPosition = modelMatrix * vec4(p0, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const WAVE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;
  uniform float uBarrelBlend;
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
  varying float vCurlOn;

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

  float fbm3(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p = rot * p * 2.08 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  // Analytical capillary ripple derivatives (glassy low-freq + choppy high-freq)
  vec2 waveRippleGrad(float u, float worldZ, float t) {
    float a1 = worldZ * 0.85 + u * 2.4 - t * 1.45;
    float a2 = worldZ * 1.65 - u * 3.8 - t * 2.15 + 1.1;
    float a3 = worldZ * 0.52 + u * 16.5 - t * 2.8;
    float c1 = cos(a1) * 0.34;
    float c2 = cos(a2) * 0.20;
    float c3 = cos(a3) * 0.16;
    float dU = c1 * 2.4 - c2 * 3.8 + c3 * 16.5;
    float dZ = c1 * 0.85 + c2 * 1.65 + c3 * 0.52;
    return vec2(dU, dZ);
  }

  // Organic domain-warped seafoam & torn water streaks (replaces periodic cobweb lines)
  float organicFoamPattern(vec2 p) {
    vec2 warp = vec2(
      fbm3(p * 0.85 + vec2(1.7, 9.2)),
      fbm3(p * 0.85 + vec2(8.3, 2.8))
    );
    float clouds = fbm3(p * 1.65 + warp * 1.45);
    // Elongated directional tear streaks flowing across the curling ceiling
    float streaks = fbm3(vec2(p.x * 2.9 + warp.x * 1.1, p.y * 0.72 - warp.y * 0.9));
    float detail = noise(p * 5.2 + warp * 1.2);
    float billow = smoothstep(0.32, 0.80, clouds * 0.62 + streaks * 0.28 + detail * 0.24);
    float aerated = smoothstep(0.46, 0.90, detail * 0.6 + clouds * 0.48);
    return clamp(billow * 0.82 + aerated * 0.30, 0.0, 1.0);
  }

  // Sample procedural sky dome reflection so water reads unmistakably wet & glossy
  vec3 sampleSky(vec3 dir) {
    float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.45, 0.95, h));
    float sunAmt = max(0.0, dot(normalize(dir), normalize(uSunDir)));
    sky += uSunColor * (pow(sunAmt, 10.0) * 0.26 + min(pow(sunAmt, 96.0) * 0.90, 0.78));
    return sky;
  }

  void main() {
    float u = vUv.x;
    float worldZ = vWorldPos.z - uTravel;
    float distCam = length(cameraPosition.xz - vWorldPos.xz);

    float detailFade = 1.0 - smoothstep(26.0, 96.0, distCam);
    float glassyMask = 1.0 - vCollapse * 0.55;
    float innerPocket = smoothstep(0.16, 0.52, u) * vBarrel * (1.0 - smoothstep(0.76, 0.96, u));
    float shoulderMask = (1.0 - smoothstep(0.18, 0.68, vBarrel)) * smoothstep(0.12, 0.72, u);

    // 1. Perturb geometric normal: smooth glassy barrel pocket vs choppy sparkling outer shoulder
    vec3 baseN = normalize(vNormal);
    vec2 rGrad = waveRippleGrad(u, worldZ, uTime);
    vec2 chopGrad = waveRippleGrad(u * 3.8, worldZ * 3.6 + 4.1, uTime * 1.45);
    float ripAmp = (0.042 + 0.015 * vPitch + 0.012 * vSurge) * mix(1.0, 0.26, innerPocket) * detailFade * glassyMask;
    float chopAmp = (0.020 * shoulderMask + 0.011 * smoothstep(0.68, 0.95, u)) * detailFade * glassyMask;

    // Subtle physical upward draw-up suction grooves (normal perturbation + gentle shading)
    float suctionGroove = 0.0;
    float suctionDU = 0.0;
    float suctionDZ = 0.0;
    if (detailFade > 0.02 && u > 0.08 && u < 0.92) {
      float suctionWarp = noise(vec2(worldZ * 0.16, u * 4.4 - uTime * 0.32)) * 1.1;
      float phase1 = worldZ * 0.96 + suctionWarp + u * 2.0 - uTime * 1.05;
      float phase2 = worldZ * 2.35 - u * 3.8 + suctionWarp * 1.4 - uTime * 1.65;
      float gMask = smoothstep(0.08, 0.44, u) * (1.0 - smoothstep(0.76, 0.92, u)) * glassyMask;
      suctionGroove = (sin(phase1) * 0.65 + sin(phase2) * 0.35) * gMask;
      suctionDZ = (cos(phase1) * 0.62 + cos(phase2) * 0.82) * gMask * 0.026 * detailFade;
      suctionDU = (cos(phase1) * 0.22 - cos(phase2) * 0.30) * gMask * 0.016 * detailFade;
    }

    vec3 rawTZ = vec3(0.0, 0.0, -1.0) - baseN * (-baseN.z);
    vec3 tangentZ = normalize(rawTZ + vec3(0.0001, 0.0, 0.0));
    vec3 tangentU = normalize(cross(tangentZ, baseN));
    vec3 N = normalize(
      baseN
      - tangentU * (rGrad.x * ripAmp + chopGrad.x * chopAmp + suctionDU)
      - tangentZ * (rGrad.y * ripAmp * 0.72 + chopGrad.y * chopAmp * 0.85 + suctionDZ)
    );

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);
    vec3 R = reflect(-V, N);

    // 2. Schlick air-water Fresnel (IOR 1.333 -> F0 ≈ 0.02)
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.2);

    // 3. Rich translucent emerald/teal water body + physical groove shading
    float depthHue = smoothstep(0.0, 0.42, u);
    vec3 deepGlass = mix(uDeepColor * vec3(0.74, 0.93, 1.06), uDeepColor, depthHue);
    vec3 midGlass = mix(deepGlass, uMidColor * vec3(0.92, 1.07, 1.07), smoothstep(0.08, 0.56, u));
    vec3 waterBody = mix(midGlass, uGlowColor * vec3(0.92, 1.08, 1.05), smoothstep(0.34, 0.78, u));
    // Troughs of suction grooves darken subtly while ridges catch aqua light
    waterBody *= (1.0 + suctionGroove * 0.055);

    // Normal-aware subsurface scattering: bright translucent emerald-lime/aqua near the thin upper lip
    float sssHeight = smoothstep(0.38, 0.84, u) * (1.0 - smoothstep(0.92, 1.0, u));
    float backLight = pow(max(0.0, dot(V, -L + N * 0.45)), 3.0);
    float thinness = clamp(0.20 + 0.36 * vBarrel + 0.28 * vPitch + 0.12 * uSwellBoost, 0.0, 0.95);
    vec3 sssTint = mix(uGlowColor, mix(uMintColor, vec3(0.74, 1.0, 0.86), 0.38), 0.52);
    waterBody += sssTint * sssHeight * thinness * (0.10 + 0.34 * backLight) * glassyMask;

    // Clean deep translucent teal/sapphire barrel cavity (high contrast against crisp white foam)
    float pocketDepth = smoothstep(0.14, 0.56, u) * vBarrel * (1.0 - smoothstep(0.80, 0.98, u));
    float tubeContrast = 0.46 + 0.36 * uBarrelBlend;
    waterBody = mix(waterBody, uDeepColor * vec3(0.08, 0.38, 0.52), pocketDepth * tubeContrast);

    // Restrained sunlit exit bounce focused at the mouth (-Z) so the tube never turns muddy beige
    float downTube = smoothstep(-2.0, -32.0, worldZ);
    float innerArch = smoothstep(0.28, 0.82, u) * (1.0 - smoothstep(0.88, 1.0, u)) * vBarrel;
    vec3 warmExitTint = mix(uSunColor, vec3(1.0, 0.74, 0.46), 0.38);
    float exitBackGlow = downTube * innerArch * (0.05 + 0.28 * uBarrelBlend);
    waterBody += warmExitTint * exitBackGlow;

    // 4. Sky mirror reflection + dual-lobe specular + crisp pinpoint shoulder glints
    float ndl = max(0.0, dot(N, L));
    vec3 skyRefl = sampleSky(R);
    vec3 liquidColor = waterBody * (0.76 + 0.28 * ndl);
    float skyReflMask = 1.0 - innerArch * uBarrelBlend * 0.48;
    liquidColor = mix(liquidColor, skyRefl, clamp(fresnel * 0.54 * glassyMask * skyReflMask, 0.0, 0.54));

    float ndh = max(0.0, dot(N, H));
    float specBroad = pow(ndh, 48.0) * 0.055;
    float specSharp = min(pow(ndh, 220.0) * 0.48, 0.42);
    float microSpark = smoothstep(0.54, 0.86, noise(vec2(worldZ * 2.2 - uTime * 1.1, u * 26.0)));
    float shoulderGlint = min(pow(ndh, 520.0) * 0.75, 0.55) * microSpark * shoulderMask;
    liquidColor += uSunColor * (specBroad + specSharp + shoulderGlint) * (0.7 + 0.35 * detailFade) * glassyMask;
    liquidColor += uMintColor * pow(1.0 - ndv, 3.0) * smoothstep(0.42, 0.86, u) * (0.14 * (1.0 - uBarrelBlend * 0.35));

    // 5. Crisp luminous whitewater & organic FBM foam webbing (keeps emerald/teal windows inside curling roof!)
    vec3 foamWhite = vec3(0.95, 0.985, 1.0) * (1.0 - uBarrelBlend * 0.06);
    vec3 foamAqua = mix(uMintColor, vec3(0.44, 0.82, 0.90), 0.58);
    // Tiny warm sunlit kiss strictly at the bright exit mouth
    foamWhite = mix(foamWhite, vec3(1.0, 0.92, 0.80), downTube * uBarrelBlend * 0.14);
    vec3 finalColor = liquidColor;

    float lipEdge = mix(0.95, 0.83, clamp(vBarrel * 0.52 + vPitch * 0.46 + vSurge * 0.10, 0.0, 1.0));
    bool nearLip = u > lipEdge - 0.24;
    bool hasSoup = vCollapse > 0.12 && u > mix(0.76, 0.04, vCollapse);
    bool hasTrough = u < 0.22;
    bool hasVein = u > 0.36 && (vPitch + vBarrel) > 0.28;

    if (nearLip || hasSoup || hasTrough || hasVein) {
      float web = organicFoamPattern(vec2(worldZ * 0.36 - uTime * 0.42, u * 6.8 - uTime * 0.95));
      float lipWarp = (web - 0.35) * 0.18;
      // Modulate inner lip crest by FBM so translucent teal water peeks through instead of a solid white slab
      float solidTip = smoothstep(0.91, 0.985, u);
      float innerLace = mix(smoothstep(0.28, 0.82, web), 1.0, solidTip);
      float lipCrest = smoothstep(lipEdge - lipWarp - 0.02, lipEdge - lipWarp + 0.08, u) *
                       smoothstep(0.16, 0.62, vBarrel + vPitch + vCollapse * 0.55) *
                       innerLace;
      float lipFeather = smoothstep(lipEdge - lipWarp - 0.18, lipEdge - lipWarp + 0.03, u) *
                         web * (0.28 + 0.44 * (vBarrel + vPitch)) * (1.0 - solidTip * 0.5);
      float veinMask = smoothstep(0.38, 0.86, u) *
                       smoothstep(0.54, 0.90, web) *
                       (vPitch * 0.24 + vBarrel * 0.16);
      float troughFoam = hasTrough
        ? smoothstep(0.64, 0.95, web) * (1.0 - smoothstep(0.0, 0.22, u)) * (0.14 + 0.18 * vCollapse)
        : 0.0;

      // Translucent foam shadow rim right underneath the lip crest gives thick billowing depth
      float lipUnderShadow = smoothstep(lipEdge - lipWarp - 0.12, lipEdge - lipWarp - 0.01, u) *
                             (1.0 - lipCrest) * smoothstep(0.3, 0.8, vBarrel + vPitch) * 0.26;
      finalColor *= (1.0 - lipUnderShadow);

      float totalFoam = clamp(lipCrest * 0.86 + lipFeather * 0.44 + veinMask * 0.24 + troughFoam, 0.0, 0.92);
      vec3 foamTint = mix(foamAqua, foamWhite, clamp(lipCrest * 0.80 + smoothstep(0.52, 0.92, web) * 0.44, 0.0, 1.0));
      finalColor = mix(finalColor, foamTint, totalFoam);

      if (hasSoup) {
        float soupCore = smoothstep(mix(0.86, 0.30, vCollapse) - web * 0.16, mix(0.94, 0.40, vCollapse), u) *
                         smoothstep(0.16, 0.48, vCollapse);
        float soupApron = smoothstep(mix(0.76, 0.12, vCollapse) - web * 0.18, mix(0.86, 0.24, vCollapse), u) *
                          web * smoothstep(0.12, 0.42, vCollapse);
        vec3 soupCol = mix(foamAqua, foamWhite, clamp(soupCore * 0.88 + smoothstep(0.46, 0.90, web) * 0.48 + u * 0.14, 0.0, 1.0));
        finalColor = mix(finalColor, soupCol, clamp(max(soupCore * 0.90, soupApron * 0.68), 0.0, 0.92));
      }
    }

    // Organic pixel-resolution seafoam feathering along the breaking overhanging lip edge (eliminates hard polygon cutout)
    if (u > 0.90 && vCurlOn > 0.25) {
      float tipT = smoothstep(0.90, 1.0, u);
      float tear = fbm3(vec2(worldZ * 0.52 - uTime * 0.65, u * 11.0 - uTime * 1.35));
      float fineTear = noise(vec2(worldZ * 1.85 - uTime * 1.25, u * 26.0));
      float feather = (1.0 - tipT) + (tear * 0.68 + fineTear * 0.32 - 0.38) * 0.95 * vCurlOn;
      if (feather < 0.30 * tipT) discard;
      float rimBoost = smoothstep(0.48, 0.30, feather / max(0.001, tipT)) * vCurlOn;
      finalColor = mix(finalColor, foamWhite, clamp(rimBoost * 0.85, 0.0, 0.92));
    }

    // Smooth color/reflection/normal match across u = 0 seam with outerOcean (eliminates dark trough crease)
    if (u < 0.22) {
      float seamBlend = 1.0 - smoothstep(0.0, 0.22, u);
      vec3 flatN = normalize(mix(vec3(0.0, 1.0, 0.0), N, smoothstep(0.0, 0.16, u)));
      float seamNdl = max(0.0, dot(flatN, L));
      float seamNdv = clamp(dot(flatN, V), 0.0, 1.0);
      float seamFresnel = 0.02 + 0.98 * pow(1.0 - seamNdv, 4.2);
      vec3 seamSkyRefl = sampleSky(reflect(-V, flatN));
      vec3 farLagoon = uDeepColor * vec3(0.68, 0.88, 1.08);
      vec3 swellTint = mix(farLagoon, uDeepColor * vec3(0.76, 0.94, 1.08), 0.96);
      float crestMask = smoothstep(0.06, 0.44, vWorldPos.y);
      vec3 seamWater = mix(swellTint, uMidColor * vec3(0.92, 1.06, 1.08), crestMask * (0.28 + 0.14 * uSwellBoost));
      seamWater *= (0.78 + 0.28 * seamNdl);
      seamWater = mix(seamWater, seamSkyRefl, clamp(seamFresnel * 0.62, 0.0, 0.64));
      seamWater += uSunColor * (specBroad + specSharp * 0.72);
      seamWater += uMintColor * crestMask * 0.06;
      finalColor = mix(finalColor, seamWater, seamBlend);
    }

    // Blend seamlessly into sunlit horizon atmosphere fog
    float fogFactor = smoothstep(38.0, 118.0, distCam);
    finalColor = mix(finalColor, uFogColor, fogFactor * 0.94);

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

const OUTER_OCEAN_VERTEX_SHADER = /* glsl */ `
  ${SHARED_SWELL_GLSL}

  attribute float aSeamFactor; // 1.0 at x = WAVE_SEAM_X, 0.0 at far left horizon

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vSeamFactor;

  void main() {
    float worldZ = position.z - uTravel;
    float meander = getTroughMeanderX(worldZ, uTime, uSwellBoost);

    // Seamless curve matching waveMesh u = 0 right edge, decaying far out to sea
    float baseX = position.x + meander * aSeamFactor;
    float baseZ = position.z;

    // Dispersion-based 4-wave Gerstner swell + exact analytical tangent/binormal normal
    float swellScale = 0.76 + uSwellBoost * 0.38;
    float innerMask = 1.0 - smoothstep(0.72, 1.0, aSeamFactor);
    float horizScale = 1.85 * swellScale * innerMask;

    vec3 disp = vec3(0.0, -0.06, 0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);

    for (int i = 0; i < 4; i++) {
      float wl = max(0.5, uSwell[i].w);
      float k = TWO_PI / wl;
      float c = sqrt(GRAVITY / k) * uSwellMeta[i].y;
      vec2 d = normalize(uSwell[i].xy);
      float q = min(uSwell[i].z, uSwellMeta[i].x / k);
      float f = k * (d.x * baseX + d.y * worldZ - c * uTime);

      float sinF = sin(f);
      float cosF = cos(f);
      float waY = k * q * swellScale;
      float waH = k * q * horizScale;

      disp.x += d.x * q * cosF * horizScale;
      disp.y += q * sinF * swellScale;
      disp.z += d.y * q * cosF * horizScale;

      tangent += vec3(
        -d.x * d.x * waH * sinF,
        d.x * waY * cosF,
        -d.x * d.y * waH * sinF
      );
      binormal += vec3(
        -d.x * d.y * waH * sinF,
        d.y * waY * cosF,
        -d.y * d.y * waH * sinF
      );
    }

    vec3 worldPos = vec3(baseX + disp.x, disp.y, baseZ + disp.z);
    float skirtDrop = smoothstep(uSeamX + 0.15, uSeamX + 2.2, position.x) * 0.06;
    worldPos.y -= skirtDrop;
    vWorldPos = worldPos;
    vNormal = normalize(cross(binormal, tangent));
    vWaveHeight = disp.y;
    vSeamFactor = aSeamFactor;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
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

  // Analytical outer ripple gradient (no finite-difference 3x sampling!)
  vec2 outerRippleGrad(vec2 p, float t) {
    float a1 = p.x * 1.4 + p.y * 0.65 - t * 1.8;
    float a2 = p.x * 0.78 - p.y * 1.85 + t * 1.45 + 1.2;
    float a3 = p.x * 2.35 + p.y * 1.9 - t * 2.6 + 0.5;
    float c1 = cos(a1) * 0.32;
    float c2 = cos(a2) * 0.24;
    float s3 = -sin(a3) * 0.14;
    return vec2(
      c1 * 1.4 + c2 * 0.78 + s3 * 2.35,
      c1 * 0.65 - c2 * 1.85 + s3 * 1.9
    );
  }

  vec3 sampleSky(vec3 dir) {
    float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.45, 0.95, h));
    float sunAmt = max(0.0, dot(normalize(dir), normalize(uSunDir)));
    sky += uSunColor * (pow(sunAmt, 10.0) * 0.28 + min(pow(sunAmt, 96.0) * 0.95, 0.82));
    return sky;
  }

  void main() {
    float worldZ = vWorldPos.z - uTravel;
    float distCam = length(cameraPosition.xz - vWorldPos.xz);
    float detailFade = 1.0 - smoothstep(26.0, 110.0, distCam);

    vec2 rp = vec2(vWorldPos.x * 0.55, worldZ * 0.52);
    vec2 rGrad = outerRippleGrad(rp, uTime);
    vec3 baseN = normalize(vNormal);
    vec3 N = normalize(baseN + vec3(-rGrad.x * 0.095 * detailFade, 0.0, rGrad.y * 0.095 * detailFade));

    vec3 L = normalize(uSunDir);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);
    vec3 R = reflect(-V, N);

    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.2);
    float ndl = max(0.0, dot(N, L));

    vec3 farLagoon = uDeepColor * vec3(0.68, 0.88, 1.08);
    vec3 swellTint = mix(farLagoon, uDeepColor * vec3(0.76, 0.94, 1.08), smoothstep(-105.0, -15.0, vWorldPos.x));
    float crestMask = smoothstep(0.06, 0.44, vWaveHeight);
    vec3 base = mix(swellTint, uMidColor * vec3(0.92, 1.06, 1.08), crestMask * (0.28 + 0.14 * uSwellBoost));
    base *= (0.78 + 0.28 * ndl);

    vec3 skyRefl = sampleSky(R);
    vec3 col = mix(base, skyRefl, clamp(fresnel * 0.62, 0.0, 0.64));

    float specBroad = pow(max(0.0, dot(N, H)), 38.0) * 0.10;
    float specSharp = min(pow(max(0.0, dot(N, H)), 180.0) * 0.78, 0.75);
    col += uSunColor * (specBroad + specSharp) * (0.68 + 0.40 * detailFade);
    col += uMintColor * crestMask * 0.06;

    // Noise-gated whitecap wisps only where peak crests or seam lace can appear
    float peakCrest = smoothstep(0.28 - uSwellBoost * 0.08, 0.54 - uSwellBoost * 0.08, vWaveHeight);
    float seamMask = smoothstep(0.90, 1.0, vSeamFactor);
    if (detailFade > 0.02 && (peakCrest > 0.005 || seamMask > 0.005)) {
      float n1 = noise(vec2(vWorldPos.x * 0.28, worldZ * 0.24 - uTime * 0.24));
      float n2 = noise(vec2(vWorldPos.x * 0.72 + n1 * 1.4, worldZ * 0.65 - uTime * 0.38));
      float organicFroth = smoothstep(0.56, 0.88, n1 * 0.58 + n2 * 0.52);
      float whitecap = peakCrest * organicFroth * (0.28 + 0.34 * uSwellBoost);
      float seamLace = seamMask * organicFroth * 0.16;
      float foam = clamp(whitecap + seamLace, 0.0, 0.55);
      col = mix(col, vec3(0.96, 0.995, 1.0), foam * detailFade);
    }

    float fogFactor = smoothstep(34.0, 118.0, distCam);
    float edgeFadeZ = smoothstep(-88.0, -135.0, vWorldPos.z);
    float edgeFadeX = smoothstep(-105.0, -175.0, vWorldPos.x);
    float finalFog = clamp(max(fogFactor * 0.96, max(edgeFadeZ, edgeFadeX)), 0.0, 1.0);
    col = mix(col, uFogColor, finalFog);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const FOAM_PUFF_COUNT = 64;
const CHASING_FOAM_COUNT = 36;
const FOAM_BALL_COUNT = 26;
const GOD_RAY_COUNT = 4;

export function createWaveVisuals(): WaveVisuals {
  const group = new THREE.Group();

  const swellUniform = OUTER_SWELL_WAVES.map(
    (w) => new THREE.Vector4(w.dirX, w.dirZ, w.amplitude, w.wavelength)
  );
  const swellMetaUniform = OUTER_SWELL_WAVES.map(
    (w) => new THREE.Vector2(w.steepness, w.speedScale)
  );

  // ---- Main dynamic wave mesh (static parametric grid, GPU vertex displaced!) ----
  const uCount = WAVE_SEGMENTS_U + 1;
  const zCount = WAVE_SEGMENTS_Z + 1;
  const vertCount = uCount * zCount;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  for (let iz = 0; iz <= WAVE_SEGMENTS_Z; iz++) {
    const vz = iz / WAVE_SEGMENTS_Z;
    // Concentrate Z vertices near the surfer & active pitching zone (z ≈ 24..-30)
    const easedZ = Math.pow(vz, 1.3);
    const z = THREE.MathUtils.lerp(WAVE_Z_MAX, WAVE_Z_MIN, easedZ);
    for (let iu = 0; iu <= WAVE_SEGMENTS_U; iu++) {
      const vu = iu / WAVE_SEGMENTS_U;
      // Concentrate ~50% of U columns across the steep curling lip (u ∈ [0.64, 1.0]) without altering physics mapping
      const easedU = 1.0 - Math.pow(1.0 - vu, 1.48);
      const idx = iz * uCount + iu;
      positions[idx * 3] = easedU;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = easedU;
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
  geometry.setIndex(indices);

  const waveMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSwellBoost: { value: 0 },
      uBarrelBlend: { value: 0 },
      uSeamX: { value: WAVE_SEAM_X },
      uSwell: { value: swellUniform },
      uSwellMeta: { value: swellMetaUniform },
      uWaveHeight: { value: 5.8 },
      uBarrelStrength: { value: 0.96 },
      uPeelZ: { value: 9.0 },
      uPeelWidth: { value: 11.5 },
      uSectionEnergy: { value: 1.0 },
      uCollapseStrength: { value: 0.85 },
      uLipWrapScale: { value: 1.0 },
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

  // ---- Living segmented outer ocean with dispersion Gerstner swells & seamless edge ----
  const oxCount = OUTER_OCEAN_SEGMENTS_X + 1;
  const ozCount = OUTER_OCEAN_SEGMENTS_Z + 1;
  const oVertCount = oxCount * ozCount;
  const oPos = new Float32Array(oVertCount * 3);
  const oSeam = new Float32Array(oVertCount);
  const oIndices: number[] = [];

  for (let iz = 0; iz <= OUTER_OCEAN_SEGMENTS_Z; iz++) {
    const vz = iz / OUTER_OCEAN_SEGMENTS_Z;
    const easedZ = Math.pow(vz, 1.24);
    const z = THREE.MathUtils.lerp(OUTER_OCEAN_Z_MAX, OUTER_OCEAN_Z_MIN, easedZ);
    for (let ix = 0; ix <= OUTER_OCEAN_SEGMENTS_X; ix++) {
      const t = ix / OUTER_OCEAN_SEGMENTS_X;
      const eased = 1.0 - Math.pow(1.0 - t, 1.85);
      // Slight 1.8m overlap under waveMesh u=0 prevents T-junction sky pinholes along the S-curve
      const x = THREE.MathUtils.lerp(OUTER_OCEAN_MIN_X, WAVE_SEAM_X + 1.8, eased);
      const idx = iz * oxCount + ix;
      oPos[idx * 3] = x;
      oPos[idx * 3 + 1] = 0;
      oPos[idx * 3 + 2] = z;
      oSeam[idx] = Math.pow(eased, 1.35);
    }
  }

  for (let iz = 0; iz < OUTER_OCEAN_SEGMENTS_Z; iz++) {
    for (let ix = 0; ix < OUTER_OCEAN_SEGMENTS_X; ix++) {
      const a = iz * oxCount + ix;
      const b = a + 1;
      const c = a + oxCount;
      const d = c + 1;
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
      uSeamX: { value: WAVE_SEAM_X },
      uSwell: { value: swellUniform },
      uSwellMeta: { value: swellMetaUniform },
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

  // ---- Soft backlit feathery seafoam plumes (optimized SphereGeometry(1,8,6), zero noise/discard) ----
  const foamGeo = new THREE.SphereGeometry(1.0, 8, 6);
  const FOAM_CLOUD_VERT = /* glsl */ `
    uniform float uTime;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vShimmer;

    void main() {
      float wobble = sin(position.x * 3.1 + uTime * 2.8) * cos(position.z * 2.9 - uTime * 2.3) * 0.14
                   + sin(position.y * 3.7 + uTime * 3.4) * 0.08;
      vec3 displaced = position * (1.0 + wobble);
      vec4 worldPos = modelMatrix * instanceMatrix * vec4(displaced, 1.0);
      vWorldPos = worldPos.xyz;
      vNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
      vShimmer = 0.88 + 0.12 * sin(position.x * 4.2 + position.z * 3.6 + uTime * 2.4);
      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `;
  const FOAM_CLOUD_FRAG = /* glsl */ `
    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uMintColor;
    uniform vec3 uFogColor;
    uniform float uOpacity;

    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying float vShimmer;

    void main() {
      vec3 N = normalize(vNormal);
      vec3 V = normalize(cameraPosition - vWorldPos);
      vec3 L = normalize(uSunDir);

      float ndv = clamp(dot(N, V), 0.0, 1.0);
      float softEdge = pow(ndv, 1.95) * vShimmer;

      float topLight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
      float sunWrap = clamp(dot(N, L) * 0.45 + 0.68, 0.0, 1.0);
      vec3 underTint = mix(uMintColor, vec3(0.84, 0.98, 1.0), 0.65);
      vec3 crestTint = mix(vec3(0.96, 0.995, 1.0), uSunColor, 0.14);
      vec3 col = mix(underTint, crestTint, smoothstep(0.22, 0.82, topLight * sunWrap));

      float fogFactor = smoothstep(38.0, 118.0, length(cameraPosition.xz - vWorldPos.xz));
      col = mix(col, uFogColor, fogFactor * 0.88);

      float alpha = smoothstep(0.08, 0.78, softEdge) * uOpacity * (1.0 - fogFactor * 0.55);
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
      uOpacity: { value: 0.48 },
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
    u: 0.86 + (i % 4) * 0.045,
    phase: Math.random() * Math.PI * 2,
    baseScale: 0.56 + Math.random() * 0.48,
    offsetZ: (i / FOAM_PUFF_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  const chaseMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uOpacity: { value: 0.40 },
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
    baseScale: 0.54 + Math.random() * 0.46,
    offsetZ: (i / CHASING_FOAM_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  // Churning inner-barrel "foam ball" where the throwing lip slams into the flat trough
  const foamBallMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uOpacity: { value: 0.50 },
    },
    vertexShader: FOAM_CLOUD_VERT,
    fragmentShader: FOAM_CLOUD_FRAG,
    transparent: true,
    depthWrite: false,
  });
  const foamBalls = new THREE.InstancedMesh(foamGeo, foamBallMat, FOAM_BALL_COUNT);
  foamBalls.frustumCulled = false;
  foamBalls.renderOrder = 3;
  group.add(foamBalls);

  const foamBallSeeds = Array.from({ length: FOAM_BALL_COUNT }, (_, i) => ({
    u: i % 2 === 0 ? 0.96 + (i % 3) * 0.018 : 0.10 + (i % 4) * 0.045,
    phase: Math.random() * Math.PI * 2,
    baseScale: 0.72 + Math.random() * 0.52,
    offsetZ: (i / FOAM_BALL_COUNT) * (WAVE_Z_MAX - WAVE_Z_MIN),
  }));

  // ---- Volumetric Cathedral God-Rays streaming softly through barrel mist ----
  const rayGeo = new THREE.PlaneGeometry(5.2, 16.0);
  const rayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0x9ffef5) },
      uExitColor: { value: new THREE.Color(0xffe1b4) },
      uTime: { value: 0 },
      uBoost: { value: 0 },
      uBarrelBlend: { value: 0 },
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
      uniform vec3 uExitColor;
      uniform float uTime;
      uniform float uBoost;
      uniform float uBarrelBlend;
      varying vec2 vUv;
      void main() {
        float across = sin(vUv.x * 3.14159);
        float shafts = 0.72 + 0.28 * sin(vUv.x * 11.0 + uTime * 0.85) * sin(vUv.x * 5.0 - uTime * 0.5);
        float vertical = smoothstep(0.0, 0.34, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float shimmer = 0.86 + 0.14 * sin(uTime * 1.9 + vUv.y * 4.5 + vUv.x * 3.0);
        vec3 col = mix(uColor, uExitColor, smoothstep(0.32, 0.92, vUv.y) * (0.38 + 0.26 * uBarrelBlend));
        float strength = 0.068 + 0.025 * uBoost + 0.095 * uBarrelBlend;
        float alpha = pow(across, 2.2) * shafts * vertical * strength * shimmer;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const godRays: THREE.Mesh[] = [];
  for (let i = 0; i < GOD_RAY_COUNT; i++) {
    const m = new THREE.Mesh(rayGeo, rayMat);
    m.rotation.z = 0.46 + (i % 2) * 0.1;
    m.rotation.y = -0.28 - (i % 3) * 0.07;
    godRays.push(m);
    group.add(m);
  }

  // ---- Soft misty "Eye of the Barrel" atmospheric light bloom (no hard starburst spikes) ----
  const exitFlareGeo = new THREE.PlaneGeometry(26.0, 21.0);
  const exitFlareMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uCoreColor: { value: new THREE.Color(0xfff1d4) },
      uHaloColor: { value: new THREE.Color(0xffcca0) },
      uMintColor: { value: new THREE.Color(0x88f8ec) },
      uTime: { value: 0 },
      uIntensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uCoreColor;
      uniform vec3 uHaloColor;
      uniform vec3 uMintColor;
      uniform float uTime;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - vec2(0.5)) * 2.0;
        p.y *= 1.15;
        float r = length(p);

        // Smooth atmospheric mist glow concentrated near the barrel mouth opening
        float core = exp(-r * r * 5.2);
        float halo = exp(-r * r * 1.9) * (1.0 - smoothstep(0.68, 1.0, r));

        // Very soft diagonal sunlight haze drifting across upper-right mist (replaces spiky star rays)
        float diag = p.x * 0.58 + p.y * 0.81;
        float crossDiag = -p.x * 0.81 + p.y * 0.58;
        float mistBand = exp(-crossDiag * crossDiag * 3.8) * smoothstep(-0.35, 0.55, diag)
                       * (0.85 + 0.15 * sin(crossDiag * 6.5 + uTime * 0.6));
        float radialFade = 1.0 - smoothstep(0.28, 0.98, r);
        float haze = mistBand * radialFade;

        vec3 col = uCoreColor * (core * 0.56)
                 + uHaloColor * (halo * 0.30 + haze * 0.28)
                 + uMintColor * (halo * 0.18 + haze * 0.14);
        float alpha = (core * 0.38 + halo * 0.22 + haze * 0.20) * uIntensity;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  const exitFlare = new THREE.Mesh(exitFlareGeo, exitFlareMat);
  exitFlare.renderOrder = 3;
  group.add(exitFlare);

  // Scratch objects to keep frame loop GC-free
  const tmpPos = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();
  const dummy = new THREE.Object3D();
  const tmpProfile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0, lipWrap: 0 };

  function update(params: WaveEvalParams, theme: AtmosphereTheme, inBarrelBlend = 0) {
    const swellBoost = params.swellBoost ?? 0;

    // Update GPU wave & outer ocean uniforms (zero CPU vertex loop, zero buffer upload!)
    waveMaterial.uniforms.uTime.value = params.time;
    waveMaterial.uniforms.uTravel.value = params.travelDist;
    waveMaterial.uniforms.uSwellBoost.value = swellBoost;
    waveMaterial.uniforms.uBarrelBlend.value = inBarrelBlend;
    waveMaterial.uniforms.uWaveHeight.value = params.waveHeight;
    waveMaterial.uniforms.uBarrelStrength.value = params.barrelStrength;
    waveMaterial.uniforms.uPeelZ.value = params.peelZ ?? 9.0;
    waveMaterial.uniforms.uPeelWidth.value = params.peelWidth ?? 11.5;
    waveMaterial.uniforms.uSectionEnergy.value = params.sectionEnergy ?? 1.0;
    waveMaterial.uniforms.uCollapseStrength.value = params.collapseStrength ?? 0.85;
    waveMaterial.uniforms.uLipWrapScale.value = params.lipWrapScale ?? 1.0;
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

    // Update lush volumetric lip foam plumes rising along pitching lips & curling crests
    const zSpan = WAVE_Z_MAX - WAVE_Z_MIN;
    for (let i = 0; i < FOAM_PUFF_COUNT; i++) {
      const seed = foamSeeds[i];
      const relZ = ((seed.offsetZ + params.travelDist) % zSpan + zSpan) % zSpan;
      const z = WAVE_Z_MIN + relZ;
      getWaveBreakProfile(z, params, tmpProfile);

      const lipActive = Math.max(tmpProfile.barrel, tmpProfile.pitch * 1.1, tmpProfile.collapse * 0.72);
      if (lipActive < 0.26) {
        dummy.scale.setScalar(0.001);
        dummy.position.set(0, -10, z);
      } else {
        const bf = sampleWavePoint(seed.u, z, params, tmpPos);
        const surge = getWaveSurgeFactor(z, params.travelDist, params.time, swellBoost);
        const pulse = 0.84 + Math.sin(params.time * 4.8 + seed.phase) * 0.19;
        const activeFade = THREE.MathUtils.smoothstep(lipActive, 0.24, 0.65);
        const s =
          seed.baseScale *
          pulse *
          activeFade *
          (0.26 + tmpProfile.pitch * 0.72 + bf * 0.56 + surge * 0.20 + swellBoost * 0.16);

        dummy.position.set(
          tmpPos.x + Math.sin(params.time * 3.1 + seed.phase) * 0.24,
          tmpPos.y + Math.cos(params.time * 3.6 + seed.phase) * 0.16 + 0.14,
          z
        );
        dummy.rotation.set(params.time * 0.9 + seed.phase, seed.phase, params.time * 0.6);
        dummy.scale.set(s * 1.56, s * 0.96, s * 1.92);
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
        dummy.position.set(0, -10, z);
      } else {
        sampleWavePoint(seed.u, z, params, tmpPos);
        sampleWaveNormal(seed.u, z, params, tmpNorm);
        const surge = getWaveSurgeFactor(z, params.travelDist, params.time, swellBoost);
        const boil = 0.8 + Math.sin(params.time * 6.0 + seed.phase) * 0.25;
        const s = seed.baseScale * soupActive * boil * (0.9 + surge * 0.3 + swellBoost * 0.24);
        dummy.position.set(
          tmpPos.x + tmpNorm.x * s * 0.24,
          tmpPos.y + tmpNorm.y * s * 0.2 + 0.04,
          z
        );
        dummy.rotation.set(params.time * 1.3 + seed.phase, seed.phase * 1.4, params.time * 0.8);
        dummy.scale.set(s * 1.62, s * 0.6, s * 1.9);
      }
      dummy.updateMatrix();
      chasingFoam.setMatrixAt(i, dummy.matrix);
    }
    chasingFoam.instanceMatrix.needsUpdate = true;

    // Update billowing inner-barrel foam ball at lip impact line & lower left wall
    for (let i = 0; i < FOAM_BALL_COUNT; i++) {
      const seed = foamBallSeeds[i];
      const relZ = ((seed.offsetZ + params.travelDist * 1.03) % zSpan + zSpan) % zSpan;
      const z = WAVE_Z_MIN + relZ;
      getWaveBreakProfile(z, params, tmpProfile);

      const impactActive =
        seed.u < 0.5
          ? Math.max(
              THREE.MathUtils.smoothstep(tmpProfile.lipWrap, 0.72, 1.05) *
                THREE.MathUtils.smoothstep(tmpProfile.barrel, 0.45, 0.9),
              THREE.MathUtils.smoothstep(tmpProfile.collapse, 0.22, 0.68) * 0.88
            )
          : Math.max(
              THREE.MathUtils.smoothstep(tmpProfile.barrel, 0.4, 0.88),
              THREE.MathUtils.smoothstep(tmpProfile.pitch, 0.35, 0.85) * 0.85,
              THREE.MathUtils.smoothstep(tmpProfile.collapse, 0.22, 0.68) * 0.85
            );
      if (impactActive < 0.08) {
        dummy.scale.setScalar(0.001);
        dummy.position.set(0, -10, z);
      } else {
        sampleWavePoint(seed.u, z, params, tmpPos);
        const boil = 0.84 + Math.sin(params.time * 5.2 + seed.phase) * 0.22;
        const s = seed.baseScale * impactActive * boil * (0.85 + swellBoost * 0.22);
        dummy.position.set(
          tmpPos.x - 0.35 + Math.cos(params.time * 2.6 + seed.phase) * 0.3,
          Math.max(0.15, tmpPos.y + Math.sin(params.time * 3.2 + seed.phase) * 0.22),
          z
        );
        dummy.rotation.set(params.time * 1.1 + seed.phase, seed.phase, params.time * 0.7);
        dummy.scale.set(s * 1.65, s * 1.08, s * 1.95);
      }
      dummy.updateMatrix();
      foamBalls.setMatrixAt(i, dummy.matrix);
    }
    foamBalls.instanceMatrix.needsUpdate = true;

    // Position God-Rays slicing diagonally across the dark inner barrel arch
    for (let i = 0; i < GOD_RAY_COUNT; i++) {
      const rayZ = -6 - i * 12;
      const bf = sampleWavePoint(0.48, rayZ, params, tmpPos);
      const ray = godRays[i];
      ray.visible = bf > 0.30 || inBarrelBlend > 0.10;
      if (ray.visible) {
        ray.position.set(tmpPos.x - 1.8, tmpPos.y + 2.2, rayZ);
        const s = 0.92 + bf * 0.48 + swellBoost * 0.18 + inBarrelBlend * 0.32;
        ray.scale.set(s, s * 1.12, 1);
      }
    }

    // Position soft misty "Eye of the Barrel" exit glow inside the hollow mouth opening
    const exitZ = -18;
    const exitBf = sampleWavePoint(0.38, exitZ, params, tmpPos);
    const flareStrength = THREE.MathUtils.clamp(
      THREE.MathUtils.smoothstep(exitBf, 0.28, 0.86) * 0.30 + inBarrelBlend * 0.68,
      0,
      0.85
    );
    exitFlare.visible = flareStrength > 0.02;
    if (exitFlare.visible) {
      exitFlare.position.set(tmpPos.x - 2.0, Math.max(2.6, tmpPos.y + 1.6), exitZ);
      const flareScale = 0.92 + swellBoost * 0.12 + inBarrelBlend * 0.30;
      exitFlare.scale.set(flareScale, flareScale, 1);
      exitFlareMat.uniforms.uTime.value = params.time;
      exitFlareMat.uniforms.uIntensity.value = flareStrength;
      exitFlareMat.uniforms.uCoreColor.value.setRGB(1.0, 0.94, 0.82);
      exitFlareMat.uniforms.uHaloColor.value.setRGB(1.0, 0.78, 0.60);
      exitFlareMat.uniforms.uMintColor.value.copy(theme.waveMint);
    }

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

    foamBallMat.uniforms.uTime.value = params.time;
    foamBallMat.uniforms.uSunDir.value.copy(theme.sunDir);
    foamBallMat.uniforms.uSunColor.value.copy(theme.sunColor);
    foamBallMat.uniforms.uMintColor.value.copy(theme.waveMint);
    foamBallMat.uniforms.uFogColor.value.copy(theme.fogColor);

    rayMat.uniforms.uTime.value = params.time;
    rayMat.uniforms.uBoost.value = swellBoost;
    rayMat.uniforms.uBarrelBlend.value = inBarrelBlend;
    rayMat.uniforms.uColor.value.copy(theme.waveMint);
    rayMat.uniforms.uExitColor.value.setRGB(
      Math.min(1, theme.sunColor.r * 0.86 + 0.14),
      Math.min(1, theme.sunColor.g * 0.82 + 0.12),
      Math.min(1, theme.sunColor.b * 0.72 + 0.10)
    );
  }

  function dispose() {
    geometry.dispose();
    waveMaterial.dispose();
    outerGeo.dispose();
    outerMat.dispose();
    foamGeo.dispose();
    foamMat.dispose();
    chaseMat.dispose();
    foamBallMat.dispose();
    rayGeo.dispose();
    rayMat.dispose();
    exitFlareGeo.dispose();
    exitFlareMat.dispose();
  }

  return { group, waveMesh, outerOcean, update, dispose };
}
