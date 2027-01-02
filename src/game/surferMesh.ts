import * as THREE from 'three';
import type { BoardSkin, BoardSkinId } from '../types/game';
import { getBoardSkin } from './constants';

export interface SurferVisuals {
  root: THREE.Group;
  tiltGroup: THREE.Group;
  boardGroup: THREE.Group;
  characterGroup: THREE.Group;
  setSkin: (skinId: BoardSkinId) => void;
  updatePose: (opts: {
    time: number;
    lean: number; // -1..1 carving bank
    crouch: number; // 0..1 tuck / pump crouch (high in barrel)
    airborne: boolean;
    spinAngle: number; // aerial 360 spin
    flipAngle: number; // aerial grab/flip
    inBarrel: boolean;
    invulnBlink: boolean;
    snapYaw?: number; // temporary tail-slide cutback yaw kick
    waveU?: number; // parametric wave position (0..1) for trough bank clamping
    barrelPinch?: number; // 0..1 tube pinching headroom compression
    pump?: number; // 0..1 pumping drive compression/extension rhythm
    whitewater?: number; // 0..1 foam turbulence chatter & bracing stance
    boardPitch?: number; // radians dynamic nose lift / landing compression
    wallDrag?: number; // 0..1 right hand skimming the inner barrel wall
  }) => void;
  dispose: () => void;
}

export interface CreateSurferOptions {
  detail?: 'high' | 'lod';
}

const LEASH_SEGMENTS = 10;
const LEASH_RADIAL = 6;
const LIMB_BASE_LEN = 0.4;

// ---------- Procedural PBR Textures (Zero External Assets) ----------

function createBoardTexture(skin: BoardSkin): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = skin.deckSecondary;
  ctx.fillRect(0, 0, 256, 512);

  // Diagonal nose dip
  ctx.fillStyle = skin.deckPrimary;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(256, 0);
  ctx.lineTo(256, 200);
  ctx.lineTo(0, 255);
  ctx.closePath();
  ctx.fill();

  // Accent stripe
  ctx.fillStyle = skin.stripeColor;
  ctx.beginPath();
  ctx.moveTo(0, 244);
  ctx.lineTo(256, 189);
  ctx.lineTo(256, 224);
  ctx.lineTo(0, 279);
  ctx.closePath();
  ctx.fill();

  // Warm wooden center stringer
  ctx.fillStyle = 'rgba(72, 46, 26, 0.72)';
  ctx.fillRect(125, 0, 6, 512);

  // Subtle waxed texture patches across middle standing zone
  ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
  for (let i = 0; i < 160; i++) {
    const sx = 38 + ((i * 73) % 180);
    const sy = 160 + ((i * 137) % 210);
    const r = 1.5 + (i % 3) * 0.9;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Tail traction pad with diamond tread grid
  ctx.fillStyle = '#102833';
  ctx.beginPath();
  ctx.roundRect(66, 382, 124, 108, 16);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  for (let y = 390; y < 486; y += 8) {
    for (let x = 74; x < 184; x += 8) {
      ctx.beginPath();
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x + 3, y);
      ctx.lineTo(x, y + 3);
      ctx.lineTo(x - 3, y);
      ctx.closePath();
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createBoardRoughnessTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Glossy clearcoated resin nose/rail baseline (low roughness ~0.12)
  ctx.fillStyle = 'rgb(32, 32, 32)';
  ctx.fillRect(0, 0, 128, 256);

  // Matte wax bumps across mid deck
  for (let i = 0; i < 220; i++) {
    const sx = 18 + ((i * 53) % 92);
    const sy = 76 + ((i * 97) % 108);
    ctx.fillStyle = i % 2 === 0 ? 'rgb(168, 168, 168)' : 'rgb(140, 140, 140)';
    ctx.beginPath();
    ctx.arc(sx, sy, 1.8 + (i % 3) * 0.7, 0, Math.PI * 2);
    ctx.fill();
  }

  // High-roughness traction pad (rubber grip)
  ctx.fillStyle = 'rgb(220, 220, 220)';
  ctx.beginPath();
  ctx.roundRect(33, 191, 62, 54, 8);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createNeopreneBumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 64, 64);

  for (let y = 0; y < 64; y += 2) {
    for (let x = 0; x < 64; x += 2) {
      const v = ((x + y) & 2) === 0 ? 152 : 104;
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(x, y, 2, 2);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.needsUpdate = true;
  return tex;
}

function createSoftShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 10, 64, 64, 58);
  grad.addColorStop(0, 'rgba(2, 28, 40, 0.78)');
  grad.addColorStop(0.52, 'rgba(2, 38, 52, 0.42)');
  grad.addColorStop(1, 'rgba(3, 52, 64, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createSprayFanTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Deterministic pseudo-random helper so procedural spray stays crisp and reproducible
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // 1. Broad soft billowing sea-spray mist core near the rail base (bottom = v=0)
  for (let i = 0; i < 42; i++) {
    const t = i / 41;
    const cx = 24 + t * (w - 48) + (rand() - 0.5) * 18;
    const arch = Math.sin(t * Math.PI);
    const cy = h - 10 - rand() * (34 + arch * 54);
    const r = 16 + rand() * 28;
    const alpha = (0.14 + rand() * 0.22) * (0.4 + arch * 0.6);
    const g = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, r);
    g.addColorStop(0, `rgba(255, 255, 255, ${alpha.toFixed(3)})`);
    g.addColorStop(0.55, `rgba(222, 251, 255, ${(alpha * 0.5).toFixed(3)})`);
    g.addColorStop(1, 'rgba(205, 246, 255, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. Curved wispy water streaks sweeping outward and backward toward the tail (+X)
  for (let i = 0; i < 26; i++) {
    const t = 0.08 + rand() * 0.82;
    const arch = Math.sin(t * Math.PI);
    const x0 = t * w;
    const y0 = h - 4 - rand() * 14;
    const dx = 18 + rand() * 38;
    const dy = -(24 + arch * 52 + rand() * 22);
    const grad = ctx.createLinearGradient(x0, y0, x0 + dx, y0 + dy);
    grad.addColorStop(0, `rgba(255, 255, 255, ${(0.28 + rand() * 0.24).toFixed(3)})`);
    grad.addColorStop(0.55, 'rgba(224, 252, 255, 0.16)');
    grad.addColorStop(1, 'rgba(210, 248, 255, 0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 3 + rand() * 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(x0 + dx * 0.3, y0 + dy * 0.65, x0 + dx, y0 + dy);
    ctx.stroke();
  }

  // 3. Fine sparkling water droplets thrown clear of the crest
  for (let i = 0; i < 110; i++) {
    const t = 0.06 + rand() * 0.88;
    const arch = Math.sin(t * Math.PI);
    const px = t * w + (rand() - 0.5) * 16;
    const py = h - 14 - Math.pow(rand(), 0.72) * (54 + arch * 52);
    const pr = 1.0 + rand() * 2.6;
    const pa = 0.28 + rand() * 0.52;
    ctx.fillStyle = `rgba(248, 255, 255, ${pa.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Feathered border mask so polygon edges are completely invisible
  ctx.globalCompositeOperation = 'destination-in';
  const vMask = ctx.createLinearGradient(0, h, 0, 0);
  vMask.addColorStop(0.0, 'rgba(255,255,255,0.92)');
  vMask.addColorStop(0.18, 'rgba(255,255,255,1.0)');
  vMask.addColorStop(0.68, 'rgba(255,255,255,0.72)');
  vMask.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = vMask;
  ctx.fillRect(0, 0, w, h);

  const hMask = ctx.createLinearGradient(0, 0, w, 0);
  hMask.addColorStop(0.0, 'rgba(255,255,255,0.0)');
  hMask.addColorStop(0.16, 'rgba(255,255,255,1.0)');
  hMask.addColorStop(0.82, 'rgba(255,255,255,1.0)');
  hMask.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = hMask;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

// ---------- Exact Rocker Surfboard Surface Math ----------

function boardHalfWidth(v: number): number {
  if (v < 0.02) return 0.03 + v * 2.5;
  const w = Math.sin(Math.pow(v, 0.72) * Math.PI * 0.94);
  const tailTaper = v > 0.76 ? 1.0 - (v - 0.76) * 1.45 : 1.0;
  return Math.max(0.04, 0.5 * w * Math.max(0.42, tailTaper));
}

function boardRockerY(v: number): number {
  const noseLift = Math.pow(Math.max(0, (0.42 - v) / 0.42), 2.2) * 0.24;
  const tailLift = Math.pow(Math.max(0, (v - 0.65) / 0.35), 2.0) * 0.11;
  return noseLift + tailLift;
}

function boardDeckY(x: number, z: number): number {
  const v = THREE.MathUtils.clamp((z + 1.52) / 2.88, 0, 1);
  const hw = boardHalfWidth(v);
  const ct = THREE.MathUtils.clamp(x / hw, -0.96, 0.96);
  const st = Math.sqrt(Math.max(0, 1 - ct * ct));
  const thick = 0.042 + 0.055 * Math.sin(v * Math.PI);
  const topDome = Math.pow(st, 0.72) * thick * 0.85;
  return boardRockerY(v) + 0.06 + topDome;
}

// ---------- Procedural Anatomical Geometries ----------

function buildRockerBoardGeometry(lenSegs: number, ringSegs: number): THREE.BufferGeometry {
  const verts = (lenSegs + 1) * (ringSegs + 1);
  const positions = new Float32Array(verts * 3);
  const uvs = new Float32Array(verts * 2);
  const indices: number[] = [];

  let vi = 0;
  let ui = 0;
  for (let i = 0; i <= lenSegs; i++) {
    const v = i / lenSegs;
    const z = -1.52 + v * 2.88; // Nose = -Z, Tail = +Z
    const hw = boardHalfWidth(v);
    const thick = 0.042 + 0.055 * Math.sin(v * Math.PI);
    const rk = boardRockerY(v);
    for (let j = 0; j <= ringSegs; j++) {
      const t = (j / ringSegs) * Math.PI * 2;
      const ct = Math.cos(t);
      const st = Math.sin(t);
      const x = ct * hw;
      let y = st >= 0 ? Math.pow(st, 0.72) * thick * 0.85 : -Math.pow(-st, 0.85) * thick * 0.68;
      if (st < -0.25) y += 0.012 * (1 - ct * ct); // subtle bottom concave
      y += rk + 0.06;

      positions[vi++] = x;
      positions[vi++] = y;
      positions[vi++] = z;
      uvs[ui++] = THREE.MathUtils.clamp(x / 1.04 + 0.5, 0, 1);
      // Canvas Y=0 is top (nose), UV v=1 is top in Three.js -> flip V
      uvs[ui++] = 1 - v;
    }
  }

  const stride = ringSegs + 1;
  for (let i = 0; i < lenSegs; i++) {
    for (let j = 0; j < ringSegs; j++) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildCurvedFinGeometry(): THREE.BufferGeometry {
  const rows = 8;
  const cols = 10;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let side = -1; side <= 1; side += 2) {
    const baseOff = positions.length / 3;
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      const y = -v * 0.25;
      const lead = v * 0.15 + v * v * 0.09;
      const chord = 0.24 * (1 - v * 0.65);
      for (let c = 0; c <= cols; c++) {
        const u = c / cols;
        const z = lead + u * chord - 0.12;
        const foil = Math.sin(u * Math.PI) * 0.022 * (1 - v * 0.6);
        positions.push(side * foil, y, z);
        uvs.push(u, v);
      }
    }
    const stride = cols + 1;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const a = baseOff + r * stride + c;
        const b = a + stride;
        if (side > 0) indices.push(a, a + 1, b, a + 1, b + 1, b);
        else indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildLathe(profile: Array<[number, number]>, segs: number): THREE.LatheGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(Math.max(0.001, r), y));
  return new THREE.LatheGeometry(pts, segs);
}

/** Sculpted anatomical foot: sole sits strictly at y=0, toes face -Z, ankle socket at (0, 0.072, 0.032). */
function buildFootGeometry(): THREE.BufferGeometry {
  const slices: Array<[number, number, number, number]> = [
    [0.085, 0.002, 0.025, 0.012],
    [0.07, 0.032, 0.066, 0.004],
    [0.035, 0.038, 0.078, 0.0],
    [-0.015, 0.034, 0.06, 0.008],
    [-0.075, 0.047, 0.046, 0.0],
    [-0.125, 0.044, 0.03, 0.002],
    [-0.155, 0.03, 0.018, 0.006],
    [-0.168, 0.002, 0.01, 0.008],
  ];
  const ring = 14;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < slices.length; i++) {
    const [z, hw, h, lift] = slices[i];
    for (let j = 0; j <= ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      const x = Math.cos(a) * hw;
      const sa = Math.sin(a);
      const y = sa < 0 ? lift : lift + Math.pow(sa, 0.72) * h;
      positions.push(x, y, z);
      uvs.push(j / ring, i / (slices.length - 1));
    }
  }
  const stride = ring + 1;
  for (let i = 0; i < slices.length - 1; i++) {
    for (let j = 0; j < ring; j++) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildSprayFanGeometry(): THREE.BufferGeometry {
  const nx = 12;
  const ny = 6;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let j = 0; j <= ny; j++) {
    const v = j / ny;
    for (let i = 0; i <= nx; i++) {
      const u = i / nx;
      const arch = Math.sin(u * Math.PI);
      // Canonical RIGHT-side outward (+X) & trailing (+Z) low arching roostertail spray
      const x = v * (0.85 + arch * 0.55);
      const y = (Math.pow(v, 0.62) * 0.56 - v * v * 0.24) * (0.28 + arch * 0.82);
      const z = u * 1.55 + v * 0.92;
      positions.push(x, y, z);
      // Three.js flipY=true: v=0 maps to canvas bottom (dense rail spray), v=1 maps to top (feathered mist)
      uvs.push(u, v);
    }
  }
  const st = nx + 1;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * st + i;
      const b = a + st;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createDynamicLeashGeometry(): THREE.BufferGeometry {
  const vertCount = LEASH_SEGMENTS * (LEASH_RADIAL + 1);
  const positions = new Float32Array(vertCount * 3);
  const indices: number[] = [];
  const stride = LEASH_RADIAL + 1;
  for (let i = 0; i < LEASH_SEGMENTS - 1; i++) {
    for (let s = 0; s < LEASH_RADIAL; s++) {
      const a = i * stride + s;
      const b = a + stride;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

// ---------- Main Surfer Factory (High Detail P1 + Lightweight LOD P2–P8) ----------

export function createSurfer(
  initialSkinId: BoardSkinId = 'coral',
  options?: CreateSurferOptions
): SurferVisuals {
  const isHigh = (options?.detail ?? 'high') === 'high';
  const root = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const boardGroup = new THREE.Group();
  const characterGroup = new THREE.Group();

  root.add(tiltGroup);
  tiltGroup.add(boardGroup);
  // Character lives inside boardGroup so grounded feet & IK track board pitch/roll cleanly
  boardGroup.add(characterGroup);

  // Track disposable resources
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(res: T): T => {
    disposables.push(res);
    return res;
  };

  // 1. Realistic Rocker Surfboard (NO cartoon inverted-hull outline!)
  const boardGeo = track(buildRockerBoardGeometry(isHigh ? 24 : 14, isHigh ? 16 : 10));
  let currentSkin = getBoardSkin(initialSkinId);
  let boardTex = createBoardTexture(currentSkin);
  const boardRoughTex = isHigh ? track(createBoardRoughnessTexture()) : null;

  const boardMat = isHigh
    ? track(
        new THREE.MeshPhysicalMaterial({
          map: boardTex,
          roughnessMap: boardRoughTex,
          roughness: 1.0,
          metalness: 0.04,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
          envMapIntensity: 0.95,
        })
      )
    : track(
        new THREE.MeshStandardMaterial({
          map: boardTex,
          roughness: 0.24,
          metalness: 0.05,
        })
      );

  const boardMesh = new THREE.Mesh(boardGeo, boardMat);
  boardGroup.add(boardMesh);

  // Swept hydrodynamic thruster fins
  const finGeo = track(buildCurvedFinGeometry());
  const finMat = track(
    new THREE.MeshStandardMaterial({
      color: currentSkin.finColor,
      roughness: 0.28,
      metalness: 0.08,
    })
  );
  const centerFin = new THREE.Mesh(finGeo, finMat);
  centerFin.position.set(0, 0.04, 1.08);
  const sideFinL = new THREE.Mesh(finGeo, finMat);
  sideFinL.position.set(-0.24, 0.04, 0.86);
  sideFinL.scale.set(0.88, 0.88, 0.88);
  sideFinL.rotation.set(0, 0.1, 0.14);
  const sideFinR = new THREE.Mesh(finGeo, finMat);
  sideFinR.position.set(0.24, 0.04, 0.86);
  sideFinR.scale.set(0.88, 0.88, 0.88);
  sideFinR.rotation.set(0, -0.1, -0.14);
  boardGroup.add(centerFin, sideFinL, sideFinR);

  // 2. PBR Materials (wet skin, neoprene weave, dark hair, mirror sunglasses)
  const neopreneBump = isHigh ? track(createNeopreneBumpTexture()) : null;
  const skinMat = isHigh
    ? track(
        new THREE.MeshPhysicalMaterial({
          color: 0xd68f64,
          roughness: 0.34,
          clearcoat: 0.34,
          clearcoatRoughness: 0.26,
          envMapIntensity: 0.72,
        })
      )
    : track(new THREE.MeshStandardMaterial({ color: 0xd68f64, roughness: 0.42 }));

  const wetsuitMat = isHigh
    ? track(
        new THREE.MeshPhysicalMaterial({
          color: 0x0b2a36,
          roughness: 0.46,
          bumpMap: neopreneBump,
          bumpScale: 0.012,
          clearcoat: 0.22,
          clearcoatRoughness: 0.45,
          envMapIntensity: 0.55,
        })
      )
    : track(new THREE.MeshStandardMaterial({ color: 0x0b2a36, roughness: 0.5 }));

  const stripeMat = track(
    new THREE.MeshStandardMaterial({ color: currentSkin.deckPrimary, roughness: 0.44 })
  );
  const shortsMat = track(
    new THREE.MeshStandardMaterial({ color: 0x0d9d96, roughness: 0.48 })
  );
  const hairMat = isHigh
    ? track(
        new THREE.MeshPhysicalMaterial({
          color: 0x1c130e,
          roughness: 0.32,
          clearcoat: 0.48,
          clearcoatRoughness: 0.28,
        })
      )
    : track(new THREE.MeshStandardMaterial({ color: 0x1c130e, roughness: 0.45 }));

  const glassMat = track(
    new THREE.MeshPhysicalMaterial({
      color: 0x0a1e2c,
      roughness: 0.06,
      metalness: 0.92,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMapIntensity: 1.2,
    })
  );
  const leashMat = track(new THREE.MeshStandardMaterial({ color: 0xfa5c38, roughness: 0.45 }));

  // 3. Shared Anatomical Geometries
  const segs = isHigh ? 14 : 9;
  const footGeo = track(buildFootGeometry());
  const thighGeo = track(
    buildLathe(
      [
        [0.068, -LIMB_BASE_LEN],
        [0.084, -0.28],
        [0.102, -0.12],
        [0.108, -0.02],
        [0.098, 0.03],
        [0.001, 0.05],
      ],
      segs
    )
  );
  const shinGeo = track(
    buildLathe(
      [
        [0.047, -LIMB_BASE_LEN],
        [0.054, -0.32],
        [0.072, -0.18],
        [0.072, -0.07],
        [0.066, 0.0],
        [0.001, 0.025],
      ],
      segs
    )
  );
  const kneeGeo = track(new THREE.SphereGeometry(0.067, 10, 8));
  const ankleGeo = track(new THREE.SphereGeometry(0.047, 9, 7));
  const upperArmGeo = track(
    buildLathe(
      [
        [0.044, -0.28],
        [0.056, -0.16],
        [0.064, -0.05],
        [0.066, 0.01],
        [0.001, 0.03],
      ],
      segs - 2
    )
  );
  const forearmGeo = track(
    buildLathe(
      [
        [0.031, -0.26],
        [0.042, -0.14],
        [0.052, -0.04],
        [0.046, 0.01],
        [0.001, 0.02],
      ],
      segs - 2
    )
  );
  const handGeo = track(new THREE.SphereGeometry(0.046, 8, 6));
  const torsoGeo = track(
    buildLathe(
      [
        [0.155, 0.0],
        [0.165, 0.12],
        [0.195, 0.28],
        [0.225, 0.44],
        [0.18, 0.52],
        [0.065, 0.54],
      ],
      segs
    )
  );
  const shortsGeo = track(
    buildLathe(
      [
        [0.001, -0.17],
        [0.155, -0.16],
        [0.182, -0.11],
        [0.19, -0.02],
        [0.178, 0.06],
        [0.156, 0.11],
        [0.12, 0.125],
        [0.001, 0.13],
      ],
      segs
    )
  );
  const neckGeo = track(
    buildLathe(
      [
        [0.072, -0.04],
        [0.064, 0.02],
        [0.059, 0.1],
        [0.062, 0.16],
        [0.068, 0.22],
      ],
      12
    )
  );
  const headGeo = track(
    buildLathe(
      [
        [0.001, -0.155],
        [0.095, -0.125],
        [0.128, -0.055],
        [0.138, 0.02],
        [0.142, 0.09],
        [0.118, 0.16],
        [0.06, 0.2],
        [0.001, 0.21],
      ],
      segs
    )
  );
  const hairGeo = track(
    buildLathe(
      [
        [0.001, -0.13],
        [0.092, -0.11],
        [0.134, -0.04],
        [0.156, 0.04],
        [0.152, 0.12],
        [0.118, 0.19],
        [0.045, 0.225],
        [0.001, 0.23],
      ],
      segs
    )
  );
  const napeHairGeo = track(new THREE.SphereGeometry(0.1, 9, 7));
  const bandGeo = track(new THREE.CylinderGeometry(0.228, 0.22, 0.14, 14));
  const lensGeo = track(new THREE.BoxGeometry(0.095, 0.048, 0.028));
  const bridgeGeo = track(new THREE.BoxGeometry(0.04, 0.014, 0.02));
  const noseEarGeo = track(new THREE.SphereGeometry(0.026, 7, 6));

  // 4. Planted Feet (Regular stance: left front -42° at z=-0.26, right back -76° on traction pad z=+0.58)
  const F_X = -0.025;
  const F_Z = -0.26;
  const F_DECK_Y = boardDeckY(F_X, F_Z) + 0.002;
  const F_SLOPE_Z = Math.atan2(boardDeckY(F_X, F_Z + 0.06) - boardDeckY(F_X, F_Z - 0.06), 0.12);
  const F_SLOPE_X = Math.atan2(boardDeckY(F_X + 0.05, F_Z) - boardDeckY(F_X - 0.05, F_Z), 0.1);
  const F_YAW = -0.733; // -42°

  const B_X = 0.025;
  const B_Z = 0.58;
  const B_DECK_Y = boardDeckY(B_X, B_Z) + 0.008;
  const B_SLOPE_Z = Math.atan2(boardDeckY(B_X, B_Z + 0.06) - boardDeckY(B_X, B_Z - 0.06), 0.12);
  const B_SLOPE_X = Math.atan2(boardDeckY(B_X + 0.05, B_Z) - boardDeckY(B_X - 0.05, B_Z), 0.1);
  const B_YAW = -1.326; // -76°

  const frontFoot = new THREE.Mesh(footGeo, skinMat);
  frontFoot.position.set(F_X, F_DECK_Y, F_Z);
  frontFoot.rotation.set(-F_SLOPE_Z, F_YAW, F_SLOPE_X);
  const backFoot = new THREE.Mesh(footGeo, skinMat);
  backFoot.position.set(B_X, B_DECK_Y, B_Z);
  backFoot.rotation.set(-B_SLOPE_Z, B_YAW, B_SLOPE_X);
  characterGroup.add(frontFoot, backFoot);

  // Pre-compute fixed ankle talus positions in board-local space (zero GC)
  frontFoot.updateMatrix();
  backFoot.updateMatrix();
  const fAnklePos = new THREE.Vector3(0, 0.072, 0.032).applyMatrix4(frontFoot.matrix);
  const bAnklePos = new THREE.Vector3(0, 0.072, 0.032).applyMatrix4(backFoot.matrix);

  // IK limb meshes positioned in board-local space
  const fThigh = new THREE.Mesh(thighGeo, skinMat);
  const fShin = new THREE.Mesh(shinGeo, skinMat);
  const fKnee = new THREE.Mesh(kneeGeo, skinMat);
  const fAnkle = new THREE.Mesh(ankleGeo, skinMat);
  const bThigh = new THREE.Mesh(thighGeo, skinMat);
  const bShin = new THREE.Mesh(shinGeo, skinMat);
  const bKnee = new THREE.Mesh(kneeGeo, skinMat);
  const bAnkle = new THREE.Mesh(ankleGeo, skinMat);
  fAnkle.position.copy(fAnklePos);
  bAnkle.position.copy(bAnklePos);
  characterGroup.add(fThigh, fShin, fKnee, fAnkle, bThigh, bShin, bKnee, bAnkle);

  // Dynamic ankle leash cuff + cord (P1 high-detail only)
  let leashMesh: THREE.Mesh | null = null;
  let leashGeo: THREE.BufferGeometry | null = null;
  let leashPosAttr: THREE.BufferAttribute | null = null;
  const plugY = boardDeckY(0, 1.24) + 0.014;
  if (isHigh) {
    const cuff = new THREE.Mesh(bandGeo, leashMat);
    cuff.position.set(bAnklePos.x, bAnklePos.y + 0.028, bAnklePos.z);
    cuff.scale.set(0.228, 0.34, 0.228);
    characterGroup.add(cuff);

    leashGeo = track(createDynamicLeashGeometry());
    leashPosAttr = leashGeo.getAttribute('position') as THREE.BufferAttribute;
    leashMesh = new THREE.Mesh(leashGeo, leashMat);
    boardGroup.add(leashMesh);

    // Populate initial leash cord vertices once (zero GC per frame)
    const arr = leashPosAttr.array as Float32Array;
    const endX = bAnklePos.x - 0.05;
    const endY = bAnklePos.y + 0.028;
    const endZ = bAnklePos.z + 0.02;
    let ptr = 0;
    for (let i = 0; i < LEASH_SEGMENTS; i++) {
      const u = i / (LEASH_SEGMENTS - 1);
      const droop = Math.sin(u * Math.PI);
      const cx = (endX) * u - droop * 0.22;
      const cy = Math.max(0.11, plugY + (endY - plugY) * u - droop * 0.14);
      const cz = 1.24 + (endZ - 1.24) * u;
      for (let s = 0; s <= LEASH_RADIAL; s++) {
        const a = (s / LEASH_RADIAL) * Math.PI * 2;
        arr[ptr++] = cx + Math.cos(a) * 0.014;
        arr[ptr++] = cy + Math.sin(a) * 0.014;
        arr[ptr++] = cz;
      }
    }
    leashPosAttr.needsUpdate = true;
    leashGeo.computeVertexNormals();
  }

  // 5. Pelvis -> Spine/Torso -> Wetsuit Collar -> Neck -> Head -> Swept Wet Hair + Nape Tuft
  const pelvisGroup = new THREE.Group();
  characterGroup.add(pelvisGroup);

  const shortsMesh = new THREE.Mesh(shortsGeo, shortsMat);
  shortsMesh.scale.set(1.12, 1.0, 0.86);
  pelvisGroup.add(shortsMesh);

  const torsoGroup = new THREE.Group();
  torsoGroup.position.set(0, 0.08, 0);
  pelvisGroup.add(torsoGroup);

  const torsoMesh = new THREE.Mesh(torsoGeo, wetsuitMat);
  torsoMesh.scale.set(1.06, 1.0, 0.74);
  torsoGroup.add(torsoMesh);

  const chestStripe = new THREE.Mesh(bandGeo, stripeMat);
  chestStripe.position.y = 0.3;
  chestStripe.scale.set(0.96, 0.9, 0.68);
  torsoGroup.add(chestStripe);

  const collar = new THREE.Mesh(bandGeo, wetsuitMat);
  collar.position.y = 0.505;
  collar.scale.set(0.37, 0.42, 0.35);
  torsoGroup.add(collar);

  const neckGroup = new THREE.Group();
  neckGroup.position.set(0, 0.5, -0.005);
  torsoGroup.add(neckGroup);

  const neckMesh = new THREE.Mesh(neckGeo, skinMat);
  neckGroup.add(neckMesh);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.215, -0.012);
  headGroup.rotation.x = 0.04;
  neckGroup.add(headGroup);

  headGroup.add(new THREE.Mesh(headGeo, skinMat));

  const nose = new THREE.Mesh(noseEarGeo, skinMat);
  nose.position.set(0, -0.01, -0.142);
  nose.scale.set(0.92, 1.38, 1.2);
  const earL = new THREE.Mesh(noseEarGeo, skinMat);
  earL.position.set(-0.135, 0.01, 0);
  earL.scale.set(0.84, 1.5, 1.1);
  const earR = new THREE.Mesh(noseEarGeo, skinMat);
  earR.position.set(0.135, 0.01, 0);
  earR.scale.set(0.84, 1.5, 1.1);
  headGroup.add(nose, earL, earR);

  // Wet hair sweeping BACK (+rotX) over the occiput & nape (뒷덜미)
  const hairMesh = new THREE.Mesh(hairGeo, hairMat);
  hairMesh.position.set(0, 0.015, 0.032);
  hairMesh.scale.set(1.0, 0.96, 1.12);
  const napeHair = new THREE.Mesh(napeHairGeo, hairMat);
  napeHair.position.set(0, -0.065, 0.095);
  napeHair.scale.set(1.1, 0.75, 0.78);
  headGroup.add(hairMesh, napeHair);

  // Wrap-around mirrored sunglasses facing -Z
  const lensL = new THREE.Mesh(lensGeo, glassMat);
  lensL.position.set(-0.048, 0.025, -0.132);
  lensL.rotation.y = 0.18;
  const lensR = new THREE.Mesh(lensGeo, glassMat);
  lensR.position.set(0.048, 0.025, -0.132);
  lensR.rotation.y = -0.18;
  const bridge = new THREE.Mesh(bridgeGeo, glassMat);
  bridge.position.set(0, 0.032, -0.138);
  headGroup.add(lensL, lensR, bridge);

  // 6. Two-joint Arms (upperArm -> elbow -> forearm -> hand)
  const leftShoulder = new THREE.Group();
  leftShoulder.position.set(-0.22, 0.44, -0.02);
  leftShoulder.add(new THREE.Mesh(upperArmGeo, skinMat));
  const leftElbow = new THREE.Group();
  leftElbow.position.set(0, -0.27, 0);
  leftElbow.add(new THREE.Mesh(forearmGeo, skinMat));
  const leftHand = new THREE.Mesh(handGeo, skinMat);
  leftHand.position.set(0, -0.27, 0);
  leftHand.scale.set(0.92, 1.22, 0.6);
  leftElbow.add(leftHand);
  leftShoulder.add(leftElbow);
  torsoGroup.add(leftShoulder);

  const rightShoulder = new THREE.Group();
  rightShoulder.position.set(0.22, 0.44, 0.02);
  rightShoulder.add(new THREE.Mesh(upperArmGeo, skinMat));
  const rightElbow = new THREE.Group();
  rightElbow.position.set(0, -0.27, 0);
  rightElbow.add(new THREE.Mesh(forearmGeo, skinMat));
  const rightHand = new THREE.Mesh(handGeo, skinMat);
  rightHand.position.set(0, -0.27, 0);
  rightHand.scale.set(0.92, 1.22, 0.6);
  rightElbow.add(rightHand);
  rightShoulder.add(rightElbow);
  torsoGroup.add(rightShoulder);

  // 7. Paired Left/Right Roostertail spray fans (P1 high-detail only, mirrored via negative scale.x so both shoot outward & behind tail)
  let sprayFanR: THREE.Mesh | null = null;
  let sprayFanL: THREE.Mesh | null = null;
  let sprayMatR: THREE.MeshBasicMaterial | null = null;
  let sprayMatL: THREE.MeshBasicMaterial | null = null;
  let sprayStrR = 0;
  let sprayStrL = 0;
  let lastPoseTime = -1;
  if (isHigh) {
    const sprayGeo = track(buildSprayFanGeometry());
    const sprayTex = track(createSprayFanTexture());
    sprayMatR = track(
      new THREE.MeshBasicMaterial({
        map: sprayTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    sprayMatL = track(
      new THREE.MeshBasicMaterial({
        map: sprayTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    sprayFanR = new THREE.Mesh(sprayGeo, sprayMatR);
    sprayFanR.position.set(0.42, 0.02, 0.05);
    sprayFanR.visible = false;
    sprayFanL = new THREE.Mesh(sprayGeo, sprayMatL);
    sprayFanL.position.set(-0.42, 0.02, 0.05);
    sprayFanL.visible = false;
    boardGroup.add(sprayFanR, sprayFanL);
  }

  // 8. Soft grounded contact shadow decal (works cleanly on custom GPU wave shader)
  const shadowGeo = track(new THREE.PlaneGeometry(1.75, 2.95));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowTex = track(createSoftShadowTexture());
  const shadowMat = track(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    })
  );
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.y = 0.055;
  root.add(shadowDisc);

  // ---------- Zero-Allocation Scratch Objects for 2-Bone Analytical IK ----------
  const _fHip = new THREE.Vector3();
  const _bHip = new THREE.Vector3();
  const _fPole = new THREE.Vector3();
  const _bPole = new THREE.Vector3();
  const _fKnee = new THREE.Vector3();
  const _bKnee = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _perp = new THREE.Vector3();
  const _negY = new THREE.Vector3(0, -1, 0);

  function solveTwoBoneIK(
    hip: THREE.Vector3,
    ankle: THREE.Vector3,
    pole: THREE.Vector3,
    outKnee: THREE.Vector3
  ): void {
    _dir.subVectors(ankle, hip);
    const rawD = Math.max(0.0001, _dir.length());
    const d = THREE.MathUtils.clamp(rawD, 0.06, LIMB_BASE_LEN * 2 - 0.01);
    _dir.multiplyScalar(1 / rawD);

    const along = (d * 0.5);
    const perpLen = Math.sqrt(Math.max(0, LIMB_BASE_LEN * LIMB_BASE_LEN - along * along));

    _perp.subVectors(pole, hip);
    const pDotU = _perp.dot(_dir);
    _perp.addScaledVector(_dir, -pDotU);
    const pLen = _perp.length();
    if (pLen < 0.0001) _perp.set(1, 0, 0);
    else _perp.multiplyScalar(1 / pLen);

    outKnee.copy(hip).addScaledVector(_dir, along).addScaledVector(_perp, perpLen);
  }

  function placeSegment(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3): void {
    _dir.subVectors(to, from);
    const len = Math.max(0.001, _dir.length());
    _dir.multiplyScalar(1 / len);
    mesh.position.copy(from);
    mesh.quaternion.setFromUnitVectors(_negY, _dir);
    mesh.scale.set(1, len / LIMB_BASE_LEN, 1);
  }

  function setSkin(skinId: BoardSkinId) {
    currentSkin = getBoardSkin(skinId);
    const oldTex = boardTex;
    boardTex = createBoardTexture(currentSkin);
    boardMat.map = boardTex;
    boardMat.needsUpdate = true;
    oldTex.dispose();
    finMat.color.set(currentSkin.finColor);
    stripeMat.color.set(currentSkin.deckPrimary);
  }

  function updatePose({
    time,
    lean,
    crouch,
    airborne,
    spinAngle,
    flipAngle,
    inBarrel,
    invulnBlink,
    snapYaw = 0,
    waveU = 0.35,
    barrelPinch = 0,
    pump = 0,
    whitewater = 0,
    boardPitch = 0,
    wallDrag = 0,
  }: {
    time: number;
    lean: number;
    crouch: number;
    airborne: boolean;
    spinAngle: number;
    flipAngle: number;
    inBarrel: boolean;
    invulnBlink: boolean;
    snapYaw?: number;
    waveU?: number;
    barrelPinch?: number;
    pump?: number;
    whitewater?: number;
    boardPitch?: number;
    wallDrag?: number;
  }) {
    const dt =
      lastPoseTime < 0 ? 0.016 : THREE.MathUtils.clamp(time - lastPoseTime, 0, 0.05);
    lastPoseTime = time;

    tiltGroup.visible = !invulnBlink || Math.floor(time * 16) % 2 === 0;

    const safePinch = THREE.MathUtils.clamp(barrelPinch, 0, 1);
    const safePump = THREE.MathUtils.clamp(pump, 0, 1);
    const safeFoam = airborne ? 0 : THREE.MathUtils.clamp(whitewater, 0, 1);
    const safeDrag = airborne ? 0 : THREE.MathUtils.clamp(wallDrag, 0, 1);

    // Fluid whitewater turbulence chatter & rhythmic pumping board drive
    const foamRoll =
      safeFoam * (Math.sin(time * 24.0) * 0.068 + Math.cos(time * 15.7 + 1.1) * 0.045);
    const foamPitch =
      safeFoam * (Math.sin(time * 19.3 + 0.6) * 0.038 + Math.cos(time * 29.1) * 0.024);
    const pumpCycle = !airborne && safePump > 0.05 ? Math.sin(time * 9.2) * safePump : 0;

    // Clamp excessive carving roll near the flat wave trough (u ≈ 0.08) so the rail bites naturally
    const troughBlend = THREE.MathUtils.smoothstep(waveU, 0.08, 0.18);
    const maxBank = THREE.MathUtils.lerp(0.3, 0.42, troughBlend);
    const clampedLean = THREE.MathUtils.clamp(lean, -1, 1);
    const bankAngle = -clampedLean * maxBank + foamRoll;

    // Lift board slightly for flat bottom clearance (+3.2cm) and leaning rail edge so only ~3-5cm bites water
    const boardLift = airborne
      ? 0
      : 0.032 +
        Math.max(0, 0.44 * Math.sin(Math.abs(bankAngle)) - 0.045) +
        safeFoam * 0.018 * Math.sin(time * 21.0);

    // Board carving bank, dynamic nose pitch (pump lift / landing absorption / foam chatter) & yaw
    boardGroup.position.y = boardLift;
    boardGroup.rotation.z = bankAngle;
    boardGroup.rotation.y = -lean * 0.22 + spinAngle + snapYaw + foamRoll * 0.35;
    boardGroup.rotation.x =
      flipAngle + (airborne ? 0 : boardPitch + pumpCycle * 0.042 + foamPitch);

    // Photo-authentic deep barrel tuck (ref: image_3, image_6): compress deep over front thigh, even lower when tube pinches
    const tubeTuck = inBarrel ? 0.62 + safePinch * 0.28 + crouch * 0.14 : 0;
    const pumpSquat = !airborne ? Math.max(0, -pumpCycle) * 0.22 : 0;
    const foamBrace = safeFoam * 0.20;
    const effectiveCrouch = THREE.MathUtils.clamp(
      Math.max(crouch, tubeTuck) + pumpSquat + foamBrace,
      0,
      1
    );
    const deepTuck = THREE.MathUtils.smoothstep(effectiveCrouch, 0.52, 1.0);
    const breath = Math.sin(time * 4.5) * 0.016 + pumpCycle * 0.035;

    // Pelvis (Regular stance: -62° facing +X wave; hips shift back & drop low in barrel tuck like image_6)
    const pelvisPitch = -0.06 - effectiveCrouch * 0.24 - deepTuck * 0.10;
    pelvisGroup.position.set(
      -lean * 0.1 + 0.02 + (inBarrel ? 0.035 : 0),
      0.8 - effectiveCrouch * 0.31 - deepTuck * 0.05 + breath,
      0.15 + deepTuck * 0.07 - crouch * 0.03
    );
    pelvisGroup.rotation.set(
      pelvisPitch,
      -1.08 - lean * 0.1 + deepTuck * 0.12,
      -lean * 0.12 - safeFoam * 0.05 * Math.sin(time * 17.0)
    );
    pelvisGroup.updateMatrix();

    // Solve exact hip socket positions in board-local space -> 2-Bone Analytical IK -> Drop-knee barrel stance!
    _fHip.set(-0.118, 0.02, 0).applyMatrix4(pelvisGroup.matrix);
    _bHip.set(0.118, 0.02, 0).applyMatrix4(pelvisGroup.matrix);
    _fPole.set(
      _fHip.x + 0.85 - deepTuck * 0.12,
      _fHip.y - 0.16 - deepTuck * 0.08,
      _fHip.z - 0.86 - deepTuck * 0.14
    );
    // Back knee tucks inward & forward behind front calf ("pig-dog / A-frame drop-knee" in image_3 & image_6)
    _bPole.set(
      _bHip.x + 0.72 - deepTuck * 0.26,
      _bHip.y - 0.34 - effectiveCrouch * 0.20,
      _bHip.z - 0.58 - deepTuck * 0.24
    );

    solveTwoBoneIK(_fHip, fAnklePos, _fPole, _fKnee);
    solveTwoBoneIK(_bHip, bAnklePos, _bPole, _bKnee);

    placeSegment(fThigh, _fHip, _fKnee);
    placeSegment(fShin, _fKnee, fAnklePos);
    fKnee.position.copy(_fKnee);

    placeSegment(bThigh, _bHip, _bKnee);
    placeSegment(bShin, _bKnee, bAnklePos);
    bKnee.position.copy(_bKnee);

    // Torso: folds nearly horizontal over the front knee inside pinched barrels (image_6)
    const spinePitch =
      -0.12 - effectiveCrouch * 0.36 - deepTuck * 0.22 - (airborne ? 0.12 : 0) + pumpCycle * 0.06;
    torsoGroup.rotation.set(
      spinePitch,
      0.46 + deepTuck * 0.14 - lean * 0.14 - snapYaw * 0.38,
      -lean * 0.12 + safeDrag * 0.08
    );

    // Neck/Head: strong upward counter-pitch (+rotX) & forward turn so eyes lock onto the bright barrel exit!
    neckGroup.rotation.set(
      -(pelvisPitch + spinePitch) * 0.94 + deepTuck * 0.08 - 0.03,
      0.34 + deepTuck * 0.16 - lean * 0.08,
      lean * 0.06
    );

    // Wet swept hair flows BACK (+rotX) over the occiput & nape
    const hairFlow = 0.2 + deepTuck * 0.08 + Math.sin(time * 7.2) * 0.035;
    hairMesh.rotation.x = hairFlow;
    napeHair.rotation.x = hairFlow * 0.5;

    // Two-joint Arms: aerodynamic nose-pointing lead arm + inner-wall hand-drag skim in barrel (image_3, image_6, image_7)
    if (airborne) {
      leftShoulder.rotation.set(0.96, 0.18, -0.26);
      leftElbow.rotation.set(0.42, 0, 0.1);
      rightShoulder.rotation.set(-0.36, -0.08, 1.18);
      rightElbow.rotation.set(0.42, 0, 0);
    } else if (inBarrel || safeDrag > 0.15) {
      const skim = Math.max(inBarrel ? 0.72 : 0, safeDrag);
      const waterSkimJitter = Math.sin(time * 18.5) * 0.035 * skim;
      // Front (left) arm reaches low & forward toward the board nose/exit mouth (image_6)
      leftShoulder.rotation.set(0.98 + deepTuck * 0.22, 0.16, -0.34 - deepTuck * 0.12);
      leftElbow.rotation.set(0.46 + deepTuck * 0.14, 0, 0.06);
      // Rear/wave-side (right) arm extends out (+X) & slightly back to trail palm/fingers in the curving water wall!
      rightShoulder.rotation.set(
        -0.16 - deepTuck * 0.12 + waterSkimJitter,
        -0.28 - skim * 0.18,
        1.14 + skim * 0.22 - deepTuck * 0.08
      );
      rightElbow.rotation.set(0.22 + waterSkimJitter * 0.8, 0, -0.08);
    } else {
      const sway = Math.sin(time * 2.5) * 0.06 + pumpCycle * 0.22;
      const brace = safeFoam * 0.24;
      leftShoulder.rotation.set(0.40 + sway + effectiveCrouch * 0.28, 0.05, -0.92 - brace - lean * 0.22);
      leftElbow.rotation.set(0.46 + effectiveCrouch * 0.12, 0, 0);
      rightShoulder.rotation.set(-0.20 - sway + effectiveCrouch * 0.16, -0.05, 0.86 + brace - lean * 0.22);
      rightElbow.rotation.set(0.38 + effectiveCrouch * 0.10, 0, 0);
    }

    // Paired Left/Right rear roostertail spray fans: visible subtle twin tail fans when cruising, strong directional plumes when carving/snapping
    if (sprayFanR && sprayFanL && sprayMatR && sprayMatL) {
      const snapMag = Math.abs(snapYaw);
      const cruiseBase = !airborne ? 0.32 : 0;
      const targetR = !airborne
        ? Math.min(1, cruiseBase + Math.max(0, clampedLean) * 0.88 + (snapYaw < -0.03 ? snapMag * 1.15 : 0))
        : 0;
      const targetL = !airborne
        ? Math.min(1, cruiseBase + Math.max(0, -clampedLean) * 0.88 + (snapYaw > 0.03 ? snapMag * 1.15 : 0))
        : 0;
      const fadeRate = 1 - Math.exp(-dt * (airborne ? 16 : 10));
      sprayStrR += (targetR - sprayStrR) * fadeRate;
      sprayStrL += (targetL - sprayStrL) * fadeRate;

      const trailCounterYaw = -snapYaw * 0.45;
      const flutter = Math.sin(time * 22) * 0.04;

      sprayFanR.visible = sprayStrR > 0.02;
      if (sprayFanR.visible) {
        const s = sprayStrR;
        sprayFanR.position.set(0.32, -0.01 - boardLift * 0.32, 0.24);
        sprayFanR.rotation.set(0, trailCounterYaw + 0.06, -bankAngle * 0.42);
        sprayFanR.scale.set(0.76 + s * 0.92, 0.58 + s * 0.74 + flutter, 0.88 + s * 0.54);
        sprayMatR.opacity = Math.min(0.9, 0.14 + s * 0.78);
      }

      sprayFanL.visible = sprayStrL > 0.02;
      if (sprayFanL.visible) {
        const s = sprayStrL;
        sprayFanL.position.set(-0.32, -0.01 - boardLift * 0.32, 0.24);
        sprayFanL.rotation.set(0, trailCounterYaw - 0.06, -bankAngle * 0.42);
        // Mirror ONLY X so spray continues trailing backward (+Z) behind the tail!
        sprayFanL.scale.set(-(0.76 + s * 0.92), 0.58 + s * 0.74 - flutter, 0.88 + s * 0.54);
        sprayMatL.opacity = Math.min(0.9, 0.14 + s * 0.78);
      }
    }

    shadowDisc.visible = !airborne;
    shadowDisc.scale.set(1.0 + Math.abs(clampedLean) * 0.16, 1, 1.12);
    shadowMat.opacity = Math.max(0.28, 0.78 - Math.abs(clampedLean) * 0.18);
  }

  function dispose() {
    boardTex.dispose();
    for (const d of disposables) d.dispose();
    if (leashMesh) leashMesh.geometry = leashGeo!;
  }

  return { root, tiltGroup, boardGroup, characterGroup, setSkin, updatePose, dispose };
}

export interface RacerBadgeSprite {
  sprite: THREE.Sprite;
  setLabel: (label: string, bgHex: string) => void;
  dispose: () => void;
}

/**
 * Lightweight overhead name/rank badge sprite rendered via a single 192x56 CanvasTexture.
 * Updated only when a racer's label or role (human vs AI tier) changes.
 */
export function createRacerBadgeSprite(
  initialLabel: string,
  initialBgHex: string
): RacerBadgeSprite {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 56;
  const ctx = canvas.getContext('2d')!;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2.1, 0.61, 1);
  sprite.renderOrder = 25;

  let currentKey = '';
  function setLabel(label: string, bgHex: string): void {
    const key = `${label}|${bgHex}`;
    if (key === currentKey) return;
    currentKey = key;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = bgHex;
    ctx.beginPath();
    ctx.roundRect(10, 8, 172, 40, 20);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.font = '800 22px "Plus Jakarta Sans", "Noto Sans KR", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, 96, 29);

    tex.needsUpdate = true;
  }

  setLabel(initialLabel, initialBgHex);

  function dispose(): void {
    mat.dispose();
    tex.dispose();
  }

  return { sprite, setLabel, dispose };
}
