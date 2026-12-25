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
  phase: number;
  speed: number;
  baseX: number;
  baseZ: number;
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

  // 5. Playful Jumping Dolphins arcing across the left emerald lagoon!
  const dolphins: DolphinEntry[] = [];
  const dolphinMat = new THREE.MeshStandardMaterial({
    color: 0x2c8da8,
    roughness: 0.35,
    metalness: 0.15,
  });
  const dolphinBellyMat = new THREE.MeshStandardMaterial({
    color: 0xdff8ff,
    roughness: 0.5,
  });
  const dolphinBodyGeo = new THREE.CapsuleGeometry(0.32, 1.35, 6, 10);
  const dolphinBellyGeo = new THREE.CapsuleGeometry(0.24, 1.15, 6, 8);
  const dolphinFinGeo = new THREE.ConeGeometry(0.25, 0.65, 5);

  for (let i = 0; i < 2; i++) {
    const dg = new THREE.Group();
    const body = new THREE.Mesh(dolphinBodyGeo, dolphinMat);
    body.rotation.x = Math.PI / 2;
    const belly = new THREE.Mesh(dolphinBellyGeo, dolphinBellyMat);
    belly.rotation.x = Math.PI / 2;
    belly.position.y = -0.14;
    const dorsal = new THREE.Mesh(dolphinFinGeo, dolphinMat);
    dorsal.position.set(0, 0.45, 0.1);
    dorsal.rotation.x = -0.35;
    const tail = new THREE.Mesh(dolphinFinGeo, dolphinMat);
    tail.position.set(0, 0.02, 0.95);
    tail.scale.set(1.6, 0.8, 0.4);
    tail.rotation.x = Math.PI / 2;
    dg.add(body, belly, dorsal, tail);
    dg.scale.setScalar(1.25);

    const bx = -22 - i * 8;
    const bz = -34 - i * 26;
    group.add(dg);
    dolphins.push({
      group: dg,
      phase: i * 2.4,
      speed: 1.5 + i * 0.25,
      baseX: bx,
      baseZ: bz,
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

    // Playful parabolic dolphin jumps periodically
    for (const d of dolphins) {
      const cycle = ((time * d.speed + d.phase) % 6.0) / 6.0; // 0..1 loop
      if (cycle < 0.36) {
        const t = cycle / 0.36; // 0..1 jump arc
        d.group.visible = true;
        const arcY = Math.sin(t * Math.PI) * 3.8 - 0.6;
        d.group.position.set(d.baseX, arcY, d.baseZ + (t - 0.5) * 14);
        d.group.rotation.x = Math.cos(t * Math.PI) * 0.85;
      } else {
        d.group.visible = false;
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
    dolphinFinGeo.dispose();
    dolphinMat.dispose();
    dolphinBellyMat.dispose();
  }

  return { group, update, dispose };
}
