import * as THREE from 'three';

export type SpawnEntityKind = 'shell' | 'ring' | 'buoy' | 'rock' | 'fin';

export interface SpawnEntity {
  id: number;
  kind: SpawnEntityKind;
  u: number;          // Cross-wave lane position
  z: number;          // World Z approaching surfer at z = 0
  airOffset: number;  // Hover height above wave surface
  radius: number;     // Collision radius
  collected: boolean;
  mesh: THREE.Group;
  phase: number;
  swimSpeed?: number; // For moving fins
}

export interface ObjectFactory {
  create: (kind: SpawnEntityKind, id: number, u: number, z: number, airOffset: number) => SpawnEntity;
  dispose: () => void;
}

export function createObjectFactory(): ObjectFactory {
  // Shared geometries & materials for crisp 60fps performance
  const shellGeo = new THREE.OctahedronGeometry(0.62, 1);
  const shellMat = new THREE.MeshStandardMaterial({
    color: 0xffd24a,
    emissive: 0xff9f1c,
    emissiveIntensity: 0.42,
    roughness: 0.2,
    metalness: 0.65,
  });

  const ringGeo = new THREE.TorusGeometry(1.18, 0.14, 10, 24);
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0xfff5d6,
    emissive: 0x2de2e6,
    emissiveIntensity: 0.52,
    roughness: 0.15,
    metalness: 0.5,
  });

  const buoyBodyGeo = new THREE.CylinderGeometry(0.55, 0.7, 1.55, 10);
  const buoyTopGeo = new THREE.SphereGeometry(0.42, 10, 8);
  const buoyRedMat = new THREE.MeshStandardMaterial({ color: 0xff5a45, roughness: 0.45 });
  const buoyWhiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
  const buoyBandGeo = new THREE.CylinderGeometry(0.63, 0.66, 0.34, 10);

  const rockGeo = new THREE.DodecahedronGeometry(1.05, 0);
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x476b6f,
    roughness: 0.9,
    flatShading: true,
  });
  const mossMat = new THREE.MeshStandardMaterial({
    color: 0x3ec98e,
    roughness: 0.85,
    flatShading: true,
  });

  // Stylized playful fin silhouette
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.55, 0);
  finShape.quadraticCurveTo(-0.1, 1.35, 0.25, 1.45);
  finShape.quadraticCurveTo(0.05, 0.75, 0.55, 0);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.16,
    bevelEnabled: true,
    bevelSize: 0.04,
    bevelThickness: 0.04,
    bevelSegments: 2,
  });
  finGeo.center();
  finGeo.rotateY(Math.PI / 2);
  const finMat = new THREE.MeshStandardMaterial({
    color: 0x226882,
    roughness: 0.35,
    metalness: 0.15,
  });

  const shellHaloGeo = new THREE.CircleGeometry(1.05, 16);
  const shellHaloMat = new THREE.MeshBasicMaterial({
    color: 0xffe47a,
    transparent: true,
    opacity: 0.28,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ringHaloGeo = new THREE.TorusGeometry(1.22, 0.34, 8, 24);
  const ringHaloMat = new THREE.MeshBasicMaterial({
    color: 0x62fff5,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  function create(
    kind: SpawnEntityKind,
    id: number,
    u: number,
    z: number,
    airOffset: number
  ): SpawnEntity {
    const group = new THREE.Group();
    let radius = 0.95;

    if (kind === 'shell') {
      const m = new THREE.Mesh(shellGeo, shellMat);
      m.scale.set(1.0, 0.88, 0.62);
      const halo = new THREE.Mesh(shellHaloGeo, shellHaloMat);
      group.add(m, halo);
      radius = 1.25;
    } else if (kind === 'ring') {
      const m = new THREE.Mesh(ringGeo, ringMat);
      const halo = new THREE.Mesh(ringHaloGeo, ringHaloMat);
      group.add(m, halo);
      radius = 1.85;
    } else if (kind === 'buoy') {
      const body = new THREE.Mesh(buoyBodyGeo, buoyRedMat);
      body.position.y = 0.75;
      const band = new THREE.Mesh(buoyBandGeo, buoyWhiteMat);
      band.position.y = 0.9;
      const cap = new THREE.Mesh(buoyTopGeo, buoyWhiteMat);
      cap.position.y = 1.55;
      group.add(body, band, cap);
      radius = 1.05;
    } else if (kind === 'rock') {
      const base = new THREE.Mesh(rockGeo, rockMat);
      base.scale.set(1.25, 0.85, 1.05);
      base.position.y = 0.45;
      const moss = new THREE.Mesh(rockGeo, mossMat);
      moss.scale.set(0.75, 0.38, 0.7);
      moss.position.set(0.1, 1.05, 0.05);
      group.add(base, moss);
      radius = 1.15;
    } else if (kind === 'fin') {
      const fin = new THREE.Mesh(finGeo, finMat);
      fin.position.y = 0.62;
      group.add(fin);
      radius = 0.95;
    }

    return {
      id,
      kind,
      u,
      z,
      airOffset,
      radius,
      collected: false,
      mesh: group,
      phase: Math.random() * Math.PI * 2,
      swimSpeed: kind === 'fin' ? (Math.random() > 0.5 ? 0.065 : -0.065) : 0,
    };
  }

  function dispose() {
    shellGeo.dispose();
    shellMat.dispose();
    ringGeo.dispose();
    ringMat.dispose();
    buoyBodyGeo.dispose();
    buoyTopGeo.dispose();
    buoyBandGeo.dispose();
    buoyRedMat.dispose();
    buoyWhiteMat.dispose();
    rockGeo.dispose();
    rockMat.dispose();
    mossMat.dispose();
    finGeo.dispose();
    finMat.dispose();
    shellHaloGeo.dispose();
    shellHaloMat.dispose();
    ringHaloGeo.dispose();
    ringHaloMat.dispose();
  }

  return { create, dispose };
}
