/**
 * FrameSeal — Centralized WebSocket Service Layer (Production Live Backend)
 * Location: frontend/src/services/socket.js
 *
 * Strictly adheres to docs/API_CONTRACT.md (ws://HOST:8000/ws/live).
 * Handles bounded exponential backoff with jitter, online recovery, and live connection health.
 */

import { createWsTicket } from './api';

const STORAGE_KEY_WS_URL = 'videointegrity_ws_url';

function resolveDefaultWsUrl() {
  if (import.meta.env.VITE_WS_URL) {
    return String(import.meta.env.VITE_WS_URL).trim();
  }
  if (typeof window !== 'undefined') {
    const { protocol, hostname, host, port } = window.location;
    const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1';
    const wsProto = protocol === 'https:' ? 'wss' : 'ws';
    if (protocol === 'https:' || port === '5173' || !isLoopback) {
      return `${wsProto}://${host}/ws/live`;
    }
  }
  return 'ws://localhost:8000/ws/live';
}

function getInitialWsUrl() {
  const defaultUrl = resolveDefaultWsUrl();
  const saved = localStorage.getItem(STORAGE_KEY_WS_URL);
  if (!saved) return defaultUrl;

  if (typeof window !== 'undefined') {
    const isRemoteOrHttps =
      window.location.protocol === 'https:' ||
      !['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (isRemoteOrHttps && /^ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/ws\/live$/i.test(saved.trim())) {
      return defaultUrl;
    }
  }
  return saved;
}

const DEFAULT_WS_URL = resolveDefaultWsUrl();

class SocketService {
  constructor() {
    this.ws = null;
    this.wsUrl = getInitialWsUrl();
    this.state = 'DISCONNECTED'; // 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR'
    this.listeners = new Map();
    this.stateListeners = new Set();
    this.reconnectTimer = null;
    this.disconnectTimer = null;
    this.pingTimer = null;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.maxReconnectDelay = 10000;
    this.lastEventAt = null;
    this.lastEventName = null;
    this._connectSeq = 0;
    this._onlineBound = false;
    this._handleOnline = () => {
      if (
        this.shouldReconnect &&
        (!this.ws || (this.ws.readyState !== WebSocket.OPEN && this.ws.readyState !== WebSocket.CONNECTING))
      ) {
        this.reconnectAttempts = 0;
        this.connect();
      }
    };
    this._handleOffline = () => {
      if (this.state === 'CONNECTED' || this.state === 'CONNECTING') {
        this.setState('DISCONNECTED');
      }
    };
  }

  _bindNetworkEvents() {
    if (this._onlineBound || typeof window === 'undefined') return;
    window.addEventListener('online', this._handleOnline);
    window.addEventListener('offline', this._handleOffline);
    this._onlineBound = true;
  }

  _unbindNetworkEvents() {
    if (!this._onlineBound || typeof window === 'undefined') return;
    window.removeEventListener('online', this._handleOnline);
    window.removeEventListener('offline', this._handleOffline);
    this._onlineBound = false;
  }

  getWsUrl() {
    return this.wsUrl;
  }

  setWsUrl(url) {
    this.wsUrl = String(url || DEFAULT_WS_URL).trim();
    localStorage.setItem(STORAGE_KEY_WS_URL, this.wsUrl);
    if (this.state === 'CONNECTED' || this.state === 'CONNECTING' || this.shouldReconnect) {
      this.reconnect();
    }
  }

  getConnectionState() {
    return this.state;
  }

  getHealth() {
    return {
      state: this.state,
      wsUrl: this.wsUrl,
      reconnectAttempts: this.reconnectAttempts,
      lastEventAt: this.lastEventAt,
      lastEventName: this.lastEventName,
    };
  }

  setState(newState) {
    if (this.state !== newState) {
      this.state = newState;
      this.stateListeners.forEach((cb) => {
        try {
          cb(newState, this.getHealth());
        } catch (e) {
          console.error('WS state listener error:', e);
        }
      });
    }
  }

  onStateChange(callback) {
    this.stateListeners.add(callback);
    callback(this.state, this.getHealth());
    return () => this.stateListeners.delete(callback);
  }

  /**
   * Canonical Phase 3 WebSocket Events (/ws/live):
   * device_connected | device_disconnected | frame_captured | frame_sealed |
   * integrity_update | verification_result | incident_created | checkpoint_created |
   * stream_interrupted | processing_progress (plus legacy aliases)
   */
  subscribe(event, callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event).add(callback);

    return () => {
      const set = this.listeners.get(event);
      if (set) {
        set.delete(callback);
        if (set.size === 0) {
          this.listeners.delete(event);
        }
      }
    };
  }

  dispatchEvent(event, payload, timestamp) {
    this.lastEventName = event;
    this.lastEventAt = timestamp || new Date().toISOString();

    const handlers = this.listeners.get(event);
    if (handlers) {
      handlers.forEach((cb) => {
        try {
          cb(payload, timestamp);
        } catch (err) {
          console.error(`Error in WS event handler for ${event}:`, err);
        }
      });
    }

    const wildcardHandlers = this.listeners.get('*');
    if (wildcardHandlers) {
      wildcardHandlers.forEach((cb) => {
        try {
          cb(event, payload, timestamp);
        } catch (err) {
          console.error('Error in WS wildcard handler:', err);
        }
      });
    }
  }

  async connect(forceNew = false) {
    this.shouldReconnect = true;
    this._bindNetworkEvents();
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    // Reuse existing active/connecting socket (prevents React 18 StrictMode double-connect error)
    if (
      !forceNew &&
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      this.setState(this.ws.readyState === WebSocket.OPEN ? 'CONNECTED' : 'CONNECTING');
      return;
    }

    const seq = ++this._connectSeq;
    this.cleanupReal();
    this.setState('CONNECTING');

    let targetWsUrl = this.wsUrl;
    try {
      const ticketRes = await createWsTicket();
      if (!this.shouldReconnect || seq !== this._connectSeq) return;
      if (ticketRes?.ticket) {
        const sep = targetWsUrl.includes('?') ? '&' : '?';
        targetWsUrl = `${targetWsUrl}${sep}ticket=${encodeURIComponent(ticketRes.ticket)}`;
      }
    } catch (err) {
      if (!this.shouldReconnect || seq !== this._connectSeq) return;
      if (err?.status === 401 || err?.status === 403) {
        this.shouldReconnect = false;
        this.setState('UNAUTHORIZED');
        this.dispatchEvent('auth_revoked', {
          code: err.code || 'UNAUTHORIZED',
          message: err.message || 'WebSocket session authorization rejected.',
        });
        return;
      }
      this.setState('DISCONNECTED');
      this.scheduleReconnect();
      return;
    }

    if (!this.shouldReconnect || seq !== this._connectSeq) return;

    try {
      this.ws = new WebSocket(targetWsUrl);

      this.ws.onopen = () => {
        this.reconnectAttempts = 0;
        this.lastEventAt = new Date().toISOString();
        this.setState('CONNECTED');
        this.startHeartbeat();
      };

      this.ws.onmessage = (messageEvent) => {
        try {
          const envelope = JSON.parse(messageEvent.data);
          if (envelope && envelope.event) {
            if (envelope.event === 'pong') {
              this.lastEventAt = envelope.timestamp || new Date().toISOString();
              return;
            }
            this.dispatchEvent(envelope.event, envelope.data, envelope.timestamp);
          }
        } catch (err) {
          console.warn('WS message parse error:', err, messageEvent.data);
        }
      };

      this.ws.onerror = (err) => {
        console.warn('WS error:', err);
        this.setState('ERROR');
      };

      this.ws.onclose = (ev) => {
        this.stopHeartbeat();
        if (ev?.code === 4003) {
          this.shouldReconnect = false;
          this.setState('UNAUTHORIZED');
          this.dispatchEvent('auth_revoked', {
            code: 'WS_UNAUTHORIZED',
            message: ev.reason || 'Session authorization revoked or expired.',
          });
          return;
        }
        this.setState('DISCONNECTED');
        if (this.shouldReconnect) {
          this.scheduleReconnect();
        }
      };
    } catch (err) {
      console.error('WS initiation error:', err);
      this.setState('ERROR');
      if (this.shouldReconnect) {
        this.scheduleReconnect();
      }
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    const baseDelay = Math.min(850 * Math.pow(1.6, Math.min(this.reconnectAttempts, 8)), this.maxReconnectDelay);
    const jitter = Math.round(Math.random() * 250);
    const delay = Math.min(this.maxReconnectDelay, baseDelay + jitter);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ event: 'ping' });
      }
    }, 15000);
  }

  stopHeartbeat() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(typeof data === 'string' ? data : JSON.stringify(data));
    }
  }

  cleanupReal() {
    this.stopHeartbeat();
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      sock.onmessage = null;
      sock.onclose = null;
      if (sock.readyState === WebSocket.OPEN) {
        sock.onopen = null;
        sock.onerror = null;
        sock.close();
      } else if (sock.readyState === WebSocket.CONNECTING) {
        sock.onopen = () => sock.close();
        sock.onerror = () => {};
      }
    }
  }

  disconnect(immediate = false) {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (immediate) {
      this._unbindNetworkEvents();
      this.cleanupReal();
      this.setState('DISCONNECTED');
      return;
    }
    // Brief deferral absorbs React 18 StrictMode immediate unmount -> remount cycle cleanly
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;
      if (!this.shouldReconnect) {
        this._unbindNetworkEvents();
        this.cleanupReal();
        this.setState('DISCONNECTED');
      }
    }, 60);
  }

  reconnect() {
    this.disconnect(true);
    this.connect(true);
  }
}

export const WS_EVENTS = Object.freeze({
  DEVICE_CONNECTED: 'device_connected',
  DEVICE_DISCONNECTED: 'device_disconnected',
  FRAME_CAPTURED: 'frame_captured',
  FRAME_SEALED: 'frame_sealed',
  INTEGRITY_UPDATE: 'integrity_update',
  VERIFICATION_RESULT: 'verification_result',
  INCIDENT_CREATED: 'incident_created',
  CHECKPOINT_CREATED: 'checkpoint_created',
  STREAM_INTERRUPTED: 'stream_interrupted',
  PROCESSING_PROGRESS: 'processing_progress',
  OBSERVER_REVOKED: 'observer_revoked',
  SESSION_SHUTDOWN: 'session_shutdown',
  AUTH_REVOKED: 'auth_revoked',
});

export const socketService = new SocketService();
