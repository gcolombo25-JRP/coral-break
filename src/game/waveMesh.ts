import * as THREE from 'three';
import {
  BACK_OCEAN_MAX_X,
  BACK_OCEAN_SEGMENTS_X,
  BACK_OCEAN_SEGMENTS_Z,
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
import { createWaveNoiseTexture } from './noiseTexture';
import {
  OUTER_SWELL_WAVES,
  sampleWavePoint,
  type WaveEvalParams,
} from './waveMath';
import type { AtmosphereTheme } from './themes';

export interface WaveVisuals {
  group: THREE.Group;
  waveMesh: THREE.Mesh;
  outerOcean: THREE.Mesh;
  backOcean: THREE.Mesh;
  noiseTexture: THREE.DataTexture;
  setQuality: (opts: {
    foamPrimaryCount: number;
    foamChaseCount: number;
    detailScale: number;
    effectsEnabled: boolean;
  }) => void;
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

  vec3 sampleOuterSwellNormal(float x, float worldZ, float t, float swellBoost) {
    float swellScale = 0.76 + swellBoost * 0.38;
    float dydx = 0.0;
    float dydz = 0.0;
    for (int i = 0; i < 4; i++) {
      float wl = max(0.5, uSwell[i].w);
      float k = TWO_PI / wl;
      float c = sqrt(GRAVITY / k) * uSwellMeta[i].y;
      vec2 d = normalize(uSwell[i].xy);
      float q = min(uSwell[i].z, uSwellMeta[i].x / k);
      float f = k * (d.x * x + d.y * worldZ - c * t);
      float waY = k * q * swellScale * cos(f);
      dydx += d.x * waY;
      dydz += d.y * waY;
    }
    return normalize(vec3(-dydx, 1.0, -dydz));
  }
`;

const SHARED_OUTER_RIPPLE_GLSL = /* glsl */ `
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
`;

const SHARED_FRACTAL_SPLASH_GLSL = /* glsl */ `
  // Multi-scale domain-warped ridged multifractal + Worley cellular splash foam (world-space continuous)
  vec2 evalFractalSplashFoam(vec2 worldXZ, float t) {
    vec2 w1 = texture2D(uNoise, worldXZ * vec2(0.085, 0.075) + vec2(0.13, -t * 0.08)).rg - 0.5;
    vec2 w2 = texture2D(uNoise, worldXZ * vec2(0.23, 0.20) + w1 * 0.42 + vec2(-t * 0.11, t * 0.09)).gb - 0.5;
    vec2 p = worldXZ * vec2(0.16, 0.14) + w1 * 0.52 + w2 * 0.24;

    vec4 nA = texture2D(uNoise, p + vec2(-t * 0.14, -t * 0.07));
    vec4 nB = texture2D(uNoise, p * 2.35 - w2 * 0.35 + vec2(t * 0.19, -t * 0.15));

    float ridge = 1.0 - abs(nA.g * 2.0 - 1.0);
    float fbm = nA.r * 0.52 + nB.g * 0.30 + nB.a * 0.18;
    float lace = clamp(nA.b * 0.58 + nB.b * 0.42, 0.0, 1.0);
    float core = smoothstep(0.32, 0.76, fbm * 0.56 + ridge * 0.44 + nB.a * 0.16);
    float web = smoothstep(0.36, 0.84, lace * 0.62 + ridge * 0.38);
    return vec2(core, web);
  }
`;

/**
 * Shared GPU wave evaluation chunk mirroring `src/game/waveMath.ts` 1:1.
 * Used by both the main wave vertex shader and the GPU-driven volumetric foam shader.
 */
const WAVE_CORE_GLSL = /* glsl */ `
  uniform float uWaveHeight;
  uniform float uBarrelStrength;
  uniform float uPeelZ;
  uniform float uPeelWidth;
  uniform float uSectionEnergy;
  uniform float uCollapseStrength;
  uniform float uLipWrapScale;
  uniform float uLifeAmp;
  uniform float uBarrelPinch;
  uniform float uBarrelClose;

  ${SHARED_SWELL_GLSL}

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
    float env;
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
    float closeK;
    float faceMod;
  };

  WaveRow evalRow(float z) {
    WaveRow r;
    r.z = z;
    r.worldZ = z - uTravel;

    float safeLifeAmp = clamp(uLifeAmp, 0.0, 1.0);
    float safePinch = clamp(uBarrelPinch, 0.0, 1.0);
    float birth = smoothstep(-95.0, -52.0, z);
    r.env = birth * safeLifeAmp;
    float jackEnv = smoothstep(0.14, 0.55, r.env);
    float cupEnv = smoothstep(0.15, 0.65, r.env);
    float curlEnv = smoothstep(0.32, 0.72, r.env);
    float collapseEnv = smoothstep(0.08, 0.45, r.env);

    r.surge = getWaveSurgeFactor(z, uTravel, uTime, uSwellBoost);

    float dz = z - uPeelZ;
    float worldBf = getLocalBarrelFactor(z, uTravel, uTime, uBarrelStrength, uSwellBoost, r.surge);
    float liveBreath = 0.86 + 0.14 * sin(uTime * 1.45 + z * 0.062);

    float jackArg = (dz + 15.0) / 12.5;
    float jackBell = exp(-jackArg * jackArg);
    float rawJack = clamp((jackBell * 0.96 + worldBf * 0.22) * uSectionEnergy * liveBreath, 0.0, 1.25);
    r.jack = rawJack * jackEnv;

    float pitchArg = (dz + 2.0) / max(5.0, uPeelWidth * 0.92);
    float pitchBell = exp(-pitchArg * pitchArg);
    float aheadMask = 1.0 - smoothstep(6.0, 18.0, dz);
    float rawPitch = clamp((pitchBell * 0.98 + worldBf * 0.16 * aheadMask) * uSectionEnergy * liveBreath, 0.0, 1.25);
    r.pitch = rawPitch * curlEnv;

    float behind = smoothstep(1.5, 14.0, dz);
    float secondaryBreak =
      smoothstep(0.84, 1.08, worldBf) * smoothstep(-24.0, -10.0, dz) * 0.30;
    float rawCollapse = clamp((behind * uCollapseStrength + secondaryBreak) * (0.88 + 0.18 * uSwellBoost), 0.0, 1.0);
    r.collapse = rawCollapse * collapseEnv;

    float formationWindow = smoothstep(-30.0, -7.0, dz);
    float decayWindow = 1.0 - smoothstep(4.5, 17.0, dz) * uCollapseStrength * 0.78;
    float dynamicCurl =
      (worldBf * mix(0.08, 0.38, formationWindow) + rawPitch * 0.78 + rawJack * 0.26) *
        decayWindow -
      rawCollapse * 0.38;
    r.barrel = clamp(dynamicCurl * uBarrelStrength * (1.0 + uSwellBoost * 0.16), 0.0, 1.15) * curlEnv;

    float wrapArg = (dz + 0.5) / max(4.5, uPeelWidth * 0.74);
    float wrapCore = exp(-wrapArg * wrapArg);
    float openMod = 0.84 + 0.16 * sin(r.worldZ * 0.048 - uTime * 0.26 + 0.7);
    float rawWrap =
      (wrapCore * 0.86 + r.barrel * 0.28 * smoothstep(-16.0, -4.0, dz)) *
      uLipWrapScale *
      openMod *
      (1.0 - rawCollapse * 0.35);
    r.lipWrap = clamp((rawWrap + safePinch * 0.24 * (1.0 - rawCollapse)) * curlEnv, 0.0, 1.24);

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
    float rawBaseHeight =
      uWaveHeight *
        (0.64 +
          0.18 * (uSectionEnergy - 1.0) +
          0.30 * r.jack +
          0.24 * r.pitch +
          0.12 * r.surge -
          0.28 * r.collapse) +
      (coprimeHeight + liveReefPulse) * (1.0 + uSwellBoost * 0.35);
    r.baseHeight = rawBaseHeight * r.env;

    float rawChopAmp = 1.0 + r.surge * 0.38 + uSwellBoost * 0.32 + r.collapse * 0.95 + r.pitch * 0.24;
    r.chopAmp = mix(0.55, rawChopAmp, r.env);
    float rawWallCup = clamp((r.barrel * 0.68 + r.jack * 0.38 + r.surge * 0.10) * (1.0 - r.collapse * 0.68), 0.08, 0.92);
    r.wallCup = rawWallCup * cupEnv;
    r.spanX = 16.4 - 2.6 * r.wallCup - 0.5 * r.surge + r.collapse * 2.0;
    float curlSignal = max(r.barrel * 0.74 + r.pitch * 0.42, r.collapse * 0.88);
    r.curlOn = smoothstep(0.16, 0.58, curlSignal) * curlEnv;
    float rawArchRx = mix(0.65, 4.75, clamp(r.barrel * 0.76 + r.pitch * 0.34, 0.0, 1.05)) * (1.0 - r.collapse * 0.44) + r.surge * 0.35;
    r.archRx = rawArchRx * mix(0.35, 1.0, r.env) * (1.0 - safePinch * 0.24);
    float rawArchRy = mix(0.40, 3.25, clamp(r.barrel * 0.78 + r.jack * 0.24, 0.0, 1.05)) * (1.0 - r.collapse * 0.86) + r.surge * 0.22;
    r.archRy = rawArchRy * r.env * (1.0 - safePinch * 0.30);
    float phiBase = PI * mix(0.10, 1.36, clamp(r.lipWrap, 0.0, 1.15));
    r.closeK = clamp(uBarrelClose, 0.0, 1.0) * smoothstep(0.35, 0.9, r.lipWrap) * (1.0 - smoothstep(0.25, 0.92, r.collapse));
    float phiWrapped = max(phiBase, mix(phiBase, PI * 1.58, r.closeK));
    r.phiMax = mix(phiWrapped, PI * 0.82, smoothstep(0.25, 0.92, r.collapse));
    r.faceMod = 0.52 + 0.48 * (1.0 - min(r.barrel, 1.0) * 0.22);
    return r;
  }

  vec3 evalRowPoint(float u, WaveRow r, bool applyScallop) {
    float meanderX = r.seamX + r.wallMeander * smoothstep(0.0, 0.42, u);
    float p1 = r.worldZ * 0.19 + u * 6.0 - uTime * 2.95;
    float p2 = r.worldZ * 0.11 - u * 4.4 + uTime * 2.05 + 1.2;
    float p3 = r.worldZ * 0.31 + u * 8.6 - uTime * 3.85 + 2.6;
    float soupBoil = sin(r.z * 0.55 - uTime * 5.2 + u * 9.5) * r.collapse * 0.26;

    float rippleY = (sin(p1) * 0.23 + cos(p2) * 0.29 + sin(p3) * 0.11) * r.chopAmp + soupBoil;
    float rippleX = (cos(p1) * 0.20 - sin(p2) * 0.23 + cos(p3) * 0.09) * r.chopAmp - soupBoil * 0.6;

    float x = 0.0;
    float y = 0.0;
    bool hitFloor = false;
    float env = r.env;
    float collapsedDrop = r.collapse * smoothstep(0.35, 1.0, u);

    if (u <= 0.68) {
      float t = max(u / 0.68, 0.0);
      float xCurve = mix(t, sin(t * PI * 0.5), r.wallCup);
      float yLin = t > 0.0001 ? pow(t, 1.42) : 0.0;
      float yCurve = mix(yLin, 1.0 - cos(t * PI * 0.5), r.wallCup);
      x = meanderX + r.spanX * xCurve - collapsedDrop * 1.4 * env;
      y = r.seamY * (1.0 - t * 0.72 * env) + r.baseHeight * yCurve - collapsedDrop * 0.85 * env;
    } else {
      float t = clamp((u - 0.68) / 0.32, 0.0, 1.0);
      float spineX = meanderX + r.spanX - r.collapse * 1.4 * env;
      float spineY = r.seamY * (1.0 - 0.72 * env) + r.baseHeight - r.collapse * 0.85 * env;

      // Unbroken green swell crest rounds smoothly down the back (+X) to back-ocean sea level
      float xBack = spineX + t * 7.5;
      float yBack = mix(spineY, r.seamY, pow(max(t, 0.0001), 1.35)) + sin(t * PI) * 0.42 * env;

      // C1-continuous elliptical-ballistic arch: NEVER folds backward (+X)!
      float phi = t * r.phiMax;
      float phiC = min(phi, PI);
      float ex = max(0.0, phi - PI);
      float arcX = 1.0 - cos(phiC) + (0.28 - 0.14 * r.closeK) * ex * ex;
      float arcY = sin(phiC) - ex * (1.0 + 0.6 * r.closeK) - 0.28 * ex * ex;

      float boreSlide = r.collapse * t * 3.8;
      float boreDrop = r.collapse * (0.25 + t * 2.15) * env;
      float xCurl = spineX - arcX * r.archRx - boreSlide;
      float yCurl = spineY + arcY * r.archRy - boreDrop;

      x = mix(xBack, xCurl, r.curlOn);
      y = mix(yBack, yCurl, r.curlOn);
      float floorY = r.collapse > 0.35 ? r.seamY + 0.18 * env : r.seamY - 0.04;
      float rawAbove = y - floorY;
      hitFloor = rawAbove < 0.0;

      // Visual-only C1 splash apron flare + 4-octave ridged fractal scalloping on falling lip
      if (applyScallop) {
        float knee = 0.42;
        float softAbove = rawAbove > -knee * 3.0
          ? 0.5 * (rawAbove + sqrt(rawAbove * rawAbove + knee * knee))
          : 0.0;
        float plunge = clamp(-rawAbove, 0.0, 2.2) * r.curlOn;
        float impactZone = smoothstep(0.95, 0.0, rawAbove) * smoothstep(0.84, 1.0, u) * r.curlOn;

        float f1 = sin(r.worldZ * 0.29 + uTime * 1.35);
        float f2 = cos(r.worldZ * 0.67 - uTime * 1.95 + 1.1);
        float f3 = sin(r.worldZ * 1.43 + u * 9.0 - uTime * 2.85 + 2.4);
        float f4 = cos(r.worldZ * 2.91 - u * 15.0 + uTime * 4.10 + 0.7);
        float fracFbm = f1 * 0.44 + f2 * 0.28 + f3 * 0.18 + f4 * 0.10;
        float fracRidge = 1.0 - abs(f2 * 0.58 + f3 * 0.42);

        float pinchThick = 1.0 + clamp(uBarrelPinch, 0.0, 1.0) * 0.65;
        float edgeScallop = smoothstep(0.80, 1.0, u) * r.curlOn * clamp(r.barrel + r.pitch * 0.5, 0.0, 1.0);

        // Outward (-X) splash flare breaks vertical wall into uneven fractal splash tongues
        float apronFlare = (plunge * 0.74 + impactZone * (0.34 + 0.56 * fracRidge)) * (0.45 + 0.55 * r.closeK);
        x -= apronFlare + fracFbm * edgeScallop * 0.44 * pinchThick;

        float airScallop = (1.0 - impactZone * 0.72) * (fracFbm * 0.66 + (fracRidge - 0.5) * 0.28) * edgeScallop * pinchThick;
        float splashCrown = impactZone * (0.10 + 0.28 * fracRidge * (0.4 + 0.6 * r.closeK));
        y = max(floorY - 0.03, floorY + softAbove - airScallop + splashCrown);
      } else {
        y = max(floorY, y);
      }
    }

    float backEdgeFade = 1.0 - smoothstep(0.82, 1.0, u) * (1.0 - r.curlOn);
    float floorRippleFade = (u > 0.68 && hitFloor) ? 0.25 : 1.0;
    float edgeFade = smoothstep(0.0, 0.22, u) * backEdgeFade * floorRippleFade;
    x += rippleX * edgeFade * r.faceMod * max(0.15, env);
    y += rippleY * edgeFade * r.faceMod * env;

    return vec3(x, max(-0.95, y), r.z);
  }
`;

/**
 * GPU vertex shader mirroring `src/game/waveMath.ts` 1:1 (zero CPU vertex loop, zero readback).
 * Static mesh stores parametric `u` in `position.x` and surfer-relative `z` in `position.z`.
 */
const WAVE_VERTEX_SHADER = /* glsl */ `
  ${WAVE_CORE_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec2 vUv;
  varying float vBarrel;
  varying float vSurge;
  varying float vPitch;
  varying float vCollapse;
  varying float vCurlOn;
  varying float vCloseK;
  varying float vEnv;
  varying vec3 vSeamNormal;
  varying vec3 vTouchdown;

  void main() {
    float u = position.x;
    float z = position.z;

    WaveRow row = evalRow(z);
    WaveRow rowAhead = evalRow(z - 0.38);

    vec3 p0 = evalRowPoint(u, row, true);
    float duSign = u > 0.985 ? -1.0 : 1.0;
    float uNext = clamp(u + duSign * 0.014, 0.0, 1.0);
    vec3 pu = evalRowPoint(uNext, row, true);
    vec3 pz = evalRowPoint(u, rowAhead, true);

    vec3 dU = (pu - p0) * duSign;
    vec3 dZ = pz - p0;
    vec3 n = normalize(cross(dU, dZ));

    vUv = uv;
    vBarrel = row.barrel;
    vSurge = row.surge;
    vPitch = row.pitch;
    vCollapse = row.collapse;
    vCurlOn = row.curlOn;
    vCloseK = row.closeK;
    vEnv = row.env;
    vNormal = normalize(mat3(modelMatrix) * n);
    vSeamNormal = sampleOuterSwellNormal(p0.x, row.worldZ, uTime, uSwellBoost);

    vec3 tipPt = evalRowPoint(0.99, row, false);
    float floorY = row.collapse > 0.35 ? row.seamY + 0.18 * row.env : row.seamY - 0.04;
    float zBoundsMask = smoothstep(-94.0, -86.0, z) * (1.0 - smoothstep(18.0, 23.5, z));
    float lipTouch = (1.0 - smoothstep(0.05, 1.45, tipPt.y - floorY))
                   * row.curlOn
                   * smoothstep(0.20, 0.62, row.barrel + row.pitch * 0.6 + row.collapse * 0.5);
    float collapseTrail = smoothstep(0.32, 0.85, row.collapse) * 0.88;
    float tipTouch = max(lipTouch, collapseTrail) * zBoundsMask;
    float anchorX = mix(tipPt.x, row.seamX + 1.2, collapseTrail * 0.55);
    vTouchdown = vec3(anchorX, tipTouch, floorY);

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
  uniform float uLifeFoam;
  uniform float uBarrelPhase;
  uniform float uBarrelPinch;
  uniform float uBarrelSpit;
  uniform float uBarrelCeilingRib;
  uniform float uDetailScale;
  uniform sampler2D uNoise;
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
  varying float vCloseK;
  varying float vEnv;
  varying vec3 vSeamNormal;
  varying vec3 vTouchdown;

  ${SHARED_OUTER_RIPPLE_GLSL}
  ${SHARED_FRACTAL_SPLASH_GLSL}

  // Domain-warped ridged multifractal waterfall streaks on the curling lip curtain
  vec2 evalFractalCurtain(float u, float worldZ, float t) {
    vec2 uv1 = vec2(worldZ * 0.28, u * 2.4 - t * 1.15);
    vec2 warp = (texture2D(uNoise, uv1 * 0.45 + vec2(0.19, -t * 0.22)).rg - 0.5) * 0.42;
    vec4 s1 = texture2D(uNoise, uv1 + warp);
    vec4 s2 = texture2D(uNoise, vec2(worldZ * 0.74, u * 5.2 - t * 1.85) - warp * 0.65);
    float ridge1 = 1.0 - abs(s1.g * 2.0 - 1.0);
    float ridge2 = 1.0 - abs(s2.r * 2.0 - 1.0);
    float jets = smoothstep(0.22, 0.88, clamp(ridge1 * 0.58 + ridge2 * 0.42, 0.0, 1.0));
    float froth = smoothstep(0.30, 0.84, s1.b * 0.46 + s2.b * 0.34 + s2.a * 0.32);
    return vec2(jets, froth);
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

  // Baked RGBA domain-warped seafoam & torn water streaks (2-3 fetches replace 13+ procedural noise() calls)
  float organicFoamPattern(vec2 p) {
    vec2 warp = texture2D(uNoise, p * 0.21 + vec2(0.17, 0.31)).rg;
    vec4 base = texture2D(uNoise, p * 0.41 + warp * 0.36);
    float streaks = texture2D(uNoise, vec2(p.x * 0.72 + warp.x * 0.28, p.y * 0.19 - warp.y * 0.22)).g;
    float clouds = base.r * 0.62 + base.g * 0.38;
    float billow = smoothstep(0.32, 0.80, clouds * 0.62 + streaks * 0.28 + base.a * 0.22);
    float aerated = smoothstep(0.46, 0.90, base.a * 0.60 + clouds * 0.48);
    return clamp(billow * 0.82 + aerated * 0.30, 0.0, 1.0);
  }

  // Sample procedural sky dome reflection so water reads unmistakably wet & glossy
  vec3 sampleSky(vec3 dir) {
    float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.45, 0.95, h));
    float sunAmt = max(0.0, dot(normalize(dir), normalize(uSunDir)));
    sky += uSunColor * (pow(sunAmt, 10.0) * 0.28 + min(pow(sunAmt, 96.0) * 0.95, 0.82));
    return sky;
  }

  void main() {
    float u = vUv.x;
    float worldZ = vWorldPos.z - uTravel;
    float distCam = length(cameraPosition.xz - vWorldPos.xz);

    float detailFade = 1.0 - smoothstep(26.0 * uDetailScale, 110.0 * uDetailScale, distCam);
    float glassyMask = 1.0 - vCollapse * 0.55;
    float innerPocket = smoothstep(0.16, 0.52, u) * vBarrel * (1.0 - smoothstep(0.76, 0.96, u));
    float shoulderMask = (1.0 - smoothstep(0.18, 0.68, vBarrel)) * smoothstep(0.12, 0.72, u);
    float safePinch = clamp(uBarrelPinch, 0.0, 1.0);
    float safeSpit = clamp(uBarrelSpit, 0.0, 1.0);
    float safePhase = clamp(uBarrelPhase, 0.0, 1.0);

    // 1. Perturb geometric normal: smooth glassy barrel pocket vs choppy sparkling outer shoulder
    float insideMask = gl_FrontFacing ? 0.0 : 1.0;
    vec3 baseN = gl_FrontFacing ? -normalize(vNormal) : normalize(vNormal);
    vec2 rGrad = waveRippleGrad(u, worldZ, uTime);
    vec2 chopGrad = waveRippleGrad(u * 3.8, worldZ * 3.6 + 4.1, uTime * 1.45);
    float ripAmp = (0.042 + 0.015 * vPitch + 0.012 * vSurge) * mix(1.0, 0.26, innerPocket) * detailFade * glassyMask;
    float chopAmp = (0.020 * shoulderMask + 0.011 * smoothstep(0.68, 0.95, u)) * detailFade * glassyMask;

    // Physical upward draw-up suction grooves + enhanced barrel ceiling longitudinal suction ribs
    float suctionGroove = 0.0;
    float suctionDU = 0.0;
    float suctionDZ = 0.0;
    if (detailFade > 0.02 && u > 0.08 && u < 0.92) {
      float suctionWarp = texture2D(uNoise, vec2(worldZ * 0.045, u * 0.85 - uTime * 0.08)).a * 1.1;
      float phase1 = worldZ * 0.96 + suctionWarp + u * 2.0 - uTime * 1.05;
      float phase2 = worldZ * 2.35 - u * 3.8 + suctionWarp * 1.4 - uTime * 1.65;
      float gMask = smoothstep(0.08, 0.44, u) * (1.0 - smoothstep(0.76, 0.92, u)) * glassyMask;
      float ribBoost = 1.0 + vBarrel * clamp(uBarrelCeilingRib, 0.0, 1.0) * 1.15;
      suctionGroove = (sin(phase1) * 0.65 + sin(phase2) * 0.35) * gMask * ribBoost;
      suctionDZ = (cos(phase1) * 0.62 + cos(phase2) * 0.82) * gMask * 0.026 * ribBoost * detailFade;
      suctionDU = (cos(phase1) * 0.22 - cos(phase2) * 0.30) * gMask * 0.016 * ribBoost * detailFade;

      // Curved overhead ceiling flow ribs inside hollow barrels
      float ceilMask = smoothstep(0.46, 0.72, u) * (1.0 - smoothstep(0.88, 0.96, u)) * smoothstep(0.28, 0.72, vBarrel) * glassyMask;
      if (ceilMask > 0.01) {
        float cPhase = worldZ * 1.85 + u * 11.5 - uTime * 2.1 + suctionWarp * 0.7;
        float ribStrength = clamp(uBarrelCeilingRib, 0.0, 1.0) * (0.65 + 0.35 * safePhase);
        suctionGroove += sin(cPhase) * ceilMask * 0.55 * ribStrength;
        suctionDZ += cos(cPhase) * ceilMask * 0.032 * ribStrength * detailFade;
        suctionDU += cos(cPhase) * ceilMask * 0.014 * ribStrength * detailFade;
      }
    }

    vec2 curtainFrac = (u > 0.74 && vCurlOn > 0.15) ? evalFractalCurtain(u, worldZ, uTime) : vec2(0.5, 0.5);
    float curtainRidgeDZ = (u > 0.78 && vCurlOn > 0.20)
      ? (curtainFrac.x - 0.5) * 0.11 * smoothstep(0.78, 0.94, u) * vCurlOn * detailFade
      : 0.0;

    vec3 rawTZ = vec3(0.0, 0.0, -1.0) - baseN * (-baseN.z);
    vec3 tangentZ = normalize(rawTZ + vec3(0.0001, 0.0, 0.0));
    vec3 tangentU = normalize(cross(tangentZ, baseN));
    vec3 N = normalize(
      baseN
      - tangentU * (rGrad.x * ripAmp + chopGrad.x * chopAmp + suctionDU)
      - tangentZ * (rGrad.y * ripAmp * 0.72 + chopGrad.y * chopAmp * 0.85 + suctionDZ + curtainRidgeDZ)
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
    waterBody *= (1.0 + suctionGroove * 0.062);

    // Normal-aware subsurface scattering: bright translucent emerald-lime/jade near thin upper lip & barrel ceiling
    float sssHeight = smoothstep(0.38, 0.84, u) * (1.0 - smoothstep(0.92, 1.0, u));
    float ceilSss = smoothstep(0.58, 0.84, u) * (1.0 - smoothstep(0.86, 0.97, u)) * (0.28 * safePhase + 0.22 * safeSpit);
    float backLight = pow(max(0.0, dot(V, -L + N * 0.45)), 3.0);
    float thinness = clamp(0.20 + 0.36 * vBarrel + 0.28 * vPitch + 0.12 * uSwellBoost, 0.0, 0.95);
    vec3 sssTint = mix(uGlowColor, mix(uMintColor, vec3(0.68, 1.0, 0.84), 0.44), 0.55);
    waterBody += sssTint * (sssHeight * thinness * (0.10 + 0.34 * backLight) + ceilSss) * glassyMask;

    // Clean deep translucent teal/sapphire barrel cavity (deepens smoothly during tube pinch)
    float pocketDepth = smoothstep(0.14, 0.56, u) * vBarrel * (1.0 - smoothstep(0.80, 0.98, u)) * insideMask;
    float tubeContrast = 0.46 + 0.36 * uBarrelBlend + 0.14 * safePinch;
    waterBody = mix(waterBody, uDeepColor * vec3(0.07, 0.34, 0.48), clamp(pocketDepth * tubeContrast, 0.0, 0.88));

    // Soft domain-warped underwater caustic veins strictly inside hollow barrels
    float barrelPresence = smoothstep(0.54, 0.92, vBarrel) * (0.22 + 0.78 * max(safePhase, uBarrelBlend)) * insideMask;
    if (detailFade > 0.02 && barrelPresence > 0.01 && u > 0.16 && u < 0.56) {
      float causticMask = smoothstep(0.16, 0.30, u) * (1.0 - smoothstep(0.42, 0.56, u))
                        * barrelPresence * (1.0 - vCollapse * 0.78) * detailFade;
      vec2 cWarp = (texture2D(uNoise, vec2(worldZ * 0.06, u * 0.9 - uTime * 0.08)).rg - 0.5) * 0.28;
      float c1 = texture2D(uNoise, vec2(worldZ * 0.12 - uTime * 0.16, u * 1.5 - uTime * 0.28) + cWarp).b;
      float c2 = texture2D(uNoise, vec2(worldZ * 0.18 + uTime * 0.09, u * 2.1 - uTime * 0.20) - cWarp * 0.7).b;
      float veins = pow(clamp(c1 * 0.6 + c2 * 0.45, 0.0, 1.0), 2.5);
      vec3 causticTint = mix(uMintColor, uSunColor, 0.28);
      waterBody += causticTint * veins * causticMask * (0.14 + 0.16 * uBarrelBlend);
    }

    // Restrained sunlit exit bounce focused toward mouth (-Z), tighter on pinch, brighter on spit
    float mouthStart = mix(-2.0, -7.5, safePinch);
    float downTube = smoothstep(mouthStart, -32.0, worldZ);
    float innerArch = smoothstep(0.28, 0.82, u) * (1.0 - smoothstep(0.88, 1.0, u)) * vBarrel * insideMask;
    vec3 warmExitTint = mix(uSunColor, vec3(1.0, 0.74, 0.46), 0.38);
    float exitBackGlow = downTube * innerArch * (0.05 + 0.28 * uBarrelBlend + 0.16 * safeSpit);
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
    float microSpark = smoothstep(0.54, 0.86, texture2D(uNoise, vec2(worldZ * 0.42 - uTime * 0.22, u * 4.8)).a);
    float shoulderGlint = min(pow(ndh, 520.0) * 0.75, 0.55) * microSpark * shoulderMask;
    liquidColor += uSunColor * (specBroad + specSharp + shoulderGlint) * (0.7 + 0.35 * detailFade) * glassyMask;
    liquidColor += uMintColor * pow(1.0 - ndv, 3.0) * smoothstep(0.42, 0.86, u) * (0.14 * (1.0 - uBarrelBlend * 0.35));

    // Brief pressurized mist illumination inside the chamber during barrel spit
    if (safeSpit > 0.01) {
      liquidColor = mix(liquidColor, mix(uMintColor, vec3(0.95, 1.0, 1.0), 0.7), safeSpit * innerArch * 0.24);
    }

    // 5. Shaded luminous whitewater & organic baked foam webbing + lacy dissipation erosion
    float foamWrap = clamp(dot(N, L) * 0.44 + 0.60, 0.34, 1.0);
    float underLipShade = 1.0 - smoothstep(0.76, 0.98, u) * vCurlOn
                        * clamp(0.42 - N.y * 0.56, 0.0, 0.46) * (0.45 + 0.55 * vCloseK);
    vec3 foamBase = mix(vec3(0.92, 0.975, 0.995), uSunColor, 0.16 + 0.08 * uBarrelBlend);
    foamBase = mix(foamBase, uSkyHorizon, 0.10);
    vec3 foamWhite = foamBase * (0.68 + 0.36 * foamWrap) * underLipShade * (1.0 - uBarrelBlend * 0.04);
    vec3 foamAqua = mix(uMidColor, uMintColor, 0.60) * (0.70 + 0.34 * foamWrap) * mix(0.84, 1.0, underLipShade);
    // Warm sunlit kiss near the bright exit mouth
    foamWhite = mix(foamWhite, vec3(1.0, 0.89, 0.74), downTube * uBarrelBlend * 0.18);
    vec3 finalColor = liquidColor;

    float safeLifeFoam = clamp(uLifeFoam, 0.0, 1.0);
    vec4 erodeTex = texture2D(uNoise, vec2(worldZ * 0.10 - uTime * 0.07, u * 1.9));
    float erodeLace = mix(erodeTex.r, erodeTex.b, 0.45);
    float foamErode = (1.0 - smoothstep(safeLifeFoam - 0.14, safeLifeFoam + 0.14, 1.0 - erodeLace))
                    * smoothstep(0.02, 0.18, safeLifeFoam);

    float lipEdge = mix(0.95, 0.83, clamp(vBarrel * 0.52 + vPitch * 0.46 + vSurge * 0.10 + safePinch * 0.08, 0.0, 1.0));
    bool nearLip = u > lipEdge - 0.24;
    bool hasSoup = vCollapse > 0.12 && u > mix(0.76, 0.04, vCollapse);
    bool hasTrough = u < 0.22;
    bool hasVein = u > 0.36 && (vPitch + vBarrel) > 0.28;

    if (foamErode > 0.01 && (nearLip || hasSoup || hasTrough || hasVein)) {
      float web = organicFoamPattern(vec2(worldZ * 0.36 - uTime * 0.42, u * 6.8 - uTime * 0.95));
      float lipWarp = (web - 0.35) * 0.18;
      // Preserve translucent emerald-aqua waterfall ribbing all the way to u = 1.0 (no flat white slab)
      float wrapSheet = smoothstep(0.14, 0.72, vCloseK);
      float curtainRibs = clamp(curtainFrac.x * 0.68 + curtainFrac.y * 0.46, 0.0, 1.0);
      float openTipMix = smoothstep(0.955, 1.0, u) * (0.35 + 0.65 * curtainRibs);
      float closedFractalTip = clamp(curtainRibs * 0.86 + web * 0.24, 0.14, 0.88);
      float solidTip = mix(openTipMix, closedFractalTip, wrapSheet * 0.82);
      float innerLace = mix(
        smoothstep(0.24, 0.84, web * 0.58 + curtainFrac.y * 0.42),
        0.34 + 0.62 * curtainRibs,
        solidTip
      );
      float lipCrest = smoothstep(lipEdge - lipWarp - 0.02, lipEdge - lipWarp + 0.08, u) *
                       smoothstep(0.16, 0.62, vBarrel + vPitch + vCollapse * 0.55) *
                       innerLace;
      float lipFeather = smoothstep(lipEdge - lipWarp - 0.18, lipEdge - lipWarp + 0.03, u) *
                         web * (0.28 + 0.42 * (vBarrel + vPitch)) * (1.0 - solidTip * 0.42);
      float veinMask = smoothstep(0.38, 0.86, u) *
                       smoothstep(0.54, 0.90, web) *
                       (vPitch * 0.24 + vBarrel * 0.16);
      float troughFoam = hasTrough
        ? smoothstep(0.64, 0.95, web) * (1.0 - smoothstep(0.0, 0.22, u)) * (0.14 + 0.18 * vCollapse)
        : 0.0;

      // Translucent foam shadow rim right underneath the lip crest gives thick billowing depth
      float lipUnderShadow = smoothstep(lipEdge - lipWarp - 0.12, lipEdge - lipWarp - 0.01, u) *
                             (1.0 - lipCrest) * smoothstep(0.3, 0.8, vBarrel + vPitch) * 0.26 * foamErode;
      finalColor *= (1.0 - lipUnderShadow);

      float totalFoam = clamp((lipCrest * 0.78 + lipFeather * 0.40 + veinMask * 0.22 + troughFoam) * foamErode, 0.0, 0.84);
      float ridgeBright = clamp(lipCrest * 0.62 + curtainFrac.x * 0.36 + smoothstep(0.54, 0.92, web) * 0.32, 0.0, 1.0);
      vec3 foamTint = mix(foamAqua, foamWhite, ridgeBright);
      finalColor = mix(finalColor, foamTint, totalFoam);

      if (hasSoup) {
        float soupCore = smoothstep(mix(0.86, 0.30, vCollapse) - web * 0.16, mix(0.94, 0.40, vCollapse), u) *
                         smoothstep(0.16, 0.48, vCollapse);
        float soupApron = smoothstep(mix(0.76, 0.12, vCollapse) - web * 0.18, mix(0.86, 0.24, vCollapse), u) *
                          web * smoothstep(0.12, 0.42, vCollapse);
        vec3 soupCol = mix(foamAqua, foamWhite, clamp(soupCore * 0.78 + smoothstep(0.46, 0.90, web) * 0.42 + u * 0.10, 0.0, 1.0));
        finalColor = mix(finalColor, soupCol, clamp(max(soupCore * 0.86, soupApron * 0.64) * foamErode, 0.0, 0.88));
      }
    }

    // World-space isotropic fractal drip/scallop breakup on the hanging trailing edge (no stretched UV barcode teeth)
    if (u > 0.952 && vCurlOn > 0.22) {
      float tipT = smoothstep(0.952, 1.0, u);
      float curlFade = smoothstep(0.22, 0.56, vCurlOn);
      vec2 dripBase = vec2(worldZ * 0.42, vWorldPos.y * 0.42 + uTime * 0.58);
      vec2 dripWarp = (texture2D(uNoise, dripBase * 0.48 + vec2(0.17, 0.31)).rg - 0.5) * 0.38;
      vec4 dripA = texture2D(uNoise, dripBase + dripWarp);
      vec4 dripB = texture2D(uNoise, dripBase * 2.15 - dripWarp * 0.55 + vec2(0.37, uTime * 0.34));
      float dripLace = clamp(dripA.g * 0.48 + dripB.r * 0.30 + dripB.a * 0.22, 0.0, 1.0);
      float dripEdge = (1.0 - tipT) + (dripLace - 0.44) * 0.86 * curlFade;

      // Subtle shaded aerated rim froth (keeps sunset/emerald tone instead of flat pure white)
      float edgeFroth = smoothstep(0.54, 0.18, dripEdge) * curlFade * foamErode * (0.45 + 0.55 * curtainFrac.x);
      vec3 rimCol = mix(foamAqua, foamWhite, clamp(curtainFrac.x * 0.65 + dripB.a * 0.35, 0.0, 1.0));
      finalColor = mix(finalColor, rimCol, clamp(edgeFroth * 0.48, 0.0, 0.52));

      #if USE_LIP_DISCARD
        float hangMask = (1.0 - smoothstep(0.55, 0.92, vTouchdown.y) * 0.88)
                       * (1.0 - smoothstep(0.72, 0.96, vCloseK) * 0.55)
                       * smoothstep(2.0, 4.6, distCam);
        float cutThresh = 0.46 * tipT * curlFade * hangMask;
        if (hangMask > 0.04 && dripEdge < cutThresh) discard;
      #else
        // Low-spec mobile Early-Z path: blend trailing droplets gently toward backlit horizon mist
        float mistFade = smoothstep(0.42, 0.08, dripEdge) * tipT * curlFade * (1.0 - smoothstep(0.55, 0.92, vTouchdown.y) * 0.85);
        finalColor = mix(finalColor, mix(foamAqua, uSkyHorizon, 0.55), clamp(mistFade * 0.58, 0.0, 0.60));
      #endif
    }

    // Smooth color/reflection/normal match across u = 0 seam (outerOcean) and unbroken u = 1 backslope (backOcean)
    float backSeamBlend = smoothstep(0.76, 1.0, u) * (1.0 - smoothstep(0.05, 0.45, vCurlOn));
    float seamBlend = max(1.0 - smoothstep(0.0, 0.28, u), backSeamBlend);
    float flatFade = 1.0 - smoothstep(0.04, 0.35, vEnv);
    seamBlend = max(seamBlend, flatFade * 0.65);
    if (seamBlend > 0.005) {
      float edgeFlatness = smoothstep(0.0, 0.18, u) * (1.0 - smoothstep(0.84, 1.0, u) * (1.0 - vCurlOn)) * smoothstep(0.02, 0.28, vEnv);
      vec2 srGrad = outerRippleGrad(vec2(vWorldPos.x * 0.55, worldZ * 0.52), uTime);
      vec3 oceanN = normalize(normalize(vSeamNormal) + vec3(-srGrad.x * 0.095 * detailFade, 0.0, srGrad.y * 0.095 * detailFade));
      vec3 seamN = normalize(mix(oceanN, N, edgeFlatness * 0.5));
      float seamNdl = max(0.0, dot(seamN, L));
      float seamNdv = clamp(dot(seamN, V), 0.0, 1.0);
      float seamFresnel = 0.02 + 0.98 * pow(1.0 - seamNdv, 4.2);
      vec3 seamSkyRefl = sampleSky(reflect(-V, seamN));
      vec3 farLagoon = uDeepColor * vec3(0.68, 0.88, 1.08);
      float nearWaveX = 1.0 - smoothstep(18.0, 108.0, abs(vWorldPos.x + 6.0));
      vec3 swellTint = mix(farLagoon, uDeepColor * vec3(0.76, 0.94, 1.08), nearWaveX);
      float crestMask = smoothstep(0.06, 0.44, vWorldPos.y);
      vec3 seamWater = mix(swellTint, uMidColor * vec3(0.92, 1.06, 1.08), crestMask * (0.28 + 0.14 * uSwellBoost));
      seamWater *= (0.78 + 0.28 * seamNdl);
      seamWater = mix(seamWater, seamSkyRefl, clamp(seamFresnel * 0.62, 0.0, 0.64));
      float seamNdh = max(0.0, dot(seamN, H));
      float seamSpecBroad = pow(seamNdh, 38.0) * 0.10;
      float seamSpecSharp = min(pow(seamNdh, 180.0) * 0.78, 0.75);
      seamWater += uSunColor * (seamSpecBroad + seamSpecSharp) * (0.68 + 0.40 * detailFade);
      seamWater += uMintColor * crestMask * 0.06;
      finalColor = mix(finalColor, seamWater, seamBlend);
    }

    // Fractal touchdown splash belt & seaward collapse wash trail (fuses falling lip foot across u=0 seam)
    if (vTouchdown.y > 0.015 && foamErode > 0.01) {
      float dxSplash = vWorldPos.x - vTouchdown.x;
      float splashSpan = dxSplash < 0.0 ? mix(5.2, 11.5, vTouchdown.y) : 3.0;
      float splashBell = exp(-(dxSplash * dxSplash) / (splashSpan * splashSpan));
      float waterZone = 1.0 - smoothstep(0.26, 0.48, u);
      float footAbove = max(0.0, vWorldPos.y - vTouchdown.z);
      float curtainFoot = smoothstep(0.84, 0.95, u) * (1.0 - smoothstep(0.15, 1.45, footAbove));
      float splashWeight = max(waterZone * splashBell, curtainFoot * 0.92) * vTouchdown.y * foamErode;

      if (splashWeight > 0.015) {
        vec2 sp = evalFractalSplashFoam(vWorldPos.xz, uTime);
        // Concentric outward-propagating impact shockwave ripples modulated by fractal turbulence
        float shock = 0.5 + 0.5 * sin(abs(dxSplash) * 4.0 - uTime * 7.2 + sp.x * 3.4);
        float coreFoam = smoothstep(0.22, 0.74, sp.x * splashWeight * 1.48);
        float laceFoam = smoothstep(0.16, 0.68, (sp.y * 0.78 + shock * 0.22) * splashWeight * 1.32) * 0.80;

        // On the lowest 0.55m of the falling lip, carve translucent ocean gaps between fractal splash tongues
        if (curtainFoot > 0.05) {
          float footGap = (1.0 - smoothstep(0.0, 0.55, footAbove)) * (1.0 - sp.x) * curtainFoot * vTouchdown.y;
          finalColor = mix(finalColor, liquidColor * 0.88, clamp(footGap * 0.68, 0.0, 0.65));
        }

        vec3 splashAqua = mix(uMidColor, uMintColor, 0.62) * (0.76 + 0.26 * foamWrap);
        vec3 splashWhite = mix(vec3(0.94, 0.985, 1.0), uSunColor, 0.14) * (0.78 + 0.24 * foamWrap);
        vec3 splashCol = mix(splashAqua, splashWhite, clamp(coreFoam * 0.82 + sp.x * 0.34, 0.0, 1.0));
        float splashAlpha = clamp(max(coreFoam * 0.92, laceFoam), 0.0, 0.92);
        finalColor = mix(finalColor, splashCol, splashAlpha);
      }
    }

    // Blend seamlessly into sunlit horizon atmosphere fog
    float fogFactor = smoothstep(38.0, 118.0, distCam);
    finalColor = mix(finalColor, uFogColor, fogFactor * mix(0.94, 0.96, seamBlend));

    gl_FragColor = vec4(finalColor, 1.0);
  }
`;

const OUTER_OCEAN_VERTEX_SHADER = /* glsl */ `
  ${WAVE_CORE_GLSL}

  attribute float aSeamFactor; // 1.0 at x = WAVE_SEAM_X, 0.0 at far left horizon

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vSeamFactor;
  varying vec2 vTouchdown;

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
    float skirtDrop = smoothstep(uSeamX + 0.02, uSeamX + 1.8, position.x) * 0.55;
    worldPos.y -= skirtDrop;

    vec2 td = vec2(-999.0, 0.0);
    if (aSeamFactor > 0.24 && baseZ > -95.0 && baseZ < 24.0) {
      WaveRow row = evalRow(baseZ);
      vec3 tipPt = evalRowPoint(0.99, row, false);
      float floorY = row.collapse > 0.35 ? row.seamY + 0.18 * row.env : row.seamY - 0.04;
      float zBoundsMask = smoothstep(-94.0, -86.0, baseZ) * (1.0 - smoothstep(18.0, 23.5, baseZ));
      float lipTouch = (1.0 - smoothstep(0.05, 1.45, tipPt.y - floorY))
                     * row.curlOn
                     * smoothstep(0.20, 0.62, row.barrel + row.pitch * 0.6 + row.collapse * 0.5);
      float collapseTrail = smoothstep(0.32, 0.85, row.collapse) * 0.90;
      float tipTouch = max(lipTouch, collapseTrail) * zBoundsMask;
      float anchorX = mix(tipPt.x, row.seamX + 1.2, collapseTrail * 0.55);
      td = vec2(anchorX, tipTouch);
    }

    vWorldPos = worldPos;
    vNormal = normalize(cross(binormal, tangent));
    vWaveHeight = disp.y;
    vSeamFactor = aSeamFactor;
    vTouchdown = td;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const OUTER_OCEAN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uTravel;
  uniform float uSwellBoost;
  uniform float uLifeFoam;
  uniform float uDetailScale;
  uniform sampler2D uNoise;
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
  varying vec2 vTouchdown;

  ${SHARED_OUTER_RIPPLE_GLSL}
  ${SHARED_FRACTAL_SPLASH_GLSL}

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
    float detailFade = 1.0 - smoothstep(26.0 * uDetailScale, 110.0 * uDetailScale, distCam);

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
    float nearWaveX = 1.0 - smoothstep(18.0, 108.0, abs(vWorldPos.x + 6.0));
    vec3 swellTint = mix(farLagoon, uDeepColor * vec3(0.76, 0.94, 1.08), nearWaveX);
    float crestMask = smoothstep(0.06, 0.44, vWaveHeight);
    vec3 base = mix(swellTint, uMidColor * vec3(0.92, 1.06, 1.08), crestMask * (0.28 + 0.14 * uSwellBoost));
    base *= (0.78 + 0.28 * ndl);

    vec3 skyRefl = sampleSky(R);
    vec3 col = mix(base, skyRefl, clamp(fresnel * 0.62, 0.0, 0.64));

    float specBroad = pow(max(0.0, dot(N, H)), 38.0) * 0.10;
    float specSharp = min(pow(max(0.0, dot(N, H)), 180.0) * 0.78, 0.75);
    col += uSunColor * (specBroad + specSharp) * (0.68 + 0.40 * detailFade);
    col += uMintColor * crestMask * 0.06;

    // Baked texture noise-gated whitecap wisps strictly on peak swell crests (no asymmetric seam stripe)
    float peakCrest = smoothstep(0.28 - uSwellBoost * 0.08, 0.54 - uSwellBoost * 0.08, vWaveHeight);
    if (detailFade > 0.02 && peakCrest > 0.005) {
      float n1 = texture2D(uNoise, vec2(vWorldPos.x * 0.07, worldZ * 0.06 - uTime * 0.06)).r;
      float n2 = texture2D(uNoise, vec2(vWorldPos.x * 0.18 + n1 * 0.35, worldZ * 0.16 - uTime * 0.095)).g;
      float organicFroth = smoothstep(0.50, 0.84, n1 * 0.58 + n2 * 0.52);
      float whitecap = peakCrest * organicFroth * (0.28 + 0.34 * uSwellBoost);
      float foam = clamp(whitecap, 0.0, 0.55);
      col = mix(col, vec3(0.96, 0.995, 1.0), foam * detailFade);
    }

    // Matching world-space fractal touchdown splash apron & wide seaward whitewater trail across u=0 seam
    if (vTouchdown.y > 0.015 && vSeamFactor > 0.25) {
      float safeLifeFoam = clamp(uLifeFoam, 0.0, 1.0);
      vec4 erodeTex = texture2D(uNoise, vec2(worldZ * 0.10 - uTime * 0.07, 0.0));
      float erodeLace = mix(erodeTex.r, erodeTex.b, 0.45);
      float foamErode = (1.0 - smoothstep(safeLifeFoam - 0.14, safeLifeFoam + 0.14, 1.0 - erodeLace))
                      * smoothstep(0.02, 0.18, safeLifeFoam);
      float dxSplash = vWorldPos.x - vTouchdown.x;
      float splashSpan = dxSplash < 0.0 ? mix(5.2, 11.5, vTouchdown.y) : 3.0;
      float splashWeight = exp(-(dxSplash * dxSplash) / (splashSpan * splashSpan))
                         * vTouchdown.y
                         * smoothstep(0.25, 0.72, vSeamFactor)
                         * foamErode;
      if (splashWeight > 0.015) {
        vec2 sp = evalFractalSplashFoam(vWorldPos.xz, uTime);
        float shock = 0.5 + 0.5 * sin(abs(dxSplash) * 4.0 - uTime * 7.2 + sp.x * 3.4);
        float coreFoam = smoothstep(0.22, 0.74, sp.x * splashWeight * 1.48);
        float laceFoam = smoothstep(0.16, 0.68, (sp.y * 0.78 + shock * 0.22) * splashWeight * 1.32) * 0.80;
        float splashWrap = clamp(dot(N, L) * 0.44 + 0.60, 0.34, 1.0);
        vec3 splashAqua = mix(uMidColor, uMintColor, 0.62) * (0.76 + 0.26 * splashWrap);
        vec3 splashWhite = mix(vec3(0.94, 0.985, 1.0), uSunColor, 0.14) * (0.78 + 0.24 * splashWrap);
        vec3 splashCol = mix(splashAqua, splashWhite, clamp(coreFoam * 0.82 + sp.x * 0.34, 0.0, 1.0));
        col = mix(col, splashCol, clamp(max(coreFoam * 0.92, laceFoam), 0.0, 0.92));
      }
    }

    float fogFactor = smoothstep(38.0, 118.0, distCam);
    float edgeFadeZ = smoothstep(-88.0, -135.0, vWorldPos.z);
    float edgeFadeX = smoothstep(105.0, 175.0, abs(vWorldPos.x));
    float finalFog = clamp(max(fogFactor * 0.96, max(edgeFadeZ, edgeFadeX)), 0.0, 1.0);
    col = mix(col, uFogColor, finalFog);
    gl_FragColor = vec4(col, 1.0);
  }
`;

const BACK_OCEAN_VERTEX_SHADER = /* glsl */ `
  ${WAVE_CORE_GLSL}

  attribute float aSeamFactor;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaveHeight;
  varying float vSeamFactor;
  varying vec2 vTouchdown;

  void main() {
    float worldZ = position.z - uTravel;
    float meander = getTroughMeanderX(worldZ, uTime, uSwellBoost);

    float baseX = position.x + meander * aSeamFactor;
    float baseZ = position.z;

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
    vNormal = normalize(cross(binormal, tangent));

    float leftSkirt = (1.0 - smoothstep(uSeamX - 0.4, uSeamX + 1.6, position.x)) * 0.05;
    worldPos.y -= leftSkirt;

    if (baseZ > -96.5 && baseZ < 26.5 && baseX < 34.0) {
      WaveRow row = evalRow(clamp(baseZ, -95.0, 24.0));
      float spineX = row.seamX + row.wallMeander + row.spanX - row.collapse * 1.4 * row.env;
      float waveRightX = mix(spineX + 7.2, spineX - 0.8, row.curlOn);
      float inWaveZ = smoothstep(-95.5, -91.5, baseZ) * (1.0 - smoothstep(23.5, 25.5, baseZ));
      float backSeamBlend = (1.0 - smoothstep(waveRightX - 0.5, waveRightX + 6.0, baseX)) * inWaveZ * (1.0 - row.curlOn);
      worldPos.y = mix(worldPos.y, row.seamY, backSeamBlend);
      float insideWave = (1.0 - smoothstep(waveRightX - 1.6, waveRightX + 0.6, baseX)) * inWaveZ;
      worldPos.y -= insideWave * (0.55 + row.env * 1.45);
    }

    vWorldPos = worldPos;
    vWaveHeight = disp.y;
    vSeamFactor = 0.0;
    vTouchdown = vec2(-999.0, 0.0);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
  }
`;

const FOAM_GPU_VERT = /* glsl */ `
  ${WAVE_CORE_GLSL}

  uniform float uWaveZMin;
  uniform float uWaveZSpan;
  uniform float uLifeFoam;

  attribute vec4 aSeed; // x: u, y: offsetZ, z: baseScale, w: phase
  attribute vec3 aMeta; // x: kind (0 roller, 1 ball, 2 chase), y: speedMul, z: opacity

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying float vShimmer;
  varying float vOpacity;
  varying float vPhase;

  vec3 foamRot(vec3 v, float rx, float ry) {
    float cy = cos(ry);
    float sy = sin(ry);
    vec3 a = vec3(v.x * cy + v.z * sy, v.y, -v.x * sy + v.z * cy);
    float cx = cos(rx);
    float sx = sin(rx);
    return vec3(a.x, a.y * cx - a.z * sx, a.y * sx + a.z * cx);
  }

  void main() {
    float rawZ = aSeed.y + uTravel * aMeta.y;
    float relZ = mod(mod(rawZ, uWaveZSpan) + uWaveZSpan, uWaveZSpan);
    float z = uWaveZMin + relZ;

    WaveRow row = evalRow(z);
    float kind = aMeta.x;
    float safeLifeFoam = clamp(uLifeFoam, 0.0, 1.0);
    float lifeMask = smoothstep(0.05, 0.35, safeLifeFoam);
    float safePinch = clamp(uBarrelPinch, 0.0, 1.0);

    float active = 0.0;
    vec3 scaleVec = vec3(0.0);
    vec3 offset = vec3(0.0);
    float rx = 0.0;
    float ry = 0.0;

    if (kind < 0.5) {
      // 0: Lip foam rollers & swept-back crest explosion plumes (photo ref: image_4..8)
      float lipActive = max(max(row.barrel, row.pitch * 1.1), row.collapse * 0.85);
      active = smoothstep(0.22, 0.62, lipActive) * lifeMask;
      float pulse = 0.84 + sin(uTime * 4.8 + aSeed.w) * 0.19;
      float collapsePlume = smoothstep(0.28, 0.88, row.collapse);
      float s = aSeed.z * pulse * active * (0.28 + row.pitch * 0.72 + row.barrel * 0.56 + collapsePlume * 0.58 + row.surge * 0.20 + uSwellBoost * 0.18);
      scaleVec = vec3(s * (1.58 + collapsePlume * 0.55), s * (0.98 + collapsePlume * 0.62), s * 1.95);
      offset = vec3(
        sin(uTime * 3.1 + aSeed.w) * 0.24 - collapsePlume * 0.45 * s,
        cos(uTime * 3.6 + aSeed.w) * 0.16 + 0.14 + collapsePlume * 0.55 * s,
        0.0
      );
      rx = uTime * 0.9 + aSeed.w;
      ry = aSeed.w;
    } else if (kind < 1.5) {
      // 1: Inner-barrel foam balls & giant collapsed whitewater cloud behind the tube
      float impactActive = aSeed.x < 0.5
        ? max(smoothstep(0.72, 1.05, row.lipWrap) * smoothstep(0.45, 0.9, row.barrel), smoothstep(0.20, 0.66, row.collapse) * 0.95)
        : max(max(smoothstep(0.4, 0.88, row.barrel), smoothstep(0.35, 0.85, row.pitch) * 0.85), smoothstep(0.20, 0.66, row.collapse) * 0.92);
      active = impactActive * lifeMask;
      float boil = 0.84 + sin(uTime * 5.2 + aSeed.w) * 0.22;
      float collapseCloud = smoothstep(0.25, 0.85, row.collapse);
      float s = aSeed.z * active * boil * (0.88 + collapseCloud * 0.62 + uSwellBoost * 0.24) * (1.0 + safePinch * 0.48);
      scaleVec = vec3(s * (1.70 + collapseCloud * 0.55), s * (1.12 + collapseCloud * 0.72), s * 2.05);
      offset = vec3(-0.38 - collapseCloud * 0.65 * s + cos(uTime * 2.6 + aSeed.w) * 0.3, sin(uTime * 3.2 + aSeed.w) * 0.22 + collapseCloud * 0.48 * s, 0.0);
      rx = uTime * 1.1 + aSeed.w;
      ry = aSeed.w;
    } else if (kind < 2.5) {
      // 2: Chasing whitewater boiling soup & towering rear explosion mountain
      float collapseTower = smoothstep(0.24, 0.86, row.collapse);
      float soupActive = max(
        smoothstep(0.18, 0.74, row.collapse),
        smoothstep(0.62, 1.02, row.barrel) * (aSeed.x < 0.34 ? 0.68 : 0.0)
      );
      active = soupActive * lifeMask;
      float boil = 0.82 + sin(uTime * 6.0 + aSeed.w) * 0.25;
      float s = aSeed.z * active * boil * (0.95 + collapseTower * 0.68 + row.surge * 0.3 + uSwellBoost * 0.24);
      float towerLift = collapseTower * smoothstep(0.22, 0.62, aSeed.x);
      scaleVec = vec3(s * (1.75 + collapseTower * 0.65), s * (0.68 + towerLift * 1.05), s * 2.05);
      offset = vec3(-0.42 * s - collapseTower * 0.55, 0.28 * s + towerLift * 0.65 * s + 0.05, 0.0);
      rx = uTime * 1.3 + aSeed.w;
      ry = aSeed.w * 1.4;
    } else {
      // 3: Lip-water touchdown splash cushions & surging broken-wave front roller
      vec3 tipCheck = evalRowPoint(aSeed.x, row, false);
      float floorY = row.collapse > 0.35 ? row.seamY + 0.18 * row.env : row.seamY - 0.04;
      float lipTouch = (1.0 - smoothstep(0.05, 1.30, tipCheck.y - floorY))
                     * row.curlOn
                     * smoothstep(0.22, 0.66, row.barrel + row.pitch * 0.6 + row.collapse * 0.4);
      float boreFront = smoothstep(0.30, 0.82, row.collapse) * 0.92;
      active = max(lipTouch, boreFront) * lifeMask;
      float boil = 0.82 + sin(uTime * 5.8 + aSeed.w) * 0.24;
      float s = aSeed.z * active * boil * (0.98 + row.closeK * 0.38 + boreFront * 0.48 + uSwellBoost * 0.22);
      scaleVec = vec3(s * (2.40 + boreFront * 0.60), s * (0.70 + boreFront * 0.52), s * 2.20);
      offset = vec3(-0.55 * s - boreFront * 0.85 + cos(uTime * 2.9 + aSeed.w) * 0.34, boreFront * 0.24 * s, 0.0);
      rx = uTime * 1.25 + aSeed.w;
      ry = aSeed.w * 1.3;
    }

    if (active < 0.04) {
      // Clip cleanly outside NDC so inactive puffs incur zero rasterization cost
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vNormal = vec3(0.0, 1.0, 0.0);
      vWorldPos = vec3(0.0);
      vShimmer = 0.0;
      vOpacity = 0.0;
      vPhase = 0.0;
      return;
    }

    vec3 p0 = evalRowPoint(aSeed.x, row, false);
    if (kind > 0.5 && kind < 1.5) {
      p0.y = max(0.15, p0.y + offset.y);
      offset.y = 0.0;
    } else if (kind > 2.5) {
      float floorY = row.collapse > 0.35 ? row.seamY + 0.18 * row.env : row.seamY - 0.04;
      p0.y = floorY + scaleVec.y * 0.28;
    }

    float wobble = sin(position.x * 3.1 + uTime * 2.8) * cos(position.z * 2.9 - uTime * 2.3) * 0.14
                 + sin(position.y * 3.7 + uTime * 3.4) * 0.08;
    vec3 localPos = foamRot(position * (1.0 + wobble) * scaleVec, rx, ry);
    vec3 localNorm = normalize(foamRot(normal, rx, ry));

    vec4 worldPos = modelMatrix * vec4(p0 + offset + localPos, 1.0);
    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * localNorm);
    vShimmer = 0.88 + 0.12 * sin(position.x * 4.2 + position.z * 3.6 + uTime * 2.4);
    vOpacity = aMeta.z * smoothstep(0.04, 0.32, safeLifeFoam);
    vPhase = aSeed.w;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FOAM_CLOUD_FRAG = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uNoise;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uMintColor;
  uniform vec3 uFogColor;

  varying vec3 vNormal;
  varying vec3 vWorldPos;
  varying float vShimmer;
  varying float vOpacity;
  varying float vPhase;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float softEdge = pow(ndv, 1.95) * vShimmer;

    vec2 fUv = vWorldPos.xz * 0.24 + vec2(vWorldPos.y * 0.18 + vPhase * 0.37, -uTime * 0.16);
    vec2 fWarp = (texture2D(uNoise, fUv * 0.45).rg - 0.5) * 0.32;
    vec4 fTex = texture2D(uNoise, fUv + fWarp);
    float fracBillow = fTex.r * 0.46 + fTex.g * 0.34 + fTex.b * 0.20;
    float fracLace = smoothstep(0.22, 0.84, fracBillow * 0.72 + fTex.a * 0.28);
    float fractalEdge = softEdge * mix(0.54, 1.30, fracLace) - (1.0 - fracLace) * 0.16;

    float topLight = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float sunWrap = clamp(dot(N, L) * 0.45 + 0.68, 0.0, 1.0);
    vec3 underTint = mix(uMintColor, vec3(0.84, 0.98, 1.0), 0.65);
    vec3 crestTint = mix(vec3(0.96, 0.995, 1.0), uSunColor, 0.14);
    vec3 col = mix(underTint, crestTint, clamp(smoothstep(0.22, 0.82, topLight * sunWrap) * 0.78 + fracLace * 0.28, 0.0, 1.0));

    float fogFactor = smoothstep(38.0, 118.0, length(cameraPosition.xz - vWorldPos.xz));
    col = mix(col, uFogColor, fogFactor * 0.88);

    float nearCamFade = smoothstep(0.95, 2.5, length(cameraPosition - vWorldPos));
    float alpha = smoothstep(0.08, 0.76, fractalEdge) * vOpacity * (1.0 - fogFactor * 0.55) * nearCamFade;
    gl_FragColor = vec4(col, alpha);
  }
`;

const FOAM_PUFF_COUNT = 60;
const FOAM_BALL_COUNT = 24;
const FOAM_TOUCHDOWN_COUNT = 32;
const FOAM_PRIMARY_COUNT = FOAM_PUFF_COUNT + FOAM_BALL_COUNT + FOAM_TOUCHDOWN_COUNT; // 116 (renderOrder 3, 1 draw call)
const CHASING_FOAM_COUNT = 36; // 36 (renderOrder 2)
const GOD_RAY_COUNT = 4;

function seededRand(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function createWaveVisuals(opts?: { allowLipDiscard?: boolean }): WaveVisuals {
  const group = new THREE.Group();
  const allowLipDiscard = opts?.allowLipDiscard ?? true;
  const noiseTexture = createWaveNoiseTexture(256);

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
    defines: {
      USE_LIP_DISCARD: allowLipDiscard ? 1 : 0,
    },
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSwellBoost: { value: 0 },
      uBarrelBlend: { value: 0 },
      uLifeAmp: { value: 1.0 },
      uLifeFoam: { value: 1.0 },
      uBarrelPhase: { value: 0.0 },
      uBarrelPinch: { value: 0.0 },
      uBarrelClose: { value: 0.0 },
      uBarrelSpit: { value: 0.0 },
      uBarrelCeilingRib: { value: 0.7 },
      uDetailScale: { value: 1.0 },
      uNoise: { value: noiseTexture },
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
      let x: number;
      let seamFactor: number;
      if (ix < OUTER_OCEAN_SEGMENTS_X) {
        const t = ix / (OUTER_OCEAN_SEGMENTS_X - 1);
        const eased = 1.0 - Math.pow(1.0 - t, 1.85);
        x = THREE.MathUtils.lerp(OUTER_OCEAN_MIN_X, WAVE_SEAM_X, eased);
        seamFactor = Math.pow(eased, 1.35);
      } else {
        // 1.8m overlap skirt tucked under waveMesh u=0 prevents T-junction sky pinholes
        x = WAVE_SEAM_X + 1.8;
        seamFactor = 1.0;
      }
      const idx = iz * oxCount + ix;
      oPos[idx * 3] = x;
      oPos[idx * 3 + 1] = 0;
      oPos[idx * 3 + 2] = z;
      oSeam[idx] = seamFactor;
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
      uLifeAmp: { value: 1.0 },
      uLifeFoam: { value: 1.0 },
      uBarrelPinch: { value: 0.0 },
      uBarrelClose: { value: 0.0 },
      uDetailScale: { value: 1.0 },
      uNoise: { value: noiseTexture },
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

  // ---- Right/back ocean extending behind & beyond the wave to the right horizon ----
  const bxCount = BACK_OCEAN_SEGMENTS_X + 1;
  const bzCount = BACK_OCEAN_SEGMENTS_Z + 1;
  const bVertCount = bxCount * bzCount;
  const bPos = new Float32Array(bVertCount * 3);
  const bSeam = new Float32Array(bVertCount);
  const bIndices: number[] = [];

  for (let iz = 0; iz <= BACK_OCEAN_SEGMENTS_Z; iz++) {
    const vz = iz / BACK_OCEAN_SEGMENTS_Z;
    const easedZ = Math.pow(vz, 1.24);
    const z = THREE.MathUtils.lerp(OUTER_OCEAN_Z_MAX, OUTER_OCEAN_Z_MIN, easedZ);
    for (let ix = 0; ix <= BACK_OCEAN_SEGMENTS_X; ix++) {
      // First 20 segments give ~1.6m spacing across the wave zone (-15.4 .. +18.0); remaining 16 ease to +240
      const x =
        ix <= 20
          ? THREE.MathUtils.lerp(WAVE_SEAM_X - 0.4, 18.0, ix / 20)
          : THREE.MathUtils.lerp(18.0, BACK_OCEAN_MAX_X, Math.pow((ix - 20) / (BACK_OCEAN_SEGMENTS_X - 20), 1.85));
      const idx = iz * bxCount + ix;
      bPos[idx * 3] = x;
      bPos[idx * 3 + 1] = 0;
      bPos[idx * 3 + 2] = z;
      bSeam[idx] = Math.pow(1.0 - THREE.MathUtils.clamp((x - WAVE_SEAM_X) / 22.0, 0, 1), 1.35);
    }
  }

  for (let iz = 0; iz < BACK_OCEAN_SEGMENTS_Z; iz++) {
    for (let ix = 0; ix < BACK_OCEAN_SEGMENTS_X; ix++) {
      const a = iz * bxCount + ix;
      const b = a + 1;
      const c = a + bxCount;
      const d = c + 1;
      bIndices.push(a, b, c);
      bIndices.push(b, d, c);
    }
  }

  const backGeo = new THREE.BufferGeometry();
  backGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  backGeo.setAttribute('aSeamFactor', new THREE.BufferAttribute(bSeam, 1));
  backGeo.setIndex(bIndices);

  const backMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uTravel: { value: 0 },
      uSwellBoost: { value: 0 },
      uLifeAmp: { value: 1.0 },
      uLifeFoam: { value: 1.0 },
      uBarrelPinch: { value: 0.0 },
      uBarrelClose: { value: 0.0 },
      uDetailScale: { value: 1.0 },
      uNoise: { value: noiseTexture },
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
      uSkyZenith: { value: new THREE.Color(0x1f8fe3) },
      uSkyHorizon: { value: new THREE.Color(0xc4f5fa) },
      uDeepColor: { value: new THREE.Color(0x077fa1) },
      uMidColor: { value: new THREE.Color(0x0ab8b0) },
      uFogColor: { value: new THREE.Color(0x9eeaf5) },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
      uMintColor: { value: new THREE.Color(0x94faed) },
    },
    vertexShader: BACK_OCEAN_VERTEX_SHADER,
    fragmentShader: OUTER_OCEAN_FRAGMENT_SHADER,
    side: THREE.FrontSide,
  });

  const backOcean = new THREE.Mesh(backGeo, backMat);
  backOcean.frustumCulled = false;
  group.add(backOcean);

  // ---- GPU-driven backlit seafoam plumes (3 -> 2 draw calls, 0ms CPU loop!) ----
  const zSpan = WAVE_Z_MAX - WAVE_Z_MIN;
  const baseFoamGeo = new THREE.SphereGeometry(1.0, 8, 6);

  function buildFoamGeometry(
    count: number,
    seedData: Float32Array,
    metaData: Float32Array
  ): THREE.InstancedBufferGeometry {
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.setAttribute('position', baseFoamGeo.attributes.position);
    instGeo.setAttribute('normal', baseFoamGeo.attributes.normal);
    if (baseFoamGeo.index) instGeo.setIndex(baseFoamGeo.index);
    instGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seedData, 4));
    instGeo.setAttribute('aMeta', new THREE.InstancedBufferAttribute(metaData, 3));
    instGeo.instanceCount = count;
    return instGeo;
  }

  function makeFoamMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uTravel: { value: 0 },
        uSwellBoost: { value: 0 },
        uLifeAmp: { value: 1.0 },
        uLifeFoam: { value: 1.0 },
        uBarrelPinch: { value: 0.0 },
        uBarrelClose: { value: 0.0 },
        uNoise: { value: noiseTexture },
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
        uWaveZMin: { value: WAVE_Z_MIN },
        uWaveZSpan: { value: zSpan },
        uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
        uSunColor: { value: new THREE.Color(0xfff6dc) },
        uMintColor: { value: new THREE.Color(0x94faed) },
        uFogColor: { value: new THREE.Color(0x9eeaf5) },
      },
      vertexShader: FOAM_GPU_VERT,
      fragmentShader: FOAM_CLOUD_FRAG,
      transparent: true,
      depthWrite: false,
    });
  }

  // Primary foam layer (renderOrder 3): interleaved rollers (60) + foam balls (24) + touchdown cushions (32)
  // Interleaving ensures lower quality tiers keep all three volumetric foam behaviors.
  const primarySeeds = new Float32Array(FOAM_PRIMARY_COUNT * 4);
  const primaryMeta = new Float32Array(FOAM_PRIMARY_COUNT * 3);
  let rIdx = 0;
  let bIdx = 0;
  let tIdx = 0;
  let outIdx = 0;
  while (outIdx < FOAM_PRIMARY_COUNT) {
    if (rIdx < FOAM_PUFF_COUNT) {
      const s4 = outIdx * 4;
      const s3 = outIdx * 3;
      primarySeeds[s4] = 0.875 + (rIdx % 4) * 0.04;
      primarySeeds[s4 + 1] = (rIdx / FOAM_PUFF_COUNT) * zSpan;
      primarySeeds[s4 + 2] = 0.56 + seededRand(rIdx + 1.3) * 0.48;
      primarySeeds[s4 + 3] = seededRand(rIdx + 91.7) * Math.PI * 2;
      primaryMeta[s3] = 0; // roller
      primaryMeta[s3 + 1] = 1.0;
      primaryMeta[s3 + 2] = 0.54;
      rIdx++;
      outIdx++;
    }
    if (tIdx < FOAM_TOUCHDOWN_COUNT && outIdx < FOAM_PRIMARY_COUNT) {
      const s4 = outIdx * 4;
      const s3 = outIdx * 3;
      primarySeeds[s4] = 0.975 + (tIdx % 3) * 0.01;
      primarySeeds[s4 + 1] = (tIdx / FOAM_TOUCHDOWN_COUNT) * zSpan;
      primarySeeds[s4 + 2] = 0.68 + seededRand(tIdx + 701.5) * 0.48;
      primarySeeds[s4 + 3] = seededRand(tIdx + 811.9) * Math.PI * 2;
      primaryMeta[s3] = 3; // touchdown splash cushion
      primaryMeta[s3 + 1] = 1.02;
      primaryMeta[s3 + 2] = 0.54;
      tIdx++;
      outIdx++;
    }
    if (bIdx < FOAM_BALL_COUNT && outIdx < FOAM_PRIMARY_COUNT) {
      const s4 = outIdx * 4;
      const s3 = outIdx * 3;
      primarySeeds[s4] = bIdx % 2 === 0 ? 0.96 + (bIdx % 3) * 0.018 : 0.1 + (bIdx % 4) * 0.045;
      primarySeeds[s4 + 1] = (bIdx / FOAM_BALL_COUNT) * zSpan;
      primarySeeds[s4 + 2] = 0.72 + seededRand(bIdx + 211.1) * 0.52;
      primarySeeds[s4 + 3] = seededRand(bIdx + 331.4) * Math.PI * 2;
      primaryMeta[s3] = 1; // foam ball
      primaryMeta[s3 + 1] = 1.03;
      primaryMeta[s3 + 2] = 0.5;
      bIdx++;
      outIdx++;
    }
  }
  const foamPrimaryGeo = buildFoamGeometry(FOAM_PRIMARY_COUNT, primarySeeds, primaryMeta);
  const foamPrimaryMat = makeFoamMaterial();
  const foamPrimaryMesh = new THREE.Mesh(foamPrimaryGeo, foamPrimaryMat);
  foamPrimaryMesh.frustumCulled = false;
  foamPrimaryMesh.renderOrder = 3;
  group.add(foamPrimaryMesh);

  // Chasing whitewater layer (renderOrder 2): 36 boiling soup puffs
  const chaseSeeds = new Float32Array(CHASING_FOAM_COUNT * 4);
  const chaseMeta = new Float32Array(CHASING_FOAM_COUNT * 3);
  for (let i = 0; i < CHASING_FOAM_COUNT; i++) {
    const s4 = i * 4;
    const s3 = i * 3;
    chaseSeeds[s4] = 0.14 + (i % 5) * 0.13;
    chaseSeeds[s4 + 1] = (i / CHASING_FOAM_COUNT) * zSpan;
    chaseSeeds[s4 + 2] = 0.54 + seededRand(i + 503.9) * 0.46;
    chaseSeeds[s4 + 3] = seededRand(i + 617.2) * Math.PI * 2;
    chaseMeta[s3] = 2; // chase
    chaseMeta[s3 + 1] = 1.06;
    chaseMeta[s3 + 2] = 0.40;
  }
  const chasingFoamGeo = buildFoamGeometry(CHASING_FOAM_COUNT, chaseSeeds, chaseMeta);
  const chaseMat = makeFoamMaterial();
  const chasingFoamMesh = new THREE.Mesh(chasingFoamGeo, chaseMat);
  chasingFoamMesh.frustumCulled = false;
  chasingFoamMesh.renderOrder = 2;
  group.add(chasingFoamMesh);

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
      uSpit: { value: 0 },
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
      uniform float uSpit;
      varying vec2 vUv;
      void main() {
        float across = sin(vUv.x * 3.14159);
        float shafts = 0.72 + 0.28 * sin(vUv.x * 11.0 + uTime * 0.85) * sin(vUv.x * 5.0 - uTime * 0.5);
        float vertical = smoothstep(0.0, 0.34, vUv.y) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
        float shimmer = 0.86 + 0.14 * sin(uTime * 1.9 + vUv.y * 4.5 + vUv.x * 3.0);
        vec3 col = mix(uColor, uExitColor, smoothstep(0.32, 0.92, vUv.y) * (0.38 + 0.26 * uBarrelBlend));
        float strength = 0.068 + 0.025 * uBoost + 0.095 * uBarrelBlend + 0.08 * uSpit;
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

  let effectsEnabled = true;

  function setQuality(q: {
    foamPrimaryCount: number;
    foamChaseCount: number;
    detailScale: number;
    effectsEnabled: boolean;
  }) {
    foamPrimaryGeo.instanceCount = Math.max(0, Math.min(FOAM_PRIMARY_COUNT, q.foamPrimaryCount));
    chasingFoamGeo.instanceCount = Math.max(0, Math.min(CHASING_FOAM_COUNT, q.foamChaseCount));
    waveMaterial.uniforms.uDetailScale.value = q.detailScale;
    outerMat.uniforms.uDetailScale.value = q.detailScale;
    backMat.uniforms.uDetailScale.value = q.detailScale;
    effectsEnabled = q.effectsEnabled;
    if (!effectsEnabled) {
      for (let i = 0; i < GOD_RAY_COUNT; i++) {
        godRays[i].visible = false;
      }
      exitFlare.visible = false;
    }
  }

  function syncFoamUniforms(
    mat: THREE.ShaderMaterial,
    params: WaveEvalParams,
    theme: AtmosphereTheme,
    swellBoost: number,
    lifeAmp: number,
    lifeFoam: number,
    barrelPinch: number
  ) {
    mat.uniforms.uTime.value = params.time;
    mat.uniforms.uTravel.value = params.travelDist;
    mat.uniforms.uSwellBoost.value = swellBoost;
    mat.uniforms.uLifeAmp.value = lifeAmp;
    mat.uniforms.uLifeFoam.value = lifeFoam;
    mat.uniforms.uBarrelPinch.value = barrelPinch;
    mat.uniforms.uBarrelClose.value = params.barrelClose ?? 0.0;
    mat.uniforms.uWaveHeight.value = params.waveHeight;
    mat.uniforms.uBarrelStrength.value = params.barrelStrength;
    mat.uniforms.uPeelZ.value = params.peelZ ?? 9.0;
    mat.uniforms.uPeelWidth.value = params.peelWidth ?? 11.5;
    mat.uniforms.uSectionEnergy.value = params.sectionEnergy ?? 1.0;
    mat.uniforms.uCollapseStrength.value = params.collapseStrength ?? 0.85;
    mat.uniforms.uLipWrapScale.value = params.lipWrapScale ?? 1.0;
    mat.uniforms.uSunDir.value.copy(theme.sunDir);
    mat.uniforms.uSunColor.value.copy(theme.sunColor);
    mat.uniforms.uMintColor.value.copy(theme.waveMint);
    mat.uniforms.uFogColor.value.copy(theme.fogColor);
  }

  function syncOceanUniforms(
    mat: THREE.ShaderMaterial,
    params: WaveEvalParams,
    theme: AtmosphereTheme,
    swellBoost: number,
    lifeAmp: number,
    lifeFoam: number,
    barrelPinch: number
  ) {
    mat.uniforms.uTime.value = params.time;
    mat.uniforms.uTravel.value = params.travelDist;
    mat.uniforms.uSwellBoost.value = swellBoost;
    mat.uniforms.uLifeAmp.value = lifeAmp;
    mat.uniforms.uLifeFoam.value = lifeFoam;
    mat.uniforms.uBarrelPinch.value = barrelPinch;
    mat.uniforms.uBarrelClose.value = params.barrelClose ?? 0.0;
    mat.uniforms.uWaveHeight.value = params.waveHeight;
    mat.uniforms.uBarrelStrength.value = params.barrelStrength;
    mat.uniforms.uPeelZ.value = params.peelZ ?? 9.0;
    mat.uniforms.uPeelWidth.value = params.peelWidth ?? 11.5;
    mat.uniforms.uSectionEnergy.value = params.sectionEnergy ?? 1.0;
    mat.uniforms.uCollapseStrength.value = params.collapseStrength ?? 0.85;
    mat.uniforms.uLipWrapScale.value = params.lipWrapScale ?? 1.0;
    mat.uniforms.uSunDir.value.copy(theme.sunDir);
    mat.uniforms.uSkyZenith.value.copy(theme.skyZenith);
    mat.uniforms.uSkyHorizon.value.copy(theme.skyHorizon);
    mat.uniforms.uDeepColor.value.copy(theme.waveDeep);
    mat.uniforms.uMidColor.value.copy(theme.waveMid);
    mat.uniforms.uFogColor.value.copy(theme.fogColor);
    mat.uniforms.uSunColor.value.copy(theme.sunColor);
    mat.uniforms.uMintColor.value.copy(theme.waveMint);
  }

  // Scratch object to keep frame loop GC-free
  const tmpPos = new THREE.Vector3();

  function update(params: WaveEvalParams, theme: AtmosphereTheme, inBarrelBlend = 0) {
    const swellBoost = params.swellBoost ?? 0;
    const lifeAmp = params.lifeAmp ?? 1.0;
    const lifeFoam = params.lifeFoam ?? 1.0;
    const barrelPhase = params.barrelPhase ?? 0.0;
    const barrelPinch = params.barrelPinch ?? 0.0;
    const barrelSpit = params.barrelSpit ?? 0.0;
    const barrelCeilingRib = params.barrelCeilingRib ?? 0.7;

    // Update GPU wave & outer ocean uniforms (zero CPU vertex loop, zero buffer upload!)
    waveMaterial.uniforms.uTime.value = params.time;
    waveMaterial.uniforms.uTravel.value = params.travelDist;
    waveMaterial.uniforms.uSwellBoost.value = swellBoost;
    waveMaterial.uniforms.uBarrelBlend.value = inBarrelBlend;
    waveMaterial.uniforms.uLifeAmp.value = lifeAmp;
    waveMaterial.uniforms.uLifeFoam.value = lifeFoam;
    waveMaterial.uniforms.uBarrelPhase.value = barrelPhase;
    waveMaterial.uniforms.uBarrelPinch.value = barrelPinch;
    waveMaterial.uniforms.uBarrelClose.value = params.barrelClose ?? 0.0;
    waveMaterial.uniforms.uBarrelSpit.value = barrelSpit;
    waveMaterial.uniforms.uBarrelCeilingRib.value = barrelCeilingRib;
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

    syncOceanUniforms(outerMat, params, theme, swellBoost, lifeAmp, lifeFoam, barrelPinch);
    syncOceanUniforms(backMat, params, theme, swellBoost, lifeAmp, lifeFoam, barrelPinch);

    // Zero-CPU volumetric foam update (positions & scale run 100% in FOAM_GPU_VERT!)
    syncFoamUniforms(foamPrimaryMat, params, theme, swellBoost, lifeAmp, lifeFoam, barrelPinch);
    syncFoamUniforms(chaseMat, params, theme, swellBoost, lifeAmp, lifeFoam, barrelPinch);

    if (!effectsEnabled) {
      return;
    }

    // Position God-Rays slicing diagonally across the dark inner barrel arch
    for (let i = 0; i < GOD_RAY_COUNT; i++) {
      const rayZ = -6 - i * 12;
      const bf = sampleWavePoint(0.48, rayZ, params, tmpPos);
      const ray = godRays[i];
      ray.visible = lifeAmp > 0.35 && (bf > 0.30 || inBarrelBlend > 0.10 || barrelPhase > 0.45);
      if (ray.visible) {
        ray.position.set(tmpPos.x - 1.8, tmpPos.y + 2.2, rayZ);
        const s = 0.92 + bf * 0.48 + swellBoost * 0.18 + inBarrelBlend * 0.32 + barrelPhase * 0.16;
        ray.scale.set(s, s * 1.12, 1);
      }
    }

    // Position soft misty "Eye of the Barrel" exit glow inside the hollow mouth opening
    const exitZ = -18;
    const exitBf = sampleWavePoint(0.38, exitZ, params, tmpPos);
    const flareStrength = THREE.MathUtils.clamp(
      (THREE.MathUtils.smoothstep(exitBf, 0.28, 0.86) * 0.30 +
        inBarrelBlend * 0.68 +
        barrelPhase * 0.22 +
        barrelSpit * 0.45) *
        THREE.MathUtils.smoothstep(lifeAmp, 0.3, 0.7),
      0,
      1.0
    );
    exitFlare.visible = flareStrength > 0.02;
    if (exitFlare.visible) {
      exitFlare.position.set(tmpPos.x - 2.0, Math.max(2.6, tmpPos.y + 1.6), exitZ);
      const pinchScale = 1.0 - barrelPinch * 0.36;
      const flareScale = (0.92 + swellBoost * 0.12 + inBarrelBlend * 0.30 + barrelPhase * 0.14 + barrelSpit * 0.25) * pinchScale;
      exitFlare.scale.set(Math.max(0.45, flareScale), Math.max(0.45, flareScale), 1);
      exitFlareMat.uniforms.uTime.value = params.time;
      exitFlareMat.uniforms.uIntensity.value = flareStrength;
      exitFlareMat.uniforms.uCoreColor.value.setRGB(1.0, 0.94, 0.82);
      exitFlareMat.uniforms.uHaloColor.value.setRGB(1.0, 0.78, 0.60);
      exitFlareMat.uniforms.uMintColor.value.copy(theme.waveMint);
    }

    rayMat.uniforms.uTime.value = params.time;
    rayMat.uniforms.uBoost.value = swellBoost;
    rayMat.uniforms.uBarrelBlend.value = inBarrelBlend;
    rayMat.uniforms.uSpit.value = barrelSpit;
    rayMat.uniforms.uColor.value.copy(theme.waveMint);
    rayMat.uniforms.uExitColor.value.setRGB(
      Math.min(1, theme.sunColor.r * 0.86 + 0.14),
      Math.min(1, theme.sunColor.g * 0.82 + 0.12),
      Math.min(1, theme.sunColor.b * 0.72 + 0.10)
    );
  }

  function dispose() {
    noiseTexture.dispose();
    geometry.dispose();
    waveMaterial.dispose();
    outerGeo.dispose();
    outerMat.dispose();
    backGeo.dispose();
    backMat.dispose();
    baseFoamGeo.dispose();
    foamPrimaryGeo.dispose();
    foamPrimaryMat.dispose();
    chasingFoamGeo.dispose();
    chaseMat.dispose();
    rayGeo.dispose();
    rayMat.dispose();
    exitFlareGeo.dispose();
    exitFlareMat.dispose();
  }

  return { group, waveMesh, outerOcean, backOcean, noiseTexture, setQuality, update, dispose };
}
