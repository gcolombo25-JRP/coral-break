import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, RefreshCw, Smartphone, Wifi, X } from 'lucide-react';
import type { RemoteTransportMode } from '../input/IControllerInputProvider';
import { isLocalNetworkHost, type RemoteHubStatus } from '../input/RemoteHub';

interface RemotePairingModalProps {
  status: RemoteHubStatus;
  onClose: () => void;
  onRegeneratePin: () => void;
  onSelectMode: (mode: RemoteTransportMode) => void;
}

export function RemotePairingModal({
  status,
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
      width: 156,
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
      ? '로컬 Wi-Fi (WSS)'
      : status.transport === 'peer'
      ? 'WebRTC 직결 (P2P)'
      : status.transport === 'supabase'
      ? 'Supabase 실시간'
      : '오프라인';

  return (
    <section
      className="overlay-screen remote-modal-backdrop"
      id="remote-pairing-modal"
      role="dialog"
      aria-modal="true"
      aria-label="스마트폰 컨트롤러 연결"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card remote-pairing-card">
        <button
          id="btn-remote-close"
          className="modal-close-btn"
          onClick={onClose}
          aria-label="닫기"
        >
          <X size={18} />
        </button>

        <div className="remote-modal-head">
          <span className="remote-head-icon">
            <Smartphone size={20} />
          </span>
          <div>
            <h2 className="modal-title" style={{ fontSize: 22, margin: 0 }}>
              스마트폰 자이로 컨트롤러
            </h2>
            <p className="modal-sub" style={{ margin: '2px 0 0', fontSize: 13 }}>
              QR 코드를 스캔하거나 PIN을 입력해 무선으로 서핑하세요
            </p>
          </div>
        </div>

        <div className="remote-pairing-body">
          <div className="remote-qr-box">
            <canvas ref={canvasRef} className="remote-qr-canvas" />
            <div className="remote-pin-row">
              <span className="metric-label">PIN</span>
              <span className="remote-pin-code" id="remote-pin-code">
                {status.pin}
              </span>
              <button
                id="btn-remote-regen"
                className="remote-mini-btn"
                onClick={onRegeneratePin}
                title="새 PIN 생성"
                aria-label="새 PIN 생성"
              >
                <RefreshCw size={14} />
              </button>
            </div>
          </div>

          <div className="remote-info-col">
            <div className="remote-status-chip" id="remote-transport-chip">
              <Wifi size={14} color={status.connected ? '#08b3a8' : '#f59e0b'} />
              <span>{transportLabel}</span>
              <span className={`status-dot ${status.connected ? 'online' : ''}`} />
            </div>

            {status.detailMessage && (
              <div className="remote-detail-note">{status.detailMessage}</div>
            )}

            <div className="remote-slots-row" aria-label="컨트롤러 슬롯 상태">
              {[1, 2, 3, 4].map((slot) => {
                const active = status.slots.includes(slot);
                return (
                  <span
                    key={slot}
                    id={`remote-slot-p${slot}`}
                    className={`remote-slot-badge ${active ? 'active' : ''}`}
                  >
                    P{slot} {active ? '연결' : '대기'}
                  </span>
                );
              })}
            </div>

            {lanIps.length > 0 && (
              <label className="remote-field">
                <span>연결 주소 (LAN IP)</span>
                <select
                  value={selectedHost}
                  onChange={(e) => setSelectedHost(e.target.value)}
                  className="remote-select"
                >
                  {lanIps.map((ip) => (
                    <option key={ip} value={`${ip}${portSuffix}`}>
                      {ip}
                      {portSuffix}
                    </option>
                  ))}
                  <option value={location.host}>{location.host} (현재 호스트)</option>
                </select>
              </label>
            )}

            <div className="remote-field">
              <span>중계 모드</span>
              <div className="remote-mode-tabs">
                {(['auto', 'peer', 'ws', 'supabase'] as const).map((mode) => {
                  const disabled = mode === 'supabase' && !status.supabaseAvailable;
                  const label =
                    mode === 'auto'
                      ? '자동'
                      : mode === 'peer'
                      ? 'WebRTC'
                      : mode === 'ws'
                      ? '로컬 Wi-Fi'
                      : 'Supabase';
                  return (
                    <button
                      key={mode}
                      className={`remote-mode-btn ${status.requestedMode === mode ? 'selected' : ''}`}
                      disabled={disabled}
                      onClick={() => onSelectMode(mode)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <button id="btn-remote-copy" className="secondary-btn remote-copy-btn" onClick={handleCopy}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{copied ? '링크 복사됨!' : '컨트롤러 링크 복사'}</span>
            </button>
          </div>
        </div>

        <div className="remote-map-hint">
          <span>
            <b>좌우 기울기</b> 카빙
          </span>
          <span>
            <b>앞뒤 기울기</b> 가속·감속
          </span>
          <span>
            <b>좌우 흔들기</b> 펌핑
          </span>
          <span>
            <b>우측 탭</b> 점프·트릭
          </span>
          <span>
            <b>좌측 홀드</b> 배럴 자세
          </span>
        </div>
      </div>
    </section>
  );
}
