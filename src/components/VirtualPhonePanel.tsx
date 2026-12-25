import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronUp, HelpCircle, Play, RotateCcw, Smartphone, Square, Waves, Zap } from 'lucide-react';
import type { RemoteSlotInputProvider } from '../input/RemoteHub';
import type { VirtualPhoneInputProvider } from '../input/VirtualPhoneInputProvider';

interface VirtualPhonePanelProps {
  provider: VirtualPhoneInputProvider;
  getRemoteProvider?: () => RemoteSlotInputProvider | null;
  remoteConnected?: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
}

interface PoseState {
  roll: number;
  pitch: number;
  yawDeg: number;
  rollDeg: number;
  pitchDeg: number;
  crouch: boolean;
  pump: boolean;
  pumpFlash: boolean;
  airFlash: boolean;
  hasGyro: boolean;
  isLiveRemote: boolean;
  rxCount: number;
  demoStep: string | null;
}

const INITIAL_POSE: PoseState = {
  roll: 0,
  pitch: 0,
  yawDeg: 0,
  rollDeg: 0,
  pitchDeg: 0,
  crouch: false,
  pump: false,
  pumpFlash: false,
  airFlash: false,
  hasGyro: false,
  isLiveRemote: false,
  rxCount: 0,
  demoStep: null,
};

const DEMO_CYCLE_SEC = 7.2;

/**
 * Upper-right 폰화면 (Phone Screen) live monitor & PC virtual controller.
 * 1) When a real smartphone is connected, reflects its live sensor tilt, RX status,
 *    one-shot events (AIR / PUMP), and the exact game actions SurfEngine applies.
 * 2) On PC without a phone, lets players drag/tap directly OR run `시연` (auto-demo)
 *    to see how phone gestures translate into carving, acceleration, barrel tuck, and jumps.
 */
export function VirtualPhonePanel({
  provider,
  getRemoteProvider,
  remoteConnected = false,
  expanded,
  onToggleExpanded,
}: VirtualPhonePanelProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const localAirFlashUntilRef = useRef(0);
  const localPumpFlashUntilRef = useRef(0);
  const demoStartRef = useRef(0);
  const demoLastJumpCycleRef = useRef(-1);
  const demoLastPumpHalfRef = useRef(-1);

  const [pose, setPose] = useState<PoseState>(INITIAL_POSE);
  const [springReturn, setSpringReturn] = useState(true);
  const [demoMode, setDemoMode] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  // Stop demo automatically if a real phone starts sending packets
  useEffect(() => {
    if (!expanded || !getRemoteProvider) return;
    const id = window.setInterval(() => {
      if (draggingRef.current) return;
      const now = performance.now();
      const remote = getRemoteProvider();
      const live = Boolean(remote && remote.isActive(now));
      if (live && demoMode) {
        setDemoMode(false);
      }

      if (!live || !remote) {
        const nextPumpFlash = now < localPumpFlashUntilRef.current;
        const nextAirFlash = now < localAirFlashUntilRef.current;
        setPose((prev) => {
          if (
            !prev.isLiveRemote &&
            prev.pumpFlash === nextPumpFlash &&
            prev.airFlash === nextAirFlash
          ) {
            return prev;
          }
          return {
            ...prev,
            isLiveRemote: false,
            hasGyro: false,
            rxCount: 0,
            pumpFlash: nextPumpFlash,
            airFlash: nextAirFlash,
            crouch: prev.isLiveRemote ? false : prev.crouch,
            pump: prev.isLiveRemote ? false : prev.pump,
          };
        });
        return;
      }

      const r = remote.peekLatest();
      const meta = remote.peekMeta();
      const pumpFlash = meta.lastPumpMs > 0 && now - meta.lastPumpMs < 480;
      const airFlash = meta.lastActionMs > 0 && now - meta.lastActionMs < 480;
      const next: PoseState = {
        roll: clamp(r.rollNormalized, -1, 1),
        pitch: clamp(r.pitchNormalized, -1, 1),
        yawDeg: r.yawDeg,
        rollDeg: r.rollDeg,
        pitchDeg: r.pitchDeg,
        crouch: r.crouchHeld,
        pump: r.pumpHeld,
        pumpFlash,
        airFlash,
        hasGyro: r.hasGyroSignal,
        isLiveRemote: true,
        rxCount: meta.packetCount,
        demoStep: null,
      };
      setPose((prev) => {
        if (
          prev.isLiveRemote === next.isLiveRemote &&
          prev.crouch === next.crouch &&
          prev.pump === next.pump &&
          prev.pumpFlash === next.pumpFlash &&
          prev.airFlash === next.airFlash &&
          prev.hasGyro === next.hasGyro &&
          Math.abs(prev.rollDeg - next.rollDeg) < 0.4 &&
          Math.abs(prev.pitchDeg - next.pitchDeg) < 0.4 &&
          Math.abs(prev.yawDeg - next.yawDeg) < 0.6 &&
          prev.rxCount === next.rxCount
        ) {
          return prev;
        }
        return next;
      });
    }, 66);
    return () => window.clearInterval(id);
  }, [expanded, getRemoteProvider, demoMode]);

  // Interactive auto-demo loop driving VirtualPhoneInputProvider so users can watch real steering
  useEffect(() => {
    if (!demoMode) return;
    demoStartRef.current = performance.now();
    demoLastJumpCycleRef.current = -1;
    demoLastPumpHalfRef.current = -1;
    provider.setActive(true);

    const id = window.setInterval(() => {
      const now = performance.now();
      const elapsedSec = (now - demoStartRef.current) / 1000;
      const cycle = Math.floor(elapsedSec / DEMO_CYCLE_SEC);
      const t = elapsedSec % DEMO_CYCLE_SEC;

      let roll = 0;
      let pitch = 0;
      let yawDeg = 0;
      let crouch = false;
      let pump = false;
      let step = '';

      if (t < 1.5) {
        roll = -0.82 * Math.sin((t / 1.5) * Math.PI);
        step = '① 좌로 기울여 카빙';
      } else if (t < 3.0) {
        roll = 0.82 * Math.sin(((t - 1.5) / 1.5) * Math.PI);
        step = '② 우로 기울여 카빙';
      } else if (t < 4.4) {
        const u = (t - 3.0) / 1.4;
        pitch = 0.78 * Math.sin(u * Math.PI);
        yawDeg = Math.sin(u * Math.PI * 3) * 18;
        pump = true;
        step = '③ 앞으로 숙여 가속 + 펌핑';
        const half = Math.floor(u * 2);
        if (cycle * 10 + half !== demoLastPumpHalfRef.current) {
          demoLastPumpHalfRef.current = cycle * 10 + half;
          provider.triggerPumpPulse(0.88);
          localPumpFlashUntilRef.current = now + 420;
        }
      } else if (t < 5.6) {
        const u = (t - 4.4) / 1.2;
        pitch = -0.68 * Math.sin(u * Math.PI);
        crouch = true;
        step = '④ 뒤로 당겨 감속 + 배럴 자세';
      } else {
        roll = 0.12 * Math.sin((t - 5.6) * 4);
        step = '⑤ AIR 점프!';
        if (t >= 5.75 && cycle !== demoLastJumpCycleRef.current) {
          demoLastJumpCycleRef.current = cycle;
          provider.triggerAction();
          localAirFlashUntilRef.current = now + 520;
        }
      }

      provider.setTilt(roll, pitch);
      provider.setCrouchHeld(crouch);
      provider.setPumpHeld(pump);

      setPose((prev) => ({
        ...prev,
        roll,
        pitch,
        yawDeg,
        rollDeg: roll * 32,
        pitchDeg: pitch * 26,
        crouch,
        pump,
        pumpFlash: now < localPumpFlashUntilRef.current,
        airFlash: now < localAirFlashUntilRef.current,
        isLiveRemote: false,
        demoStep: step,
      }));
    }, 50);

    return () => {
      window.clearInterval(id);
      provider.setCrouchHeld(false);
      provider.setPumpHeld(false);
      provider.setTilt(0, 0);
      setPose((prev) => ({ ...prev, roll: 0, pitch: 0, yawDeg: 0, rollDeg: 0, pitchDeg: 0, crouch: false, pump: false, demoStep: null }));
    };
  }, [demoMode, provider]);

  const stopDemoIfOn = () => {
    if (demoMode) setDemoMode(false);
  };

  const applyPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = padRef.current;
    if (!el) return;
    stopDemoIfOn();
    const rect = el.getBoundingClientRect();
    const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    // Drag up = positive pitch (nose forward / accelerate), drag down = negative (brake / cutback)
    const ny = clamp(1 - ((e.clientY - rect.top) / rect.height) * 2, -1, 1);
    provider.setActive(true);
    provider.setTilt(nx, ny);
    setPose((prev) => ({
      ...prev,
      roll: nx,
      pitch: ny,
      rollDeg: nx * 32,
      pitchDeg: ny * 26,
      isLiveRemote: false,
      demoStep: null,
    }));
  };

  const releasePointer = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (springReturn) {
      provider.setTilt(0, 0);
      setPose((prev) => ({ ...prev, roll: 0, pitch: 0, rollDeg: 0, pitchDeg: 0 }));
    }
  };

  const handleCenter = () => {
    stopDemoIfOn();
    provider.setTilt(0, 0);
    setPose((prev) => ({ ...prev, roll: 0, pitch: 0, yawDeg: 0, rollDeg: 0, pitchDeg: 0 }));
  };

  if (!expanded) {
    return (
      <button
        id="btn-virtual-phone-toggle"
        className={`virtual-phone-pill ${remoteConnected ? 'connected' : ''}`}
        onClick={onToggleExpanded}
        title="폰화면 컨트롤러 열기"
      >
        <Smartphone size={14} />
        <span>폰화면</span>
        {remoteConnected && <span className="status-dot online" />}
      </button>
    );
  }

  // Exact action labels matching SurfEngine.ts thresholds
  const steerLabel =
    pose.roll < -0.05 ? '← 좌 카빙' : pose.roll > 0.05 ? '→ 우 카빙' : '수평 유지';
  const speedLabel =
    pose.pump || pose.pumpFlash
      ? '펌핑!'
      : pose.pitch > 0.32
      ? '▲ 가속'
      : pose.pitch < -0.42
      ? '▼ 감속'
      : null;

  // Axis-aligned 3D transforms:
  // - Landscape phone silhouette tilts like a two-hand steering wheel (rotateZ roll, rotateX pitch)
  // - Vertical surfboard (nose UP) dips left/right rail via rotateY(roll), leans into carve & yaw via rotateZ
  const phoneFrameTransform = `perspective(130px) rotateX(${14 + pose.pitchDeg * 0.95}deg) rotateZ(${pose.rollDeg * 1.05}deg)`;
  const boardTransform = `perspective(130px) rotateX(${16 + pose.pitchDeg * 1.1}deg) rotateY(${pose.rollDeg * 1.05}deg) rotateZ(${pose.rollDeg * 0.3 - pose.yawDeg * 0.42}deg)`;
  const dotX = pose.roll * 38;
  const dotY = -pose.pitch * 26;

  const statusTag = pose.isLiveRemote
    ? pose.hasGyro
      ? { label: 'LIVE', cls: 'live' }
      : { label: '센서대기', cls: 'warn' }
    : remoteConnected
    ? { label: '신호대기', cls: 'warn' }
    : demoMode
    ? { label: '시연중', cls: 'demo' }
    : null;

  return (
    <div className="virtual-phone-panel" id="virtual-phone-panel" aria-label="폰화면 컨트롤러">
      <div className="vphone-head">
        <span className="vphone-title">
          <Smartphone size={13} />
          <span>폰화면</span>
          {statusTag && <span className={`vphone-live-tag ${statusTag.cls}`}>{statusTag.label}</span>}
        </span>
        <div className="vphone-head-actions">
          {!pose.isLiveRemote && (
            <button
              id="btn-vphone-demo"
              className={`vphone-chip-btn ${demoMode ? 'demo-on' : ''}`}
              onClick={() => setDemoMode((v) => !v)}
              title="가상 폰 자동 조작 시연 보기"
            >
              {demoMode ? <Square size={8} fill="currentColor" /> : <Play size={8} fill="currentColor" />}
              <span>{demoMode ? '정지' : '시연'}</span>
            </button>
          )}
          <button
            className={`vphone-chip-btn ${springReturn ? 'on' : ''}`}
            onClick={() => setSpringReturn((v) => !v)}
            title="손을 떼면 중앙으로 복귀"
          >
            복귀
          </button>
          <button
            className="vphone-mini-icon"
            onClick={() => setShowGuide((v) => !v)}
            title="폰 조작법 보기"
            aria-label="폰 조작법"
          >
            <HelpCircle size={11} />
          </button>
          <button className="vphone-mini-icon" onClick={handleCenter} title="영점 초기화" aria-label="영점 초기화">
            <RotateCcw size={11} />
          </button>
          <button
            id="btn-virtual-phone-close"
            className="vphone-mini-icon"
            onClick={onToggleExpanded}
            title="접기"
            aria-label="폰화면 접기"
          >
            <ChevronUp size={13} />
          </button>
        </div>
      </div>

      {/* Interactive Layered Landscape Phone + Vertical Surfboard Tilt Pad */}
      <div
        ref={padRef}
        id="vphone-tilt-pad"
        className="vphone-tilt-pad"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          applyPointer(e);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) applyPointer(e);
        }}
        onPointerUp={releasePointer}
        onPointerCancel={releasePointer}
      >
        <span className="vphone-axis-h" />
        <span className="vphone-axis-v" />

        <span className="vphone-dir top">▲ 가속</span>
        <span className="vphone-dir bottom">▼ 감속</span>
        <span className="vphone-dir left">◀</span>
        <span className="vphone-dir right">▶</span>

        {/* Outer landscape phone silhouette */}
        <div className="vphone-phone-frame" style={{ transform: phoneFrameTransform }} aria-hidden="true">
          <span className="vphone-phone-speaker" />
        </div>

        {/* Inner vertical surfboard (nose UP, vertical stringer stripe) */}
        <div className="vphone-mini-board" style={{ transform: boardTransform }} aria-hidden="true">
          <span className="vphone-board-stripe" />
          <span className="vphone-board-tail-fin" />
        </div>

        <span
          className="vphone-dot"
          style={{ transform: `translate(${dotX}px, ${dotY}px)` }}
        />
        <span className="vphone-readout">
          R {Math.round(pose.rollDeg)}° · P {Math.round(pose.pitchDeg)}°
        </span>
      </div>

      {/* Live Game Reflection Strip: proves phone tilt/buttons map directly to gameplay */}
      <div className="vphone-status-strip" id="vphone-status-strip">
        <span className={`vphone-state-chip ${Math.abs(pose.roll) > 0.05 ? 'on' : ''}`}>
          {pose.demoStep ?? steerLabel}
        </span>
        {!pose.demoStep && speedLabel && (
          <span className="vphone-state-chip speed">{speedLabel}</span>
        )}
        {!pose.demoStep && pose.crouch && <span className="vphone-state-chip barrel">배럴</span>}
        {!pose.demoStep && pose.airFlash && <span className="vphone-state-chip air">AIR!</span>}
        {pose.isLiveRemote && <span className="vphone-rx-count">RX {pose.rxCount}</span>}
      </div>

      {/* Collapsible Quick Phone Control Guide */}
      {showGuide && (
        <div className="vphone-guide-box" id="vphone-guide-box">
          <div>1. 폰을 <b>가로</b>로 편하게 들고 상단 <b>영점</b> 탭</div>
          <div>2. <b>좌/우 기울이기</b> = 카빙 (평평/비스듬 모두 OK)</div>
          <div>3. <b>앞으로 숙이기</b> = 가속 · <b>뒤로 당기기</b> = 감속</div>
          <div>4. <b>좌우 흔들기</b> = 펌핑 · <b>AIR 탭</b> = 점프/플립</div>
        </div>
      )}

      {/* Action Buttons (also flash live when pressed on connected real phone) */}
      <div className="vphone-btn-row">
        <button
          id="btn-vphone-crouch"
          className={`vphone-btn ${pose.crouch ? 'active' : ''}`}
          onPointerDown={() => {
            stopDemoIfOn();
            provider.setActive(true);
            provider.setCrouchHeld(true);
            setPose((prev) => ({ ...prev, crouch: true }));
          }}
          onPointerUp={() => {
            provider.setCrouchHeld(false);
            setPose((prev) => ({ ...prev, crouch: false }));
          }}
          onPointerLeave={() => {
            provider.setCrouchHeld(false);
            setPose((prev) => ({ ...prev, crouch: false }));
          }}
          onPointerCancel={() => {
            provider.setCrouchHeld(false);
            setPose((prev) => ({ ...prev, crouch: false }));
          }}
        >
          <Waves size={12} /> 배럴
        </button>

        <button
          id="btn-vphone-pump"
          className={`vphone-btn pump ${pose.pump || pose.pumpFlash ? 'active' : ''}`}
          onPointerDown={() => {
            stopDemoIfOn();
            provider.setActive(true);
            provider.triggerPumpPulse(0.95);
            localPumpFlashUntilRef.current = performance.now() + 420;
            setPose((prev) => ({
              ...prev,
              pumpFlash: true,
              yawDeg: prev.yawDeg >= 0 ? -18 : 18,
            }));
          }}
        >
          <Zap size={12} /> 펌핑
        </button>

        <button
          id="btn-vphone-jump"
          className={`vphone-btn air ${pose.airFlash ? 'active' : ''}`}
          onPointerDown={() => {
            stopDemoIfOn();
            provider.setActive(true);
            provider.triggerAction();
            localAirFlashUntilRef.current = performance.now() + 460;
            setPose((prev) => ({ ...prev, airFlash: true }));
          }}
        >
          AIR
        </button>
      </div>
    </div>
  );
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}


