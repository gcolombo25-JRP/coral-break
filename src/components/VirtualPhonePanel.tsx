import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ChevronUp, RotateCcw, Smartphone, Waves, Zap } from 'lucide-react';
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
  isLiveRemote: boolean;
}

const INITIAL_POSE: PoseState = {
  roll: 0,
  pitch: 0,
  yawDeg: 0,
  rollDeg: 0,
  pitchDeg: 0,
  crouch: false,
  pump: false,
  isLiveRemote: false,
};

/**
 * Interactive upper-right 폰화면 (Phone Screen) controller & live posture HUD.
 * Shows both how the landscape phone is held and how the vertical surfboard
 * (nose up) carves/pitches on the wave. Mirrors a connected real smartphone
 * in real time, and lets PC players drag/tap directly to test controls.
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
  const [pose, setPose] = useState<PoseState>(INITIAL_POSE);
  const [springReturn, setSpringReturn] = useState(true);

  // Mirror live real smartphone orientation (~15Hz) without touching the 3D frame loop
  useEffect(() => {
    if (!expanded || !getRemoteProvider) return;
    const id = window.setInterval(() => {
      if (draggingRef.current) return;
      const remote = getRemoteProvider();
      const live = Boolean(remote && remote.isActive());
      if (!live || !remote) {
        setPose((prev) => (prev.isLiveRemote ? { ...prev, isLiveRemote: false, crouch: false, pump: false } : prev));
        return;
      }
      const r = remote.peekLatest();
      const next: PoseState = {
        roll: clamp(r.rollNormalized, -1, 1),
        pitch: clamp(r.pitchNormalized, -1, 1),
        yawDeg: r.yawDeg,
        rollDeg: r.rollDeg,
        pitchDeg: r.pitchDeg,
        crouch: r.crouchHeld,
        pump: r.pumpHeld,
        isLiveRemote: true,
      };
      setPose((prev) => {
        if (
          prev.isLiveRemote === next.isLiveRemote &&
          prev.crouch === next.crouch &&
          prev.pump === next.pump &&
          Math.abs(prev.rollDeg - next.rollDeg) < 0.4 &&
          Math.abs(prev.pitchDeg - next.pitchDeg) < 0.4 &&
          Math.abs(prev.yawDeg - next.yawDeg) < 0.6
        ) {
          return prev;
        }
        return next;
      });
    }, 66);
    return () => window.clearInterval(id);
  }, [expanded, getRemoteProvider]);

  const applyPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = padRef.current;
    if (!el) return;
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

  // Axis-aligned 3D transforms:
  // - Landscape phone silhouette tilts like a two-hand steering wheel (rotateZ roll, rotateX pitch)
  // - Vertical surfboard (nose UP) dips left/right rail via rotateY(roll), leans into carve & yaw via rotateZ
  const phoneFrameTransform = `perspective(130px) rotateX(${14 + pose.pitchDeg * 0.95}deg) rotateZ(${pose.rollDeg * 1.05}deg)`;
  const boardTransform = `perspective(130px) rotateX(${16 + pose.pitchDeg * 1.1}deg) rotateY(${pose.rollDeg * 1.05}deg) rotateZ(${pose.rollDeg * 0.3 - pose.yawDeg * 0.42}deg)`;
  const dotX = pose.roll * 38;
  const dotY = -pose.pitch * 26;

  return (
    <div className="virtual-phone-panel" id="virtual-phone-panel" aria-label="폰화면 컨트롤러">
      <div className="vphone-head">
        <span className="vphone-title">
          <Smartphone size={13} />
          <span>폰화면</span>
          {(pose.isLiveRemote || remoteConnected) && (
            <span className="vphone-live-tag">LIVE</span>
          )}
        </span>
        <div className="vphone-head-actions">
          <button
            className={`vphone-chip-btn ${springReturn ? 'on' : ''}`}
            onClick={() => setSpringReturn((v) => !v)}
            title="손을 떼면 중앙으로 복귀"
          >
            복귀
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

        {/* Directional micro-hints so players instantly see how to tilt/steer */}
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

      {/* Action Buttons (also highlight when pressed on connected real phone) */}
      <div className="vphone-btn-row">
        <button
          id="btn-vphone-crouch"
          className={`vphone-btn ${pose.crouch ? 'active' : ''}`}
          onPointerDown={() => {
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
          className={`vphone-btn pump ${pose.pump ? 'active' : ''}`}
          onPointerDown={() => {
            provider.setActive(true);
            provider.triggerPumpPulse(0.95);
            setPose((prev) => ({ ...prev, yawDeg: prev.yawDeg >= 0 ? -18 : 18 }));
          }}
        >
          <Zap size={12} /> 펌핑
        </button>

        <button
          id="btn-vphone-jump"
          className="vphone-btn air"
          onPointerDown={() => {
            provider.setActive(true);
            provider.triggerAction();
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

