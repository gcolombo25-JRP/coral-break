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
    lean: number;       // -1..1 carving bank
    crouch: number;     // 0..1 tuck / pump crouch (high in barrel)
    airborne: boolean;
    spinAngle: number;  // aerial 360 spin
    flipAngle: number;  // aerial grab/flip
    inBarrel: boolean;
    invulnBlink: boolean;
  }) => void;
  dispose: () => void;
}

function createBoardTexture(skin: BoardSkin): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Deck base
  ctx.fillStyle = skin.deckSecondary;
  ctx.fillRect(0, 0, 256, 512);

  // Bold illustrated diagonal nose dip
  ctx.fillStyle = skin.deckPrimary;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(256, 0);
  ctx.lineTo(256, 210);
  ctx.lineTo(0, 270);
  ctx.closePath();
  ctx.fill();

  // Accent stripe
  ctx.fillStyle = skin.stripeColor;
  ctx.beginPath();
  ctx.moveTo(0, 255);
  ctx.lineTo(256, 195);
  ctx.lineTo(256, 232);
  ctx.lineTo(0, 292);
  ctx.closePath();
  ctx.fill();

  // Center stringer line
  ctx.fillStyle = 'rgba(11, 58, 72, 0.22)';
  ctx.fillRect(124, 0, 8, 512);

  // Tail grip pad
  ctx.fillStyle = 'rgba(11, 58, 72, 0.85)';
  ctx.beginPath();
  ctx.roundRect(74, 378, 108, 96, 18);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSurfer(initialSkinId: BoardSkinId = 'coral'): SurferVisuals {
  const root = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const boardGroup = new THREE.Group();
  const characterGroup = new THREE.Group();

  root.add(tiltGroup);
  tiltGroup.add(boardGroup);
  tiltGroup.add(characterGroup);

  // 1. Sleek Surfboard shape (extruded rounded outline)
  const boardShape = new THREE.Shape();
  boardShape.moveTo(0, -1.35);
  boardShape.bezierCurveTo(0.42, -1.25, 0.56, -0.45, 0.52, 0.45);
  boardShape.bezierCurveTo(0.46, 1.05, 0.16, 1.38, 0, 1.52);
  boardShape.bezierCurveTo(-0.16, 1.38, -0.46, 1.05, -0.52, 0.45);
  boardShape.bezierCurveTo(-0.56, -0.45, -0.42, -1.25, 0, -1.35);

  const boardGeo = new THREE.ExtrudeGeometry(boardShape, {
    depth: 0.1,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.04,
    bevelThickness: 0.035,
  });
  boardGeo.rotateX(-Math.PI / 2);
  // Orient nose forward toward -Z
  boardGeo.computeBoundingBox();

  // Compute clean planar UVs across the deck so our painted board texture maps nicely
  const posAttr = boardGeo.getAttribute('position');
  const uvArr = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    uvArr[i * 2] = THREE.MathUtils.clamp((x + 0.58) / 1.16, 0, 1);
    uvArr[i * 2 + 1] = THREE.MathUtils.clamp((z + 1.55) / 2.95, 0, 1);
  }
  boardGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));

  let currentSkin = getBoardSkin(initialSkinId);
  let boardTex = createBoardTexture(currentSkin);
  const boardMat = new THREE.MeshStandardMaterial({
    map: boardTex,
    roughness: 0.25,
    metalness: 0.06,
  });

  const boardMesh = new THREE.Mesh(boardGeo, boardMat);
  boardMesh.position.y = 0.06;
  boardMesh.castShadow = true;
  boardGroup.add(boardMesh);

  // Illustrated deep-teal outline (inverted hull) so board pops against emerald water
  const outlineMat = new THREE.MeshBasicMaterial({
    color: 0x073240,
    side: THREE.BackSide,
  });
  const boardOutline = new THREE.Mesh(boardGeo, outlineMat);
  boardOutline.position.y = 0.055;
  boardOutline.scale.set(1.045, 1.18, 1.028);
  boardGroup.add(boardOutline);

  // Tail fins
  const finMat = new THREE.MeshStandardMaterial({ color: currentSkin.finColor, roughness: 0.4 });
  const finGeo = new THREE.BoxGeometry(0.06, 0.22, 0.28);
  const centerFin = new THREE.Mesh(finGeo, finMat);
  centerFin.position.set(0, -0.04, 1.05);
  centerFin.rotation.x = 0.22;
  boardGroup.add(centerFin);

  const sideFinL = new THREE.Mesh(finGeo, finMat);
  sideFinL.position.set(-0.26, -0.02, 0.85);
  sideFinL.scale.set(0.8, 0.8, 0.8);
  sideFinL.rotation.z = 0.16;
  boardGroup.add(sideFinL);

  const sideFinR = new THREE.Mesh(finGeo, finMat);
  sideFinR.position.set(0.26, -0.02, 0.85);
  sideFinR.scale.set(0.8, 0.8, 0.8);
  sideFinR.rotation.z = -0.16;
  boardGroup.add(sideFinR);

  // 2. Stylized Illustrated Surfer Character (facing sideways/forward in goofy/regular stance)
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xf4b98d, roughness: 0.65 });
  const rashguardMat = new THREE.MeshStandardMaterial({ color: 0x0b3a48, roughness: 0.55 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xff6b4a, roughness: 0.5 });
  const shortsMat = new THREE.MeshStandardMaterial({ color: 0x16c5b9, roughness: 0.6 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0x2c221e, roughness: 0.8 });

  // Legs group (pivots for crouch)
  const leftLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.42, 6, 8), skinMat);
  leftLeg.position.set(-0.1, 0.52, -0.34);
  leftLeg.rotation.x = 0.22;

  const rightLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.42, 6, 8), skinMat);
  rightLeg.position.set(0.12, 0.52, 0.36);
  rightLeg.rotation.x = -0.26;

  // Shorts / Pelvis
  const hips = new THREE.Group();
  hips.position.set(0, 0.88, 0.02);
  const shortsMesh = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.28, 0.36), shortsMat);
  hips.add(shortsMesh);

  // Torso group
  const torsoGroup = new THREE.Group();
  torsoGroup.position.set(0, 0.16, 0);
  hips.add(torsoGroup);

  const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.38, 6, 10), rashguardMat);
  chest.position.y = 0.32;
  chest.scale.set(1.05, 1.0, 0.78);
  torsoGroup.add(chest);

  const chestBand = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.22, 0.14, 12), stripeMat);
  chestBand.position.y = 0.26;
  chestBand.scale.set(1.04, 1.0, 0.78);
  torsoGroup.add(chestBand);

  // Head + bright sunlit hair tuft
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.78, -0.04);
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), skinMat);
  headGroup.add(headMesh);

  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.225, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMat
  );
  hairCap.position.set(0, 0.03, 0.03);
  hairCap.rotation.x = -0.2;
  headGroup.add(hairCap);

  // Sunglasses for extra sunny coastal charm
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x102a36, roughness: 0.15, metalness: 0.4 });
  const shades = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.09), glassMat);
  shades.position.set(-0.04, 0.02, -0.19);
  headGroup.add(shades);

  torsoGroup.add(headGroup);

  // Arms for dynamic balance & barrel hand-drag!
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.22, 0.47, -0.02);
  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.42, 6, 8), skinMat);
  leftArm.position.set(-0.15, -0.04, -0.1);
  leftArm.rotation.z = -1.15;
  leftArm.rotation.x = 0.35;
  leftArmPivot.add(leftArm);
  torsoGroup.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(0.22, 0.47, 0.02);
  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.42, 6, 8), skinMat);
  rightArm.position.set(0.15, -0.03, 0.14);
  rightArm.rotation.z = 1.15;
  rightArm.rotation.x = -0.25;
  rightArmPivot.add(rightArm);
  torsoGroup.add(rightArmPivot);

  // Twist body naturally into a surfer stance (facing slightly toward the wave face on right)
  characterGroup.add(leftLeg, rightLeg, hips);
  characterGroup.rotation.y = 0.58;

  // Soft grounded shadow disc beneath the board
  const shadowGeo = new THREE.CircleGeometry(0.95, 16);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    color: 0x043d4c,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
  });
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.y = 0.02;
  shadowDisc.scale.set(0.85, 1, 1.45);
  root.add(shadowDisc);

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
  }: {
    time: number;
    lean: number;
    crouch: number;
    airborne: boolean;
    spinAngle: number;
    flipAngle: number;
    inBarrel: boolean;
    invulnBlink: boolean;
  }) {
    // Flicker gently during post-wipeout recovery
    tiltGroup.visible = !invulnBlink || Math.floor(time * 16) % 2 === 0;

    // Board carving roll & pitch
    boardGroup.rotation.z = -lean * 0.42;
    boardGroup.rotation.y = lean * 0.24 + spinAngle;
    boardGroup.rotation.x = flipAngle;

    // Character follows spin/flip + leans dynamically into the wave
    characterGroup.rotation.y = 0.58 + lean * 0.16 + spinAngle;
    characterGroup.rotation.x = flipAngle;

    // Expressive crouch when inside the barrel or pumping
    const effectiveCrouch = THREE.MathUtils.clamp(crouch + (inBarrel ? 0.55 : 0), 0, 1);
    const breath = Math.sin(time * 4.5) * 0.025;

    hips.position.y = 0.88 - effectiveCrouch * 0.26 + breath;
    torsoGroup.rotation.x = 0.18 + effectiveCrouch * 0.42;
    torsoGroup.rotation.z = -lean * 0.25;

    // Knees bend
    leftLeg.position.y = 0.52 - effectiveCrouch * 0.11;
    leftLeg.rotation.x = 0.22 + effectiveCrouch * 0.42;
    rightLeg.position.y = 0.52 - effectiveCrouch * 0.11;
    rightLeg.rotation.x = -0.26 - effectiveCrouch * 0.35;

    // Arms reach gracefully — right hand skims the emerald wave wall inside the barrel!
    if (airborne) {
      leftArmPivot.rotation.z = -0.65;
      rightArmPivot.rotation.z = 0.65;
      leftArmPivot.rotation.x = -0.3;
      rightArmPivot.rotation.x = 0.2;
    } else if (inBarrel) {
      leftArmPivot.rotation.z = 0.35;
      rightArmPivot.rotation.z = -0.35;
      rightArmPivot.rotation.x = 0.25;
      leftArmPivot.rotation.x = -0.15;
    } else {
      leftArmPivot.rotation.z = Math.sin(time * 2.5) * 0.08 - lean * 0.32;
      rightArmPivot.rotation.z = Math.cos(time * 2.5) * 0.08 - lean * 0.32;
      leftArmPivot.rotation.x = 0;
      rightArmPivot.rotation.x = 0;
    }

    shadowDisc.visible = !airborne;
    shadowDisc.scale.set(0.85, 1, 1.45);
  }

  function dispose() {
    boardGeo.dispose();
    boardMat.dispose();
    boardTex.dispose();
    finGeo.dispose();
    finMat.dispose();
    shadowGeo.dispose();
    shadowMat.dispose();
    skinMat.dispose();
    rashguardMat.dispose();
    stripeMat.dispose();
    shortsMat.dispose();
    hairMat.dispose();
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
export function createRacerBadgeSprite(initialLabel: string, initialBgHex: string): RacerBadgeSprite {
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
    // Pill background
    ctx.fillStyle = bgHex;
    ctx.beginPath();
    ctx.roundRect(10, 8, 172, 40, 20);
    ctx.fill();

    // Crisp white border
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Bold legible text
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
