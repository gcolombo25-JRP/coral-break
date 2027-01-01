import * as THREE from 'three';
import { sampleWavePoint, type WaveEvalParams } from './waveMath';

export interface SeagullFlock {
  mesh: THREE.InstancedMesh;
  triangleCount: number;
  update: (
    time: number,
    dt: number,
    speed: number,
    waveParams?: WaveEvalParams,
    surferPos?: THREE.Vector3,
    maxCount?: number
  ) => void;
  dispose: () => void;
}

const MAX_SEAGULLS = 16;

interface BirdState {
  groupKind: 0 | 1 | 2; // 0 = ridge soarer, 1 = speed pass-by, 2 = distant thermal flock
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  scale: number;
  phase: number;
  flapFreq: number;
  flapAmp: number;
  glide: number;
  targetGlide: number;
  bank: number;
  headYaw: number;
  legsDown: number;
  tailSpread: number;
  modeTimer: number;
  baseOffsetX: number;
  baseOffsetY: number;
  baseOffsetZ: number;
  orbitRadius: number;
  orbitSpeed: number;
  cruisingSpeed: number;
}

interface GeomBuilder {
  positions: number[];
  normals: number[];
  colors: number[];
  partData: number[]; // vec4: (partId, span, side, reserved)
}

function pushTri(
  b: GeomBuilder,
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  c0: readonly [number, number, number],
  c1: readonly [number, number, number],
  c2: readonly [number, number, number],
  part0: readonly [number, number, number, number],
  part1: readonly [number, number, number, number],
  part2: readonly [number, number, number, number],
  smoothNormals?: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ]
): void {
  let n0: readonly [number, number, number];
  let n1: readonly [number, number, number];
  let n2: readonly [number, number, number];

  if (smoothNormals) {
    n0 = smoothNormals[0];
    n1 = smoothNormals[1];
    n2 = smoothNormals[2];
  } else {
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0];
    const vy = p2[1] - p0[1];
    const vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    n0 = [nx, ny, nz];
    n1 = [nx, ny, nz];
    n2 = [nx, ny, nz];
  }

  b.positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
  b.normals.push(n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2]);
  b.colors.push(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]);
  b.partData.push(
    part0[0],
    part0[1],
    part0[2],
    part0[3],
    part1[0],
    part1[1],
    part1[2],
    part1[3],
    part2[0],
    part2[1],
    part2[2],
    part2[3]
  );
}

function appendGeometry(
  b: GeomBuilder,
  rawGeo: THREE.BufferGeometry,
  partId: number,
  colorFn: (x: number, y: number, z: number, nx: number, ny: number, nz: number) => readonly [number, number, number],
  sideFn: (x: number) => number = () => 0,
  spanFn: (x: number, y: number, z: number) => number = () => 0
): void {
  const geo = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
  if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const pos = geo.attributes.position;
  const nrm = geo.attributes.normal;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = nrm.getX(i);
    const ny = nrm.getY(i);
    const nz = nrm.getZ(i);
    const col = colorFn(x, y, z, nx, ny, nz);
    b.positions.push(x, y, z);
    b.normals.push(nx, ny, nz);
    b.colors.push(col[0], col[1], col[2]);
    b.partData.push(partId, spanFn(x, y, z), sideFn(x), 0);
  }

  if (geo !== rawGeo) geo.dispose();
  rawGeo.dispose();
}

const WHITE: readonly [number, number, number] = [0.97, 0.985, 0.995];
const SOFT_WHITE: readonly [number, number, number] = [0.91, 0.94, 0.97];
const MANTLE_GRAY: readonly [number, number, number] = [0.60, 0.68, 0.75];
const DARK_TIP: readonly [number, number, number] = [0.09, 0.11, 0.14];
const BEAK_YELLOW: readonly [number, number, number] = [0.95, 0.74, 0.16];
const BEAK_RED_SPOT: readonly [number, number, number] = [0.88, 0.19, 0.14];
const EYE_DARK: readonly [number, number, number] = [0.05, 0.07, 0.10];
const FOOT_ORANGE: readonly [number, number, number] = [0.94, 0.56, 0.15];
const LEG_ORANGE: readonly [number, number, number] = [0.90, 0.50, 0.14];
// Dolphin-style countershading: deep blue back -> pale belly (mirrors lagoon dolphin 0x2c6f91 -> 0xe6f6fc)
const DOLPHIN_BLUE: readonly [number, number, number] = [0.09, 0.24, 0.34];
const DOLPHIN_MID: readonly [number, number, number] = [0.30, 0.52, 0.64];
const DOLPHIN_BELLY: readonly [number, number, number] = [0.90, 0.96, 0.99];

function mixCol(
  a: readonly [number, number, number],
  c: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (c[0] - a[0]) * k, a[1] + (c[1] - a[1]) * k, a[2] + (c[2] - a[2]) * k];
}

function buildWing(b: GeomBuilder, side: -1 | 1): void {
  // 8 span stations from shoulder (0.12) through carpal wrist (0.58) to notched primary tip (1.32)
  const stations = [
    { span: 0.0, x: 0.12, leadZ: -0.20, trailZ: 0.16, yOff: 0.05, thick: 0.068, camber: 0.032 },
    { span: 0.18, x: 0.28, leadZ: -0.23, trailZ: 0.15, yOff: 0.06, thick: 0.058, camber: 0.030 },
    { span: 0.36, x: 0.44, leadZ: -0.26, trailZ: 0.14, yOff: 0.07, thick: 0.048, camber: 0.026 },
    { span: 0.53, x: 0.61, leadZ: -0.28, trailZ: 0.12, yOff: 0.065, thick: 0.040, camber: 0.022 },
    { span: 0.70, x: 0.78, leadZ: -0.29, trailZ: 0.09, yOff: 0.055, thick: 0.031, camber: 0.017 },
    { span: 0.80, x: 0.96, leadZ: -0.21, trailZ: 0.10, yOff: 0.042, thick: 0.023, camber: 0.012 },
    { span: 0.90, x: 1.15, leadZ: -0.08, trailZ: 0.13, yOff: 0.028, thick: 0.016, camber: 0.008 },
    { span: 1.0, x: 1.32, leadZ: 0.08, trailZ: 0.17, yOff: 0.016, thick: 0.009, camber: 0.004 },
  ];

  // Cross-section profile: [chordFrac 0=lead..1=trail, topOffsetScale, bottomOffsetScale]
  const chordPts = [0.0, 0.32, 0.68, 1.0];

  const topColor = (span: number, cf: number): readonly [number, number, number] => {
    if (span >= 0.76) {
      // Iconic black primary tips with white apical mirror near outer tip
      if (span >= 0.92 && cf > 0.25 && cf < 0.72) return WHITE;
      return DARK_TIP;
    }
    if (span >= 0.66 && cf < 0.55) return DARK_TIP;
    // Crisp white trailing secondary border
    if (cf >= 0.78) return WHITE;
    return MANTLE_GRAY;
  };

  const botColor = (span: number, cf: number): readonly [number, number, number] => {
    if (span >= 0.78 && cf < 0.85) return DARK_TIP;
    if (span >= 0.90 && cf >= 0.4) return WHITE;
    return WHITE;
  };

  const samplePt = (
    st: (typeof stations)[number],
    cf: number,
    upper: boolean
  ): [number, number, number] => {
    const z = st.leadZ + (st.trailZ - st.leadZ) * cf;
    const arch = Math.sin(cf * Math.PI);
    const thickAt = st.thick * (upper ? 0.65 * Math.sin(Math.pow(cf, 0.65) * Math.PI) : -0.35 * arch);
    const y = st.yOff + st.camber * arch + thickAt;
    return [side * st.x, y, z];
  };

  const flip = side < 0;

  const emitQuad = (
    a: [number, number, number],
    bPt: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    ca: readonly [number, number, number],
    cb: readonly [number, number, number],
    cc: readonly [number, number, number],
    cd: readonly [number, number, number],
    pa: [number, number, number, number],
    pb: [number, number, number, number],
    pc: [number, number, number, number],
    pd: [number, number, number, number]
  ) => {
    if (!flip) {
      pushTri(b, a, c, bPt, ca, cc, cb, pa, pc, pb);
      pushTri(b, bPt, c, d, cb, cc, cd, pb, pc, pd);
    } else {
      pushTri(b, a, bPt, c, ca, cb, cc, pa, pb, pc);
      pushTri(b, bPt, d, c, cb, cd, cc, pb, pd, pc);
    }
  };

  for (let s = 0; s < stations.length - 1; s++) {
    const st0 = stations[s];
    const st1 = stations[s + 1];
    const p0Meta: [number, number, number, number] = [2, st0.span, side, 0];
    const p1Meta: [number, number, number, number] = [2, st1.span, side, 0];

    for (let c = 0; c < chordPts.length - 1; c++) {
      const cf0 = chordPts[c];
      const cf1 = chordPts[c + 1];
      // Upper airfoil skin (faces +Y)
      const u00 = samplePt(st0, cf0, true);
      const u01 = samplePt(st0, cf1, true);
      const u10 = samplePt(st1, cf0, true);
      const u11 = samplePt(st1, cf1, true);
      emitQuad(
        u00,
        u10,
        u01,
        u11,
        topColor(st0.span, cf0),
        topColor(st1.span, cf0),
        topColor(st0.span, cf1),
        topColor(st1.span, cf1),
        p0Meta,
        p1Meta,
        p0Meta,
        p1Meta
      );

      // Lower airfoil skin (faces -Y)
      const l00 = samplePt(st0, cf0, false);
      const l01 = samplePt(st0, cf1, false);
      const l10 = samplePt(st1, cf0, false);
      const l11 = samplePt(st1, cf1, false);
      emitQuad(
        l01,
        l11,
        l00,
        l10,
        botColor(st0.span, cf1),
        botColor(st1.span, cf1),
        botColor(st0.span, cf0),
        botColor(st1.span, cf0),
        p0Meta,
        p1Meta,
        p0Meta,
        p1Meta
      );
    }

    // Leading-edge cap for thick gull profile silhouette
    const tu0 = samplePt(st0, 0, true);
    const tl0 = samplePt(st0, 0, false);
    const tu1 = samplePt(st1, 0, true);
    const tl1 = samplePt(st1, 0, false);
    const lc0 = st0.span >= 0.72 ? DARK_TIP : SOFT_WHITE;
    const lc1 = st1.span >= 0.72 ? DARK_TIP : SOFT_WHITE;
    emitQuad(tl0, tl1, tu0, tu1, lc0, lc1, lc0, lc1, p0Meta, p1Meta, p0Meta, p1Meta);
  }

  // 5 distinct notched primary flight-feather tips fanning slightly outward-back
  for (let f = 0; f < 5; f++) {
    const t = f / 4;
    const baseX = side * (1.20 + (1 - t) * 0.11);
    const baseZ = 0.05 + t * 0.11;
    const baseY = 0.022 - t * 0.008;
    const tipLen = 0.16 - t * 0.03;
    const tipX = baseX + side * tipLen * (0.92 - t * 0.28);
    const tipZ = baseZ + tipLen * (0.28 + t * 0.58);
    const tipY = baseY + 0.015 - t * 0.006;
    const halfW = 0.024;
    const col = f === 0 ? WHITE : DARK_TIP;
    const meta: [number, number, number, number] = [2, Math.min(1, 0.94 + (1 - t) * 0.06), side, 0];

    const a: [number, number, number] = [baseX, baseY, baseZ - halfW];
    const bPt: [number, number, number] = [baseX, baseY, baseZ + halfW];
    const c: [number, number, number] = [tipX, tipY, tipZ];
    // Top + bottom faces for crisp double-sided feather silhouette without DoubleSide overdraw
    pushTri(b, a, c, bPt, col, col, col, meta, meta, meta);
    pushTri(b, a, bPt, c, col, col, col, meta, meta, meta);
  }
}

function buildTail(b: GeomBuilder): void {
  // 7 overlapping slender fanned tail feathers around pivot (0, 0.02, 0.36)
  const count = 7;
  for (let i = 0; i < count; i++) {
    const span = (i / (count - 1)) * 2 - 1; // -1..+1
    const angle = span * 0.18;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const len = 0.34 - Math.abs(span) * 0.04;
    const halfW = 0.044;
    const y = 0.022 - Math.abs(span) * 0.006;

    const r0L: [number, number, number] = [span * 0.03 - halfW * 0.65, y, 0.35];
    const r0R: [number, number, number] = [span * 0.03 + halfW * 0.65, y, 0.35];
    const r1L: [number, number, number] = [
      span * 0.03 + sinA * len - cosA * halfW,
      y - 0.012,
      0.35 + cosA * len + sinA * halfW,
    ];
    const r1R: [number, number, number] = [
      span * 0.03 + sinA * len + cosA * halfW,
      y - 0.012,
      0.35 + cosA * len - sinA * halfW,
    ];

    const centre = 1 - Math.abs(span); // centre feathers darker
    const root = mixCol(DOLPHIN_BELLY, DOLPHIN_MID, 0.35);
    const tip = mixCol(DOLPHIN_MID, DOLPHIN_BLUE, 0.35 + 0.65 * centre);
    const belly = mixCol(DOLPHIN_BELLY, DOLPHIN_MID, 0.25);
    const meta: [number, number, number, number] = [3, span, 0, 0];
    // Top face (+Y): pale root -> blue tip
    pushTri(b, r0L, r1L, r0R, root, tip, root, meta, meta, meta);
    pushTri(b, r0R, r1L, r1R, root, tip, tip, meta, meta, meta);
    // Bottom face (-Y): pale belly tone
    pushTri(b, r0L, r0R, r1L, DOLPHIN_BELLY, DOLPHIN_BELLY, belly, meta, meta, meta);
    pushTri(b, r0R, r1R, r1L, DOLPHIN_BELLY, belly, belly, meta, meta, meta);
  }
}

function buildLegAndFoot(b: GeomBuilder, side: -1 | 1): void {
  const hx = side * 0.068;
  const hy = -0.10;
  const hz = 0.08;
  const meta: [number, number, number, number] = [4, 0, side, 0];

  // Slender tarsus/shin cylinder hanging slightly forward-down in rest pose
  const shin = new THREE.CylinderGeometry(0.014, 0.012, 0.21, 5);
  shin.rotateX(0.18);
  shin.translate(hx, hy - 0.10, hz - 0.015);
  appendGeometry(
    b,
    shin,
    4,
    (_x, y) => mixCol(DOLPHIN_MID, LEG_ORANGE, (hy - 0.05 - y) / 0.18),
    () => side,
  );

  // 3-toed webbed foot pad extending toward -Z (tucks backward cleanly under tail when rotated -1.28 rad around X)
  const fy = hy - 0.205;
  const fz = hz - 0.035;
  const heel: [number, number, number] = [hx, fy, fz + 0.015];
  const toeL: [number, number, number] = [hx - 0.048, fy - 0.008, fz - 0.095];
  const toeM: [number, number, number] = [hx, fy - 0.01, fz - 0.115];
  const toeR: [number, number, number] = [hx + 0.048, fy - 0.008, fz - 0.095];

  const webTip = mixCol(FOOT_ORANGE, DOLPHIN_BLUE, 0.6);
  const webPale = mixCol(FOOT_ORANGE, DOLPHIN_BELLY, 0.45);
  pushTri(b, heel, toeL, toeM, FOOT_ORANGE, webTip, webTip, meta, meta, meta);
  pushTri(b, heel, toeM, toeR, FOOT_ORANGE, webTip, webTip, meta, meta, meta);
  // Underside so visible from below (pale like dolphin belly)
  pushTri(b, heel, toeM, toeL, webPale, webPale, webPale, meta, meta, meta);
  pushTri(b, heel, toeR, toeM, webPale, webPale, webPale, meta, meta, meta);
}

/**
 * Builds a single merged procedural seagull geometry (~650 triangles) matching the sculpted
 * aesthetic of the lagoon dolphins:
 * - part 0: streamlined body + tapered neck (white belly, silver-gray mantle)
 * - part 1: head, upper/lower yellow mandibles with iconic red gonys spot, glossy dark eyes
 * - part 2: 3-segment cambered airfoil wings with black primary tips, white mirrors & 5 notched feathers
 * - part 3: 7 fanned tail feathers
 * - part 4: articulated orange shins & webbed feet
 */
function buildSeagullGeometry(): { geometry: THREE.BufferGeometry; triangleCount: number } {
  const b: GeomBuilder = {
    positions: [],
    normals: [],
    colors: [],
    partData: [],
  };

  // 1. Body + Neck (part 0) — strictly ascending y so LatheGeometry normals face outward; rotateX(-pi/2) maps +y -> -Z
  const bodyPts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, -0.42),   // rump tip -> +Z
    new THREE.Vector2(0.065, -0.36),
    new THREE.Vector2(0.115, -0.24),
    new THREE.Vector2(0.155, -0.08),
    new THREE.Vector2(0.168, 0.06),  // deep gull breast -> -0.06 Z
    new THREE.Vector2(0.145, 0.20),
    new THREE.Vector2(0.105, 0.30),  // shoulder-neck fairing
    new THREE.Vector2(0.078, 0.38),  // neck base
    new THREE.Vector2(0.066, 0.44),
    new THREE.Vector2(0.0, 0.46),    // neck join -> -0.46 Z
  ];
  const bodyGeo = new THREE.LatheGeometry(bodyPts, 10);
  bodyGeo.rotateX(-Math.PI / 2);
  bodyGeo.scale(0.92, 0.88, 1.0);
  const bPos = bodyGeo.attributes.position;
  for (let i = 0; i < bPos.count; i++) {
    const z = bPos.getZ(i);
    if (z < -0.20) {
      const lift = THREE.MathUtils.smoothstep(-z, 0.20, 0.46) * 0.115;
      bPos.setY(i, bPos.getY(i) + lift);
    }
  }
  bodyGeo.computeVertexNormals();
  appendGeometry(b, bodyGeo, 0, (_x, y, z, _nx, ny) => {
    if (ny > 0.22 && z > -0.26) return MANTLE_GRAY;
    if (y > 0.06 && z > -0.18 && z < 0.34) return SOFT_WHITE;
    return WHITE;
  });

  // 2. Head (part 1) — strictly ascending y so normals face outward (+y -> -Z forehead/beak)
  const headPts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, -0.165),
    new THREE.Vector2(0.048, -0.15),
    new THREE.Vector2(0.082, -0.10),
    new THREE.Vector2(0.102, -0.02),
    new THREE.Vector2(0.095, 0.05),
    new THREE.Vector2(0.066, 0.12),
    new THREE.Vector2(0.0, 0.14),
  ];
  const headGeo = new THREE.LatheGeometry(headPts, 8);
  headGeo.rotateX(-Math.PI / 2);
  headGeo.scale(0.92, 0.94, 1.05);
  headGeo.translate(0, 0.145, -0.45);
  appendGeometry(b, headGeo, 1, (_x, y, _z, _nx, ny) => {
    // Hood: blue crown fading smoothly through mid-blue to pale cheeks/throat
    const dorsal = Math.min(1, Math.max(0, (ny - 0.15) / 0.6)) * Math.min(1, Math.max(0, (y - 0.12) / 0.09));
    const mid = mixCol(DOLPHIN_BELLY, DOLPHIN_MID, dorsal * 1.6);
    return mixCol(mid, DOLPHIN_BLUE, (dorsal - 0.5) * 2);
  });

  // Upper mandible (hooked yellow beak)
  const upperBeak = new THREE.ConeGeometry(0.036, 0.22, 6);
  upperBeak.rotateX(-Math.PI / 2 - 0.14);
  upperBeak.scale(0.76, 0.82, 1.0);
  upperBeak.translate(0, 0.132, -0.665);
  appendGeometry(b, upperBeak, 1, (_x, _y, z) => (z < -0.75 ? SOFT_WHITE : BEAK_YELLOW));

  // Lower mandible (yellow with iconic red gonys spot near tip!)
  const lowerBeak = new THREE.ConeGeometry(0.028, 0.18, 5);
  lowerBeak.rotateX(-Math.PI / 2 + 0.06);
  lowerBeak.scale(0.72, 0.68, 1.0);
  lowerBeak.translate(0, 0.106, -0.648);
  appendGeometry(b, lowerBeak, 1, (_x, y, z) =>
    z < -0.67 && z > -0.74 && y < 0.12 ? BEAK_RED_SPOT : BEAK_YELLOW
  );

  // Glossy dark eyes (×2)
  for (const side of [-1, 1] as const) {
    const eye = new THREE.SphereGeometry(0.024, 5, 4);
    eye.translate(side * 0.072, 0.168, -0.515);
    appendGeometry(b, eye, 1, () => EYE_DARK, () => side);
  }

  // 3. Cambered 3-segment wings (part 2)
  buildWing(b, -1);
  buildWing(b, 1);

  // 4. Fanned tail feathers (part 3)
  buildTail(b);

  // 5. Legs & webbed feet (part 4)
  buildLegAndFoot(b, -1);
  buildLegAndFoot(b, 1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(b.colors, 3));
  geometry.setAttribute('aPartData', new THREE.Float32BufferAttribute(b.partData, 4));
  geometry.computeBoundingSphere();

  return { geometry, triangleCount: Math.floor(b.positions.length / 9) };
}

/**
 * Creates a single InstancedMesh seagull flock (1 draw call total for up to 16 birds)
 * with 100% GPU vertex-shader wing articulation, M-glide folding, body bounce,
 * head stabilization/tracking, fanned tail steering, and retractable webbed feet.
 */
export function createSeagulls(): SeagullFlock {
  const { geometry, triangleCount } = buildSeagullGeometry();

  const animAData = new Float32Array(MAX_SEAGULLS * 4); // (phase, flapFreq, glide, bank)
  const animBData = new Float32Array(MAX_SEAGULLS * 4); // (headYaw, legsDown, tailSpread, flapAmp)
  const animAAttr = new THREE.InstancedBufferAttribute(animAData, 4);
  const animBAttr = new THREE.InstancedBufferAttribute(animBData, 4);
  animAAttr.setUsage(THREE.DynamicDrawUsage);
  animBAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aAnimA', animAAttr);
  geometry.setAttribute('aAnimB', animBAttr);

  const timeUniform = { value: 0 };

  const material = new THREE.MeshLambertMaterial({
    vertexColors: true,
  });
  material.customProgramCacheKey = () => 'seagull-gpu-v1';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      /* glsl */ `
      #include <common>
      uniform float uTime;
      attribute vec4 aPartData;
      attribute vec4 aAnimA;
      attribute vec4 aAnimB;

      vec2 sgRot2(vec2 v, float a) {
        float c = cos(a);
        float s = sin(a);
        return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
      }

      void sgApplyDeform(inout vec3 p, inout vec3 n) {
        float part = aPartData.x;
        float span = aPartData.y;
        float side = aPartData.z;

        float phase = aAnimA.x;
        float flapFreq = aAnimA.y;
        float glide = aAnimA.z;
        float bank = aAnimA.w;

        float headYaw = aAnimB.x;
        float legsDown = aAnimB.y;
        float tailSpread = aAnimB.z;
        float flapAmp = aAnimB.w;

        float w = uTime * flapFreq + phase;

        if (part > 1.5 && part < 2.5) {
          // 3-joint articulated wing with whip phase lag (shoulder -> elbow -> wrist)
          float a1 = mix(flapAmp * sin(w), 0.14, glide);
          float a2 = mix(flapAmp * 0.62 * sin(w - 0.62), -0.11, glide);
          float a3 = mix(flapAmp * 0.42 * sin(w - 1.15), -0.22, glide);

          // Wrist sweep-back during high-speed gliding
          if (span > 0.62) {
            float wristT = clamp((span - 0.62) / 0.38, 0.0, 1.0);
            float sweep = glide * 0.28 * wristT;
            vec3 pw = p - vec3(side * 0.78, 0.055, -0.10);
            vec2 rxz = sgRot2(pw.xz, side * sweep);
            p.x = side * 0.78 + rxz.x;
            p.z = -0.10 + rxz.y;
            vec2 nxz = sgRot2(n.xz, side * sweep);
            n.x = nxz.x;
            n.z = nxz.y;
          }

          // Sequential rotations from distal wrist pivot -> elbow pivot -> shoulder pivot
          float w3 = smoothstep(0.60, 0.74, span);
          if (w3 > 0.001) {
            vec3 piv3 = vec3(side * 0.78, 0.055, 0.0);
            float ang3 = side * a3 * w3;
            vec2 xy = sgRot2(p.xy - piv3.xy, ang3);
            p.xy = piv3.xy + xy;
            n.xy = sgRot2(n.xy, ang3);
          }

          float w2 = smoothstep(0.28, 0.42, span);
          if (w2 > 0.001) {
            vec3 piv2 = vec3(side * 0.44, 0.07, 0.0);
            float ang2 = side * a2 * w2;
            vec2 xy = sgRot2(p.xy - piv2.xy, ang2);
            p.xy = piv2.xy + xy;
            n.xy = sgRot2(n.xy, ang2);
          }

          vec3 piv1 = vec3(side * 0.12, 0.05, 0.0);
          float ang1 = side * a1;
          vec2 xy1 = sgRot2(p.xy - piv1.xy, ang1);
          p.xy = piv1.xy + xy1;
          n.xy = sgRot2(n.xy, ang1);
        } else if (part > 0.5 && part < 1.5) {
          // Head tracking yaw + horizon stabilization counter-roll
          vec3 pivH = vec3(0.0, 0.12, -0.34);
          vec3 rel = p - pivH;
          vec2 rxy = sgRot2(rel.xy, -bank * 0.45);
          rel.xy = rxy;
          vec2 rxz = sgRot2(rel.xz, headYaw);
          rel.xz = rxz;
          p = pivH + rel;

          n.xy = sgRot2(n.xy, -bank * 0.45);
          n.xz = sgRot2(n.xz, headYaw);
        } else if (part > 2.5 && part < 3.5) {
          // Tail feather fan spread + steering bank twist + slight glide drop
          vec3 pivT = vec3(0.0, 0.02, 0.35);
          vec3 rel = p - pivT;
          float fanYaw = span * (0.06 + tailSpread * 0.36);
          vec2 rxz = sgRot2(rel.xz, fanYaw);
          rel.xz = rxz;
          vec2 ryz = sgRot2(rel.yz, glide * 0.08);
          rel.yz = ryz;
          rel.xy = sgRot2(rel.xy, bank * 0.35);
          p = pivT + rel;

          n.xz = sgRot2(n.xz, fanYaw);
          n.yz = sgRot2(n.yz, glide * 0.08);
          n.xy = sgRot2(n.xy, bank * 0.35);
        } else if (part > 3.5) {
          // Retractable legs & webbed feet (tucked sleekly backward in flight, lowered on glide/approach)
          vec3 pivL = vec3(side * 0.068, -0.10, 0.08);
          vec3 rel = p - pivL;
          float legAngle = mix(-1.28, 0.18, legsDown);
          vec2 ryz = sgRot2(rel.yz, legAngle);
          rel.yz = ryz;
          p = pivL + rel;
          n.yz = sgRot2(n.yz, legAngle);
        }

        // Subtle aerodynamic body counter-bob opposing wing downstroke
        p.y += -0.045 * flapAmp * sin(w) * (1.0 - glide);
      }
      `
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <beginnormal_vertex>',
      /* glsl */ `
      #include <beginnormal_vertex>
      vec3 sgDummyPos = vec3(position);
      sgApplyDeform(sgDummyPos, objectNormal);
      `
    );

    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      /* glsl */ `
      #include <begin_vertex>
      vec3 sgDummyNorm = vec3(normal);
      sgApplyDeform(transformed, sgDummyNorm);
      `
    );
  };

  const mesh = new THREE.InstancedMesh(geometry, material, MAX_SEAGULLS);
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  // Initialize 3 distinct flight groups for close-up detail + speed parallax + depth
  const birds: BirdState[] = [];
  for (let i = 0; i < MAX_SEAGULLS; i++) {
    const groupKind: 0 | 1 | 2 = i < 5 ? 0 : i < 11 ? 1 : 2;
    if (groupKind === 0) {
      // Ridge Soarers pacing alongside/above the breaking wave crest
      birds.push({
        groupKind: 0,
        pos: new THREE.Vector3(-4 + (i % 3) * 2.2, 8.5 + i * 0.6, -8 - i * 6.2),
        vel: new THREE.Vector3(),
        yaw: 0,
        pitch: 0,
        roll: 0,
        scale: 0.92 + (i % 3) * 0.14,
        phase: i * 1.37,
        flapFreq: 5.4 + (i % 4) * 0.35,
        flapAmp: 0.48,
        glide: 0.6,
        targetGlide: 0.85,
        bank: 0,
        headYaw: 0,
        legsDown: 0.05,
        tailSpread: 0.25,
        modeTimer: 1.5 + i * 0.8,
        baseOffsetX: -2.5 + (i % 3) * 1.8 - Math.floor(i / 3) * 1.5,
        baseOffsetY: 2.3 + (i % 3) * 0.85,
        baseOffsetZ: -6 - i * 5.8,
        orbitRadius: 2.2 + (i % 2) * 1.2,
        orbitSpeed: 0.45 + i * 0.06,
        cruisingSpeed: 10,
      });
    } else if (groupKind === 1) {
      // Speed Pass-bys racing past the camera with exhilarating relative parallax
      const idx = i - 5;
      birds.push({
        groupKind: 1,
        pos: new THREE.Vector3(-12 + (idx % 4) * 3.4, 4.6 + (idx % 3) * 1.8, -22 - idx * 14),
        vel: new THREE.Vector3(),
        yaw: Math.PI, // flying toward camera (+Z)
        pitch: 0,
        roll: 0,
        scale: 0.86 + (idx % 3) * 0.12,
        phase: 0.7 + idx * 1.15,
        flapFreq: 6.2 + (idx % 3) * 0.45,
        flapAmp: 0.56,
        glide: 0.2,
        targetGlide: 0.35,
        bank: 0,
        headYaw: 0,
        legsDown: 0.0,
        tailSpread: 0.2,
        modeTimer: 1.2 + idx * 0.5,
        baseOffsetX: -12 + (idx % 4) * 3.4,
        baseOffsetY: 4.5 + (idx % 3) * 1.75,
        baseOffsetZ: -62 - idx * 6.0,
        orbitRadius: 1.6,
        orbitSpeed: 0.75 + idx * 0.08,
        cruisingSpeed: 6.5 + (idx % 3) * 2.2,
      });
    } else {
      // Distant thermal flock high in the sky
      const idx = i - 11;
      birds.push({
        groupKind: 2,
        pos: new THREE.Vector3(-24 + idx * 8, 13.5 + (idx % 3) * 2.8, -48 - idx * 13),
        vel: new THREE.Vector3(),
        yaw: 0.8,
        pitch: 0,
        roll: 0,
        scale: 0.82 + (idx % 3) * 0.16,
        phase: idx * 2.05,
        flapFreq: 4.8 + (idx % 3) * 0.3,
        flapAmp: 0.44,
        glide: 0.75,
        targetGlide: 0.9,
        bank: 0,
        headYaw: 0,
        legsDown: 0,
        tailSpread: 0.45,
        modeTimer: 2.2 + idx * 0.9,
        baseOffsetX: -22 + idx * 7.5,
        baseOffsetY: 13.5 + (idx % 3) * 2.8,
        baseOffsetZ: -64 - idx * 10,
        orbitRadius: 9 + idx * 2.4,
        orbitSpeed: 0.24 + idx * 0.03,
        cruisingSpeed: 8,
      });
    }
  }

  // Scratch objects (zero per-frame allocations)
  const tmpDummy = new THREE.Object3D();
  const tmpWavePt = new THREE.Vector3();
  const tmpLookTarget = new THREE.Vector3(0, 2, 0);

  function update(
    time: number,
    dt: number,
    speed: number,
    waveParams?: WaveEvalParams,
    surferPos?: THREE.Vector3,
    maxCount = MAX_SEAGULLS
  ) {
    timeUniform.value = time;
    const clampedCount = Math.max(0, Math.min(MAX_SEAGULLS, maxCount));
    mesh.count = clampedCount;
    const safeDt = Math.min(Math.max(dt, 0), 0.05);
    const focus = surferPos ?? tmpLookTarget;

    for (let i = 0; i < clampedCount; i++) {
      const b = birds[i];

      b.modeTimer -= safeDt;
      if (b.modeTimer <= 0) {
        if (b.groupKind === 0) {
          b.targetGlide = b.targetGlide > 0.5 ? 0.1 : 0.92;
          b.modeTimer = b.targetGlide > 0.5 ? 2.4 + ((i * 37) % 10) * 0.2 : 1.1 + ((i * 19) % 7) * 0.15;
        } else if (b.groupKind === 1) {
          b.targetGlide = b.targetGlide > 0.5 ? 0.08 : 0.72;
          b.modeTimer = 1.4 + ((i * 23) % 8) * 0.2;
        } else {
          b.targetGlide = 0.85;
          b.modeTimer = 3.5;
        }
      }

      let targetRoll = 0;
      let targetYaw = b.yaw;
      let targetPitch = 0;
      let targetLegs = 0.0;
      let targetTail = 0.18;

      if (b.groupKind === 0) {
        // Soar directly over the live crest uplift, tracking the surfer
        const swayZ = Math.sin(time * b.orbitSpeed + b.phase) * 3.8;
        const targetZ = b.baseOffsetZ + swayZ;
        let crestX = -1.5;
        let crestY = 6.2;
        if (waveParams) {
          sampleWavePoint(0.86, targetZ, waveParams, tmpWavePt);
          crestX = tmpWavePt.x;
          crestY = tmpWavePt.y;
        }
        const swayX = Math.cos(time * b.orbitSpeed * 0.9 + b.phase) * b.orbitRadius;
        const nextX = crestX + b.baseOffsetX + swayX;
        const nextY = Math.max(4.6, crestY + b.baseOffsetY + Math.sin(time * 0.8 + b.phase) * 0.45);
        const dx = nextX - b.pos.x;
        const dz = targetZ - b.pos.z;
        b.pos.x = THREE.MathUtils.damp(b.pos.x, nextX, 3.2, safeDt);
        b.pos.y = THREE.MathUtils.damp(b.pos.y, nextY, 3.0, safeDt);
        b.pos.z = THREE.MathUtils.damp(b.pos.z, targetZ, 3.2, safeDt);
        targetRoll = THREE.MathUtils.clamp(-dx * 0.25 - Math.sin(time * b.orbitSpeed + b.phase) * 0.22, -0.55, 0.55);
        targetYaw = THREE.MathUtils.clamp(Math.sin(time * 0.4 + b.phase) * 0.26, -0.4, 0.4);
        targetPitch = THREE.MathUtils.clamp(-dz * 0.08, -0.2, 0.2);
        targetTail = 0.22 + Math.abs(targetRoll) * 0.9;
        targetLegs = 0.05;
      } else if (b.groupKind === 1) {
        // Streak past camera with surfer-relative speed parallax
        const relSpeed = Math.max(8, speed * 0.82 + b.cruisingSpeed);
        b.pos.z += relSpeed * safeDt;
        const weave = Math.sin(time * b.orbitSpeed + b.phase);
        const nextX = b.baseOffsetX + weave * 2.2;
        b.pos.x = THREE.MathUtils.damp(b.pos.x, nextX, 4.0, safeDt);
        b.pos.y = b.baseOffsetY + Math.cos(time * 1.15 + b.phase) * 0.55;
        targetYaw = Math.PI + Math.cos(time * b.orbitSpeed + b.phase) * 0.16;
        targetRoll = THREE.MathUtils.clamp(weave * 0.36, -0.48, 0.48);
        targetPitch = -0.06;

        // Briefly fan tail & lower webbed feet when passing close to camera for readable silhouette
        const nearCam = b.pos.z > -12 && b.pos.z < 14;
        targetLegs = nearCam ? 0.58 : 0.0;
        targetTail = nearCam ? 0.65 : 0.18 + Math.abs(targetRoll) * 0.7;

        if (b.pos.z > 18) {
          b.pos.z = -58 - ((i * 17 + Math.floor(time * 7)) % 32);
          b.baseOffsetX = -13.5 + ((i * 5.3 + time * 1.7) % 13.0);
          b.baseOffsetY = 4.2 + ((i * 2.1 + time * 0.9) % 5.2);
          b.pos.x = b.baseOffsetX;
          b.pos.y = b.baseOffsetY;
        }
      } else {
        // High thermal circling
        const ang = time * b.orbitSpeed + b.phase;
        const cx = b.baseOffsetX;
        const cz = b.baseOffsetZ;
        b.pos.x = cx + Math.cos(ang) * b.orbitRadius;
        b.pos.z = cz + Math.sin(ang) * b.orbitRadius;
        b.pos.y = b.baseOffsetY + Math.sin(time * 0.35 + b.phase) * 1.2;
        // Tangent heading matching nose at -Z
        targetYaw = -ang;
        targetRoll = 0.28;
        targetPitch = 0.04;
        targetTail = 0.52;
        targetLegs = 0.0;
      }

      // Compute head yaw toward surfer clamped to ±0.45 rad
      const toSurferX = focus.x - b.pos.x;
      const toSurferZ = focus.z - b.pos.z;
      const worldAngleToSurfer = Math.atan2(-toSurferX, -toSurferZ);
      let relHead = worldAngleToSurfer - b.yaw;
      while (relHead > Math.PI) relHead -= Math.PI * 2;
      while (relHead < -Math.PI) relHead += Math.PI * 2;
      const targetHeadYaw = THREE.MathUtils.clamp(relHead, -0.45, 0.45);

      b.glide = THREE.MathUtils.damp(b.glide, b.targetGlide, 3.0, safeDt);
      b.bank = THREE.MathUtils.damp(b.bank, targetRoll, 4.0, safeDt);
      b.yaw = THREE.MathUtils.damp(b.yaw, targetYaw, 4.5, safeDt);
      b.pitch = THREE.MathUtils.damp(b.pitch, targetPitch, 4.0, safeDt);
      b.headYaw = THREE.MathUtils.damp(b.headYaw, targetHeadYaw, 5.0, safeDt);
      b.legsDown = THREE.MathUtils.damp(b.legsDown, targetLegs, 5.2, safeDt);
      b.tailSpread = THREE.MathUtils.damp(b.tailSpread, targetTail, 4.5, safeDt);
      b.roll = b.bank;

      tmpDummy.position.copy(b.pos);
      tmpDummy.rotation.set(b.pitch, b.yaw, b.roll, 'YXZ');
      tmpDummy.scale.setScalar(b.scale);
      tmpDummy.updateMatrix();
      mesh.setMatrixAt(i, tmpDummy.matrix);

      const o = i * 4;
      animAData[o] = b.phase;
      animAData[o + 1] = b.flapFreq;
      animAData[o + 2] = b.glide;
      animAData[o + 3] = b.bank;

      animBData[o] = b.headYaw;
      animBData[o + 1] = b.legsDown;
      animBData[o + 2] = b.tailSpread;
      animBData[o + 3] = b.flapAmp;
    }

    mesh.instanceMatrix.needsUpdate = true;
    animAAttr.needsUpdate = true;
    animBAttr.needsUpdate = true;
  }

  function dispose() {
    geometry.dispose();
    material.dispose();
  }

  return { mesh, triangleCount, update, dispose };
}
