import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import type { Duplex } from 'node:stream';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_SLOTS = 8;

interface RemoteRoom {
  host: Duplex | null;
  controllers: Map<number, Duplex>;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsText(text: string): Buffer {
  return encodeWsFrame(0x01, Buffer.from(text, 'utf8'));
}

interface DecodedWsFrame {
  opcode: number;
  payload: Buffer;
}

function decodeWsFrames(buffer: Buffer): { frames: DecodedWsFrame[]; rest: Buffer } {
  const frames: DecodedWsFrame[] = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte0 = buffer[offset];
    const byte1 = buffer[offset + 1];
    const opcode = byte0 & 0x0f;
    const masked = (byte1 & 0x80) !== 0;
    let payloadLen = byte1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(1024 * 1024)) {
        // Guard against oversized malformed frame
        return { frames, rest: Buffer.alloc(0) };
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload: Buffer;
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
      payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = buffer[cursor + i] ^ mask[i & 3];
      }
    } else {
      payload = Buffer.from(buffer.subarray(cursor, cursor + payloadLen));
    }

    frames.push({ opcode, payload });
    offset = cursor + payloadLen;
  }

  return { frames, rest: buffer.subarray(offset) };
}

function safeSend(socket: Duplex | null | undefined, data: string): void {
  if (!socket || socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsText(data));
  } catch {
    // Ignore write errors on disconnecting sockets
  }
}

function getLocalLanIps(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  // Prefer typical Wi-Fi/LAN ranges first
  ips.sort((a, b) => {
    const score = (ip: string) =>
      ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3;
    return score(a) - score(b);
  });
  return Array.from(new Set(ips));
}

function attachWifiRemoteRelay(
  httpServer: {
    on: (
      event: 'upgrade',
      listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void
    ) => void;
  },
  middlewares: {
    use: (path: string, handler: (req: IncomingMessage, res: ServerResponse) => void) => void;
  },
  isHttps: boolean
): void {
  const rooms = new Map<string, RemoteRoom>();

  const getRoom = (pin: string): RemoteRoom => {
    let room = rooms.get(pin);
    if (!room) {
      room = { host: null, controllers: new Map() };
      rooms.set(pin, room);
    }
    return room;
  };

  const broadcastStatus = (pin: string): void => {
    const room = rooms.get(pin);
    if (!room) return;
    const slots = Array.from(room.controllers.keys()).sort((a, b) => a - b);
    const statusMsg = JSON.stringify({
      type: 'status',
      count: slots.length,
      slots,
    });
    safeSend(room.host, statusMsg);
    for (const ctrl of room.controllers.values()) {
      safeSend(
        ctrl,
        JSON.stringify({
          type: 'host_status',
          hostPresent: Boolean(room.host && !room.host.destroyed),
        })
      );
    }
  };

  const cleanupRoom = (pin: string): void => {
    const room = rooms.get(pin);
    if (!room) return;
    if (!room.host && room.controllers.size === 0) {
      rooms.delete(pin);
    }
  };

  middlewares.use('/api/local-ip', (_req, res) => {
    const ips = getLocalLanIps();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ ips, protocol: isHttps ? 'https' : 'http' }));
  });

  httpServer.on('upgrade', (req, socket, _head) => {
    const rawUrl = req.url ?? '';
    if (!rawUrl.startsWith('/ws-remote')) return;

    const url = new URL(rawUrl, 'http://localhost');
    const role = url.searchParams.get('role');
    const pin = (url.searchParams.get('pin') ?? '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 12);
    const wsKey = req.headers['sec-websocket-key'];

    if (!pin || (role !== 'host' && role !== 'controller') || typeof wsKey !== 'string') {
      socket.destroy();
      return;
    }

    const accept = crypto.createHash('sha1').update(`${wsKey}${WS_MAGIC}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const room = getRoom(pin);
    let assignedPlayerId = 0;

    if (role === 'host') {
      if (room.host && room.host !== socket && !room.host.destroyed) {
        try {
          room.host.destroy();
        } catch {
          // ignore
        }
      }
      room.host = socket;
      broadcastStatus(pin);
    } else {
      for (let slot = 1; slot <= MAX_SLOTS; slot++) {
        if (!room.controllers.has(slot)) {
          assignedPlayerId = slot;
          break;
        }
      }
      if (assignedPlayerId === 0) {
        safeSend(socket, JSON.stringify({ type: 'error', message: 'Room full (P1-P8)' }));
        socket.end();
        return;
      }
      room.controllers.set(assignedPlayerId, socket);
      safeSend(
        socket,
        JSON.stringify({
          type: 'assigned',
          playerId: assignedPlayerId,
          hostPresent: Boolean(room.host && !room.host.destroyed),
        })
      );
      broadcastStatus(pin);
    }

    let recvBuf = Buffer.alloc(0);

    const detach = (): void => {
      const current = rooms.get(pin);
      if (!current) return;
      if (role === 'host' && current.host === socket) {
        current.host = null;
      } else if (role === 'controller' && current.controllers.get(assignedPlayerId) === socket) {
        current.controllers.delete(assignedPlayerId);
      }
      broadcastStatus(pin);
      cleanupRoom(pin);
    };

    socket.on('data', (chunk: Buffer) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      const { frames, rest } = decodeWsFrames(recvBuf);
      recvBuf = Buffer.from(rest);

      for (const frame of frames) {
        if (frame.opcode === 0x08) {
          socket.end();
          detach();
          return;
        }
        if (frame.opcode === 0x09) {
          // Respond to ping with pong
          if (!socket.destroyed && socket.writable) {
            socket.write(encodeWsFrame(0x0a, frame.payload));
          }
          continue;
        }
        if (frame.opcode !== 0x01) continue;

        const text = frame.payload.toString('utf8');
        if (role === 'controller') {
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            parsed.playerId = assignedPlayerId;
            safeSend(room.host, JSON.stringify(parsed));
          } catch {
            // Drop malformed JSON packet
          }
        } else {
          // Forward host event (e.g., haptic/phase feedback) to controllers
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            const targetId = typeof parsed.playerId === 'number' ? parsed.playerId : 0;
            if (targetId > 0) {
              safeSend(room.controllers.get(targetId), text);
            } else {
              for (const ctrl of room.controllers.values()) {
                safeSend(ctrl, text);
              }
            }
          } catch {
            // Ignore malformed host message
          }
        }
      }
    });

    socket.on('close', detach);
    socket.on('end', detach);
    socket.on('error', detach);
  });
}

function wifiRemoteRelayPlugin(): Plugin {
  const isHttps = process.env.VITE_NO_SSL !== '1';
  return {
    name: 'coral-break-wifi-remote-relay',
    configureServer(server) {
      if (server.httpServer) {
        attachWifiRemoteRelay(server.httpServer, server.middlewares, isHttps);
      }
    },
    configurePreviewServer(server) {
      if (server.httpServer) {
        attachWifiRemoteRelay(server.httpServer, server.middlewares, isHttps);
      }
    },
  };
}

const enableSsl = process.env.VITE_NO_SSL !== '1';

export default defineConfig({
  plugins: [...(enableSsl ? [basicSsl()] : []), react(), wifiRemoteRelayPlugin()],
  server: {
    host: true,
    port: 5173,
    open: true,
  },
  preview: {
    host: true,
    port: 4173,
    open: true,
  },
});
