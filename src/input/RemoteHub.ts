import type { RealtimeChannel } from '@supabase/supabase-js';
import Peer, { type DataConnection } from 'peerjs';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  createEmptyControllerInput,
  type ControllerInput,
  type RemoteHostEvent,
  type RemoteSensorPacket,
  type RemoteTransportMode,
} from './IControllerInputProvider';

export type ActiveRemoteTransport = 'ws' | 'peer' | 'supabase' | 'offline';

export interface RemoteHubStatus {
  pin: string;
  transport: ActiveRemoteTransport;
  requestedMode: RemoteTransportMode;
  connected: boolean;
  count: number;
  slots: number[];
  supabaseAvailable: boolean;
  detailMessage?: string;
}

type StatusListener = (status: RemoteHubStatus) => void;

const PIN_STORAGE_KEY = 'coral_break_remote_pin_v1';

export function makePeerHostId(pin: string): string {
  return `coral-break-host-${pin.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
}

export function getOrCreateRemotePin(forceNew = false): string {
  try {
    if (!forceNew) {
      const saved = sessionStorage.getItem(PIN_STORAGE_KEY);
      if (saved && /^\d{4}$/.test(saved)) return saved;
    }
    const next = String(1000 + Math.floor(Math.random() * 9000));
    sessionStorage.setItem(PIN_STORAGE_KEY, next);
    return next;
  } catch {
    return String(1000 + Math.floor(Math.random() * 9000));
  }
}

export function isLocalNetworkHost(): boolean {
  const h = location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
  );
}

/**
 * Buffers one-shot controller events (`actionTriggered`, `cadence.pulse`) so that
 * a 30Hz phone sender never double-fires on 60–120fps PC frames.
 * Zero per-frame GC allocation during `sample()`.
 */
export interface RemoteSlotMeta {
  lastPacketMs: number;
  lastActionMs: number;
  lastPumpMs: number;
  packetCount: number;
}

export class RemoteSlotInputProvider {
  private readonly latest: ControllerInput = createEmptyControllerInput('granted');
  private readonly output: ControllerInput = createEmptyControllerInput('granted');
  private readonly meta: RemoteSlotMeta = {
    lastPacketMs: 0,
    lastActionMs: 0,
    lastPumpMs: 0,
    packetCount: 0,
  };
  private pendingAction = false;
  private pendingPulse = 0;
  private lastPacketMs = 0;

  public isActive(nowMs = performance.now()): boolean {
    return this.lastPacketMs > 0 && nowMs - this.lastPacketMs < 2500;
  }

  public ingestPacket(msg: RemoteSensorPacket): void {
    const now = performance.now();
    this.lastPacketMs = now;
    this.meta.lastPacketMs = now;
    this.meta.packetCount += 1;
    if (msg.actionTriggered) {
      this.pendingAction = true;
      this.meta.lastActionMs = now;
    }
    const pulse = msg.cadence?.pulse ?? 0;
    if (pulse > 0) {
      if (pulse > this.pendingPulse) this.pendingPulse = pulse;
      if (!msg.cadence?.isWaggle) this.meta.lastPumpMs = now;
    }

    // Never persist one-shot triggers inside `latest`!
    this.latest.rollDeg = Number.isFinite(msg.rollDeg) ? msg.rollDeg : 0;
    this.latest.yawDeg = Number.isFinite(msg.yawDeg) ? msg.yawDeg : 0;
    this.latest.pitchDeg = Number.isFinite(msg.pitchDeg) ? msg.pitchDeg : 0;
    this.latest.rawRollDeg = Number.isFinite(msg.rawRollDeg) ? msg.rawRollDeg : this.latest.rollDeg;
    this.latest.rawPitchDeg = Number.isFinite(msg.rawPitchDeg) ? msg.rawPitchDeg : this.latest.pitchDeg;
    this.latest.rawYawDeg = Number.isFinite(msg.rawYawDeg) ? msg.rawYawDeg : this.latest.yawDeg;
    this.latest.rollNormalized = Number.isFinite(msg.rollNormalized) ? msg.rollNormalized : 0;
    this.latest.pitchNormalized = Number.isFinite(msg.pitchNormalized) ? msg.pitchNormalized : 0;
    this.latest.crouchHeld = Boolean(msg.crouchHeld);
    this.latest.pumpHeld = Boolean(msg.pumpHeld);
    this.latest.actionTriggered = false;
    this.latest.hasGyroSignal = Boolean(msg.hasGyroSignal);
    this.latest.cadence.pulse = 0;
    this.latest.cadence.quality = msg.cadence?.quality ?? 0;
    this.latest.cadence.isWaggle = Boolean(msg.cadence?.isWaggle);
    this.latest.cadence.lastIntervalSec = msg.cadence?.lastIntervalSec ?? 0;
  }

  public sample(): ControllerInput {
    this.output.rollDeg = this.latest.rollDeg;
    this.output.yawDeg = this.latest.yawDeg;
    this.output.pitchDeg = this.latest.pitchDeg;
    this.output.rawRollDeg = this.latest.rawRollDeg;
    this.output.rawPitchDeg = this.latest.rawPitchDeg;
    this.output.rawYawDeg = this.latest.rawYawDeg;
    this.output.rollNormalized = this.latest.rollNormalized;
    this.output.pitchNormalized = this.latest.pitchNormalized;
    this.output.crouchHeld = this.latest.crouchHeld;
    this.output.pumpHeld = this.latest.pumpHeld;
    this.output.actionTriggered = this.pendingAction;
    this.output.hasGyroSignal = this.latest.hasGyroSignal;
    this.output.permissionState = this.latest.permissionState;
    this.output.cadence.pulse = this.pendingPulse;
    this.output.cadence.quality = this.latest.cadence.quality;
    this.output.cadence.isWaggle = this.latest.cadence.isWaggle;
    this.output.cadence.lastIntervalSec = this.latest.cadence.lastIntervalSec;

    this.pendingAction = false;
    this.pendingPulse = 0;
    return this.output;
  }

  /** Zero-allocation read of the latest remote pose without consuming one-shot events. */
  public peekLatest(): Readonly<ControllerInput> {
    return this.latest;
  }

  /** Zero-allocation read of packet arrival and one-shot action timestamps for UI monitoring. */
  public peekMeta(): Readonly<RemoteSlotMeta> {
    return this.meta;
  }

  public reset(): void {
    this.pendingAction = false;
    this.pendingPulse = 0;
    this.lastPacketMs = 0;
    this.meta.lastPacketMs = 0;
    this.meta.lastActionMs = 0;
    this.meta.lastPumpMs = 0;
    this.meta.packetCount = 0;
    this.latest.rollNormalized = 0;
    this.latest.pitchNormalized = 0;
    this.latest.crouchHeld = false;
    this.latest.pumpHeld = false;
    this.latest.actionTriggered = false;
    this.latest.cadence.pulse = 0;
  }
}

/**
 * Triple-transport PC Host hub routing P1–P8 phone controllers:
 * - Local LAN: Vite `/ws-remote` WebSocket relay (zero-setup same Wi-Fi)
 * - Zero-config Cloud: PeerJS WebRTC direct P2P (works on Cloudflare Pages with ZERO env vars!)
 * - Optional Cloud: Supabase Realtime Broadcast (`coral-break-remote-${pin}`) when configured
 */
export const MAX_REMOTE_SLOTS = 8;

type RoomConfigListener = (totalRacers: number) => void;

export class SurfRemoteHub {
  public readonly slots: RemoteSlotInputProvider[] = Array.from(
    { length: MAX_REMOTE_SLOTS },
    () => new RemoteSlotInputProvider()
  );

  private pin: string;
  private requestedMode: RemoteTransportMode = 'auto';
  private activeTransport: ActiveRemoteTransport = 'offline';
  private connected = false;
  private connectedSlots: number[] = [];
  private detailMessage = '';

  private ws: WebSocket | null = null;
  private peer: Peer | null = null;
  private peerConns = new Map<number, DataConnection>();
  private channel: RealtimeChannel | null = null;
  private supabaseSlotSeen = new Map<number, number>();
  private pruneTimer: number | null = null;
  private disposed = false;
  private listeners = new Set<StatusListener>();
  private roomConfigListeners = new Set<RoomConfigListener>();

  constructor(pin = getOrCreateRemotePin()) {
    this.pin = pin;
  }

  public onRoomConfigChange(listener: RoomConfigListener): () => void {
    this.roomConfigListeners.add(listener);
    return () => {
      this.roomConfigListeners.delete(listener);
    };
  }

  private emitRoomConfig(totalRacers: number): void {
    const clamped = Math.max(1, Math.min(MAX_REMOTE_SLOTS, Math.round(totalRacers)));
    for (const cb of this.roomConfigListeners) cb(clamped);
  }

  public getStatus(): RemoteHubStatus {
    return {
      pin: this.pin,
      transport: this.activeTransport,
      requestedMode: this.requestedMode,
      connected: this.connected,
      count: this.connectedSlots.length,
      slots: [...this.connectedSlots],
      supabaseAvailable: isSupabaseConfigured,
      detailMessage: this.detailMessage || undefined,
    };
  }

  public onStatusChange(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public start(mode: RemoteTransportMode = 'auto'): void {
    this.requestedMode = mode;
    this.detailMessage = '';
    this.teardownConnections();
    if (this.disposed) return;

    if (mode === 'peer') {
      this.startPeerJs();
      return;
    }

    if (mode === 'supabase') {
      this.startSupabase();
      return;
    }

    if (mode === 'ws') {
      this.startWebSocket(false);
      return;
    }

    // Auto mode:
    // - On local dev/LAN: try /ws-remote first; fallback -> Supabase (if configured) -> PeerJS WebRTC
    // - On static cloud hosts (e.g. pages.dev): Supabase (if configured) -> PeerJS WebRTC P2P
    if (isLocalNetworkHost()) {
      this.startWebSocket(true);
    } else if (isSupabaseConfigured) {
      this.startSupabase();
    } else {
      this.startPeerJs();
    }
  }

  public regeneratePin(): string {
    this.pin = getOrCreateRemotePin(true);
    for (const s of this.slots) s.reset();
    this.connectedSlots = [];
    this.supabaseSlotSeen.clear();
    this.start(this.requestedMode);
    return this.pin;
  }

  public sendHostEvent(evt: RemoteHostEvent): void {
    if (this.activeTransport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(evt));
    } else if (this.activeTransport === 'peer') {
      if (evt.playerId && evt.playerId > 0) {
        const c = this.peerConns.get(evt.playerId);
        if (c?.open) c.send(evt);
      } else {
        for (const c of this.peerConns.values()) {
          if (c.open) c.send(evt);
        }
      }
    } else if (this.activeTransport === 'supabase' && this.channel) {
      void this.channel.send({ type: 'broadcast', event: 'host_event', payload: evt });
    }
  }

  private startWebSocket(allowFallback: boolean): void {
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${wsProto}//${location.host}/ws-remote?role=host&pin=${encodeURIComponent(this.pin)}`;
    let opened = false;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      this.activeTransport = 'ws';
      this.connected = false;
      this.detailMessage = '로컬 Wi-Fi 중계 연결 중...';
      this.emitStatus();

      ws.onopen = () => {
        if (this.ws !== ws) return;
        opened = true;
        this.connected = true;
        this.detailMessage = '';
        this.emitStatus();
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws) return;
        try {
          const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          if (msg.type === 'status' && Array.isArray(msg.slots)) {
            this.connectedSlots = msg.slots.filter((n): n is number => typeof n === 'number');
            this.emitStatus();
          } else if (msg.type === 'sensor') {
            const pId = typeof msg.playerId === 'number' ? msg.playerId : 1;
            const slotIdx = Math.max(0, Math.min(MAX_REMOTE_SLOTS - 1, pId - 1));
            this.slots[slotIdx].ingestPacket(msg as unknown as RemoteSensorPacket);
          } else if (msg.type === 'room_config') {
            const pId = typeof msg.playerId === 'number' ? msg.playerId : 0;
            if (pId === 1 && typeof msg.totalRacers === 'number') {
              this.emitRoomConfig(msg.totalRacers);
            }
          }
        } catch {
          // Ignore malformed packet
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws || opened || !allowFallback) return;
        this.fallbackToCloud();
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.connected = false;
        this.connectedSlots = [];
        if (!opened && allowFallback) {
          this.fallbackToCloud();
        } else {
          this.activeTransport = 'offline';
          this.detailMessage = '로컬 중계 연결이 끊겼습니다.';
          this.emitStatus();
        }
      };
    } catch {
      if (allowFallback) {
        this.fallbackToCloud();
      } else {
        this.activeTransport = 'offline';
        this.connected = false;
        this.detailMessage = '로컬 Wi-Fi 중계를 열 수 없습니다.';
        this.emitStatus();
      }
    }
  }

  private fallbackToCloud(): void {
    this.teardownConnections();
    if (isSupabaseConfigured) {
      this.startSupabase();
    } else {
      this.startPeerJs();
    }
  }

  private startPeerJs(): void {
    this.activeTransport = 'peer';
    this.connected = false;
    this.detailMessage = 'WebRTC 시그널링 서버 연결 중...';
    this.emitStatus();

    const hostId = makePeerHostId(this.pin);
    try {
      const peer = new Peer(hostId, {
        debug: 0,
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer) return;
        this.connected = true;
        this.detailMessage = '';
        this.emitStatus();
      });

      peer.on('connection', (conn) => {
        if (this.peer !== peer) {
          conn.close();
          return;
        }
        let assignedSlot = 0;
        for (let s = 1; s <= MAX_REMOTE_SLOTS; s++) {
          if (!this.peerConns.has(s)) {
            assignedSlot = s;
            break;
          }
        }
        if (assignedSlot === 0) {
          conn.close();
          return;
        }
        this.peerConns.set(assignedSlot, conn);

        const refreshSlots = () => {
          this.connectedSlots = Array.from(this.peerConns.keys()).sort((a, b) => a - b);
          this.emitStatus();
        };

        conn.on('open', () => {
          conn.send({ type: 'assigned', playerId: assignedSlot, hostPresent: true });
          refreshSlots();
        });

        conn.on('data', (raw) => {
          if (!raw || typeof raw !== 'object') return;
          const msg = raw as Record<string, unknown>;
          if (msg.type === 'sensor') {
            this.slots[assignedSlot - 1].ingestPacket(msg as unknown as RemoteSensorPacket);
          } else if (
            msg.type === 'room_config' &&
            assignedSlot === 1 &&
            typeof msg.totalRacers === 'number'
          ) {
            this.emitRoomConfig(msg.totalRacers);
          }
        });

        const drop = () => {
          if (this.peerConns.get(assignedSlot) === conn) {
            this.peerConns.delete(assignedSlot);
            this.slots[assignedSlot - 1].reset();
            refreshSlots();
          }
        };

        conn.on('close', drop);
        conn.on('error', drop);
      });

      peer.on('error', (err) => {
        if (this.peer !== peer) return;
        if (err.type === 'unavailable-id') {
          this.detailMessage = 'PIN이 이미 사용 중입니다. 새 PIN을 생성하세요.';
          this.connected = false;
          this.emitStatus();
        } else {
          this.detailMessage = `WebRTC 연결 오류 (${err.type})`;
          this.connected = false;
          this.emitStatus();
        }
      });

      peer.on('disconnected', () => {
        if (this.peer !== peer || this.disposed) return;
        this.connected = false;
        this.detailMessage = '시그널링 재연결 중...';
        this.emitStatus();
        try {
          peer.reconnect();
        } catch {
          // ignore
        }
      });
    } catch {
      this.activeTransport = 'offline';
      this.connected = false;
      this.detailMessage = 'WebRTC P2P 초기화에 실패했습니다.';
      this.emitStatus();
    }
  }

  private startSupabase(): void {
    if (!supabase || !isSupabaseConfigured) {
      this.activeTransport = 'offline';
      this.connected = false;
      this.detailMessage = 'Supabase 환경 변수가 없어 WebRTC P2P를 사용하세요.';
      this.emitStatus();
      return;
    }

    const ch = supabase.channel(`coral-break-remote-${this.pin}`, {
      config: { broadcast: { self: false, ack: false } },
    });
    this.channel = ch;
    this.activeTransport = 'supabase';
    this.connected = false;
    this.detailMessage = 'Supabase 채널 연결 중...';
    this.emitStatus();

    ch.on('broadcast', { event: 'sensor' }, ({ payload }) => {
      if (!payload || typeof payload !== 'object') return;
      const pkt = payload as RemoteSensorPacket;
      const pId =
        typeof pkt.playerId === 'number'
          ? Math.max(1, Math.min(MAX_REMOTE_SLOTS, pkt.playerId))
          : 1;
      this.slots[pId - 1].ingestPacket(pkt);
      const isNew = !this.supabaseSlotSeen.has(pId);
      this.supabaseSlotSeen.set(pId, performance.now());
      if (isNew) {
        this.connectedSlots = Array.from(this.supabaseSlotSeen.keys()).sort((a, b) => a - b);
        this.emitStatus();
      }
    }).on('broadcast', { event: 'room_config' }, ({ payload }) => {
      if (!payload || typeof payload !== 'object') return;
      const msg = payload as Record<string, unknown>;
      if (msg.playerId === 1 && typeof msg.totalRacers === 'number') {
        this.emitRoomConfig(msg.totalRacers);
      }
    }).subscribe((status) => {
      if (this.channel !== ch) return;
      this.connected = status === 'SUBSCRIBED';
      this.detailMessage = this.connected ? '' : 'Supabase 채널 재연결 중...';
      this.emitStatus();
    });

    this.pruneTimer = window.setInterval(() => {
      const now = performance.now();
      let changed = false;
      for (const [id, last] of this.supabaseSlotSeen.entries()) {
        if (now - last > 4000) {
          this.supabaseSlotSeen.delete(id);
          this.slots[id - 1].reset();
          changed = true;
        }
      }
      if (changed) {
        this.connectedSlots = Array.from(this.supabaseSlotSeen.keys()).sort((a, b) => a - b);
        this.emitStatus();
      }
    }, 1500);
  }

  private emitStatus(): void {
    const snap = this.getStatus();
    for (const cb of this.listeners) cb(snap);
  }

  private teardownConnections(): void {
    if (this.pruneTimer !== null) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    for (const conn of this.peerConns.values()) {
      try {
        conn.close();
      } catch {
        // ignore
      }
    }
    this.peerConns.clear();
    if (this.peer) {
      const oldPeer = this.peer;
      this.peer = null;
      try {
        oldPeer.destroy();
      } catch {
        // ignore
      }
    }
    if (this.channel && supabase) {
      const oldCh = this.channel;
      this.channel = null;
      void supabase.removeChannel(oldCh);
    }
    this.connected = false;
    this.connectedSlots = [];
    this.supabaseSlotSeen.clear();
  }

  public dispose(): void {
    this.disposed = true;
    this.teardownConnections();
    this.listeners.clear();
  }
}
