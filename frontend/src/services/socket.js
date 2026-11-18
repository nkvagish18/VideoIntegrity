/**
 * VideoIntegrity — Centralized WebSocket Service Layer (Production Live Backend)
 * Location: frontend/src/services/socket.js
 *
 * Strict adherence to docs/API_CONTRACT.md (Section 6: ws://HOST:8000/ws/live).
 */

const DEFAULT_WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:8000/ws/live';
const STORAGE_KEY_WS_URL = 'videointegrity_ws_url';

class SocketService {
  constructor() {
    this.ws = null;
    this.wsUrl = localStorage.getItem(STORAGE_KEY_WS_URL) || DEFAULT_WS_URL;
    this.state = 'DISCONNECTED'; // 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR'
    this.listeners = new Map();
    this.stateListeners = new Set();
    this.reconnectTimer = null;
    this.disconnectTimer = null;
    this.pingTimer = null;
    this.shouldReconnect = true;
    this.reconnectAttempts = 0;
    this.maxReconnectDelay = 10000;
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

  setState(newState) {
    if (this.state !== newState) {
      this.state = newState;
      this.stateListeners.forEach((cb) => {
        try {
          cb(newState);
        } catch (e) {
          console.error('WS state listener error:', e);
        }
      });
    }
  }

  onStateChange(callback) {
    this.stateListeners.add(callback);
    callback(this.state);
    return () => this.stateListeners.delete(callback);
  }

  /**
   * Subscribe to WebSocket events defined in Section 6:
   * 'frame_update' | 'integrity_update' | 'verification_result' | 'tamper_alert' | 'stream_status' | '*'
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
      }
    };
  }

  dispatchEvent(event, payload, timestamp) {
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

  connect(forceNew = false) {
    this.shouldReconnect = true;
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
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) &&
      this.ws.url === this.wsUrl
    ) {
      this.setState(this.ws.readyState === WebSocket.OPEN ? 'CONNECTED' : 'CONNECTING');
      return;
    }

    this.cleanupReal();
    this.setState('CONNECTING');

    try {
      this.ws = new WebSocket(this.wsUrl);

      this.ws.onopen = () => {
        this.setState('CONNECTED');
        this.reconnectAttempts = 0;
        this.startHeartbeat();
      };

      this.ws.onmessage = (messageEvent) => {
        try {
          const envelope = JSON.parse(messageEvent.data);
          if (envelope && envelope.event) {
            if (envelope.event === 'pong') {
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

      this.ws.onclose = () => {
        this.stopHeartbeat();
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
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(1.5, this.reconnectAttempts), this.maxReconnectDelay);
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
        // Close cleanly once handshake completes to avoid browser 'closed before established' error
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
      this.cleanupReal();
      this.setState('DISCONNECTED');
      return;
    }
    // Brief deferral absorbs React 18 StrictMode immediate unmount -> remount cycle cleanly
    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;
      if (!this.shouldReconnect) {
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

export const socketService = new SocketService();
