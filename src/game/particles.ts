import * as THREE from 'three';

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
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
  }) => void;
  update: (dt: number, worldSpeed: number) => void;
  dispose: () => void;
}

const MAX_PARTICLES = 360;

export function createParticleSystem(): ParticleSystem {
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
    });
  }

  const positions = new Float32Array(MAX_PARTICLES * 3);
  const colors = new Float32Array(MAX_PARTICLES * 3);
  const sizes = new Float32Array(MAX_PARTICLES);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  // Soft sunlit feathered water-spray mist shader
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexColors: true,
    vertexShader: /* glsl */ `
      attribute float aSize;
      varying vec3 vColor;
      void main() {
        vColor = color;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (250.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv);
        if (d > 0.5) discard;
        // Soft feathery backlit spray halo with bright sparkling mist core
        float soft = pow(max(0.0, 1.0 - d * 2.0), 1.85);
        float core = smoothstep(0.32, 0.04, d) * 0.45;
        float alpha = clamp((soft * 0.72 + core), 0.0, 0.85);
        vec3 col = mix(vec3(0.84, 0.98, 1.0), vColor, smoothstep(0.45, 0.08, d));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;

  let cursor = 0;

  function burst({
    pos,
    count,
    speed,
    spread,
    upward,
    life,
    size,
    color,
  }: {
    pos: THREE.Vector3;
    count: number;
    speed: number;
    spread: number;
    upward: number;
    life: number;
    size: number;
    color: number;
  }) {
    for (let i = 0; i < count; i++) {
      const p = particles[cursor];
      cursor = (cursor + 1) % MAX_PARTICLES;

      p.active = true;
      p.pos.set(
        pos.x + (Math.random() - 0.5) * 0.5,
        pos.y + (Math.random() - 0.5) * 0.3,
        pos.z + (Math.random() - 0.5) * 0.5
      );
      p.vel.set(
        (Math.random() - 0.5) * spread * speed,
        upward * speed * (0.55 + Math.random() * 0.7),
        (Math.random() - 0.3) * spread * speed
      );
      p.life = 0;
      p.maxLife = life * (0.7 + Math.random() * 0.5);
      p.size = size * (0.7 + Math.random() * 0.7);
      p.color.setHex(color);
    }
  }

  function update(dt: number, worldSpeed: number) {
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
    const sizeAttr = geo.getAttribute('aSize') as THREE.BufferAttribute;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.active) {
        sizeAttr.setX(i, 0);
        continue;
      }

      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        sizeAttr.setX(i, 0);
        continue;
      }

      p.vel.y -= 9.5 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.pos.z += worldSpeed * dt * 0.55;

      const t = 1 - p.life / p.maxLife;
      posAttr.setXYZ(i, p.pos.x, p.pos.y, p.pos.z);
      colAttr.setXYZ(i, p.color.r, p.color.g, p.color.b);
      sizeAttr.setX(i, p.size * t);
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    sizeAttr.needsUpdate = true;
  }

  function dispose() {
    geo.dispose();
    mat.dispose();
  }

  return { points, burst, update, dispose };
}
