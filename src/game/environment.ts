import * as THREE from 'three';
import type { AtmosphereTheme } from './themes';

export interface EnvironmentVisuals {
  group: THREE.Group;
  update: (time: number, dt: number, speed: number, theme: AtmosphereTheme) => void;
  dispose: () => void;
}

interface BirdEntry {
  group: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  phase: number;
  speed: number;
  baseX: number;
  baseY: number;
  baseZ: number;
}

interface DolphinEntry {
  group: THREE.Group;
  tailPivot: THREE.Group;
  splashRing: THREE.Mesh;
  phase: number;
  speed: number;
  baseX: number;
  baseZ: number;
  jumpHeight: number;
  jumpSpanZ: number;
  dirSign: 1 | -1;
}

export function createEnvironment(): EnvironmentVisuals {
  const group = new THREE.Group();

  // 1. Dynamic Illustrated Gradient Sky Dome
  const skyGeo = new THREE.SphereGeometry(210, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.45, 0.44, -0.78).normalize() },
      uZenith: { value: new THREE.Color(0x1f8fe3) },
      uMidSky: { value: new THREE.Color(0x52c7f5) },
      uHorizon: { value: new THREE.Color(0xc4f5fa) },
      uSunColor: { value: new THREE.Color(0xfff6dc) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uSunColor;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y, 0.0, 1.0);

        vec3 col = mix(uHorizon, uMidSky, smoothstep(0.0, 0.34, h));
        col = mix(col, uZenith, smoothstep(0.30, 0.88, h));

        // Warm painted sun disc + soft atmospheric halo
        float sunAmt = max(0.0, dot(normalize(vDir), uSunDir));
        col += uSunColor * pow(sunAmt, 14.0) * 0.45;
        col = mix(col, vec3(1.0, 0.99, 0.92), smoothstep(0.996, 0.999, sunAmt));

        // Soft warm glow right along horizon
        col += uSunColor * exp(-h * 10.5) * 0.24;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  group.add(skyDome);

  // 2. Stylized Puffy Clouds drifting overhead
  const cloudMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0.0,
    emissive: 0xeffbff,
    emissiveIntensity: 0.72,
  });

  const clouds: THREE.Group[] = [];
  const puffGeo = new THREE.SphereGeometry(1, 10, 8);

  const cloudPositions = [
    [-48, 28, -95, 1.8],
    [-12, 34, -120, 2.3],
    [32, 30, -108, 1.6],
    [-70, 24, -58, 1.5],
    [42, 26, -64, 1.3],
    [-26, 36, -155, 2.5],
    [16, 25, -82, 1.2],
  ];

  cloudPositions.forEach(([x, y, z, scale]) => {
    const cg = new THREE.Group();
    const parts = [
      [0, 0, 0, 3.2, 1.5, 2.0],
      [-2.4, -0.3, 0.3, 2.2, 1.2, 1.6],
      [2.5, -0.25, -0.2, 2.4, 1.3, 1.7],
      [0.6, 0.75, 0.1, 2.0, 1.1, 1.5],
    ];
    parts.forEach(([px, py, pz, sx, sy, sz]) => {
      const m = new THREE.Mesh(puffGeo, cloudMat);
      m.position.set(px, py, pz);
      m.scale.set(sx, sy, sz);
      cg.add(m);
    });
    cg.position.set(x, y, z);
    cg.scale.setScalar(scale);
    clouds.push(cg);
    group.add(cg);
  });

  // 3. Distant Tropical Islands on the far left horizon
  const islandGroup = new THREE.Group();
  const peakMat = new THREE.MeshStandardMaterial({
    color: 0x3da89c,
    roughness: 0.9,
    flatShading: true,
  });
  const sandMat = new THREE.MeshStandardMaterial({
    color: 0xf7e3b5,
    roughness: 0.95,
    flatShading: true,
  });
  const palmTrunkMat = new THREE.MeshStandardMaterial({ color: 0x8f6041, roughness: 0.9 });
  const palmLeafMat = new THREE.MeshStandardMaterial({
    color: 0x2bbf7a,
    roughness: 0.75,
    flatShading: true,
  });

  const islands = [
    { x: -64, z: -115, r: 16, h: 11 },
    { x: -96, z: -88, r: 22, h: 16 },
    { x: -42, z: -138, r: 11, h: 7 },
  ];

  islands.forEach((isl) => {
    const g = new THREE.Group();
    const base = new THREE.Mesh(new THREE.CylinderGeometry(isl.r * 0.85, isl.r, 1.8, 9), sandMat);
    base.position.y = 0.2;
    g.add(base);

    const hill = new THREE.Mesh(new THREE.ConeGeometry(isl.r * 0.72, isl.h, 8), peakMat);
    hill.position.y = isl.h * 0.45;
    g.add(hill);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.35, 3.8, 6), palmTrunkMat);
    trunk.position.set(isl.r * 0.35, 2.2, 1.5);
    trunk.rotation.z = -0.18;
    g.add(trunk);

    const crown = new THREE.Mesh(new THREE.ConeGeometry(1.7, 1.6, 5), palmLeafMat);
    crown.position.set(isl.r * 0.35 + 0.35, 4.1, 1.5);
    g.add(crown);

    g.position.set(isl.x, -0.3, isl.z);
    islandGroup.add(g);
  });
  group.add(islandGroup);

  // 4. Stylized Soaring Seagulls
  const birds: BirdEntry[] = [];
  const birdMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const wingGeo = new THREE.BoxGeometry(0.95, 0.08, 0.28);

  for (let i = 0; i < 6; i++) {
    const bg = new THREE.Group();
    const lw = new THREE.Mesh(wingGeo, birdMat);
    lw.position.x = -0.45;
    const rw = new THREE.Mesh(wingGeo, birdMat);
    rw.position.x = 0.45;
    bg.add(lw, rw);

    const bx = -22 + Math.random() * 28;
    const by = 11 + Math.random() * 9;
    const bz = -28 - i * 13;
    bg.position.set(bx, by, bz);
    bg.scale.setScalar(0.8 + Math.random() * 0.45);
    group.add(bg);
    birds.push({
      group: bg,
      leftWing: lw,
      rightWing: rw,
      phase: Math.random() * Math.PI * 2,
      speed: 2.2 + Math.random() * 1.4,
      baseX: bx,
      baseY: by,
      baseZ: bz,
    });
  }

  // 5. Sculpted Playful Leaping Dolphins arcing across the left emerald lagoon!
  const dolphins: DolphinEntry[] = [];
  const dolphinBackMat = new THREE.MeshStandardMaterial({
    color: 0x2c6f91,
    roughness: 0.24,
    metalness: 0.18,
  });
  const dolphinBellyMat = new THREE.MeshStandardMaterial({
    color: 0xe6f6fc,
    roughness: 0.36,
    metalness: 0.05,
  });
  const dolphinEyeMat = new THREE.MeshStandardMaterial({
    color: 0x0b1720,
    roughness: 0.15,
  });
  const splashRingMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  // Streamlined LatheGeometry profile (radius x, length y -> rotated so beak points -Z, tail +Z)
  const bodyPts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 1.48),   // tip of rostrum (beak)
    new THREE.Vector2(0.055, 1.43),
    new THREE.Vector2(0.095, 1.24), // slender beak base
    new THREE.Vector2(0.18, 1.06),  // domed melon forehead
    new THREE.Vector2(0.28, 0.82),
    new THREE.Vector2(0.35, 0.45),  // sleek thorax
    new THREE.Vector2(0.37, 0.08),  // fullest midsection
    new THREE.Vector2(0.33, -0.32),
    new THREE.Vector2(0.25, -0.68), // tapering torso
    new THREE.Vector2(0.16, -1.0),  // muscular peduncle
    new THREE.Vector2(0.095, -1.28),
    new THREE.Vector2(0.05, -1.42), // tailstock
    new THREE.Vector2(0.0, -1.45),
  ];
  const dolphinBodyGeo = new THREE.LatheGeometry(bodyPts, 18);
  dolphinBodyGeo.rotateX(-Math.PI / 2); // beak at -Z, tail at +Z
  dolphinBodyGeo.scale(0.84, 1.0, 1.0); // subtle lateral streamlining

  // Pale underside belly fairing
  const bellyPts: THREE.Vector2[] = [
    new THREE.Vector2(0.0, 1.1),
    new THREE.Vector2(0.15, 0.84),
    new THREE.Vector2(0.26, 0.42),
    new THREE.Vector2(0.29, 0.04),
    new THREE.Vector2(0.23, -0.38),
    new THREE.Vector2(0.12, -0.78),
    new THREE.Vector2(0.0, -1.0),
  ];
  const dolphinBellyGeo = new THREE.LatheGeometry(bellyPts, 14);
  dolphinBellyGeo.rotateX(-Math.PI / 2);
  dolphinBellyGeo.scale(0.82, 0.72, 1.0);

  // Falcate (curved crescent) dorsal fin
  const dorsalShape = new THREE.Shape();
  dorsalShape.moveTo(0, 0);
  dorsalShape.quadraticCurveTo(0.18, 0.34, 0.46, 0.52);
  dorsalShape.quadraticCurveTo(0.32, 0.24, 0.58, 0);
  dorsalShape.closePath();
  const dolphinDorsalGeo = new THREE.ExtrudeGeometry(dorsalShape, {
    depth: 0.07,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 2,
    curveSegments: 10,
  });
  dolphinDorsalGeo.translate(-0.22, 0, -0.035);
  dolphinDorsalGeo.rotateY(-Math.PI / 2); // fin faces backward (+Z)

  // Swept pectoral flipper
  const flipperShape = new THREE.Shape();
  flipperShape.moveTo(0, 0);
  flipperShape.quadraticCurveTo(0.3, -0.08, 0.58, -0.26);
  flipperShape.quadraticCurveTo(0.34, -0.32, 0.14, -0.16);
  flipperShape.closePath();
  const dolphinFlipperGeo = new THREE.ExtrudeGeometry(flipperShape, {
    depth: 0.04,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 2,
  });
  dolphinFlipperGeo.translate(0, 0, -0.02);

  // Horizontal crescent tail fluke
  const flukeShape = new THREE.Shape();
  flukeShape.moveTo(0, 0.12);
  flukeShape.quadraticCurveTo(0.34, 0.02, 0.62, -0.22);
  flukeShape.quadraticCurveTo(0.28, -0.18, 0, -0.04);
  flukeShape.quadraticCurveTo(-0.28, -0.18, -0.62, -0.22);
  flukeShape.quadraticCurveTo(-0.34, 0.02, 0, 0.12);
  const dolphinFlukeGeo = new THREE.ExtrudeGeometry(flukeShape, {
    depth: 0.045,
    bevelEnabled: true,
    bevelThickness: 0.016,
    bevelSize: 0.014,
    bevelSegments: 2,
    curveSegments: 10,
  });
  dolphinFlukeGeo.rotateX(Math.PI / 2);

  const dolphinEyeGeo = new THREE.SphereGeometry(0.038, 8, 8);
  const splashRingGeo = new THREE.RingGeometry(0.55, 1.15, 22);
  splashRingGeo.rotateX(-Math.PI / 2);

  for (let i = 0; i < 3; i++) {
    const dg = new THREE.Group();

    const body = new THREE.Mesh(dolphinBodyGeo, dolphinBackMat);
    const belly = new THREE.Mesh(dolphinBellyGeo, dolphinBellyMat);
    belly.position.set(0, -0.11, -0.02);

    const dorsal = new THREE.Mesh(dolphinDorsalGeo, dolphinBackMat);
    dorsal.position.set(0, 0.3, 0.04);

    // Swept pectoral flippers on both sides
    const leftFlipper = new THREE.Mesh(dolphinFlipperGeo, dolphinBackMat);
    leftFlipper.position.set(-0.24, -0.14, -0.45);
    leftFlipper.rotation.set(0.22, 2.38, -0.35);

    const rightFlipper = new THREE.Mesh(dolphinFlipperGeo, dolphinBackMat);
    rightFlipper.position.set(0.24, -0.14, -0.45);
    rightFlipper.rotation.set(0.22, 0.76, 0.35);

    // Glossy eyes on head sides
    const eyeL = new THREE.Mesh(dolphinEyeGeo, dolphinEyeMat);
    eyeL.position.set(-0.18, 0.04, -0.98);
    const eyeR = new THREE.Mesh(dolphinEyeGeo, dolphinEyeMat);
    eyeR.position.set(0.18, 0.04, -0.98);

    // Articulated tail fluke pivot for live swim/leap flexion
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 0, 1.32);
    const fluke = new THREE.Mesh(dolphinFlukeGeo, dolphinBackMat);
    fluke.position.set(0, 0, 0.04);
    tailPivot.add(fluke);

    dg.add(body, belly, dorsal, leftFlipper, rightFlipper, eyeL, eyeR, tailPivot);
    dg.scale.setScalar(i === 0 ? 1.48 : 1.18);

    const splashRing = new THREE.Mesh(splashRingGeo, splashRingMat.clone());
    splashRing.visible = false;

    const bx = -24 - i * 9;
    const bz = -30 - i * 19;
    group.add(dg, splashRing);

    dolphins.push({
      group: dg,
      tailPivot,
      splashRing,
      phase: i * 2.1,
      speed: 1.05 + i * 0.14,
      baseX: bx,
      baseZ: bz,
      jumpHeight: i === 0 ? 4.4 : 3.4,
      jumpSpanZ: i === 0 ? 13.5 : 11.5,
      dirSign: i % 2 === 0 ? -1 : 1,
    });
  }

  function update(time: number, dt: number, speed: number, theme: AtmosphereTheme) {
    // Sync sky dome & clouds smoothly with dynamic atmosphere theme
    skyMat.uniforms.uSunDir.value.copy(theme.sunDir);
    skyMat.uniforms.uZenith.value.copy(theme.skyZenith);
    skyMat.uniforms.uMidSky.value.copy(theme.skyMid);
    skyMat.uniforms.uHorizon.value.copy(theme.skyHorizon);
    skyMat.uniforms.uSunColor.value.copy(theme.sunColor);
    cloudMat.emissive.copy(theme.cloudTint);

    for (const c of clouds) {
      c.position.z += dt * speed * 0.04;
      if (c.position.z > 20) {
        c.position.z = -165;
      }
    }

    for (const b of birds) {
      const flap = Math.sin(time * 5.2 + b.phase) * 0.45;
      b.leftWing.rotation.z = flap;
      b.rightWing.rotation.z = -flap;
      b.group.position.x = b.baseX + Math.sin(time * 0.35 + b.phase) * 5.5;
      b.group.position.y = b.baseY + Math.cos(time * 0.7 + b.phase) * 0.8;
      b.group.position.z += dt * b.speed * 0.4;
      if (b.group.position.z > 10) {
        b.group.position.z = -110;
      }
    }

    // Playful parabolic dolphin jumps aligned smoothly along the leap tangent
    for (const d of dolphins) {
      const cycle = ((time * d.speed + d.phase) % 5.4) / 5.4;
      if (cycle < 0.44) {
        const t = cycle / 0.44;
        d.group.visible = true;

        const arcY = Math.sin(t * Math.PI) * d.jumpHeight - 0.72;
        const arcZ = d.baseZ + (t - 0.5) * d.jumpSpanZ * d.dirSign;
        const arcX = d.baseX + Math.sin(t * Math.PI) * 1.1;

        d.group.position.set(arcX, arcY, arcZ);

        // Derivative of leap arc -> beak always leads upward, glides flat at apex, dives cleanly!
        const dy = Math.cos(t * Math.PI) * Math.PI * d.jumpHeight;
        const dz = d.jumpSpanZ * d.dirSign;
        const pitch = Math.atan2(dy, Math.abs(dz));
        d.group.rotation.y = d.dirSign < 0 ? 0 : Math.PI;
        d.group.rotation.x = pitch;
        d.group.rotation.z = Math.sin(t * Math.PI) * 0.14 * d.dirSign;

        // Articulated tail fluke swim beat & slight crest arch
        d.tailPivot.rotation.x = Math.sin(t * Math.PI * 5.0) * 0.36;

        // Water exit/re-entry splash rings
        const ringMat = d.splashRing.material as THREE.MeshBasicMaterial;
        if (t < 0.22) {
          const st = t / 0.22;
          d.splashRing.visible = true;
          d.splashRing.position.set(d.baseX, 0.08, d.baseZ - 0.5 * d.jumpSpanZ * d.dirSign);
          d.splashRing.scale.setScalar(0.6 + st * 2.1);
          ringMat.opacity = (1 - st) * 0.72;
        } else if (t > 0.78) {
          const st = (t - 0.78) / 0.22;
          d.splashRing.visible = true;
          d.splashRing.position.set(d.baseX, 0.08, d.baseZ + 0.5 * d.jumpSpanZ * d.dirSign);
          d.splashRing.scale.setScalar(0.6 + st * 2.6);
          ringMat.opacity = (1 - st) * 0.8;
        } else {
          d.splashRing.visible = false;
        }
      } else {
        d.group.visible = false;
        d.splashRing.visible = false;
      }
    }
  }

  function dispose() {
    skyGeo.dispose();
    skyMat.dispose();
    puffGeo.dispose();
    cloudMat.dispose();
    peakMat.dispose();
    sandMat.dispose();
    palmTrunkMat.dispose();
    palmLeafMat.dispose();
    wingGeo.dispose();
    birdMat.dispose();
    dolphinBodyGeo.dispose();
    dolphinBellyGeo.dispose();
    dolphinDorsalGeo.dispose();
    dolphinFlipperGeo.dispose();
    dolphinFlukeGeo.dispose();
    dolphinEyeGeo.dispose();
    splashRingGeo.dispose();
    dolphinBackMat.dispose();
    dolphinBellyMat.dispose();
    dolphinEyeMat.dispose();
    splashRingMat.dispose();
    for (const d of dolphins) {
      (d.splashRing.material as THREE.Material).dispose();
    }
  }

  return { group, update, dispose };
}
