import { PlaybackStateDto, SavedRemoteHost } from '../types/sync';
import {
  computeEffectiveStatsOnly,
  getSyncModeStatusMessage,
  resolveP2pPeer,
  shouldSuppressFrameInStatsOnly,
} from './p2pSync';

export interface RemoteConnectionStatus {
  isConnected: boolean;
  isConnecting: boolean;
  reconnecting: boolean;
  error: string | null;
  serverDeviceName: string | null;
  serverDeviceId: string | null;
  connectedHost: string | null;
  connectedPort: number | null;
  remotePlaybackState: PlaybackStateDto | null;
  localStatsOnly: boolean;
  peerStatsOnly: boolean;
  effectiveStatsOnly: boolean;
  syncModeStatusMessage: string | null;
}

export interface ParsedPairingCode {
  host: string;
  port: number;
  token: string;
  name?: string;
  deviceId?: string;
}

const REMOTE_DEVICE_ID_STORAGE_KEY = 'prism_remote_client_device_id';

function generateClientUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-8${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

function getOrCreateLocalClientDeviceId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(REMOTE_DEVICE_ID_STORAGE_KEY)?.trim();
      if (existing && existing.length >= 16) {
        return existing;
      }
      const created = generateClientUuid();
      localStorage.setItem(REMOTE_DEVICE_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
  return generateClientUuid();
}

export function computeReconnectDelayMs(attempt: number): number {
  const clamped = Math.max(0, Math.min(4, Math.floor(attempt)));
  return Math.min(30000, 2000 * Math.pow(2, clamped));
}

export function parsePairingInput(raw: string): ParsedPairingCode | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. URI format: prism://pair?host=192.168.1.50&port=9876&token=XYZ&name=MyPC&deviceId=...
  if (trimmed.startsWith('prism://pair') || trimmed.includes('://')) {
    try {
      const url = new URL(trimmed.replace('prism://pair', 'http://localhost'));
      const host = url.searchParams.get('host') || url.searchParams.get('ip');
      const portStr = url.searchParams.get('port');
      const token = url.searchParams.get('token');
      const name = url.searchParams.get('name') || undefined;
      const deviceId = url.searchParams.get('deviceId') || undefined;

      if (host && token) {
        const result: ParsedPairingCode = {
          host,
          port: portStr ? parseInt(portStr, 10) : 9876,
          token,
        };
        if (name) result.name = name;
        if (deviceId) result.deviceId = deviceId;
        return result;
      }
    } catch {
      // Fall through to regex/delimiter parsing
    }
  }

  // 2. Colon-delimited format: host:port:token (e.g., 192.168.1.50:9876:abcdef...)
  const parts = trimmed.split(':');
  if (parts.length >= 3) {
    const host = parts[0].trim();
    const port = parseInt(parts[1].trim(), 10) || 9876;
    const token = parts.slice(2).join(':').trim();
    if (host && token) {
      return { host, port, token };
    }
  }

  return null;
}

// ----------------------------------------------------------------------
// Universal PSK Stream Cipher (SHA-256 CTR)
// Matches Rust encrypt_payload / decrypt_payload
// ----------------------------------------------------------------------

async function applyStreamKeystream(
  data: Uint8Array,
  token: string,
  nonce: Uint8Array
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const tokenBytes = enc.encode(token);
  const result = new Uint8Array(data.length);
  let counter = 0;
  let offset = 0;

  while (offset < data.length) {
    const counterBytes = new Uint8Array(4);
    new DataView(counterBytes.buffer).setUint32(0, counter, false);

    const input = new Uint8Array(tokenBytes.length + nonce.length + 4);
    input.set(tokenBytes, 0);
    input.set(nonce, tokenBytes.length);
    input.set(counterBytes, tokenBytes.length + nonce.length);

    const hashBuffer = await crypto.subtle.digest('SHA-256', input);
    const block = new Uint8Array(hashBuffer);

    const chunkSize = Math.min(block.length, data.length - offset);
    for (let i = 0; i < chunkSize; i++) {
      result[offset + i] = data[offset + i] ^ block[i];
    }
    offset += chunkSize;
    counter++;
  }

  return result;
}

export async function encryptPayload(
  plaintextStr: string,
  token: string
): Promise<{ n: string; d: string }> {
  const enc = new TextEncoder();
  const plaintextBytes = enc.encode(plaintextStr);
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);

  const cipherBytes = await applyStreamKeystream(plaintextBytes, token, nonceBytes);

  let nBinary = '';
  for (let i = 0; i < nonceBytes.length; i++) nBinary += String.fromCharCode(nonceBytes[i]);
  let dBinary = '';
  for (let i = 0; i < cipherBytes.length; i++) dBinary += String.fromCharCode(cipherBytes[i]);

  return { n: btoa(nBinary), d: btoa(dBinary) };
}

export async function decryptPayload(
  nB64: string,
  dB64: string,
  token: string
): Promise<string> {
  const nBinary = atob(nB64);
  const nonceBytes = new Uint8Array(nBinary.length);
  for (let i = 0; i < nBinary.length; i++) nonceBytes[i] = nBinary.charCodeAt(i);

  const dBinary = atob(dB64);
  const cipherBytes = new Uint8Array(dBinary.length);
  for (let i = 0; i < dBinary.length; i++) cipherBytes[i] = dBinary.charCodeAt(i);

  const plainBytes = await applyStreamKeystream(cipherBytes, token, nonceBytes);
  const dec = new TextDecoder();
  return dec.decode(plainBytes);
}

// ----------------------------------------------------------------------
// Remote P2P Client Manager
// ----------------------------------------------------------------------

class RemoteP2pClientManager {
  private ws: WebSocket | null = null;
  private currentToken: string | null = null;
  private localDeviceId: string = getOrCreateLocalClientDeviceId();
  private localStatsOnly = false;
  private peerStatsOnly = false;
  private manualDisconnect = false;
  private authRejected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastActivityAt = 0;
  private activeTarget: ParsedPairingCode | null = null;
  private onHostResolvedCallback: ((host: SavedRemoteHost) => void) | null = null;
  private statusListeners = new Set<(status: RemoteConnectionStatus) => void>();
  private status: RemoteConnectionStatus = {
    isConnected: false,
    isConnecting: false,
    reconnecting: false,
    error: null,
    serverDeviceName: null,
    serverDeviceId: null,
    connectedHost: null,
    connectedPort: null,
    remotePlaybackState: null,
    localStatsOnly: false,
    peerStatsOnly: false,
    effectiveStatsOnly: false,
    syncModeStatusMessage: null,
  };

  public getStatus(): RemoteConnectionStatus {
    return { ...this.status };
  }

  public setLocalDeviceId(deviceId: string) {
    if (deviceId && deviceId.trim()) {
      this.localDeviceId = deviceId.trim();
    }
  }

  public setOnHostResolved(cb: ((host: SavedRemoteHost) => void) | null) {
    this.onHostResolvedCallback = cb;
  }

  public subscribe(listener: (status: RemoteConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private recomputeModeFields(partial: Partial<RemoteConnectionStatus> = {}): Partial<RemoteConnectionStatus> {
    const effective = computeEffectiveStatsOnly(this.localStatsOnly, this.peerStatsOnly);
    const statusMsg = getSyncModeStatusMessage(this.localStatsOnly, this.peerStatsOnly);
    return {
      ...partial,
      localStatsOnly: this.localStatsOnly,
      peerStatsOnly: this.peerStatsOnly,
      effectiveStatsOnly: effective,
      syncModeStatusMessage: statusMsg,
      ...(effective ? { remotePlaybackState: null } : {}),
    };
  }

  private updateStatus(partial: Partial<RemoteConnectionStatus>) {
    this.status = { ...this.status, ...partial };
    for (const listener of this.statusListeners) {
      try {
        listener(this.getStatus());
      } catch (e) {
        console.error('[RemoteP2pClient] Error in listener:', e);
      }
    }
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async sendEncryptedOrPlain(frame: Record<string, unknown>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const raw = JSON.stringify(frame);
    try {
      if (this.currentToken && typeof crypto !== 'undefined' && crypto.subtle) {
        const enc = await encryptPayload(raw, this.currentToken);
        this.ws.send(JSON.stringify({ type: 'enc', n: enc.n, d: enc.d }));
        return;
      }
    } catch {
      // Fallback to plaintext frame
    }
    this.ws.send(raw);
  }

  public async setLocalStatsOnly(enabled: boolean) {
    this.localStatsOnly = enabled;
    this.updateStatus(this.recomputeModeFields());

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.status.isConnected) {
      await this.sendEncryptedOrPlain({
        type: 'sync_mode_update',
        statsOnly: enabled,
        senderDeviceId: this.localDeviceId,
      });
      if (!enabled) {
        await this.sendEncryptedOrPlain({
          type: 'sync_mode_query',
          senderDeviceId: this.localDeviceId,
        });
      }
    }
  }

  public connectSavedHost(saved: SavedRemoteHost): boolean {
    const uri = `prism://pair?host=${encodeURIComponent(saved.host)}&port=${saved.port}&token=${encodeURIComponent(saved.token)}&name=${encodeURIComponent(saved.deviceName)}&deviceId=${encodeURIComponent(saved.deviceId)}`;
    return this.connect(uri);
  }

  public connect(pairingString: string): boolean {
    const parsed = parsePairingInput(pairingString);
    if (!parsed) {
      this.updateStatus({
        error: 'Invalid pairing format. Expected "host:port:token" or "prism://pair?..."',
      });
      return false;
    }

    this.disconnectInternal(false);
    this.manualDisconnect = false;
    this.authRejected = false;
    this.reconnectAttempt = 0;
    this.activeTarget = { ...parsed };
    this.openSocket(parsed);
    return true;
  }

  private openSocket(target: ParsedPairingCode) {
    this.clearTimers();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }

    this.currentToken = target.token;
    this.peerStatsOnly = false;
    this.updateStatus({
      ...this.recomputeModeFields(),
      isConnecting: true,
      reconnecting: this.reconnectAttempt > 0,
      error: null,
      connectedHost: target.host,
      connectedPort: target.port,
      serverDeviceId: target.deviceId || null,
    });

    try {
      const encodedToken = encodeURIComponent(target.token);
      const wsUrl = `ws://${target.host}:${target.port}/prism-sync?token=${encodedToken}`;
      console.log(`[RemoteP2pClient] Connecting to remote Prism host at ${target.host}:${target.port}...`);

      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      this.lastActivityAt = Date.now();

      const connectionTimeout = setTimeout(() => {
        if (this.ws === ws && !this.status.isConnected) {
          console.warn('[RemoteP2pClient] Connection attempt timed out');
          ws.close();
          this.updateStatus({
            isConnecting: false,
            isConnected: false,
            error: `Connection timed out. Ensure the other laptop is running Prism and reachable on ${target.host}:${target.port}`,
          });
        }
      }, 7000);

      ws.onopen = async () => {
        if (this.ws !== ws) return;
        this.lastActivityAt = Date.now();
        console.log('[RemoteP2pClient] Socket opened. Sending authentication handshake...');
        const handshake = {
          type: 'handshake_req',
          clientToken: target.token,
          deviceName: `Prism Laptop (${target.name || 'Remote Companion'})`,
          clientVersion: '1.0.0',
          deviceId: this.localDeviceId,
          statsOnly: this.localStatsOnly,
        };
        await this.sendEncryptedOrPlain(handshake);
      };

      ws.onmessage = async (event) => {
        if (this.ws !== ws) return;
        this.lastActivityAt = Date.now();
        try {
          let text = event.data;
          const raw = JSON.parse(text);

          if (raw.type === 'enc' && raw.n && raw.d && this.currentToken) {
            text = await decryptPayload(raw.n, raw.d, this.currentToken);
          }

          const data = JSON.parse(text);
          if (data.type === 'handshake_resp') {
            clearTimeout(connectionTimeout);
            if (data.isApproved) {
              this.reconnectAttempt = 0;
              this.authRejected = false;
              this.peerStatsOnly = Boolean(data.statsOnly);
              const resolvedId = data.deviceId || target.deviceId || `${target.host}:${target.port}`;
              const resolvedName = data.serverDeviceName || target.name || `Host (${target.host})`;
              if (this.activeTarget) {
                this.activeTarget = {
                  ...this.activeTarget,
                  deviceId: data.deviceId || this.activeTarget.deviceId,
                  name: resolvedName,
                };
              }
              this.onHostResolvedCallback?.({
                deviceId: resolvedId,
                deviceName: resolvedName,
                host: target.host,
                port: target.port,
                token: target.token,
                lastConnectedAt: Date.now(),
              });
              this.startHeartbeatMonitor(ws);
              this.updateStatus({
                ...this.recomputeModeFields(),
                isConnected: true,
                isConnecting: false,
                reconnecting: false,
                error: null,
                serverDeviceName: resolvedName,
                serverDeviceId: data.deviceId || null,
              });
            } else {
              this.authRejected = true;
              console.warn('[RemoteP2pClient] Host rejected handshake: Invalid token');
              this.updateStatus({
                isConnected: false,
                isConnecting: false,
                reconnecting: false,
                error: 'Authentication failed: The pairing token was rejected by the other laptop.',
              });
              ws.close();
            }
          } else if (data.type === 'sync_mode_update') {
            const wasEffective = this.status.effectiveStatsOnly;
            this.peerStatsOnly = Boolean(data.statsOnly);
            const nextMode = this.recomputeModeFields();
            this.updateStatus(nextMode);
            if (wasEffective && !nextMode.effectiveStatsOnly) {
              await this.sendEncryptedOrPlain({
                type: 'sync_mode_query',
                senderDeviceId: this.localDeviceId,
              });
            }
          } else if (data.type === 'sync_mode_query') {
            await this.sendEncryptedOrPlain({
              type: 'sync_mode_update',
              statsOnly: this.localStatsOnly,
              senderDeviceId: this.localDeviceId,
            });
          } else if (data.type === 'state_sync') {
            if (this.status.effectiveStatsOnly) {
              return;
            }
            if (data.playbackState) {
              this.updateStatus({
                remotePlaybackState: data.playbackState,
              });
            }
          } else if (data.type === 'disconnect') {
            if (data.reason === 'host_unpaired') {
              this.authRejected = true;
            }
            ws.close();
          }
        } catch (e) {
          console.error('[RemoteP2pClient] Failed to process message:', e);
        }
      };

      ws.onerror = (e) => {
        if (this.ws !== ws) return;
        clearTimeout(connectionTimeout);
        console.error('[RemoteP2pClient] WebSocket error:', e);
        this.updateStatus({
          isConnecting: false,
          isConnected: false,
          error: `Failed to connect to ${target.host}:${target.port}. Check firewall or Wi-Fi connection.`,
        });
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearTimeout(connectionTimeout);
        this.clearTimers();
        console.log('[RemoteP2pClient] Disconnected from host');
        this.peerStatsOnly = false;
        this.updateStatus({
          ...this.recomputeModeFields(),
          isConnected: false,
          isConnecting: false,
        });
        this.scheduleAutoReconnectIfEligible();
      };
    } catch (e: any) {
      this.updateStatus({
        isConnecting: false,
        isConnected: false,
        error: e?.message || 'Failed to initialize WebSocket client',
      });
      this.scheduleAutoReconnectIfEligible();
    }
  }

  private startHeartbeatMonitor(ws: WebSocket) {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = setInterval(() => {
      if (this.ws !== ws || !this.status.isConnected) {
        this.clearTimers();
        return;
      }
      if (Date.now() - this.lastActivityAt > 25000) {
        console.warn('[RemoteP2pClient] Heartbeat idle timeout; closing stale socket for recovery');
        try {
          ws.close();
        } catch {}
      }
    }, 10000);
  }

  private scheduleAutoReconnectIfEligible() {
    if (this.manualDisconnect || this.authRejected || !this.activeTarget) {
      return;
    }
    if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) {
      // Skip automatic background timers in headless unit tests without Tauri runtime
      return;
    }

    const delayMs = computeReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.updateStatus({ reconnecting: true });

    this.reconnectTimer = setTimeout(async () => {
      if (this.manualDisconnect || this.authRejected || !this.activeTarget) return;
      const target = { ...this.activeTarget };
      try {
        const resolved = await resolveP2pPeer(
          target.deviceId,
          target.host,
          target.port,
          target.name
        );
        if (resolved && !this.manualDisconnect) {
          target.host = resolved.host;
          target.port = resolved.port;
          if (resolved.deviceId) target.deviceId = resolved.deviceId;
          this.activeTarget = { ...target };
        }
      } catch {
        // Fallback to cached target
      }
      if (!this.manualDisconnect && !this.authRejected) {
        this.openSocket(target);
      }
    }, delayMs);
  }

  private disconnectInternal(clearTarget: boolean) {
    this.clearTimers();
    if (clearTarget) {
      this.manualDisconnect = true;
      this.activeTarget = null;
      this.reconnectAttempt = 0;
    }
    const prevWs = this.ws;
    this.ws = null;
    if (prevWs) {
      try {
        prevWs.close();
      } catch {}
    }
    this.currentToken = null;
    this.peerStatsOnly = false;
    this.updateStatus({
      ...this.recomputeModeFields(),
      isConnected: false,
      isConnecting: false,
      reconnecting: false,
      error: null,
      serverDeviceName: null,
      serverDeviceId: null,
      connectedHost: null,
      connectedPort: null,
      remotePlaybackState: null,
    });
  }

  public disconnect() {
    this.disconnectInternal(true);
  }

  public async sendCommand(
    action: string,
    params?: {
      seekPositionMs?: number;
      volume?: number;
      repeatMode?: string;
    }
  ) {
    if (shouldSuppressFrameInStatsOnly('command', this.status.effectiveStatsOnly)) {
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.status.isConnected) {
      console.warn('[RemoteP2pClient] Cannot send command: Not connected to host');
      return;
    }

    const command = {
      type: 'command',
      action,
      seekPositionMs: params?.seekPositionMs ?? null,
      volume: params?.volume ?? null,
      repeatMode: params?.repeatMode ?? null,
    };

    try {
      await this.sendEncryptedOrPlain(command);
    } catch (e) {
      console.error('[RemoteP2pClient] Failed to send encrypted command:', e);
    }
  }
}

export const remoteP2pClient = new RemoteP2pClientManager();
