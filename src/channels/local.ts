import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

import { WebSocketServer, WebSocket } from 'ws';

import { getRegisteredGroup, setRegisteredGroup } from '../db.js';
import { resolveGroupFolderPath } from '../group-folder.js';
import { logger } from '../logger.js';
import type { Channel } from '../types.js';
import { registerChannel, type ChannelOpts } from './registry.js';
import { bus, type SpecialistStartEvent, type SpecialistDoneEvent } from '../events.js';

interface ConnectedClient {
  ws: WebSocket;
  jid: string;
  name: string;
}

export class LocalChannel implements Channel {
  name = 'local';
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, ConnectedClient>();
  private opts: ChannelOpts;

  constructor(opts: ChannelOpts) {
    this.opts = opts;
  }

  async connect(): Promise<void> {
    this.wss = new WebSocketServer({ port: 3002 });

    this.wss.on('connection', (ws: WebSocket) => {
      let clientJid: string | null = null;
      let clientName = 'mobile';

      ws.on('message', (rawData: import('ws').RawData) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
        } catch {
          logger.warn('Local WS: invalid JSON from client');
          return;
        }

        const type = msg.type as string | undefined;

        if (type === 'connect') {
          const providedJid = msg.jid as string | undefined;
          const deviceName =
            (msg.deviceName as string | undefined) ||
            (msg.sender as string | undefined) ||
            'mobile';
          clientName = deviceName;

          // Reuse provided JID if it exists in DB, otherwise assign a new one
          let jid: string;
          if (providedJid?.startsWith('local:') && getRegisteredGroup(providedJid)) {
            jid = providedJid;
            logger.info({ jid, deviceName }, 'Local WS: reconnecting known client');
          } else {
            jid = `local:${randomUUID()}`;
          }
          clientJid = jid;

          // Auto-register group if not already in the live registeredGroups
          const groups = this.opts.registeredGroups();
          if (!groups[jid]) {
            const uuid = jid.slice('local:'.length);
            // Folder name: "mobile" + first 16 hex chars of UUID (no hyphens)
            // Satisfies GROUP_FOLDER_PATTERN: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
            const folder = `mobile${uuid.replace(/-/g, '').slice(0, 16)}`;
            const newGroup = {
              name: deviceName,
              folder,
              trigger: '',
              added_at: new Date().toISOString(),
              requiresTrigger: false as const,
            };

            // Persist to SQLite
            setRegisteredGroup(jid, newGroup);

            // Create folder structure (mirrors registerGroup() in index.ts)
            const groupDir = resolveGroupFolderPath(folder);
            fs.mkdirSync(path.join(groupDir, 'logs'), { recursive: true });

            // Mutate the live registeredGroups reference so the message loop
            // picks up messages from this device immediately without a restart
            groups[jid] = newGroup;

            logger.info({ jid, folder, deviceName }, 'Local WS: new device registered');
          }

          // Track this WebSocket connection
          this.clients.set(jid, { ws, jid, name: clientName });

          // Store chat metadata for group discovery
          this.opts.onChatMetadata(
            jid,
            new Date().toISOString(),
            clientName,
            'local',
            true,
          );

          // Acknowledge and echo back assigned JID (Flutter app persists this)
          ws.send(JSON.stringify({ type: 'connected', jid }));
          return;
        }

        if (type === 'message') {
          if (!clientJid) {
            logger.warn('Local WS: message received before connect handshake');
            return;
          }
          const text = msg.text as string | undefined;
          if (!text?.trim()) return;

          const timestamp = new Date().toISOString();
          this.opts.onChatMetadata(clientJid, timestamp, clientName, 'local', true);
          this.opts.onMessage(clientJid, {
            id: randomUUID(),
            chat_jid: clientJid,
            sender: clientJid,
            sender_name: (msg.sender as string | undefined) || clientName,
            content: text,
            timestamp,
            is_from_me: false,
            is_bot_message: false,
          });

          // Give immediate "thinking" feedback; setTyping() reinforces this
          // once the agent container actually starts processing
          this.sendRaw(clientJid, { type: 'status', status: 'thinking' });
          logger.info({ jid: clientJid }, 'Local WS: message stored');
        }
      });

      ws.on('close', () => {
        if (clientJid) {
          this.clients.delete(clientJid);
          logger.info({ jid: clientJid }, 'Local WS: client disconnected');
        }
      });

      ws.on('error', (err: Error) => {
        logger.error({ err, jid: clientJid }, 'Local WS: client error');
        if (clientJid) this.clients.delete(clientJid);
      });
    });

    // Forward swarm bus events to all connected Flutter clients
    bus.on('specialist_start', (data: SpecialistStartEvent) => {
      const msg = JSON.stringify({ type: 'swarm_event', event: 'specialist_start', model: data.model });
      for (const client of this.clients.values()) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(msg);
        }
      }
    });

    bus.on('specialist_done', (data: SpecialistDoneEvent) => {
      const msg = JSON.stringify({ type: 'swarm_event', event: 'specialist_done', model: data.model, preview: data.preview });
      for (const client of this.clients.values()) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(msg);
        }
      }
    });

    return new Promise<void>((resolve, reject) => {
      this.wss!.on('listening', () => {
        logger.info('Local WebSocket server listening on port 3002');
        console.log('\n  Local WebSocket: ws://0.0.0.0:3002');
        console.log('  Set your machine IP in the Flutter app settings\n');
        resolve();
      });
      this.wss!.on('error', reject);
    });
  }

  private sendRaw(jid: string, payload: unknown): void {
    const client = this.clients.get(jid);
    if (client?.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(payload));
    }
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    this.sendRaw(jid, { type: 'message', text });
  }

  async setTyping(jid: string, isTyping: boolean): Promise<void> {
    this.sendRaw(jid, { type: 'status', status: isTyping ? 'thinking' : 'idle' });
  }

  sendSpecialistEvent(jid: string, event: Record<string, unknown>): void {
    this.sendRaw(jid, event);
  }

  isConnected(): boolean {
    return this.wss !== null;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('local:');
  }

  async disconnect(): Promise<void> {
    if (this.wss) {
      for (const client of this.clients.values()) {
        client.ws.terminate();
      }
      await new Promise<void>((resolve) => this.wss!.close(() => resolve()));
      this.wss = null;
      logger.info('Local WebSocket server stopped');
    }
  }
}

registerChannel('local', (opts: ChannelOpts) => new LocalChannel(opts));
