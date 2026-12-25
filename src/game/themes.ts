import * as THREE from 'three';

export interface AtmosphereTheme {
  id: string;
  set: number;
  skyZenith: THREE.Color;
  skyMid: THREE.Color;
  skyHorizon: THREE.Color;
  sunColor: THREE.Color;
  sunDir: THREE.Vector3;
  fogColor: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  waveDeep: THREE.Color;
  waveMid: THREE.Color;
  waveGlow: THREE.Color;
  waveMint: THREE.Color;
  cloudTint: THREE.Color;
}

export const ATMOSPHERE_THEMES: AtmosphereTheme[] = [
  {
    id: 'morning-emerald',
    set: 1,
    skyZenith: new THREE.Color(0x1f8fe3),
    skyMid: new THREE.Color(0x52c7f5),
    skyHorizon: new THREE.Color(0xc4f5fa),
    sunColor: new THREE.Color(0xfff6dc),
    sunDir: new THREE.Vector3(0.45, 0.44, -0.78).normalize(),
    fogColor: new THREE.Color(0x9eeaf5),
    hemiSky: new THREE.Color(0xb8f3ff),
    hemiGround: new THREE.Color(0x0b7f88),
    waveDeep: new THREE.Color(0x077fa1),
    waveMid: new THREE.Color(0x0ab8b0),
    waveGlow: new THREE.Color(0x2ee8d9),
    waveMint: new THREE.Color(0x94faed),
    cloudTint: new THREE.Color(0xeffbff),
  },
  {
    id: 'noon-turquoise',
    set: 2,
    skyZenith: new THREE.Color(0x0e78d4),
    skyMid: new THREE.Color(0x36c2f5),
    skyHorizon: new THREE.Color(0xbdf6ff),
    sunColor: new THREE.Color(0xffffff),
    sunDir: new THREE.Vector3(0.32, 0.62, -0.71).normalize(),
    fogColor: new THREE.Color(0x92e6f7),
    hemiSky: new THREE.Color(0xc9f8ff),
    hemiGround: new THREE.Color(0x087e8f),
    waveDeep: new THREE.Color(0x066c96),
    waveMid: new THREE.Color(0x09aeab),
    waveGlow: new THREE.Color(0x24eadf),
    waveMint: new THREE.Color(0x88fff2),
    cloudTint: new THREE.Color(0xf6fdff),
  },
  {
    id: 'coral-sunset',
    set: 3,
    skyZenith: new THREE.Color(0x3a64a8),
    skyMid: new THREE.Color(0xe08f88),
    skyHorizon: new THREE.Color(0xffd49e),
    sunColor: new THREE.Color(0xffc985),
    sunDir: new THREE.Vector3(0.62, 0.24, -0.74).normalize(),
    fogColor: new THREE.Color(0xf5c8a3),
    hemiSky: new THREE.Color(0xffd6b8),
    hemiGround: new THREE.Color(0x116b78),
    waveDeep: new THREE.Color(0x0b5875),
    waveMid: new THREE.Color(0x0d8e8c),
    waveGlow: new THREE.Color(0x2ad1c4),
    waveMint: new THREE.Color(0xffcfa1),
    cloudTint: new THREE.Color(0xffe6d4),
  },
  {
    id: 'golden-pipe',
    set: 4,
    skyZenith: new THREE.Color(0x28437d),
    skyMid: new THREE.Color(0xc86b7a),
    skyHorizon: new THREE.Color(0xffb873),
    sunColor: new THREE.Color(0xffa95e),
    sunDir: new THREE.Vector3(0.68, 0.16, -0.71).normalize(),
    fogColor: new THREE.Color(0xebb18a),
    hemiSky: new THREE.Color(0xffc8a1),
    hemiGround: new THREE.Color(0x0e5568),
    waveDeep: new THREE.Color(0x084666),
    waveMid: new THREE.Color(0x0d7c82),
    waveGlow: new THREE.Color(0x27c2ba),
    waveMint: new THREE.Color(0xffc482),
    cloudTint: new THREE.Color(0xffd9bd),
  },
];

export function cloneTheme(t: AtmosphereTheme): AtmosphereTheme {
  return {
    id: t.id,
    set: t.set,
    skyZenith: t.skyZenith.clone(),
    skyMid: t.skyMid.clone(),
    skyHorizon: t.skyHorizon.clone(),
    sunColor: t.sunColor.clone(),
    sunDir: t.sunDir.clone(),
    fogColor: t.fogColor.clone(),
    hemiSky: t.hemiSky.clone(),
    hemiGround: t.hemiGround.clone(),
    waveDeep: t.waveDeep.clone(),
    waveMid: t.waveMid.clone(),
    waveGlow: t.waveGlow.clone(),
    waveMint: t.waveMint.clone(),
    cloudTint: t.cloudTint.clone(),
  };
}

export function lerpTheme(current: AtmosphereTheme, target: AtmosphereTheme, alpha: number): void {
  current.skyZenith.lerp(target.skyZenith, alpha);
  current.skyMid.lerp(target.skyMid, alpha);
  current.skyHorizon.lerp(target.skyHorizon, alpha);
  current.sunColor.lerp(target.sunColor, alpha);
  current.sunDir.lerp(target.sunDir, alpha).normalize();
  current.fogColor.lerp(target.fogColor, alpha);
  current.hemiSky.lerp(target.hemiSky, alpha);
  current.hemiGround.lerp(target.hemiGround, alpha);
  current.waveDeep.lerp(target.waveDeep, alpha);
  current.waveMid.lerp(target.waveMid, alpha);
  current.waveGlow.lerp(target.waveGlow, alpha);
  current.waveMint.lerp(target.waveMint, alpha);
  current.cloudTint.lerp(target.cloudTint, alpha);
}
