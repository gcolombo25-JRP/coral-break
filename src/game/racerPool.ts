import * as THREE from 'three';
import {
  BIG_SWELL_SPEED_BOOST,
  MAX_LIVES,
  SURFER_U_MAX,
  SURFER_U_MIN,
  WAVE_SETS,
} from './constants';
import { createRacerBadgeSprite, createSurfer, type RacerBadgeSprite, type SurferVisuals } from './surferMesh';
import { createWakeTrail, type WakeTrailVisuals } from './wakeTrail';
import type { SpawnEntity } from './objects';
import {
  getWaveSurgeFactor,
  getWhitewaterAtSurfer,
  isSurferInBarrel,
  sampleWaveNormal,
  sampleWaveSurface,
  type WaveEvalParams,
  type WaveSampleOut,
} from './waveMath';
import type { AiSkill, BoardSkinId, RacerSummary } from '../types/game';
import type { RemoteSlotInputProvider } from '../input/RemoteHub';

const OPPONENT_SKINS: BoardSkinId[] = ['mint', 'lagoon', 'sunburst', 'coral', 'lagoon', 'mint', 'sunburst'];
export const RACER_COLORS: string[] = [
  '#ff6b4a', // P1 (나)
  '#10b981', // P2
  '#0ea5e9', // P3
  '#f59e0b', // P4
  '#8b5cf6', // P5
  '#ec4899', // P6
  '#14b8a6', // P7
  '#f97316', // P8
];

const AI_SKILL_PATTERNS: Record<number, AiSkill[]> = {
  1: ['pro'],
  2: ['pro', 'mid'],
  3: ['pro', 'mid', 'low'],
  4: ['pro', 'mid', 'low', 'mid'],
  5: ['pro', 'mid', 'low', 'pro', 'mid'],
  6: ['pro', 'mid', 'low', 'pro', 'mid', 'low'],
  7: ['pro', 'mid', 'low', 'pro', 'mid', 'low', 'pro'],
};

const SKILL_LABEL: Record<AiSkill, string> = {
  pro: '상',
  mid: '중',
  low: '하',
};

const SKILL_BADGE_BG: Record<AiSkill, string> = {
  pro: '#e11d48', // crisp crimson for top-tier human-like AI
  mid: '#0284c7', // sky blue for balanced AI
  low: '#16a34a', // green for relaxed AI
};

export interface OpponentRacer {
  id: number; // 2..8
  slotIndex: number; // 1..7 (matches RemoteHub.slots[slotIndex])
  group: THREE.Group;
  surfer: SurferVisuals;
  wake: WakeTrailVisuals;
  badge: RacerBadgeSprite;
  color: string;
  aiSkill: AiSkill;
  isHuman: boolean;
  u: number;
  velU: number;
  relZ: number;
  speed: number;
  runDistance: number;
  score: number;
  combo: number;
  comboTimer: number;
  lives: number;
  retired: boolean;
  invulnTimer: number;
  lean: number;
  crouch: number;
  airOffset: number;
  velY: number;
  airborne: boolean;
  spinAngle: number;
  targetSpin: number;
  flipAngle: number;
  targetFlip: number;
  airTricksCount: number;
  inBarrel: boolean;
  wasInBarrel: boolean;
  barrelProgress: number;
  barrelScoreAcc: number;
  aiDecisionTimer: number;
  aiJumpCooldown: number;
  aiMistakeTimer: number;
  aiPreferredU: number;
  aiWanderOffset: number;
  remoteSpinCooldown: number;
  remotePumpBoost: number;
  lastCollectedEntityId: number;
  lastHitEntityId: number;
  summary: RacerSummary;
}

export interface RacerPoolUpdateArgs {
  dt: number;
  time: number;
  isPlaying: boolean;
  isTitle: boolean;
  totalRacers: number;
  waveSet: number;
  swellBoost: number;
  p1U: number;
  p1Distance: number;
  p1Speed: number;
  p1Score: number;
  p1Lives: number;
  p1Retired: boolean;
  entities: SpawnEntity[];
  waveParams: WaveEvalParams;
  remoteSlots: RemoteSlotInputProvider[];
  paceScale?: number;
}

export interface RacerPool {
  opponents: OpponentRacer[];
  standings: RacerSummary[];
  p1Badge: RacerBadgeSprite;
  reset: (totalRacers: number) => void;
  update: (args: RacerPoolUpdateArgs) => void;
  getMyRank: () => number;
  dispose: () => void;
}

/**
 * Zero-GC pooled opponent manager supporting up to 7 additional racers (P2–P8).
 * Empty slots are automatically filled with balanced 상/중/하 AI demo surfers,
 * where `상` (`pro`) rivals a skilled human player.
 */
export function createRacerPool(scene: THREE.Scene): RacerPool {
  const opponents: OpponentRacer[] = [];
  const _waveSample: WaveSampleOut = {
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    barrel: 0,
    pitch: 0,
    collapse: 0,
    foam: 0,
    insideBarrel: false,
  };
  const _waveNormal = new THREE.Vector3();

  // P1 overhead badge (only shown when totalRacers >= 2 so solo view stays pristine)
  const p1Badge = createRacerBadgeSprite('나 · P1', '#ff6b4a');
  p1Badge.sprite.visible = false;
  scene.add(p1Badge.sprite);

  const p1Summary: RacerSummary = {
    id: 1,
    label: '나(P1)',
    isHuman: true,
    isLocal: true,
    score: 0,
    distance: 0,
    lives: MAX_LIVES,
    retired: false,
    rank: 1,
    color: RACER_COLORS[0],
  };

  for (let i = 0; i < 7; i++) {
    const id = i + 2;
    const color = RACER_COLORS[i + 1];
    const surfer = createSurfer(OPPONENT_SKINS[i], { detail: 'lod' });
    const wake = createWakeTrail();
    const badge = createRacerBadgeSprite(`AI·${SKILL_LABEL.mid}`, SKILL_BADGE_BG.mid);

    surfer.root.visible = false;
    wake.mesh.visible = false;
    badge.sprite.visible = false;

    scene.add(wake.mesh);
    scene.add(surfer.root);
    scene.add(badge.sprite);

    const skill: AiSkill = 'mid';
    opponents.push({
      id,
      slotIndex: i + 1,
      group: surfer.root,
      surfer,
      wake,
      badge,
      color,
      aiSkill: skill,
      isHuman: false,
      u: 0.34,
      velU: 0,
      relZ: 0,
      speed: WAVE_SETS[0].baseSpeed,
      runDistance: 0,
      score: 0,
      combo: 1,
      comboTimer: 0,
      lives: MAX_LIVES,
      retired: false,
      invulnTimer: 0,
      lean: 0,
      crouch: 0,
      airOffset: 0,
      velY: 0,
      airborne: false,
      spinAngle: 0,
      targetSpin: 0,
      flipAngle: 0,
      targetFlip: 0,
      airTricksCount: 0,
      inBarrel: false,
      wasInBarrel: false,
      barrelProgress: 0,
      barrelScoreAcc: 0,
      aiDecisionTimer: 0,
      aiJumpCooldown: 2 + i * 0.6,
      aiMistakeTimer: 0,
      aiPreferredU: 0.32 + (i % 4) * 0.08,
      aiWanderOffset: 0,
      remoteSpinCooldown: 0,
      remotePumpBoost: 0,
      lastCollectedEntityId: -1,
      lastHitEntityId: -1,
      summary: {
        id,
        label: `AI·중`,
        isHuman: false,
        isLocal: false,
        aiSkill: skill,
        score: 0,
        distance: 0,
        lives: MAX_LIVES,
        retired: false,
        rank: id,
        color,
      },
    });
  }

  const standings: RacerSummary[] = [p1Summary];
  let myRank = 1;

  function assignSkills(totalRacers: number): void {
    const aiCount = Math.max(1, Math.min(7, totalRacers - 1));
    const pat = AI_SKILL_PATTERNS[aiCount] ?? AI_SKILL_PATTERNS[7];
    for (let i = 0; i < opponents.length; i++) {
      opponents[i].aiSkill = pat[i % pat.length];
    }
  }

  function reset(totalRacers: number): void {
    assignSkills(totalRacers);
    for (let i = 0; i < opponents.length; i++) {
      const r = opponents[i];
      const active = i < totalRacers - 1;
      const spreadU = 0.2 + ((i * 0.13) % 0.42);
      r.u = spreadU;
      r.velU = 0;
      r.relZ = -1.2 - (i % 4) * 1.4;
      r.speed = WAVE_SETS[0].baseSpeed;
      r.runDistance = 0;
      r.score = 0;
      r.combo = 1;
      r.comboTimer = 0;
      r.lives = MAX_LIVES;
      r.retired = false;
      r.invulnTimer = 0;
      r.lean = 0;
      r.crouch = 0;
      r.airOffset = 0;
      r.velY = 0;
      r.airborne = false;
      r.spinAngle = 0;
      r.targetSpin = 0;
      r.flipAngle = 0;
      r.targetFlip = 0;
      r.airTricksCount = 0;
      r.inBarrel = false;
      r.wasInBarrel = false;
      r.barrelProgress = 0;
      r.barrelScoreAcc = 0;
      r.aiDecisionTimer = (i % 3) * 0.08;
      r.aiJumpCooldown = 2.0 + i * 0.7;
      r.aiMistakeTimer = 0;
      r.aiPreferredU =
        r.aiSkill === 'pro' ? 0.42 + (i % 2) * 0.07 : r.aiSkill === 'mid' ? 0.34 + (i % 3) * 0.06 : 0.24 + (i % 4) * 0.07;
      r.aiWanderOffset = 0;
      r.remoteSpinCooldown = 0;
      r.remotePumpBoost = 0;
      r.lastCollectedEntityId = -1;
      r.lastHitEntityId = -1;
      r.wake.reset();

      r.surfer.root.visible = active;
      r.wake.mesh.visible = active;
      r.badge.sprite.visible = active;
      r.badge.setLabel(
        r.isHuman ? `P${r.id}` : `AI·${SKILL_LABEL[r.aiSkill]}`,
        r.isHuman ? r.color : SKILL_BADGE_BG[r.aiSkill]
      );
    }
    p1Badge.sprite.visible = totalRacers >= 2;
  }

  function stepAi(
    r: OpponentRacer,
    dt: number,
    entities: SpawnEntity[],
    waveParams: WaveEvalParams
  ): { steer: number; pump: boolean; crouch: boolean; jump: boolean } {
    const skill = r.aiSkill;
    const lookAhead = skill === 'pro' ? 24 : skill === 'mid' ? 16 : 10.5;
    const dodgeWeight = skill === 'pro' ? 1.0 : skill === 'mid' ? 0.76 : 0.48;
    const collectWeight = skill === 'pro' ? 0.92 : skill === 'mid' ? 0.56 : 0.28;

    let desiredU = r.aiPreferredU + r.aiWanderOffset;
    let hazardThreat = false;
    let nearestCollectScore = 0;

    r.aiDecisionTimer -= dt;
    if (r.aiDecisionTimer <= 0) {
      r.aiDecisionTimer = skill === 'pro' ? 0.25 : skill === 'mid' ? 0.45 : 0.7;
      const wanderAmp = skill === 'pro' ? 0.05 : skill === 'mid' ? 0.1 : 0.16;
      r.aiWanderOffset = (Math.random() - 0.5) * 2 * wanderAmp;
      // Occasional human-like hesitation/mistake for lower tiers (very rare for pro!)
      const mistakeChance = skill === 'pro' ? 0.03 : skill === 'mid' ? 0.12 : 0.26;
      if (Math.random() < mistakeChance) {
        r.aiMistakeTimer = skill === 'pro' ? 0.18 : skill === 'mid' ? 0.4 : 0.75;
      }
    }
    if (r.aiMistakeTimer > 0) r.aiMistakeTimer -= dt;

    // Scan approaching entities relative to THIS racer's relZ
    let nearestHazardZ = -999;
    let hazardU = -1;
    let bestCollectU = -1;

    for (let j = 0; j < entities.length; j++) {
      const e = entities[j];
      if (e.collected) continue;
      const dz = e.z - r.relZ; // negative = ahead of racer
      if (dz < -lookAhead || dz > 1.8) continue;

      const isCollect = e.kind === 'shell' || e.kind === 'ring';
      if (!isCollect) {
        if (Math.abs(e.u - r.u) < 0.16 && dz > nearestHazardZ) {
          nearestHazardZ = dz;
          hazardU = e.u;
          hazardThreat = true;
        }
      } else if (collectWeight > 0) {
        const val = (e.kind === 'ring' ? 2.1 : 1.0) / Math.max(2.5, Math.abs(dz));
        if (val > nearestCollectScore) {
          nearestCollectScore = val;
          bestCollectU = e.u;
        }
      }
    }

    if (hazardThreat && r.aiMistakeTimer <= 0) {
      // Steer strongly away from hazard toward safer lane
      const shift = hazardU > 0.44 ? -0.22 : 0.22;
      desiredU = THREE.MathUtils.clamp(hazardU + shift * dodgeWeight, SURFER_U_MIN + 0.03, SURFER_U_MAX - 0.03);
    } else if (bestCollectU >= 0 && r.aiMistakeTimer <= 0) {
      desiredU = THREE.MathUtils.lerp(desiredU, bestCollectU, collectWeight);
    }

    const diffU = desiredU - r.u;
    const steerGain = skill === 'pro' ? 4.4 : skill === 'mid' ? 3.1 : 2.1;
    const steer = THREE.MathUtils.clamp(diffU * steerGain, -1, 1);

    const inSweet = isSurferInBarrel(r.u, r.airOffset, r.relZ, waveParams);
    const pump =
      skill === 'pro'
        ? !hazardThreat || Math.abs(diffU) < 0.12
        : skill === 'mid'
        ? Math.sin(waveParams.time * 1.4 + r.id) > -0.1
        : Math.sin(waveParams.time * 0.9 + r.id) > 0.45;
    const crouch = inSweet && skill !== 'low';

    r.aiJumpCooldown -= dt;
    const jumpChance = skill === 'pro' ? 0.55 : skill === 'mid' ? 0.3 : 0.12;
    const jump =
      !r.airborne &&
      !inSweet &&
      r.aiJumpCooldown <= 0 &&
      ((hazardThreat && Math.abs(nearestHazardZ) < 5.5 && r.aiMistakeTimer <= 0) ||
        (Math.random() < jumpChance * dt * 2.2));
    if (jump) {
      r.aiJumpCooldown = skill === 'pro' ? 2.8 + Math.random() * 1.4 : 4.0 + Math.random() * 2.8;
    }

    return { steer, pump, crouch, jump };
  }

  function update(args: RacerPoolUpdateArgs): void {
    const {
      dt,
      time,
      isPlaying,
      isTitle,
      totalRacers,
      waveSet,
      swellBoost,
      p1U,
      p1Distance,
      p1Speed,
      p1Score,
      p1Lives,
      p1Retired,
      entities,
      waveParams,
      remoteSlots,
      paceScale = 1.0,
    } = args;

    const activeCount = Math.max(0, Math.min(7, totalRacers - 1));
    const showBadges = totalRacers >= 2;
    p1Badge.sprite.visible = showBadges;

    // Reset standings list in-place (zero GC)
    standings.length = 0;
    p1Summary.score = p1Score;
    p1Summary.distance = Math.floor(p1Distance);
    p1Summary.lives = p1Lives;
    p1Summary.retired = p1Retired;
    standings.push(p1Summary);

    const activeSet = WAVE_SETS[Math.min(waveSet - 1, WAVE_SETS.length - 1)];

    for (let i = 0; i < opponents.length; i++) {
      const r = opponents[i];
      const isVisible = i < activeCount;
      if (!isVisible) {
        r.surfer.root.visible = false;
        r.wake.mesh.visible = false;
        r.badge.sprite.visible = false;
        continue;
      }

      const remoteSlot = remoteSlots[r.slotIndex];
      const humanActive = Boolean(remoteSlot && remoteSlot.isActive());
      if (humanActive !== r.isHuman) {
        r.isHuman = humanActive;
        r.summary.isHuman = humanActive;
        r.summary.label = humanActive ? `P${r.id}` : `AI·${SKILL_LABEL[r.aiSkill]}`;
        r.summary.aiSkill = humanActive ? undefined : r.aiSkill;
        r.badge.setLabel(r.summary.label, humanActive ? r.color : SKILL_BADGE_BG[r.aiSkill]);
      } else {
        const expectedLabel = r.isHuman ? `P${r.id}` : `AI·${SKILL_LABEL[r.aiSkill]}`;
        if (r.summary.label !== expectedLabel) {
          r.summary.label = expectedLabel;
          r.summary.aiSkill = r.isHuman ? undefined : r.aiSkill;
          r.badge.setLabel(expectedLabel, r.isHuman ? r.color : SKILL_BADGE_BG[r.aiSkill]);
        }
      }

      r.surfer.root.visible = !r.retired;
      r.wake.mesh.visible = !r.retired;
      r.badge.sprite.visible = showBadges && !r.retired;

      if (isTitle) {
        // Relaxed group demo carving on the title wave
        const targetU = 0.22 + ((i * 0.14) % 0.42) + Math.sin(time * 0.7 + i * 1.4) * 0.08;
        r.velU = (targetU - r.u) * 2.0;
        r.u = THREE.MathUtils.clamp(r.u + r.velU * dt, SURFER_U_MIN, SURFER_U_MAX);
        r.relZ = -1.8 - (i % 4) * 2.2 + Math.sin(time * 0.5 + i) * 1.4;
        r.lean = THREE.MathUtils.lerp(r.lean, r.velU * 3.5, dt * 6);
        r.crouch = THREE.MathUtils.lerp(r.crouch, 0.22 + Math.sin(time + i) * 0.1, dt * 4);
        r.speed = 18;
      } else if (isPlaying && !r.retired) {
        let steer = 0;
        let pump = false;
        let crouch = false;
        let jump = false;

        if (r.isHuman && remoteSlot) {
          const inp = remoteSlot.sample();
          steer = THREE.MathUtils.clamp(inp.rollNormalized, -1, 1);
          crouch = inp.crouchHeld || inp.pitchNormalized < -0.42;
          pump = inp.pumpHeld || inp.pitchNormalized > 0.32 || r.remotePumpBoost > 0.2;
          jump = inp.actionTriggered;
          if (inp.cadence.pulse > 0 && !inp.cadence.isWaggle) {
            r.remotePumpBoost = Math.min(1.0, r.remotePumpBoost + inp.cadence.pulse * 0.85);
          }
          if (r.airborne && r.remoteSpinCooldown <= 0 && Math.abs(steer) > 0.72) {
            r.targetSpin += (steer > 0 ? 1 : -1) * Math.PI * 2;
            r.airTricksCount += 1;
            r.remoteSpinCooldown = 0.55;
          }
        } else {
          const ai = stepAi(r, dt, entities, waveParams);
          steer = ai.steer;
          pump = ai.pump;
          crouch = ai.crouch;
          jump = ai.jump;
        }

        if (r.remoteSpinCooldown > 0) r.remoteSpinCooldown -= dt;
        if (r.remotePumpBoost > 0) r.remotePumpBoost = Math.max(0, r.remotePumpBoost - dt * 1.35);

        // Soft separation from P1 and nearby rivals so surfers never clip straight through each other
        const duP1 = r.u - p1U;
        if (Math.abs(r.relZ) < 2.2 && Math.abs(duP1) < 0.085) {
          steer += (duP1 >= 0 ? 1 : -1) * 0.45;
        }
        steer = THREE.MathUtils.clamp(steer, -1, 1);

        const accelU = r.airborne ? 0.55 : r.isHuman ? 2.25 : r.aiSkill === 'pro' ? 2.15 : r.aiSkill === 'mid' ? 1.65 : 1.15;
        r.velU += steer * accelU * dt;
        r.velU *= Math.pow(0.06, dt);
        r.u = THREE.MathUtils.clamp(r.u + r.velU * dt, SURFER_U_MIN, SURFER_U_MAX);

        r.lean = THREE.MathUtils.lerp(r.lean, steer * 0.95 + r.velU * 1.15, dt * 8);
        r.crouch = THREE.MathUtils.lerp(r.crouch, crouch ? 1 : 0, dt * 9);

        if (jump && !r.airborne) {
          r.airborne = true;
          r.velY = 9.2 + (r.speed - 20) * 0.09;
          r.airTricksCount = 0;
          r.spinAngle = 0;
          r.targetSpin = 0;
          r.flipAngle = 0;
          r.targetFlip = 0;
          // Pro AI cleanly throws a 360 spin in mid-air!
          if (!r.isHuman && r.aiSkill === 'pro' && Math.random() < 0.85) {
            r.targetSpin = Math.PI * 2;
            r.airTricksCount = 1;
          } else if (!r.isHuman && r.aiSkill === 'mid' && Math.random() < 0.35) {
            r.targetSpin = Math.PI * 2;
            r.airTricksCount = 1;
          }
        }

        // Speed calculation tuned so `pro` AI genuinely matches skilled human pace
        const whitewater = getWhitewaterAtSurfer(r.u, r.relZ, r.airOffset, waveParams);
        sampleWaveNormal(r.u, r.relZ, waveParams, _waveNormal);
        const steepness = THREE.MathUtils.clamp(-_waveNormal.x, 0, 1);
        const surgeHere = getWaveSurgeFactor(r.relZ, waveParams.travelDist, waveParams.time, swellBoost);
        const skillSpeedBias = r.isHuman
          ? 0
          : r.aiSkill === 'pro'
          ? 0.45
          : r.aiSkill === 'mid'
          ? -1.25
          : -3.1;
        const targetSpeed =
          THREE.MathUtils.clamp(
            activeSet.baseSpeed +
              THREE.MathUtils.smoothstep(r.u, 0.24, 0.58) * (3.0 + steepness * 1.8) +
              surgeHere * 3.2 +
              swellBoost * BIG_SWELL_SPEED_BOOST -
              whitewater * 5.2 +
              (pump ? 4.4 : 0) +
              r.remotePumpBoost * 3.8 +
              skillSpeedBias,
            14,
            activeSet.baseSpeed + 18.5
          ) * paceScale;
        r.speed = THREE.MathUtils.lerp(r.speed, targetSpeed, dt * 3.6);
        r.runDistance += r.speed * dt;

        // Visual Z position relative to P1 (clamp so rivals stay visible ahead/behind along the wave)
        const targetRelZ = THREE.MathUtils.clamp((p1Distance - r.runDistance) * 0.42, -24, 10.5);
        r.relZ = THREE.MathUtils.lerp(r.relZ, targetRelZ, Math.min(1, dt * 3.2));

        // Airborne physics
        if (r.airborne) {
          r.airOffset += r.velY * dt;
          r.velY -= 23.5 * dt;
          r.spinAngle = THREE.MathUtils.lerp(r.spinAngle, r.targetSpin, dt * 10);
          r.flipAngle = THREE.MathUtils.lerp(r.flipAngle, r.targetFlip, dt * 10);
          if (r.airOffset <= 0) {
            r.airOffset = 0;
            r.velY = 0;
            r.airborne = false;
            if (r.airTricksCount > 0) {
              const airComboCap = r.isHuman ? 8 : r.aiSkill === 'pro' ? 8 : r.aiSkill === 'mid' ? 6 : 3;
              r.combo = Math.min(airComboCap, r.combo + 1);
              r.comboTimer = 4.2;
              r.score += 180 * r.airTricksCount * r.combo;
            }
            r.spinAngle = 0;
            r.targetSpin = 0;
            r.flipAngle = 0;
            r.targetFlip = 0;
            r.airTricksCount = 0;
          }
        }

        // Barrel scoring
        r.inBarrel = isSurferInBarrel(r.u, r.airOffset, r.relZ, waveParams);
        const comboCap = r.isHuman ? 8 : r.aiSkill === 'pro' ? 8 : r.aiSkill === 'mid' ? 6 : 3;
        if (r.inBarrel) {
          r.barrelProgress = Math.min(1, r.barrelProgress + dt * 0.42);
          const barrelRate = r.isHuman ? 140 : r.aiSkill === 'pro' ? 140 : r.aiSkill === 'mid' ? 95 : 55;
          r.barrelScoreAcc += dt * barrelRate;
          r.comboTimer = Math.max(r.comboTimer, 3.5);
          if (r.barrelScoreAcc >= 25) {
            const chunk = Math.floor(r.barrelScoreAcc);
            r.barrelScoreAcc -= chunk;
            r.score += chunk * r.combo;
          }
        } else if (r.wasInBarrel) {
          if (r.barrelProgress >= 0.5) {
            const isDeepBarrel = r.barrelProgress >= 0.85;
            r.combo = Math.min(comboCap, r.combo + (r.aiSkill === 'low' ? 1 : 2));
            r.comboTimer = 4.5;
            const baseClear = r.aiSkill === 'low' ? (isDeepBarrel ? 300 : 180) : isDeepBarrel ? 600 : 350;
            r.score += baseClear * r.combo;
          }
          r.barrelProgress = 0;
          r.barrelScoreAcc = 0;
        }
        r.wasInBarrel = r.inBarrel;

        if (r.comboTimer > 0) {
          r.comboTimer -= dt;
          if (r.comboTimer <= 0) r.combo = 1;
        }
        if (r.invulnTimer > 0) r.invulnTimer = Math.max(0, r.invulnTimer - dt);

        // Passive score strictly for AI bots (fractional accumulation avoids 60fps rounding to 0); human racers must actively ride
        if (!r.isHuman) {
          const trickleRate = r.aiSkill === 'pro' ? 0.7 : r.aiSkill === 'mid' ? 0.45 : 0.25;
          r.score += r.speed * dt * trickleRate;
        }

        for (let j = 0; j < entities.length; j++) {
          const e = entities[j];
          if (e.collected) continue;
          const dz = Math.abs(e.z - r.relZ);
          if (dz > 1.75) continue;
          const du = Math.abs(e.u - r.u);
          const hitU = e.kind === 'ring' ? 0.14 : 0.085;
          if (du > hitU) continue;
          if (e.kind !== 'shell' && e.kind !== 'ring' && r.airOffset > 1.2) continue;

          if (e.kind === 'shell' || e.kind === 'ring') {
            if (r.lastCollectedEntityId !== e.id) {
              r.lastCollectedEntityId = e.id;
              r.combo = Math.min(comboCap, r.combo + 1);
              r.comboTimer = 4.2;
              r.score += (e.kind === 'ring' ? 300 : 100) * r.combo;
            }
          } else if (r.invulnTimer <= 0 && r.lastHitEntityId !== e.id) {
            r.lastHitEntityId = e.id;
            r.lives -= 1;
            r.score = Math.max(0, r.score - 150);
            r.combo = 1;
            r.comboTimer = 0;
            r.invulnTimer = 2.0;
            if (r.lives <= 0) {
              r.lives = 0;
              r.retired = true;
            }
          }
        }
      } else {
        // Gameover / retired coast
        r.speed = THREE.MathUtils.lerp(r.speed, Math.min(p1Speed, 6), dt * 2.0);
        r.lean = THREE.MathUtils.lerp(r.lean, 0, dt * 4);
      }

      // Single-source wave placement
      if (!r.retired) {
        sampleWaveSurface(r.u, r.relZ, waveParams, _waveSample);
        r.surfer.root.position.set(_waveSample.pos.x, _waveSample.pos.y + r.airOffset, _waveSample.pos.z);
        r.surfer.updatePose({
          time,
          lean: r.lean,
          crouch: r.crouch,
          airborne: r.airborne,
          spinAngle: r.spinAngle,
          flipAngle: r.flipAngle,
          inBarrel: r.inBarrel,
          invulnBlink: r.invulnTimer > 0 && Math.floor(r.invulnTimer * 14) % 2 === 0,
          waveU: r.u,
          barrelPinch: waveParams.barrelPinch ?? 0,
          whitewater: _waveSample.foam,
          wallDrag: !r.airborne && r.inBarrel ? 0.85 : 0,
        });
        r.badge.sprite.position.set(_waveSample.pos.x, _waveSample.pos.y + r.airOffset + 2.55, _waveSample.pos.z);

        r.wake.update({
          u: r.u,
          airborne: r.airborne,
          lean: r.lean,
          speed: r.speed,
          dt,
          waveParams,
          baseZ: r.relZ,
        });
      }

      r.summary.score = Math.round(r.score);
      r.summary.distance = Math.floor(r.runDistance);
      r.summary.lives = r.lives;
      r.summary.retired = r.retired;
      standings.push(r.summary);
    }

    // Sort standings in-place: highest score first, tie-break by distance
    standings.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.distance - a.distance;
    });
    for (let i = 0; i < standings.length; i++) {
      standings[i].rank = i + 1;
      if (standings[i].isLocal) myRank = i + 1;
    }
  }

  function getMyRank(): number {
    return myRank;
  }

  function dispose(): void {
    p1Badge.dispose();
    for (const r of opponents) {
      r.surfer.dispose();
      r.wake.dispose();
      r.badge.dispose();
    }
  }

  return { opponents, standings, p1Badge, reset, update, getMyRank, dispose };
}
