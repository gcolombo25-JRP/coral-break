import * as THREE from 'three';
import {
  BEST_SCORE_STORAGE_KEY,
  BIG_SWELL_ACTIVE_DURATION,
  BIG_SWELL_FIRST_DELAY,
  BIG_SWELL_HEIGHT_BOOST,
  BIG_SWELL_INTERVAL_MAX,
  BIG_SWELL_INTERVAL_MIN,
  BIG_SWELL_RECEDE_DURATION,
  BIG_SWELL_SPEED_BOOST,
  BIG_SWELL_WARN_DURATION,
  MAX_LIVES,
  SURFER_U_MAX,
  SURFER_U_MIN,
  WAVE_SEAM_X,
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
  getWaveBreakProfile,
  getWaveSurgeFactor,
  getWhitewaterAtSurfer,
  isSurferInBarrel,
  prepareWaveRow,
  sampleFaceXAtY,
  sampleWaveNormal,
  sampleWavePoint,
  sampleWaveRowPoint,
  sampleWaveSurface,
  sampleWaterSurfaceYAtX,
  type WaveBreakProfile,
  type WaveEvalParams,
  type WaveRowCache,
  type WaveSampleOut,
  type WaveSectionKind,
} from './waveMath';
import type { RemoteSlotInputProvider } from '../input/RemoteHub';
import type { VirtualPhoneInputProvider } from '../input/VirtualPhoneInputProvider';
import type { LocalGyroInputProvider } from '../input/LocalGyroInputProvider';
import {
  loadCalibration,
  type ControllerCalibration,
  type ControllerInput,
} from '../input/IControllerInputProvider';
import { createRacerPool, type RacerPool } from './racerPool';
import {
  BarrelController,
  pickNextWaveSection,
  type BarrelStepOutput,
  type BarrelSubPhase,
} from './barrelController';
import {
  QualityController,
  type QualityStats,
  type QualityTier,
} from './qualityController';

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
  private racerPool: RacerPool;
  private particles: ParticleSystem;
  private wakeTrail: WakeTrailVisuals;
  private objectFactory: ObjectFactory;
  private audio: SurfAudioEngine;
  private remoteSlots: RemoteSlotInputProvider[] = [];
  private totalRacers = 1;
  private practiceSlot = 0;

  private hemiLight: THREE.HemisphereLight;
  private sunLight: THREE.DirectionalLight;
  private envRT: THREE.WebGLRenderTarget | null = null;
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
  private travelDist = 0; // Ambient ocean wave scroll (continues gently on title/gameover)
  private runDistance = 0; // Player run distance (freezes immediately on gameover)
  private speed = 22;
  private paceScale = 1.0;
  private combo = 1;
  private comboTimer = 0;
  private lives = MAX_LIVES;
  private gameoverRestartLock = 0;
  private onRemoteStartCb: (() => void) | null = null;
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
  private boardPitch = 0;
  private pumpAnim = 0;
  private wallDragTimer = 0;
  private spitBoost = 0;

  // Tricks
  private spinAngle = 0;
  private targetSpin = 0;
  private flipAngle = 0;
  private targetFlip = 0;
  private airTricksCount = 0;
  private airTrickNames: string[] = [];

  // Bidirectional hard cutback / snap state (top-turn & bottom-turn re-entry)
  private snapYaw = 0;
  private snapCooldown = 0;
  private snapCrouchBoost = 0;
  private lastStrongDir: -1 | 0 | 1 = 0;
  private lastStrongDirTimer = 0;
  private lastTapKey: 'left' | 'right' | null = null;
  private lastTapTime = 0;

  // Barrel tracking
  private inBarrel = false;
  private wasInBarrel = false;
  private barrelVisualBlend = 0;
  private barrelCamBlend = 0;
  private barrelProgress = 0;
  private barrelScoreAcc = 0;
  private inPocketSweetSpot = false;
  private pocketScoreAcc = 0;
  private lastFlowMove: 'none' | 'top_turn' | 'bottom_turn' | 'cutback' | 'air' | 'barrel' = 'none';
  private flowChainCount = 0;
  private flowWindowTimer = 0;
  private lastSnapMove: 'none' | 'top_turn' | 'bottom_turn' | 'cutback' = 'none';
  private snapRepeatCount = 0;

  // Feedback & Big Swell event
  private invulnTimer = 0;
  private wipeoutFlashTimer = 0;
  private cameraShake = 0;
  private cameraRoll = 0;
  private fovKick = 0;
  private swellPhase: 'calm' | 'incoming' | 'active' | 'receding' = 'calm';
  private swellTimer = BIG_SWELL_FIRST_DELAY;
  private swellBoost = 0;
  // Live peeling wave lifecycle (real-time morphing wall & whitewater chase)
  private waveSection: WaveSectionKind = 'peeling';
  private sectionTimer = 6.5;
  private peelZ = 9.0;
  private peelWidth = 11.5;
  private sectionEnergy = 1.08;
  private collapseStrength = 0.72;
  private lipWrapScale = 0.72;
  private waveLifeAmp = 1.0;
  private waveLifeFoam = 1.0;
  private barrelPhase = 0;
  private barrelPinch = 0;
  private barrelClose = 0;
  private barrelSpit = 0;
  private barrelCeilingRib = 0.7;
  private barrelHoldSeconds = 0;
  private barrelSubPhase: BarrelSubPhase = 'none';
  private titleSpitCooldown = 3.5;
  private readonly barrelCtrl = new BarrelController();
  private inWhitewater = false;
  private whitewaterAmount = 0;
  // Slow/stall wave dynamics: big waves overtake & crash; gentle waves subside & flatten
  private waveCatchPressure = 0;
  private waveFadeAmount = 0;
  private overtakeWarnCooldown = 0;
  private fadeWarnCooldown = 0;
  private overtakeSprayTimer = 0;
  private toastId = 1;
  private trickToast: TrickToast | null = null;
  private toastTimer = 0;
  private spawnTimer = 0;
  private sprayTimer = 0;
  private lipMistTimer = 0;
  private sprayCurtainTimer = 0;
  private touchdownSprayTimer = 0;
  private crashScatterTimer = 0;
  private chaseSprayTimer = 0;
  private lipCrashCooldown = 0;
  private soupSprayTimer = 0;

  // Input flags
  private keys = new Set<string>();
  private touchInput = { left: false, right: false, crouch: false, pump: false };
  private remoteProvider: RemoteSlotInputProvider | null = null;
  private virtualProvider: VirtualPhoneInputProvider | null = null;
  private localGyroProvider: LocalGyroInputProvider | null = null;
  private localGyroEnabled = false;
  private localGyroCal: ControllerCalibration = loadCalibration();
  private remotePumpBoost = 0;
  private remoteSpinCooldown = 0;
  private hasManualControl = false;
  private inputIdleTimer = 0;
  private lastSteerSide: -1 | 0 | 1 = 0;
  private prevHasSteerButton = false;

  // Scratch objects & vectors to avoid per-frame GC allocations
  private _waveParams: WaveEvalParams = {
    travelDist: 0,
    time: 0,
    waveHeight: WAVE_SETS[0].waveHeight,
    barrelStrength: 0.96,
    swellBoost: 0,
    peelZ: 7.5,
    peelWidth: 12.2,
    sectionEnergy: 1.08,
    collapseStrength: 0.72,
    lipWrapScale: 0.72,
    lifeAmp: 1.0,
    lifeFoam: 1.0,
    barrelPhase: 0,
    barrelPinch: 0,
    barrelSpit: 0,
    barrelCeilingRib: 0.7,
  };
  private _barrelOut: BarrelStepOutput = {
    subPhase: 'none',
    archetype: 'classic_tube',
    lengthClass: 'long',
    active: false,
    completed: false,
    nextSectionHint: 'peeling',
    targetPeelZ: 7.5,
    targetPeelWidth: 12.2,
    targetEnergy: 1.08,
    targetCollapse: 0.72,
    targetLipWrap: 0.72,
    peelLerp: 1.25,
    barrelPhase: 0,
    barrelPinch: 0,
    barrelClose: 0,
    barrelSpit: 0,
    barrelCeilingRib: 0.7,
    holdSeconds: 0,
    spitTriggered: false,
    reopenTriggered: false,
  };
  private _breakProfile: WaveBreakProfile = { jack: 0, pitch: 0, collapse: 0, barrel: 0, lipWrap: 0 };
  private _camRow: WaveRowCache = {
    z: 0,
    worldZ: 0,
    time: 0,
    swellBoost: 0,
    surge: 0,
    env: 1,
    jack: 0,
    pitch: 0,
    collapse: 0,
    barrel: 0,
    lipWrap: 0,
    seamX: WAVE_SEAM_X,
    seamY: 0,
    wallMeander: 0,
    chopAmp: 1,
    baseHeight: 6,
    wallCup: 0.4,
    spanX: 16.4,
    curlOn: 0,
    archRx: 2.0,
    archRy: 0.6,
    phiMax: Math.PI * 0.5,
    closeK: 0,
    faceMod: 1,
  };
  private _impactRow: WaveRowCache = { ...this._camRow };
  private _camLipPt = new THREE.Vector3();
  private _wavePos = new THREE.Vector3();
  private _waveNormal = new THREE.Vector3();
  private _lipPos = new THREE.Vector3();
  private _curtainPos = new THREE.Vector3();
  private _chasePos = new THREE.Vector3();
  private _camPos = new THREE.Vector3();
  private _camTarget = new THREE.Vector3();
  private _upVec = new THREE.Vector3(0, 1, 0);
  private _targetQuat = new THREE.Quaternion();
  private _entityPos = new THREE.Vector3();
  private _entityNormal = new THREE.Vector3();
  private _buoyNose = new THREE.Vector3();
  private _buoyTail = new THREE.Vector3();
  private _buoyRailL = new THREE.Vector3();
  private _buoyRailR = new THREE.Vector3();
  private _snapSprayPos = new THREE.Vector3();
  private _ambientSprayPos = new THREE.Vector3();
  private _surfSample: WaveSampleOut = {
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    barrel: 0,
    pitch: 0,
    collapse: 0,
    foam: 0,
    insideBarrel: false,
  };
  private _entitySample: WaveSampleOut = {
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    barrel: 0,
    pitch: 0,
    collapse: 0,
    foam: 0,
    insideBarrel: false,
  };

  // Performance controls (zero-hitch adaptive quality, deferred DPR & pause idle render skip)
  private readonly quality: QualityController;
  private readonly _qualityStats: QualityStats = { fpsEma: 60, fps1Low: 60, frameMs: 16.6, tier: 3 };
  private currentDpr = 1;
  private pauseNeedsRender = false;
  private debugEnabled = false;
  private debugEl: HTMLDivElement | null = null;
  private debugTimer = 0;

  constructor(container: HTMLElement, onHudUpdate: HudListener) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.quality = new QualityController();

    // Load best score safely
    try {
      const saved = localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      if (saved) this.bestScore = Math.max(0, parseInt(saved, 10) || 0);
    } catch {
      this.bestScore = 0;
    }

    // Renderer tuned for bright coastal colors with balanced initial DPR cap
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.currentDpr = this.quality.settings.targetDpr;
    this.renderer.setPixelRatio(this.currentDpr);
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
      0.88
    );
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(this.currentTheme.sunColor.getHex(), 2.15);
    this.sunLight.position.copy(this.currentTheme.sunDir).multiplyScalar(48);
    this.scene.add(this.sunLight);

    const rimLight = new THREE.DirectionalLight(0x7ff5ef, 0.56);
    rimLight.position.set(-18, 12, 22);
    this.scene.add(rimLight);

    // Procedural tropical sky + emerald ocean IBL environment map (0 KB external assets!)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(20, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uSunDir: { value: this.currentTheme.sunDir.clone().normalize() },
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
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 skyLow = vec3(0.72, 0.94, 0.98);
          vec3 skyHigh = vec3(0.14, 0.56, 0.88);
          vec3 ocean = vec3(0.03, 0.42, 0.48);
          vec3 col = d.y >= 0.0
            ? mix(skyLow, skyHigh, pow(d.y, 0.65))
            : mix(vec3(0.14, 0.66, 0.72), ocean, clamp(-d.y * 2.2, 0.0, 1.0));
          float sun = max(dot(d, normalize(uSunDir)), 0.0);
          col += vec3(1.0, 0.95, 0.82) * pow(sun, 64.0) * 2.4;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));
    this.envRT = pmrem.fromScene(envScene, 0.025);
    this.scene.environment = this.envRT.texture;
    skyGeo.dispose();
    skyMat.dispose();
    pmrem.dispose();

    // World modules
    this.environment = createEnvironment();
    this.scene.add(this.environment.group);

    this.waveVisuals = createWaveVisuals({
      allowLipDiscard: this.quality.settings.allowLipDiscard,
    });
    this.renderer.initTexture(this.waveVisuals.noiseTexture);
    this.scene.add(this.waveVisuals.group);

    this.wakeTrail = createWakeTrail();
    this.scene.add(this.wakeTrail.mesh);

    this.surfer = createSurfer(this.boardSkin, { detail: 'high' });
    this.scene.add(this.surfer.root);

    this.racerPool = createRacerPool(this.scene);

    this.particles = createParticleSystem(this.waveVisuals.noiseTexture);
    this.scene.add(this.particles.points);

    this.objectFactory = createObjectFactory();
    this.audio = new SurfAudioEngine();

    this.applyQualityKnobs();
    this.warmupShaders();

    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('debug') === '1') {
        this.setupDebugOverlay();
      }
    }

    // Events
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);

    this.syncMobilePaceScale();

    // Kick off render loop
    this.lastTimestamp = performance.now();
    this.emitHud();
    this.loop(this.lastTimestamp);
  }

  private applyQualityKnobs(): void {
    const q = this.quality.settings;
    this.waveVisuals.setQuality({
      foamPrimaryCount: q.foamPrimaryCount,
      foamChaseCount: q.foamChaseCount,
      detailScale: q.detailScale,
      effectsEnabled: q.effectsEnabled,
    });
  }

  private applyPendingDpr(): void {
    const nextDpr = this.quality.consumePendingDpr();
    if (nextDpr === null || Math.abs(nextDpr - this.currentDpr) < 0.02) return;
    this.currentDpr = nextDpr;
    this.renderer.setPixelRatio(this.currentDpr);
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h);
  }

  /**
   * Pre-compiles shaders for ALL scene objects including normally-hidden dolphins, splash rings,
   * god rays, exit flare, and spawn entity prototypes so first appearances never hitch mid-play.
   */
  private warmupShaders(): void {
    const hiddenObjects: THREE.Object3D[] = [];
    const tempPrototypes: SpawnEntity[] = [];
    const kinds: SpawnEntityKind[] = ['shell', 'ring', 'buoy', 'rock', 'fin'];
    try {
      this.scene.traverse((obj) => {
        if (!obj.visible) {
          hiddenObjects.push(obj);
          obj.visible = true;
        }
      });
      for (let i = 0; i < kinds.length; i++) {
        const ent = this.objectFactory.create(kinds[i], -100 - i, 0.4, -40, 0);
        ent.mesh.position.set(0, 2, -40);
        this.scene.add(ent.mesh);
        tempPrototypes.push(ent);
      }
      if (typeof this.renderer.compileAsync === 'function') {
        void this.renderer.compileAsync(this.scene, this.camera).catch(() => {
          // Ignore async compile interruption if disposed immediately
        });
      } else {
        this.renderer.compile(this.scene, this.camera);
      }
    } finally {
      for (let i = 0; i < tempPrototypes.length; i++) {
        this.scene.remove(tempPrototypes[i].mesh);
      }
      for (let i = 0; i < hiddenObjects.length; i++) {
        hiddenObjects[i].visible = false;
      }
    }
  }

  private setupDebugOverlay(): void {
    this.debugEnabled = true;
    const el = document.createElement('div');
    el.id = 'coral-debug-overlay';
    el.style.cssText =
      'position:fixed;left:16px;top:92px;z-index:9999;pointer-events:none;font:11px/1.35 ui-monospace,monospace;background:rgba(4,24,34,0.78);color:#b7f9ff;padding:6px 8px;border-radius:6px;border:1px solid rgba(114,242,235,0.35);white-space:pre;';
    document.body.appendChild(el);
    this.debugEl = el;

    const api = {
      getMetrics: () => {
        this.quality.getStats(this._qualityStats);
        const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        return {
          fpsEma: Number(this._qualityStats.fpsEma.toFixed(1)),
          fps1Low: Number(this._qualityStats.fps1Low.toFixed(1)),
          frameMs: Number(this._qualityStats.frameMs.toFixed(2)),
          tier: this._qualityStats.tier,
          dpr: this.currentDpr,
          calls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          geometries: this.renderer.info.memory.geometries,
          textures: this.renderer.info.memory.textures,
          heapMb: mem ? Number((mem.usedJSHeapSize / 1048576).toFixed(1)) : null,
          phase: this.phase,
          waveSection: this.waveSection,
          lifeAmp: Number(this.waveLifeAmp.toFixed(2)),
          lifeFoam: Number(this.waveLifeFoam.toFixed(2)),
          barrelSubPhase: this.barrelSubPhase,
          barrelPinch: Number(this.barrelPinch.toFixed(2)),
          barrelClose: Number(this.barrelClose.toFixed(2)),
          inBarrel: this.inBarrel,
          barrelHoldSeconds: Number(this.barrelHoldSeconds.toFixed(2)),
          camPos: [
            Number(this.camera.position.x.toFixed(2)),
            Number(this.camera.position.y.toFixed(2)),
            Number(this.camera.position.z.toFixed(2)),
          ],
          camWaterClearance: (() => {
            prepareWaveRow(this.camera.position.z, this.getWaveParams(), this._camRow);
            const wy = sampleWaterSurfaceYAtX(this.camera.position.x, this._camRow);
            return Number((this.camera.position.y - wy).toFixed(2));
          })(),
          maxBirds: this.quality.settings.maxBirds,
          foamPrimary: this.quality.settings.foamPrimaryCount,
          foamChase: this.quality.settings.foamChaseCount,
        };
      },
      forceSection: (kind: WaveSectionKind) => {
        this.waveSection = kind;
        this.sectionTimer = 8.0;
        if (kind === 'barrel') {
          this.waveLifeAmp = 1.0;
          this.waveLifeFoam = 1.0;
          this.barrelCtrl.start(this.waveSet, this.swellBoost, 5.0);
        } else if (kind === 'dissipating') {
          this.barrelCtrl.reset();
          this.barrelSubPhase = 'none';
          this.waveLifeAmp = 0.25;
          this.waveLifeFoam = 0.22;
        } else if (kind === 'forming') {
          this.barrelCtrl.reset();
          this.barrelSubPhase = 'none';
          this.waveLifeAmp = 0.22;
          this.waveLifeFoam = 0.15;
        } else {
          this.barrelCtrl.reset();
          this.barrelSubPhase = 'none';
          this.waveLifeAmp = 1.0;
          this.waveLifeFoam = 1.0;
        }
        this.emitHud();
      },
      forceTier: (tier: QualityTier) => {
        this.quality.forceTier(tier);
        this.applyQualityKnobs();
        this.applyPendingDpr();
      },
      triggerSpit: () => {
        this.barrelSpit = 1.0;
        this.emitBarrelSpit(this.getWaveParams());
        this.audio.playBarrelSpit(0.9);
      },
    };
    (window as unknown as { __coralDebug?: typeof api }).__coralDebug = api;
  }

  private getWaveParams(): WaveEvalParams {
    const activeSet = WAVE_SETS[Math.min(this.waveSet - 1, WAVE_SETS.length - 1)];
    const fadeScale = 1 - this.waveFadeAmount * 0.48;
    const overtakeBoost = this.waveCatchPressure * 0.24;
    this._waveParams.travelDist = this.travelDist;
    this._waveParams.time = this.elapsedTime;
    this._waveParams.waveHeight =
      activeSet.waveHeight * (1 + this.swellBoost * BIG_SWELL_HEIGHT_BOOST + overtakeBoost) * fadeScale;
    this._waveParams.barrelStrength =
      (this.waveSet >= 2 ? 1.08 : 0.96) *
      (1 + this.swellBoost * 0.08 + overtakeBoost * 0.6) *
      (1 - this.waveFadeAmount * 0.65);
    this._waveParams.swellBoost = this.swellBoost;
    this._waveParams.peelZ = this.peelZ;
    this._waveParams.peelWidth = this.peelWidth;
    this._waveParams.sectionEnergy = this.sectionEnergy * (1 - this.waveFadeAmount * 0.28);
    this._waveParams.collapseStrength = THREE.MathUtils.clamp(
      this.collapseStrength + this.waveCatchPressure * 0.45 - this.waveFadeAmount * 0.35,
      0.15,
      1.0
    );
    this._waveParams.lipWrapScale = this.lipWrapScale * (1 - this.waveFadeAmount * 0.55);
    this._waveParams.lifeAmp = THREE.MathUtils.clamp(
      this.waveLifeAmp * (1 - this.waveFadeAmount * 0.42),
      0.06,
      1.0
    );
    this._waveParams.lifeFoam = THREE.MathUtils.clamp(this.waveLifeFoam, 0, 1);
    this._waveParams.barrelPhase = THREE.MathUtils.clamp(this.barrelPhase, 0, 1);
    this._waveParams.barrelPinch = THREE.MathUtils.clamp(this.barrelPinch, 0, 1);
    this._waveParams.barrelClose = THREE.MathUtils.clamp(this.barrelClose, 0, 1);
    this._waveParams.barrelSpit = THREE.MathUtils.clamp(this.barrelSpit, 0, 1);
    this._waveParams.barrelCeilingRib = THREE.MathUtils.clamp(this.barrelCeilingRib, 0, 1);
    return this._waveParams;
  }

  // ---- Public controls for React UI ----

  public startGame(): void {
    this.audio.unlock();
    this.clearEntities();

    this.phase = 'playing';
    this.score = 0;
    this.isNewBest = false;
    this.travelDist = 0;
    this.runDistance = 0;
    this.gameoverRestartLock = 0;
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
    this.lean = 0;
    this.crouch = 0;
    this.boardPitch = 0;
    this.pumpAnim = 0;
    this.wallDragTimer = 0;
    this.spitBoost = 0;
    this.spinAngle = 0;
    this.targetSpin = 0;
    this.flipAngle = 0;
    this.targetFlip = 0;
    this.airTricksCount = 0;
    this.airTrickNames = [];
    this.snapYaw = 0;
    this.snapCooldown = 0;
    this.snapCrouchBoost = 0;
    this.lastStrongDir = 0;
    this.lastStrongDirTimer = 0;
    this.lastTapKey = null;

    this.inBarrel = false;
    this.wasInBarrel = false;
    this.barrelVisualBlend = 0;
    this.barrelCamBlend = 0;
    this.barrelProgress = 0;
    this.barrelScoreAcc = 0;
    this.inPocketSweetSpot = false;
    this.pocketScoreAcc = 0;
    this.lastFlowMove = 'none';
    this.flowChainCount = 0;
    this.flowWindowTimer = 0;
    this.lastSnapMove = 'none';
    this.snapRepeatCount = 0;
    this.invulnTimer = 0;
    this.wipeoutFlashTimer = 0;
    this.cameraShake = 0;
    this.cameraRoll = 0;
    this.fovKick = 0;
    this.swellPhase = 'calm';
    this.swellTimer = BIG_SWELL_FIRST_DELAY;
    this.swellBoost = 0;
    this.waveSection = 'peeling';
    this.sectionTimer = 3.5;
    this.peelZ = 7.5;
    this.peelWidth = 12.2;
    this.sectionEnergy = 1.08;
    this.collapseStrength = 0.72;
    this.lipWrapScale = 0.66;
    this.waveLifeAmp = 1.0;
    this.waveLifeFoam = 1.0;
    this.barrelPhase = 0;
    this.barrelPinch = 0;
    this.barrelClose = 0;
    this.barrelSpit = 0;
    this.barrelCeilingRib = 0.7;
    this.barrelHoldSeconds = 0;
    this.barrelSubPhase = 'none';
    this.barrelCtrl.reset();
    this.inWhitewater = false;
    this.whitewaterAmount = 0;
    this.waveCatchPressure = 0;
    this.waveFadeAmount = 0;
    this.overtakeWarnCooldown = 0;
    this.fadeWarnCooldown = 0;
    this.sprayCurtainTimer = 0;
    this.touchdownSprayTimer = 0;
    this.chaseSprayTimer = 0;
    this.soupSprayTimer = 0;
    this.lipCrashCooldown = 0;
    this.trickToast = null;
    this.toastTimer = 0;
    this.spawnTimer = 0.4;

    // Seed an inviting opening line of golden shells right down the wave
    for (let i = 0; i < 4; i++) {
      this.spawnEntity('shell', 0.36 + Math.sin(i * 0.7) * 0.08, -22 - i * 8, 0.7);
    }

    this.racerPool.reset(this.totalRacers);
    this.hasManualControl = false;
    this.inputIdleTimer = 0;
    this.lastSteerSide = 0;
    this.prevHasSteerButton = false;
    this.wakeTrail.reset();
    this.applyPendingDpr();
    this.emitHud();
  }

  public startPractice(targetSlot = 0): void {
    this.audio.unlock();
    this.clearEntities();

    this.phase = 'practice';
    this.practiceSlot = Math.max(0, Math.min(7, Math.floor(targetSlot)));
    this.waveSet = 1;
    this.setName = WAVE_SETS[0].name;
    this.speed = WAVE_SETS[0].baseSpeed * this.paceScale;
    this.lives = MAX_LIVES;
    this.runDistance = 0;
    this.gameoverRestartLock = 0;

    this.surferU = 0.34;
    this.surferVelU = 0;
    this.airOffset = 0;
    this.velY = 0;
    this.airborne = false;
    this.lean = 0;
    this.crouch = 0;
    this.boardPitch = 0;
    this.pumpAnim = 0;
    this.wallDragTimer = 0;
    this.spitBoost = 0;
    this.spinAngle = 0;
    this.targetSpin = 0;
    this.flipAngle = 0;
    this.targetFlip = 0;
    this.airTricksCount = 0;
    this.airTrickNames = [];
    this.snapYaw = 0;
    this.snapCooldown = 0;
    this.snapCrouchBoost = 0;
    this.lastStrongDir = 0;
    this.lastStrongDirTimer = 0;
    this.lastTapKey = null;

    this.inBarrel = false;
    this.wasInBarrel = false;
    this.barrelVisualBlend = 0;
    this.barrelCamBlend = 0;
    this.barrelProgress = 0;
    this.invulnTimer = 0;
    this.wipeoutFlashTimer = 0;
    this.cameraShake = 0;
    this.cameraRoll = 0;
    this.fovKick = 0;
    this.swellPhase = 'calm';
    this.swellBoost = 0;
    this.waveSection = 'peeling';
    this.peelZ = 9.0;
    this.peelWidth = 12.5;
    this.sectionEnergy = 1.0;
    this.collapseStrength = 0.65;
    this.lipWrapScale = 0.66;
    this.waveLifeAmp = 1.0;
    this.waveLifeFoam = 1.0;
    this.barrelPhase = 0;
    this.barrelPinch = 0;
    this.barrelClose = 0;
    this.barrelSpit = 0;
    this.barrelCeilingRib = 0.7;
    this.barrelHoldSeconds = 0;
    this.barrelSubPhase = 'none';
    this.barrelCtrl.reset();
    this.inWhitewater = false;
    this.whitewaterAmount = 0;
    this.waveCatchPressure = 0;
    this.waveFadeAmount = 0;
    this.trickToast = null;
    this.toastTimer = 0;
    this.spawnTimer = 1.2;

    // Gentle non-punishing target shells to help visualize carving lines
    for (let i = 0; i < 4; i++) {
      this.spawnEntity('shell', 0.34 + Math.sin(i * 0.9) * 0.14, -24 - i * 9, 0.72);
    }

    this.racerPool.reset(1);
    this.applyPendingDpr();
    this.emitHud();
  }

  public setPracticeSlot(slotIdx: number): void {
    this.practiceSlot = Math.max(0, Math.min(7, Math.floor(slotIdx)));
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      this.keys.clear();
      this.pauseNeedsRender = true;
      this.applyPendingDpr();
      this.audio.updateAmbiance(false, 0, true, 0, 0, 0);
      this.emitHud();
    } else if (this.phase === 'paused') {
      this.phase = 'playing';
      this.pauseNeedsRender = false;
      this.lastTimestamp = performance.now();
      this.emitHud();
    }
  }

  public returnToTitle(): void {
    this.phase = 'title';
    this.clearEntities();
    this.inBarrel = false;
    this.wasInBarrel = false;
    this.barrelVisualBlend = 0;
    this.barrelCamBlend = 0;
    this.barrelProgress = 0;
    this.swellPhase = 'calm';
    this.swellTimer = BIG_SWELL_FIRST_DELAY;
    this.swellBoost = 0;
    this.waveSection = 'peeling';
    this.sectionTimer = 6.0;
    this.peelZ = 8.0;
    this.peelWidth = 11.5;
    this.sectionEnergy = 1.05;
    this.collapseStrength = 0.8;
    this.lipWrapScale = 0.72;
    this.waveLifeAmp = 1.0;
    this.waveLifeFoam = 1.0;
    this.barrelPhase = 0;
    this.barrelPinch = 0;
    this.barrelClose = 0;
    this.barrelSpit = 0;
    this.barrelCeilingRib = 0.7;
    this.barrelHoldSeconds = 0;
    this.barrelSubPhase = 'none';
    this.titleSpitCooldown = 3.5;
    this.barrelCtrl.reset();
    this.inWhitewater = false;
    this.whitewaterAmount = 0;
    this.waveCatchPressure = 0;
    this.waveFadeAmount = 0;
    this.overtakeWarnCooldown = 0;
    this.fadeWarnCooldown = 0;
    this.cameraRoll = 0;
    this.fovKick = 0;
    this.trickToast = null;
    this.racerPool.reset(this.totalRacers);
    this.applyPendingDpr();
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
    if (active && (control === 'left' || control === 'right')) {
      this.lastSteerSide = control === 'left' ? -1 : 1;
    }
  }

  public triggerJump(): void {
    this.audio.unlock();
    if (this.phase !== 'playing' && this.phase !== 'practice') return;
    this.performJump();
  }

  public attachRemoteProvider(provider: RemoteSlotInputProvider | null): void {
    this.remoteProvider = provider;
  }

  public attachRemoteSlots(slots: RemoteSlotInputProvider[]): void {
    this.remoteSlots = slots;
  }

  public setTotalRacers(count: number): void {
    const next = Math.max(1, Math.min(8, Math.round(count)));
    if (next === this.totalRacers) return;
    this.totalRacers = next;
    this.racerPool.reset(next);
    this.emitHud();
  }

  public attachVirtualProvider(provider: VirtualPhoneInputProvider | null): void {
    this.virtualProvider = provider;
  }

  public attachLocalGyroProvider(provider: LocalGyroInputProvider | null): void {
    this.localGyroProvider = provider;
    if (provider) this.localGyroCal = loadCalibration();
  }

  public setLocalGyroEnabled(enabled: boolean): void {
    this.localGyroEnabled = enabled;
  }

  public refreshLocalGyroCalibration(): void {
    this.localGyroCal = loadCalibration();
  }

  public setOnRemoteStart(cb: (() => void) | null): void {
    this.onRemoteStartCb = cb;
  }

  public triggerTrick(type: 'spin' | 'flip'): void {
    if ((this.phase !== 'playing' && this.phase !== 'practice') || !this.airborne) return;
    if (type === 'spin') {
      this.performAirSpin(1);
    } else {
      this.performAirFlip();
    }
  }

  // ---- Input handlers ----

  private handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'KeyP', 'Escape'].includes(code)) {
      e.preventDefault();
    }

    this.audio.unlock();
    const isRepeat = e.repeat || this.keys.has(code);
    this.keys.add(code);

    if (code === 'Escape' || code === 'KeyP') {
      if (!e.repeat && (this.phase === 'playing' || this.phase === 'paused')) {
        this.togglePause();
      } else if (!e.repeat && this.phase === 'practice' && code === 'Escape') {
        this.returnToTitle();
      }
      return;
    }

    if (code === 'KeyC') {
      if (!e.repeat) this.cycleCameraMode();
      return;
    }

    if (code === 'KeyM') {
      if (!e.repeat) this.toggleMute();
      return;
    }

    if (this.debugEnabled && !e.repeat) {
      const dbg = (window as unknown as {
        __coralDebug?: {
          forceSection: (kind: WaveSectionKind) => void;
          triggerSpit: () => void;
        };
      }).__coralDebug;
      if (dbg) {
        if (code === 'Digit7') {
          dbg.forceSection('forming');
          return;
        }
        if (code === 'Digit8') {
          dbg.forceSection('barrel');
          dbg.triggerSpit();
          return;
        }
        if (code === 'Digit9') {
          dbg.forceSection('dissipating');
          return;
        }
      }
    }

    if (this.phase === 'title' && (code === 'Space' || code === 'Enter')) {
      this.startGame();
      return;
    }

    if (
      this.phase === 'gameover' &&
      this.gameoverRestartLock <= 0 &&
      (code === 'Space' || code === 'Enter')
    ) {
      this.startGame();
      return;
    }

    if ((this.phase !== 'playing' && this.phase !== 'practice') || isRepeat) return;

    if (code === 'Space') {
      this.performJump();
    } else if (this.airborne) {
      if (code === 'ArrowLeft' || code === 'KeyA') this.performAirSpin(-1);
      else if (code === 'ArrowRight' || code === 'KeyD') this.performAirSpin(1);
      else if (code === 'ArrowUp' || code === 'KeyW') this.performAirFlip();
      else if (code === 'ArrowDown' || code === 'KeyS') this.performAirFlip();
    } else if (
      code === 'ArrowLeft' ||
      code === 'KeyA' ||
      code === 'ArrowRight' ||
      code === 'KeyD'
    ) {
      const side = code === 'ArrowLeft' || code === 'KeyA' ? 'left' : 'right';
      const dir: -1 | 1 = side === 'left' ? -1 : 1;
      this.lastSteerSide = dir;
      const now = this.elapsedTime;
      const isDoubleTap = this.lastTapKey === side && now - this.lastTapTime <= 0.32;
      this.lastTapKey = side;
      this.lastTapTime = now;
      if (e.shiftKey || isDoubleTap) {
        this.performCutbackSnap(dir);
      }
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private handleWindowBlur = (): void => {
    this.keys.clear();
    this.touchInput.left = false;
    this.touchInput.right = false;
    this.touchInput.crouch = false;
    this.touchInput.pump = false;
    this.lastSteerSide = 0;
  };

  private handleResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.syncMobilePaceScale();
    if (this.phase === 'paused') this.pauseNeedsRender = true;
  };

  private syncMobilePaceScale(): void {
    const isMobile =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches ||
        Math.min(window.innerWidth, window.innerHeight) < 620);
    // Phones feel visually faster due to smaller screens & wider horizontal FoV; scale to match PC feel
    this.paceScale = isMobile ? 0.84 : 1.0;
  }

  // ---- Gameplay Actions ----

  private performJump(): void {
    if (this.airborne) return;
    this.hasManualControl = true;
    this.inputIdleTimer = 0;
    this.airborne = true;
    const wp = this.getWaveParams();
    getWaveBreakProfile(0, wp, this._breakProfile);

    // Inside a roofed barrel tube, execute a realistic low chop-hop skim instead of phasing through the water ceiling!
    const roofedTube =
      this.inBarrel ||
      (this._breakProfile.barrel > 0.56 &&
        this._breakProfile.lipWrap > 0.52 &&
        this.surferU >= 0.22);

    const lipBonus = roofedTube ? 0 : THREE.MathUtils.smoothstep(this.surferU, 0.35, 0.66);
    const surgeHere = getWaveSurgeFactor(0, wp.travelDist, wp.time, wp.swellBoost ?? 0);
    const surgeBoost = surgeHere * 2.3 + this.swellBoost * 1.4;
    this.velY = roofedTube ? 4.8 + surgeHere * 0.9 : 9.2 + lipBonus * 4.4 + surgeBoost;
    this.fovKick = Math.max(
      this.fovKick,
      roofedTube ? 1.8 : 3.0 + lipBonus * 2.8 + surgeHere * 2.0
    );
    this.boardPitch = Math.max(this.boardPitch, roofedTube ? 0.08 : 0.14);
    this.airTricksCount = 0;
    this.airTrickNames = [];
    this.targetSpin = 0;
    this.spinAngle = 0;
    this.targetFlip = 0;
    this.flipAngle = 0;
    this.audio.playJump();

    const isCloseoutEscape =
      !roofedTube &&
      this.waveSection === 'closeout' &&
      this._breakProfile.pitch > 0.4 &&
      lipBonus > 0.3;
    const isSurgeLip =
      !roofedTube &&
      !isCloseoutEscape &&
      lipBonus > 0.48 &&
      (surgeHere > 0.42 || this.swellBoost > 0.45);
    if (isCloseoutEscape) {
      this.addScore(220);
      this.showToast('클로즈아웃 탈출 에어!', 220 * this.combo);
      this.velY += 1.8;
      this.fovKick = Math.max(this.fovKick, 6.2);
      this.cameraShake = Math.max(this.cameraShake, 0.22);
    } else if (isSurgeLip) {
      this.addScore(150);
      this.showToast('서지 립 부스트!', 150 * this.combo);
      this.cameraShake = Math.max(this.cameraShake, 0.16);
    }

    // Launch spray burst
    sampleWavePoint(this.surferU, 0, wp, this._wavePos);
    const bigLaunch = isSurgeLip || isCloseoutEscape;
    this.particles.burst({
      pos: this._wavePos,
      count: roofedTube ? 7 : bigLaunch ? 18 : 11,
      speed: roofedTube ? 5.4 : bigLaunch ? 8.8 : 7.0,
      spread: bigLaunch ? 1.35 : 1.05,
      upward: roofedTube ? 0.55 : bigLaunch ? 1.08 : 0.9,
      life: bigLaunch ? 0.72 : 0.55,
      size: bigLaunch ? 0.68 : 0.54,
      color: bigLaunch ? 0xd9ffff : 0xf4ffff,
      kind: 'foam',
    });
    this.particles.burst({
      pos: this._wavePos,
      count: roofedTube ? 6 : bigLaunch ? 14 : 9,
      speed: roofedTube ? 6.2 : bigLaunch ? 9.8 : 8.2,
      spread: 1.25,
      upward: roofedTube ? 0.72 : 1.22,
      life: 0.65,
      size: 0.34,
      color: 0xe6ffff,
      kind: 'drop',
    });
  }

  private performAirSpin(dir: 1 | -1): void {
    if (this.inBarrel || this.airOffset < 0.75) return;
    if (Math.abs(this.targetSpin - this.spinAngle) > Math.PI * 1.4) return;
    this.targetSpin += dir * Math.PI * 2;
    this.airTricksCount += 1;
    this.airTrickNames.push(this.airTricksCount >= 2 ? '720 스핀!' : '360 스핀!');
    this.audio.playTrick();
  }

  private performAirFlip(): void {
    if (this.inBarrel || this.airOffset < 0.85) return;
    this.targetFlip += Math.PI * 2;
    this.airTricksCount += 1;
    this.airTrickNames.push('백플립 에어!');
    this.audio.playTrick();
  }

  public triggerCutbackSnap(dir: -1 | 1): void {
    this.audio.unlock();
    if (this.phase !== 'playing' && this.phase !== 'practice') return;
    this.performCutbackSnap(dir);
  }

  private performCutbackSnap(dir: -1 | 1): void {
    if (this.airborne || this.snapCooldown > 0) return;
    const isPlaying = this.phase === 'playing';
    const activeSet = WAVE_SETS[Math.min(this.waveSet - 1, WAVE_SETS.length - 1)];

    const isTopTurnSnap = dir === -1 && this.surferU >= 0.42;
    const isBottomTurnSnap = dir === 1 && this.surferU <= 0.34;

    if (isTopTurnSnap) {
      // Top of wave (+u) -> whip down (-u) with sharp tail-slide kick
      this.surferVelU = -1.68;
      this.snapYaw = 0.56;
      this.lean = Math.min(this.lean, -0.95);
      this.snapCrouchBoost = 0.42;
      this.speed = Math.min(this.speed + 3.0, activeSet.baseSpeed + 19);
      this.audio.playCutbackSnap(false);
      let gained = 0;
      let label = '탑턴 스냅!';
      if (isPlaying) {
        const freshScale = this.getFreshSnapScale('top_turn');
        const flowBonus = this.registerFlowMove('top_turn');
        if (freshScale >= 0.6) this.bumpCombo(1);
        gained = this.addScore(Math.round(160 * freshScale) + flowBonus);
        if (freshScale < 1.0) label = '탑턴 스냅 (반복)';
        else if (flowBonus > 0) label = '탑턴 스냅 · 플로우!';
      }
      this.showToast(label, gained);
    } else if (isBottomTurnSnap) {
      // Bottom trough (-u) -> compress knees & explode back up (+u) the wave face!
      this.surferVelU = 1.72;
      this.snapYaw = -0.56;
      this.lean = Math.max(this.lean, 0.98);
      this.snapCrouchBoost = 0.72;
      this.speed = Math.min(this.speed + 3.8, activeSet.baseSpeed + 19);
      this.audio.playCutbackSnap(true);
      let gained = 0;
      let label = '바텀턴 리엔트리!';
      if (isPlaying) {
        const freshScale = this.getFreshSnapScale('bottom_turn');
        const flowBonus = this.registerFlowMove('bottom_turn');
        if (freshScale >= 0.6) this.bumpCombo(1);
        gained = this.addScore(Math.round(160 * freshScale) + flowBonus);
        if (freshScale < 1.0) label = '바텀턴 리엔트리 (반복)';
        else if (flowBonus > 0) label = '바텀턴 · 플로우!';
      }
      this.showToast(label, gained);
    } else {
      // Sharp mid-wave cutback reversal
      this.surferVelU = dir * 1.48;
      this.snapYaw = -dir * 0.46;
      this.lean = dir > 0 ? Math.max(this.lean, 0.88) : Math.min(this.lean, -0.88);
      this.snapCrouchBoost = 0.35;
      this.speed = Math.min(this.speed + 2.4, activeSet.baseSpeed + 19);
      this.audio.playCutbackSnap(dir > 0);
      let gained = 0;
      let label = '컷백 스냅!';
      if (isPlaying) {
        const freshScale = this.getFreshSnapScale('cutback');
        const flowBonus = this.registerFlowMove('cutback');
        if (freshScale >= 0.6) this.bumpCombo(1);
        gained = this.addScore(Math.round(120 * freshScale) + flowBonus);
        if (freshScale < 1.0) label = '컷백 스냅 (반복)';
        else if (flowBonus > 0) label = '컷백 스냅 · 플로우!';
      }
      this.showToast(label, gained);
    }

    this.hasManualControl = true;
    this.inputIdleTimer = 0;
    this.snapCooldown = 0.65;
    this.fovKick = Math.max(this.fovKick, 3.8);
    this.cameraShake = Math.max(this.cameraShake, 0.24);
    this.dropletTimer = Math.max(this.dropletTimer, 0.48);
    this.waveCatchPressure = Math.max(0, this.waveCatchPressure - 0.24);
    this.waveFadeAmount = Math.max(0, this.waveFadeAmount - 0.28);

    const wp = this.getWaveParams();
    // Emit boosted directional rooster-tail arc along the carving rail (mid -> tail) outward & trailing back
    const arcOffsetsZ = [-0.1, 0.6, 1.3];
    const arcOffsetsU = [dir * 0.015, dir * 0.025, dir * 0.012];
    const outVelX = dir * 5.2;
    for (let i = 0; i < 3; i++) {
      const sampleU = THREE.MathUtils.clamp(this.surferU + arcOffsetsU[i], SURFER_U_MIN, SURFER_U_MAX);
      sampleWavePoint(sampleU, arcOffsetsZ[i], wp, this._snapSprayPos);
      this._snapSprayPos.y += 0.14 + i * 0.05;
      this.particles.burst({
        pos: this._snapSprayPos,
        count: i === 1 ? 8 : 6,
        speed: 6.2 + i * 0.9,
        spread: 0.95,
        upward: isBottomTurnSnap ? 0.72 : 0.56,
        life: 0.58 + i * 0.06,
        size: 0.62 + (i === 1 ? 0.14 : 0),
        color: 0xf4ffff,
        kind: 'foam',
        velX: outVelX * (0.9 + i * 0.12),
        velZ: 3.6 + i * 0.75,
      });
      this.particles.burst({
        pos: this._snapSprayPos,
        count: i === 1 ? 8 : 5,
        speed: 7.8 + i * 1.1,
        spread: 0.88,
        upward: isBottomTurnSnap ? 0.86 : 0.72,
        life: 0.62,
        size: 0.34,
        color: 0xdffeff,
        kind: 'drop',
        velX: outVelX * 1.24,
        velZ: 4.2 + i * 0.7,
      });
    }
    sampleWavePoint(THREE.MathUtils.clamp(this.surferU + dir * 0.02, SURFER_U_MIN, SURFER_U_MAX), 0.9, wp, this._snapSprayPos);
    this._snapSprayPos.y += 0.24;
    this.particles.burst({
      pos: this._snapSprayPos,
      count: 9,
      speed: 5.2,
      spread: 1.12,
      upward: 0.48,
      life: 0.68,
      size: 0.86,
      color: 0xeaffff,
      kind: 'mist',
      velX: outVelX * 0.75,
      velZ: 3.2,
    });
  }

  private showToast(label: string, points: number): void {
    this.trickToast = { id: this.toastId++, label, points };
    this.toastTimer = 1.65;
  }

  private isPlayerScoringActive(): boolean {
    return (
      this.phase === 'playing' &&
      this.hasManualControl &&
      (this.inputIdleTimer < 1.8 || this.airborne)
    );
  }

  private addScore(basePoints: number): number {
    if (!this.isPlayerScoringActive()) return 0;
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
    return pts;
  }

  private bumpCombo(amount = 1): void {
    this.combo = Math.min(8, this.combo + amount);
    this.comboTimer = 4.6;
  }

  private registerFlowMove(
    move: 'top_turn' | 'bottom_turn' | 'cutback' | 'air' | 'barrel'
  ): number {
    let bonus = 0;
    if (this.flowWindowTimer > 0 && this.lastFlowMove !== 'none' && this.lastFlowMove !== move) {
      this.flowChainCount = Math.min(5, this.flowChainCount + 1);
      bonus = 200;
    } else {
      this.flowChainCount = 0;
    }
    this.lastFlowMove = move;
    this.flowWindowTimer = 6.5;
    return bonus;
  }

  private getFreshSnapScale(move: 'top_turn' | 'bottom_turn' | 'cutback'): number {
    if (this.lastSnapMove === move) {
      this.snapRepeatCount += 1;
    } else {
      this.lastSnapMove = move;
      this.snapRepeatCount = 0;
    }
    return this.snapRepeatCount === 0 ? 1.0 : this.snapRepeatCount === 1 ? 0.6 : 0.3;
  }

  private resetSnapFreshness(): void {
    this.lastSnapMove = 'none';
    this.snapRepeatCount = 0;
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
    const activeTube =
      this.waveSection === 'barrel' || this.barrelClose > 0.35 || aheadBarrel > 0.5;
    const heavyCloseout = this.waveSection === 'closeout';
    const roll = Math.random();

    if (activeTube && roll < 0.62) {
      // Rewarding BARREL LINE: shells curving deep inside the emerald pocket + Sun Ring!
      const pocketU = 0.36 + Math.random() * 0.14;
      this.spawnEntity('shell', pocketU, spawnZ, 0.72);
      this.spawnEntity('shell', pocketU + 0.02, spawnZ - 6, 0.72);
      this.spawnEntity('ring', pocketU, spawnZ - 12, 0.95);
    } else if (!this.inBarrel && roll < 0.36) {
      // Aerial LIP LINE: Sun Ring hovering above the wave crest!
      this.spawnEntity('ring', 0.56, spawnZ, 3.2);
      this.spawnEntity('shell', 0.5, spawnZ + 5, 0.85);
    } else if (roll < 0.72) {
      // Carve obstacle + safe reward line (keep hazards clear of enclosed tube corridor & thick closeout soup!)
      let hazU = 0.2 + Math.random() * 0.38;
      if (activeTube && hazU > 0.24 && hazU < 0.60) {
        hazU = Math.random() < 0.65 ? 0.14 + Math.random() * 0.07 : 0.61 + Math.random() * 0.05;
      } else if (heavyCloseout && hazU > 0.26) {
        hazU = 0.14 + Math.random() * 0.09;
      }
      const hazKind: SpawnEntityKind =
        this.waveSet >= 2 && Math.random() < 0.36 && !activeTube
          ? 'fin'
          : Math.random() < 0.5
          ? 'buoy'
          : 'rock';
      this.spawnEntity(hazKind, hazU, spawnZ, 0);

      // Put a tempting shell arc in the opposite lane (or clean barrel corridor)
      const safeU = activeTube
        ? 0.38 + Math.random() * 0.12
        : hazU > 0.38
        ? 0.2 + Math.random() * 0.1
        : 0.48 + Math.random() * 0.1;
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
    const dt = Math.min(Math.max(rawDt, 0), 0.05);

    if (this.phase === 'paused') {
      const pausedController =
        this.remoteProvider && this.remoteProvider.isActive()
          ? this.remoteProvider
          : this.virtualProvider && this.virtualProvider.isActive()
          ? this.virtualProvider
          : null;
      if (pausedController && pausedController.sample().actionTriggered) {
        this.togglePause();
        return;
      }
      if (this.pauseNeedsRender) {
        this.pauseNeedsRender = false;
        this.renderer.render(this.scene, this.camera);
      }
      return;
    }

    // Zero-hitch adaptive quality controller (mid-play changes uniforms/counts only; DPR is deferred)
    if (this.quality.recordFrame(rawDt, this.phase === 'playing')) {
      this.applyQualityKnobs();
      if (this.phase === 'title') {
        this.applyPendingDpr();
      }
    }

    this.elapsedTime += dt;
    this.updateSimulation(dt);
    this.renderer.render(this.scene, this.camera);

    if (this.debugEnabled && this.debugEl) {
      this.debugTimer += dt;
      if (this.debugTimer >= 0.2) {
        this.debugTimer = 0;
        this.quality.getStats(this._qualityStats);
        const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        const heapTxt = mem ? `${(mem.usedJSHeapSize / 1048576).toFixed(1)}MB` : 'n/a';
        this.debugEl.textContent =
          `FPS ${this._qualityStats.fpsEma.toFixed(0)} (1%low ${this._qualityStats.fps1Low.toFixed(0)}) ${this._qualityStats.frameMs.toFixed(1)}ms | T${this._qualityStats.tier} DPR ${this.currentDpr.toFixed(2)}\n` +
          `calls ${this.renderer.info.render.calls} tris ${this.renderer.info.render.triangles} heap ${heapTxt}\n` +
          `sec ${this.waveSection} amp ${this.waveLifeAmp.toFixed(2)} foam ${this.waveLifeFoam.toFixed(2)} | brl ${this.barrelSubPhase} pinch ${this.barrelPinch.toFixed(2)} ${this.barrelHoldSeconds.toFixed(1)}s`;
      }
    }

    // Emit HUD snapshots at ~20Hz to keep React ultra smooth
    this.hudEmitTimer += dt;
    if (this.hudEmitTimer >= 0.05) {
      this.hudEmitTimer = 0;
      this.emitHud();
    }
  };

  private updateSimulation(dt: number): void {
    const isPlaying = this.phase === 'playing';
    const isPractice = this.phase === 'practice';
    const isRiding = isPlaying || isPractice;
    const isTitle = this.phase === 'title';

    // 1. Wave Set progression, Big Swell events & dynamic time-of-day theme selection
    if (isPlaying) {
      for (let i = WAVE_SETS.length - 1; i >= 0; i--) {
        if (this.runDistance >= WAVE_SETS[i].minDistance) {
          if (this.waveSet !== WAVE_SETS[i].set) {
            this.waveSet = WAVE_SETS[i].set;
            this.setName = WAVE_SETS[i].name;
            const gained = this.addScore(250);
            this.showToast(`SET ${this.waveSet} · ${this.setName}`, gained);
            this.audio.playSetUp();
            this.applyPendingDpr();
          }
          break;
        }
      }

      // Periodic Big Swell cycle for dramatic rhythm changes
      this.swellTimer -= dt;
      if (this.swellPhase === 'calm') {
        this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 0, Math.min(1, dt * 1.4));
        if (this.swellTimer <= 0) {
          this.swellPhase = 'incoming';
          this.swellTimer = BIG_SWELL_WARN_DURATION;
          this.showToast('BIG SWELL 접근 중!', 0);
          this.audio.playSwellWarning();
        }
      } else if (this.swellPhase === 'incoming') {
        this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 0.36, Math.min(1, dt * 0.95));
        if (this.swellTimer <= 0) {
          this.swellPhase = 'active';
          this.swellTimer = BIG_SWELL_ACTIVE_DURATION;
          const gained = this.addScore(200);
          this.showToast('BIG SWELL 피크!', gained);
          this.cameraShake = Math.max(this.cameraShake, 0.24);
          this.fovKick = Math.max(this.fovKick, 3.6);
        }
      } else if (this.swellPhase === 'active') {
        this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 1.0, Math.min(1, dt * 1.15));
        if (this.swellTimer <= 0) {
          this.swellPhase = 'receding';
          this.swellTimer = BIG_SWELL_RECEDE_DURATION;
        }
      } else {
        this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 0, Math.min(1, dt * 0.75));
        if (this.swellTimer <= 0) {
          this.swellPhase = 'calm';
          this.swellTimer =
            BIG_SWELL_INTERVAL_MIN +
            Math.random() * (BIG_SWELL_INTERVAL_MAX - BIG_SWELL_INTERVAL_MIN);
        }
      }
    } else if (isPractice) {
      // Calm, consistent emerald pocket for focused sensor calibration
      this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 0.04, Math.min(1, dt * 1.2));
      this.peelZ = THREE.MathUtils.lerp(this.peelZ, 9.5 + Math.sin(this.elapsedTime * 0.4) * 2.2, Math.min(1, dt * 1.2));
      this.peelWidth = THREE.MathUtils.lerp(this.peelWidth, 12.8, Math.min(1, dt * 1.2));
      this.sectionEnergy = THREE.MathUtils.lerp(this.sectionEnergy, 1.0, Math.min(1, dt * 1.2));
      this.collapseStrength = THREE.MathUtils.lerp(this.collapseStrength, 0.62, Math.min(1, dt * 1.2));
      this.lipWrapScale = THREE.MathUtils.lerp(this.lipWrapScale, 0.66, Math.min(1, dt * 1.2));
      this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, 1.0, 2.5, dt);
      this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, 1.0, 2.5, dt);
      this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.25, 2.0, dt);
      this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.0, 2.5, dt);
      this.barrelClose = THREE.MathUtils.damp(this.barrelClose, 0.0, 2.5, dt);
      this.barrelSpit = Math.max(0, this.barrelSpit - dt * 1.6);
      this.barrelSubPhase = 'none';
      this.barrelHoldSeconds = 0;
      this.waveSection = 'peeling';
      this.waveCatchPressure = 0;
      this.waveFadeAmount = 0;
      this.inWhitewater = false;
      this.whitewaterAmount = 0;
    } else if (isTitle) {
      // Sweeping 22s showcase cycle: swell birth -> jacking -> hollow barrel (+full wrap +spit) -> closeout -> lacy dissipation
      this.swellBoost = 0.08 + Math.sin(this.elapsedTime * 0.22) * 0.08;
      const c = this.elapsedTime % 22.0;
      this.barrelSpit = Math.max(0, this.barrelSpit - dt * 1.4);
      const titleCloseTarget =
        c < 8.5 ? 0 : c < 10.5 ? 0.55 : c < 13.8 ? 0.92 : c < 16.5 ? 0.25 : 0;
      this.barrelClose = THREE.MathUtils.damp(this.barrelClose, titleCloseTarget, 2.2, dt);

      if (c < 4.5) {
        const t = c / 4.5;
        this.waveSection = 'forming';
        this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, THREE.MathUtils.lerp(0.14, 1.0, THREE.MathUtils.smoothstep(t, 0, 1)), 3.2, dt);
        this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, THREE.MathUtils.lerp(0.12, 0.65, t), 2.8, dt);
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, 18.0, Math.min(1, dt * 1.5));
        this.peelWidth = 13.4;
        this.sectionEnergy = THREE.MathUtils.lerp(0.85, 1.12, t);
        this.collapseStrength = 0.25;
        this.lipWrapScale = THREE.MathUtils.lerp(0.2, 0.48, t);
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.08, 2.5, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.0, 2.5, dt);
        this.barrelSubPhase = 'none';
      } else if (c < 8.0) {
        const t = (c - 4.5) / 3.5;
        this.waveSection = 'jacking';
        this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, 1.0, 3.0, dt);
        this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, THREE.MathUtils.lerp(0.65, 0.92, t), 2.8, dt);
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, THREE.MathUtils.lerp(16.0, 6.0, t), Math.min(1, dt * 1.8));
        this.peelWidth = 13.2;
        this.sectionEnergy = 1.22;
        this.collapseStrength = THREE.MathUtils.lerp(0.32, 0.62, t);
        this.lipWrapScale = THREE.MathUtils.lerp(0.48, 0.95, t);
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, THREE.MathUtils.lerp(0.2, 0.72, t), 3.0, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.06, 2.5, dt);
        this.barrelSubPhase = 'forming';
      } else if (c < 14.0) {
        const t = (c - 8.0) / 6.0;
        this.waveSection = 'barrel';
        this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, 1.0, 3.0, dt);
        this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, 1.0, 3.0, dt);
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, 3.2 + Math.sin(this.elapsedTime * 1.05) * 2.4, Math.min(1, dt * 1.8));
        this.peelWidth = 12.6 + Math.cos(this.elapsedTime * 0.7) * 1.4;
        this.sectionEnergy = 1.26;
        this.collapseStrength = 0.80;
        this.lipWrapScale = 1.12 + Math.sin(this.elapsedTime * 0.9) * 0.08;
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.95, 3.0, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.14 + Math.pow(Math.max(0, Math.sin(t * Math.PI)), 2) * 0.34, 2.5, dt);
        this.barrelCeilingRib = 0.88;
        this.barrelSubPhase = t > 0.72 ? 'pinching' : 'open';
        this.titleSpitCooldown -= dt;
        if (this.titleSpitCooldown <= 0) {
          this.titleSpitCooldown = 3.8;
          this.barrelSpit = 1.0;
          this.emitBarrelSpit(this.getWaveParams());
        }
      } else if (c < 17.0) {
        const t = (c - 14.0) / 3.0;
        this.waveSection = 'closeout';
        this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, THREE.MathUtils.lerp(1.0, 0.72, t), 2.5, dt);
        this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, 0.96, 2.5, dt);
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, -10.0, Math.min(1, dt * 1.4));
        this.peelWidth = 10.6;
        this.sectionEnergy = 1.12;
        this.collapseStrength = 0.96;
        this.lipWrapScale = THREE.MathUtils.lerp(1.0, 0.45, t);
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, THREE.MathUtils.lerp(0.65, 0.1, t), 2.5, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, THREE.MathUtils.lerp(0.75, 0.18, t), 2.5, dt);
        this.barrelSubPhase = 'collapsing';
      } else {
        const t = (c - 17.0) / 5.0;
        this.waveSection = 'dissipating';
        this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, THREE.MathUtils.lerp(0.72, 0.08, t), 2.2, dt);
        this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, THREE.MathUtils.lerp(0.92, 0.06, t), 2.0, dt);
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, 12.0, Math.min(1, dt * 0.9));
        this.peelWidth = 13.0;
        this.sectionEnergy = 0.78;
        this.collapseStrength = 0.35;
        this.lipWrapScale = 0.12;
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.0, 3.0, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.0, 3.0, dt);
        this.barrelSubPhase = 'none';
      }
    } else {
      this.swellBoost = THREE.MathUtils.lerp(this.swellBoost, 0, Math.min(1, dt * 0.8));
      this.peelZ = THREE.MathUtils.lerp(this.peelZ, 12.0, Math.min(1, dt * 0.5));
      this.collapseStrength = THREE.MathUtils.lerp(this.collapseStrength, 0.5, Math.min(1, dt * 0.6));
      this.lipWrapScale = THREE.MathUtils.lerp(this.lipWrapScale, 0.52, Math.min(1, dt * 0.5));
      this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, 0.7, 1.2, dt);
      this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, 0.55, 1.2, dt);
      this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.0, 2.0, dt);
      this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.0, 2.0, dt);
      this.barrelClose = THREE.MathUtils.damp(this.barrelClose, 0.0, 2.0, dt);
      this.barrelSpit = Math.max(0, this.barrelSpit - dt * 1.6);
      this.barrelSubPhase = 'none';
    }

    // Live playing wave section state machine (birth -> peel -> randomized barrel -> closeout -> lacy dissipation)
    if (isPlaying) {
      const pumpHeldEarly =
        this.keys.has('ArrowUp') || this.keys.has('KeyW') || this.touchInput.pump;
      const crouchHeldEarly =
        this.keys.has('ArrowDown') ||
        this.keys.has('KeyS') ||
        this.touchInput.crouch ||
        this.crouch > 0.45;
      const activeSetForBarrel = WAVE_SETS[Math.min(this.waveSet - 1, WAVE_SETS.length - 1)];

      let targetPeelZ = 6.5 + Math.sin(this.elapsedTime * 0.85) * 3.2;
      let targetWidth = 12.2;
      let targetEnergy = 1.08;
      let targetCollapse = 0.72;
      let targetLipWrap = 0.66;
      let targetLifeAmp = 1.0;
      let targetLifeFoam = 1.0;
      let peelLerp = 1.25;

      if (this.waveSection === 'barrel') {
        if (!this.barrelCtrl.isActive()) {
          this.barrelCtrl.start(this.waveSet, this.swellBoost, this.peelZ);
        }
        const bOut = this.barrelCtrl.step(
          {
            dt,
            elapsedTime: this.elapsedTime,
            inBarrel: this.inBarrel,
            surferSpeed: this.speed,
            baseSpeed: activeSetForBarrel.baseSpeed,
            crouching: crouchHeldEarly,
            waveSet: this.waveSet,
            swellBoost: this.swellBoost,
          },
          this._barrelOut
        );

        targetPeelZ = bOut.targetPeelZ;
        targetWidth = bOut.targetPeelWidth;
        targetEnergy = bOut.targetEnergy;
        targetCollapse = bOut.targetCollapse;
        targetLipWrap = bOut.targetLipWrap;
        peelLerp = bOut.peelLerp;
        if (peelLerp === 0) {
          this.peelZ = bOut.targetPeelZ;
        }
        this.barrelPhase = bOut.barrelPhase;
        this.barrelPinch = bOut.barrelPinch;
        this.barrelClose = bOut.barrelClose;
        this.barrelSpit = bOut.barrelSpit;
        this.barrelCeilingRib = bOut.barrelCeilingRib;
        this.barrelHoldSeconds = bOut.holdSeconds;
        this.barrelSubPhase = bOut.subPhase;

        if (bOut.spitTriggered) {
          this.emitBarrelSpit(this.getWaveParams());
          this.audio.playBarrelSpit(0.75 + this.swellBoost * 0.25);
          this.cameraShake = Math.max(this.cameraShake, this.inBarrel ? 0.26 : 0.14);
          this.dropletTimer = Math.max(this.dropletTimer, this.inBarrel ? 0.85 : 0.55);
          if (this.inBarrel) {
            // Pneumatic barrel spit blowout shoots the tucked surfer forward toward the exit mouth!
            this.spitBoost = 5.2;
            this.speed = Math.min(this.speed + 3.4, activeSetForBarrel.baseSpeed + 20);
            this.fovKick = Math.max(this.fovKick, 3.8);
            this.boardPitch = Math.max(this.boardPitch, 0.085);
            this.waveCatchPressure = Math.max(0, this.waveCatchPressure - 0.35);
          }
        }
        if (bOut.reopenTriggered && this.inBarrel) {
          const bonus = this.addScore(150);
          this.showToast('더블업 배럴!!', bonus);
          this.fovKick = Math.max(this.fovKick, 2.2);
        }
        if (bOut.completed) {
          const cleanSpitEscape =
            bOut.nextSectionHint === 'closeout' &&
            this.inBarrel &&
            this.peelZ > -3.2 &&
            this.isPlayerScoringActive();
          if (cleanSpitEscape) {
            const bonus = this.addScore(240);
            this.showToast('배럴 스핏 탈출!!', bonus);
            this.fovKick = Math.max(this.fovKick, 3.6);
            this.spitBoost = Math.max(this.spitBoost, 4.2);
          }
          this.waveSection = bOut.nextSectionHint;
          this.barrelSubPhase = 'none';
          if (this.waveSection === 'closeout') {
            this.sectionTimer = 2.4 + Math.random() * 0.9;
            this.audio.playLipCrash(0.9);
            this.cameraShake = Math.max(this.cameraShake, 0.18);
          } else if (this.waveSection === 'shoulder') {
            this.sectionTimer = 2.8 + Math.random() * 1.2;
          } else {
            this.sectionTimer = 3.0 + Math.random() * 1.4;
          }
        }
      } else {
        // Decay residual barrel signals cleanly outside the barrel section
        this.barrelPhase = THREE.MathUtils.damp(this.barrelPhase, 0.0, 2.2, dt);
        this.barrelPinch = THREE.MathUtils.damp(this.barrelPinch, 0.0, 2.6, dt);
        this.barrelClose = THREE.MathUtils.damp(this.barrelClose, 0.0, 3.2, dt);
        this.barrelSpit = Math.max(0, this.barrelSpit - dt * 1.65);
        this.barrelCeilingRib = THREE.MathUtils.damp(this.barrelCeilingRib, 0.65, 1.5, dt);
        this.barrelSubPhase = 'none';
        if (!this.inBarrel) {
          this.barrelHoldSeconds = 0;
        }

        // Pumping rewards: wave reforms slightly sooner
        const timerDrain =
          this.waveSection === 'dissipating' && (pumpHeldEarly || this.speed > activeSetForBarrel.baseSpeed + 2.5)
            ? dt * 1.18
            : dt;
        this.sectionTimer -= timerDrain;

        if (this.sectionTimer <= 0) {
          const next = pickNextWaveSection(this.waveSection);
          this.waveSection = next;

          if (next === 'forming') {
            this.sectionTimer = Math.max(1.9, 2.3 + Math.random() * 0.8 - (pumpHeldEarly ? 0.5 : 0));
          } else if (next === 'shoulder') {
            this.sectionTimer = 2.8 + Math.random() * 1.2;
          } else if (next === 'jacking') {
            this.sectionTimer = 2.4 + Math.random() * 1.1;
          } else if (next === 'barrel') {
            this.barrelCtrl.start(this.waveSet, this.swellBoost, this.peelZ);
            this.barrelSubPhase = this.barrelCtrl.getSubPhase();
            this.sectionTimer = 24.0; // Managed dynamically by BarrelController
          } else if (next === 'closeout') {
            this.sectionTimer = 2.4 + Math.random() * 0.9;
            this.audio.playLipCrash(0.9);
            this.cameraShake = Math.max(this.cameraShake, 0.18);
          } else if (next === 'dissipating') {
            this.sectionTimer = 2.2 + Math.random() * 0.8;
          } else {
            this.sectionTimer = 3.0 + Math.random() * 1.4;
          }
        }

        if (this.waveSection === 'forming') {
          targetPeelZ = 20.0 + Math.sin(this.elapsedTime * 0.5) * 2.5;
          targetWidth = 13.8;
          targetEnergy = 0.92;
          targetCollapse = 0.22;
          targetLipWrap = 0.25;
          targetLifeAmp = 1.0;
          targetLifeFoam = 0.55;
          peelLerp = 0.9;
        } else if (this.waveSection === 'shoulder') {
          targetPeelZ = 21.0 + Math.sin(this.elapsedTime * 0.55) * 3.0;
          targetWidth = 13.5;
          targetEnergy = 0.78;
          targetCollapse = 0.42;
          targetLipWrap = 0.14;
          targetLifeAmp = 1.0;
          targetLifeFoam = 0.92;
          peelLerp = 0.85;
        } else if (this.waveSection === 'jacking') {
          // Wall lifts & cups up ahead of the surfer (barrel start, open left side!)
          targetPeelZ = 16.5 + Math.sin(this.elapsedTime * 0.8) * 2.5;
          targetWidth = 14.0;
          targetEnergy = 1.24;
          targetCollapse = 0.30;
          targetLipWrap = 0.54;
          targetLifeAmp = 1.0;
          targetLifeFoam = 0.96;
          peelLerp = 1.1;
        } else if (this.waveSection === 'closeout') {
          // Smooth barrel collapse end sweeping forward across the surfer (resisted when pumping fast!)
          const escapeAdv = THREE.MathUtils.clamp(
            (this.speed - activeSetForBarrel.baseSpeed) / Math.max(4.0, activeSetForBarrel.baseSpeed * 0.35),
            -0.35,
            0.55
          );
          this.peelZ = Math.max(-14.0, this.peelZ - dt * 5.2 * (1 - escapeAdv * 0.48));
          targetPeelZ = this.peelZ;
          targetWidth = 10.2;
          targetEnergy = 1.18;
          targetCollapse = 1.0;
          targetLipWrap = 0.9;
          targetLifeAmp = 0.92;
          targetLifeFoam = 1.0;
          peelLerp = 0;
        } else if (this.waveSection === 'dissipating') {
          // Keep 32% inner-reef reform height during play so surfing stays fun while foam lacy-erodes
          targetPeelZ = 15.0;
          targetWidth = 13.2;
          targetEnergy = 0.76;
          targetCollapse = 0.25;
          targetLipWrap = 0.05;
          targetLifeAmp = 0.32;
          targetLifeFoam = 0.10;
          peelLerp = 0.85;
        }
      }

      if (peelLerp > 0) {
        this.peelZ = THREE.MathUtils.lerp(this.peelZ, targetPeelZ, Math.min(1, dt * peelLerp));
      }
      this.peelWidth = THREE.MathUtils.lerp(this.peelWidth, targetWidth, Math.min(1, dt * 1.5));
      this.sectionEnergy = THREE.MathUtils.lerp(
        this.sectionEnergy,
        targetEnergy + this.swellBoost * 0.14,
        Math.min(1, dt * 1.4)
      );
      this.collapseStrength = THREE.MathUtils.lerp(
        this.collapseStrength,
        targetCollapse,
        Math.min(1, dt * 1.5)
      );
      this.lipWrapScale = THREE.MathUtils.lerp(
        this.lipWrapScale,
        targetLipWrap,
        Math.min(1, dt * 1.15)
      );
      this.waveLifeAmp = THREE.MathUtils.damp(this.waveLifeAmp, targetLifeAmp, 1.35, dt);
      this.waveLifeFoam = THREE.MathUtils.damp(this.waveLifeFoam, targetLifeFoam, 1.15, dt);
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

    // 2. Controls & Surfer cross-wave movement (keyboard + touch + phone gyro remote / local mobile gyro)
    const left = this.keys.has('ArrowLeft') || this.keys.has('KeyA') || this.touchInput.left;
    const right = this.keys.has('ArrowRight') || this.keys.has('KeyD') || this.touchInput.right;
    const keyPump = this.keys.has('ArrowUp') || this.keys.has('KeyW') || this.touchInput.pump;
    const keyCrouchOrStall =
      this.keys.has('ArrowDown') || this.keys.has('KeyS') || this.touchInput.crouch;
    const hasSteerButton = left || right;
    const hasPitchButton = keyPump || keyCrouchOrStall;

    let remoteRoll = 0;
    let remotePitch = 0;
    let remoteCrouch = false;
    let remotePumpHeld = false;

    const practiceRemote =
      isPractice && this.remoteSlots[this.practiceSlot] && this.remoteSlots[this.practiceSlot].isActive()
        ? this.remoteSlots[this.practiceSlot]
        : null;
    const activeController =
      practiceRemote
        ? practiceRemote
        : this.remoteProvider && this.remoteProvider.isActive()
        ? this.remoteProvider
        : this.virtualProvider && this.virtualProvider.isActive()
        ? this.virtualProvider
        : null;

    let rIn: ControllerInput | null = null;
    if (activeController) {
      rIn = activeController.sample();
    } else if (
      isRiding &&
      this.localGyroEnabled &&
      this.localGyroProvider &&
      this.localGyroProvider.hasGyroSignal()
    ) {
      rIn = this.localGyroProvider.sample(this.lastTimestamp / 1000, this.localGyroCal);
    }

    if (rIn) {
      if (isRiding) {
        remoteRoll = THREE.MathUtils.clamp(rIn.rollNormalized, -1, 1);
        remotePitch = THREE.MathUtils.clamp(rIn.pitchNormalized, -1, 1);
        remoteCrouch = rIn.crouchHeld;
        remotePumpHeld = rIn.pumpHeld;

        // One-shot jump / mid-air flip tap
        if (rIn.actionTriggered) {
          this.audio.unlock();
          if (!this.airborne) this.performJump();
          else this.performAirFlip();
        }

        // Sharp mid-air roll triggers 360/720 spin (buttons take priority when held)
        if (
          this.airborne &&
          !hasSteerButton &&
          this.remoteSpinCooldown <= 0 &&
          Math.abs(remoteRoll) > 0.72
        ) {
          this.performAirSpin(remoteRoll > 0 ? 1 : -1);
          this.remoteSpinCooldown = 0.55;
        }

        // One-shot yaw rhythm pulse boosts speed & fights wave overtake/fade!
        if (rIn.cadence.pulse > 0 && !rIn.cadence.isWaggle) {
          this.remotePumpBoost = Math.min(1.0, this.remotePumpBoost + rIn.cadence.pulse * 0.85);
          this.fovKick = Math.max(this.fovKick, 1.4 + rIn.cadence.pulse * 1.4);
          this.waveCatchPressure = Math.max(0, this.waveCatchPressure - 0.16);
          this.waveFadeAmount = Math.max(0, this.waveFadeAmount - 0.22);
        }
      } else if (activeController && rIn.actionTriggered) {
        if (
          this.phase === 'title' ||
          (this.phase === 'gameover' && this.gameoverRestartLock <= 0)
        ) {
          if (this.onRemoteStartCb) this.onRemoteStartCb();
          else this.startGame();
          return;
        }
      }
    }
    if (this.gameoverRestartLock > 0) this.gameoverRestartLock = Math.max(0, this.gameoverRestartLock - dt);
    if (this.remoteSpinCooldown > 0) this.remoteSpinCooldown -= dt;
    if (this.remotePumpBoost > 0) this.remotePumpBoost = Math.max(0, this.remotePumpBoost - dt * 1.35);
    if (this.spitBoost > 0) this.spitBoost = Math.max(0, this.spitBoost - dt * 2.4);

    // Sample current slope, surge & collapsing whitewater soup from the single-source wave math
    const preParams = this.getWaveParams();
    prepareWaveRow(0, preParams, this._impactRow);
    sampleWaveNormal(this.surferU, 0, preParams, this._waveNormal);
    getWaveBreakProfile(0, preParams, this._breakProfile);
    const surgeHere = getWaveSurgeFactor(0, preParams.travelDist, preParams.time, this.swellBoost);
    this.whitewaterAmount = isPlaying
      ? getWhitewaterAtSurfer(this.surferU, 0, this.airOffset, preParams)
      : 0;
    this.inWhitewater = this.whitewaterAmount > 0.22;

    // Context-aware crouch vs stall:
    // Inside a barrel (or active barrel pocket), Down/S/Crouch tucks low for aerodynamic tube trim (+speed!)
    // instead of braking into a wipeout; on an open face, Down/S acts as a Controlled Stall to pull into an approaching tube.
    const inTubeZone =
      this.inBarrel ||
      (this.waveSection === 'barrel' &&
        this._breakProfile.barrel > 0.42 &&
        this.surferU >= 0.20 &&
        this.surferU <= 0.66);
    const crouchHeld =
      keyCrouchOrStall || remoteCrouch || (!keyPump && remotePitch < -0.42);
    const isBarrelTuck = crouchHeld && inTubeZone;
    const stall = !inTubeZone && (keyCrouchOrStall || (!keyPump && remotePitch < -0.42));
    const pump =
      keyPump ||
      remotePumpHeld ||
      (!keyCrouchOrStall && remotePitch > 0.32) ||
      this.remotePumpBoost > 0.2;
    this.pumpAnim = THREE.MathUtils.damp(this.pumpAnim, pump && !this.airborne ? 1 : 0, 8.5, dt);

    if (isTitle) {
      // Relaxed live demo carving smoothly inside the sunlit wave
      const targetU = 0.34 + Math.sin(this.elapsedTime * 0.55) * 0.14;
      this.surferVelU = (targetU - this.surferU) * 2.2;
      this.surferU += this.surferVelU * dt;
      this.lean = THREE.MathUtils.lerp(this.lean, this.surferVelU * 3.8, dt * 6);
      this.crouch = THREE.MathUtils.lerp(this.crouch, 0.2 + Math.sin(this.elapsedTime * 1.1) * 0.1, dt * 4);
      this.boardPitch = THREE.MathUtils.damp(this.boardPitch, 0, 7.0, dt);
      this.speed = 18 + this.swellBoost * 2.5;
    } else if (isRiding) {
      const keySteer =
        left && right ? this.lastSteerSide : (right ? 1 : 0) - (left ? 1 : 0);
      // Button input strictly takes priority over gyro tilt when pressed
      const steer = hasSteerButton ? keySteer : THREE.MathUtils.clamp(remoteRoll, -1, 1);

      // Track real manual player control (title/demo mode is unaffected and remains auto-riding)
      const activeManualInput =
        hasSteerButton ||
        hasPitchButton ||
        remoteCrouch ||
        remotePumpHeld ||
        Math.abs(remoteRoll) > 0.08 ||
        Math.abs(remotePitch) > 0.16 ||
        Boolean(rIn && (rIn.actionTriggered || (rIn.cadence.pulse > 0 && !rIn.cadence.isWaggle)));
      if (isPlaying) {
        if (activeManualInput) {
          this.hasManualControl = true;
          this.inputIdleTimer = 0;
        } else {
          this.inputIdleTimer += dt;
        }
      }
      const isIdlePlaying = isPlaying && !this.isPlayerScoringActive();

      if (this.snapCooldown > 0) this.snapCooldown = Math.max(0, this.snapCooldown - dt);
      if (this.lastStrongDirTimer > 0) this.lastStrongDirTimer = Math.max(0, this.lastStrongDirTimer - dt);
      else this.lastStrongDir = 0;

      // Rapid reversal auto-snap applies strictly to analog gyro/remote input.
      // Keyboard/touch buttons use explicit Shift or double-tap; releasing a button never triggers a snap.
      if (hasSteerButton || this.prevHasSteerButton) {
        this.lastStrongDir = 0;
        this.lastStrongDirTimer = 0;
      } else if (!this.airborne && this.snapCooldown <= 0) {
        if (this.lastStrongDir !== 0 && this.lastStrongDirTimer > 0 && steer * this.lastStrongDir < -0.52) {
          this.performCutbackSnap(steer > 0 ? 1 : -1);
          this.lastStrongDir = 0;
          this.lastStrongDirTimer = 0;
        } else if (Math.abs(steer) > 0.55) {
          this.lastStrongDir = steer > 0 ? 1 : -1;
          this.lastStrongDirTimer = 0.45;
        }
      }
      this.prevHasSteerButton = hasSteerButton;

      const steepness = THREE.MathUtils.clamp(-this._waveNormal.x, 0, 1);
      // Whitewater foam softens rail grip slightly (22% less bite in heavy soup) while remaining responsive
      const foamSlip = 1.0 - this.whitewaterAmount * 0.22;
      const accelU = (this.airborne ? 0.55 : 2.30) * foamSlip;
      this.surferVelU += steer * accelU * dt;

      // Real wave-face hydrodynamics (grounded only):
      // 1) Gravity slides the board down steep faces (-u)
      // 2) Upward shoaling suction ("draw-up") pulls water & board up toward the pitching crest (+u)
      // 3) Collapsing whitewater bore pushes the board seaward down the face (-u)
      // 4) Crashing full-wrap lip impact line (u < 0.22 when closeK > 0.35) deflects the board inward (+u) into the safe barrel corridor
      if (!this.airborne) {
        const faceGravityU = -steepness * 0.42 * (isIdlePlaying ? 1.55 : 0.62);
        const drawUpSuctionU =
          (this._breakProfile.jack * 0.22 + this._breakProfile.pitch * 0.30) *
          THREE.MathUtils.smoothstep(this.surferU, 0.14, 0.54) *
          (1.0 - this._breakProfile.collapse * 0.85);
        const whitewaterPushU = -this.whitewaterAmount * (0.48 + this._breakProfile.collapse * 0.34);
        const lipImpactZone =
          this._impactRow.closeK > 0.35
            ? (1.0 - THREE.MathUtils.smoothstep(this.surferU, 0.11, 0.24)) *
              this._impactRow.closeK
            : 0;
        const lipSplashDeflectU = lipImpactZone * 0.82;
        if (lipImpactZone > 0.25) {
          this.cameraShake = Math.max(this.cameraShake, lipImpactZone * 0.20);
          this.dropletTimer = Math.max(this.dropletTimer, 0.3);
        }
        this.surferVelU +=
          (faceGravityU + drawUpSuctionU + whitewaterPushU + lipSplashDeflectU) * dt;
      }

      const gripDamp = THREE.MathUtils.lerp(0.06, 0.13, this.whitewaterAmount);
      this.surferVelU *= Math.pow(gripDamp, dt); // Smooth water rail grip damping
      this.surferU = THREE.MathUtils.clamp(this.surferU + this.surferVelU * dt, SURFER_U_MIN, SURFER_U_MAX);

      this.snapYaw *= Math.pow(0.025, dt);
      this.snapCrouchBoost = Math.max(0, this.snapCrouchBoost - dt * 2.1);

      this.lean = THREE.MathUtils.lerp(this.lean, steer * 0.95 + this.surferVelU * 1.2, dt * 9);
      this.crouch = THREE.MathUtils.lerp(
        this.crouch,
        Math.max(crouchHeld ? 1 : 0, this.snapCrouchBoost),
        dt * 10
      );

      // Dynamic board nose pitch: lifts on pump/spit acceleration, dips slightly when dropping down face, recovers via spring
      const targetPitch =
        (pump ? 0.045 : 0) +
        this.spitBoost * 0.012 -
        (stall ? 0.04 : 0) +
        THREE.MathUtils.clamp(this.surferVelU * 0.035, -0.05, 0.05);
      this.boardPitch = THREE.MathUtils.damp(this.boardPitch, targetPitch, 8.0, dt);

      // Slope-responsive speed + real pocket sweet spot + aerodynamic barrel tuck vs. collapsing whitewater drag!
      const slopeDelta = this.airborne ? 0 : -this.surferVelU * steepness * 9.5;
      this.inPocketSweetSpot =
        !this.airborne && !this.inWhitewater && this.peelZ >= -2.5 && this.peelZ <= 12.5;
      const pocketBoost =
        THREE.MathUtils.smoothstep(this.surferU, 0.24, 0.58) * (3.2 + steepness * 2.0) +
        (this.inPocketSweetSpot ? 3.2 : 0);
      const shoulderLoss = this.waveSection === 'shoulder' ? -2.2 : 0;
      const soupDrag = this.inWhitewater ? -this.whitewaterAmount * 6.8 : 0;
      const surgePush = surgeHere * 3.8 + this.swellBoost * BIG_SWELL_SPEED_BOOST;
      // Tucking low inside the barrel cuts air drag & holds trim through pinching sections on ALL input devices!
      const barrelTuckBoost = isBarrelTuck
        ? 3.4 + this.barrelPinch * 1.8
        : this.inBarrel
        ? 1.1
        : 0;
      const pitchSpeedDelta = hasPitchButton || inTubeZone ? 0 : remotePitch * 4.4;
      const pumpPulseBonus = this.remotePumpBoost * 4.2;
      const idleDrag = isIdlePlaying ? -7.5 : 0;
      const rawTarget =
        activeSet.baseSpeed +
        pocketBoost +
        slopeDelta +
        surgePush +
        shoulderLoss +
        soupDrag +
        barrelTuckBoost +
        this.spitBoost +
        pitchSpeedDelta +
        pumpPulseBonus +
        idleDrag +
        (keyPump || remotePumpHeld ? 5.2 : 0) -
        (stall && keyCrouchOrStall ? 4.2 : 0);
      const targetSpeed = THREE.MathUtils.clamp(rawTarget, isIdlePlaying ? 10 : 12, activeSet.baseSpeed + 20);
      this.speed = THREE.MathUtils.lerp(this.speed, targetSpeed, dt * 4.2);

      // Subtle buffet rattle while punching through collapsing whitewater foam
      if (this.inWhitewater) {
        this.cameraShake = Math.max(this.cameraShake, this.whitewaterAmount * 0.24);
      }

      // Dynamic stall response: big waves overtake & crash; gentle waves subside & flatten
      if (isPlaying) {
        if (this.overtakeWarnCooldown > 0) this.overtakeWarnCooldown -= dt;
        if (this.fadeWarnCooldown > 0) this.fadeWarnCooldown -= dt;

        const stallPace = activeSet.baseSpeed * 0.8;
        const slowRatio = THREE.MathUtils.clamp((stallPace - this.speed) / 5.5, 0, 1);
        const isSlowOrStalled = !this.airborne && !isBarrelTuck && (stall || slowRatio > 0.12);
        const isPowerfulWave =
          this.waveSection !== 'forming' &&
          this.waveSection !== 'dissipating' &&
          (this.waveSection === 'barrel' ||
            this.waveSection === 'closeout' ||
            this.waveSection === 'jacking' ||
            this.swellBoost > 0.24 ||
            this.sectionEnergy >= 1.04);

        if (isSlowOrStalled && isPowerfulWave) {
          const riseRate = 0.26 + slowRatio * 0.45 + (stall ? 0.22 : 0) + this.swellBoost * 0.12;
          this.waveCatchPressure = Math.min(1, this.waveCatchPressure + dt * riseRate);
          this.waveFadeAmount = Math.max(0, this.waveFadeAmount - dt * 0.85);
          // Active breaking lip surges ominously forward toward the stalled surfer!
          this.peelZ = THREE.MathUtils.lerp(this.peelZ, 0.2, Math.min(1, dt * (1.2 + this.waveCatchPressure * 2.2)));
          this.cameraShake = Math.max(this.cameraShake, this.waveCatchPressure * 0.28);
          if (this.waveCatchPressure > 0.35 && this.overtakeWarnCooldown <= 0) {
            this.overtakeWarnCooldown = 2.6;
            this.audio.playWaveOvertakeWarning();
            this.dropletTimer = Math.max(this.dropletTimer, 0.5);
          }
          if (this.waveCatchPressure >= 1.0 && this.invulnTimer <= 0) {
            this.waveCatchPressure = 0;
            this.peelZ = 14.5;
            this.speed = activeSet.baseSpeed + 2.5;
            this.audio.playLipCrash(1.0);
            this.handleWipeoutHit(this._wavePos, '파도에 덮쳤어요!');
          }
        } else if (isSlowOrStalled && !isPowerfulWave) {
          const fadeRate = 0.3 + slowRatio * 0.34 + (stall ? 0.16 : 0);
          this.waveFadeAmount = Math.min(0.95, this.waveFadeAmount + dt * fadeRate);
          this.waveCatchPressure = Math.max(0, this.waveCatchPressure - dt * 0.75);
          if (this.waveFadeAmount > 0.38 && this.fadeWarnCooldown <= 0) {
            this.fadeWarnCooldown = 3.8;
            this.audio.playWaveFade();
          }
        } else {
          // Pumping, barrel tucking, or riding fast recovers wave height and escapes overtaking lip
          const recoverRate = pump || isBarrelTuck ? 1.12 : 0.58;
          this.waveCatchPressure = Math.max(0, this.waveCatchPressure - dt * recoverRate);
          this.waveFadeAmount = Math.max(0, this.waveFadeAmount - dt * recoverRate);
        }
      }
    } else {
      // Game over: gentle deceleration coast
      this.speed = THREE.MathUtils.lerp(this.speed, 6, dt * 1.8);
      this.lean = THREE.MathUtils.lerp(this.lean, 0, dt * 4);
      this.waveCatchPressure = Math.max(0, this.waveCatchPressure - dt * 0.8);
      this.waveFadeAmount = THREE.MathUtils.lerp(this.waveFadeAmount, 0.25, dt * 0.4);
    }

    // Move ocean forward (runDistance freezes immediately on gameover)
    this.travelDist += this.speed * dt;
    if (isPlaying) {
      this.runDistance += this.speed * dt;
    }
    const waveParams = this.getWaveParams();

    // Update 3D wave geometry, volumetric foam, sky, seagulls, dolphins & wake trail
    const barrelTarget = this.inBarrel ? 1 : 0;
    this.barrelVisualBlend = THREE.MathUtils.lerp(this.barrelVisualBlend, barrelTarget, Math.min(1, dt * 4.5));
    const barrelCamTarget =
      this.inBarrel ||
      (isPlaying &&
        this.waveSection === 'barrel' &&
        this.barrelSubPhase !== 'collapsing' &&
        this.surferU >= 0.20 &&
        !this.airborne)
        ? 1
        : 0;
    this.barrelCamBlend = THREE.MathUtils.lerp(
      this.barrelCamBlend,
      barrelCamTarget,
      Math.min(1, dt * 4.5)
    );
    this.renderer.toneMappingExposure = 1.08 - this.barrelVisualBlend * 0.14;
    this.waveVisuals.update(waveParams, this.currentTheme, this.barrelVisualBlend);
    this.environment.update(
      this.elapsedTime,
      dt,
      this.speed,
      this.currentTheme,
      waveParams,
      this.surfer.root.position,
      this.quality.settings.maxBirds
    );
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
        this.fovKick = Math.max(this.fovKick, 2.2);
        this.cameraShake = Math.max(this.cameraShake, 0.14);
        this.audio.playLand();

        // Physical landing knee compression & spin alignment feedback (clean boost vs tail-slide scrub)
        const spinError = Math.abs(this.targetSpin - this.spinAngle);
        const flipError = Math.abs(this.targetFlip - this.flipAngle);
        const sloppyLanding = spinError > 1.05 || flipError > 0.95;
        this.snapCrouchBoost = Math.max(this.snapCrouchBoost, sloppyLanding ? 0.86 : 0.62);
        this.boardPitch = Math.min(this.boardPitch, sloppyLanding ? -0.13 : -0.075);

        if (sloppyLanding && isPlaying && this.airTricksCount > 0) {
          const slideSign = this.targetSpin >= this.spinAngle ? 1 : -1;
          this.snapYaw = slideSign * 0.42;
          this.speed = Math.max(13, this.speed - 2.6);
          this.cameraShake = Math.max(this.cameraShake, 0.24);
        } else if (isPlaying && this.airTricksCount > 0) {
          this.speed = Math.min(activeSet.baseSpeed + 20, this.speed + 1.8);
        }

        // Splash landing burst
        sampleWavePoint(this.surferU, 0, waveParams, this._wavePos);
        this.particles.burst({
          pos: this._wavePos,
          count: 14,
          speed: 6.8,
          spread: 1.25,
          upward: 0.72,
          life: 0.55,
          size: 0.58,
          color: 0xf6ffff,
          kind: 'foam',
        });
        this.particles.burst({
          pos: this._wavePos,
          count: 14,
          speed: 8.6,
          spread: 1.35,
          upward: 1.05,
          life: 0.62,
          size: 0.32,
          color: 0xdcfcff,
          kind: 'drop',
        });

        if (isPlaying && this.airTricksCount > 0) {
          const rawPts = 180 * this.airTricksCount;
          const pts = sloppyLanding ? Math.round(rawPts * 0.65) : rawPts;
          const flowBonus = sloppyLanding ? 0 : this.registerFlowMove('air');
          this.resetSnapFreshness();
          if (!sloppyLanding) this.bumpCombo(1);
          const gained = this.addScore(pts + flowBonus);
          this.bestAirCombo = Math.max(this.bestAirCombo, this.airTricksCount);
          const label = this.airTrickNames[this.airTrickNames.length - 1] || '에어 트릭!';
          this.showToast(
            sloppyLanding
              ? `${label} 슬라이드 랜딩`
              : flowBonus > 0
              ? `${label} · 플로우!`
              : `${label} 클린 랜딩`,
            gained
          );
        }

        this.spinAngle = 0;
        this.targetSpin = 0;
        this.flipAngle = 0;
        this.targetFlip = 0;
        this.airTricksCount = 0;
        this.airTrickNames = [];
      }
    }

    // 4. Barrel riding detection, pocket riding trickle & rewards
    this.inBarrel = isSurferInBarrel(this.surferU, this.airOffset, 0, waveParams);
    if (isPlaying) {
      const scoringActive = this.isPlayerScoringActive();
      if (this.inBarrel && scoringActive) {
        this.barrelProgress = Math.min(1, this.barrelProgress + dt * 0.42);
        this.barrelScoreAcc += dt * 140;
        this.comboTimer = Math.max(this.comboTimer, 3.5);
        if (this.barrelScoreAcc >= 25) {
          const chunk = Math.floor(this.barrelScoreAcc);
          this.barrelScoreAcc -= chunk;
          this.addScore(chunk);
        }
      } else if (this.wasInBarrel) {
        if (scoringActive && this.barrelProgress >= 0.5) {
          this.barrelCount += 1;
          this.dropletTimer = 1.4;
          const isDeepBarrel = this.barrelProgress >= 0.85;
          const baseBarrelPts = isDeepBarrel ? 600 : 350;
          const flowBonus = this.registerFlowMove('barrel');
          this.resetSnapFreshness();
          this.bumpCombo(2);
          const gained = this.addScore(baseBarrelPts + flowBonus);
          const barrelLabel = isDeepBarrel
            ? flowBonus > 0
              ? '딥 배럴 · 플로우!!'
              : '딥 배럴 클리어!!'
            : flowBonus > 0
            ? '배럴 · 플로우!!'
            : '배럴 클리어!!';
          this.showToast(barrelLabel, gained);
          this.audio.playBarrelClear();
          sampleWavePoint(this.surferU, 0, waveParams, this._wavePos);
          this.particles.burst({
            pos: this._wavePos,
            count: 20,
            speed: 8.8,
            spread: 1.45,
            upward: 1.05,
            life: 0.78,
            size: 0.62,
            color: 0xffe47a,
            kind: 'spark',
          });
          this.particles.burst({
            pos: this._wavePos,
            count: 14,
            speed: 9.2,
            spread: 1.3,
            upward: 0.9,
            life: 0.65,
            size: 0.42,
            color: 0xd9ffff,
            kind: 'drop',
          });
          this.particles.burst({
            pos: this._wavePos,
            count: 10,
            speed: 6.4,
            spread: 1.5,
            upward: 0.65,
            life: 0.72,
            size: 0.78,
            color: 0xe6ffff,
            kind: 'mist',
          });
        }
        this.barrelProgress = 0;
        this.barrelScoreAcc = 0;
      } else {
        this.barrelProgress = Math.max(0, this.barrelProgress - dt * 1.4);
      }
      this.wasInBarrel = this.inBarrel && scoringActive;

      // Continuous reward for holding the clean peeling pocket sweet spot (only during active player control)
      if (scoringActive && !this.inBarrel && this.inPocketSweetSpot) {
        this.pocketScoreAcc += dt * 30;
        if (this.pocketScoreAcc >= 25) {
          const chunk = Math.floor(this.pocketScoreAcc);
          this.pocketScoreAcc -= chunk;
          this.addScore(chunk);
        }
      } else if (!scoringActive) {
        this.pocketScoreAcc = 0;
      }

      // Flow diversity chain window decay
      if (this.flowWindowTimer > 0) {
        this.flowWindowTimer -= dt;
        if (this.flowWindowTimer <= 0) {
          this.lastFlowMove = 'none';
          this.flowChainCount = 0;
        }
      }

      // Combo decay
      if (this.combo > 1) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) {
          this.combo = Math.max(1, this.combo - 1);
          this.comboTimer = 2.6;
        }
      }
    }

    // 5. Place surfer flush on the 3D curling wave surface (5-point nose/tail + cross-rail buoyancy, zero GC)
    sampleWaveSurface(this.surferU, 0, waveParams, this._surfSample);
    sampleWavePoint(this.surferU, -1.05, waveParams, this._buoyNose);
    sampleWavePoint(this.surferU, 1.05, waveParams, this._buoyTail);
    const railSpanU = 0.028;
    sampleWavePoint(Math.max(0.0, this.surferU - railSpanU), 0, waveParams, this._buoyRailL);
    sampleWavePoint(Math.min(0.68, this.surferU + railSpanU), 0, waveParams, this._buoyRailR);

    this._wavePos.copy(this._surfSample.pos);
    const railMidY = Math.max(
      this._surfSample.pos.y,
      (this._buoyRailL.y + this._buoyRailR.y) * 0.5
    );
    const avgY = Math.max(
      this._surfSample.pos.y + 0.02,
      railMidY * 0.55 + (this._buoyNose.y + this._buoyTail.y) * 0.225
    );
    this._waveNormal.copy(this._surfSample.normal);
    if (this._waveNormal.y < 0) this._waveNormal.negate();

    this.surfer.root.position.set(
      this._wavePos.x,
      avgY + this.airOffset,
      this._wavePos.z
    );

    if (this.airborne) {
      this._targetQuat.identity();
    } else {
      this._targetQuat.setFromUnitVectors(this._upVec, this._waveNormal);
    }
    this.surfer.root.quaternion.slerp(this._targetQuat, Math.min(1, dt * 11));

    // Photo-authentic right-hand inner-wall skim when tucked high/inside a hollow pocket (ref: image_3, image_5, image_7)
    const wallDragStrength =
      !this.airborne && (this.inBarrel || (this._surfSample.barrel > 0.42 && this.surferU > 0.30))
        ? THREE.MathUtils.clamp(
            (this.inBarrel ? 0.72 : 0.32) +
              THREE.MathUtils.smoothstep(this.surferU, 0.28, 0.56) * 0.28,
            0,
            1
          )
        : 0;

    this.surfer.updatePose({
      time: this.elapsedTime,
      lean: this.lean,
      crouch: this.crouch,
      airborne: this.airborne,
      spinAngle: this.spinAngle,
      flipAngle: this.flipAngle,
      inBarrel: this.inBarrel,
      invulnBlink: this.invulnTimer > 0,
      snapYaw: this.snapYaw,
      waveU: this.surferU,
      barrelPinch: this.barrelPinch,
      pump: this.pumpAnim,
      whitewater: this.whitewaterAmount,
      boardPitch: this.boardPitch,
      wallDrag: wallDragStrength,
    });

    // Emit crisp rooster-tail hand-skim droplets & mist off the inner barrel wall (visible in image_5 & image_7!)
    if (wallDragStrength > 0.45) {
      this.wallDragTimer += dt;
      if (this.wallDragTimer >= 0.045) {
        this.wallDragTimer = 0;
        const handU = Math.min(0.68, this.surferU + 0.055);
        sampleWavePoint(handU, 0.12, waveParams, this._ambientSprayPos);
        this._ambientSprayPos.y += 0.18;
        this.particles.burst({
          pos: this._ambientSprayPos,
          count: 3,
          speed: 4.8 + wallDragStrength * 1.8,
          spread: 0.55,
          upward: 0.52,
          life: 0.38,
          size: 0.24,
          color: 0xeaffff,
          kind: 'drop',
          velX: -1.6,
          velZ: 4.2,
        });
        this.particles.burst({
          pos: this._ambientSprayPos,
          count: 2,
          speed: 3.6,
          spread: 0.65,
          upward: 0.38,
          life: 0.42,
          size: 0.46,
          color: 0xf4ffff,
          kind: 'mist',
          velX: -1.2,
          velZ: 3.6,
        });
      }
    }

    this.racerPool.p1Badge.sprite.position.set(
      this._wavePos.x,
      avgY + this.airOffset + 2.55,
      this._wavePos.z
    );

    // Update P2–P8 remote/AI racers on the shared wave surface (hidden during solo calibration practice)
    this.racerPool.update({
      dt,
      time: this.elapsedTime,
      isPlaying,
      isTitle,
      totalRacers: isPractice ? 1 : this.totalRacers,
      waveSet: this.waveSet,
      swellBoost: this.swellBoost,
      p1U: this.surferU,
      p1Distance: this.runDistance,
      p1Speed: this.speed,
      p1Score: this.score,
      p1Lives: this.lives,
      p1Retired: this.phase === 'gameover',
      entities: this.entities,
      waveParams,
      remoteSlots: this.remoteSlots,
    });

    // 6. Ambient rear tail spray, carving rooster-tail, crashing lip spray curtain, whitewater & overtake particles
    this.sprayTimer += dt;
    if (!this.airborne && this.sprayTimer >= 0.032) {
      this.sprayTimer = 0;
      const leanMag = Math.abs(this.lean);
      const carving = leanMag > 0.2;
      const carvingHard = leanMag > 0.45;
      const leanDir = this.lean >= 0 ? 1 : -1;
      const speedFactor = THREE.MathUtils.clamp(this.speed / 26, 0.75, 1.45);
      const sprayU = THREE.MathUtils.clamp(
        this.surferU + (carving ? leanDir * 0.022 : 0),
        0,
        0.68
      );
      sampleWavePoint(sprayU, 0.92, waveParams, this._ambientSprayPos);
      this._ambientSprayPos.y += 0.1;
      const tint = this.inBarrel ? 0xd9ffff : 0xffffff;

      // Crisp rear droplet spray (always visible when cruising, amplified when carving)
      this.particles.burst({
        pos: this._ambientSprayPos,
        count: carvingHard ? 6 : carving ? 4 : 3,
        speed: (carvingHard ? 6.8 : carving ? 5.2 : 3.8) * speedFactor,
        spread: carving ? 0.9 : 0.68,
        upward: carvingHard ? 0.78 : carving ? 0.62 : 0.48,
        life: carvingHard ? 0.5 : 0.4,
        size: carvingHard ? 0.36 : carving ? 0.3 : 0.25,
        color: tint,
        kind: 'drop',
        velX: carving ? leanDir * (2.4 + leanMag * 1.9) : 0,
        velZ: (carving ? 3.2 : 2.9) * speedFactor,
      });

      // Trailing rear foam/mist wake right behind the board tail
      this.particles.burst({
        pos: this._ambientSprayPos,
        count: carvingHard ? 3 : 2,
        speed: (carving ? 4.4 : 3.1) * speedFactor,
        spread: carving ? 0.96 : 0.62,
        upward: carving ? 0.46 : 0.32,
        life: carvingHard ? 0.52 : 0.42,
        size: carvingHard ? 0.6 : carving ? 0.48 : 0.38,
        color: this.inBarrel ? 0xdcfdff : 0xf2ffff,
        kind: carvingHard ? 'foam' : 'mist',
        velX: carving ? leanDir * (1.8 + leanMag * 1.2) : 0,
        velZ: (carving ? 2.6 : 2.4) * speedFactor,
      });

      if (carvingHard) {
        this.particles.burst({
          pos: this._ambientSprayPos,
          count: 2,
          speed: 4.8 * speedFactor,
          spread: 1.05,
          upward: 0.45,
          life: 0.54,
          size: 0.68,
          color: 0xeaffff,
          kind: 'mist',
          velX: leanDir * 2.5,
          velZ: 2.2 * speedFactor,
        });
      }
    }

    const rateDiv = 1 / Math.max(0.25, this.quality.settings.particleRateScale);
    this.lipMistTimer += dt;
    if (this.lipMistTimer >= 0.075 * rateDiv) {
      this.lipMistTimer = 0;
      const mistZ = -4 - Math.random() * 34;
      const bf = sampleWavePoint(0.95, mistZ, waveParams, this._lipPos);
      if (bf > 0.35) {
        this.particles.burst({
          pos: this._lipPos,
          count: 2,
          speed: 3.4 + this.swellBoost * 1.4,
          spread: 1.15,
          upward: 0.42,
          life: 0.62,
          size: 0.72 + this.swellBoost * 0.14,
          color: 0xf4ffff,
          kind: 'mist',
        });
      }
      // Forward barrel "spit" billowing out of the hollow mouth toward the camera
      if (this.inBarrel) {
        const spitZ = -9 - Math.random() * 14;
        sampleWavePoint(0.46 + Math.random() * 0.18, spitZ, waveParams, this._lipPos);
        this.particles.burst({
          pos: this._lipPos,
          count: 3,
          speed: 5.4 + this.swellBoost * 1.8,
          spread: 1.25,
          upward: 0.22,
          life: 0.58,
          size: 0.86 + this.swellBoost * 0.18,
          color: 0xf6ffff,
          kind: 'mist',
          velX: -1.8,
          velZ: 12.5,
        });
        this.particles.burst({
          pos: this._lipPos,
          count: 2,
          speed: 4.8 + this.swellBoost * 1.5,
          spread: 1.4,
          upward: 0.15,
          life: 0.48,
          size: 0.26,
          color: 0xffffff,
          kind: 'drop',
          velX: -2.2,
          velZ: 14.0,
        });
      }
    }

    // Concentrated downward Spray Curtain focused right at the live pitching peelZ front!
    this.sprayCurtainTimer += dt;
    if (this.sprayCurtainTimer >= 0.052 * rateDiv) {
      this.sprayCurtainTimer = 0;
      for (let k = 0; k < 2; k++) {
        const curtainZ = this.peelZ + (Math.random() - 0.5) * 14.0;
        const curtainU = 0.87 + Math.random() * 0.11;
        getWaveBreakProfile(curtainZ, waveParams, this._breakProfile);
        sampleWavePoint(curtainU, curtainZ, waveParams, this._curtainPos);
        const power = Math.max(this._breakProfile.pitch, this._breakProfile.barrel * 0.85);
        if (power > 0.35 && curtainZ > -58 && curtainZ < 18) {
          this.particles.burst({
            pos: this._curtainPos,
            count: power > 0.72 ? 4 : 2,
            speed: 4.8 + power * 2.6 + this.swellBoost * 1.6,
            spread: 1.45,
            upward: -0.35,
            life: 0.56,
            size: 0.64 + power * 0.24,
            color: 0xecfeff,
            kind: 'foam',
          });
        }
      }
    }

    // Lip-water touchdown splash: fractal foam plumes, flying droplets/bubbles & low skimming mist right where the barrel lip slams the surface
    this.touchdownSprayTimer += dt;
    if (this.touchdownSprayTimer >= 0.038 * rateDiv) {
      this.touchdownSprayTimer = 0;
      for (let k = 0; k < 2; k++) {
        const impactZ = THREE.MathUtils.clamp(
          this.peelZ - 12.0 + Math.random() * 20.0,
          -54.0,
          16.0
        );
        prepareWaveRow(impactZ, waveParams, this._impactRow);
        if (this._impactRow.curlOn > 0.35) {
          sampleWaveRowPoint(0.99, this._impactRow, this._curtainPos);
          const floorY =
            this._impactRow.collapse > 0.35
              ? this._impactRow.seamY + 0.18 * this._impactRow.env
              : this._impactRow.seamY - 0.04;
          const aboveWater = this._curtainPos.y - floorY;
          if (aboveWater < 0.95) {
            const prox = 1.0 - THREE.MathUtils.clamp(aboveWater / 0.95, 0, 1);
            const impact =
              prox *
              Math.max(
                this._impactRow.barrel,
                this._impactRow.pitch * 0.9,
                this._impactRow.collapse * 0.7
              );
            if (impact > 0.22) {
              this._curtainPos.y = floorY + 0.12;
              // 1. Boiling fractal foam cushion erupting upward & outward (-X)
              this.particles.burst({
                pos: this._curtainPos,
                count: impact > 0.65 ? 3 : 2,
                speed: 4.2 + impact * 2.8 + this.swellBoost * 1.4,
                spread: 1.25,
                upward: 0.62,
                life: 0.64,
                size: 0.92 + impact * 0.38,
                color: 0xf4ffff,
                kind: 'foam',
                velX: -2.4 - impact * 1.6,
                velZ: 2.2,
              });
              // 2. Ballistic water droplets & rising bubbles flung off the impact line
              this.particles.burst({
                pos: this._curtainPos,
                count: impact > 0.65 ? 4 : 2,
                speed: 5.4 + impact * 3.6 + this.swellBoost * 1.5,
                spread: 1.55,
                upward: 0.78,
                life: 0.52,
                size: 0.2 + (k === 0 ? 0.14 : 0.04),
                color: 0xffffff,
                kind: Math.random() < 0.28 ? 'bubble' : 'drop',
                velX: -2.8 - impact * 1.8,
                velZ: 3.0,
              });
              // 3. Low skimming fractal spray mist rolling outward over the trough/ocean
              this.particles.burst({
                pos: this._curtainPos,
                count: 2,
                speed: 3.6 + impact * 2.2,
                spread: 1.35,
                upward: 0.26,
                life: 0.72,
                size: 1.15 + impact * 0.35,
                color: 0xeaffff,
                kind: 'mist',
                velX: -3.2 - impact * 1.5,
                velZ: 2.6,
              });
            }
          }
        }
      }
    }

    // Lip-crash scatter: many translucent droplets/bubbles of varied size flung off the pitching lip,
    // plus an impact plume where the lip lands (real-wave reference: flying beads over a fluffy foam mass).
    this.crashScatterTimer += dt;
    if (this.crashScatterTimer >= 0.05 * rateDiv) {
      this.crashScatterTimer = 0;
      const sz = this.peelZ + (Math.random() - 0.4) * 16.0;
      getWaveBreakProfile(sz, waveParams, this._breakProfile);
      const pw = Math.max(this._breakProfile.pitch, this._breakProfile.collapse, this._breakProfile.barrel * 0.8);
      if (pw > 0.3 && sz > -58 && sz < 18) {
        sampleWavePoint(0.9 + Math.random() * 0.09, sz, waveParams, this._curtainPos);
        const n = pw > 0.7 ? 5 : 3;
        for (let k = 0; k < n; k++) {
          const big = Math.random() < 0.25;
          this.particles.burst({
            pos: this._curtainPos,
            count: 1,
            speed: 3.6 + Math.random() * 4.5 + pw * 2.0,
            spread: 1.6,
            upward: 0.15 + Math.random() * 0.5,
            life: 0.55 + Math.random() * 0.55,
            size: big ? 0.34 + Math.random() * 0.22 : 0.1 + Math.random() * 0.14,
            color: 0xffffff,
            kind: Math.random() < 0.3 ? 'bubble' : 'drop',
            velX: -1.2,
            velZ: 3.5 + pw * 3,
          });
        }
        if (this._breakProfile.collapse > 0.5) {
          // impact plume: heavy foam puffs thrown up where lip lands on the face
          sampleWavePoint(0.3 + Math.random() * 0.25, sz, waveParams, this._chasePos);
          this.particles.burst({
            pos: this._chasePos,
            count: 3,
            speed: 4.4 + this._breakProfile.collapse * 2.2,
            spread: 1.1,
            upward: 0.95,
            life: 0.7,
            size: 1.05 + this.swellBoost * 0.2,
            color: 0xffffff,
            kind: 'foam',
          });
        }
      }
    }

    // Chasing whitewater boiling mist along collapsed face behind peelZ
    this.chaseSprayTimer += dt;
    if (this.chaseSprayTimer >= 0.06 * rateDiv) {
      this.chaseSprayTimer = 0;
      const chaseZ = this.peelZ + 2.0 + Math.random() * 12.0;
      const chaseU = 0.16 + Math.random() * 0.45;
      if (chaseZ > -38 && chaseZ < 14) {
        getWaveBreakProfile(chaseZ, waveParams, this._breakProfile);
        sampleWavePoint(chaseU, chaseZ, waveParams, this._chasePos);
        if (this.inBarrel || this._breakProfile.collapse > 0.35) {
          this.particles.burst({
            pos: this._chasePos,
            count: this.inBarrel || this._breakProfile.collapse > 0.7 ? 3 : 2,
            speed: 3.8 + this.swellBoost * 1.4,
            spread: 1.3,
            upward: 0.58,
            life: 0.52,
            size: 0.78 + this.swellBoost * 0.16,
            color: 0xffffff,
            kind: 'foam',
          });
        }
      }
    }

    // Heavy spray splashing over the surfer when engulfed by whitewater soup
    this.soupSprayTimer += dt;
    if (this.inWhitewater && this.soupSprayTimer >= 0.055 * rateDiv) {
      this.soupSprayTimer = 0;
      this.dropletTimer = Math.max(this.dropletTimer, 0.35);
      this.particles.burst({
        pos: this._wavePos,
        count: 3,
        speed: 5.8 + this.whitewaterAmount * 2.5,
        spread: 1.5,
        upward: 0.85,
        life: 0.48,
        size: 0.66,
        color: 0xfaffff,
        kind: 'foam',
      });
      this.particles.burst({
        pos: this._wavePos,
        count: 2,
        speed: 6.4,
        spread: 1.4,
        upward: 0.95,
        life: 0.45,
        size: 0.32,
        color: 0xdffeff,
        kind: 'drop',
      });
    }

    // Menacing engulfing spray pouring forward when a big wave is overtaking a slow surfer!
    this.overtakeSprayTimer += dt;
    if (this.waveCatchPressure > 0.25 && this.overtakeSprayTimer >= 0.065) {
      this.overtakeSprayTimer = 0;
      sampleWavePoint(0.76, this.peelZ, waveParams, this._curtainPos);
      this.particles.burst({
        pos: this._curtainPos,
        count: 4,
        speed: 6.2 + this.waveCatchPressure * 3.0,
        spread: 1.6,
        upward: 0.35,
        life: 0.55,
        size: 0.82,
        color: 0xf5ffff,
        kind: 'foam',
        velX: -3.2,
      });
    }

    // Occasional deep lip-crash sound when the live pitching lip slams nearby
    if (this.lipCrashCooldown > 0) {
      this.lipCrashCooldown -= dt;
    } else if (isPlaying) {
      getWaveBreakProfile(-4, waveParams, this._breakProfile);
      const aheadPower = Math.max(this._breakProfile.pitch, this._breakProfile.barrel);
      if (aheadPower > 0.86 || Math.abs(this.peelZ) < 3.5) {
        this.lipCrashCooldown = 2.4;
        this.audio.playLipCrash(THREE.MathUtils.clamp(aheadPower, 0.4, 1));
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
    } else if (isPractice) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        const dir = Math.random() > 0.5 ? 1 : -1;
        for (let i = 0; i < 3; i++) {
          const u = THREE.MathUtils.clamp(0.34 + dir * (i - 1) * 0.11, 0.18, 0.58);
          this.spawnEntity('shell', u, -78 - i * 8, 0.72);
        }
        this.spawnTimer = 2.8;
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

      // Keep pre-spawned hazards from hiding blind inside a newly enclosed barrel pocket
      if (
        e.kind !== 'shell' &&
        e.kind !== 'ring' &&
        e.z < -18 &&
        (this.waveSection === 'barrel' || this.barrelClose > 0.4) &&
        e.u > 0.23 &&
        e.u < 0.59
      ) {
        const pushOut = e.u < 0.44 ? -0.26 : 0.26;
        e.u = THREE.MathUtils.clamp(e.u + pushOut * dt, 0.12, 0.64);
      }

      sampleWaveSurface(e.u, e.z, waveParams, this._entitySample);
      this._entityPos.copy(this._entitySample.pos);
      this._entityNormal.copy(this._entitySample.normal);
      if (this._entityNormal.y < 0) this._entityNormal.negate();

      const bob = e.kind === 'shell' || e.kind === 'ring' ? Math.sin(this.elapsedTime * 3.5 + e.phase) * 0.18 : 0;
      e.mesh.position.set(this._entityPos.x, this._entityPos.y + e.airOffset + bob, this._entityPos.z);
      e.mesh.visible = e.z < this.camera.position.z - 2.4;

      if (e.kind === 'shell') {
        e.mesh.rotation.y += dt * 2.6;
      } else if (e.kind === 'ring') {
        e.mesh.rotation.z = Math.sin(this.elapsedTime * 2 + e.phase) * 0.15;
      } else {
        this._targetQuat.setFromUnitVectors(this._upVec, this._entityNormal);
        e.mesh.quaternion.slerp(this._targetQuat, 0.35);
      }

      // Collision check near surfer (z ≈ 0)
      if (isRiding && !e.collected && Math.abs(e.z) < 1.95) {
        const dx = this.surfer.root.position.x - e.mesh.position.x;
        const dy = this.surfer.root.position.y + 0.7 - e.mesh.position.y;
        const dist = Math.hypot(dx, dy);

        if (dist < e.radius + 0.85) {
          if (e.kind === 'shell') {
            e.collected = true;
            this.scene.remove(e.mesh);
            if (isPlaying && this.isPlayerScoringActive()) {
              this.shellsCollected += 1;
              this.bumpCombo(0);
              this.addScore(100);
            }
            this.audio.playShell(isPlaying ? this.combo : 1);
            this.particles.burst({
              pos: e.mesh.position,
              count: 14,
              speed: 6.2,
              spread: 1.25,
              upward: 0.9,
              life: 0.56,
              size: 0.56,
              color: 0xffd24a,
              kind: 'spark',
            });
            this.particles.burst({
              pos: e.mesh.position,
              count: 6,
              speed: 5.5,
              spread: 1.0,
              upward: 0.8,
              life: 0.45,
              size: 0.28,
              color: 0xfff5c2,
              kind: 'drop',
            });
          } else if (e.kind === 'ring') {
            e.collected = true;
            this.scene.remove(e.mesh);
            if (isPlaying && this.isPlayerScoringActive()) {
              this.bumpCombo(1);
              const gained = this.addScore(300);
              this.showToast('선 링 통과!', gained);
            }
            this.audio.playRing();
            this.particles.burst({
              pos: e.mesh.position,
              count: 18,
              speed: 7.8,
              spread: 1.45,
              upward: 0.85,
              life: 0.68,
              size: 0.64,
              color: 0x3bf0e8,
              kind: 'spark',
            });
            this.particles.burst({
              pos: e.mesh.position,
              count: 10,
              speed: 6.8,
              spread: 1.35,
              upward: 0.9,
              life: 0.58,
              size: 0.36,
              color: 0xd9ffff,
              kind: 'drop',
            });
          } else if (isPlaying && this.invulnTimer <= 0) {
            // Hazard wipeout hit
            e.collected = true;
            this.handleWipeoutHit(e.mesh.position);
          }
        }
      }

      if (e.z > 6.5 || e.collected) {
        this.scene.remove(e.mesh);
        this.entities.splice(i, 1);
      }
    }

    // 8. Timers & Feedback
    if (this.invulnTimer > 0) this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    if (this.wipeoutFlashTimer > 0) this.wipeoutFlashTimer = Math.max(0, this.wipeoutFlashTimer - dt);
    if (this.dropletTimer > 0) this.dropletTimer = Math.max(0, this.dropletTimer - dt);
    if (this.cameraShake > 0) this.cameraShake = Math.max(0, this.cameraShake - dt * 2.4);
    if (this.fovKick > 0) this.fovKick = Math.max(0, this.fovKick - dt * 7.5);
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.trickToast = null;
    }

    // 9. Update Camera smoothly with dramatic barrel push-in, carve roll & FoV kick!
    this.updateCamera(dt, waveParams, surgeHere);

    // 10. Update ambient surf sound with live peel proximity, whitewater soup & swell energy
    const speedRatio = THREE.MathUtils.clamp((this.speed - 18) / 20, 0, 1);
    const waveEnergy = THREE.MathUtils.clamp(
      (this.waveSet - 1) * 0.14 +
        this.swellBoost * 0.45 +
        (this.sectionEnergy - 0.8) * 0.45 +
        this.whitewaterAmount * 0.35,
      0,
      1
    );
    const peelProximity = 1.0 - THREE.MathUtils.smoothstep(Math.abs(this.peelZ), 0, 26);
    getWaveBreakProfile(-4, waveParams, this._breakProfile);
    const lipBreak = THREE.MathUtils.clamp(
      Math.max(this._breakProfile.pitch, this._breakProfile.barrel * 0.85, peelProximity * 0.9, this.whitewaterAmount),
      0,
      1
    );
    this.audio.updateAmbiance(
      this.inBarrel || this.whitewaterAmount > 0.55,
      speedRatio,
      false,
      waveEnergy,
      surgeHere,
      lipBreak,
      this.waveFadeAmount,
      this.waveCatchPressure,
      this.barrelPinch
    );
  }

  private emitBarrelSpit(waveParams: WaveEvalParams): void {
    const spitZ = Math.min(-6, (waveParams.peelZ ?? 4) - 8);
    sampleWavePoint(0.50, spitZ, waveParams, this._lipPos);
    this._lipPos.x -= 1.2;
    this._lipPos.y = Math.max(1.4, this._lipPos.y + 0.6);

    // Pressurized expanding mist blowout cone shooting forward out of the barrel mouth
    this.particles.burst({
      pos: this._lipPos,
      count: 16,
      speed: 7.4 + this.swellBoost * 2.2,
      spread: 1.55,
      upward: 0.28,
      life: 0.72,
      size: 1.05 + this.swellBoost * 0.24,
      color: 0xf6ffff,
      kind: 'mist',
      velX: -2.4,
      velZ: 18.5,
    });
    this.particles.burst({
      pos: this._lipPos,
      count: 12,
      speed: 8.6 + this.swellBoost * 2.0,
      spread: 1.45,
      upward: 0.22,
      life: 0.58,
      size: 0.34,
      color: 0xdffeff,
      kind: 'drop',
      velX: -2.8,
      velZ: 21.0,
    });
  }

  private handleWipeoutHit(pos: THREE.Vector3, message = '스플래시! 주의하세요'): void {
    if (this.phase !== 'playing') return;
    this.lives -= 1;
    const penalty = Math.min(this.score, 150);
    this.score -= penalty;
    this.combo = 1;
    this.comboTimer = 0;
    this.pocketScoreAcc = 0;
    this.lastFlowMove = 'none';
    this.flowChainCount = 0;
    this.flowWindowTimer = 0;
    this.resetSnapFreshness();
    this.invulnTimer = 2.0;
    this.wipeoutFlashTimer = 0.32;
    this.dropletTimer = Math.max(this.dropletTimer, 1.1);
    this.cameraShake = 0.92;
    this.audio.playWipeout();
    this.applyPendingDpr();

    this.particles.burst({
      pos,
      count: 20,
      speed: 8.2,
      spread: 1.55,
      upward: 0.95,
      life: 0.72,
      size: 0.8,
      color: 0xf4ffff,
      kind: 'foam',
    });
    this.particles.burst({
      pos,
      count: 18,
      speed: 10.2,
      spread: 1.5,
      upward: 1.18,
      life: 0.7,
      size: 0.38,
      color: 0xd9fbff,
      kind: 'drop',
    });
    this.particles.burst({
      pos,
      count: 14,
      speed: 5.2,
      spread: 1.35,
      upward: 0.65,
      life: 0.95,
      size: 0.42,
      color: 0xbff7ff,
      kind: 'bubble',
    });

    if (this.lives <= 0) {
      this.phase = 'gameover';
      this.gameoverRestartLock = 0.5;
      this.showToast('와이프아웃!', penalty > 0 ? -penalty : 0);
      this.emitHud();
    } else {
      this.showToast(message, penalty > 0 ? -penalty : 0);
    }
  }

  private updateCamera(dt: number, params: WaveEvalParams, surgeFactor: number): void {
    const sx = this.surfer.root.position.x;
    const sy = this.surfer.root.position.y;
    const b =
      this.cameraMode === 'barrel'
        ? 1
        : this.cameraMode === 'dynamic'
        ? this.barrelCamBlend
        : 0;

    let offsetX = -5.6;
    let offsetY = 3.2;
    let offsetZ = 10.6;
    let lookX = sx + 2.8;
    let lookY = sy + 1.25;
    let lookZ = -18;
    let targetFov = 58;

    if (this.cameraMode === 'barrel') {
      offsetX = -2.3;
      offsetY = 1.55;
      offsetZ = 5.4;
      lookX = sx + 1.6;
      lookY = sy + 1.2;
      lookZ = -14;
      targetFov = 70;
    } else if (this.cameraMode === 'classic') {
      offsetX = -8.4;
      offsetY = 5.4;
      offsetZ = 14.0;
      lookX = sx + 3.2;
      lookY = sy + 1.5;
      lookZ = -20;
      targetFov = 54;
    } else {
      // Dynamic camera glides smoothly inside the hollow barrel arch with anticipated entry
      offsetX = THREE.MathUtils.lerp(-5.6, -2.4, b);
      offsetY = THREE.MathUtils.lerp(3.2, 1.65, b);
      offsetZ = THREE.MathUtils.lerp(10.6, 5.8, b);
      lookX = sx + THREE.MathUtils.lerp(2.8, 1.6, b);
      lookY = sy + THREE.MathUtils.lerp(1.25, 1.2, b);
      lookZ = THREE.MathUtils.lerp(-18, -14, b);
      targetFov = THREE.MathUtils.lerp(58, 70, b);
    }

    // Pull camera slightly wider during multi-racer competitions so rivals remain readable
    let crowdYBoost = 0;
    if (this.totalRacers >= 2 && this.phase === 'playing' && !this.inBarrel) {
      const crowdScale = Math.min(1, (this.totalRacers - 1) / 6);
      offsetX -= 1.2 + crowdScale * 1.4;
      offsetY += 0.9 + crowdScale * 0.9;
      crowdYBoost = crowdScale * 0.9;
      offsetZ += 2.2 + crowdScale * 2.4;
      targetFov += 2.5 + crowdScale * 2.5;
    }

    // Subtle FoV kick from speed, wave surge, Big Swell & lip jumps
    const speedFovBoost = THREE.MathUtils.clamp((this.speed - 22) * 0.28, 0, 5.5);
    targetFov += speedFovBoost + surgeFactor * 2.0 + this.swellBoost * 2.4 + this.fovKick;

    // Normalize horizontal optical flow on ultra-wide mobile landscape screens (e.g. 2.16:1 vs PC 1.78:1)
    const aspectExcess = Math.max(0, this.camera.aspect - 1.78);
    if (aspectExcess > 0.01) {
      targetFov -= Math.min(7.5, aspectExcess * 12.0);
    }

    // Aim down the actual barrel exit mouth when riding inside or approaching a tube
    const isRidingPhase = this.phase === 'playing' || this.phase === 'practice';
    if (isRidingPhase && b > 0.02) {
      prepareWaveRow(-14, params, this._camRow);
      sampleWaveRowPoint(0.46, this._camRow, this._camLipPt);
      const mouthWallX = this._camLipPt.x;
      const mouthWallY = this._camLipPt.y;
      let mouthCenterX = mouthWallX - 2.0;
      let mouthCenterY = Math.max(mouthWallY + 0.8, sy + 1.2);
      if (this._camRow.curlOn > 0.35) {
        let mLeftX = Infinity;
        let mCeilY = -Infinity;
        for (const uS of [0.78, 0.86, 0.94, 0.98]) {
          sampleWaveRowPoint(uS, this._camRow, this._camLipPt);
          if (this._camLipPt.x < mLeftX) mLeftX = this._camLipPt.x;
          if (this._camLipPt.y > mCeilY) mCeilY = this._camLipPt.y;
        }
        if (mLeftX < mouthWallX - 1.2) {
          mouthCenterX = THREE.MathUtils.lerp(mLeftX, mouthWallX, 0.56);
        }
        mouthCenterY = THREE.MathUtils.clamp(
          sy + 1.25,
          Math.max(1.2, this._camRow.seamY + 1.2),
          Math.max(1.6, mCeilY - 1.5)
        );
      }
      lookX = THREE.MathUtils.lerp(sx + 2.8, mouthCenterX, b);
      lookY = THREE.MathUtils.lerp(sy + 1.25, mouthCenterY, b);
    }

    // Gently pull back during title screen for sweeping postcard vista
    let targetRoll = 0;
    if (this.phase === 'title') {
      const sway = Math.sin(this.elapsedTime * 0.25) * 1.4;
      offsetX = -7.8 + sway;
      offsetY = 4.4;
      offsetZ = 12.2;
      lookX = 0.8;
      lookY = params.waveHeight * 0.56;
      lookZ = -24;
      targetFov = 56;
      targetRoll = Math.sin(this.elapsedTime * 0.22) * 0.012;
    } else if (isRidingPhase) {
      const breathRoll = Math.sin(this.elapsedTime * 1.35) * (0.006 + this.swellBoost * 0.012);
      const barrelTilt = this.inBarrel ? 0.042 : 0;
      targetRoll = THREE.MathUtils.clamp(-this.lean * 0.055 + barrelTilt + breathRoll, -0.11, 0.11);
    }

    const shakeX = (Math.random() - 0.5) * this.cameraShake * 0.7;
    const shakeY = (Math.random() - 0.5) * this.cameraShake * 0.7;

    // Anchor camera height closer to water level during riding so carving high never climbs onto the wave roof
    let camY = sy + offsetY;
    if (isRidingPhase) {
      if (this.cameraMode === 'barrel') {
        camY = Math.min(1.55 + sy * 0.52, 4.4);
      } else if (this.cameraMode === 'dynamic') {
        const openCamY = Math.min(2.65 + sy * 0.42, 5.0);
        const barrelCamY = Math.min(1.65 + sy * 0.50, 4.4);
        camY = THREE.MathUtils.lerp(openCamY, barrelCamY, b);
        if (crowdYBoost > 0) camY = Math.min(camY + crowdYBoost, 5.8);
      } else {
        camY = Math.min(4.6 + sy * 0.45, 7.2);
      }
      this._camPos.set(sx + offsetX + shakeX, Math.max(1.35, camY + shakeY), offsetZ);
    } else {
      this._camPos.set(sx + offsetX + shakeX, Math.max(1.3, camY + shakeY), offsetZ);
    }
    this._camTarget.set(lookX, lookY, lookZ);

    const insideView =
      this.cameraMode === 'barrel' ||
      (this.cameraMode === 'dynamic' && (this.inBarrel || b > 0.2));

    // Keep riding camera cleanly on the ocean side of the wall and centered inside any hollow arch
    if (isRidingPhase) {
      for (const checkZ of [this._camPos.z, this._camPos.z * 0.5]) {
        prepareWaveRow(checkZ, params, this._camRow);
        sampleWaveRowPoint(0.68, this._camRow, this._camLipPt);
        const crestX = this._camLipPt.x;
        const wallAtY = sampleFaceXAtY(this._camPos.y + 0.6, this._camRow);

        // Always stay on the ocean (-X) side of the concave wall
        this._camPos.x = Math.min(this._camPos.x, Math.min(wallAtY - 1.55, crestX - 2.2));

        if (this._camRow.curlOn > 0.35) {
          let ceilY = -Infinity;
          let leftmostX = Infinity;
          let lipCurtainX = Infinity;
          let tipY = 0;
          for (const uS of [0.76, 0.84, 0.90, 0.96, 1.0]) {
            sampleWaveRowPoint(uS, this._camRow, this._camLipPt);
            if (uS <= 0.88 && this._camLipPt.y > ceilY) ceilY = this._camLipPt.y;
            if (this._camLipPt.x < leftmostX) leftmostX = this._camLipPt.x;
            if (
              uS >= 0.86 &&
              this._camLipPt.y <= this._camPos.y + 2.2 &&
              this._camLipPt.x < lipCurtainX
            ) {
              lipCurtainX = this._camLipPt.x;
            }
            if (uS === 1.0) tipY = this._camLipPt.y;
          }
          if (!Number.isFinite(lipCurtainX)) lipCurtainX = leftmostX;

          const tubeRefY = Math.max(
            this._camRow.seamY + 1.8,
            Math.min(this._camPos.y, ceilY - 1.6)
          );
          const tubeRightWallX = Math.min(
            sampleFaceXAtY(tubeRefY + 0.5, this._camRow) - 1.4,
            crestX - 2.2
          );
          const isHollow =
            this._camRow.barrel > 0.35 &&
            ceilY > 3.8 &&
            (this.inBarrel || this._camRow.collapse < 0.55);

          if (insideView && isHollow) {
            const minX = lipCurtainX + 1.4;
            const maxX = tubeRightWallX;
            if (minX <= maxX) {
              if (this.inBarrel || this._camRow.closeK > 0.2 || this._camPos.y > tipY - 0.8) {
                this._camPos.x = THREE.MathUtils.clamp(this._camPos.x, minX, maxX);
              } else {
                this._camPos.x = Math.min(this._camPos.x, maxX);
              }
            } else {
              // Tightly pinched tube: stay safely inside the remaining gap left of the wall
              this._camPos.x = Math.min(
                maxX,
                Math.max(lipCurtainX + 0.65, (lipCurtainX + tubeRightWallX) * 0.5)
              );
            }
            const waterY = sampleWaterSurfaceYAtX(this._camPos.x, this._camRow);
            const minSafeY = waterY + 1.15;
            const maxSafeY = Math.max(minSafeY, ceilY - 1.55);
            this._camPos.y = THREE.MathUtils.clamp(this._camPos.y, minSafeY, maxSafeY);
          } else if (!insideView) {
            if (this._camRow.barrel > 0.38 && this._camRow.collapse < 0.45 && ceilY > 4.6) {
              this._camPos.y = Math.min(this._camPos.y, Math.max(1.5, ceilY - 1.85));
              if (
                this._camPos.x < leftmostX + 2.0 &&
                this._camPos.x > leftmostX - 2.4 &&
                this._camPos.y > tipY - 0.8
              ) {
                this._camPos.x = Math.min(this._camPos.x, leftmostX - 2.4);
              }
            } else if (this._camRow.collapse >= 0.45) {
              this._camPos.x = Math.min(this._camPos.x, leftmostX - 1.8);
            }
          }
        }

        // Per-row water surface floor guard on target camera position
        const wy = sampleWaterSurfaceYAtX(this._camPos.x, this._camRow);
        if (this._camPos.y < wy + 1.15) this._camPos.y = wy + 1.15;
      }
    } else {
      for (const checkZ of [this._camPos.z, this._camPos.z - 1.2]) {
        prepareWaveRow(checkZ, params, this._camRow);
        let minWaveX = sampleFaceXAtY(this._camPos.y + 0.6, this._camRow);
        if (this._camRow.curlOn > 0.2) {
          const flarePad = this._camRow.curlOn * (0.4 + 0.9 * this._camRow.closeK);
          for (const uS of [0.78, 0.88, 0.95, 1.0]) {
            sampleWaveRowPoint(uS, this._camRow, this._camLipPt);
            minWaveX = Math.min(minWaveX, this._camLipPt.x - flarePad);
          }
        }
        this._camPos.x = Math.min(this._camPos.x, minWaveX - 2.2);
      }
    }

    const lerpRate = isRidingPhase && insideView ? 7.0 : 4.8;
    this.camera.position.lerp(this._camPos, Math.min(1, dt * lerpRate));

    // Hard post-lerp wall, closed-lip, and absolute waterline guards on actual camera position
    prepareWaveRow(this.camera.position.z, params, this._camRow);
    if (isRidingPhase) {
      sampleWaveRowPoint(0.68, this._camRow, this._camLipPt);
      const actualCrestX = this._camLipPt.x;
      const actualWallX = sampleFaceXAtY(this.camera.position.y + 0.5, this._camRow);
      const wallLimit = Math.min(actualWallX - 1.15, actualCrestX - 1.85);
      if (this.camera.position.x > wallLimit) this.camera.position.x = wallLimit;

      if (insideView && this.inBarrel && this._camRow.curlOn > 0.35 && this._camRow.closeK > 0.25) {
        let leftLipX = Infinity;
        for (const uS of [0.88, 0.94, 0.98]) {
          sampleWaveRowPoint(uS, this._camRow, this._camLipPt);
          if (this._camLipPt.x < leftLipX) leftLipX = this._camLipPt.x;
        }
        const minInX = leftLipX + 1.1;
        const maxInX = Math.min(actualWallX - 1.25, actualCrestX - 1.9);
        const targetInX =
          minInX <= maxInX
            ? minInX
            : Math.min(maxInX, (leftLipX + actualWallX) * 0.5);
        if (this.camera.position.x < targetInX) {
          this.camera.position.x =
            targetInX - this.camera.position.x > 1.8
              ? THREE.MathUtils.lerp(this.camera.position.x, targetInX, Math.min(1, dt * 16))
              : targetInX;
        }
      }
    } else if (this._camRow.curlOn > 0.2) {
      let minLipX = sampleFaceXAtY(this.camera.position.y + 0.5, this._camRow);
      const flarePad = this._camRow.curlOn * (0.4 + 0.9 * this._camRow.closeK);
      for (const uS of [0.84, 0.94, 1.0]) {
        sampleWaveRowPoint(uS, this._camRow, this._camLipPt);
        minLipX = Math.min(minLipX, this._camLipPt.x - flarePad);
      }
      if (this.camera.position.x > minLipX - 1.8) {
        this.camera.position.x = minLipX - 1.8;
      }
    }

    const wyNow = sampleWaterSurfaceYAtX(this.camera.position.x, this._camRow);
    prepareWaveRow(this.camera.position.z - 0.7, params, this._camRow);
    const wyAhead = sampleWaterSurfaceYAtX(this.camera.position.x, this._camRow);
    const minAllowedY = Math.max(wyNow, wyAhead) + 1.05;
    if (this.camera.position.y < minAllowedY) this.camera.position.y = minAllowedY;

    this.camera.lookAt(this._camTarget);
    this.cameraRoll = THREE.MathUtils.lerp(this.cameraRoll, targetRoll, Math.min(1, dt * 5.2));
    this.camera.rotateZ(this.cameraRoll);
    const nextFov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, dt * 4.6));
    if (Math.abs(nextFov - this.camera.fov) > 0.005) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private emitHud(): void {
    this.onHudUpdate({
      phase: this.phase,
      score: this.score,
      bestScore: this.bestScore,
      distance: Math.floor(this.runDistance),
      speedKph: Math.round(this.speed * 1.65),
      combo: this.combo,
      lives: this.lives,
      maxLives: MAX_LIVES,
      waveSet: this.waveSet,
      setName: this.setName,
      inBarrel: this.inBarrel,
      barrelProgress: this.barrelProgress,
      barrelSubPhase: this.barrelSubPhase,
      barrelHoldSeconds: this.barrelHoldSeconds,
      barrelCount: this.barrelCount,
      bestAirCombo: this.bestAirCombo,
      shellsCollected: this.shellsCollected,
      isAirborne: this.airborne,
      wipeoutFlash: this.wipeoutFlashTimer > 0,
      dropletPulse: this.dropletTimer > 0 || this.inBarrel || this.inWhitewater,
      highSpeed: this.speed >= 30 || this.inBarrel || this.swellPhase === 'active',
      trickToast: this.trickToast,
      cameraMode: this.cameraMode,
      muted: this.audio.isMuted(),
      boardSkin: this.boardSkin,
      isNewBest: this.isNewBest,
      swellPhase: this.swellPhase,
      swellBoost: this.swellBoost,
      waveSection: this.waveSection,
      inWhitewater: this.inWhitewater,
      waveCatchPressure: this.waveCatchPressure,
      waveFadeAmount: this.waveFadeAmount,
      totalRacers: this.totalRacers,
      myRank: this.racerPool.getMyRank(),
      standings: this.racerPool.standings.map((s) => ({ ...s })),
    });
  }

  public dispose(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);

    if (this.debugEl && this.debugEl.parentNode) {
      this.debugEl.parentNode.removeChild(this.debugEl);
      this.debugEl = null;
    }
    if (this.debugEnabled && typeof window !== 'undefined') {
      delete (window as unknown as { __coralDebug?: unknown }).__coralDebug;
    }

    this.clearEntities();
    this.waveVisuals.dispose();
    this.wakeTrail.dispose();
    this.environment.dispose();
    this.surfer.dispose();
    this.racerPool.dispose();
    this.particles.dispose();
    this.objectFactory.dispose();
    this.audio.dispose();
    if (this.envRT) {
      this.scene.environment = null;
      this.envRT.dispose();
      this.envRT = null;
    }

    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
