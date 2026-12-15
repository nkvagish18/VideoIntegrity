/**
 * FrameSeal 2.0 WebRTC Peer Connection Manager
 * Location: frontend/src/services/webrtc.js
 *
 * Supports:
 * - Multiple simultaneous viewers (Laptop 1 Host + Laptop 2 Secondary Viewer) per phone camera.
 * - Independent WebRTC signaling per channel (/ws/signaling/:channelId) with token isolation.
 * - Live front/rear camera switching via RTCRtpSender.replaceTrack() without dropping viewers.
 * - Automatic signaling & ICE recovery after transient Wi-Fi / network interruptions.
 */

import { apiConfig, createWsTicket } from './api';

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

function generatePeerId(role) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${role}_${Date.now().toString(36)}_${rand}`;
}

export class WebRTCConnection {
  constructor({
    channelId,
    role = 'receiver',
    token = null,
    localStream = null,
    onTrack,
    onRemoteStreamRemoved,
    onStateChange,
    onError,
    onCommand,
    onViewerCountChange,
  }) {
    this.channelId = channelId;
    this.role = role === 'sender' ? 'sender' : 'receiver';
    this.token = token;
    this.localStream = localStream;
    this.peerId = generatePeerId(this.role);

    this.onTrack = onTrack || (() => {});
    this.onRemoteStreamRemoved = onRemoteStreamRemoved || (() => {});
    this.onStateChange = onStateChange || (() => {});
    this.onError = onError || (() => {});
    this.onCommand = onCommand || (() => {});
    this.onViewerCountChange = onViewerCountChange || (() => {});

    this.ws = null;
    this.peers = new Map(); // remotePeerId -> { pc, remoteDescriptionSet, iceQueue }
    this.isClosed = false;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectAttempts = 0;

    this._handleOnline = () => {
      if (!this.isClosed && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
        this._scheduleReconnect(100);
      }
    };
    this._handleOffline = () => {
      if (!this.isClosed) {
        this.onStateChange('reconnecting');
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this._handleOnline);
      window.addEventListener('offline', this._handleOffline);
    }

    this._initSignaling();
  }

  _getSignalingUrl(ticket = null) {
    const baseUrl = apiConfig.getBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8000');
    const wsProto = baseUrl.startsWith('https') ? 'wss' : 'ws';
    const cleanHost = baseUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    const params = new URLSearchParams({
      role: this.role,
      peer_id: this.peerId,
    });
    if (this.token) {
      params.set('token', this.token);
    }
    if (ticket) {
      params.set('ticket', ticket);
    }
    return `${wsProto}://${cleanHost}/ws/signaling/${encodeURIComponent(this.channelId)}?${params.toString()}`;
  }

  async _initSignaling() {
    if (this.isClosed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    let ticket = null;
    if (this.role === 'receiver' && !this.token) {
      try {
        const res = await createWsTicket();
        ticket = res?.ticket || null;
      } catch (err) {
        if (this.isClosed) return;
        if (err?.status === 401 || err?.status === 403) {
          this.onStateChange('session_closed');
          this.onError(new Error(err.message || 'Signaling authorization denied.'));
          return;
        }
      }
      if (this.isClosed) return;
    }

    const wsUrl = this._getSignalingUrl(ticket);
    try {
      this.ws = new WebSocket(wsUrl);
    } catch (err) {
      this.onError(err);
      this._scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.onStateChange('signaling_connected');
      this._startPing();
    };

    this.ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        await this._handleSignalingMessage(msg);
      } catch (err) {
        console.error('Signaling message handler error:', err);
      }
    };

    this.ws.onerror = () => {
      if (!this.isClosed) {
        this.onError(new Error('WebRTC signaling socket interrupted'));
      }
    };

    this.ws.onclose = (ev) => {
      this._stopPing();
      if (this.isClosed) return;
      if (ev.code === 4001 || ev.code === 4003) {
        this.onStateChange('session_closed');
        this.onError(new Error(ev.reason || 'Signaling session expired or disconnected'));
        return;
      }
      this.onStateChange('reconnecting');
      this._scheduleReconnect();
    };
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 15000);
  }

  _stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _scheduleReconnect(explicitDelayMs = null) {
    if (this.isClosed || this.reconnectTimer) return;
    const delay =
      explicitDelayMs !== null
        ? explicitDelayMs
        : Math.min(8000, 1000 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._closeAllPeers(false);
      this._initSignaling();
    }, delay);
  }

  _sendSignal(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  _createPeerEntry(remotePeerId) {
    const existing = this.peers.get(remotePeerId);
    if (existing) {
      try {
        existing.pc.close();
      } catch (e) {}
    }

    const pc = new RTCPeerConnection(RTC_CONFIG);
    const entry = {
      pc,
      remoteDescriptionSet: false,
      iceQueue: [],
      remoteStream: null,
    };
    this.peers.set(remotePeerId, entry);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this._sendSignal({
          type: 'candidate',
          to_peer_id: remotePeerId,
          candidate: event.candidate,
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.isClosed) return;
      const st = pc.connectionState;
      this.onStateChange(st);
      if (st === 'disconnected') {
        if (entry.disconnectTimer) clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = setTimeout(() => {
          if (this.isClosed || pc.connectionState !== 'disconnected') return;
          if (this.role === 'sender' && typeof pc.restartIce === 'function') {
            try {
              pc.restartIce();
              this._sendOfferToViewer(remotePeerId);
            } catch {}
          }
        }, 2500);
      } else if (entry.disconnectTimer) {
        clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = null;
      }
      if (st === 'failed') {
        if (this.role === 'sender' && typeof pc.restartIce === 'function') {
          pc.restartIce();
          this._sendOfferToViewer(remotePeerId);
        } else {
          this.onError(new Error('WebRTC peer connection failed'));
        }
      }
    };

    pc.ontrack = (event) => {
      const stream =
        (event.streams && event.streams[0]) || new MediaStream([event.track]);
      entry.remoteStream = stream;
      if (event.track) {
        event.track.onmute = () => {
          if (!this.isClosed) this.onStateChange('track_muted');
        };
        event.track.onunmute = () => {
          if (!this.isClosed) this.onStateChange('connected');
        };
        event.track.onended = () => {
          if (!this.isClosed) {
            this.onRemoteStreamRemoved(remotePeerId);
          }
        };
      }
      this.onTrack(stream, remotePeerId);
    };

    if (this.role === 'sender' && this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, this.localStream);
      });
    }

    return entry;
  }

  async _sendOfferToViewer(viewerPeerId) {
    let entry = this.peers.get(viewerPeerId);
    if (!entry) {
      entry = this._createPeerEntry(viewerPeerId);
    }
    try {
      const offer = await entry.pc.createOffer({
        offerToReceiveVideo: false,
        offerToReceiveAudio: false,
      });
      await entry.pc.setLocalDescription(offer);
      this._sendSignal({
        type: 'offer',
        to_peer_id: viewerPeerId,
        sdp: offer,
      });
    } catch (err) {
      console.warn(`Failed to send WebRTC offer to ${viewerPeerId}:`, err);
    }
  }

  _updateViewerCount() {
    if (this.role === 'sender') {
      this.onViewerCountChange(this.peers.size);
    }
  }

  async _handleSignalingMessage(msg) {
    if (!msg || !msg.type) return;

    switch (msg.type) {
      case 'welcome': {
        const peers = Array.isArray(msg.peers) ? msg.peers : [];
        if (this.role === 'sender') {
          const viewers = peers.filter((p) => p.role === 'receiver');
          for (const v of viewers) {
            await this._sendOfferToViewer(v.peer_id);
          }
          this._updateViewerCount();
        } else {
          const hasSender = peers.some((p) => p.role === 'sender');
          if (!hasSender) {
            this.onStateChange('waiting_for_sender');
          }
        }
        break;
      }

      case 'viewer_joined': {
        if (this.role === 'sender' && msg.peer_id) {
          await this._sendOfferToViewer(msg.peer_id);
          this._updateViewerCount();
        }
        break;
      }

      case 'sender_joined': {
        if (this.role === 'receiver') {
          this.onStateChange('connecting');
        }
        break;
      }

      case 'offer': {
        if (this.role === 'receiver' && msg.from_peer_id && msg.sdp) {
          const entry = this._createPeerEntry(msg.from_peer_id);
          await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          entry.remoteDescriptionSet = true;
          await this._drainIceCandidates(entry);

          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          this._sendSignal({
            type: 'answer',
            to_peer_id: msg.from_peer_id,
            sdp: answer,
          });
        }
        break;
      }

      case 'answer': {
        if (this.role === 'sender' && msg.from_peer_id && msg.sdp) {
          const entry = this.peers.get(msg.from_peer_id);
          if (entry) {
            await entry.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
            entry.remoteDescriptionSet = true;
            await this._drainIceCandidates(entry);
          }
        }
        break;
      }

      case 'candidate': {
        if (msg.candidate && msg.from_peer_id) {
          const entry = this.peers.get(msg.from_peer_id);
          if (!entry) break;
          const candidate = new RTCIceCandidate(msg.candidate);
          if (entry.remoteDescriptionSet) {
            await entry.pc.addIceCandidate(candidate);
          } else {
            entry.iceQueue.push(candidate);
          }
        }
        break;
      }

      case 'peer_left': {
        const leftId = msg.peer_id;
        if (leftId && this.peers.has(leftId)) {
          const entry = this.peers.get(leftId);
          try {
            entry.pc.close();
          } catch (e) {}
          this.peers.delete(leftId);
        }
        if (this.role === 'sender') {
          this._updateViewerCount();
        } else if (msg.role === 'sender') {
          this.onRemoteStreamRemoved(leftId);
          this.onStateChange('peer_left');
        }
        break;
      }

      case 'stream_paused': {
        if (this.role === 'receiver') {
          this.onStateChange(msg.paused ? 'paused' : 'connected');
        }
        break;
      }

      case 'remote_command': {
        if (this.role === 'sender') {
          this.onCommand(msg);
        }
        break;
      }

      case 'session_closed': {
        this.isClosed = true;
        this._closeAllPeers(true);
        this.onStateChange('session_closed');
        break;
      }

      default:
        break;
    }
  }

  async _drainIceCandidates(entry) {
    while (entry.iceQueue.length > 0) {
      const candidate = entry.iceQueue.shift();
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch (err) {
        console.warn('Error adding buffered ICE candidate:', err);
      }
    }
  }

  async updateLocalStream(newStream) {
    this.localStream = newStream;
    if (this.role !== 'sender') return;
    const newVideoTrack = newStream ? newStream.getVideoTracks()[0] : null;

    for (const [viewerPeerId, entry] of this.peers.entries()) {
      const senders = entry.pc.getSenders();
      const videoSender = senders.find((s) => s.track && s.track.kind === 'video') || senders[0];
      if (videoSender) {
        await videoSender.replaceTrack(newVideoTrack);
      } else if (newVideoTrack && newStream) {
        entry.pc.addTrack(newVideoTrack, newStream);
        await this._sendOfferToViewer(viewerPeerId);
      }
    }
  }

  setPaused(paused) {
    if (this.role === 'sender') {
      this._sendSignal({ type: 'stream_paused', paused: Boolean(paused) });
    }
  }

  reconnect() {
    if (this.isClosed) return;
    this._closeAllPeers(true);
    if (this.ws) {
      try {
        this.ws.close();
      } catch (e) {}
      this.ws = null;
    }
    this._initSignaling();
  }

  _closeAllPeers(notifyRemoval) {
    for (const [pid, entry] of this.peers.entries()) {
      if (entry.disconnectTimer) {
        clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = null;
      }
      try {
        entry.pc.close();
      } catch (e) {}
      if (notifyRemoval && this.role === 'receiver') {
        this.onRemoteStreamRemoved(pid);
      }
    }
    this.peers.clear();
    if (this.role === 'sender') {
      this.onViewerCountChange(0);
    }
  }

  close() {
    this.isClosed = true;
    this._stopPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this._handleOnline);
      window.removeEventListener('offline', this._handleOffline);
    }
    this._closeAllPeers(false);
    if (this.ws) {
      try {
        this.ws.close();
      } catch (e) {}
      this.ws = null;
    }
    this.onStateChange('closed');
  }
}
