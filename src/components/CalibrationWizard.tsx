import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Compass,
  Play,
  RotateCcw,
  Smartphone,
  Waves,
  X,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_CALIBRATION,
  type ControllerCalibration,
  type RemoteHostEvent,
} from '../input/IControllerInputProvider';
import type { RemoteSlotInputProvider } from '../input/RemoteHub';
import type { VirtualPhoneInputProvider } from '../input/VirtualPhoneInputProvider';

export type CalibrationStep =
  | 'connect'
  | 'zero'
  | 'roll'
  | 'pitch'
  | 'pump'
  | 'buttons'
  | 'summary';

interface CalibrationWizardProps {
  connectedSlots: number[];
  targetSlot: number; // 1..8
  onChangeTargetSlot: (slot: number) => void;
  getSlotProvider: (slot: number) => RemoteSlotInputProvider | null;
  virtualProvider: VirtualPhoneInputProvider;
  sendHostEvent: (evt: RemoteHostEvent) => void;
  onStartGame: () => void;
  onExit: () => void;
}

const STEP_ORDER: CalibrationStep[] = [
  'connect',
  'zero',
  'roll',
  'pitch',
  'pump',
  'buttons',
  'summary',
];

const STEP_SHORT: Record<CalibrationStep, string> = {
  connect: '연결',
  zero: '영점',
  roll: '좌우',
  pitch: '앞뒤',
  pump: '펌핑',
  buttons: '버튼',
  summary: '완료',
};

const STEP_PHONE_LABEL: Record<CalibrationStep, string> = {
  connect: '가로로 편하게 잡아주세요',
  zero: '움직이지 말고 1.5초 유지',
  roll: '좌/우로 편하게 기울이기',
  pitch: '앞으로 숙이기 · 뒤로 당기기',
  pump: '좌우로 리듬감 있게 2번 흔들기',
  buttons: '배럴 · AIR 버튼 한 번씩 누르기',
  summary: '보정 완료! 적용 대기 중',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundTo(v: number, step: number): number {
  return Math.round(v / step) * step;
}

export function CalibrationWizard({
  connectedSlots,
  targetSlot,
  onChangeTargetSlot,
  getSlotProvider,
  virtualProvider,
  sendHostEvent,
  onStartGame,
  onExit,
}: CalibrationWizardProps) {
  const [step, setStep] = useState<CalibrationStep>('connect');
  const [useVirtualMode, setUseVirtualMode] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [appliedFlash, setAppliedFlash] = useState(false);

  // Sub-step states
  const [zeroMeasuring, setZeroMeasuring] = useState(false);
  const [zeroProgress, setZeroProgress] = useState(0);
  const [zeroJitterDeg, setZeroJitterDeg] = useState(0);

  const [rollSub, setRollSub] = useState<'left' | 'right'>('left');
  const [rollHold, setRollHold] = useState(0);
  const [rollLeftPeak, setRollLeftPeak] = useState(0);
  const [rollRightPeak, setRollRightPeak] = useState(0);

  const [pitchSub, setPitchSub] = useState<'forward' | 'back'>('forward');
  const [pitchHold, setPitchHold] = useState(0);
  const [pitchFwdPeak, setPitchFwdPeak] = useState(0);
  const [pitchBackPeak, setPitchBackPeak] = useState(0);

  const [pumpSwings, setPumpSwings] = useState(0);
  const [pumpRangeDeg, setPumpRangeDeg] = useState(0);

  const [crouchChecked, setCrouchChecked] = useState(false);
  const [airChecked, setAirChecked] = useState(false);

  // Live telemetry readout
  const [liveRollDeg, setLiveRollDeg] = useState(0);
  const [livePitchDeg, setLivePitchDeg] = useState(0);
  const [liveYawDeg, setLiveYawDeg] = useState(0);
  const [liveHasGyro, setLiveHasGyro] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);

  // Computed calibration draft
  const [draft, setDraft] = useState<ControllerCalibration>(() => ({
    ...DEFAULT_CALIBRATION,
  }));

  // Mutable measurement accumulators (no unnecessary React re-renders)
  const zeroStartRef = useRef(0);
  const zeroMinRRef = useRef(0);
  const zeroMaxRRef = useRef(0);
  const zeroMinPRef = useRef(0);
  const zeroMaxPRef = useRef(0);

  const rollLeftSignedRef = useRef(0);
  const rollRightSignedRef = useRef(0);
  const rollHoldStartRef = useRef(0);
  const rollDoneRef = useRef(false);

  const pitchFwdSignedRef = useRef(0);
  const pitchBackSignedRef = useRef(0);
  const pitchHoldStartRef = useRef(0);
  const pitchDoneRef = useRef(false);

  const pumpMinYawRef = useRef(0);
  const pumpMaxYawRef = useRef(0);
  const pumpDirRef = useRef<-1 | 0 | 1>(0);
  const pumpExtremeRef = useRef(0);
  const pumpSwingsRef = useRef(0);
  const pumpLastMetaMsRef = useRef(0);

  const airStartMsRef = useRef(0);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const keysRef = useRef<Set<string>>(new Set());

  // Track keyboard inputs so PC users can complete every step comfortably too
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      keysRef.current.add(e.code);
      if (step === 'buttons' && e.code === 'Space') {
        setAirChecked(true);
      }
      if (step === 'buttons' && (e.code === 'ArrowDown' || e.code === 'KeyS')) {
        setCrouchChecked(true);
      }
      if (step === 'pump' && (e.code === 'KeyQ' || e.code === 'KeyE')) {
        const next = Math.min(2, pumpSwingsRef.current + 1);
        pumpSwingsRef.current = next;
        pumpMaxYawRef.current = Math.max(pumpMaxYawRef.current, 18);
        pumpMinYawRef.current = Math.min(pumpMinYawRef.current, -18);
        setPumpSwings(next);
        setPumpRangeDeg(36);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
    };
    const onBlur = () => keysRef.current.clear();

    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [step]);

  // Notify target phone whenever calibration step changes
  useEffect(() => {
    sendHostEvent({
      type: 'cal_cmd',
      playerId: targetSlot,
      calAction: 'step',
      calStep: step,
      calLabel: STEP_PHONE_LABEL[step],
    });
  }, [step, targetSlot, sendHostEvent]);

  // Clean up phone banner and timers on unmount
  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) clearTimeout(autoAdvanceTimerRef.current);
      sendHostEvent({ type: 'cal_cmd', playerId: targetSlot, calAction: 'stop' });
    };
  }, [targetSlot, sendHostEvent]);

  const scheduleAdvance = (next: CalibrationStep, delayMs = 620) => {
    if (autoAdvanceTimerRef.current !== null) clearTimeout(autoAdvanceTimerRef.current);
    autoAdvanceTimerRef.current = window.setTimeout(() => {
      autoAdvanceTimerRef.current = null;
      setStep(next);
    }, delayMs);
  };

  const resetForStep = (next: CalibrationStep) => {
    if (autoAdvanceTimerRef.current !== null) {
      clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
    if (next === 'zero') {
      setZeroMeasuring(false);
      setZeroProgress(0);
    } else if (next === 'roll') {
      rollLeftSignedRef.current = 0;
      rollRightSignedRef.current = 0;
      rollHoldStartRef.current = 0;
      rollDoneRef.current = false;
      setRollSub('left');
      setRollHold(0);
      setRollLeftPeak(0);
      setRollRightPeak(0);
    } else if (next === 'pitch') {
      pitchFwdSignedRef.current = 0;
      pitchBackSignedRef.current = 0;
      pitchHoldStartRef.current = 0;
      pitchDoneRef.current = false;
      setPitchSub('forward');
      setPitchHold(0);
      setPitchFwdPeak(0);
      setPitchBackPeak(0);
    } else if (next === 'pump') {
      pumpMinYawRef.current = 0;
      pumpMaxYawRef.current = 0;
      pumpDirRef.current = 0;
      pumpExtremeRef.current = 0;
      pumpSwingsRef.current = 0;
      const remote = getSlotProvider(targetSlot);
      pumpLastMetaMsRef.current = remote?.peekMeta().lastPumpMs ?? virtualProvider.peekMeta().lastPumpMs;
      setPumpSwings(0);
      setPumpRangeDeg(0);
    } else if (next === 'buttons') {
      setCrouchChecked(false);
      setAirChecked(false);
      const remote = getSlotProvider(targetSlot);
      airStartMsRef.current = Math.max(
        remote?.peekMeta().lastActionMs ?? 0,
        virtualProvider.peekMeta().lastActionMs
      );
    }
    setStep(next);
  };

  const startZeroMeasurement = () => {
    const now = performance.now();
    zeroStartRef.current = now;
    zeroMinRRef.current = Infinity;
    zeroMaxRRef.current = -Infinity;
    zeroMinPRef.current = Infinity;
    zeroMaxPRef.current = -Infinity;
    setZeroProgress(0);
    setZeroMeasuring(true);
    if (!useVirtualMode) {
      sendHostEvent({ type: 'cal_cmd', playerId: targetSlot, calAction: 'begin_zero' });
    }
  };

  // Auto-advance from buttons step once both are checked
  useEffect(() => {
    if (step === 'buttons' && crouchChecked && airChecked) {
      sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [22, 35, 22] });
      scheduleAdvance('summary', 550);
    }
  }, [step, crouchChecked, airChecked, targetSlot, sendHostEvent]);

  // Auto-advance from pump step once 2 swings are captured
  useEffect(() => {
    if (step !== 'pump' || pumpSwings < 2) return;
    const halfSwing = Math.max(12, (pumpMaxYawRef.current - pumpMinYawRef.current) * 0.5);
    const nextThresh = clamp(Math.round(halfSwing * 0.65), 8, 26);
    setDraft((prev) => ({ ...prev, pumpThreshDeg: nextThresh }));
    sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [20, 30, 20] });
    scheduleAdvance('buttons', 620);
  }, [step, pumpSwings, targetSlot, sendHostEvent]);

  // Main ~20Hz sampling & step state machine
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      const remote = getSlotProvider(targetSlot);
      const isRemoteLive = Boolean(remote && remote.isActive(now));
      setLiveConnected(isRemoteLive);

      const useVirt = useVirtualMode || !isRemoteLive;
      const src = !useVirt && remote ? remote.peekLatest() : virtualProvider.peekLatest();
      const keys = keysRef.current;

      // Combine sensor raw degrees with keyboard assist for PC practice testing
      const keyRollDeg =
        (keys.has('ArrowRight') || keys.has('KeyD') ? 22 : 0) -
        (keys.has('ArrowLeft') || keys.has('KeyA') ? 22 : 0);
      const keyPitchDeg =
        (keys.has('ArrowUp') || keys.has('KeyW') ? 19 : 0) -
        (keys.has('ArrowDown') || keys.has('KeyS') ? 19 : 0);

      const rawRoll =
        !useVirt && remote
          ? (src.rawRollDeg ?? src.rollDeg)
          : Math.abs(src.rollDeg) > 0.5
          ? src.rollDeg
          : keyRollDeg;
      const rawPitch =
        !useVirt && remote
          ? (src.rawPitchDeg ?? src.pitchDeg)
          : Math.abs(src.pitchDeg) > 0.5
          ? src.pitchDeg
          : keyPitchDeg;
      const rawYaw = !useVirt && remote ? (src.rawYawDeg ?? src.yawDeg) : src.yawDeg;

      const hasGyro = !useVirt && remote ? src.hasGyroSignal : true;
      setLiveHasGyro(hasGyro);
      setLiveRollDeg(rawRoll);
      setLivePitchDeg(rawPitch);
      setLiveYawDeg(rawYaw);

      // Step 2: 1.5s multi-sample zero + deadzone noise floor
      if (step === 'zero' && zeroMeasuring) {
        const elapsed = now - zeroStartRef.current;
        const pct = clamp(elapsed / 1500, 0, 1);
        setZeroProgress(pct);

        if (elapsed > 250) {
          zeroMinRRef.current = Math.min(zeroMinRRef.current, rawRoll);
          zeroMaxRRef.current = Math.max(zeroMaxRRef.current, rawRoll);
          zeroMinPRef.current = Math.min(zeroMinPRef.current, rawPitch);
          zeroMaxPRef.current = Math.max(zeroMaxPRef.current, rawPitch);
        }

        if (elapsed >= 1500) {
          setZeroMeasuring(false);
          const spanR = Number.isFinite(zeroMaxRRef.current - zeroMinRRef.current)
            ? zeroMaxRRef.current - zeroMinRRef.current
            : 0;
          const spanP = Number.isFinite(zeroMaxPRef.current - zeroMinPRef.current)
            ? zeroMaxPRef.current - zeroMinPRef.current
            : 0;
          const jitter = Math.max(spanR, spanP) * 0.5;
          const recDeadzone = clamp(roundTo(Math.max(2.0, jitter * 1.35 + 1.1), 0.5), 1.5, 8.0);
          setZeroJitterDeg(jitter);
          setDraft((prev) => ({ ...prev, deadzoneDeg: recDeadzone }));
          if (!useVirt) {
            sendHostEvent({ type: 'cal_cmd', playerId: targetSlot, calAction: 'finish_zero' });
          }
          scheduleAdvance('roll', 650);
        }
      }

      // Step 3: Left / Right comfortable roll detection + auto-invert + sensitivity
      if (step === 'roll' && !rollDoneRef.current) {
        const absR = Math.abs(rawRoll);
        if (absR >= 10) {
          if (rollHoldStartRef.current === 0) rollHoldStartRef.current = now;
          const holdPct = clamp((now - rollHoldStartRef.current) / 550, 0, 1);
          setRollHold(holdPct);

          if (rollSub === 'left') {
            if (absR > Math.abs(rollLeftSignedRef.current)) {
              rollLeftSignedRef.current = rawRoll;
              setRollLeftPeak(absR);
            }
            if (holdPct >= 1) {
              rollHoldStartRef.current = 0;
              setRollHold(0);
              setRollSub('right');
              sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [18] });
            }
          } else {
            // Require opposite sign from left tilt if real gyro is active
            const isOpposite =
              Math.abs(rollLeftSignedRef.current) < 1 ||
              Math.sign(rawRoll) !== Math.sign(rollLeftSignedRef.current);
            if (isOpposite) {
              if (absR > Math.abs(rollRightSignedRef.current)) {
                rollRightSignedRef.current = rawRoll;
                setRollRightPeak(absR);
              }
              if (holdPct >= 1) {
                rollDoneRef.current = true;
                rollHoldStartRef.current = 0;
                setRollHold(1);
                const avgPeak =
                  (Math.abs(rollLeftSignedRef.current) + Math.abs(rollRightSignedRef.current)) * 0.5;
                const invertRoll = rollLeftSignedRef.current > 0;
                const rollSensitivity = clamp(roundTo(36 / Math.max(12, avgPeak), 0.05), 0.7, 2.0);
                setDraft((prev) => ({ ...prev, invertRoll, rollSensitivity }));
                sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [20, 30, 20] });
                scheduleAdvance('pitch', 450);
              }
            } else {
              rollHoldStartRef.current = 0;
              setRollHold(0);
            }
          }
        } else {
          rollHoldStartRef.current = 0;
          setRollHold(0);
        }
      }

      // Step 4: Forward / Back pitch detection + auto-invert + sensitivity
      if (step === 'pitch' && !pitchDoneRef.current) {
        const absP = Math.abs(rawPitch);
        if (absP >= 8) {
          if (pitchHoldStartRef.current === 0) pitchHoldStartRef.current = now;
          const holdPct = clamp((now - pitchHoldStartRef.current) / 550, 0, 1);
          setPitchHold(holdPct);

          if (pitchSub === 'forward') {
            if (absP > Math.abs(pitchFwdSignedRef.current)) {
              pitchFwdSignedRef.current = rawPitch;
              setPitchFwdPeak(absP);
            }
            if (holdPct >= 1) {
              pitchHoldStartRef.current = 0;
              setPitchHold(0);
              setPitchSub('back');
              sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [18] });
            }
          } else {
            const isOpposite =
              Math.abs(pitchFwdSignedRef.current) < 1 ||
              Math.sign(rawPitch) !== Math.sign(pitchFwdSignedRef.current);
            if (isOpposite) {
              if (absP > Math.abs(pitchBackSignedRef.current)) {
                pitchBackSignedRef.current = rawPitch;
                setPitchBackPeak(absP);
              }
              if (holdPct >= 1) {
                pitchDoneRef.current = true;
                pitchHoldStartRef.current = 0;
                setPitchHold(1);
                const avgPeak =
                  (Math.abs(pitchFwdSignedRef.current) + Math.abs(pitchBackSignedRef.current)) * 0.5;
                const invertPitch = pitchFwdSignedRef.current < 0;
                const pitchSensitivity = clamp(roundTo(30 / Math.max(10, avgPeak), 0.05), 0.6, 1.8);
                setDraft((prev) => ({ ...prev, invertPitch, pitchSensitivity }));
                sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [20, 30, 20] });
                scheduleAdvance('pump', 450);
              }
            } else {
              pitchHoldStartRef.current = 0;
              setPitchHold(0);
            }
          }
        } else {
          pitchHoldStartRef.current = 0;
          setPitchHold(0);
        }
      }

      // Step 5: Yaw pump oscillation swings (or pump button taps)
      if (step === 'pump' && pumpSwingsRef.current < 2) {
        const lastPumpMs = !useVirt && remote
          ? remote.peekMeta().lastPumpMs
          : virtualProvider.peekMeta().lastPumpMs;
        if (lastPumpMs > pumpLastMetaMsRef.current) {
          pumpLastMetaMsRef.current = lastPumpMs;
          pumpSwingsRef.current = Math.min(2, pumpSwingsRef.current + 1);
          setPumpSwings(pumpSwingsRef.current);
          pumpMinYawRef.current = Math.min(pumpMinYawRef.current, -18);
          pumpMaxYawRef.current = Math.max(pumpMaxYawRef.current, 18);
          setPumpRangeDeg(Math.round(pumpMaxYawRef.current - pumpMinYawRef.current));
        }

        pumpMinYawRef.current = Math.min(pumpMinYawRef.current, rawYaw);
        pumpMaxYawRef.current = Math.max(pumpMaxYawRef.current, rawYaw);
        const span = pumpMaxYawRef.current - pumpMinYawRef.current;
        if (span > 4) setPumpRangeDeg(Math.round(span));

        if (pumpDirRef.current === 0) {
          if (Math.abs(rawYaw - pumpExtremeRef.current) >= 9) {
            pumpDirRef.current = rawYaw > pumpExtremeRef.current ? 1 : -1;
            pumpExtremeRef.current = rawYaw;
          }
        } else if (pumpDirRef.current === 1) {
          if (rawYaw > pumpExtremeRef.current) pumpExtremeRef.current = rawYaw;
          else if (pumpExtremeRef.current - rawYaw >= 10) {
            pumpDirRef.current = -1;
            pumpExtremeRef.current = rawYaw;
            pumpSwingsRef.current = Math.min(2, pumpSwingsRef.current + 1);
            setPumpSwings(pumpSwingsRef.current);
          }
        } else {
          if (rawYaw < pumpExtremeRef.current) pumpExtremeRef.current = rawYaw;
          else if (rawYaw - pumpExtremeRef.current >= 10) {
            pumpDirRef.current = 1;
            pumpExtremeRef.current = rawYaw;
            pumpSwingsRef.current = Math.min(2, pumpSwingsRef.current + 1);
            setPumpSwings(pumpSwingsRef.current);
          }
        }
      }

      // Step 6: Barrel hold + AIR tap button verification
      if (step === 'buttons') {
        if (src.crouchHeld || virtualProvider.peekLatest().crouchHeld) {
          setCrouchChecked(true);
        }
        const latestActionMs = Math.max(
          remote?.peekMeta().lastActionMs ?? 0,
          virtualProvider.peekMeta().lastActionMs
        );
        if (latestActionMs > airStartMsRef.current) {
          setAirChecked(true);
        }
      }
    }, 50);

    return () => window.clearInterval(id);
  }, [
    step,
    targetSlot,
    useVirtualMode,
    zeroMeasuring,
    rollSub,
    pitchSub,
    getSlotProvider,
    virtualProvider,
    sendHostEvent,
  ]);

  const applyCalibrationToPhone = () => {
    sendHostEvent({
      type: 'cal_cmd',
      playerId: targetSlot,
      calAction: 'apply_cal',
      calibration: draft,
    });
    sendHostEvent({ type: 'haptic', playerId: targetSlot, pattern: [24, 40, 24] });
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 1800);
  };

  const handleApplyAndPlay = () => {
    applyCalibrationToPhone();
    onStartGame();
  };

  const handleApplyAndFreePractice = () => {
    applyCalibrationToPhone();
    setMinimized(true);
  };

  if (minimized) {
    return (
      <div className="cal-mini-bar" id="cal-mini-bar">
        <span className="cal-mini-badge">
          <Compass size={14} />
          자유 연습 · 보정 적용됨
        </span>
        <button className="cal-mini-btn" onClick={() => setMinimized(false)}>
          다시 보정
        </button>
        <button className="cal-mini-btn primary" onClick={onStartGame}>
          <Play size={12} fill="currentColor" /> 서핑 시작
        </button>
        <button className="cal-mini-btn" onClick={onExit}>
          나가기
        </button>
      </div>
    );
  }

  const currentIdx = STEP_ORDER.indexOf(step);

  return (
    <aside className="cal-wizard-card" id="calibration-wizard" aria-label="연습장 캘리브레이션 가이드">
      {/* Header & Exit */}
      <div className="cal-head">
        <div className="cal-head-title">
          <Compass size={16} color="#08b3a8" />
          <strong>연습장 가이드 보정</strong>
          <span className="cal-slot-pill">P{targetSlot}</span>
        </div>
        <div className="cal-head-actions">
          <button
            id="btn-cal-play-now"
            className="cal-skip-btn"
            onClick={onStartGame}
            title="바로 본 게임 시작"
          >
            바로 시작
          </button>
          <button
            id="btn-cal-exit"
            className="cal-icon-btn"
            onClick={onExit}
            aria-label="연습장 나가기"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Stepper Dots */}
      <div className="cal-stepper" role="tablist" aria-label="보정 단계">
        {STEP_ORDER.map((s, idx) => (
          <button
            key={s}
            type="button"
            className={`cal-step-dot ${idx < currentIdx ? 'done' : ''} ${s === step ? 'active' : ''}`}
            onClick={() => resetForStep(s)}
            title={STEP_SHORT[s]}
          >
            <span className="cal-dot-circle">{idx < currentIdx ? <Check size={10} /> : idx + 1}</span>
            <span className="cal-dot-label">{STEP_SHORT[s]}</span>
          </button>
        ))}
      </div>

      {/* Step Body */}
      <div className="cal-body">
        {step === 'connect' && (
          <>
            <p className="cal-prompt">
              {liveConnected
                ? `P${targetSlot} 스마트폰이 연결되었습니다! 평소처럼 가로로 편하게 들어주세요.`
                : '스마트폰 QR 연결을 기다리고 있어요. PC에서 가상 폰/키보드로 먼저 체험할 수도 있습니다.'}
            </p>
            {connectedSlots.length > 1 && (
              <div className="cal-slot-row">
                {connectedSlots.map((slot) => (
                  <button
                    key={slot}
                    className={`cal-chip-btn ${slot === targetSlot ? 'active' : ''}`}
                    onClick={() => {
                      setUseVirtualMode(false);
                      onChangeTargetSlot(slot);
                    }}
                  >
                    P{slot}
                  </button>
                ))}
              </div>
            )}
            <div className="cal-status-row">
              <span className={`cal-live-pill ${liveConnected && liveHasGyro ? 'ok' : ''}`}>
                <Smartphone size={13} />
                {liveConnected
                  ? liveHasGyro
                    ? `P${targetSlot} 자이로 신호 정상`
                    : '폰에서 자이로 센서 권한 허용 필요'
                  : '폰 대기 중 (또는 가상 모드)'}
              </span>
            </div>
            <div className="cal-cta-row">
              {liveConnected && (
                <button
                  id="btn-cal-start-phone"
                  className="cal-primary-btn"
                  onClick={() => {
                    setUseVirtualMode(false);
                    resetForStep('zero');
                  }}
                >
                  P{targetSlot} 폰으로 보정 시작
                </button>
              )}
              <button
                id="btn-cal-start-virtual"
                className={liveConnected ? 'cal-secondary-btn' : 'cal-primary-btn'}
                onClick={() => {
                  setUseVirtualMode(true);
                  virtualProvider.setActive(true);
                  resetForStep('zero');
                }}
              >
                가상 폰 · 키보드로 체험
              </button>
            </div>
          </>
        )}

        {step === 'zero' && (
          <>
            <p className="cal-prompt">
              {zeroMeasuring
                ? '그대로 1.5초 동안 움직이지 말고 유지하세요...'
                : '평소 서핑할 때 잡기 편한 각도로 가로로 들고 측정을 시작하세요.'}
            </p>
            <div className="cal-meter-wrap">
              <div className="cal-progress-track">
                <div className="cal-progress-fill" style={{ width: `${Math.round(zeroProgress * 100)}%` }} />
              </div>
              <span className="cal-meter-meta">
                {zeroMeasuring
                  ? `${Math.round(zeroProgress * 100)}%`
                  : `현재 흔들림 ±${zeroJitterDeg.toFixed(1)}° · 추천 데드존 ${draft.deadzoneDeg.toFixed(1)}°`}
              </span>
            </div>
            <div className="cal-cta-row">
              <button
                id="btn-cal-measure-zero"
                className="cal-primary-btn"
                onClick={startZeroMeasurement}
                disabled={zeroMeasuring}
              >
                <RotateCcw size={14} />
                {zeroMeasuring ? '영점 측정 중...' : '1.5초 영점 측정 시작'}
              </button>
              <button className="cal-secondary-btn" onClick={() => resetForStep('roll')}>
                건너뛰기
              </button>
            </div>
          </>
        )}

        {step === 'roll' && (
          <>
            <div className="cal-direction-cue">
              <span className={`cal-dir-arrow ${rollSub === 'left' ? 'pulse' : 'done'}`}>
                <ArrowLeft size={20} />
              </span>
              <p className="cal-prompt compact">
                {rollSub === 'left'
                  ? '왼쪽으로 편하게 기울여 0.5초 유지하세요 (← 키 / 패드)'
                  : '좋아요! 이제 오른쪽으로 기울여 0.5초 유지하세요 (→ 키 / 패드)'}
              </p>
              <span className={`cal-dir-arrow ${rollSub === 'right' ? 'pulse' : ''}`}>
                <ArrowRight size={20} />
              </span>
            </div>
            <div className="cal-meter-wrap">
              <div className="cal-progress-track">
                <div className="cal-progress-fill" style={{ width: `${Math.round(rollHold * 100)}%` }} />
              </div>
              <span className="cal-meter-meta">
                현재 {Math.round(liveRollDeg)}° · 좌 최대 {Math.round(rollLeftPeak)}° / 우 최대 {Math.round(rollRightPeak)}°
              </span>
            </div>
            <div className="cal-cta-row">
              <button className="cal-secondary-btn" onClick={() => resetForStep('roll')}>
                다시 측정
              </button>
              <button className="cal-secondary-btn" onClick={() => resetForStep('pitch')}>
                다음 단계
              </button>
            </div>
          </>
        )}

        {step === 'pitch' && (
          <>
            <div className="cal-direction-cue">
              <span className={`cal-dir-arrow ${pitchSub === 'forward' ? 'pulse' : 'done'}`}>
                <ArrowUp size={20} />
              </span>
              <p className="cal-prompt compact">
                {pitchSub === 'forward'
                  ? '앞으로 살짝 숙여 가속 자세를 유지하세요 (↑ 키 / 패드)'
                  : '좋아요! 이제 몸 쪽으로 살짝 당겨 감속하세요 (↓ 키 / 패드)'}
              </p>
              <span className={`cal-dir-arrow ${pitchSub === 'back' ? 'pulse' : ''}`}>
                <ArrowDown size={20} />
              </span>
            </div>
            <div className="cal-meter-wrap">
              <div className="cal-progress-track">
                <div className="cal-progress-fill" style={{ width: `${Math.round(pitchHold * 100)}%` }} />
              </div>
              <span className="cal-meter-meta">
                현재 {Math.round(livePitchDeg)}° · 앞 {Math.round(pitchFwdPeak)}° / 뒤 {Math.round(pitchBackPeak)}°
              </span>
            </div>
            <div className="cal-cta-row">
              <button className="cal-secondary-btn" onClick={() => resetForStep('pitch')}>
                다시 측정
              </button>
              <button className="cal-secondary-btn" onClick={() => resetForStep('pump')}>
                다음 단계
              </button>
            </div>
          </>
        )}

        {step === 'pump' && (
          <>
            <p className="cal-prompt">
              리듬감 있게 좌우로 <strong>2번</strong> 흔들어 보세요! (또는 폰화면 <b>펌핑</b> / <kbd className="kbd">Q</kbd><kbd className="kbd">E</kbd>)
            </p>
            <div className="cal-meter-wrap">
              <div className="cal-progress-track">
                <div
                  className="cal-progress-fill pump"
                  style={{ width: `${Math.round((pumpSwings / 2) * 100)}%` }}
                />
              </div>
              <span className="cal-meter-meta">
                <Zap size={12} /> 감지 {pumpSwings}/2 · Yaw {Math.round(liveYawDeg)}° · 스윙 폭 {pumpRangeDeg}°
              </span>
            </div>
            <div className="cal-cta-row">
              <button className="cal-secondary-btn" onClick={() => resetForStep('pump')}>
                다시 측정
              </button>
              <button className="cal-secondary-btn" onClick={() => resetForStep('buttons')}>
                다음 단계
              </button>
            </div>
          </>
        )}

        {step === 'buttons' && (
          <>
            <p className="cal-prompt">
              마지막으로 버튼 동작을 한 번씩 눌러 서퍼가 반응하는지 확인하세요.
            </p>
            <div className="cal-check-grid">
              <span className={`cal-check-chip ${crouchChecked ? 'checked' : ''}`}>
                {crouchChecked ? <CheckCircle2 size={15} /> : <Waves size={15} />}
                배럴 자세 (↓ / 배럴)
              </span>
              <span className={`cal-check-chip ${airChecked ? 'checked' : ''}`}>
                {airChecked ? <CheckCircle2 size={15} /> : <Zap size={15} />}
                AIR 점프 (Space / AIR)
              </span>
            </div>
            <div className="cal-cta-row">
              <button
                id="btn-cal-finish-buttons"
                className="cal-primary-btn"
                onClick={() => resetForStep('summary')}
              >
                보정 결과 보기
              </button>
            </div>
          </>
        )}

        {step === 'summary' && (
          <>
            <p className="cal-prompt">
              <strong>P{targetSlot} 맞춤형 보정값</strong>이 준비되었습니다. 바로 적용해 서핑해 보세요!
            </p>
            <div className="cal-summary-grid">
              <div className="cal-summary-item">
                <span>좌우 감도</span>
                <strong>{draft.rollSensitivity.toFixed(2)}×</strong>
              </div>
              <div className="cal-summary-item">
                <span>앞뒤 감도</span>
                <strong>{draft.pitchSensitivity.toFixed(2)}×</strong>
              </div>
              <div className="cal-summary-item">
                <span>데드존</span>
                <strong>{draft.deadzoneDeg.toFixed(1)}°</strong>
              </div>
              <div className="cal-summary-item">
                <span>펌핑 각도</span>
                <strong>{draft.pumpThreshDeg}°</strong>
              </div>
            </div>
            <div className="cal-invert-row">
              <button
                className={`cal-chip-btn ${draft.invertRoll ? 'active' : ''}`}
                onClick={() => setDraft((p) => ({ ...p, invertRoll: !p.invertRoll }))}
              >
                좌우 반전 {draft.invertRoll ? 'ON' : 'OFF'}
              </button>
              <button
                className={`cal-chip-btn ${draft.invertPitch ? 'active' : ''}`}
                onClick={() => setDraft((p) => ({ ...p, invertPitch: !p.invertPitch }))}
              >
                앞뒤 반전 {draft.invertPitch ? 'ON' : 'OFF'}
              </button>
              <button className="cal-chip-btn" onClick={() => resetForStep('zero')}>
                다시 보정
              </button>
            </div>
            <div className="cal-cta-row">
              <button id="btn-cal-apply-play" className="cal-primary-btn" onClick={handleApplyAndPlay}>
                <Play size={14} fill="currentColor" />
                {appliedFlash ? '적용 완료!' : '적용하고 서핑 시작'}
              </button>
              <button id="btn-cal-apply-free" className="cal-secondary-btn" onClick={handleApplyAndFreePractice}>
                적용 & 자유 연습
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
