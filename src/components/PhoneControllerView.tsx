import { useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import {
  Compass,
  Lock,
  Maximize2,
  RotateCcw,
  Settings,
  Unlock,
  Waves,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  DEFAULT_CALIBRATION,
  loadCalibration,
  saveCalibration,
  type ControllerCalibration,
  type GyroPermissionState,
  type RemoteSensorPacket,
} from '../input/IControllerInputProvider';
import { LocalGyroInputProvider } from '../input/LocalGyroInputProvider';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

interface PhoneControllerViewProps {
  pin: string;
  initialMode?: 'ws' | 'supabase' | 'auto';
}

interface TelemetrySnapshot {
  rollDeg: number;
  pitchDeg: number;
  yawDeg: number;
  rollNormalized: number;
  pitchNormalized: number;
  hasGyro: boolean;
  isPump: boolean;
  isWaggle: boolean;
  txCount: number;
}

const SEND_INTERVAL_MS = 33; // ~30Hz balanced low latency + Supabase free-tier safety

export function PhoneControllerView({ pin, initialMode = 'auto' }: PhoneControllerViewProps) {
  const gyroRef = useRef<LocalGyroInputProvider | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const chRef = useRef<RealtimeChannel | null>(null);
  const calRef = useRef<ControllerCalibration>(DEFAULT_CALIBRATION);

  // Mutable live touch state read inside the RAF send loop (zero re-render lag)
  const crouchRef = useRef(false);
  const pumpHoldRef = useRef(false);
  const pendingActionRef = useRef(false);
  const fallbackCarveRef = useRef(0);
  const playerIdRef = useRef(1);
  const lastSendMsRef = useRef(0);
  const txCountRef = useRef(0);
  const uiTimerRef = useRef(0);
  const pumpFlashRef = useRef(0);
  const unlockTimerRef = useRef<number | null>(null);
  const calSampleTimerRef = useRef<number | null>(null);

  const [cal, setCal] = useState<ControllerCalibration>(() => loadCalibration());
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting'>(
    'connecting'
  );
  const [transport, setTransport] = useState<'ws' | 'supabase'>('ws');
  const [playerId, setPlayerId] = useState(1);
  const [permission, setPermission] = useState<GyroPermissionState>(() => {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return 'unsupported';
    }
    const DOE = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    return typeof DOE.requestPermission === 'function' ? 'unknown' : 'granted';
  });
  const [crouchUi, setCrouchUi] = useState(false);
  const [pumpUi, setPumpUi] = useState(false);
  const [fallbackCarve, setFallbackCarve] = useState(0);
  const [locked, setLocked] = useState(false);
  const [showCal, setShowCal] = useState(false);
  const [calCountdown, setCalCountdown] = useState(false);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>({
    rollDeg: 0,
    pitchDeg: 0,
    yawDeg: 0,
    rollNormalized: 0,
    pitchNormalized: 0,
    hasGyro: false,
    isPump: false,
    isWaggle: false,
    txCount: 0,
  });

  useEffect(() => {
    calRef.current = cal;
    saveCalibration(cal);
  }, [cal]);

  // Keep screen awake while surfing
  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const reqWakeLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          wakeLock = await nav.wakeLock.request('screen');
        }
      } catch {
        // Wake lock unsupported or blocked
      }
    };
    void reqWakeLock();
    const onVis = () => {
      if (document.visibilityState === 'visible') void reqWakeLock();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void wakeLock?.release();
    };
  }, []);

  // Init gyro provider & dual-transport relay
  useEffect(() => {
    const gyro = new LocalGyroInputProvider();
    gyroRef.current = gyro;

    // Non-iOS browsers allow immediate passive listening; iOS requires user gesture click
    const DOE =
      typeof window !== 'undefined' && 'DeviceOrientationEvent' in window
        ? (window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
            requestPermission?: () => Promise<'granted' | 'denied'>;
          })
        : null;
    if (DOE && typeof DOE.requestPermission !== 'function') {
      gyro.startListening();
    }

    let disposed = false;
    let reconnectTimer: number | null = null;

    const connectSupabase = () => {
      if (disposed || !supabase || !isSupabaseConfigured) return;
      setTransport('supabase');
      setConnState('connecting');
      const ch = supabase.channel(`coral-break-remote-${pin}`, {
        config: { broadcast: { self: false, ack: false } },
      });
      chRef.current = ch;
      ch.on('broadcast', { event: 'host_event' }, ({ payload }) => {
        if (payload?.type === 'haptic' && Array.isArray(payload.pattern)) {
          navigator.vibrate?.(payload.pattern);
        }
      }).subscribe((status) => {
        if (chRef.current !== ch) return;
        setConnState(status === 'SUBSCRIBED' ? 'connected' : 'reconnecting');
      });
    };

    const connectWs = (allowFallback: boolean) => {
      if (disposed) return;
      setTransport('ws');
      setConnState('connecting');
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${location.host}/ws-remote?role=controller&pin=${encodeURIComponent(pin)}`;
      let opened = false;

      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.onopen = () => {
          if (wsRef.current !== ws) return;
          opened = true;
          setConnState('connected');
        };

        ws.onmessage = (ev) => {
          if (wsRef.current !== ws) return;
          try {
            const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
            if (msg.type === 'assigned' && typeof msg.playerId === 'number') {
              playerIdRef.current = msg.playerId;
              setPlayerId(msg.playerId);
            } else if (msg.type === 'haptic' && Array.isArray(msg.pattern)) {
              navigator.vibrate?.(msg.pattern as number[]);
            }
          } catch {
            // ignore
          }
        };

        ws.onerror = () => {
          if (wsRef.current !== ws) return;
          if (!opened && allowFallback) {
            ws.close();
            connectSupabase();
          }
        };

        ws.onclose = () => {
          if (wsRef.current !== ws || disposed) return;
          if (!opened && allowFallback) {
            connectSupabase();
            return;
          }
          setConnState('reconnecting');
          reconnectTimer = window.setTimeout(() => connectWs(false), 1800);
        };
      } catch {
        if (allowFallback) connectSupabase();
      }
    };

    const isLikelyLocal =
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(location.hostname);

    if (initialMode === 'supabase') {
      connectSupabase();
    } else if (initialMode === 'ws') {
      connectWs(false);
    } else if (!isLikelyLocal && isSupabaseConfigured) {
      connectSupabase();
    } else {
      connectWs(isSupabaseConfigured);
    }

    // 30Hz throttled sensor transmission loop
    let rafId = 0;
    const loop = (nowMs: number) => {
      rafId = requestAnimationFrame(loop);
      const sample = gyro.sample(nowMs / 1000, calRef.current);

      if (sample.cadence.pulse > 0) {
        pumpFlashRef.current = 0.45;
      }

      if (nowMs - lastSendMsRef.current >= SEND_INTERVAL_MS) {
        lastSendMsRef.current = nowMs;
        const useFallback = !sample.hasGyroSignal && Math.abs(fallbackCarveRef.current) > 0.01;
        const pkt: RemoteSensorPacket = {
          type: 'sensor',
          playerId: playerIdRef.current,
          rollDeg: useFallback ? fallbackCarveRef.current * 28 : sample.rollDeg,
          pitchDeg: sample.pitchDeg,
          yawDeg: sample.yawDeg,
          rollNormalized: useFallback ? fallbackCarveRef.current : sample.rollNormalized,
          pitchNormalized: sample.pitchNormalized,
          crouchHeld: crouchRef.current,
          pumpHeld: pumpHoldRef.current,
          actionTriggered: pendingActionRef.current,
          cadence: { ...sample.cadence },
          hasGyroSignal: sample.hasGyroSignal || useFallback,
          ts: Date.now(),
        };

        let sent = false;
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify(pkt));
          sent = true;
        } else if (chRef.current) {
          void chRef.current.send({ type: 'broadcast', event: 'sensor', payload: pkt });
          sent = true;
        }

        if (sent) {
          pendingActionRef.current = false;
          txCountRef.current += 1;
        }
      }

      // Throttle visual telemetry DOM updates (~15Hz)
      if (nowMs - uiTimerRef.current >= 66) {
        const dtUi = (nowMs - uiTimerRef.current) / 1000;
        uiTimerRef.current = nowMs;
        pumpFlashRef.current = Math.max(0, pumpFlashRef.current - Math.min(dtUi, 0.2));
        setTelemetry({
          rollDeg: sample.hasGyroSignal ? sample.rollDeg : fallbackCarveRef.current * 28,
          pitchDeg: sample.pitchDeg,
          yawDeg: sample.yawDeg,
          rollNormalized: sample.hasGyroSignal ? sample.rollNormalized : fallbackCarveRef.current,
          pitchNormalized: sample.pitchNormalized,
          hasGyro: sample.hasGyroSignal,
          isPump: pumpFlashRef.current > 0 || pumpHoldRef.current,
          isWaggle: sample.cadence.isWaggle,
          txCount: txCountRef.current,
        });
      }
    };
    rafId = requestAnimationFrame(loop);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (reconnectTimer !== null) clearTimeout(reconnectTimer);
      if (calSampleTimerRef.current !== null) clearTimeout(calSampleTimerRef.current);
      if (unlockTimerRef.current !== null) clearTimeout(unlockTimerRef.current);
      gyro.stopListening();
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        old.close();
      }
      if (chRef.current && supabase) {
        const oldCh = chRef.current;
        chRef.current = null;
        void supabase.removeChannel(oldCh);
      }
    };
  }, [pin, initialMode]);

  const handleEnableGyro = async () => {
    const res = await gyroRef.current?.requestPermissionAndStart();
    if (res) setPermission(res);
    navigator.vibrate?.(20);
  };

  const handleLandscapeFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen?.();
      const orientation = window.screen?.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      await orientation?.lock?.('landscape-primary');
    } catch {
      // Orientation lock not supported on all mobile browsers
    }
  };

  const handleQuickZero = () => {
    gyroRef.current?.calibrateZero();
    navigator.vibrate?.([16, 40, 16]);
  };

  const handleStartMultiCal = () => {
    if (calCountdown) return;
    setCalCountdown(true);
    gyroRef.current?.beginMultiSampleCalibration();
    navigator.vibrate?.(15);
    calSampleTimerRef.current = window.setTimeout(() => {
      gyroRef.current?.finishMultiSampleCalibration();
      setCalCountdown(false);
      navigator.vibrate?.([25, 35, 25]);
    }, 1500);
  };

  const triggerJump = () => {
    pendingActionRef.current = true;
    navigator.vibrate?.(18);
  };

  const startUnlockHold = () => {
    unlockTimerRef.current = window.setTimeout(() => {
      setLocked(false);
      navigator.vibrate?.([20, 30, 20]);
    }, 1200);
  };

  const cancelUnlockHold = () => {
    if (unlockTimerRef.current !== null) {
      clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
  };

  const bubbleX = Math.max(-34, Math.min(34, telemetry.rollNormalized * 34));
  const bubbleY = Math.max(-34, Math.min(34, telemetry.pitchNormalized * 34));
  const miniPhoneTransform = `perspective(155px) rotateX(${12 + telemetry.pitchDeg * 1.4}deg) rotateY(${telemetry.yawDeg * 1.15}deg) rotateZ(${telemetry.rollDeg * 1.45}deg)`;

  return (
    <main className="phone-ctrl-root" id="phone-controller">
      {/* Top Status Bar */}
      <header className="phone-ctrl-header">
        <div className="phone-ctrl-status">
          <span className="phone-slot-tag" id="phone-player-slot">
            P{playerId}
          </span>
          <span className={`phone-conn-chip ${connState}`}>
            <Wifi size={13} />
            {connState === 'connected'
              ? transport === 'ws'
                ? 'Wi-Fi 연결'
                : '실시간 연결'
              : connState === 'reconnecting'
              ? '재연결 중'
              : '연결 중'}
          </span>
          <span className="phone-tx-count">PIN {pin} · TX {telemetry.txCount}</span>
        </div>

        <div className="phone-ctrl-actions">
          {locked ? (
            <button
              className="phone-icon-btn locked"
              onPointerDown={startUnlockHold}
              onPointerUp={cancelUnlockHold}
              onPointerLeave={cancelUnlockHold}
              onPointerCancel={cancelUnlockHold}
              title="1.2초 길게 눌러 잠금 해제"
            >
              <Lock size={15} />
              <span>길게 해제</span>
            </button>
          ) : (
            <>
              <button className="phone-icon-btn" onClick={handleQuickZero} aria-label="영점 보정">
                <RotateCcw size={15} />
                <span>영점</span>
              </button>
              <button
                className="phone-icon-btn"
                onClick={handleLandscapeFullscreen}
                aria-label="전체화면 가로 고정"
              >
                <Maximize2 size={15} />
              </button>
              <button
                className="phone-icon-btn"
                onClick={() => setShowCal((v) => !v)}
                aria-label="보정 설정"
              >
                <Settings size={15} />
              </button>
              <button
                className="phone-icon-btn"
                onClick={() => setLocked(true)}
                aria-label="터치 잠금"
              >
                <Unlock size={15} />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main Landscape Gamepad Layout */}
      <div className="phone-ctrl-grid">
        {/* Left Thumb: Barrel Crouch + Pump Assist */}
        <div className="phone-pad-col">
          <button
            id="btn-phone-crouch"
            className={`phone-thumb-btn crouch ${crouchUi ? 'active' : ''}`}
            onPointerDown={() => {
              crouchRef.current = true;
              setCrouchUi(true);
              navigator.vibrate?.(12);
            }}
            onPointerUp={() => {
              crouchRef.current = false;
              setCrouchUi(false);
            }}
            onPointerLeave={() => {
              crouchRef.current = false;
              setCrouchUi(false);
            }}
            onPointerCancel={() => {
              crouchRef.current = false;
              setCrouchUi(false);
            }}
          >
            <Waves size={26} />
            <strong>배럴 자세</strong>
            <span>길게 홀드</span>
          </button>

          <button
            id="btn-phone-pump"
            className={`phone-thumb-btn pump ${pumpUi ? 'active' : ''}`}
            onPointerDown={() => {
              pumpHoldRef.current = true;
              setPumpUi(true);
              navigator.vibrate?.(12);
            }}
            onPointerUp={() => {
              pumpHoldRef.current = false;
              setPumpUi(false);
            }}
            onPointerLeave={() => {
              pumpHoldRef.current = false;
              setPumpUi(false);
            }}
            onPointerCancel={() => {
              pumpHoldRef.current = false;
              setPumpUi(false);
            }}
          >
            <Zap size={20} />
            <strong>펌핑 가속</strong>
          </button>
        </div>

        {/* Center Telemetry: 3D Mini Phone + Bubble Level + Gyro CTA */}
        <div className="phone-center-col">
          <div className="phone-visual-row">
            <div className="mini-phone-wrap" aria-hidden="true">
              <div className="mini-phone-board" style={{ transform: miniPhoneTransform }}>
                <span className="mini-phone-stripe" />
              </div>
              <span className="mini-phone-label">BOARD</span>
            </div>

            <div className="bubble-level" aria-label="기울기 수평계">
              <span className="bubble-ring" />
              <span className="bubble-cross-h" />
              <span className="bubble-cross-v" />
              <span
                className="bubble-dot"
                style={{ transform: `translate(${bubbleX}px, ${bubbleY}px)` }}
              />
            </div>
          </div>

          <div className="phone-readout-row">
            <span>R {telemetry.rollDeg.toFixed(0)}°</span>
            <span>P {telemetry.pitchDeg.toFixed(0)}°</span>
            <span>Y {telemetry.yawDeg.toFixed(0)}°</span>
          </div>

          <div className="phone-feedback-row">
            {telemetry.isPump && <span className="phone-badge pump">PUMP!</span>}
            {telemetry.isWaggle && <span className="phone-badge waggle">WAGGLE!</span>}
            {!telemetry.hasGyro && permission !== 'granted' && (
              <button id="btn-enable-gyro" className="phone-gyro-cta" onClick={handleEnableGyro}>
                <Compass size={16} />
                <span>자이로 센서 켜기</span>
              </button>
            )}
          </div>

          {!telemetry.hasGyro && (
            <div className="phone-fallback-steer">
              <span>터치 카빙 (센서 대기 중)</span>
              <input
                id="slider-fallback-carve"
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={fallbackCarve}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  fallbackCarveRef.current = v;
                  setFallbackCarve(v);
                }}
                onPointerUp={() => {
                  fallbackCarveRef.current = 0;
                  setFallbackCarve(0);
                }}
                onPointerCancel={() => {
                  fallbackCarveRef.current = 0;
                  setFallbackCarve(0);
                }}
              />
            </div>
          )}
        </div>

        {/* Right Thumb: Jump / Air Trick Tap */}
        <div className="phone-pad-col">
          <button id="btn-phone-jump" className="phone-thumb-btn jump" onPointerDown={triggerJump}>
            <span className="jump-big-label">AIR</span>
            <strong>점프 · 트릭</strong>
            <span>탭하여 발동</span>
          </button>
        </div>
      </div>

      {/* Calibration Modal Overlay */}
      {showCal && !locked && (
        <div className="phone-cal-overlay" id="phone-cal-modal">
          <div className="phone-cal-card">
            <div className="phone-cal-head">
              <h3>자이로 보정 & 감도</h3>
              <button className="phone-icon-btn" onClick={() => setShowCal(false)}>
                닫기
              </button>
            </div>

            <button
              className="play-cta"
              style={{ width: '100%', justifyContent: 'center', marginTop: 4, padding: '10px 14px' }}
              onClick={handleStartMultiCal}
              disabled={calCountdown}
            >
              {calCountdown ? '편하게 들고 계세요 (1.5초)...' : '1.5초 정밀 영점 보정'}
            </button>

            <label className="cal-slider-row">
              <span>카빙(Roll) 감도 {cal.rollSensitivity.toFixed(2)}×</span>
              <input
                type="range"
                min={0.6}
                max={2.2}
                step={0.05}
                value={cal.rollSensitivity}
                onChange={(e) => setCal({ ...cal, rollSensitivity: parseFloat(e.target.value) })}
              />
            </label>

            <label className="cal-slider-row">
              <span>앞뒤(Pitch) 감도 {cal.pitchSensitivity.toFixed(2)}×</span>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.05}
                value={cal.pitchSensitivity}
                onChange={(e) => setCal({ ...cal, pitchSensitivity: parseFloat(e.target.value) })}
              />
            </label>

            <label className="cal-slider-row">
              <span>데드존 {cal.deadzoneDeg.toFixed(1)}°</span>
              <input
                type="range"
                min={1}
                max={10}
                step={0.5}
                value={cal.deadzoneDeg}
                onChange={(e) => setCal({ ...cal, deadzoneDeg: parseFloat(e.target.value) })}
              />
            </label>

            <label className="cal-slider-row">
              <span>펌핑 감지 각도 {cal.pumpThreshDeg}°</span>
              <input
                type="range"
                min={8}
                max={28}
                step={1}
                value={cal.pumpThreshDeg}
                onChange={(e) => setCal({ ...cal, pumpThreshDeg: parseInt(e.target.value, 10) })}
              />
            </label>

            <div className="cal-toggle-row">
              <button
                className={`remote-mode-btn ${cal.invertRoll ? 'selected' : ''}`}
                onClick={() => setCal({ ...cal, invertRoll: !cal.invertRoll })}
              >
                좌우 반전
              </button>
              <button
                className={`remote-mode-btn ${cal.invertPitch ? 'selected' : ''}`}
                onClick={() => setCal({ ...cal, invertPitch: !cal.invertPitch })}
              >
                앞뒤 반전
              </button>
              <button
                className={`remote-mode-btn ${cal.invertYaw ? 'selected' : ''}`}
                onClick={() => setCal({ ...cal, invertYaw: !cal.invertYaw })}
              >
                펌핑 반전
              </button>
              <button
                className="remote-mode-btn"
                onClick={() => setCal({ ...DEFAULT_CALIBRATION })}
              >
                초기화
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
