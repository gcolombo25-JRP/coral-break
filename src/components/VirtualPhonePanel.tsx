import { useRef, useState, type PointerEvent } from 'react';
import { ChevronDown, RotateCcw, Smartphone, Waves, Zap } from 'lucide-react';
import type { VirtualPhoneInputProvider } from '../input/VirtualPhoneInputProvider';

interface VirtualPhonePanelProps {
  provider: VirtualPhoneInputProvider;
  expanded: boolean;
  onToggleExpanded: () => void;
}

/**
 * Interactive bottom-left virtual phone controller for PC testing & play.
 * Drag the miniature 3D surfboard/phone pad to tilt Roll (carve) & Pitch (speed/brake),
 * and tap/hold the side buttons for Barrel Crouch, Pump Pulse, and Air Jump!
 */
export function VirtualPhonePanel({
  provider,
  expanded,
  onToggleExpanded,
}: VirtualPhonePanelProps) {
  const padRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [roll, setRoll] = useState(0);
  const [pitch, setPitch] = useState(0);
  const [crouch, setCrouch] = useState(false);
  const [springReturn, setSpringReturn] = useState(true);

  const applyPointer = (e: PointerEvent<HTMLDivElement>) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1));
    // Drag up = positive pitch (nose down / speed), drag down = negative (stall/cutback)
    const ny = Math.max(-1, Math.min(1, 1 - ((e.clientY - rect.top) / rect.height) * 2));
    provider.setActive(true);
    provider.setTilt(nx, ny);
    setRoll(nx);
    setPitch(ny);
  };

  const releasePointer = () => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (springReturn) {
      provider.setTilt(0, 0);
      setRoll(0);
      setPitch(0);
    }
  };

  const handleCenter = () => {
    provider.setTilt(0, 0);
    setRoll(0);
    setPitch(0);
  };

  if (!expanded) {
    return (
      <button
        id="btn-virtual-phone-toggle"
        className="virtual-phone-pill"
        onClick={onToggleExpanded}
        title="좌측 하단 가상 폰 컨트롤러 열기"
      >
        <Smartphone size={15} />
        <span>가상 폰</span>
      </button>
    );
  }

  const miniTransform = `perspective(120px) rotateX(${14 + pitch * 26}deg) rotateZ(${roll * 32}deg)`;
  const dotX = roll * 32;
  const dotY = -pitch * 26;

  return (
    <div className="virtual-phone-panel" id="virtual-phone-panel" aria-label="가상 폰 컨트롤러">
      <div className="vphone-head">
        <span className="vphone-title">
          <Smartphone size={13} /> 가상 폰 조작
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
            <RotateCcw size={12} />
          </button>
          <button
            id="btn-virtual-phone-close"
            className="vphone-mini-icon"
            onClick={onToggleExpanded}
            title="접기"
            aria-label="가상 폰 접기"
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </div>

      {/* Interactive 3D Board / Phone Tilt Pad */}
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
        <div className="vphone-mini-board" style={{ transform: miniTransform }}>
          <span className="vphone-board-stripe" />
        </div>
        <span
          className="vphone-dot"
          style={{ transform: `translate(${dotX}px, ${dotY}px)` }}
        />
        <span className="vphone-readout">
          R {Math.round(roll * 32)}° · P {Math.round(pitch * 26)}°
        </span>
      </div>

      {/* Action Buttons */}
      <div className="vphone-btn-row">
        <button
          id="btn-vphone-crouch"
          className={`vphone-btn ${crouch ? 'active' : ''}`}
          onPointerDown={() => {
            provider.setActive(true);
            provider.setCrouchHeld(true);
            setCrouch(true);
          }}
          onPointerUp={() => {
            provider.setCrouchHeld(false);
            setCrouch(false);
          }}
          onPointerLeave={() => {
            provider.setCrouchHeld(false);
            setCrouch(false);
          }}
          onPointerCancel={() => {
            provider.setCrouchHeld(false);
            setCrouch(false);
          }}
        >
          <Waves size={13} /> 배럴
        </button>

        <button
          id="btn-vphone-pump"
          className="vphone-btn pump"
          onPointerDown={() => {
            provider.setActive(true);
            provider.triggerPumpPulse(0.95);
          }}
        >
          <Zap size={13} /> 펌핑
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
