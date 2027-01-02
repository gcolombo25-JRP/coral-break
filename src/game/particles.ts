import * as THREE from 'three';

export type ParticleKind = 'mist' | 'drop' | 'spark' | 'foam' | 'bubble';

const KIND_INDEX: Record<ParticleKind, number> = {
  mist: 0,
  drop: 1,
  spark: 2,
  foam: 3,
  bubble: 4,
};

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
  kind: number;
  drag: number;
  gravity: number;
  grow: number;
}

export interface ParticleSystem {
  points: THREE.Points;
  burst: (opts: {
    pos: THREE.Vector3;
    count: number;
    speed: number;
    spread: number;
    upward: number;
    life: number;
    size: number;
    color: number;
    kind?: ParticleKind;
    velX?: number;
    velZ?: number;
  }) => void;
  update: (dt: number, worldSpeed: number) => void;
  dispose: () => void;
}

const MAX_PARTICLES = 1200;

export function createParticleSystem(noiseTexture?: THREE.Texture): ParticleSystem {
  const ownsNoiseTex = !noiseTexture;
  let tex: THREE.Texture;
  if (noiseTexture) {
    tex = noiseTexture;
  } else {
    const fallback = new THREE.DataTexture(
      new Uint8Array([168, 168, 168, 168]),
      1,
      1,
      THREE.RGBAFormat
    );
    fallback.wrapS = THREE.RepeatWrapping;
    fallback.wrapT = THREE.RepeatWrapping;
    fallback.needsUpdate = true;
    tex = fallback;
  }

  const particles: Particle[] = [];
  for (let i = 0; i < MAX_PARTICLES; i++) {
    particles.push({
      active: false,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      life: 0,
      maxLife: 1,
      size: 0.4,
      color: new THREE.Color(0xffffff),
      kind: 0,
      drag: 1.5,
      gravity: 9.5,
      grow: 0.6,
    });
  }

  const positions = new Float32Array(MAX_PARTICLES * 3);
  const colors = new Float32Array(MAX_PARTICLES * 3);
  const sizes = new Float32Array(MAX_PARTICLES);
  const kinds = new Float32Array(MAX_PARTICLES);
  const lives = new Float32Array(MAX_PARTICLES);
  const seeds = new Float32Array(MAX_PARTICLES);
  for (let i = 0; i < MAX_PARTICLES; i++) {
    seeds[i] = (i * 0.6180339887) % 1;
  }

  const posAttr = new THREE.BufferAttribute(positions, 3);
  const colAttr = new THREE.BufferAttribute(colors, 3);
  const sizeAttr = new THREE.BufferAttribute(sizes, 1);
  const kindAttr = new THREE.BufferAttribute(kinds, 1);
  const lifeAttr = new THREE.BufferAttribute(lives, 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', posAttr);
  geo.setAttribute('color', colAttr);
  geo.setAttribute('aSize', sizeAttr);
  geo.setAttribute('aKind', kindAttr);
  geo.setAttribute('aLife', lifeAttr);
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

  // Multi-kind optical water spray, crisp droplets, sunlit sparks, airy fractal foam & bubbles
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexColors: true,
    uniforms: {
      uNoise: { value: tex },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aKind;
      attribute float aLife;
      attribute float aSeed;
      varying vec3 vColor;
      varying float vKind;
      varying float vLife;
      varying float vSeed;
      varying float vCamFade;
      void main() {
        vColor = color;
        vKind = aKind;
        vLife = aLife;
        vSeed = aSeed;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vCamFade = smoothstep(0.65, 2.1, -mv.z);
        gl_PointSize = min(115.0, aSize * (260.0 / max(1.0, -mv.z)));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise;
      varying vec3 vColor;
      varying float vKind;
      varying float vLife;
      varying float vSeed;
      varying float vCamFade;

      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv);
        if (d > 0.5) discard;

        float fadeOut = smoothstep(0.0, 0.25, vLife) * smoothstep(1.0, 0.72, vLife);
        float alpha = 0.0;
        vec3 col = vColor;

        if (vKind < 0.5) {
          // 0: Soft billowing fractal backlit ocean spray mist
          float ang = vSeed * 6.28318 + (1.0 - vLife) * 0.85;
          float cs = cos(ang);
          float sn = sin(ang);
          vec2 rotUv = vec2(uv.x * cs - uv.y * sn, uv.x * sn + uv.y * cs);
          vec4 nTex = texture2D(uNoise, rotUv * 0.58 + vec2(vSeed * 3.1, vSeed * 5.7));
          float frac = nTex.r * 0.45 + nTex.g * 0.35 + nTex.b * 0.20;
          float wd = d + (frac - 0.52) * 0.24 + (nTex.a - 0.5) * 0.08;
          float erode = smoothstep((1.0 - vLife) * 0.55, (1.0 - vLife) * 0.55 + 0.42, frac + (0.5 - d) * 0.55);
          float halo = pow(max(0.0, 1.0 - wd * 2.04), 1.65) * erode;
          float core = smoothstep(0.34, 0.04, wd) * 0.32 * erode;
          alpha = (halo * 0.62 + core) * vLife * 0.78 * vCamFade;
          col = mix(vec3(0.84, 0.98, 1.0), vColor, smoothstep(0.45, 0.08, wd));
        } else if (vKind < 1.5) {
          // 1: Crisp sunlit water droplet bead with specular pinpoint
          float edge = smoothstep(0.46, 0.18, d);
          float glint = smoothstep(0.22, 0.02, length(uv - vec2(-0.12, -0.14)));
          alpha = edge * (0.4 + 0.55 * vLife) * vCamFade;
          col = mix(mix(vec3(0.68, 0.96, 1.0), vColor, 0.5), vec3(1.0), glint * 0.9);
        } else if (vKind < 2.5) {
          // 2: 4-point sunlit diamond sparkle glint (shells / sun rings / barrel clear)
          float ax = abs(uv.x);
          float ay = abs(uv.y);
          float star = smoothstep(0.14, 0.0, min(ax, ay)) * smoothstep(0.5, 0.05, max(ax, ay));
          float core = smoothstep(0.24, 0.0, d);
          float twinkle = 0.65 + 0.35 * sin(vLife * 26.0);
          alpha = clamp((star * 0.85 + core * 0.95) * fadeOut * twinkle, 0.0, 1.0) * vCamFade;
          col = mix(vColor, vec3(1.0, 1.0, 0.94), core * 0.75);
        } else if (vKind < 3.5) {
          // 3: Fluffy lacy fractal whitewater foam plume
          float ang = vSeed * 6.28318 - (1.0 - vLife) * 1.1;
          float cs = cos(ang);
          float sn = sin(ang);
          vec2 rotUv = vec2(uv.x * cs - uv.y * sn, uv.x * sn + uv.y * cs);
          vec4 nTex = texture2D(uNoise, rotUv * 0.68 + vec2(vSeed * 4.3, vSeed * 2.9));
          float frac = nTex.r * 0.40 + nTex.g * 0.32 + nTex.b * 0.28;
          float wd = d + (frac - 0.50) * 0.23 + (nTex.a - 0.5) * 0.09;
          float erode = smoothstep((1.0 - vLife) * 0.52, (1.0 - vLife) * 0.52 + 0.40, frac + (0.5 - d) * 0.60);
          float puff = pow(max(0.0, 1.0 - wd * 2.02), 1.30) * erode;
          float inner = smoothstep(0.40, 0.07, wd) * 0.42 * erode;
          alpha = clamp((puff * 0.68 + inner) * vLife * 0.88, 0.0, 0.90) * vCamFade;
          col = mix(vec3(0.78, 0.96, 0.99), vec3(1.0), clamp(smoothstep(0.44, 0.08, wd) * 0.7 + frac * 0.4, 0.0, 1.0));
        } else {
          // 4: Translucent hollow rising bubble ring
          float ring = smoothstep(0.22, 0.36, d) * smoothstep(0.49, 0.39, d);
          float spec = smoothstep(0.14, 0.02, length(uv - vec2(-0.14, -0.14)));
          alpha = clamp((ring * 0.75 + spec * 0.85) * vLife * 0.85, 0.0, 0.9) * vCamFade;
          col = mix(vec3(0.75, 0.98, 1.0), vec3(1.0), spec);
        }

        if (alpha < 0.015) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;

  let cursor = 0;
  let hadActive = false;

  function burst({
    pos,
    count,
    speed,
    spread,
    upward,
    life,
    size,
    color,
    kind = 'mist',
    velX = 0,
    velZ = 0,
  }: {
    pos: THREE.Vector3;
    count: number;
    speed: number;
    spread: number;
    upward: number;
    life: number;
    size: number;
    color: number;
    kind?: ParticleKind;
    velX?: number;
    velZ?: number;
  }) {
    const kIdx = KIND_INDEX[kind];
    const drag = kind === 'mist' ? 2.4 : kind === 'foam' ? 1.85 : kind === 'bubble' ? 2.8 : kind === 'spark' ? 1.6 : 0.45;
    const gravity = kind === 'drop' ? 16.5 : kind === 'bubble' ? -2.2 : kind === 'spark' ? 1.8 : kind === 'foam' ? 7.2 : 3.4;
    const grow = kind === 'mist' ? 1.15 : kind === 'foam' ? 0.85 : kind === 'bubble' ? 0.35 : kind === 'spark' ? -0.35 : -0.25;

    for (let i = 0; i < count; i++) {
      const p = particles[cursor];
      cursor = (cursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.kind = kIdx;
      p.drag = drag;
      p.gravity = gravity;
      p.grow = grow;
      p.pos.set(
        pos.x + (Math.random() - 0.5) * (kind === 'foam' ? 0.9 : 0.5),
        pos.y + (Math.random() - 0.5) * 0.35,
        pos.z + (Math.random() - 0.5) * (kind === 'foam' ? 0.9 : 0.5)
      );
      p.vel.set(
        velX + (Math.random() - 0.5) * spread * speed,
        upward * speed * (0.55 + Math.random() * 0.7),
        velZ + (Math.random() - 0.3) * spread * speed
      );
      p.life = 0;
      p.maxLife = life * (0.72 + Math.random() * 0.52);
      p.size = size * (0.72 + Math.random() * 0.68);
      p.color.setHex(color);
    }
    hadActive = true;
  }

  function update(dt: number, worldSpeed: number) {
    if (!hadActive) return;

    let anyActive = false;
    let sizesDirty = false;
    const zAdvanceBase = worldSpeed * dt * 0.55;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.active) {
        if (sizes[i] !== 0) {
          sizes[i] = 0;
          sizesDirty = true;
        }
        continue;
      }

      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        sizes[i] = 0;
        sizesDirty = true;
        continue;
      }

      anyActive = true;
      const damp = Math.max(0, 1 - p.drag * dt);
      p.vel.x *= damp;
      p.vel.y = (p.vel.y - p.gravity * dt) * damp;
      p.vel.z *= damp;

      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      // Mist & foam drift back slightly faster with the rush of water; sparks stay crisp near pickup
      const zScale = p.kind === 2 ? 0.25 : p.kind === 4 ? 0.7 : 1.0;
      p.pos.z += p.vel.z * dt + zAdvanceBase * zScale;

      const elapsedRatio = p.life / p.maxLife;
      const remain = 1 - elapsedRatio;
      const i3 = i * 3;
      positions[i3] = p.pos.x;
      positions[i3 + 1] = p.pos.y;
      positions[i3 + 2] = p.pos.z;
      colors[i3] = p.color.r;
      colors[i3 + 1] = p.color.g;
      colors[i3 + 2] = p.color.b;
      sizes[i] = Math.max(0.01, p.size * (1 + p.grow * elapsedRatio) * (p.grow < 0 ? Math.max(0.35, remain) : 1));
      kinds[i] = p.kind;
      lives[i] = remain;
      sizesDirty = true;
    }

    if (anyActive) {
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      sizeAttr.needsUpdate = true;
      kindAttr.needsUpdate = true;
      lifeAttr.needsUpdate = true;
    } else if (sizesDirty) {
      sizeAttr.needsUpdate = true;
      hadActive = false;
    } else {
      hadActive = false;
    }
  }

  function dispose() {
    geo.dispose();
    mat.dispose();
    if (ownsNoiseTex) tex.dispose();
  }

  return { points, burst, update, dispose };
}
