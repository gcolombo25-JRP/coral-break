import { useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import Peer, { type DataConnection } from 'peerjs';
import {
  Compass,
  Lock,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Settings,
  Unlock,
  Users,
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
import { isLocalNetworkHost, makePeerHostId } from '../input/RemoteHub';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

interface PhoneControllerViewProps {
  pin: string;
  initialMode?: 'ws' | 'peer' | 'supabase' | 'auto';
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

const SEND_INTERVAL_MS = 33; // ~30Hz balanced low latency

function isStandaloneFullscreen(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(document.fullscreenElement) ||
    Boolean(nav.standalone) ||
    window.matchMedia?.('(display-mode: fullscreen)').matches ||
    window.matchMedia?.('(display-mode: standalone)').matches
  );
}

export function PhoneControllerView({ pin, initialMode = 'auto' }: PhoneControllerViewProps) {
  const gyroRef = useRef<LocalGyroInputProvider | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const peerRef = useRef<Peer | null>(null);
  const peerConnRef = useRef<DataConnection | null>(null);
  const chRef = useRef<RealtimeChannel | null>(null);
  const calRef = useRef<ControllerCalibration>(DEFAULT_CALIBRATION);

  // Mutable live touch state read inside the RAF send loop (zero re-render lag)
  const crouchRef = useRef(false);
  const pumpHoldRef = useRef(false);
  const pendingActionRef = useRef(false);
  const pendingCadenceRef = useRef({
    pulse: 0,
    quality: 0,
    isWaggle: false,
    lastIntervalSec: 0,
  });
  const fallbackCarveRef = useRef(0);
  const playerIdRef = useRef(1);
  const lastSendMsRef = useRef(0);
  const txCountRef = useRef(0);
  const uiTimerRef = useRef(0);
  const pumpFlashRef = useRef(0);
  const unlockTimerRef = useRef<number | null>(null);
  const calSampleTimerRef = useRef<number | null>(null);

  const [cal, setCal] = useState<ControllerCalibration>(() => loadCalibration());
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'waiting'>(
    'connecting'
  );
  const [transport, setTransport] = useState<'ws' | 'peer' | 'supabase'>('ws');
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
  const [needsLaunchSplash, setNeedsLaunchSplash] = useState(() => !isStandaloneFullscreen());
  const [isPortrait, setIsPortrait] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight > window.innerWidth * 1.05 : false
  );
  const [hostPhase, setHostPhase] = useState<'title' | 'playing' | 'practice' | 'paused' | 'gameover'>('playing');
  const [calStepLabel, setCalStepLabel] = useState<string | null>(null);
  const [totalRacers, setTotalRacers] = useState(1);
  const [myRank, setMyRank] = useState(1);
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

  // Lock body scrolling & detect portrait orientation so mobile browser chrome collapses cleanly
  useEffect(() => {
    document.documentElement.classList.add('phone-ctrl-active');
    document.body.classList.add('phone-ctrl-active');

    const updateOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth * 1.05);
      // Scroll slightly to nudge older mobile browsers into collapsing address bar
      window.scrollTo(0, 1);
    };
    updateOrientation();
    if (isStandaloneFullscreen()) {
      const orientation = window.screen?.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      void orientation?.lock?.('landscape-primary').catch(() => {});
    }
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);

    return () => {
      document.documentElement.classList.remove('phone-ctrl-active');
      document.body.classList.remove('phone-ctrl-active');
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);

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

  // Init gyro provider & triple-transport relay (WS / PeerJS WebRTC / Supabase)
  useEffect(() => {
    const gyro = new LocalGyroInputProvider();
    gyroRef.current = gyro;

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

    const handleHostEvent = (msg: Record<string, unknown>) => {
      if (msg.type === 'haptic' && Array.isArray(msg.pattern)) {
        navigator.vibrate?.(msg.pattern as number[]);
      } else if (msg.type === 'phase') {
        if (
          msg.phase === 'title' ||
          msg.phase === 'playing' ||
          msg.phase === 'practice' ||
          msg.phase === 'paused' ||
          msg.phase === 'gameover'
        ) {
          setHostPhase(msg.phase);
          if (msg.phase !== 'practice') setCalStepLabel(null);
        }
        if (typeof msg.totalRacers === 'number') setTotalRacers(msg.totalRacers);
        if (typeof msg.rank === 'number') setMyRank(msg.rank);
      } else if (msg.type === 'cal_cmd') {
        const action = msg.calAction;
        if (action === 'step') {
          setCalStepLabel(typeof msg.calLabel === 'string' ? msg.calLabel : null);
        } else if (action === 'stop') {
          setCalStepLabel(null);
          setCalCountdown(false);
          gyro.cancelMultiSampleCalibration();
        } else if (action === 'begin_zero') {
          setCalCountdown(true);
          gyro.beginMultiSampleCalibration();
          navigator.vibrate?.(15);
        } else if (action === 'finish_zero') {
          gyro.finishMultiSampleCalibration();
          setCalCountdown(false);
          navigator.vibrate?.([25, 35, 25]);
        } else if (action === 'apply_cal' && msg.calibration && typeof msg.calibration === 'object') {
          const patch = msg.calibration as Partial<ControllerCalibration>;
          setCal((prev) => ({
            rollSensitivity:
              typeof patch.rollSensitivity === 'number'
                ? Math.max(0.6, Math.min(2.2, patch.rollSensitivity))
                : prev.rollSensitivity,
            pitchSensitivity:
              typeof patch.pitchSensitivity === 'number'
                ? Math.max(0.5, Math.min(2.0, patch.pitchSensitivity))
                : prev.pitchSensitivity,
            deadzoneDeg:
              typeof patch.deadzoneDeg === 'number'
                ? Math.max(1, Math.min(10, patch.deadzoneDeg))
                : prev.deadzoneDeg,
            pumpThreshDeg:
              typeof patch.pumpThreshDeg === 'number'
                ? Math.max(8, Math.min(28, Math.round(patch.pumpThreshDeg)))
                : prev.pumpThreshDeg,
            invertRoll: typeof patch.invertRoll === 'boolean' ? patch.invertRoll : prev.invertRoll,
            invertPitch: typeof patch.invertPitch === 'boolean' ? patch.invertPitch : prev.invertPitch,
            invertYaw: typeof patch.invertYaw === 'boolean' ? patch.invertYaw : prev.invertYaw,
          }));
          navigator.vibrate?.([22, 40, 22]);
        }
      }
    };

    const connectSupabase = () => {
      if (disposed || !supabase || !isSupabaseConfigured) return;
      setTransport('supabase');
      setConnState('connecting');
      const ch = supabase.channel(`coral-break-remote-${pin}`, {
        config: { broadcast: { self: false, ack: false } },
      });
      chRef.current = ch;
      ch.on('broadcast', { event: 'host_event' }, ({ payload }) => {
        if (payload && typeof payload === 'object') {
          handleHostEvent(payload as Record<string, unknown>);
        }
      }).subscribe((status) => {
        if (chRef.current !== ch) return;
        setConnState(status === 'SUBSCRIBED' ? 'connected' : 'reconnecting');
      });
    };

    const connectPeerJs = () => {
      if (disposed) return;
      setTransport('peer');
      setConnState('connecting');
      const hostId = makePeerHostId(pin);

      try {
        const peer = new Peer({ debug: 0 });
        peerRef.current = peer;

        const dialHost = () => {
          if (disposed || peerRef.current !== peer) return;
          const conn = peer.connect(hostId, { reliable: false });
          peerConnRef.current = conn;

          conn.on('open', () => {
            if (peerConnRef.current !== conn) return;
            setConnState('connected');
          });

          conn.on('data', (raw) => {
            if (!raw || typeof raw !== 'object') return;
            const msg = raw as Record<string, unknown>;
            if (msg.type === 'assigned' && typeof msg.playerId === 'number') {
              playerIdRef.current = msg.playerId;
              setPlayerId(msg.playerId);
            } else {
              handleHostEvent(msg);
            }
          });

          conn.on('close', () => {
            if (peerConnRef.current !== conn || disposed) return;
            setConnState('waiting');
            reconnectTimer = window.setTimeout(dialHost, 2200);
          });

          conn.on('error', () => {
            if (peerConnRef.current !== conn || disposed) return;
            setConnState('waiting');
          });
        };

        peer.on('open', dialHost);

        peer.on('error', (err) => {
          if (peerRef.current !== peer || disposed) return;
          if (err.type === 'peer-unavailable') {
            setConnState('waiting');
            if (reconnectTimer !== null) clearTimeout(reconnectTimer);
            reconnectTimer = window.setTimeout(dialHost, 2500);
          } else {
            setConnState('reconnecting');
          }
        });
      } catch {
        setConnState('reconnecting');
      }
    };

    const connectWs = (allowCloudFallback: boolean) => {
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
            } else {
              handleHostEvent(msg);
            }
          } catch {
            // ignore
          }
        };

        ws.onerror = () => {
          if (wsRef.current !== ws) return;
          if (!opened && allowCloudFallback) {
            ws.close();
          }
        };

        ws.onclose = () => {
          if (wsRef.current !== ws || disposed) return;
          if (!opened && allowCloudFallback) {
            if (isSupabaseConfigured) connectSupabase();
            else connectPeerJs();
            return;
          }
          setConnState('reconnecting');
          reconnectTimer = window.setTimeout(() => connectWs(false), 2000);
        };
      } catch {
        if (allowCloudFallback) {
          if (isSupabaseConfigured) connectSupabase();
          else connectPeerJs();
        }
      }
    };

    if (initialMode === 'peer') {
      connectPeerJs();
    } else if (initialMode === 'supabase') {
      connectSupabase();
    } else if (initialMode === 'ws') {
      connectWs(false);
    } else if (!isLocalNetworkHost()) {
      if (isSupabaseConfigured) connectSupabase();
      else connectPeerJs();
    } else {
      connectWs(true);
    }

    // 30Hz throttled sensor transmission loop
    let rafId = 0;
    const loop = (nowMs: number) => {
      rafId = requestAnimationFrame(loop);
      const sample = gyro.sample(nowMs / 1000, calRef.current);

      if (sample.cadence.pulse > 0) {
        pumpFlashRef.current = 0.45;
        if (sample.cadence.pulse >= pendingCadenceRef.current.pulse) {
          pendingCadenceRef.current.pulse = sample.cadence.pulse;
          pendingCadenceRef.current.quality = sample.cadence.quality;
          pendingCadenceRef.current.isWaggle = sample.cadence.isWaggle;
          pendingCadenceRef.current.lastIntervalSec = sample.cadence.lastIntervalSec;
        }
      } else if (sample.cadence.isWaggle) {
        pendingCadenceRef.current.isWaggle = true;
      }

      if (nowMs - lastSendMsRef.current >= SEND_INTERVAL_MS) {
        lastSendMsRef.current = nowMs;
        const useFallback = !sample.hasGyroSignal && Math.abs(fallbackCarveRef.current) > 0.01;
        const latched = pendingCadenceRef.current;
        const pkt: RemoteSensorPacket = {
          type: 'sensor',
          playerId: playerIdRef.current,
          rollDeg: useFallback ? fallbackCarveRef.current * 28 : sample.rollDeg,
          pitchDeg: sample.pitchDeg,
          yawDeg: sample.yawDeg,
          rawRollDeg: useFallback ? fallbackCarveRef.current * 28 : (sample.rawRollDeg ?? sample.rollDeg),
          rawPitchDeg: sample.rawPitchDeg ?? sample.pitchDeg,
          rawYawDeg: sample.rawYawDeg ?? sample.yawDeg,
          rollNormalized: useFallback ? fallbackCarveRef.current : sample.rollNormalized,
          pitchNormalized: sample.pitchNormalized,
          crouchHeld: crouchRef.current,
          pumpHeld: pumpHoldRef.current,
          actionTriggered: pendingActionRef.current,
          cadence: {
            pulse: latched.pulse,
            quality: latched.quality,
            isWaggle: latched.isWaggle || sample.cadence.isWaggle,
            lastIntervalSec: latched.lastIntervalSec || sample.cadence.lastIntervalSec,
          },
          hasGyroSignal: sample.hasGyroSignal || useFallback,
          ts: Date.now(),
        };

        let sent = false;
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify(pkt));
          sent = true;
        } else if (peerConnRef.current?.open) {
          peerConnRef.current.send(pkt);
          sent = true;
        } else if (chRef.current) {
          void chRef.current.send({ type: 'broadcast', event: 'sensor', payload: pkt });
          sent = true;
        }

        if (sent) {
          pendingActionRef.current = false;
          latched.pulse = 0;
          latched.quality = 0;
          latched.isWaggle = false;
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
      if (peerConnRef.current) {
        try {
          peerConnRef.current.close();
        } catch {
          // ignore
        }
        peerConnRef.current = null;
      }
      if (peerRef.current) {
        try {
          peerRef.current.destroy();
        } catch {
          // ignore
        }
        peerRef.current = null;
      }
      if (chRef.current && supabase) {
        const oldCh = chRef.current;
        chRef.current = null;
        void supabase.removeChannel(oldCh);
      }
    };
  }, [pin, initialMode]);

  const requestFullscreenAndLandscape = async () => {
    try {
      const root = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void>;
      };
      if (!document.fullscreenElement) {
        if (root.requestFullscreen) {
          await root.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
        } else if (root.webkitRequestFullscreen) {
          await root.webkitRequestFullscreen();
        }
      }
      const orientation = window.screen?.orientation as ScreenOrientation & {
        lock?: (mode: string) => Promise<void>;
      };
      await orientation?.lock?.('landscape-primary');
    } catch {
      // Orientation lock or fullscreen API may be restricted on iOS Safari
    }
  };

  const handleLaunchFullscreen = async () => {
    await requestFullscreenAndLandscape();
    const res = await gyroRef.current?.requestPermissionAndStart();
    if (res) setPermission(res);
    gyroRef.current?.calibrateZero();
    setNeedsLaunchSplash(false);
    navigator.vibrate?.([18, 30, 18]);
  };

  const handleEnableGyro = async () => {
    const res = await gyroRef.current?.requestPermissionAndStart();
    if (res) setPermission(res);
    navigator.vibrate?.(20);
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
    navigator.vibrate?.(hostPhase === 'gameover' || hostPhase === 'title' ? [22, 35, 22] : 18);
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

  const bubbleX = Math.max(-32, Math.min(32, telemetry.rollNormalized * 32));
  // Match VirtualPhonePanel: forward pitch (+deg, accelerate) moves indicator UP
  const bubbleY = Math.max(-32, Math.min(32, -telemetry.pitchNormalized * 32));
  const phoneFrameTransform = `perspective(155px) rotateX(${14 + telemetry.pitchDeg * 1.1}deg) rotateZ(${telemetry.rollDeg * 1.2}deg)`;
  const miniBoardTransform = `perspective(155px) rotateX(${16 + telemetry.pitchDeg * 1.2}deg) rotateY(${telemetry.rollDeg * 1.15}deg) rotateZ(${telemetry.rollDeg * 0.32 - telemetry.yawDeg * 0.45}deg)`;

  const connLabel =
    connState === 'connected'
      ? transport === 'ws'
        ? 'Wi-Fi 연결'
        : transport === 'peer'
        ? 'WebRTC 연결'
        : '실시간 연결'
      : connState === 'waiting'
      ? 'PC 대기 중'
      : connState === 'reconnecting'
      ? '재연결 중'
      : '연결 중';

  const sendTotalRacers = (next: number) => {
    const clamped = Math.max(1, Math.min(8, Math.round(next)));
    setTotalRacers(clamped);
    const pkt = { type: 'room_config', playerId: playerIdRef.current, totalRacers: clamped };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(pkt));
    } else if (peerConnRef.current?.open) {
      peerConnRef.current.send(pkt);
    } else if (chRef.current) {
      void chRef.current.send({ type: 'broadcast', event: 'room_config', payload: pkt });
    }
    navigator.vibrate?.(14);
  };

  const airBigLabel =
    hostPhase === 'gameover'
      ? '재시작'
      : hostPhase === 'title'
      ? '시작'
      : hostPhase === 'paused'
      ? '계속'
      : 'AIR';
  const airTitle =
    hostPhase === 'gameover'
      ? 'AIR · 다시 서핑'
      : hostPhase === 'title'
      ? 'AIR · 서핑 시작'
      : hostPhase === 'paused'
      ? 'AIR · 계속하기'
      : '점프 · 트릭';
  const airHint =
    hostPhase === 'gameover'
      ? '탭하여 즉시 재시작'
      : hostPhase === 'title'
      ? '탭하여 출발'
      : hostPhase === 'paused'
      ? '탭하여 이어서 타기'
      : '탭하여 발동';

  return (
    <main className="phone-ctrl-root" id="phone-controller">
      {/* Top Status Bar */}
      <header className="phone-ctrl-header">
        <div className="phone-ctrl-status">
          <span className="phone-slot-tag" id="phone-player-slot">
            P{playerId}
          </span>
          <span className={`phone-conn-chip ${connState}`} id="phone-conn-chip">
            <Wifi size={13} />
            {connLabel}
          </span>

          {/* Player count +/- (editable by P1 host; read-only on P2–P8) */}
          {playerId === 1 ? (
            <div className="phone-racer-stepper" id="phone-racer-stepper" aria-label="플레이어 수 설정">
              <Users size={12} />
              <button
                id="btn-phone-racer-minus"
                className="phone-step-btn"
                disabled={totalRacers <= 1}
                onClick={() => sendTotalRacers(totalRacers - 1)}
                aria-label="플레이어 수 감소"
              >
                <Minus size={12} />
              </button>
              <span id="phone-total-racers" className="phone-step-val">
                {totalRacers}명
              </span>
              <button
                id="btn-phone-racer-plus"
                className="phone-step-btn"
                disabled={totalRacers >= 8}
                onClick={() => sendTotalRacers(totalRacers + 1)}
                aria-label="플레이어 수 증가"
              >
                <Plus size={12} />
              </button>
            </div>
          ) : (
            <span className="phone-rank-chip">
              <Users size={11} /> {totalRacers}명
            </span>
          )}

          {totalRacers >= 2 && (
            <span className="phone-rank-chip rank" id="phone-rank-chip">
              {myRank}위/{totalRacers}
            </span>
          )}

          <span className="phone-tx-count">
            PIN {pin} · TX {telemetry.txCount}
          </span>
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
                onClick={requestFullscreenAndLandscape}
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

      {/* Live Calibration Hint Banner (driven by PC Practice Wizard) */}
      {calStepLabel && (
        <div className="phone-cal-banner" id="phone-cal-banner" role="status">
          <Compass size={14} />
          <span>{calCountdown ? '움직이지 말고 1.5초 유지 중...' : calStepLabel}</span>
        </div>
      )}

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
              <div className="mini-phone-stage">
                <div className="mini-phone-frame" style={{ transform: phoneFrameTransform }}>
                  <span className="mini-phone-speaker" />
                </div>
                <div className="mini-phone-board" style={{ transform: miniBoardTransform }}>
                  <span className="mini-phone-stripe" />
                  <span className="mini-phone-tail-fin" />
                </div>
              </div>
              <span className="mini-phone-label">PHONE · BOARD</span>
            </div>

            <div className="bubble-level" aria-label="기울기 수평계">
              <span className="bubble-ring" />
              <span className="bubble-cross-h" />
              <span className="bubble-cross-v" />
              <span className="bubble-dir top">▲</span>
              <span className="bubble-dir bottom">▼</span>
              <span className="bubble-dir left">◀</span>
              <span className="bubble-dir right">▶</span>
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

        {/* Right Thumb: Jump / Air Trick / Restart Tap */}
        <div className="phone-pad-col">
          <button
            id="btn-phone-jump"
            className={`phone-thumb-btn jump ${hostPhase === 'gameover' || hostPhase === 'title' ? 'restart-ready' : ''}`}
            onPointerDown={triggerJump}
          >
            <span className="jump-big-label">{airBigLabel}</span>
            <strong>{airTitle}</strong>
            <span>{airHint}</span>
          </button>
        </div>
      </div>

      {/* 1-Tap Fullscreen + Landscape + Gyro Start Splash */}
      {needsLaunchSplash && (
        <div className="phone-launch-splash" id="phone-fullscreen-splash">
          <div className="phone-launch-inner">
            <div className="phone-launch-icon">
              <Maximize2 size={32} />
            </div>
            <h2>CORAL BREAK 리모컨</h2>
            <p>
              터치 한 번으로 <strong>전체 화면 · 가로 고정 · 자이로 센서</strong>가 동시에 켜집니다
            </p>
            <button
              id="btn-phone-fullscreen-start"
              className="play-cta phone-launch-cta"
              onClick={handleLaunchFullscreen}
            >
              전체 화면으로 시작
            </button>
            <button
              id="btn-phone-skip-fullscreen"
              className="phone-skip-link"
              onClick={() => setNeedsLaunchSplash(false)}
            >
              현재 창에서 계속하기
            </button>
          </div>
        </div>
      )}

      {/* Portrait Rotate Hint */}
      {!needsLaunchSplash && isPortrait && (
        <div className="phone-rotate-hint" id="phone-rotate-hint">
          <RotateCw size={36} />
          <strong>스마트폰을 가로로 돌려주세요</strong>
          <span>가로 모드에서 전체 화면으로 조작할 수 있습니다</span>
        </div>
      )}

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
