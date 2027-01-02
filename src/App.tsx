import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Compass,
  ExternalLink,
  Flame,
  Heart,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Share2,
  Smartphone,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { SurfEngine } from './game/SurfEngine';
import { BOARD_SKINS, MAX_LIVES, WAVE_SETS } from './game/constants';
import { fetchTopScores, submitScore, type ScoreRecord } from './game/leaderboard';
import { isSupabaseConfigured } from './lib/supabase';
import { CalibrationWizard } from './components/CalibrationWizard';
import { RemotePairingModal } from './components/RemotePairingModal';
import { VirtualPhonePanel } from './components/VirtualPhonePanel';
import { SurfRemoteHub, type RemoteHubStatus } from './input/RemoteHub';
import { LocalGyroInputProvider } from './input/LocalGyroInputProvider';
import { VirtualPhoneInputProvider } from './input/VirtualPhoneInputProvider';
import type {
  GyroPermissionState,
  RemoteHostEvent,
  RemoteTransportMode,
} from './input/IControllerInputProvider';
import type { GameHudState } from './types/game';

function isTouchMobile(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(pointer: coarse)').matches ||
    Math.min(window.innerWidth, window.innerHeight) < 620
  );
}

function getInAppBrowserKind(): 'kakao' | 'other' | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/KAKAOTALK/i.test(ua)) return 'kakao';
  if (/NAVER\(|Instagram|FBAN|FBAV|Line\/|wv\)|DaumApps/i.test(ua)) return 'other';
  return null;
}

function openInExternalBrowser(): void {
  if (typeof window === 'undefined') return;
  const url = window.location.href;
  const kind = getInAppBrowserKind();
  if (kind === 'kakao') {
    window.location.href = `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`;
    return;
  }
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) {
    const stripped = url.replace(/^https?:\/\//i, '');
    const scheme = url.startsWith('http://') ? 'http' : 'https';
    window.location.href = `intent://${stripped}#Intent;scheme=${scheme};package=com.android.chrome;end`;
    return;
  }
  // iOS generic in-app browser fallback: copy URL so user can paste into Safari
  void navigator.clipboard?.writeText(url).catch(() => {});
}

async function requestMobileFullscreenAndLandscape(): Promise<void> {
  if (!isTouchMobile()) return;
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
}

const INITIAL_HUD: GameHudState = {
  phase: 'title',
  score: 0,
  bestScore: 0,
  distance: 0,
  speedKph: 30,
  combo: 1,
  lives: MAX_LIVES,
  maxLives: MAX_LIVES,
  waveSet: 1,
  setName: WAVE_SETS[0].name,
  inBarrel: false,
  barrelProgress: 0,
  barrelSubPhase: 'none',
  barrelHoldSeconds: 0,
  barrelCount: 0,
  bestAirCombo: 0,
  shellsCollected: 0,
  isAirborne: false,
  wipeoutFlash: false,
  dropletPulse: false,
  highSpeed: false,
  trickToast: null,
  cameraMode: 'dynamic',
  muted: false,
  boardSkin: 'coral',
  isNewBest: false,
  swellPhase: 'calm',
  swellBoost: 0,
  waveSection: 'peeling',
  inWhitewater: false,
  waveCatchPressure: 0,
  waveFadeAmount: 0,
  totalRacers: 1,
  myRank: 1,
  standings: [],
};

const SECTION_LABELS: Record<GameHudState['waveSection'], string> = {
  forming: '스웰 생성',
  shoulder: '오픈 숄더',
  jacking: '피크 잭업!',
  peeling: '피킹 포켓',
  barrel: '할로우 배럴',
  closeout: '클로즈아웃! 펌핑',
  dissipating: '파도 소멸',
};

const CAMERA_LABELS: Record<GameHudState['cameraMode'], string> = {
  dynamic: '다이나믹',
  barrel: '배럴 캠',
  classic: '클래식',
};

const PRACTICE_CONTROLS = [
  { action: '좌 · 우 카빙', key: '← / → (A · D)', gyro: '좌·우 기울이기 (Roll)' },
  { action: '급변침 스냅', key: 'Shift+←/→ · 더블탭', gyro: '좌↔우 빠른 반전 기울기' },
  { action: '가속 · 펌핑', key: '↑ (W)', gyro: '앞 숙이기 · 수평 흔들기' },
  { action: '배럴 턱(가속) · 감속', key: '↓ (S)', gyro: '배럴 안 웅크려 가속 · 오픈 감속' },
  { action: '점프 · 공중 트릭', key: 'Space · ←→스핀 ↑↓플립', gyro: 'AIR 탭 (급기울기 스핀)' },
  { action: '카메라 · 소리 · 영점', key: 'C · M (Esc 나가기)', gyro: '상단 버튼 · 영점 보정' },
] as const;

export function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<SurfEngine | null>(null);
  const remoteHubRef = useRef<SurfRemoteHub | null>(null);
  const [hud, setHud] = useState<GameHudState>(INITIAL_HUD);
  const [playerName, setPlayerName] = useState<string>('Surfer');
  const [leaderboard, setLeaderboard] = useState<ScoreRecord[]>([]);
  const [scoreStatus, setScoreStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // Auto-open non-blocking QR side dock on desktop start; keep closed by default on mobile
  const [showRemoteModal, setShowRemoteModal] = useState(() => !isTouchMobile());
  const [totalRacers, setTotalRacers] = useState(() => (isTouchMobile() ? 4 : 1));
  const [calTargetSlot, setCalTargetSlot] = useState(1);
  const [showVirtualPhone, setShowVirtualPhone] = useState(() => !isTouchMobile());
  const [showPracticeGuide, setShowPracticeGuide] = useState(() => !isTouchMobile());
  const [inAppKind] = useState<'kakao' | 'other' | null>(() => getInAppBrowserKind());
  const [dismissInAppBanner, setDismissInAppBanner] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [dismissPortraitHint, setDismissPortraitHint] = useState(false);
  const [isMobile, setIsMobile] = useState(() => isTouchMobile());
  const [isMobilePortrait, setIsMobilePortrait] = useState(() =>
    isTouchMobile() ? window.innerHeight > window.innerWidth * 1.05 : false
  );
  const [localGyroProvider] = useState(() => new LocalGyroInputProvider());
  const [localGyroEnabled, setLocalGyroEnabled] = useState(() => isTouchMobile());
  const [localGyroPermission, setLocalGyroPermission] = useState<GyroPermissionState>(() => {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return 'unsupported';
    }
    const DOE = window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    return typeof DOE.requestPermission === 'function' ? 'unknown' : 'granted';
  });
  const [localGyroZeroFlash, setLocalGyroZeroFlash] = useState(false);
  const localGyroZeroTimerRef = useRef<number | null>(null);
  const [virtualProvider] = useState(() => new VirtualPhoneInputProvider());
  const [remoteStatus, setRemoteStatus] = useState<RemoteHubStatus>({
    pin: '----',
    transport: 'offline',
    requestedMode: 'auto',
    connected: false,
    count: 0,
    slots: [],
    supabaseAvailable: isSupabaseConfigured,
  });

  useEffect(() => {
    const updatePortrait = () => {
      const mobile = isTouchMobile();
      setIsMobile(mobile);
      setIsMobilePortrait(mobile ? window.innerHeight > window.innerWidth * 1.05 : false);
      if (mobile) window.scrollTo(0, 1);
    };
    updatePortrait();
    window.addEventListener('resize', updatePortrait);
    window.addEventListener('orientationchange', updatePortrait);
    return () => {
      window.removeEventListener('resize', updatePortrait);
      window.removeEventListener('orientationchange', updatePortrait);
    };
  }, []);

  useEffect(() => {
    if (inAppKind !== 'kakao') return;
    try {
      if (sessionStorage.getItem('coral_kakao_ext_tried')) return;
      sessionStorage.setItem('coral_kakao_ext_tried', '1');
    } catch {
      // sessionStorage may be blocked in restricted webviews
    }
    openInExternalBrowser();
  }, [inAppKind]);

  useEffect(() => {
    return () => {
      if (localGyroZeroTimerRef.current !== null) {
        window.clearTimeout(localGyroZeroTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const engine = new SurfEngine(el, setHud);
    engineRef.current = engine;
    const defaultRacers = isTouchMobile() ? 4 : 1;
    engine.setTotalRacers(defaultRacers);

    const hub = new SurfRemoteHub();
    remoteHubRef.current = hub;
    const unsubscribe = hub.onStatusChange(setRemoteStatus);
    const unsubRoom = hub.onRoomConfigChange((nextCount) => {
      setTotalRacers(nextCount);
      engine.setTotalRacers(nextCount);
    });
    hub.start('auto');
    engine.attachRemoteProvider(hub.slots[0]);
    engine.attachRemoteSlots(hub.slots);
    engine.attachVirtualProvider(virtualProvider);
    engine.attachLocalGyroProvider(localGyroProvider);
    engine.setLocalGyroEnabled(isTouchMobile());

    // On Android Chrome / non-iOS mobile browsers, start listening immediately (no permission dialog)
    const DOE =
      typeof window !== 'undefined' && 'DeviceOrientationEvent' in window
        ? (window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {
            requestPermission?: () => Promise<'granted' | 'denied'>;
          })
        : null;
    if (isTouchMobile() && DOE && typeof DOE.requestPermission !== 'function') {
      localGyroProvider.startListening();
    }

    engine.setOnRemoteStart(() => {
      setScoreStatus('idle');
      engine.startGame();
    });

    return () => {
      unsubscribe();
      unsubRoom();
      localGyroProvider.stopListening();
      engine.setOnRemoteStart(null);
      engine.attachRemoteProvider(null);
      engine.attachRemoteSlots([]);
      engine.attachVirtualProvider(null);
      engine.attachLocalGyroProvider(null);
      hub.dispose();
      remoteHubRef.current = null;
      engine.dispose();
      engineRef.current = null;
    };
  }, [localGyroProvider, virtualProvider]);

  useEffect(() => {
    engineRef.current?.setLocalGyroEnabled(localGyroEnabled);
  }, [localGyroEnabled]);

  // Keep connected phone controllers in sync with phase, totalRacers, and their live rank
  useEffect(() => {
    if (remoteStatus.count <= 0) return;
    const hub = remoteHubRef.current;
    if (!hub) return;
    for (const slotId of remoteStatus.slots) {
      const entry = hud.standings.find((s) => s.id === slotId);
      hub.sendHostEvent({
        type: 'phase',
        playerId: slotId,
        phase: hud.phase,
        totalRacers,
        rank: entry?.rank,
      });
    }
  }, [hud.phase, hud.myRank, hud.standings, remoteStatus.count, remoteStatus.slots, totalRacers]);

  const handleChangeTotalRacers = (next: number) => {
    const clamped = Math.max(1, Math.min(8, Math.round(next)));
    setTotalRacers(clamped);
    engineRef.current?.setTotalRacers(clamped);
    if (remoteStatus.count > 0) {
      remoteHubRef.current?.sendHostEvent({
        type: 'phase',
        phase: hud.phase,
        totalRacers: clamped,
      });
    }
  };

  useEffect(() => {
    if (hud.phase === 'gameover' && isSupabaseConfigured) {
      void fetchTopScores(5).then(setLeaderboard);
    }
  }, [hud.phase]);

  const handleSaveScore = async () => {
    if (!isSupabaseConfigured || scoreStatus === 'saving' || scoreStatus === 'saved') return;
    setScoreStatus('saving');
    const ok = await submitScore({
      playerName,
      score: hud.score,
      distance: hud.distance,
      barrelCount: hud.barrelCount,
      shellsCollected: hud.shellsCollected,
      waveSet: hud.waveSet,
      boardSkin: hud.boardSkin,
    });
    if (ok) {
      setScoreStatus('saved');
      const rows = await fetchTopScores(5);
      setLeaderboard(rows);
    } else {
      setScoreStatus('error');
    }
  };

  const handleStart = () => {
    // Trigger iOS Safari gyro permission synchronously inside user gesture before any await
    if (isTouchMobile() && localGyroEnabled) {
      if (localGyroPermission !== 'granted' && localGyroPermission !== 'unsupported') {
        void localGyroProvider.requestPermissionAndStart().then((res) => {
          setLocalGyroPermission(res);
          if (res === 'granted') engineRef.current?.refreshLocalGyroCalibration();
        });
      } else if (localGyroPermission === 'granted') {
        localGyroProvider.calibrateZero();
      }
      engineRef.current?.refreshLocalGyroCalibration();
    }
    void requestMobileFullscreenAndLandscape();
    setScoreStatus('idle');
    engineRef.current?.startGame();
  };
  const handleToggleLocalGyro = () => {
    if (!localGyroEnabled || (localGyroPermission !== 'granted' && localGyroPermission !== 'unsupported')) {
      setLocalGyroEnabled(true);
      void localGyroProvider.requestPermissionAndStart().then((res) => {
        setLocalGyroPermission(res);
        if (res === 'granted') engineRef.current?.refreshLocalGyroCalibration();
      });
    } else {
      setLocalGyroEnabled(false);
    }
  };
  const handleZeroLocalGyro = () => {
    localGyroProvider.calibrateZero();
    engineRef.current?.refreshLocalGyroCalibration();
    navigator.vibrate?.([16, 35, 16]);
    setLocalGyroZeroFlash(true);
    if (localGyroZeroTimerRef.current !== null) {
      window.clearTimeout(localGyroZeroTimerRef.current);
    }
    localGyroZeroTimerRef.current = window.setTimeout(() => {
      setLocalGyroZeroFlash(false);
    }, 900);
  };
  const localGyroActive =
    isMobile &&
    localGyroEnabled &&
    localGyroPermission !== 'unsupported' &&
    localGyroPermission !== 'denied';
  const handleStartPractice = (slot?: number) => {
    const target = slot ?? remoteStatus.slots[0] ?? 1;
    setCalTargetSlot(target);
    setShowVirtualPhone(!isTouchMobile());
    engineRef.current?.startPractice(target - 1);
  };
  const handleCopyLink = () => {
    const url = typeof window !== 'undefined' ? window.location.href : 'https://coral-break.pages.dev';
    void navigator.clipboard?.writeText(url).catch(() => {});
    setShareCopied(true);
    window.setTimeout(() => setShareCopied(false), 1800);
  };
  const handleShareGame = async () => {
    const url = typeof window !== 'undefined' ? window.location.href : 'https://coral-break.pages.dev';
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'CORAL BREAK — 3D 서핑',
          text: '에메랄드빛 파도와 배럴을 가르는 3D 서핑 게임!',
          url,
        });
        return;
      } catch {
        // User canceled or share sheet unavailable — fall through to copy
      }
    }
    handleCopyLink();
  };
  const handleChangeCalSlot = (slot: number) => {
    setCalTargetSlot(slot);
    engineRef.current?.setPracticeSlot(slot - 1);
  };
  const sendHostEvent = useCallback((evt: RemoteHostEvent) => {
    remoteHubRef.current?.sendHostEvent(evt);
  }, []);
  const getSlotProvider = useCallback(
    (slot: number) => remoteHubRef.current?.slots[slot - 1] ?? null,
    []
  );
  const handlePause = () => engineRef.current?.togglePause();
  const handleHome = () => engineRef.current?.returnToTitle();
  const handleSkin = (id: GameHudState['boardSkin']) => engineRef.current?.setBoardSkin(id);
  const handleCamera = () => engineRef.current?.cycleCameraMode();
  const handleMute = () => engineRef.current?.toggleMute();
  const handleRegeneratePin = () => remoteHubRef.current?.regeneratePin();
  const handleSelectRemoteMode = (mode: RemoteTransportMode) => remoteHubRef.current?.start(mode);

  return (
    <main className="app-root">
      {/* Live 3D Three.js Canvas */}
      <div ref={containerRef} className="game-canvas-wrap" id="surf-canvas-container" />

      {/* Atmospheric Barrel Tint, Speed Lines, Lens Droplets & Wipeout Splash */}
      <div className={`barrel-vignette ${hud.inBarrel && hud.phase === 'playing' ? 'active' : ''}`} />
      <div className={`speed-lines-overlay ${hud.highSpeed && hud.phase === 'playing' ? 'active' : ''}`} />
      <div className={`lens-droplets ${hud.dropletPulse && hud.phase === 'playing' ? 'active' : ''}`} aria-hidden="true">
        <span className="drop d1" />
        <span className="drop d2" />
        <span className="drop d3" />
        <span className="drop d4" />
        <span className="drop d5" />
        <span className="drop d6" />
      </div>
      <div className={`wipeout-flash ${hud.wipeoutFlash ? 'active' : ''}`} />

      {/* Active Gameplay HUD */}
      {hud.phase === 'playing' && (
        <div className="hud-layer" id="game-hud">
          {/* Top Bar */}
          <div className="hud-top">
            <div className="hud-cluster">
              <div className="glass-pill score-pill">
                <span className="metric-label">SCORE</span>
                <span className="score-value" id="hud-score">
                  {hud.score.toLocaleString()}
                </span>
                <div className="score-sub-row">
                  <span className="combo-badge" id="hud-combo">
                    <Flame size={12} /> x{hud.combo}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                    {hud.distance}m
                  </span>
                </div>
              </div>

              <div className="glass-pill set-badge">
                <Waves size={15} color="#08b3a8" />
                <span>SET {hud.waveSet}</span>
                <span className="dot-sep" />
                <span>{hud.setName}</span>
                <span className="dot-sep" />
                <span className={`section-chip ${hud.waveSection}`} id="hud-wave-section">
                  {SECTION_LABELS[hud.waveSection]}
                </span>
              </div>
              {hud.inWhitewater && (
                <div className="whitewater-pill" id="hud-whitewater">
                  화이트워터 · 펌핑(↑)
                </div>
              )}
              {hud.waveCatchPressure > 0.25 && (
                <div className="whitewater-pill danger-pill" id="hud-wave-overtake">
                  파도 덮침 주의! · 가속(↑)
                  <span className="pressure-bar">
                    <span
                      className="pressure-bar-fill"
                      style={{ width: `${Math.round(hud.waveCatchPressure * 100)}%` }}
                    />
                  </span>
                </div>
              )}
              {hud.waveFadeAmount > 0.25 && hud.waveCatchPressure <= 0.25 && (
                <div className="whitewater-pill fade-pill" id="hud-wave-fade">
                  파도가 사그라듭니다 · 펌핑(↑)
                </div>
              )}
            </div>

            <div className="hud-top-right-col">
              <div className="hud-cluster">
                <div className="glass-pill hearts-pill" aria-label={`남은 체력 ${hud.lives}`}>
                  {Array.from({ length: hud.maxLives }).map((_, i) => (
                    <Heart
                      key={i}
                      className={`heart-icon ${i >= hud.lives ? 'lost' : ''}`}
                      fill={i < hud.lives ? '#ff5b5b' : '#9fb8be'}
                      color={i < hud.lives ? '#ff5b5b' : '#9fb8be'}
                    />
                  ))}
                </div>

                {isMobile && (
                  <button
                    id="btn-local-gyro"
                    className={`icon-btn remote-icon-btn local-gyro-btn ${
                      localGyroActive ? 'connected' : 'off'
                    }`}
                    onClick={handleToggleLocalGyro}
                    disabled={localGyroPermission === 'unsupported'}
                    title={
                      localGyroPermission === 'unsupported'
                        ? '자이로 센서 미지원 (터치 버튼 사용)'
                        : localGyroActive
                        ? '자이로 조종 ON (버튼 입력 우선) · 눌러서 끄기'
                        : '자이로 조종 켜기'
                    }
                    aria-label="자이로 조종 토글"
                    aria-pressed={localGyroActive}
                  >
                    <Compass size={18} />
                    {localGyroActive && localGyroPermission === 'granted' && (
                      <span className="remote-dot" />
                    )}
                  </button>
                )}

                <button
                  id="btn-remote"
                  className={`icon-btn remote-icon-btn ${remoteStatus.count > 0 ? 'connected' : ''}`}
                  onClick={() => setShowRemoteModal(true)}
                  title="스마트폰 자이로 컨트롤러 연결"
                  aria-label="스마트폰 컨트롤러"
                >
                  <Smartphone size={18} />
                  {remoteStatus.count > 0 && <span className="remote-dot" />}
                </button>

                <button
                  id="btn-camera"
                  className="icon-btn"
                  onClick={handleCamera}
                  title={`카메라 전환: ${CAMERA_LABELS[hud.cameraMode]} (C)`}
                  aria-label="카메라 전환"
                >
                  <Camera size={18} />
                </button>

                <button
                  id="btn-mute"
                  className="icon-btn"
                  onClick={handleMute}
                  title={hud.muted ? '소리 켜기 (M)' : '음소거 (M)'}
                  aria-label="소리 토글"
                >
                  {hud.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>

                <button
                  id="btn-pause"
                  className="icon-btn"
                  onClick={handlePause}
                  title="일시정지 (P / Esc)"
                  aria-label="일시정지"
                >
                  <Pause size={18} />
                </button>
              </div>

              <VirtualPhonePanel
                provider={virtualProvider}
                getRemoteProvider={() => remoteHubRef.current?.slots[0] ?? null}
                remoteConnected={remoteStatus.count > 0}
                expanded={showVirtualPhone}
                onToggleExpanded={() => setShowVirtualPhone((v) => !v)}
              />
            </div>
          </div>

          {/* Center Barrel Progress, Big Swell & Trick Popups */}
          <div className="hud-center-float">
            {(hud.swellPhase === 'incoming' || hud.swellPhase === 'active') && (
              <div className={`swell-indicator ${hud.swellPhase}`} id="swell-indicator">
                <Waves size={15} />
                <span>
                  {hud.swellPhase === 'incoming' ? 'BIG SWELL 접근 중!' : 'BIG SWELL 라이딩'}
                </span>
              </div>
            )}

            {hud.inBarrel && (
              <div
                className={`barrel-indicator ${hud.barrelSubPhase !== 'none' ? hud.barrelSubPhase : ''}`}
                id="barrel-indicator"
              >
                <Waves size={16} />
                <span className="barrel-title">
                  {hud.barrelSubPhase === 'pinching'
                    ? 'TUBE PINCHING!'
                    : hud.barrelSubPhase === 'reopening'
                    ? 'DOUBLE-UP!'
                    : hud.barrelSubPhase === 'collapsing'
                    ? 'EXIT THE TUBE!'
                    : 'IN THE BARREL'}
                </span>
                {hud.barrelHoldSeconds >= 0.4 && (
                  <span className="barrel-hold-time">{hud.barrelHoldSeconds.toFixed(1)}s</span>
                )}
                <div className="barrel-bar">
                  <div
                    className="barrel-bar-fill"
                    style={{ width: `${Math.round(hud.barrelProgress * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {hud.trickToast && (
              <div className="trick-toast" key={hud.trickToast.id}>
                <Sparkles size={16} color="#ff8c42" />
                <span>{hud.trickToast.label}</span>
                {hud.trickToast.points !== 0 && (
                  <span className={`pts ${hud.trickToast.points < 0 ? 'neg' : ''}`}>
                    {hud.trickToast.points > 0 ? '+' : ''}
                    {hud.trickToast.points.toLocaleString()}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Bottom Bar */}
          <div className="hud-bottom">
            <div className="hud-bottom-left">
              <div className={`key-hint-bar ${hud.distance > 120 ? 'faded' : ''}`}>
                <span className="key-item">
                  <kbd className="kbd">←</kbd>
                  <kbd className="kbd">→</kbd> 카빙 / 스핀
                </span>
                <span className="key-item">
                  <kbd className="kbd">Shift</kbd> / 더블탭 급변침
                </span>
                <span className="key-item">
                  <kbd className="kbd">↑</kbd> 펌핑
                </span>
                <span className="key-item">
                  <kbd className="kbd">↓</kbd> {hud.inBarrel ? '배럴 턱(가속)' : '웅크리기'}
                </span>
                <span className="key-item">
                  <kbd className="kbd">Space</kbd> 점프
                </span>
                <span className="key-item">
                  <kbd className="kbd">C</kbd> {CAMERA_LABELS[hud.cameraMode]}
                </span>
              </div>
            </div>

            {/* Mobile / Touch Controls */}
            <div className="touch-controls">
              <button
                className="touch-btn"
                aria-label="왼쪽 카빙"
                onPointerDown={() => engineRef.current?.setTouchControl('left', true)}
                onPointerUp={() => engineRef.current?.setTouchControl('left', false)}
                onPointerLeave={() => engineRef.current?.setTouchControl('left', false)}
                onPointerCancel={() => engineRef.current?.setTouchControl('left', false)}
              >
                <ChevronLeft size={26} />
              </button>
              <button
                className="touch-btn"
                aria-label="오른쪽 카빙"
                onPointerDown={() => engineRef.current?.setTouchControl('right', true)}
                onPointerUp={() => engineRef.current?.setTouchControl('right', false)}
                onPointerLeave={() => engineRef.current?.setTouchControl('right', false)}
                onPointerCancel={() => engineRef.current?.setTouchControl('right', false)}
              >
                <ChevronRight size={26} />
              </button>
            </div>

            <div className="touch-controls">
              {localGyroActive && (
                <button
                  id="btn-local-gyro-zero"
                  className={`touch-btn gyro-zero-btn ${localGyroZeroFlash ? 'zeroed' : ''}`}
                  aria-label="자이로 영점 보정"
                  onClick={handleZeroLocalGyro}
                >
                  {localGyroZeroFlash ? '완료' : '영점'}
                </button>
              )}
              <button
                id="btn-touch-crouch"
                className={`touch-btn sub-touch-btn ${hud.inBarrel ? 'tuck-active' : ''}`}
                aria-label="웅크리기 및 배럴 턱"
                onPointerDown={() => engineRef.current?.setTouchControl('crouch', true)}
                onPointerUp={() => engineRef.current?.setTouchControl('crouch', false)}
                onPointerLeave={() => engineRef.current?.setTouchControl('crouch', false)}
                onPointerCancel={() => engineRef.current?.setTouchControl('crouch', false)}
              >
                {hud.inBarrel ? '턱+' : '턱'}
              </button>
              <button
                id="btn-touch-pump"
                className="touch-btn sub-touch-btn pump-touch-btn"
                aria-label="펌핑 가속"
                onPointerDown={() => engineRef.current?.setTouchControl('pump', true)}
                onPointerUp={() => engineRef.current?.setTouchControl('pump', false)}
                onPointerLeave={() => engineRef.current?.setTouchControl('pump', false)}
                onPointerCancel={() => engineRef.current?.setTouchControl('pump', false)}
              >
                펌핑
              </button>
              <button
                className="touch-btn jump-btn"
                aria-label="점프"
                onPointerDown={() => engineRef.current?.triggerJump()}
              >
                AIR
              </button>
            </div>

            <div className="glass-pill speed-pill">
              <span className="metric-label">SPEED</span>
              <span className="speed-val">{hud.speedKph}</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ink-muted)' }}>km/h</span>
            </div>
          </div>
        </div>
      )}

      {/* Practice & Guided Calibration Mode */}
      {hud.phase === 'practice' && (
        <div className="hud-layer practice-hud" id="practice-hud">
          <div className="hud-top">
            <div className="hud-cluster">
              <div className="glass-pill set-badge practice-badge" id="practice-mode-pill">
                <Compass size={15} color="#08b3a8" />
                <span>연습장</span>
                <span className="dot-sep" />
                <span>장애물 OFF</span>
              </div>
              {!showPracticeGuide && (
                <button
                  id="btn-practice-guide-open"
                  className="glass-pill practice-guide-open-btn"
                  onClick={() => setShowPracticeGuide(true)}
                >
                  조작방법 보기
                </button>
              )}
            </div>

            <div className="hud-top-right-col">
              <div className="hud-cluster">
                <button
                  id="btn-practice-remote"
                  className={`icon-btn remote-icon-btn ${remoteStatus.count > 0 ? 'connected' : ''}`}
                  onClick={() => setShowRemoteModal((v) => !v)}
                  title="스마트폰 자이로 컨트롤러 연결"
                  aria-label="스마트폰 컨트롤러"
                >
                  <Smartphone size={18} />
                  {remoteStatus.count > 0 && <span className="remote-dot" />}
                </button>
                <button
                  id="btn-practice-camera"
                  className="icon-btn"
                  onClick={handleCamera}
                  title={`카메라 전환: ${CAMERA_LABELS[hud.cameraMode]} (C)`}
                  aria-label="카메라 전환"
                >
                  <Camera size={18} />
                </button>
                <button
                  id="btn-practice-mute"
                  className="icon-btn"
                  onClick={handleMute}
                  title={hud.muted ? '소리 켜기 (M)' : '음소거 (M)'}
                  aria-label="소리 토글"
                >
                  {hud.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
              </div>

              <VirtualPhonePanel
                provider={virtualProvider}
                getRemoteProvider={() => remoteHubRef.current?.slots[calTargetSlot - 1] ?? null}
                remoteConnected={remoteStatus.count > 0}
                expanded={showVirtualPhone}
                onToggleExpanded={() => setShowVirtualPhone((v) => !v)}
              />
            </div>
          </div>

          {showPracticeGuide && (
            <section
              className="practice-controls-guide"
              id="practice-controls-guide"
              aria-label="연습장 조작방법 (키보드 및 자이로스코프)"
            >
              <div className="pcg-head">
                <div className="pcg-title">
                  <span className="pcg-badge kb">키보드</span>
                  <span className="pcg-title-sep">+</span>
                  <span className="pcg-badge gyro">자이로스코프</span>
                  <strong>조작방법</strong>
                </div>
                <button
                  id="btn-practice-guide-close"
                  className="pcg-toggle-btn"
                  onClick={() => setShowPracticeGuide(false)}
                >
                  숨기기
                </button>
              </div>
              <div className="pcg-grid">
                {PRACTICE_CONTROLS.map((item) => (
                  <div className="pcg-item" key={item.action}>
                    <div className="pcg-action">{item.action}</div>
                    <div className="pcg-row">
                      <span className="pcg-tag kb">키</span>
                      <span className="pcg-val">{item.key}</span>
                    </div>
                    <div className="pcg-row">
                      <span className="pcg-tag gyro">폰</span>
                      <span className="pcg-val">{item.gyro}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="hud-center-float practice-toast-zone">
            {hud.trickToast && (
              <div className="trick-toast" key={hud.trickToast.id}>
                <Sparkles size={16} color="#ff8c42" />
                <span>{hud.trickToast.label}</span>
              </div>
            )}
          </div>

          <CalibrationWizard
            connectedSlots={remoteStatus.slots}
            targetSlot={calTargetSlot}
            onChangeTargetSlot={handleChangeCalSlot}
            getSlotProvider={getSlotProvider}
            virtualProvider={virtualProvider}
            sendHostEvent={sendHostEvent}
            onStartGame={handleStart}
            onExit={handleHome}
          />
        </div>
      )}

      {/* Title Screen — floats cleanly over the live 3D emerald wave */}
      {hud.phase === 'title' && (
        <section className="overlay-screen" id="title-screen">
          {inAppKind && !dismissInAppBanner && (
            <div className="inapp-banner" id="inapp-banner" role="status">
              <span className="inapp-banner-text">
                {inAppKind === 'kakao'
                  ? '카톡 브라우저에서는 전체화면이 제한됩니다'
                  : '인앱 브라우저에서는 전체화면이 제한될 수 있습니다'}
              </span>
              <div className="inapp-banner-actions">
                <button
                  id="btn-inapp-open-ext"
                  className="inapp-cta-btn"
                  onClick={openInExternalBrowser}
                >
                  <ExternalLink size={13} />
                  <span>전체화면 브라우저로 열기</span>
                </button>
                <button
                  id="btn-inapp-copy"
                  className="inapp-copy-btn"
                  onClick={handleCopyLink}
                >
                  {shareCopied ? '복사됨' : '링크 복사'}
                </button>
                <button
                  id="btn-inapp-close"
                  className="inapp-close-btn"
                  aria-label="배너 닫기"
                  onClick={() => setDismissInAppBanner(true)}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          <div className="title-hero">
            <h1 className="game-logo">CORAL BREAK</h1>
            <p className="game-subtitle">에메랄드빛 파도와 배럴을 가르는 3D 서핑</p>

            <div className="board-picker" role="radiogroup" aria-label="보드 스킨 선택">
              {BOARD_SKINS.map((skin) => (
                <button
                  key={skin.id}
                  id={`skin-${skin.id}`}
                  className={`board-chip ${hud.boardSkin === skin.id ? 'selected' : ''}`}
                  onClick={() => handleSkin(skin.id)}
                  role="radio"
                  aria-checked={hud.boardSkin === skin.id}
                >
                  <span className="board-swatch" style={{ background: skin.swatch }} />
                  <span>{skin.name}</span>
                </button>
              ))}
            </div>

            <button id="btn-play" className="play-cta" onClick={handleStart}>
              <Play size={22} fill="currentColor" />
              <span>서핑 시작</span>
            </button>

            <div className="title-secondary-row">
              <button
                id="btn-title-remote"
                className="title-remote-btn"
                onClick={() => setShowRemoteModal(true)}
              >
                <Smartphone size={16} />
                <span>
                  {remoteStatus.count > 0
                    ? `폰 컨트롤러 (${remoteStatus.count}대)`
                    : '폰 컨트롤러 연결'}
                </span>
                {remoteStatus.count > 0 && <span className="status-dot online" />}
              </button>

              <button
                id="btn-title-practice"
                className="title-remote-btn practice-entry-btn"
                onClick={() => handleStartPractice()}
              >
                <Compass size={16} />
                <span>연습장 · 센서 보정</span>
              </button>

              <button
                id="btn-title-share"
                className="title-remote-btn"
                onClick={() => void handleShareGame()}
              >
                <Share2 size={16} />
                <span>{shareCopied ? '링크 복사됨' : '공유'}</span>
              </button>
            </div>

            {hud.bestScore > 0 && (
              <div className="title-best">
                <Trophy size={15} color="#ffe47a" />
                <span>최고 기록 {hud.bestScore.toLocaleString()} 점</span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Remote Pairing QR Side Dock (non-blocking, auto-opened on desktop) */}
      {showRemoteModal && (
        <RemotePairingModal
          status={remoteStatus}
          totalRacers={totalRacers}
          inGame={hud.phase === 'playing' || hud.phase === 'practice'}
          onChangeTotalRacers={handleChangeTotalRacers}
          onClose={() => setShowRemoteModal(false)}
          onRegeneratePin={handleRegeneratePin}
          onSelectMode={handleSelectRemoteMode}
        />
      )}

      {/* Live Multi-Racer Standings Strip (only visible during 2–8 player races) */}
      {hud.phase === 'playing' && totalRacers >= 2 && hud.standings.length > 0 && (
        <aside
          className={`live-standings-card ${showRemoteModal ? 'below-dock' : ''}`}
          id="live-standings"
          aria-label="실시간 순위"
        >
          <div className="standings-head">
            <span>순위</span>
            <strong>
              {hud.myRank}위 / {totalRacers}
            </strong>
          </div>
          <ol className="standings-list">
            {hud.standings.map((r) => (
              <li
                key={r.id}
                className={`standings-row ${r.isLocal ? 'me' : ''} ${r.retired ? 'retired' : ''}`}
              >
                <span className="s-rank">{r.rank}</span>
                <span className="s-dot" style={{ background: r.color }} />
                <span className="s-name">{r.label}</span>
                <span className="s-score">
                  {r.retired ? 'OUT' : r.score.toLocaleString()}
                </span>
              </li>
            ))}
          </ol>
        </aside>
      )}

      {/* Pause Modal */}
      {hud.phase === 'paused' && (
        <section className="overlay-screen" id="pause-screen">
          <div className="modal-card">
            <h2 className="modal-title">일시정지</h2>
            <p className="modal-sub">잠시 숨을 고르고 다음 파도를 타볼까요?</p>
            <div className="modal-actions">
              <button id="btn-resume" className="play-cta" style={{ marginTop: 0, justifyContent: 'center' }} onClick={handlePause}>
                <Play size={20} fill="currentColor" />
                <span>계속하기</span>
              </button>
              <button id="btn-pause-restart" className="secondary-btn" onClick={handleStart}>
                처음부터 다시
              </button>
              <button id="btn-pause-practice" className="secondary-btn" onClick={() => handleStartPractice()}>
                연습장 · 센서 보정
              </button>
              <button id="btn-pause-home" className="secondary-btn" onClick={handleHome}>
                타이틀로 돌아가기
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Game Over Summary Card */}
      {hud.phase === 'gameover' && (
        <section className="overlay-screen" id="gameover-screen">
          <div className="modal-card gameover-card">
            <h2 className="modal-title">
              {totalRacers >= 2
                ? `최종 ${hud.myRank}위 / ${totalRacers}명`
                : hud.isNewBest
                ? '🎉 신기록 달성!'
                : '라이딩 종료'}
            </h2>
            <p className="modal-sub">
              {hud.isNewBest
                ? '눈부신 배럴 라이딩이었어요!'
                : `SET ${hud.waveSet} · ${hud.setName}까지 완주했어요`}
            </p>

            <div className="stats-grid">
              <div className="stat-box">
                <div className="metric-label">FINAL SCORE</div>
                <div className="val">{hud.score.toLocaleString()}</div>
              </div>
              <div className="stat-box">
                <div className="metric-label">BEST SCORE</div>
                <div className="val">{hud.bestScore.toLocaleString()}</div>
              </div>
              <div className="stat-box">
                <div className="metric-label">DISTANCE</div>
                <div className="val">{hud.distance}m</div>
              </div>
              <div className="stat-box">
                <div className="metric-label">BARREL CLEAR</div>
                <div className="val">{hud.barrelCount}회</div>
              </div>
            </div>

            {totalRacers >= 2 && hud.standings.length > 0 && (
              <div className="gameover-standings" id="gameover-standings">
                <div className="metric-label" style={{ marginBottom: 6 }}>
                  최종 순위표
                </div>
                <ol className="lb-list" style={{ marginTop: 0 }}>
                  {hud.standings.map((r) => (
                    <li
                      key={r.id}
                      className={`lb-row ${r.isLocal ? 'me' : ''} ${r.retired ? 'retired' : ''}`}
                    >
                      <span className="lb-rank">{r.rank}</span>
                      <span className="s-dot" style={{ background: r.color }} />
                      <span className="lb-name">
                        {r.label}
                        {r.retired && !r.isLocal ? ' (리타이어)' : ''}
                      </span>
                      <span className="lb-dist">{r.distance}m</span>
                      <span className="lb-score">{r.score.toLocaleString()}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {isSupabaseConfigured && (
              <div className="leaderboard-panel">
                <div className="score-submit-row">
                  <input
                    id="input-player-name"
                    className="name-input"
                    type="text"
                    maxLength={20}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="닉네임 (최대 20자)"
                    aria-label="닉네임"
                  />
                  <button
                    id="btn-save-score"
                    className="save-score-btn"
                    onClick={handleSaveScore}
                    disabled={scoreStatus === 'saving' || scoreStatus === 'saved'}
                  >
                    {scoreStatus === 'saved'
                      ? '등록됨'
                      : scoreStatus === 'saving'
                      ? '저장 중...'
                      : '랭킹 등록'}
                  </button>
                </div>
                {scoreStatus === 'error' && (
                  <p className="lb-error">등록에 실패했습니다. 잠시 후 다시 시도해 주세요.</p>
                )}
                {leaderboard.length > 0 && (
                  <ol className="lb-list" aria-label="상위 5위 리더보드">
                    {leaderboard.map((row, idx) => (
                      <li key={row.id} className="lb-row">
                        <span className="lb-rank">{idx + 1}</span>
                        <span className="lb-name">{row.player_name}</span>
                        <span className="lb-score">{row.score.toLocaleString()}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}

            <div className="modal-actions">
              <button id="btn-replay" className="play-cta" style={{ marginTop: 0, justifyContent: 'center' }} onClick={handleStart}>
                <RotateCcw size={20} />
                <span>다시 서핑하기</span>
              </button>
              <button id="btn-gameover-home" className="secondary-btn" onClick={handleHome}>
                보드 바꾸기 / 타이틀
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Mobile Portrait Rotate + 1-Tap Fullscreen Landscape Prompt */}
      {isMobilePortrait && !dismissPortraitHint && (
        <div className="phone-rotate-hint mobile-game-rotate-hint" id="mobile-rotate-hint">
          <RotateCw size={32} />
          <strong>가로 화면으로 즐기세요</strong>
          <span>폰을 가로로 돌리면 전체 화면으로 플레이할 수 있습니다</span>
          <button
            id="btn-mobile-fullscreen-lock"
            className="play-cta mobile-rotate-cta"
            onClick={() => void requestMobileFullscreenAndLandscape()}
          >
            <Maximize2 size={16} />
            <span>가로 전체 화면</span>
          </button>
          <button
            className="phone-skip-link"
            onClick={() => setDismissPortraitHint(true)}
          >
            세로로 계속 보기
          </button>
        </div>
      )}
    </main>
  );
}

export default App;
