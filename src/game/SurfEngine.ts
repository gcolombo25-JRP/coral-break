import * as THREE from 'three';
import {
  BEST_SCORE_STORAGE_KEY,
  MAX_LIVES,
  SURFER_U_MAX,
  SURFER_U_MIN,
  WAVE_SETS,
} from './constants';
import type {
  BoardSkinId,
  CameraMode,
  GameHudState,
  GamePhase,
  TrickToast,
} from '../types/game';
import { createWaveVisuals, type WaveVisuals } from './waveMesh';
import { createEnvironment, type EnvironmentVisuals } from './environment';
import { createSurfer, type SurferVisuals } from './surferMesh';
import { createParticleSystem, type ParticleSystem } from './particles';
import { createObjectFactory, type ObjectFactory, type SpawnEntity, type SpawnEntityKind } from './objects';
import { createWakeTrail, type WakeTrailVisuals } from './wakeTrail';
import { ATMOSPHERE_THEMES, cloneTheme, lerpTheme, type AtmosphereTheme } from './themes';
import { SurfAudioEngine } from './audio';
import {
  getLocalBarrelFactor,
  isSurferInBarrel,
  sampleWaveNormal,
  sampleWavePoint,
  type WaveEvalParams,
} from './waveMath';

type HudListener = (state: GameHudState) => void;

export class SurfEngine {
  private container: HTMLElement;
  private onHudUpdate: HudListener;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private waveVisuals: WaveVisuals;
  private environment: EnvironmentVisuals;
  private surfer: SurferVisuals;
  private particles: ParticleSystem;
  private wakeTrail: WakeTrailVisuals;
  private objectFactory: ObjectFactory;
  private audio: SurfAudioEngine;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private currentTheme: AtmosphereTheme;
  private targetTheme: AtmosphereTheme;
  private dropletTimer = 0;

  private entities: SpawnEntity[] = [];
  private nextEntityId = 1;

  private rafId: number | null = null;
  private lastTimestamp = 0;
  private elapsedTime = 0;
  private hudEmitTimer = 0;

  // Game state
  private phase: GamePhase = 'title';
  private boardSkin: BoardSkinId = 'coral';
  private cameraMode: CameraMode = 'dynamic';

  private score = 0;
  private bestScore = 0;
  private isNewBest = false;
  private travelDist = 0;
  private speed = 22;
  private combo = 1;
  private comboTimer = 0;
  private lives = MAX_LIVES;
  private waveSet = 1;
  private setName = WAVE_SETS[0].name;
  private shellsCollected = 0;
  private barrelCount = 0;
  private bestAirCombo = 0;

  // Surfer physics
  private surferU = 0.34;
  private surferVelU = 0;
  private airOffset = 0;
  private velY = 0;
  private airborne = false;
  private lean = 0;
  private crouch = 0;

  // Tricks
  private spinAngle = 0;
  private targetSpin = 0;
  private flipAngle = 0;
  private targetFlip = 0;
  private airTricksCount = 0;
  private airTrickNames: string[] = [];

  // Barrel tracking
  private inBarrel = false;
  private wasInBarrel = false;
  private barrelProgress = 0;
  private barrelScoreAcc = 0;

  // Feedback
  private invulnTimer = 0;
  private wipeoutFlashTimer = 0;
  private cameraShake = 0;
  private toastId = 1;
  private trickToast: TrickToast | null = null;
  private toastTimer = 0;
  private spawnTimer = 0;
  private sprayTimer = 0;
  private lipMistTimer = 0;

  // Input flags
  private keys = new Set<string>();
  private touchInput = { left: false, right: false, crouch: false, pump: false };

  // Scratch vectors to avoid per-frame GC allocations
  private _wavePos = new THREE.Vector3();
  private _waveNormal = new THREE.Vector3();
  private _lipPos = new THREE.Vector3();
  private _camPos = new THREE.Vector3();
  private _camTarget = new THREE.Vector3();
  private _upVec = new THREE.Vector3(0, 1, 0);
  private _targetQuat = new THREE.Quaternion();
  private _entityPos = new THREE.Vector3();
  private _entityNormal = new THREE.Vector3();

  constructor(container: HTMLElement, onHudUpdate: HudListener) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;

    // Load best score safely
    try {
      const saved = localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      if (saved) this.bestScore = Math.max(0, parseInt(saved, 10) || 0);
    } catch {
      this.bestScore = 0;
    }

    // Renderer tuned for bright coastal colors
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    // Scene & crisp sunlit lighting
    this.scene = new THREE.Scene();
    this.currentTheme = cloneTheme(ATMOSPHERE_THEMES[0]);
    this.targetTheme = ATMOSPHERE_THEMES[0];

    this.scene.fog = new THREE.Fog(this.currentTheme.fogColor.getHex(), 58, 175);

    this.camera = new THREE.PerspectiveCamera(
      58,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.2,
      260
    );
    this.camera.position.set(-7.5, 4.8, 11.2);

    this.hemiLight = new THREE.HemisphereLight(
      this.currentTheme.hemiSky.getHex(),
      this.currentTheme.hemiGround.getHex(),
      1.05
    );
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(this.currentTheme.sunColor.getHex(), 1.85);
    this.sunLight.position.copy(this.currentTheme.sunDir).multiplyScalar(48);
    this.scene.add(this.sunLight);

    const rimLight = new THREE.DirectionalLight(0x7ff5ef, 0.72);
    rimLight.position.set(-18, 12, 22);
    this.scene.add(rimLight);

    // World modules
    this.environment = createEnvironment();
    this.scene.add(this.environment.group);

    this.waveVisuals = createWaveVisuals();
    this.scene.add(this.waveVisuals.group);

    this.wakeTrail = createWakeTrail();
    this.scene.add(this.wakeTrail.mesh);

    this.surfer = createSurfer(this.boardSkin);
    this.scene.add(this.surfer.root);

    this.particles = createParticleSystem();
    this.scene.add(this.particles.points);

    this.objectFactory = createObjectFactory();
    this.audio = new SurfAudioEngine();

    // Events
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    // Kick off render loop
    this.lastTimestamp = performance.now();
    this.emitHud();
    this.loop(this.lastTimestamp);
  }

  private getWaveParams(): WaveEvalParams {
    const activeSet = WAVE_SETS[Math.min(this.waveSet - 1, WAVE_SETS.length - 1)];
    return {
      travelDist: this.travelDist,
      time: this.elapsedTime,
      waveHeight: activeSet.waveHeight,
      barrelStrength: this.waveSet >= 2 ? 1.08 : 0.96,
    };
  }

  // ---- Public controls for React UI ----

  public startGame(): void {
    this.audio.unlock();
    this.clearEntities();

    this.phase = 'playing';
    this.score = 0;
    this.isNewBest = false;
    this.travelDist = 0;
    this.waveSet = 1;
    this.setName = WAVE_SETS[0].name;
    this.speed = WAVE_SETS[0].baseSpeed;
    this.combo = 1;
    this.comboTimer = 0;
    this.lives = MAX_LIVES;
    this.shellsCollected = 0;
    this.barrelCount = 0;
    this.bestAirCombo = 0;

    this.surferU = 0.34;
    this.surferVelU = 0;
    this.airOffset = 0;
    this.velY = 0;
    this.airborne = false;
    this.spinAngle = 0;
    this.targetSpin = 0;
    this.flipAngle = 0;
    this.targetFlip = 0;
    this.airTricksCount = 0;
    this.airTrickNames = [];

    this.inBarrel = false;
    this.wasInBarrel = false;
    this.barrelProgress = 0;
    this.barrelScoreAcc = 0;
    this.invulnTimer = 0;
    this.wipeoutFlashTimer = 0;
    this.cameraShake = 0;
    this.trickToast = null;
    this.toastTimer = 0;
    this.spawnTimer = 0.4;

    // Seed an inviting opening line of golden shells right down the wave
    for (let i = 0; i < 4; i++) {
      this.spawnEntity('shell', 0.36 + Math.sin(i * 0.7) * 0.08, -22 - i * 8, 0.7);
    }

    this.emitHud();
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      this.audio.updateAmbiance(false, 0, true);
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      this.lastTimestamp = performance.now();
      this.emitHud();
    }
  }

  public returnToTitle(): void {
    this.phase = 'title';
    this.clearEntities();
    this.inBarrel = false;
    this.wasInBarrel = false;
    this.barrelProgress = 0;
    this.trickToast = null;
    this.emitHud();
  }

  public setBoardSkin(skinId: BoardSkinId): void {
    this.boardSkin = skinId;
    this.surfer.setSkin(skinId);
    this.emitHud();
  }

  public cycleCameraMode(): void {
    const modes: CameraMode[] = ['dynamic', 'barrel', 'classic'];
    const idx = (modes.indexOf(this.cameraMode) + 1) % modes.length;
    this.cameraMode = modes[idx];
    this.emitHud();
  }

  public toggleMute(): void {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.isMuted());
    this.emitHud();
  }

  public setTouchControl(control: 'left' | 'right' | 'crouch' | 'pump', active: boolean): void {
    this.touchInput[control] = active;
  }

  public triggerJump(): void {
    this.audio.unlock();
    if (this.phase !== 'playing') return;
    this.performJump();
  }

  public triggerTrick(type: 'spin' | 'flip'): void {
    if (this.phase !== 'playing' || !this.airborne) return;
    if (type === 'spin') {
      this.performAirSpin(1);
    } else {
      this.performAirFlip();
    }
  }

  // ---- Input handlers ----

  private handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(code)) {
      e.preventDefault();
    }

    this.audio.unlock();
    const isRepeat = this.keys.has(code);
    this.keys.add(code);

    if (code === 'Escape' || code === 'KeyP') {
      if (this.phase === 'playing' || this.phase === 'paused') {
        this.togglePause();
      }
      return;
    }

    if (code === 'KeyC') {
      this.cycleCameraMode();
      return;
    }

    if (code === 'KeyM') {
      this.toggleMute();
      return;
    }

    if (this.phase === 'title' && (code === 'Space' || code === 'Enter')) {
      this.startGame();
      return;
    }

    if (this.phase === 'gameover' && (code === 'Space' || code === 'Enter')) {
      this.startGame();
      return;
    }

    if (this.phase !== 'playing' || isRepeat) return;

    if (code === 'Space') {
      this.performJump();
    } else if (this.airborne) {
      if (code === 'ArrowLeft' || code === 'KeyA') this.performAirSpin(-1);
      else if (code === 'ArrowRight' || code === 'KeyD') this.performAirSpin(1);
      else if (code === 'ArrowUp' || code === 'KeyW') this.performAirFlip();
      else if (code === 'ArrowDown' || code === 'KeyS') this.performAirFlip();
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  // ---- Gameplay Actions ----

  private performJump(): void {
    if (this.airborne) return;
    this.airborne = true;
    // Higher launch when carving near the upper lip!
    const lipBonus = THREE.MathUtils.smoothstep(this.surferU, 0.35, 0.66);
    this.velY = 9.2 + lipBonus * 4.4;
    this.airTricksCount = 0;
    this.airTrickNames = [];
    this.targetSpin = 0;
    this.spinAngle = 0;
    this.targetFlip = 0;
    this.flipAngle = 0;
    this.audio.playJump();

    // Launch spray burst
    const wp = this.getWaveParams();
    sampleWavePoint(this.surferU, 0, wp, this._wavePos);
    this.particles.burst({
      pos: this._wavePos,
      count: 16,
      speed: 7.5,
      spread: 1.1,
      upward: 0.9,
      life: 0.55,
      size: 0.55,
      color: 0xf4ffff,
    });
  }

  private performAirSpin(dir: 1 | -1): void {
    if (Math.abs(this.targetSpin - this.spinAngle) > Math.PI * 1.4) return;
    this.targetSpin += dir * Math.PI * 2;
    this.airTricksCount += 1;
    this.airTrickNames.push(this.airTricksCount >= 2 ? '720 스핀!' : '360 스핀!');
    this.audio.playTrick();
  }

  private performAirFlip(): void {
    if (Math.abs(this.targetFlip - this.flipAngle) > Math.PI * 1.4) return;
    this.targetFlip += Math.PI * 2;
    this.airTricksCount += 1;
    this.airTrickNames.push('백플립 에어!');
    this.audio.playTrick();
  }

  private showToast(label: string, points: number): void {
    this.trickToast = { id: this.toastId++, label, points };
    this.toastTimer = 1.65;
  }

  private addScore(basePoints: number): void {
    const pts = Math.round(basePoints * this.combo);
    this.score += pts;
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      this.isNewBest = true;
      try {
        localStorage.setItem(BEST_SCORE_STORAGE_KEY, String(this.bestScore));
      } catch {
        // ignore storage quota errors
      }
    }
  }

  private bumpCombo(amount = 1): void {
    this.combo = Math.min(8, this.combo + amount);
    this.comboTimer = 4.6;
  }

  // ---- Entity Spawning ----

  private spawnEntity(kind: SpawnEntityKind, u: number, z: number, airOffset = 0): void {
    const entity = this.objectFactory.create(kind, this.nextEntityId++, u, z, airOffset);
    this.scene.add(entity.mesh);
    this.entities.push(entity);
  }

  private clearEntities(): void {
    for (const e of this.entities) {
      this.scene.remove(e.mesh);
    }
    this.entities = [];
  }

  private spawnWavePattern(params: WaveEvalParams): void {
    const spawnZ = -88;
    const aheadBarrel = getLocalBarrelFactor(spawnZ, params.travelDist, params.time, params.barrelStrength);
    const roll = Math.random();

    if (aheadBarrel > 0.5 && roll < 0.58) {
      // Rewarding BARREL LINE: shells curving deep inside the emerald pocket + Sun Ring!
      const pocketU = 0.36 + Math.random() * 0.14;
      this.spawnEntity('shell', pocketU, spawnZ, 0.72);
      this.spawnEntity('shell', pocketU + 0.02, spawnZ - 6, 0.72);
      this.spawnEntity('ring', pocketU, spawnZ - 12, 0.95);
    } else if (roll < 0.36) {
      // Aerial LIP LINE: Sun Ring hovering above the wave crest!
      this.spawnEntity('ring', 0.56, spawnZ, 3.2);
      this.spawnEntity('shell', 0.5, spawnZ + 5, 0.85);
    } else if (roll < 0.72) {
      // Carve obstacle + safe reward line
      const hazU = 0.2 + Math.random() * 0.38;
      const hazKind: SpawnEntityKind =
        this.waveSet >= 2 && Math.random() < 0.36
          ? 'fin'
          : Math.random() < 0.5
          ? 'buoy'
          : 'rock';
      this.spawnEntity(hazKind, hazU, spawnZ, 0);

      // Put a tempting shell arc in the opposite lane
      const safeU = hazU > 0.38 ? 0.2 + Math.random() * 0.1 : 0.48 + Math.random() * 0.1;
      this.spawnEntity('shell', safeU, spawnZ - 2, 0.72);
      this.spawnEntity('shell', safeU, spawnZ - 9, 0.72);
    } else {
      // Sweeping diagonal shell slalom
      const dir = Math.random() > 0.5 ? 1 : -1;
      for (let i = 0; i < 4; i++) {
        const u = THREE.MathUtils.clamp(0.36 + dir * (i - 1.5) * 0.08, 0.16, 0.6);
        this.spawnEntity('shell', u, spawnZ - i * 5.8, 0.7);
      }
    }
  }

  // ---- Main Simulation Loop ----

  private loop = (timestamp: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const rawDt = (timestamp - this.lastTimestamp) / 1000;
    this.lastTimestamp = timestamp;
    const dt = Math.min(rawDt, 0.05);

    if (this.phase === 'paused') {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    this.elapsedTime += dt;
    this.updateSimulation(dt);
    this.renderer.render(this.scene, this.camera);

    // Emit HUD snapshots at ~20Hz to keep React ultra smooth
    this.hudEmitTimer += dt;
    if (this.hudEmitTimer >= 0.05) {
      this.hudEmitTimer = 0;
      this.emitHud();
    }
  };

  private updateSimulation(dt: number): void {
    const isPlaying = this.phase === 'playing';
    const isTitle = this.phase === 'title';

    // 1. Wave Set progression & dynamic time-of-day theme selection
    if (isPlaying) {
      for (let i = WAVE_SETS.length - 1; i >= 0; i--) {
        if (this.travelDist >= WAVE_SETS[i].minDistance) {
          if (this.waveSet !== WAVE_SETS[i].set) {
            this.waveSet = WAVE_SETS[i].set;
            this.setName = WAVE_SETS[i].name;
            this.showToast(`SET ${this.waveSet} · ${this.setName}`, 250);
            this.addScore(250);
          }
          break;
        }
      }
    }

    this.targetTheme = ATMOSPHERE_THEMES[Math.min(this.waveSet - 1, ATMOSPHERE_THEMES.length - 1)];
    lerpTheme(this.currentTheme, this.targetTheme, Math.min(1, dt * 0.6));
    this.hemiLight.color.copy(this.currentTheme.hemiSky);
    this.hemiLight.groundColor.copy(this.currentTheme.hemiGround);
    this.sunLight.color.copy(this.currentTheme.sunColor);
    this.sunLight.position.copy(this.currentTheme.sunDir).multiplyScalar(48);
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(this.currentTheme.fogColor);
    }

    const activeSet = WAVE_SETS[Math.min(this.waveSet - 1, WAVE_SETS.length - 1)];

    // 2. Controls & Surfer cross-wave movement
    const left = this.keys.has('ArrowLeft') || this.keys.has('KeyA') || this.touchInput.left;
    const right = this.keys.has('ArrowRight') || this.keys.has('KeyD') || this.touchInput.right;
    const pump = this.keys.has('ArrowUp') || this.keys.has('KeyW') || this.touchInput.pump;
    const stall = this.keys.has('ArrowDown') || this.keys.has('KeyS') || this.touchInput.crouch;

    if (isTitle) {
      // Relaxed live demo carving smoothly inside the sunlit wave
      const targetU = 0.34 + Math.sin(this.elapsedTime * 0.55) * 0.14;
      this.surferVelU = (targetU - this.surferU) * 2.2;
      this.surferU += this.surferVelU * dt;
      this.lean = THREE.MathUtils.lerp(this.lean, this.surferVelU * 3.8, dt * 6);
      this.crouch = THREE.MathUtils.lerp(this.crouch, 0.2 + Math.sin(this.elapsedTime * 1.1) * 0.1, dt * 4);
      this.speed = 18;
    } else if (isPlaying) {
      const steer = (right ? 1 : 0) - (left ? 1 : 0);
      const accelU = this.airborne ? 0.55 : 2.25;
      this.surferVelU += steer * accelU * dt;
      this.surferVelU *= Math.pow(0.06, dt); // Smooth water rail grip damping
      this.surferU = THREE.MathUtils.clamp(this.surferU + this.surferVelU * dt, SURFER_U_MIN, SURFER_U_MAX);

      this.lean = THREE.MathUtils.lerp(this.lean, steer * 0.95 + this.surferVelU * 1.2, dt * 9);
      this.crouch = THREE.MathUtils.lerp(this.crouch, stall ? 1 : 0, dt * 10);

      // Speed responds gently to pumping / stalling / riding higher in the pocket
      const pocketBoost = THREE.MathUtils.smoothstep(this.surferU, 0.25, 0.58) * 3.5;
      const targetSpeed = activeSet.baseSpeed + pocketBoost + (pump ? 4.8 : 0) - (stall ? 4.5 : 0);
      this.speed = THREE.MathUtils.lerp(this.speed, targetSpeed, dt * 3.5);
    } else {
      // Game over: gentle deceleration coast
      this.speed = THREE.MathUtils.lerp(this.speed, 6, dt * 1.8);
      this.lean = THREE.MathUtils.lerp(this.lean, 0, dt * 4);
    }

    // Move ocean forward
    this.travelDist += this.speed * dt;
    const waveParams = this.getWaveParams();

    // Update 3D wave geometry, volumetric foam, sky, dolphins & wake trail
    this.waveVisuals.update(waveParams, this.currentTheme);
    this.environment.update(this.elapsedTime, dt, this.speed, this.currentTheme);
    this.wakeTrail.update({
      u: this.surferU,
      airborne: this.airborne,
      lean: this.lean,
      speed: this.speed,
      dt,
      waveParams,
    });

    // 3. Airborne physics & Trick interpolation
    if (this.airborne) {
      this.airOffset += this.velY * dt;
      this.velY -= 23.5 * dt;
      this.spinAngle = THREE.MathUtils.lerp(this.spinAngle, this.targetSpin, dt * 10);
      this.flipAngle = THREE.MathUtils.lerp(this.flipAngle, this.targetFlip, dt * 10);

      if (this.airOffset <= 0) {
        this.airOffset = 0;
        this.velY = 0;
        this.airborne = false;
        this.dropletTimer = Math.max(this.dropletTimer, 0.75);
        this.audio.playLand();

        // Splash landing burst
        sampleWavePoint(this.surferU, 0, waveParams, this._wavePos);
        this.particles.burst({
          pos: this._wavePos,
          count: 20,
          speed: 7.2,
          spread: 1.25,
          upward: 0.72,
          life: 0.5,
          size: 0.52,
          color: 0xffffff,
        });

        if (isPlaying && this.airTricksCount > 0) {
          const pts = 180 * this.airTricksCount;
          this.bumpCombo(1);
          this.addScore(pts);
          this.bestAirCombo = Math.max(this.bestAirCombo, this.airTricksCount);
          const label = this.airTrickNames[this.airTrickNames.length - 1] || '에어 트릭!';
          this.showToast(`${label} 클린 랜딩`, pts * this.combo);
        }

        this.spinAngle = 0;
        this.targetSpin = 0;
        this.flipAngle = 0;
        this.targetFlip = 0;
        this.airTricksCount = 0;
        this.airTrickNames = [];
      }
    }

    // 4. Barrel riding detection & rewards
    this.inBarrel = isSurferInBarrel(this.surferU, this.airOffset, 0, waveParams);
    if (isPlaying) {
      if (this.inBarrel) {
        this.barrelProgress = Math.min(1, this.barrelProgress + dt * 0.42);
        this.barrelScoreAcc += dt * 140;
        this.comboTimer = Math.max(this.comboTimer, 3.5);
        if (this.barrelScoreAcc >= 25) {
          const chunk = Math.floor(this.barrelScoreAcc);
          this.barrelScoreAcc -= chunk;
          this.addScore(chunk);
        }
      } else if (this.wasInBarrel) {
        if (this.barrelProgress >= 0.5) {
          this.barrelCount += 1;
          this.dropletTimer = 1.4;
          this.bumpCombo(2);
          this.addScore(350);
          this.showToast('배럴 클리어!!', 350 * this.combo);
          this.audio.playBarrelClear();
          sampleWavePoint(this.surferU, 0, waveParams, this._wavePos);
          this.particles.burst({
            pos: this._wavePos,
            count: 28,
            speed: 9.0,
            spread: 1.4,
            upward: 1.0,
            life: 0.7,
            size: 0.55,
            color: 0xffe47a,
          });
        }
        this.barrelProgress = 0;
      } else {
        this.barrelProgress = Math.max(0, this.barrelProgress - dt * 1.4);
      }
      this.wasInBarrel = this.inBarrel;

      // Combo decay
      if (this.combo > 1) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) {
          this.combo = Math.max(1, this.combo - 1);
          this.comboTimer = 2.6;
        }
      }
    }

    // 5. Place surfer flush on the 3D curling wave surface
    sampleWavePoint(this.surferU, 0, waveParams, this._wavePos);
    sampleWaveNormal(this.surferU, 0, waveParams, this._waveNormal);

    this.surfer.root.position.set(
      this._wavePos.x,
      this._wavePos.y + this.airOffset,
      this._wavePos.z
    );

    if (this.airborne) {
      this._targetQuat.identity();
    } else {
      this._targetQuat.setFromUnitVectors(this._upVec, this._waveNormal);
    }
    this.surfer.root.quaternion.slerp(this._targetQuat, Math.min(1, dt * 11));

    this.surfer.updatePose({
      time: this.elapsedTime,
      lean: this.lean,
      crouch: this.crouch,
      airborne: this.airborne,
      spinAngle: this.spinAngle,
      flipAngle: this.flipAngle,
      inBarrel: this.inBarrel,
      invulnBlink: this.invulnTimer > 0,
    });

    // 6. Ambient spray & curling lip mist particles
    this.sprayTimer += dt;
    if (!this.airborne && this.sprayTimer >= 0.045) {
      this.sprayTimer = 0;
      const carvingHard = Math.abs(this.lean) > 0.35;
      this.particles.burst({
        pos: this._wavePos,
        count: carvingHard ? 4 : 2,
        speed: carvingHard ? 5.2 : 3.2,
        spread: 0.9,
        upward: 0.7,
        life: 0.36,
        size: carvingHard ? 0.42 : 0.32,
        color: this.inBarrel ? 0xd9ffff : 0xffffff,
      });
    }

    this.lipMistTimer += dt;
    if (this.lipMistTimer >= 0.07) {
      this.lipMistTimer = 0;
      const mistZ = -4 - Math.random() * 34;
      const bf = sampleWavePoint(0.95, mistZ, waveParams, this._lipPos);
      if (bf > 0.35) {
        this.particles.burst({
          pos: this._lipPos,
          count: 2,
          speed: 3.4,
          spread: 1.1,
          upward: 0.4,
          life: 0.55,
          size: 0.65,
          color: 0xf4ffff,
        });
      }
    }
    this.particles.update(dt, this.speed);

    // 7. Spawning & Entities update
    if (isPlaying) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnWavePattern(waveParams);
        this.spawnTimer = THREE.MathUtils.clamp(1.65 - (this.waveSet - 1) * 0.16, 1.05, 1.65);
      }
    }

    for (let i = this.entities.length - 1; i >= 0; i--) {
      const e = this.entities[i];
      e.z += this.speed * dt;

      // Playful moving fins glide across the wave face
      if (e.kind === 'fin' && e.swimSpeed) {
        e.u += e.swimSpeed * dt;
        if (e.u > 0.62 || e.u < 0.14) e.swimSpeed *= -1;
      }

      sampleWavePoint(e.u, e.z, waveParams, this._entityPos);
      sampleWaveNormal(e.u, e.z, waveParams, this._entityNormal);

      const bob = e.kind === 'shell' || e.kind === 'ring' ? Math.sin(this.elapsedTime * 3.5 + e.phase) * 0.18 : 0;
      e.mesh.position.set(this._entityPos.x, this._entityPos.y + e.airOffset + bob, this._entityPos.z);

      if (e.kind === 'shell') {
        e.mesh.rotation.y += dt * 2.6;
      } else if (e.kind === 'ring') {
        e.mesh.rotation.z = Math.sin(this.elapsedTime * 2 + e.phase) * 0.15;
      } else {
        this._targetQuat.setFromUnitVectors(this._upVec, this._entityNormal);
        e.mesh.quaternion.slerp(this._targetQuat, 0.35);
      }

      // Collision check near surfer (z ≈ 0)
      if (isPlaying && !e.collected && Math.abs(e.z) < 1.95) {
        const dx = this.surfer.root.position.x - e.mesh.position.x;
        const dy = this.surfer.root.position.y + 0.7 - e.mesh.position.y;
        const dist = Math.hypot(dx, dy);

        if (dist < e.radius + 0.85) {
          if (e.kind === 'shell') {
            e.collected = true;
            this.scene.remove(e.mesh);
            this.shellsCollected += 1;
            this.bumpCombo(0);
            this.comboTimer = 4.6;
            this.addScore(100);
            this.audio.playShell(this.combo);
            this.particles.burst({
              pos: e.mesh.position,
              count: 14,
              speed: 6.5,
              spread: 1.2,
              upward: 0.9,
              life: 0.45,
              size: 0.42,
              color: 0xffd24a,
            });
          } else if (e.kind === 'ring') {
            e.collected = true;
            this.scene.remove(e.mesh);
            this.bumpCombo(1);
            this.addScore(300);
            this.showToast('선 링 통과!', 300 * this.combo);
            this.audio.playRing();
            this.particles.burst({
              pos: e.mesh.position,
              count: 22,
              speed: 8.0,
              spread: 1.4,
              upward: 0.8,
              life: 0.6,
              size: 0.48,
              color: 0x3bf0e8,
            });
          } else if (this.invulnTimer <= 0) {
            // Hazard wipeout hit
            e.collected = true;
            this.handleWipeoutHit(e.mesh.position);
          }
        }
      }

      if (e.z > 16 || e.collected) {
        this.scene.remove(e.mesh);
        this.entities.splice(i, 1);
      }
    }

    // 8. Timers & Feedback
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.wipeoutFlashTimer > 0) this.wipeoutFlashTimer = Math.max(0, this.wipeoutFlashTimer - dt);
    if (this.cameraShake > 0) this.cameraShake = Math.max(0, this.cameraShake - dt * 2.4);
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.trickToast = null;
    }

    // 9. Update Camera smoothly with dramatic barrel push-in!
    this.updateCamera(dt, waveParams);

    // 10. Update ambient surf sound
    const speedRatio = THREE.MathUtils.clamp((this.speed - 18) / 20, 0, 1);
    this.audio.updateAmbiance(this.inBarrel, speedRatio, false);
  }

  private handleWipeoutHit(pos: THREE.Vector3): void {
    this.lives -= 1;
    this.combo = 1;
    this.comboTimer = 0;
    this.invulnTimer = 1.9;
    this.wipeoutFlashTimer = 0.28;
    this.cameraShake = 0.85;
    this.audio.playWipeout();

    this.particles.burst({
      pos,
      count: 30,
      speed: 8.8,
      spread: 1.5,
      upward: 1.0,
      life: 0.65,
      size: 0.65,
      color: 0xffffff,
    });

    if (this.lives <= 0) {
      this.phase = 'gameover';
      this.showToast('와이프아웃!', 0);
      this.emitHud();
    } else {
      this.showToast('스플래시! 주의하세요', 0);
    }
  }

  private updateCamera(dt: number, params: WaveEvalParams): void {
    const sx = this.surfer.root.position.x;
    const sy = this.surfer.root.position.y;

    let offsetX = -5.6;
    let offsetY = 3.2;
    let offsetZ = 10.6;
    let lookX = sx + 2.8;
    let lookY = sy + 1.25;
    let lookZ = -18;
    let targetFov = 58;

    if (this.cameraMode === 'barrel') {
      offsetX = -3.4;
      offsetY = 2.05;
      offsetZ = 7.2;
      lookX = sx + 2.1;
      lookY = sy + 1.1;
      lookZ = -16;
      targetFov = 66;
    } else if (this.cameraMode === 'classic') {
      offsetX = -8.4;
      offsetY = 5.4;
      offsetZ = 14.0;
      lookX = sx + 3.2;
      lookY = sy + 1.5;
      lookZ = -20;
      targetFov = 54;
    }

    // Dynamic camera glides right inside the emerald tube!
    if (this.cameraMode === 'dynamic' && this.inBarrel) {
      offsetX = -2.4;
      offsetY = 1.65;
      offsetZ = 7.0;
      lookX = sx + 1.8;
      lookY = sy + 1.25;
      targetFov = 68;
    }

    // Gently pull back during title screen for sweeping postcard vista
    if (this.phase === 'title') {
      const sway = Math.sin(this.elapsedTime * 0.25) * 1.4;
      offsetX = -7.8 + sway;
      offsetY = 4.4;
      offsetZ = 12.2;
      lookX = 0.8;
      lookY = params.waveHeight * 0.56;
      lookZ = -24;
      targetFov = 56;
    }

    const shakeX = (Math.random() - 0.5) * this.cameraShake * 0.7;
    const shakeY = (Math.random() - 0.5) * this.cameraShake * 0.7;

    this._camPos.set(sx + offsetX + shakeX, Math.max(1.3, sy + offsetY + shakeY), offsetZ);
    this._camTarget.set(lookX, lookY, lookZ);

    this.camera.position.lerp(this._camPos, Math.min(1, dt * 4.5));
    this.camera.lookAt(this._camTarget);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, dt * 4.2));
    this.camera.updateProjectionMatrix();
  }

  private emitHud(): void {
    this.onHudUpdate({
      phase: this.phase,
      score: this.score,
      bestScore: this.bestScore,
      distance: Math.floor(this.travelDist),
      speedKph: Math.round(this.speed * 1.65),
      combo: this.combo,
      lives: this.lives,
      maxLives: MAX_LIVES,
      waveSet: this.waveSet,
      setName: this.setName,
      inBarrel: this.inBarrel,
      barrelProgress: this.barrelProgress,
      barrelCount: this.barrelCount,
      bestAirCombo: this.bestAirCombo,
      shellsCollected: this.shellsCollected,
      isAirborne: this.airborne,
      wipeoutFlash: this.wipeoutFlashTimer > 0,
      dropletPulse: this.dropletTimer > 0 || this.inBarrel,
      highSpeed: this.speed >= 30 || this.inBarrel,
      trickToast: this.trickToast,
      cameraMode: this.cameraMode,
      muted: this.audio.isMuted(),
      boardSkin: this.boardSkin,
      isNewBest: this.isNewBest,
    });
  }

  public dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);

    this.clearEntities();
    this.waveVisuals.dispose();
    this.wakeTrail.dispose();
    this.environment.dispose();
    this.surfer.dispose();
    this.particles.dispose();
    this.objectFactory.dispose();
    this.audio.dispose();

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
