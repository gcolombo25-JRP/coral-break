import type { RealtimeChannel } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  createEmptyControllerInput,
  type ControllerInput,
  type RemoteHostEvent,
  type RemoteSensorPacket,
  type RemoteTransportMode,
} from './IControllerInputProvider';

export interface RemoteHubStatus {
  pin: string;
  transport: 'ws' | 'supabase' | 'offline';
  requestedMode: RemoteTransportMode;
  connected: boolean;
  count: number;
  slots: number[];
  supabaseAvailable: boolean;
}

type StatusListener = (status: RemoteHubStatus) => void;

const PIN_STORAGE_KEY = 'coral_break_remote_pin_v1';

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

/**
 * Buffers one-shot controller events (`actionTriggered`, `cadence.pulse`) so that
 * a 30Hz phone sender never double-fires on 60–120fps PC frames.
 * Zero per-frame GC allocation during `sample()`.
 */
export class RemoteSlotInputProvider {
  private readonly latest: ControllerInput = createEmptyControllerInput('granted');
  private readonly output: ControllerInput = createEmptyControllerInput('granted');
  private pendingAction = false;
  private pendingPulse = 0;
  private lastPacketMs = 0;

  public isActive(nowMs = performance.now()): boolean {
    return this.lastPacketMs > 0 && nowMs - this.lastPacketMs < 2500;
  }

  public ingestPacket(msg: RemoteSensorPacket): void {
    this.lastPacketMs = performance.now();
    if (msg.actionTriggered) this.pendingAction = true;
    const pulse = msg.cadence?.pulse ?? 0;
    if (pulse > this.pendingPulse) this.pendingPulse = pulse;

    // Never persist one-shot triggers inside `latest`!
    this.latest.rollDeg = Number.isFinite(msg.rollDeg) ? msg.rollDeg : 0;
    this.latest.yawDeg = Number.isFinite(msg.yawDeg) ? msg.yawDeg : 0;
    this.latest.pitchDeg = Number.isFinite(msg.pitchDeg) ? msg.pitchDeg : 0;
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

  public reset(): void {
    this.pendingAction = false;
    this.pendingPulse = 0;
    this.lastPacketMs = 0;
    this.latest.rollNormalized = 0;
    this.latest.pitchNormalized = 0;
    this.latest.crouchHeld = false;
    this.latest.pumpHeld = false;
    this.latest.actionTriggered = false;
    this.latest.cadence.pulse = 0;
  }
}

/**
 * Dual-transport PC Host hub routing P1–P4 phone controllers:
 * - Local LAN: Vite `/ws-remote` WebSocket relay (low latency on same Wi-Fi)
 * - Cloud Deployment: Supabase Realtime Broadcast (`coral-break-remote-${pin}`)
 */
export class SurfRemoteHub {
  public readonly slots: [
    RemoteSlotInputProvider,
    RemoteSlotInputProvider,
    RemoteSlotInputProvider,
    RemoteSlotInputProvider,
  ] = [
    new RemoteSlotInputProvider(),
    new RemoteSlotInputProvider(),
    new RemoteSlotInputProvider(),
    new RemoteSlotInputProvider(),
  ];

  private pin: string;
  private requestedMode: RemoteTransportMode = 'auto';
  private activeTransport: 'ws' | 'supabase' | 'offline' = 'offline';
  private connected = false;
  private connectedSlots: number[] = [];

  private ws: WebSocket | null = null;
  private channel: RealtimeChannel | null = null;
  private supabaseSlotSeen = new Map<number, number>();
  private pruneTimer: number | null = null;
  private disposed = false;
  private listeners = new Set<StatusListener>();

  constructor(pin = getOrCreateRemotePin()) {
    this.pin = pin;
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
    this.teardownConnections();
    if (this.disposed) return;

    if (mode === 'supabase') {
      this.startSupabase();
      return;
    }

    if (mode === 'ws') {
      this.startWebSocket(false);
      return;
    }

    // Auto: on static cloud hosts without /ws-remote (e.g. pages.dev), prefer Supabase when configured
    const isLikelyLocalDev =
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(location.hostname);

    if (!isLikelyLocalDev && isSupabaseConfigured) {
      this.startSupabase();
    } else {
      this.startWebSocket(isSupabaseConfigured);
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
    } else if (this.activeTransport === 'supabase' && this.channel) {
      void this.channel.send({ type: 'broadcast', event: 'host_event', payload: evt });
    }
  }

  private startWebSocket(fallbackToSupabase: boolean): void {
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${wsProto}//${location.host}/ws-remote?role=host&pin=${encodeURIComponent(this.pin)}`;
    let opened = false;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      this.activeTransport = 'ws';
      this.connected = false;
      this.emitStatus();

      ws.onopen = () => {
        if (this.ws !== ws) return;
        opened = true;
        this.connected = true;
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
            const slotIdx = Math.max(0, Math.min(3, pId - 1));
            this.slots[slotIdx].ingestPacket(msg as unknown as RemoteSensorPacket);
          }
        } catch {
          // Ignore malformed packet
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        if (!opened && fallbackToSupabase) {
          this.teardownConnections();
          this.startSupabase();
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.connected = false;
        this.connectedSlots = [];
        if (!opened && fallbackToSupabase) {
          this.teardownConnections();
          this.startSupabase();
        } else {
          this.activeTransport = 'offline';
          this.emitStatus();
        }
      };
    } catch {
      if (fallbackToSupabase) {
        this.startSupabase();
      } else {
        this.activeTransport = 'offline';
        this.connected = false;
        this.emitStatus();
      }
    }
  }

  private startSupabase(): void {
    if (!supabase || !isSupabaseConfigured) {
      this.activeTransport = 'offline';
      this.connected = false;
      this.emitStatus();
      return;
    }

    const ch = supabase.channel(`coral-break-remote-${this.pin}`, {
      config: { broadcast: { self: false, ack: false } },
    });
    this.channel = ch;
    this.activeTransport = 'supabase';
    this.connected = false;
    this.emitStatus();

    ch.on('broadcast', { event: 'sensor' }, ({ payload }) => {
      if (!payload || typeof payload !== 'object') return;
      const pkt = payload as RemoteSensorPacket;
      const pId = typeof pkt.playerId === 'number' ? Math.max(1, Math.min(4, pkt.playerId)) : 1;
      this.slots[pId - 1].ingestPacket(pkt);
      const isNew = !this.supabaseSlotSeen.has(pId);
      this.supabaseSlotSeen.set(pId, performance.now());
      if (isNew) {
        this.connectedSlots = Array.from(this.supabaseSlotSeen.keys()).sort((a, b) => a - b);
        this.emitStatus();
      }
    }).subscribe((status) => {
      if (this.channel !== ch) return;
      this.connected = status === 'SUBSCRIBED';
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
