import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Minus, Plus, RefreshCw, Smartphone, Users, Wifi, X } from 'lucide-react';
import type { RemoteTransportMode } from '../input/IControllerInputProvider';
import { isLocalNetworkHost, type RemoteHubStatus } from '../input/RemoteHub';

interface RemotePairingModalProps {
  status: RemoteHubStatus;
  totalRacers: number;
  inGame?: boolean;
  onChangeTotalRacers: (next: number) => void;
  onClose: () => void;
  onRegeneratePin: () => void;
  onSelectMode: (mode: RemoteTransportMode) => void;
}

const AI_PREVIEW_SKILLS: Record<number, string[]> = {
  1: ['상'],
  2: ['상', '중'],
  3: ['상', '중', '하'],
  4: ['상', '중', '하', '중'],
  5: ['상', '중', '하', '상', '중'],
  6: ['상', '중', '하', '상', '중', '하'],
  7: ['상', '중', '하', '상', '중', '하', '상'],
};

export function RemotePairingModal({
  status,
  totalRacers,
  inGame = false,
  onChangeTotalRacers,
  onClose,
  onRegeneratePin,
  onSelectMode,
}: RemotePairingModalProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [lanIps, setLanIps] = useState<string[]>([]);
  const [selectedHost, setSelectedHost] = useState<string>(() => location.host);
  const [copied, setCopied] = useState(false);

  // Fetch PC LAN IPv4 addresses from Vite dev/preview relay for QR scanning
  useEffect(() => {
    let active = true;
    if (!isLocalNetworkHost()) return;

    fetch('/api/local-ip', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ips?: string[] } | null) => {
        if (!active || !data?.ips?.length) return;
        setLanIps(data.ips);
        if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
          const port = location.port ? `:${location.port}` : '';
          setSelectedHost(`${data.ips[0]}${port}`);
        }
      })
      .catch(() => {
        // Static cloud hosts won't serve /api/local-ip — ignore cleanly
      });

    return () => {
      active = false;
    };
  }, []);

  const pairingUrl = useMemo(() => {
    const modeQuery =
      status.transport === 'supabase'
        ? '&mode=supabase'
        : status.transport === 'peer'
        ? '&mode=peer'
        : status.transport === 'ws'
        ? '&mode=ws'
        : '';
    return `${location.protocol}//${selectedHost}/?remote=${status.pin}${modeQuery}`;
  }, [selectedHost, status.pin, status.transport]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    void QRCode.toCanvas(canvas, pairingUrl, {
      width: 118,
      margin: 1,
      color: { dark: '#0b3a48', light: '#ffffff' },
    });
  }, [pairingUrl]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pairingUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Fallback ignored on restricted clipboards
    }
  };

  const portSuffix = location.port ? `:${location.port}` : '';
  const transportLabel =
    status.transport === 'ws'
      ? 'Wi-Fi (WSS)'
      : status.transport === 'peer'
      ? 'WebRTC 직결'
      : status.transport === 'supabase'
      ? 'Supabase'
      : '오프라인';

  const aiPattern = AI_PREVIEW_SKILLS[Math.max(1, totalRacers - 1)] ?? AI_PREVIEW_SKILLS[7];

  return (
    <aside
      className={`remote-side-dock ${inGame ? 'in-game' : 'on-title'}`}
      id="remote-pairing-modal"
      role="region"
      aria-label="스마트폰 컨트롤러 연결 및 인원 설정"
    >
      <div className="remote-dock-head">
        <div className="remote-dock-title">
          <span className="remote-head-icon sm">
            <Smartphone size={14} />
          </span>
          <div>
            <strong>QR 폰 연결</strong>
            <span className={`remote-dock-status ${status.connected ? 'online' : ''}`}>
              <Wifi size={10} /> {transportLabel}
            </span>
          </div>
        </div>
        <button
          id="btn-remote-close"
          className="modal-close-btn sm"
          onClick={onClose}
          aria-label="QR 창 닫기"
        >
          <X size={14} />
        </button>
      </div>

      {/* Player count +/- selector (default 1, max 8) */}
      <div className="remote-racer-bar">
        <span className="remote-racer-label">
          <Users size={13} /> 인원
        </span>
        <div className="remote-stepper">
          <button
            id="btn-racer-minus"
            className="stepper-btn"
            disabled={totalRacers <= 1}
            onClick={() => onChangeTotalRacers(Math.max(1, totalRacers - 1))}
            aria-label="플레이어 수 감소"
          >
            <Minus size={13} />
          </button>
          <span id="remote-total-racers" className="stepper-val">
            {totalRacers}명
          </span>
          <button
            id="btn-racer-plus"
            className="stepper-btn"
            disabled={totalRacers >= 8}
            onClick={() => onChangeTotalRacers(Math.min(8, totalRacers + 1))}
            aria-label="플레이어 수 증가"
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      <div className="remote-dock-qr-row">
        <div className="remote-qr-box sm">
          <canvas ref={canvasRef} className="remote-qr-canvas" />
          <div className="remote-pin-row">
            <span className="metric-label">PIN</span>
            <span className="remote-pin-code sm" id="remote-pin-code">
              {status.pin}
            </span>
            <button
              id="btn-remote-regen"
              className="remote-mini-btn sm"
              onClick={onRegeneratePin}
              title="새 PIN 생성"
              aria-label="새 PIN 생성"
            >
              <RefreshCw size={11} />
            </button>
          </div>
        </div>

        <div className="remote-dock-side">
          <div className="remote-slots-grid-8" aria-label="컨트롤러 슬롯 상태">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((slot) => {
              const active = status.slots.includes(slot);
              const inRace = slot <= totalRacers;
              const isLocalSlot = slot === 1;
              const aiLabel = slot >= 2 && inRace ? `AI·${aiPattern[(slot - 2) % aiPattern.length]}` : '대기';
              return (
                <span
                  key={slot}
                  id={`remote-slot-p${slot}`}
                  className={`remote-slot-badge sm ${active ? 'active' : inRace ? (isLocalSlot ? 'local' : 'ai') : 'off'}`}
                >
                  P{slot}{' '}
                  {active ? '연결' : isLocalSlot ? '나' : inRace ? aiLabel : '-'}
                </span>
              );
            })}
          </div>

          <button id="btn-remote-copy" className="secondary-btn remote-copy-btn sm" onClick={handleCopy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? '복사됨!' : '링크 복사'}</span>
          </button>
        </div>
      </div>

      {status.detailMessage && <div className="remote-detail-note sm">{status.detailMessage}</div>}

      {lanIps.length > 0 && (
        <select
          value={selectedHost}
          onChange={(e) => setSelectedHost(e.target.value)}
          className="remote-select sm"
          aria-label="연결 주소 선택"
        >
          {lanIps.map((ip) => (
            <option key={ip} value={`${ip}${portSuffix}`}>
              {ip}
              {portSuffix}
            </option>
          ))}
          <option value={location.host}>{location.host}</option>
        </select>
      )}

      <div className="remote-mode-tabs sm">
        {(['auto', 'peer', 'ws', 'supabase'] as const).map((mode) => {
          const disabled = mode === 'supabase' && !status.supabaseAvailable;
          const label =
            mode === 'auto' ? '자동' : mode === 'peer' ? 'WebRTC' : mode === 'ws' ? 'Wi-Fi' : 'DB';
          return (
            <button
              key={mode}
              className={`remote-mode-btn sm ${status.requestedMode === mode ? 'selected' : ''}`}
              disabled={disabled}
              onClick={() => onSelectMode(mode)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </aside>
  );
}

