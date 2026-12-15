import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import gsap from 'gsap';
import QRCode from 'qrcode';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  Eye,
  EyeOff,
  FileSearch,
  FlipHorizontal,
  Focus,
  Globe,
  LayoutGrid,
  Link2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  Plus,
  Power,
  QrCode,
  Radio,
  RefreshCw,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
  Video,
  VideoOff,
  Wifi,
  WifiOff,
} from 'lucide-react';
import DevicePairingModal from '../devices/DevicePairingModal';
import {
  DashboardPanel,
  EmptyState,
  MetricCard,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';
import { FS_TRANSITIONS, fsScaleReveal } from '../ui/CommandSurface';
import { OperationalHealthPanel } from './OperationalHealthPanel';
import {
  cleanupDevices,
  createObserverSession,
  disconnectDevice,
  getDeviceNetworkInfo,
  getSourceChain,
  listDevices,
  revokeObserver,
  sendDeviceCommand,
  shutdownDemoSession,
  startDemoSession,
} from '../../services/api';
import { WS_EVENTS, socketService } from '../../services/socket';
import { WebRTCConnection } from '../../services/webrtc';

const ACTIVE_WEBRTC_STATUSES = new Set([
  'connected',
  'streaming',
  'paused',
  'reconnecting',
  'permission_denied',
  'camera_error',
]);

const MAX_DEVICE_FEED_ITEMS = 20;

function formatUtcShort(ts) {
  if (!ts) return '--';
  const str = String(ts);
  if (str.includes('T')) {
    return str.split('T')[1].replace('Z', '').slice(0, 12);
  }
  return str;
}

/**
 * Derive honest, non-inflated connection & streaming states from backend + WebRTC state.
 * Never claims STREAMING simply because a device is paired or connected.
 */
function resolveDeviceStates(device, hasRemoteStream, webrtcState) {
  const raw = String(device?.status || 'idle').toLowerCase();

  if (raw === 'disconnected' || raw === 'expired') {
    return {
      connectionState: 'DISCONNECTED',
      streamingState: raw === 'expired' ? 'EXPIRED' : 'OFFLINE',
      tone: 'neutral',
      pulse: false,
      detail: raw === 'expired' ? 'Pairing token expired' : 'Channel disconnected',
    };
  }

  if (raw === 'permission_denied' || raw === 'camera_error') {
    return {
      connectionState: 'INTERRUPTED',
      streamingState: raw === 'permission_denied' ? 'PERMISSION DENIED' : 'CAMERA ERROR',
      tone: 'red',
      pulse: true,
      detail: device?.last_error || 'Mobile camera interrupted',
    };
  }

  if (raw === 'paused') {
    return {
      connectionState: 'ONLINE',
      streamingState: 'IDLE (PAUSED)',
      tone: 'amber',
      pulse: false,
      detail: 'Capture paused cleanly',
    };
  }

  if (raw === 'idle') {
    return {
      connectionState: 'IDLE',
      streamingState: 'AWAITING QR SCAN',
      tone: 'amber',
      pulse: true,
      detail: 'QR token pending mobile scan',
    };
  }

  if (raw === 'reconnecting' || webrtcState === 'reconnecting') {
    return {
      connectionState: 'CONNECTING',
      streamingState: 'RECONNECTING',
      tone: 'amber',
      pulse: true,
      detail: 'Recovering mobile link',
    };
  }

  if (raw === 'streaming') {
    if (hasRemoteStream) {
      return {
        connectionState: 'ONLINE',
        streamingState: 'STREAMING',
        tone: 'green',
        pulse: true,
        detail: 'Live WebRTC video + sealing active',
      };
    }
    return {
      connectionState: 'CONNECTING',
      streamingState: 'LINKING VIDEO',
      tone: 'blue',
      pulse: true,
      detail: `Camera active · WebRTC: ${webrtcState || 'negotiating'}`,
    };
  }

  // 'connected' / 'paired' — online but not yet actively streaming video
  return {
    connectionState: webrtcState === 'connected' || webrtcState === 'signaling_connected' ? 'ONLINE' : 'CONNECTING',
    streamingState: 'IDLE (PAIRED)',
    tone: 'cyan',
    pulse: false,
    detail: 'Paired & standby',
  };
}

function resolveSourceIntegrity(sourceTelemetry) {
  const vs = String(sourceTelemetry?.verification_status || '').toUpperCase();
  if (vs === 'TAMPERED' || vs === 'COMPROMISED') {
    return { label: 'COMPROMISED', tone: 'red', pulse: true };
  }
  if (vs === 'INTACT' && Number(sourceTelemetry?.total_frames || 0) > 0) {
    return { label: 'VERIFIED', tone: 'green', pulse: false };
  }
  return { label: 'UNVERIFIED', tone: 'neutral', pulse: false };
}

/**
 * Explicit 7-state device readiness matrix derived strictly from backend telemetry,
 * WebRTC connection state, and HTML <video> frame flow.
 */
function resolveSevenDeviceStages({
  device,
  sourceTelemetry,
  hasRemoteStream,
  webrtcState,
  videoFlowing,
  integrityMeta,
}) {
  const raw = String(device?.status || 'idle').toLowerCase();
  const isClosed = raw === 'disconnected' || raw === 'expired';
  const frameTotal = Number(sourceTelemetry?.total_frames ?? device?.frame_count ?? 0);

  const paired = !isClosed && raw !== 'idle';
  const connected = !isClosed && ['connected', 'streaming', 'paused', 'reconnecting'].includes(raw);
  const permOk =
    raw === 'permission_denied'
      ? 'red'
      : raw === 'camera_error'
      ? 'red'
      : ['streaming', 'paused'].includes(raw) || videoFlowing
      ? 'green'
      : connected
      ? 'amber'
      : 'neutral';
  const webrtcOk =
    webrtcState === 'connected' || hasRemoteStream
      ? 'green'
      : webrtcState === 'reconnecting' || raw === 'reconnecting'
      ? 'amber'
      : raw === 'streaming'
      ? 'cyan'
      : 'neutral';

  return [
    { key: 'paired', label: 'Paired', tone: isClosed ? 'neutral' : paired ? 'green' : 'amber' },
    { key: 'conn', label: 'Connected', tone: connected ? 'green' : isClosed ? 'red' : 'neutral' },
    {
      key: 'perm',
      label: raw === 'permission_denied' ? 'Perm Denied' : 'Cam Perm',
      tone: permOk,
    },
    { key: 'rtc', label: 'WebRTC', tone: webrtcOk },
    {
      key: 'flow',
      label: videoFlowing ? 'Flowing' : hasRemoteStream ? 'Buffering' : 'No Flow',
      tone: videoFlowing ? 'green' : hasRemoteStream ? 'cyan' : 'neutral',
    },
    {
      key: 'cap',
      label: raw === 'streaming' ? 'Capture' : raw === 'paused' ? 'Paused' : 'Standby',
      tone: raw === 'streaming' ? 'green' : raw === 'paused' ? 'amber' : 'neutral',
    },
    {
      key: 'seal',
      label: integrityMeta.label === 'COMPROMISED' ? 'Alert' : frameTotal > 0 ? 'Sealing' : '0 Sealed',
      tone:
        integrityMeta.label === 'COMPROMISED'
          ? 'red'
          : frameTotal > 0
          ? 'cyan'
          : 'neutral',
    },
  ];
}

function getDeviceEventMeta(kind) {
  switch (kind) {
    case 'paired':
      return { label: 'Device Paired', tone: 'cyan' };
    case 'connected':
      return { label: 'Device Connected', tone: 'blue' };
    case 'started':
      return { label: 'Stream Started', tone: 'green' };
    case 'paused':
      return { label: 'Stream Paused', tone: 'amber' };
    case 'resumed':
      return { label: 'Stream Resumed', tone: 'green' };
    case 'interrupted':
      return { label: 'Stream Interrupted', tone: 'red' };
    case 'disconnected':
    default:
      return { label: 'Device Disconnected', tone: 'neutral' };
  }
}

function seedDeviceFeedFromLogs(activityLogs = []) {
  const out = [];
  for (const log of activityLogs || []) {
    const kind = log?.details?.deviceEventKind;
    const msg = String(log?.message || '');
    let inferredKind = kind;
    if (!inferredKind) {
      if (msg.startsWith('Device paired')) inferredKind = 'paired';
      else if (msg.startsWith('Device connected')) inferredKind = 'connected';
      else if (msg.startsWith('Device disconnected')) inferredKind = 'disconnected';
      else if (msg.startsWith('STREAM INTERRUPTED') || msg.startsWith('Stream interrupted')) inferredKind = 'interrupted';
      else if (msg.startsWith('Stream resumed')) inferredKind = 'resumed';
      else if (msg.startsWith('Stream started')) inferredKind = 'started';
    }
    if (!inferredKind) continue;
    out.push({
      id: `seed-${log.id}`,
      kind: inferredKind,
      message: msg,
      timestamp: log.timestamp || new Date().toISOString(),
      sourceId: log.details?.source_id || log.details?.device_id || null,
    });
  }
  return out.slice(0, MAX_DEVICE_FEED_ITEMS);
}

function MobileFeedCard({
  device,
  sourceTelemetry,
  latestDeviceFrame,
  onDisconnect,
  onRemove,
  onVerifyDevice,
  onVerifySource,
  onCommand,
  onOpenPairing,
  isFocused = false,
  onToggleFocus,
  readOnly = false,
  cardSpanClass = '',
}) {
  const reducedMotion = useReducedMotion();
  const [remoteStream, setRemoteStream] = useState(null);
  const [webrtcState, setWebrtcState] = useState('idle');
  const [videoFlowing, setVideoFlowing] = useState(false);
  const [localPreviewPaused, setLocalPreviewPaused] = useState(false);
  const [busyCmd, setBusyCmd] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const cardRef = useRef(null);
  const videoRef = useRef(null);
  const webrtcRef = useRef(null);

  const shouldConnectWebRTC =
    Boolean(device.channel_id) && ACTIVE_WEBRTC_STATUSES.has(String(device.status || '').toLowerCase());

  // Track real browser fullscreen exit
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === cardRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Attach WebRTC MediaStream to video element cleanly and respect localPreviewPaused
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = remoteStream || null;
    if (!remoteStream) {
      setVideoFlowing(false);
      return;
    }
    if (localPreviewPaused) {
      el.pause?.();
      setVideoFlowing(false);
    } else {
      el.play?.().catch(() => {});
    }
  }, [remoteStream, localPreviewPaused]);

  // Isolated per-device WebRTC receiver lifecycle
  useEffect(() => {
    if (!shouldConnectWebRTC || !device.channel_id) {
      if (webrtcRef.current) {
        webrtcRef.current.close();
        webrtcRef.current = null;
      }
      setRemoteStream(null);
      setWebrtcState(device.status || 'disconnected');
      return undefined;
    }

    const conn = new WebRTCConnection({
      channelId: device.channel_id,
      role: 'receiver',
      onTrack: (stream) => {
        setRemoteStream(stream);
        setWebrtcState('connected');
      },
      onRemoteStreamRemoved: () => {
        setRemoteStream(null);
      },
      onStateChange: (state) => {
        setWebrtcState(state);
        if (state === 'peer_left' || state === 'session_closed' || state === 'paused') {
          setRemoteStream(null);
        }
      },
      onError: (err) => {
        console.debug(`[WebRTC ${device.device_id}]`, err.message);
      },
    });
    webrtcRef.current = conn;

    return () => {
      conn.close();
      if (webrtcRef.current === conn) {
        webrtcRef.current = null;
      }
    };
  }, [device.channel_id, device.device_id, shouldConnectWebRTC]);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === cardRef.current) {
        await document.exitFullscreen?.();
      } else if (cardRef.current) {
        await cardRef.current.requestFullscreen?.();
      }
    } catch {
      // Fullscreen denied
    }
  };

  const stateMeta = resolveDeviceStates(device, Boolean(remoteStream), webrtcState);
  const integrityMeta = resolveSourceIntegrity(sourceTelemetry);
  const isClosed = device.status === 'disconnected' || device.status === 'expired';
  const isPaused = device.status === 'paused';
  const isError = device.status === 'permission_denied' || device.status === 'camera_error';
  const liveFps = sourceTelemetry?.fps ?? device.fps ?? 0;
  const frameCount = sourceTelemetry?.total_frames ?? device.frame_count ?? 0;
  const sevenStages = useMemo(
    () =>
      resolveSevenDeviceStages({
        device,
        sourceTelemetry,
        hasRemoteStream: Boolean(remoteStream),
        webrtcState,
        videoFlowing: videoFlowing && !localPreviewPaused && !isPaused,
        integrityMeta,
      }),
    [device, sourceTelemetry, remoteStream, webrtcState, videoFlowing, localPreviewPaused, isPaused, integrityMeta]
  );

  const triggerCmd = async (cmd) => {
    if (readOnly) return;
    setBusyCmd(true);
    try {
      await onCommand?.(device.device_id, cmd);
    } finally {
      setBusyCmd(false);
    }
  };

  return (
    <motion.div
      ref={cardRef}
      variants={fsScaleReveal}
      initial={reducedMotion ? false : 'hidden'}
      animate="visible"
      transition={FS_TRANSITIONS.fast}
      className={`flex flex-col overflow-hidden rounded-2xl border min-w-0 ${cardSpanClass}`}
      style={{
        backgroundColor: 'var(--fs-surface)',
        borderColor:
          integrityMeta.tone === 'red'
            ? 'var(--fs-error-border)'
            : stateMeta.streamingState === 'STREAMING'
            ? 'var(--fs-glass-border)'
            : 'var(--fs-border)',
        boxShadow:
          integrityMeta.tone === 'red'
            ? 'var(--fs-glow-red)'
            : stateMeta.streamingState === 'STREAMING'
            ? 'var(--fs-glow-cyan)'
            : 'var(--fs-shadow-card)',
      }}
    >
      {/* Card Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b fs-divider"
        style={{ backgroundColor: 'var(--fs-surface-2)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--fs-accent-soft)',
              borderColor: 'var(--fs-glass-border)',
            }}
          >
            <Smartphone className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-display font-bold truncate">{device.device_name}</div>
            <div className="text-[10px] font-mono fs-text-muted truncate">
              {device.source_id || device.device_id}
              {device.camera_facing ? ` · ${device.camera_facing === 'user' ? 'Front Cam' : 'Rear Cam'}` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <StatusIndicator
            label={
              localPreviewPaused && remoteStream
                ? 'PREVIEW PAUSED'
                : stateMeta.streamingState
            }
            tone={localPreviewPaused && remoteStream ? 'amber' : stateMeta.tone}
            pulse={!localPreviewPaused && stateMeta.pulse}
            size="xs"
          />
          {onToggleFocus && (
            <button
              type="button"
              onClick={() => onToggleFocus(device.device_id)}
              className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors"
              style={
                isFocused
                  ? {
                      borderColor: 'var(--fs-cyan)',
                      color: 'var(--fs-cyan)',
                      backgroundColor: 'var(--fs-cyan-glow)',
                    }
                  : undefined
              }
              title={isFocused ? 'Return to grid view' : `Focus ${device.device_name}`}
              aria-label={isFocused ? 'Return to grid view' : `Focus ${device.device_name}`}
            >
              {isFocused ? <LayoutGrid className="w-3.5 h-3.5" /> : <Focus className="w-3.5 h-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={toggleFullscreen}
            className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors"
            title={isFullscreen ? 'Exit fullscreen' : `Fullscreen ${device.device_name}`}
            aria-label={isFullscreen ? 'Exit fullscreen' : `Fullscreen ${device.device_name}`}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* 16:9 WebRTC Video Surface or Honest Standby */}
      <div
        className="relative aspect-video w-full flex items-center justify-center overflow-hidden fs-grid-bg"
        style={{ backgroundColor: 'var(--fs-bg)' }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onPlaying={(e) => {
            if (e.currentTarget.videoWidth > 0 && !localPreviewPaused) {
              setVideoFlowing(true);
            }
          }}
          onLoadedData={(e) => {
            if (e.currentTarget.videoWidth > 0 && !localPreviewPaused) {
              setVideoFlowing(true);
            }
          }}
          onPause={() => setVideoFlowing(false)}
          onEmptied={() => setVideoFlowing(false)}
          className={`w-full h-full object-cover bg-black ${
            remoteStream && !isPaused && !localPreviewPaused ? 'block' : 'hidden'
          }`}
        />

        {(!remoteStream || isPaused || isClosed || isError || localPreviewPaused) && (
          <div className="flex flex-col items-center justify-center p-5 text-center space-y-2.5 max-w-xs z-10">
            {localPreviewPaused && remoteStream && !isPaused && !isClosed && !isError ? (
              <>
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-warning-bg)',
                    borderColor: 'var(--fs-warning-border)',
                    color: 'var(--fs-amber)',
                  }}
                >
                  <EyeOff className="w-6 h-6" />
                </div>
                <div className="text-xs font-display font-bold" style={{ color: 'var(--fs-amber)' }}>
                  Local Dashboard Preview Paused
                </div>
                <p className="text-[11px] fs-text-muted leading-relaxed">
                  Phone capture &amp; cryptographic sealing continue uninterrupted on {device.device_name}.
                </p>
                <button
                  type="button"
                  onClick={() => setLocalPreviewPaused(false)}
                  className="px-3.5 py-1.5 text-xs font-mono font-semibold rounded-xl border transition-colors"
                  style={{
                    backgroundColor: 'var(--fs-accent-soft)',
                    borderColor: 'var(--fs-glass-border)',
                    color: 'var(--fs-cyan)',
                  }}
                >
                  Resume Local Preview
                </button>
              </>
            ) : isError ? (
              <>
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-error-bg)',
                    borderColor: 'var(--fs-error-border)',
                    color: 'var(--fs-red)',
                  }}
                >
                  <VideoOff className="w-6 h-6" />
                </div>
                <div className="text-xs font-display font-bold" style={{ color: 'var(--fs-red)' }}>
                  {device.status === 'permission_denied'
                    ? 'Camera Permission Denied on Phone'
                    : 'Mobile Camera Error'}
                </div>
                <p className="text-[11px] fs-text-muted leading-relaxed">
                  {device.last_error ||
                    'Browser camera permission blocked or secure HTTPS origin missing.'}
                </p>
              </>
            ) : isClosed ? (
              <>
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border-strong)',
                    color: 'var(--fs-text-muted)',
                  }}
                >
                  <WifiOff className="w-6 h-6" />
                </div>
                <div className="text-xs font-display font-bold">
                  Session {device.status === 'expired' ? 'Expired' : 'Disconnected'}
                </div>
                <p className="text-[11px] fs-text-muted leading-relaxed">
                  WebRTC signaling channel closed. Pair again with a fresh single-use QR token.
                </p>
                {!readOnly && onOpenPairing && (
                  <button
                    type="button"
                    onClick={onOpenPairing}
                    className="px-3.5 py-1.5 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110"
                    style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                  >
                    Pair Again
                  </button>
                )}
              </>
            ) : isPaused ? (
              <>
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-warning-bg)',
                    borderColor: 'var(--fs-warning-border)',
                    color: 'var(--fs-amber)',
                  }}
                >
                  <Pause className="w-6 h-6" />
                </div>
                <div className="text-xs font-display font-bold" style={{ color: 'var(--fs-amber)' }}>
                  Camera Capture Paused
                </div>
                <p className="text-[11px] fs-text-muted leading-relaxed">
                  Session remains paired. Resume capture on the phone or press Start below.
                </p>
              </>
            ) : (
              <>
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border-strong)',
                    color: 'var(--fs-cyan)',
                  }}
                >
                  <Smartphone className={`w-6 h-6 ${!reducedMotion ? 'animate-pulse' : ''}`} />
                </div>
                <div className="text-xs font-display font-bold">
                  {device.status === 'idle'
                    ? 'Awaiting QR Code Scan'
                    : device.status === 'connected'
                    ? 'Paired · Standby for Camera Track'
                    : 'Negotiating WebRTC Video Track'}
                </div>
                <p className="text-[11px] font-mono fs-text-muted">
                  Link: {webrtcState || device.status}
                </p>
              </>
            )}
          </div>
        )}

        {/* Perimeter Corner Reticles */}
        <div className="pointer-events-none absolute inset-2">
          <span
            className="absolute top-0 left-0 w-3 h-3 border-t border-l"
            style={{ borderColor: 'var(--fs-cyan)', opacity: 0.45 }}
          />
          <span
            className="absolute top-0 right-0 w-3 h-3 border-t border-r"
            style={{ borderColor: 'var(--fs-cyan)', opacity: 0.45 }}
          />
          <span
            className="absolute bottom-0 left-0 w-3 h-3 border-b border-l"
            style={{ borderColor: 'var(--fs-cyan)', opacity: 0.45 }}
          />
          <span
            className="absolute bottom-0 right-0 w-3 h-3 border-b border-r"
            style={{ borderColor: 'var(--fs-cyan)', opacity: 0.45 }}
          />
        </div>

        {/* Perimeter Feed HUD */}
        <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 font-mono text-[10px]">
          <span className="px-2 py-0.5 rounded-md fs-glass font-semibold truncate">
            {remoteStream && !isPaused
              ? `WebRTC P2P · ${Number(liveFps || 0).toFixed(1)} FPS`
              : stateMeta.connectionState}
          </span>
          <StatusIndicator
            label={integrityMeta.label}
            tone={integrityMeta.tone}
            pulse={integrityMeta.pulse}
            size="xs"
          />
        </div>

        {frameCount > 0 && (
          <div className="pointer-events-none absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded-md fs-glass font-mono text-[10px] fs-text-muted">
            Sealed Frames: <strong style={{ color: 'var(--fs-text)' }}>{frameCount}</strong>
            {sourceTelemetry?.latest_source_seq ? ` (S#${sourceTelemetry.latest_source_seq})` : ''}
          </div>
        )}
      </div>

      {/* Forensic Metadata & Controls */}
      <div className="p-4 border-t fs-divider space-y-3">
        {/* 7-Stage Operational Readiness Matrix */}
        <div className="flex flex-wrap items-center gap-1 font-mono text-[9px]">
          {sevenStages.map((st) => {
            const pillStyle =
              st.tone === 'green'
                ? {
                    backgroundColor: 'var(--fs-success-bg)',
                    borderColor: 'var(--fs-success-border)',
                    color: 'var(--fs-green)',
                  }
                : st.tone === 'cyan'
                ? {
                    backgroundColor: 'var(--fs-accent-soft)',
                    borderColor: 'var(--fs-glass-border)',
                    color: 'var(--fs-cyan)',
                  }
                : st.tone === 'amber'
                ? {
                    backgroundColor: 'var(--fs-warning-bg)',
                    borderColor: 'var(--fs-warning-border)',
                    color: 'var(--fs-amber)',
                  }
                : st.tone === 'red'
                ? {
                    backgroundColor: 'var(--fs-error-bg)',
                    borderColor: 'var(--fs-error-border)',
                    color: 'var(--fs-red)',
                  }
                : {
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border)',
                    color: 'var(--fs-text-muted)',
                  };
            return (
              <span
                key={st.key}
                className="px-1.5 py-0.5 rounded border font-semibold uppercase tracking-wide"
                style={pillStyle}
              >
                {st.label}
              </span>
            );
          })}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono">
          <div
            className="p-2 rounded-xl border truncate"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <span className="fs-text-subtle block text-[9px] uppercase">Connection / Source</span>
            <span className="font-semibold">
              {stateMeta.connectionState} · {device.source_id || device.device_id}
            </span>
          </div>
          <div
            className="p-2 rounded-xl border truncate"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <span className="fs-text-subtle block text-[9px] uppercase">Sealed / Rate</span>
            <span className="font-semibold">
              {frameCount}f · {liveFps > 0 ? `${Number(liveFps).toFixed(1)} FPS` : '-- FPS'}
            </span>
          </div>
          <div
            className="p-2 rounded-xl border truncate col-span-2 sm:col-span-1"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <span className="fs-text-subtle block text-[9px] uppercase">Last Heartbeat</span>
            <span className="font-semibold">
              {device.last_heartbeat ? new Date(device.last_heartbeat).toLocaleTimeString() : '--'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10px] font-mono">
          <div
            className="p-2 rounded-xl border truncate"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <span className="fs-text-subtle block text-[9px] uppercase">Latest Frame SHA-256</span>
            <span style={{ color: 'var(--fs-cyan)' }}>
              {sourceTelemetry?.latest_frame_hash || latestDeviceFrame?.frame_hash || 'Awaiting frame...'}
            </span>
          </div>
          <div
            className="p-2 rounded-xl border truncate"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <span className="fs-text-subtle block text-[9px] uppercase">
              Source Chain ({integrityMeta.label})
            </span>
            <span style={{ color: integrityMeta.tone === 'red' ? 'var(--fs-red)' : 'var(--fs-green)' }}>
              {sourceTelemetry?.chain_head ||
                latestDeviceFrame?.source_chain_hash ||
                latestDeviceFrame?.chain_hash ||
                '—'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {remoteStream && !isClosed && (
              <button
                type="button"
                onClick={() => setLocalPreviewPaused((p) => !p)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors"
                title="Pause or resume local preview rendering without stopping phone capture"
              >
                {localPreviewPaused ? (
                  <Eye className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
                <span>{localPreviewPaused ? 'Show Preview' : 'Mute Preview'}</span>
              </button>
            )}

            {!readOnly && !isClosed && (
              <>
                <button
                  type="button"
                  onClick={() => triggerCmd(isPaused ? 'start' : 'stop')}
                  disabled={busyCmd}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors"
                  title={isPaused ? 'Resume mobile capture' : 'Pause mobile capture'}
                >
                  {isPaused ? (
                    <Play className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                  ) : (
                    <Pause className="w-3.5 h-3.5" style={{ color: 'var(--fs-amber)' }} />
                  )}
                  <span>{isPaused ? 'Resume' : 'Pause'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => triggerCmd('switch_camera')}
                  disabled={busyCmd}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors"
                  title="Switch Front / Rear camera"
                >
                  <FlipHorizontal className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                  <span>Flip</span>
                </button>
                <button
                  type="button"
                  onClick={() => webrtcRef.current?.reconnect()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors"
                  title="Reconnect WebRTC link"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Reconnect</span>
                </button>
              </>
            )}

            {!readOnly && (frameCount > 0 || latestDeviceFrame) && (onVerifySource || onVerifyDevice) && (
              <button
                type="button"
                onClick={() => {
                  const targetSourceId = sourceTelemetry?.source_id || device.source_id;
                  if (onVerifySource && targetSourceId) {
                    onVerifySource(targetSourceId);
                  } else if (onVerifyDevice) {
                    onVerifyDevice(device.device_id);
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl border transition-colors"
                style={{
                  backgroundColor: 'var(--fs-info-bg)',
                  borderColor: 'var(--fs-info-border)',
                  color: 'var(--fs-info-text)',
                }}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Verify Chain</span>
              </button>
            )}
          </div>

          {readOnly ? (
            <span className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-mono fs-text-muted">
              <Lock className="w-3 h-3" />
              <span>Observer View</span>
            </span>
          ) : isClosed ? (
            <button
              type="button"
              onClick={() => onRemove(device.device_id)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl transition-colors"
              style={{ color: 'var(--fs-red)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onDisconnect(device.device_id)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-mono font-semibold rounded-xl transition-colors"
              style={{ color: 'var(--fs-red)' }}
            >
              <VideoOff className="w-3.5 h-3.5" />
              <span>Disconnect</span>
            </button>
          )}
        </div>
      </div>
    </motion.div>
  );
}

export function MultiDeviceWallView({
  liveState,
  devices: propDevices,
  sources = [],
  recentFrames = [],
  checkpoints = [],
  incidents = [],
  verificationReport = null,
  simulationHistory = [],
  lastResetResult = null,
  activityLogs = [],
  backendStatus = 'connected',
  wsState = 'CONNECTED',
  wsHealth = null,
  lastEventName = null,
  lastUpdatedAt = null,
  operationalHealth = null,
  observers = [],
  sessionShutdownCount = 0,
  onMarkSessionShutdown,
  onRefreshHealth,
  onRefreshObservers,
  readOnly = false,
  onOpenFrameDetail,
  onVerifyDevice,
  onVerifySource,
  onVerifyChain,
  onStartStream,
  onStopStream,
  onRefreshAll,
  onNotify,
  onNavigate,
}) {
  const reducedMotion = useReducedMotion();
  const rootRef = useRef(null);
  const hostCardRef = useRef(null);
  const localVideoRef = useRef(null);
  const localStreamRef = useRef(null);
  const lastFeedStatusRef = useRef({});

  const [localDevices, setLocalDevices] = useState([]);
  const [networkInfo, setNetworkInfo] = useState(null);
  const [loading, setLoading] = useState(propDevices === undefined);
  const [pairingModalOpen, setPairingModalOpen] = useState(false);
  const [pairingDefaultName, setPairingDefaultName] = useState('Phone 1');
  const [showObserverQr, setShowObserverQr] = useState(false);
  const [observerQrUrl, setObserverQrUrl] = useState('');
  const [observerInviteUrl, setObserverInviteUrl] = useState('');
  const [observerInviteMeta, setObserverInviteMeta] = useState(null);
  const [mintingObserver, setMintingObserver] = useState(false);
  const [startingSession, setStartingSession] = useState(false);
  const [layoutMode, setLayoutMode] = useState('grid');
  const [focusedKey, setFocusedKey] = useState(null);
  const [swapMobileOrder, setSwapMobileOrder] = useState(false);
  const [endingSession, setEndingSession] = useState(false);
  const [demoChecklistOpen, setDemoChecklistOpen] = useState(false);
  const [localWebcamActive, setLocalWebcamActive] = useState(false);
  const [localCamError, setLocalCamError] = useState(null);
  const [hostFullscreen, setHostFullscreen] = useState(false);
  const [copiedViewerUrl, setCopiedViewerUrl] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [deviceFeed, setDeviceFeed] = useState(() => seedDeviceFeedFromLogs(activityLogs));
  const [sourceChainView, setSourceChainView] = useState({
    loading: false,
    source: null,
    chain_head: null,
    total_records: 0,
    records: [],
  });

  const devices = propDevices ?? localDevices;

  // GSAP subtle mount choreography (one-time entry, respects reduced motion)
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const ctx = gsap.context(() => {
        gsap.from('[data-wall-enter]', {
          opacity: 0,
          y: 14,
          duration: 0.45,
          stagger: 0.06,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        });
      }, rootRef);
      return () => ctx.revert();
    });
    return () => mm.revert();
  }, []);

  // Track browser fullscreen exit cleanly
  useEffect(() => {
    const onFsChange = () => {
      setHostFullscreen(document.fullscreenElement === hostCardRef.current);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Cleanup local webcam tracks on unmount
  useEffect(() => {
    return () => {
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
    };
  }, []);

  const pushDeviceEvent = useCallback((kind, message, sourceId = null) => {
    const ev = {
      id: `dev-${kind}-${sourceId || 'node'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      message,
      sourceId,
      timestamp: new Date().toISOString(),
    };
    setDeviceFeed((prev) => [ev, ...prev].slice(0, MAX_DEVICE_FEED_ITEMS));
  }, []);

  const refreshDevices = useCallback(async () => {
    setLoading(true);
    try {
      if (onRefreshAll) {
        await onRefreshAll();
      } else {
        const res = await listDevices();
        setLocalDevices(res.devices || []);
      }
    } catch (err) {
      console.warn('Failed to load devices:', err);
    } finally {
      setLoading(false);
    }
  }, [onRefreshAll]);

  // Network discovery + device WS feed listeners
  useEffect(() => {
    getDeviceNetworkInfo()
      .then((info) => setNetworkInfo(info))
      .catch(() => {});

    const unsubs = [
      socketService.subscribe('device_paired', (dev) => {
        pushDeviceEvent(
          'paired',
          `${dev.device_name || dev.device_id} paired via QR token`,
          dev.source_id || dev.device_id
        );
      }),
      socketService.subscribe(WS_EVENTS.DEVICE_CONNECTED, (dev) => {
        pushDeviceEvent(
          'connected',
          `${dev.device_name || dev.device_id} signaling channel connected`,
          dev.source_id || dev.device_id
        );
      }),
      socketService.subscribe('device_reconnected', (dev) => {
        pushDeviceEvent(
          'resumed',
          `${dev.device_name || dev.device_id} reconnected cleanly`,
          dev.source_id || dev.device_id
        );
      }),
      socketService.subscribe(WS_EVENTS.DEVICE_DISCONNECTED, (dev) => {
        pushDeviceEvent(
          'disconnected',
          `${dev.source_id || dev.device_id} disconnected (${dev.reason || 'closed'})`,
          dev.source_id || dev.device_id
        );
      }),
      socketService.subscribe(WS_EVENTS.STREAM_INTERRUPTED, (info) => {
        pushDeviceEvent(
          'interrupted',
          `${info.source_id || info.device_id || 'Device'} stream interrupted (${info.reason || 'link lost'})`,
          info.source_id || info.device_id
        );
      }),
      socketService.subscribe('device_state_updated', (dev) => {
        if (!dev?.device_id) return;
        const st = String(dev.status || '').toLowerCase();
        const prev = lastFeedStatusRef.current[dev.device_id];
        if (prev === st) return;
        lastFeedStatusRef.current[dev.device_id] = st;
        const label = dev.device_name || dev.device_id;
        if (st === 'streaming') {
          const isResumed = prev === 'paused' || prev === 'reconnecting';
          pushDeviceEvent(
            isResumed ? 'resumed' : 'started',
            `${label} ${isResumed ? 'camera stream resumed' : 'active WebRTC camera stream started'}`,
            dev.source_id || dev.device_id
          );
        } else if (st === 'paused') {
          pushDeviceEvent('paused', `${label} camera capture paused`, dev.source_id || dev.device_id);
        } else if (st === 'permission_denied' || st === 'camera_error') {
          pushDeviceEvent(
            'interrupted',
            `${label} camera error: ${dev.last_error || st}`,
            dev.source_id || dev.device_id
          );
        }
      }),
    ];

    if (propDevices !== undefined) {
      setLoading(false);
      return () => {
        unsubs.forEach((u) => u());
      };
    }

    refreshDevices();
    const interval = setInterval(refreshDevices, 5000);
    const refreshUnsubs = [
      socketService.subscribe(WS_EVENTS.DEVICE_CONNECTED, refreshDevices),
      socketService.subscribe(WS_EVENTS.DEVICE_DISCONNECTED, refreshDevices),
      socketService.subscribe('device_paired', refreshDevices),
      socketService.subscribe('device_state_updated', refreshDevices),
      socketService.subscribe('devices_cleaned', refreshDevices),
    ];

    return () => {
      clearInterval(interval);
      unsubs.forEach((u) => u());
      refreshUnsubs.forEach((u) => u());
    };
  }, [propDevices, pushDeviceEvent, refreshDevices]);

  // Keep selected source tab aligned with backend registered sources
  useEffect(() => {
    if (!sources.length) return;
    if (!selectedSourceId || !sources.some((s) => s.source_id === selectedSourceId)) {
      const mobileFirst = sources.find((s) => s.source_type === 'mobile_camera');
      setSelectedSourceId((mobileFirst || sources[0]).source_id);
    }
  }, [sources, selectedSourceId]);

  const activeSourceMeta = sources.find((s) => s.source_id === selectedSourceId) || null;

  const loadSelectedSourceChain = useCallback(async (sourceId) => {
    if (!sourceId) return;
    setSourceChainView((prev) => ({ ...prev, loading: true }));
    try {
      const data = await getSourceChain(sourceId, { limit: 500, offset: 0 });
      setSourceChainView({
        loading: false,
        source: data.source || null,
        chain_head: data.chain_head || null,
        total_records: data.total_records || 0,
        records: data.records || [],
      });
    } catch (err) {
      console.warn('Failed to load per-source chain:', err);
      setSourceChainView((prev) => ({ ...prev, loading: false }));
    }
  }, []);

  useEffect(() => {
    if (selectedSourceId) {
      loadSelectedSourceChain(selectedSourceId);
    }
  }, [selectedSourceId, activeSourceMeta?.total_frames, activeSourceMeta?.chain_head, loadSelectedSourceChain]);

  // Attach host local preview webcam stream
  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
  }, [localWebcamActive]);

  const toggleLocalWebcam = async () => {
    if (localWebcamActive) {
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
      }
      setLocalWebcamActive(false);
      setLocalCamError(null);
    } else {
      try {
        setLocalCamError(null);
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera API requires HTTPS or localhost.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        localStreamRef.current = stream;
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }
        setLocalWebcamActive(true);
      } catch (err) {
        setLocalCamError(err.message || 'Could not access host laptop camera.');
      }
    }
  };

  const toggleHostFullscreen = async () => {
    try {
      if (document.fullscreenElement === hostCardRef.current) {
        await document.exitFullscreen?.();
      } else if (hostCardRef.current) {
        await hostCardRef.current.requestFullscreen?.();
      }
    } catch {
      // Fullscreen denied
    }
  };

  const handleDisconnect = async (deviceId, purge = false) => {
    try {
      await disconnectDevice(deviceId, { purge });
      onNotify?.({
        variant: 'info',
        title: purge ? 'Device Session Removed' : 'Device Disconnected',
        message: `${deviceId} signaling channel closed.`,
      });
      refreshDevices();
    } catch (err) {
      console.warn('Disconnect error:', err);
    }
  };

  const handleCleanupDisconnected = async () => {
    try {
      const res = await cleanupDevices(true);
      onNotify?.({
        variant: 'success',
        title: 'Disconnected Sessions Cleaned',
        message: `Removed ${res.purged_devices || 0} closed device(s) and ${res.expired_tokens || 0} expired QR token(s).`,
      });
      refreshDevices();
    } catch (err) {
      onNotify?.({ variant: 'danger', title: 'Cleanup Failed', message: err.message });
    }
  };

  const handleRemoteCommand = async (deviceId, command) => {
    try {
      const res = await sendDeviceCommand(deviceId, command);
      if (!res.delivered) {
        onNotify?.({
          variant: 'warning',
          title: 'Device Signaling Offline',
          message: `${deviceId} is not currently listening on signaling WebSocket.`,
        });
      }
    } catch (err) {
      onNotify?.({ variant: 'danger', title: 'Command Error', message: err.message });
    }
  };

  const handleVerifyDevice = async (deviceId) => {
    if (!onVerifyDevice) return;
    const report = await onVerifyDevice(deviceId);
    if (report) {
      onNotify?.({
        variant: report.is_valid ? 'success' : 'danger',
        title: report.is_valid ? `${deviceId}: Integrity Verified` : `${deviceId}: Tampering Detected`,
        message: `${report.valid_records}/${report.total_records} frames verified in isolated session check.`,
      });
    }
  };

  const handleVerifySource = async (sourceId) => {
    if (!onVerifySource) return;
    const report = await onVerifySource(sourceId);
    if (report) {
      onNotify?.({
        variant: report.is_valid ? 'success' : 'danger',
        title: report.is_valid ? `${sourceId}: Source Chain Verified` : `${sourceId}: Tampering Detected`,
        message: `${report.valid_records}/${report.total_records} source-attributed frames verified.`,
      });
    }
    loadSelectedSourceChain(sourceId);
  };

  const mobileDevices = useMemo(
    () => devices.filter((d) => d.device_type === 'mobile_camera'),
    [devices]
  );

  // Honest fleet counts
  const streamingMobileCount = mobileDevices.filter((d) => d.status === 'streaming').length;
  const hostCaptureActive = liveState?.status === 'RUNNING';
  const totalStreamingCount = streamingMobileCount + (hostCaptureActive ? 1 : 0);
  const onlineOrConnectedMobileCount = mobileDevices.filter((d) =>
    ['connected', 'streaming', 'paused', 'reconnecting'].includes(String(d.status || '').toLowerCase())
  ).length;
  const closedMobileCount = mobileDevices.filter((d) =>
    ['disconnected', 'expired'].includes(String(d.status || '').toLowerCase())
  ).length;
  const nextDefaultPhoneName = `Phone ${
    mobileDevices.filter((d) => !['disconnected', 'expired'].includes(d.status)).length + 1
  }`;

  const anySourceCompromised = sources.some((s) =>
    ['TAMPERED', 'COMPROMISED'].includes(String(s.verification_status || '').toUpperCase())
  );
  const anySourceVerified = sources.some(
    (s) => String(s.verification_status || '').toUpperCase() === 'INTACT' && Number(s.total_frames || 0) > 0
  );

  const reversedFrames = useMemo(() => [...recentFrames].reverse(), [recentFrames]);
  const latestLaptopFrame =
    reversedFrames.find((f) => !f.device_id || f.device_id === 'dev_laptop_webcam') || null;
  const hostSourceMeta =
    sources.find((s) => s.source_id === 'src_laptop_webcam' || s.device_id === 'dev_laptop_webcam') || null;

  const isBackendOffline = backendStatus === 'unavailable';

  const viewerUrl = observerInviteUrl || '';

  useEffect(() => {
    let cancelled = false;
    if (!showObserverQr || !viewerUrl) {
      if (!viewerUrl) setObserverQrUrl('');
      return undefined;
    }
    QRCode.toDataURL(viewerUrl, {
      width: 210,
      margin: 1,
      color: { dark: '#0B0D12', light: '#FFFFFF' },
    })
      .then((url) => {
        if (!cancelled) setObserverQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setObserverQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [showObserverQr, viewerUrl]);

  const handleMintObserverInvite = async ({ copyToClipboard = false, toggleQr = false } = {}) => {
    if (readOnly || mintingObserver) return;
    if (toggleQr && showObserverQr) {
      setShowObserverQr(false);
      return;
    }
    setMintingObserver(true);
    try {
      const inv = await createObserverSession({ label: 'Laptop 2 Observer' });
      const url = inv?.observer_url || '';
      setObserverInviteUrl(url);
      setObserverInviteMeta(inv);
      if (toggleQr) setShowObserverQr(true);
      if (copyToClipboard && url) {
        try {
          await navigator.clipboard.writeText(url);
          setCopiedViewerUrl(true);
          setTimeout(() => setCopiedViewerUrl(false), 2000);
        } catch {
          // Clipboard API unavailable
        }
      }
      onRefreshObservers?.();
      onRefreshHealth?.();
      onNotify?.({
        variant: 'info',
        title: 'Single-Use Observer Invite Ready',
        message: 'Generated a short-lived single-use invite link for Laptop 2 (expires in 10 min if unclaimed).',
      });
    } catch (err) {
      onNotify?.({
        variant: 'danger',
        title: 'Observer Invite Error',
        message: err.message || 'Unable to mint observer invite.',
      });
    } finally {
      setMintingObserver(false);
    }
  };

  const handleStartNewSession = async () => {
    if (readOnly || startingSession) return;
    setStartingSession(true);
    try {
      const sess = await startDemoSession('Four-Device Live Demonstration');
      setObserverInviteUrl('');
      setObserverInviteMeta(null);
      setShowObserverQr(false);
      await Promise.all([refreshDevices(), onRefreshObservers?.(), onRefreshHealth?.()]);
      onNotify?.({
        variant: 'success',
        title: 'Fresh Demo Session Active',
        message: `Started session ${sess.demo_session_id}. Ready to mint new Phone/Observer invites.`,
      });
    } catch (err) {
      onNotify?.({
        variant: 'danger',
        title: 'Session Start Error',
        message: err.message || 'Unable to start demo session.',
      });
    } finally {
      setStartingSession(false);
    }
  };

  const handleRevokeObserver = async (observerId) => {
    if (readOnly) return;
    try {
      await revokeObserver(observerId);
      await Promise.all([onRefreshObservers?.(), onRefreshHealth?.()]);
      onNotify?.({
        variant: 'info',
        title: 'Observer Revoked',
        message: `Revoked ${observerId} and closed its live WebSocket / WebRTC streams immediately.`,
      });
    } catch (err) {
      onNotify?.({
        variant: 'danger',
        title: 'Revoke Failed',
        message: err.message || 'Unable to revoke observer session.',
      });
    }
  };

  const openPairingFor = (slotName) => {
    if (readOnly) return;
    setPairingDefaultName(slotName || nextDefaultPhoneName);
    setPairingModalOpen(true);
  };

  const toggleFocusCard = (key) => {
    if (layoutMode === 'focus' && focusedKey === key) {
      setLayoutMode('grid');
      setFocusedKey(null);
    } else {
      setLayoutMode('focus');
      setFocusedKey(key);
    }
  };

  const handleEndDemoSession = async () => {
    if (readOnly || endingSession) return;
    setEndingSession(true);
    try {
      const res = await shutdownDemoSession();
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
        if (localVideoRef.current) localVideoRef.current.srcObject = null;
        setLocalWebcamActive(false);
      }
      setObserverInviteUrl('');
      setObserverInviteMeta(null);
      setShowObserverQr(false);
      onMarkSessionShutdown?.();
      await Promise.all([refreshDevices(), onRefreshObservers?.(), onRefreshHealth?.()]);
      onNotify?.({
        variant: 'info',
        title: 'Demo Session Ended Securely',
        message: `Disconnected ${(res.disconnected_devices || []).length} phone(s) and revoked ${res.revoked_observers || 0} observer session(s). Sealed evidence preserved.`,
      });
    } catch (err) {
      onNotify?.({
        variant: 'danger',
        title: 'Session Shutdown Error',
        message: err.message || 'Could not stop session cleanly.',
      });
    } finally {
      setEndingSession(false);
    }
  };

  const orderedMobileDevices = useMemo(() => {
    if (!swapMobileOrder || mobileDevices.length < 2) return mobileDevices;
    const copy = [...mobileDevices];
    [copy[0], copy[1]] = [copy[1], copy[0]];
    return copy;
  }, [mobileDevices, swapMobileOrder]);

  const connectedWsClients = Number(liveState?.connected_ws_clients || 0);

  const fourDeviceNodes = useMemo(() => {
    const phone1 = mobileDevices[0] || null;
    const phone2 = mobileDevices[1] || null;
    const resolveMobileSlot = (dev, fallbackLabel) => {
      if (!dev) {
        return {
          title: fallbackLabel,
          status: 'UNPAIRED',
          tone: 'neutral',
          sub: 'Scan single-use QR',
        };
      }
      const st = resolveDeviceStates(dev, dev.status === 'streaming', dev.status);
      return {
        title: dev.device_name || fallbackLabel,
        status: st.streamingState,
        tone: st.tone,
        sub: `${dev.frame_count || 0}f sealed`,
      };
    };

    return [
      {
        id: 'laptop1',
        role: 'Laptop 1 · Host',
        icon: Monitor,
        status: hostCaptureActive
          ? 'SEALING LIVE'
          : localWebcamActive
          ? 'CAM PREVIEW'
          : isBackendOffline
          ? 'OFFLINE'
          : 'CONTROLLER',
        tone: hostCaptureActive || localWebcamActive ? 'green' : isBackendOffline ? 'red' : 'cyan',
        sub: `${hostSourceMeta?.total_frames ?? liveState?.frames_captured ?? 0}f host · HTTPS`,
      },
      {
        id: 'laptop2',
        role: 'Laptop 2 · Observer',
        icon: Globe,
        status: readOnly
          ? 'THIS OBSERVER'
          : connectedWsClients >= 2
          ? 'SYNCED (WS)'
          : 'STANDBY',
        tone: readOnly || connectedWsClients >= 2 ? 'blue' : 'neutral',
        sub: `${connectedWsClients} WS dashboard(s)`,
      },
      {
        id: 'phone1',
        role: 'Phone 1 · Source A',
        icon: Smartphone,
        ...resolveMobileSlot(phone1, 'Phone 1 Slot'),
      },
      {
        id: 'phone2',
        role: 'Phone 2 · Source B',
        icon: Smartphone,
        ...resolveMobileSlot(phone2, 'Phone 2 Slot'),
      },
    ];
  }, [
    mobileDevices,
    hostCaptureActive,
    localWebcamActive,
    isBackendOffline,
    hostSourceMeta,
    liveState,
    readOnly,
    connectedWsClients,
  ]);

  const judgeDemoSteps = useMemo(() => {
    const phonesWithFrames = mobileDevices.filter((d) => Number(d.frame_count || 0) > 0).length;
    const sourcesWithFrames = sources.filter((s) => Number(s.total_frames || 0) > 0).length;
    const phone1 = mobileDevices[0] || null;
    const phone2 = mobileDevices[1] || null;
    const activeObsCount = Number(
      operationalHealth?.session?.active_observers ??
        observers.filter((o) => o.status === 'active').length ??
        0
    );
    const demoSessStatus = operationalHealth?.session?.status || 'active';
    const hasSealedHashes = Boolean(liveState?.latest_chain_hash) || Number(liveState?.frames_captured || 0) > 0;
    const postResetClean =
      Boolean(lastResetResult) ||
      (simulationHistory.length > 0 && !liveState?.tamper_active && verificationReport?.is_valid === true);

    return [
      {
        num: 1,
        title: 'Create Active Demo Session',
        detail: operationalHealth?.session?.demo_session_id
          ? `Session ${operationalHealth.session.demo_session_id} (${demoSessStatus})${networkInfo?.https_configured ? ' · HTTPS LAN ready' : ''}.`
          : 'Initialize a fresh session boundary on Laptop 1 Host.',
        done: Boolean(operationalHealth?.session?.demo_session_id) && demoSessStatus === 'active',
        startSessionAction: true,
      },
      {
        num: 2,
        title: 'Pair Phone 1 (Camera Source A)',
        detail: phone1 ? `${phone1.device_name} paired (${phone1.source_id}).` : 'Scan Phone 1 single-use QR.',
        done: Boolean(phone1),
        actionSlot: 'Phone 1',
      },
      {
        num: 3,
        title: 'Pair Phone 2 (Camera Source B)',
        detail: phone2 ? `${phone2.device_name} paired (${phone2.source_id}).` : 'Scan Phone 2 single-use QR.',
        done: Boolean(phone2),
        actionSlot: 'Phone 2',
      },
      {
        num: 4,
        title: 'Connect Laptop 2 as Read-Only Observer',
        detail: readOnly
          ? 'Authenticated as Server-Enforced Observer.'
          : `${activeObsCount} authorized observer(s) · ${connectedWsClients} live WS client(s).`,
        done: readOnly || activeObsCount > 0 || connectedWsClients >= 2,
        observerInviteAction: true,
      },
      {
        num: 5,
        title: 'Start Both Camera Streams',
        detail: `${streamingMobileCount} mobile camera(s) streaming simultaneously.`,
        done: streamingMobileCount >= 2 || phonesWithFrames >= 2,
        tab: 'multidevice',
      },
      {
        num: 6,
        title: 'Capture & Seal Multi-Source Frames',
        detail: `${liveState?.frames_captured || 0} frame(s) sealed across ${sourcesWithFrames} active source(s).`,
        done: Number(liveState?.frames_captured || 0) > 0 && sourcesWithFrames > 0,
        tab: 'live',
      },
      {
        num: 7,
        title: 'Display SHA-256 Frame Hashes',
        detail: hasSealedHashes ? `Latest SHA-256 hash sealed (#${liveState?.latest_frame_id || 1}).` : 'Awaiting sealed frame hashes.',
        done: hasSealedHashes,
        tab: 'explorer',
      },
      {
        num: 8,
        title: 'Display FS1-LINK Chain Progression',
        detail: `${Number(liveState?.frames_captured || 0)} chained record(s) across ${sources.length} source(s).`,
        done: Number(liveState?.frames_captured || 0) >= 2,
        tab: 'chain',
      },
      {
        num: 9,
        title: 'Display Ed25519 Signed Checkpoint',
        detail: checkpoints.length > 0 ? `${checkpoints.length} Ed25519 signed checkpoint(s).` : 'Automatic signature every 15 frames.',
        done: checkpoints.length > 0,
        tab: 'checkpoints',
      },
      {
        num: 10,
        title: 'Verify Synchronized Observer Updates',
        detail: `WS ${wsState}${lastEventName ? ` · Last event: ${lastEventName}` : ''}`,
        done: wsState === 'CONNECTED' && (readOnly || activeObsCount > 0 || connectedWsClients >= 2),
        tab: 'multidevice',
      },
      {
        num: 11,
        title: 'Launch Isolated Attack Simulation',
        detail: liveState?.tamper_active ? 'Isolated sim_* alteration active.' : `${simulationHistory.length} simulation run(s).`,
        done: simulationHistory.length > 0 || Boolean(liveState?.tamper_active),
        tab: 'attack-lab',
      },
      {
        num: 12,
        title: 'Demonstrate Tampering Detection',
        detail: verificationReport?.is_valid === false ? `Violation flagged at Frame #${verificationReport.first_compromised_frame_id ?? 'N/A'}.` : 'Awaiting cryptographic tamper alert.',
        done: Boolean(liveState?.tamper_active && verificationReport?.is_valid === false),
        tab: 'attack-lab',
      },
      {
        num: 13,
        title: 'Inspect Forensic Incident & Replay',
        detail: `${incidents.length} persisted forensic incident(s).`,
        done: incidents.length > 0,
        tab: 'incidents',
      },
      {
        num: 14,
        title: 'Reset Simulation Copy',
        detail: lastResetResult ? `Reset completed (${lastResetResult.reset_mode}).` : 'Discard isolated sim_* copy cleanly.',
        done: Boolean(lastResetResult),
        tab: 'attack-lab',
      },
      {
        num: 15,
        title: 'Verify Original Production Evidence',
        detail: postResetClean ? 'Production vault 100% INTACT post-reset.' : 'Run vault verification after reset.',
        done: postResetClean && (verificationReport?.status === 'INTACT' || anySourceVerified),
        verifyAction: true,
      },
      {
        num: 16,
        title: 'End Demo Session & Revoke Credentials',
        detail: demoSessStatus === 'shutdown' || sessionShutdownCount > 0 ? 'Phones disconnected & observers revoked.' : 'Safely close phones & revoke observer tokens.',
        done: demoSessStatus === 'shutdown' || sessionShutdownCount > 0,
        endSessionAction: true,
      },
    ];
  }, [
    mobileDevices,
    sources,
    operationalHealth,
    observers,
    networkInfo,
    readOnly,
    connectedWsClients,
    streamingMobileCount,
    liveState,
    checkpoints.length,
    wsState,
    lastEventName,
    simulationHistory.length,
    verificationReport,
    incidents.length,
    lastResetResult,
    anySourceVerified,
    sessionShutdownCount,
  ]);
  const completedDemoCount = judgeDemoSteps.filter((s) => s.done).length;

  // Total cards in camera grid determines 2-col vs 3-col desktop packing
  const emptyPromptSlots = !readOnly && mobileDevices.length < 2 ? 1 : 0;
  const totalWallCards = orderedMobileDevices.length + emptyPromptSlots + 1;
  const wallGridCols =
    layoutMode === 'focus'
      ? 'grid-cols-1 xl:grid-cols-3'
      : totalWallCards >= 3
      ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
      : 'grid-cols-1 md:grid-cols-2';

  return (
    <div ref={rootRef} className="space-y-6">
      {/* Header & Top Controls */}
      <div data-wall-enter>
        <SectionHeader
          eyebrow={readOnly ? 'OBSERVER MULTI-DEVICE WALL (READ-ONLY)' : 'MULTI-DEVICE SURVEILLANCE WALL'}
          icon={Smartphone}
          title="Four-Device Camera Operations & Isolated Source Chains"
          description="Synchronize Laptop 1 Host, Laptop 2 Secondary Observer, Phone 1, and Phone 2 over WebRTC P2P with independent FS1-LINK source hash chains."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {!readOnly && closedMobileCount > 0 && (
                <button
                  type="button"
                  onClick={handleCleanupDisconnected}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors fs-touch-target"
                >
                  <Trash2 className="w-3.5 h-3.5" style={{ color: 'var(--fs-red)' }} />
                  <span>Purge Closed ({closedMobileCount})</span>
                </button>
              )}
              {!readOnly && (
                <button
                  type="button"
                  onClick={toggleLocalWebcam}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-mono font-semibold rounded-xl border transition-colors fs-touch-target"
                  style={{
                    backgroundColor: localWebcamActive ? 'var(--fs-error-bg)' : 'var(--fs-surface-2)',
                    borderColor: localWebcamActive ? 'var(--fs-error-border)' : 'var(--fs-border)',
                    color: localWebcamActive ? 'var(--fs-red)' : 'var(--fs-text)',
                  }}
                >
                  {localWebcamActive ? <VideoOff className="w-4 h-4" /> : <Video className="w-4 h-4" />}
                  <span>{localWebcamActive ? 'Stop Laptop Preview' : 'Laptop Cam Preview'}</span>
                </button>
              )}
              {!readOnly ? (
                <button
                  type="button"
                  onClick={() => openPairingFor(nextDefaultPhoneName)}
                  disabled={isBackendOffline}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110 disabled:opacity-45 fs-touch-target"
                  style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                >
                  <Plus className="w-4 h-4" />
                  <span>Connect {nextDefaultPhoneName}</span>
                </button>
              ) : (
                <span
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-bold rounded-xl border"
                  style={{
                    backgroundColor: 'var(--fs-info-bg)',
                    borderColor: 'var(--fs-info-border)',
                    color: 'var(--fs-info-text)',
                  }}
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Observer Synchronized</span>
                </span>
              )}
            </div>
          }
        />
      </div>

      {/* Command Centre Fleet Summary Cards */}
      <div data-wall-enter className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Active Streams"
          value={totalStreamingCount}
          unavailable={isBackendOffline}
          tone={totalStreamingCount > 0 ? 'green' : 'neutral'}
          icon={Radio}
          sub={`${streamingMobileCount} mobile · ${hostCaptureActive ? '1 host active' : 'host standby'}`}
        />
        <MetricCard
          label="Connected Mobiles"
          value={onlineOrConnectedMobileCount}
          unavailable={isBackendOffline}
          tone={onlineOrConnectedMobileCount > 0 ? 'cyan' : 'neutral'}
          icon={Smartphone}
          sub={`${mobileDevices.length} paired total · ${closedMobileCount} closed`}
        />
        <MetricCard
          label="Observer Sync (WS)"
          value={
            readOnly
              ? 'OBSERVER'
              : wsState === 'CONNECTED'
              ? 'SYNCED'
              : wsState === 'CONNECTING'
              ? 'SYNCING'
              : 'OFFLINE'
          }
          tone={wsState === 'CONNECTED' ? 'blue' : 'amber'}
          icon={Globe}
          sub={`${connectedWsClients} WS dashboard(s) · ${networkInfo?.https_configured ? 'HTTPS LAN ready' : 'HTTP Local'}`}
        />
        <MetricCard
          label="Isolated Source Chains"
          value={sources.length}
          unavailable={isBackendOffline}
          tone={anySourceCompromised ? 'red' : anySourceVerified ? 'green' : 'neutral'}
          icon={ShieldCheck}
          sub={
            anySourceCompromised
              ? 'Compromised source detected'
              : anySourceVerified
              ? 'Verified source chains present'
              : 'Awaiting verification'
          }
        />
      </div>

      {/* Central 4-Device Session Control & Synchronization Topology */}
      <div data-wall-enter>
        <DashboardPanel
          title="Four-Device Session Topology & Control"
          subtitle="Unified WebRTC + /ws/live + server-enforced RBAC across Laptop 1 Host, Laptop 2 Observer, Phone 1 & Phone 2"
          icon={Globe}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {!readOnly && (
                <>
                  <button
                    type="button"
                    onClick={handleStartNewSession}
                    disabled={isBackendOffline || startingSession}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors disabled:opacity-45"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${startingSession ? 'animate-spin' : ''}`} style={{ color: 'var(--fs-green)' }} />
                    <span>New Session</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openPairingFor('Phone 1')}
                    disabled={isBackendOffline}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors disabled:opacity-45"
                  >
                    <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                    <span>Pair Phone 1</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openPairingFor('Phone 2')}
                    disabled={isBackendOffline}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors disabled:opacity-45"
                  >
                    <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                    <span>Pair Phone 2</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMintObserverInvite({ toggleQr: true })}
                    disabled={isBackendOffline || mintingObserver}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors disabled:opacity-45"
                  >
                    <QrCode className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                    <span>{showObserverQr ? 'Hide Observer QR' : 'Observer QR'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMintObserverInvite({ copyToClipboard: true })}
                    disabled={isBackendOffline || mintingObserver}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors disabled:opacity-45"
                  >
                    {copiedViewerUrl ? (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedViewerUrl ? 'Copied Single-Use Invite' : 'Mint & Copy Observer Invite'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleEndDemoSession}
                    disabled={endingSession || isBackendOffline}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-mono font-bold transition-colors disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--fs-error-bg)',
                      borderColor: 'var(--fs-error-border)',
                      color: 'var(--fs-red)',
                    }}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{endingSession ? 'Ending...' : 'End Session'}</span>
                  </button>
                </>
              )}
            </div>
          }
        >
          <div className="space-y-3">
            {/* 4-Node Session Topology Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {fourDeviceNodes.map((node, idx) => {
                const Icon = node.icon;
                const activeTone = node.tone === 'green' || node.tone === 'cyan' || node.tone === 'blue';
                return (
                  <div
                    key={node.id}
                    className="relative p-3 rounded-xl border flex items-center justify-between gap-2.5 overflow-hidden"
                    style={{
                      backgroundColor: 'var(--fs-surface-2)',
                      borderColor: activeTone ? 'var(--fs-glass-border)' : 'var(--fs-border)',
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 rounded-lg border flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: 'var(--fs-surface)',
                          borderColor: 'var(--fs-border)',
                        }}
                      >
                        <Icon className="w-4 h-4" style={{ color: activeTone ? 'var(--fs-cyan)' : 'var(--fs-text-muted)' }} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[11px] font-display font-bold truncate">
                          {node.title || node.role}
                        </div>
                        <div className="text-[10px] font-mono fs-text-muted truncate">{node.role}</div>
                        <div className="text-[9px] font-mono fs-text-subtle truncate mt-0.5">{node.sub}</div>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <StatusIndicator
                        label={node.status}
                        tone={node.tone}
                        pulse={node.tone === 'green' && !reducedMotion}
                        size="xs"
                      />
                      {!reducedMotion && activeTone && idx < 3 && (
                        <motion.span
                          className="h-1 w-8 rounded-full"
                          style={{ backgroundColor: 'var(--fs-cyan)' }}
                          animate={{ opacity: [0.35, 1, 0.35] }}
                          transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Observer Access & Active Revocation Row */}
            <div
              className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3 rounded-xl border text-xs font-mono"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              <div className="space-y-1.5 min-w-0 flex-1">
                {readOnly ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--fs-blue)' }} />
                    <span className="font-semibold">
                      Laptop 2 Read-Only Observer Session Authorized
                    </span>
                    {operationalHealth?.session?.demo_session_id && (
                      <code className="px-2 py-0.5 rounded bg-black/10 dark:bg-white/10 text-[10px]">
                        Session: {operationalHealth.session.demo_session_id}
                      </code>
                    )}
                  </div>
                ) : observerInviteUrl ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">Single-Use Observer Invite (Laptop 2):</span>
                    <code className="px-2 py-0.5 rounded-md bg-black/10 dark:bg-white/10 text-[11px] break-all">
                      {observerInviteUrl}
                    </code>
                    {observerInviteMeta?.invite_expires_in_sec && (
                      <span className="text-[10px] fs-text-subtle">
                        (Single-use TTL {Math.round(observerInviteMeta.invite_expires_in_sec / 60)}m; scrubbed from URL after claim)
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--fs-cyan)' }} />
                    <span>
                      Click <strong>Mint &amp; Copy Observer Invite</strong> or <strong>Observer QR</strong> to issue a cryptographic single-use Laptop 2 read-only session.
                    </span>
                  </div>
                )}

                {!readOnly && observers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[10px] fs-text-subtle">Authorized Observers:</span>
                    {observers.slice(0, 5).map((obs) => {
                      const isActive = obs.status === 'active';
                      const isPending = obs.status === 'pending';
                      return (
                        <span
                          key={obs.observer_id}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border text-[10px]"
                          style={{
                            backgroundColor: 'var(--fs-surface)',
                            borderColor: isActive ? 'var(--fs-success-border)' : 'var(--fs-border)',
                          }}
                        >
                          <StatusIndicator
                            label={`${obs.label} (${obs.status.toUpperCase()})`}
                            tone={isActive ? 'green' : isPending ? 'amber' : 'neutral'}
                            size="xs"
                          />
                          {(isActive || isPending) && (
                            <button
                              type="button"
                              onClick={() => handleRevokeObserver(obs.observer_id)}
                              className="px-1.5 py-0.5 rounded text-[9px] font-bold transition hover:brightness-110"
                              style={{ color: 'var(--fs-red)' }}
                              title="Revoke Observer access immediately"
                            >
                              Revoke
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                )}

                <div className="text-[10px] fs-text-muted">
                  Sync State: <strong>{wsState}</strong>
                  {lastEventName ? ` · Last WS Event: ${lastEventName}` : ''}
                  {wsHealth?.reconnectAttempts > 0 ? ` · Reconnect retries: ${wsHealth.reconnectAttempts}` : ''}
                  {' · '}Server-enforced HTTP/WS/WebRTC RBAC; zero raw keys or long-lived tokens exposed in URLs.
                </div>
              </div>
              {showObserverQr && observerQrUrl && (
                <div className="flex items-center gap-3 p-2.5 rounded-xl bg-white text-[#0B0D12] border shrink-0 self-start lg:self-center">
                  <img
                    src={observerQrUrl}
                    alt="Laptop 2 Observer Invite QR"
                    className="w-24 h-24 rounded-md"
                  />
                  <div className="text-[10px] font-mono max-w-[145px] leading-snug">
                    <div className="font-bold">Laptop 2 Observer QR</div>
                    <div className="text-[#475569]">Single-use invite; claims HttpOnly scoped session and scrubs query code.</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </DashboardPanel>
      </div>

      {/* Camera Wall Toolbar: Grid vs Focus & Swap Camera Order */}
      <div data-wall-enter className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          <button
            type="button"
            onClick={() => {
              setLayoutMode('grid');
              setFocusedKey(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors"
            style={
              layoutMode === 'grid'
                ? {
                    backgroundColor: 'var(--fs-cyan-glow)',
                    borderColor: 'var(--fs-cyan)',
                    color: 'var(--fs-cyan)',
                  }
                : {
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border)',
                    color: 'var(--fs-text-muted)',
                  }
            }
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>Grid View</span>
          </button>
          <button
            type="button"
            onClick={() =>
              toggleFocusCard(focusedKey || orderedMobileDevices[0]?.device_id || 'host')
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors"
            style={
              layoutMode === 'focus'
                ? {
                    backgroundColor: 'var(--fs-cyan-glow)',
                    borderColor: 'var(--fs-cyan)',
                    color: 'var(--fs-cyan)',
                  }
                : {
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border)',
                    color: 'var(--fs-text-muted)',
                  }
            }
          >
            <Focus className="w-3.5 h-3.5" />
            <span>Focus One Camera</span>
          </button>
          {orderedMobileDevices.length >= 2 && (
            <button
              type="button"
              onClick={() => setSwapMobileOrder((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-semibold transition-colors"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
              <span>Swap Phone A / B</span>
            </button>
          )}
        </div>
        <div className="text-[11px] font-mono fs-text-muted">
          Click <Focus className="w-3 h-3 inline mx-0.5" /> on any feed to spotlight it · Local mute preview never stops phone capture.
        </div>
      </div>

      {/* Responsive Multi-Camera Video Wall (Phone 1 + Phone 2 + Host Laptop) */}
      <div data-wall-enter className={`grid ${wallGridCols} gap-5`}>
        {orderedMobileDevices.map((dev) => {
          const latestForDev =
            reversedFrames.find(
              (f) => (dev.source_id && f.source_id === dev.source_id) || f.device_id === dev.device_id
            ) || null;
          const sourceTelemetry =
            sources.find(
              (s) => (dev.source_id && s.source_id === dev.source_id) || s.device_id === dev.device_id
            ) || null;
          const isCardFocused = layoutMode === 'focus' && focusedKey === dev.device_id;
          return (
            <MobileFeedCard
              key={dev.device_id}
              device={dev}
              sourceTelemetry={sourceTelemetry}
              latestDeviceFrame={latestForDev}
              onDisconnect={(id) => handleDisconnect(id, false)}
              onRemove={(id) => handleDisconnect(id, true)}
              onVerifyDevice={onVerifyDevice ? handleVerifyDevice : undefined}
              onVerifySource={onVerifySource ? handleVerifySource : undefined}
              onCommand={readOnly ? undefined : handleRemoteCommand}
              onOpenPairing={readOnly ? undefined : () => openPairingFor(dev.device_name || nextDefaultPhoneName)}
              isFocused={isCardFocused}
              onToggleFocus={toggleFocusCard}
              readOnly={readOnly}
              cardSpanClass={isCardFocused ? 'xl:col-span-2' : ''}
            />
          );
        })}

        {/* Guided Empty Pairing Card for Phone 1 / Phone 2 */}
        {!readOnly && mobileDevices.length < 2 && (
          <div
            className="flex flex-col items-center justify-center p-6 rounded-2xl border-2 border-dashed text-center space-y-3.5 min-h-[290px]"
            style={{
              backgroundColor: 'var(--fs-surface-2)',
              borderColor: 'var(--fs-border-strong)',
            }}
          >
            <div
              className="p-3.5 rounded-2xl border"
              style={{
                backgroundColor: 'var(--fs-accent-soft)',
                borderColor: 'var(--fs-glass-border)',
                color: 'var(--fs-cyan)',
              }}
            >
              <Smartphone className="w-7 h-7" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-bold font-display">
                {mobileDevices.length === 0 ? 'Connect Phone 1 Camera' : 'Connect Phone 2 Camera'}
              </h3>
              <p className="text-xs fs-text-muted max-w-xs leading-relaxed">
                {mobileDevices.length === 0
                  ? 'Generate a temporary QR code to stream mobile video over WebRTC into an isolated hash chain.'
                  : 'Pair a second mobile camera simultaneously — both live streams appear side-by-side on Laptop 1 and Laptop 2.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openPairingFor(nextDefaultPhoneName)}
              disabled={isBackendOffline}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110 disabled:opacity-45"
              style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
            >
              <Plus className="w-4 h-4" />
              <span>Connect {nextDefaultPhoneName}</span>
            </button>
          </div>
        )}

        {/* Laptop 1 Host Primary Console Card */}
        <div
          ref={hostCardRef}
          className={`flex flex-col overflow-hidden rounded-2xl border min-w-0 ${
            layoutMode === 'focus' && focusedKey === 'host' ? 'xl:col-span-2' : ''
          }`}
          style={{
            backgroundColor: 'var(--fs-surface)',
            borderColor: 'var(--fs-border)',
            boxShadow: 'var(--fs-shadow-card)',
          }}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b fs-divider"
            style={{ backgroundColor: 'var(--fs-surface-2)' }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: 'var(--fs-info-bg)',
                  borderColor: 'var(--fs-info-border)',
                }}
              >
                <Monitor className="w-4 h-4" style={{ color: 'var(--fs-blue)' }} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-display font-bold truncate">Laptop 1 Host Console</div>
                <div className="text-[10px] font-mono fs-text-muted truncate">
                  src_laptop_webcam · Primary Host Node
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusIndicator
                label={
                  localWebcamActive
                    ? 'PREVIEWING'
                    : hostCaptureActive
                    ? 'STREAMING'
                    : isBackendOffline
                    ? 'OFFLINE'
                    : 'IDLE'
                }
                tone={
                  localWebcamActive || hostCaptureActive
                    ? 'green'
                    : isBackendOffline
                    ? 'amber'
                    : 'neutral'
                }
                pulse={localWebcamActive || hostCaptureActive}
                size="xs"
              />
              <button
                type="button"
                onClick={() => toggleFocusCard('host')}
                className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors"
                style={
                  layoutMode === 'focus' && focusedKey === 'host'
                    ? {
                        borderColor: 'var(--fs-cyan)',
                        color: 'var(--fs-cyan)',
                        backgroundColor: 'var(--fs-cyan-glow)',
                      }
                    : undefined
                }
                title={layoutMode === 'focus' && focusedKey === 'host' ? 'Return to grid view' : 'Focus Laptop 1 Host Console'}
                aria-label={layoutMode === 'focus' && focusedKey === 'host' ? 'Return to grid view' : 'Focus Laptop 1 Host Console'}
              >
                {layoutMode === 'focus' && focusedKey === 'host' ? (
                  <LayoutGrid className="w-3.5 h-3.5" />
                ) : (
                  <Focus className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={toggleHostFullscreen}
                className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors"
                title={hostFullscreen ? 'Exit fullscreen' : 'Fullscreen Laptop Host Console'}
                aria-label={hostFullscreen ? 'Exit fullscreen' : 'Fullscreen Laptop Host Console'}
              >
                {hostFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div
            className="relative aspect-video w-full flex items-center justify-center overflow-hidden fs-grid-bg"
            style={{ backgroundColor: 'var(--fs-bg)' }}
          >
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-cover bg-black ${localWebcamActive ? 'block' : 'hidden'}`}
            />
            {!localWebcamActive && (
              <div className="flex flex-col items-center justify-center p-6 text-center space-y-2.5 max-w-xs z-10">
                <div
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border-strong)',
                  }}
                >
                  <Camera className="w-6 h-6 fs-text-subtle" />
                </div>
                <div className="text-xs font-display font-bold">Host Camera Preview Standby</div>
                <p className="text-[11px] fs-text-muted leading-relaxed">
                  {localCamError ||
                    (hostCaptureActive
                      ? 'Backend OpenCV capture is sealing frames in Live Monitor.'
                      : 'Optional browser preview for the host webcam (does not alter sealed evidence).')}
                </p>
                {!readOnly ? (
                  <button
                    type="button"
                    onClick={toggleLocalWebcam}
                    className="px-3.5 py-1.5 text-xs font-mono font-semibold rounded-xl border transition-colors"
                    style={{
                      backgroundColor: 'var(--fs-accent-soft)',
                      borderColor: 'var(--fs-glass-border)',
                      color: 'var(--fs-cyan)',
                    }}
                  >
                    Enable Local Preview
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-mono fs-text-muted rounded-xl border fs-surface-2">
                    <Lock className="w-3 h-3" />
                    <span>Managed by Laptop 1 Host</span>
                  </span>
                )}
              </div>
            )}

            <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 font-mono text-[10px]">
              <span className="px-2 py-0.5 rounded-md fs-glass font-semibold">
                {hostCaptureActive
                  ? `${Number(liveState?.fps || 0).toFixed(1)} FPS SEALING`
                  : localWebcamActive
                  ? 'LOCAL WEBRTC PREVIEW'
                  : 'HOST STANDBY'}
              </span>
              <StatusIndicator
                label={liveState?.integrity_status || 'EMPTY'}
                tone={
                  liveState?.integrity_status === 'COMPROMISED'
                    ? 'red'
                    : liveState?.integrity_status === 'INTACT' && Number(liveState?.frames_captured || 0) > 0
                    ? 'green'
                    : 'neutral'
                }
                size="xs"
              />
            </div>
          </div>

          <div className="p-4 border-t fs-divider space-y-2.5 font-mono text-xs">
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div
                className="p-2 rounded-xl border"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                <span className="fs-text-subtle block text-[9px] uppercase">Host Sealed Frames</span>
                <span className="font-bold">
                  {hostSourceMeta?.total_frames ?? liveState?.frames_captured ?? 0} frames
                </span>
              </div>
              <div
                className="p-2 rounded-xl border"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                <span className="fs-text-subtle block text-[9px] uppercase">Integrity State</span>
                <span
                  className="font-bold"
                  style={{
                    color:
                      liveState?.integrity_status === 'COMPROMISED'
                        ? 'var(--fs-red)'
                        : liveState?.integrity_status === 'INTACT'
                        ? 'var(--fs-green)'
                        : 'var(--fs-text-muted)',
                  }}
                >
                  {liveState?.integrity_status || 'EMPTY'}
                </span>
              </div>
            </div>
            <div
              className="p-2 text-[10px] rounded-xl border truncate"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              <span className="fs-text-subtle block text-[9px] uppercase">Latest Chain Head</span>
              <span>{latestLaptopFrame?.chain_hash || liveState?.latest_chain_hash || '—'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Phase 5 Operational System Health & Authorization Panel */}
      <div data-wall-enter>
        <OperationalHealthPanel
          health={operationalHealth}
          backendStatus={backendStatus}
          wsState={wsState}
          wsHealth={wsHealth}
          streamState={liveState}
          sources={sources}
          devices={devices}
          checkpoints={checkpoints}
          lastEventName={lastEventName}
          lastUpdatedAt={lastUpdatedAt}
          readOnly={readOnly}
          onRefresh={onRefreshHealth}
        />
      </div>

      {/* Collapsible Guided 16-Step Judge Demo Checklist (Strictly Grounded in Real State) */}
      <div data-wall-enter>
        <DashboardPanel
          title={`Guided 16-Step Live Judge Demo (${completedDemoCount}/16 Verified)`}
          subtitle="Tracks session setup, dual-phone WebRTC sealing, authorized observer sync, isolated attack simulation, reset, and session shutdown"
          icon={FileSearch}
          actions={
            <button
              type="button"
              onClick={() => setDemoChecklistOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold transition-colors"
            >
              {demoChecklistOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{demoChecklistOpen ? 'Collapse Guide' : 'Expand 16-Step Demo'}</span>
            </button>
          }
          bodyClassName={demoChecklistOpen ? 'space-y-3' : 'hidden'}
        >
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {judgeDemoSteps.map((step) => (
              <div
                key={step.num}
                className="p-3 rounded-xl border flex flex-col justify-between gap-2 text-xs"
                style={{
                  backgroundColor: 'var(--fs-surface-2)',
                  borderColor: step.done ? 'var(--fs-success-border)' : 'var(--fs-border)',
                }}
              >
                <div className="flex items-start gap-2">
                  {step.done ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--fs-green)' }} />
                  ) : (
                    <Circle className="w-4 h-4 shrink-0 mt-0.5 fs-text-subtle" />
                  )}
                  <div className="min-w-0">
                    <div className="font-display font-bold text-xs">
                      {step.num}. {step.title}
                    </div>
                    <p className="text-[11px] font-mono fs-text-muted mt-0.5 leading-snug">
                      {step.detail}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 font-mono text-[10px]">
                  <StatusIndicator
                    label={step.done ? 'VERIFIED' : 'PENDING'}
                    tone={step.done ? 'green' : 'neutral'}
                    size="xs"
                  />
                  {!readOnly && step.startSessionAction && (
                    <button
                      type="button"
                      onClick={handleStartNewSession}
                      disabled={isBackendOffline || startingSession}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--fs-border)',
                        backgroundColor: 'var(--fs-surface)',
                        color: 'var(--fs-green)',
                      }}
                    >
                      New Session
                    </button>
                  )}
                  {!readOnly && step.observerInviteAction && (
                    <button
                      type="button"
                      onClick={() => handleMintObserverInvite({ copyToClipboard: true })}
                      disabled={isBackendOffline || mintingObserver}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--fs-border)',
                        backgroundColor: 'var(--fs-surface)',
                        color: 'var(--fs-blue)',
                      }}
                    >
                      Copy Invite
                    </button>
                  )}
                  {!readOnly && step.actionSlot && (
                    <button
                      type="button"
                      onClick={() => openPairingFor(step.actionSlot)}
                      disabled={isBackendOffline}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--fs-border)',
                        backgroundColor: 'var(--fs-surface)',
                        color: 'var(--fs-cyan)',
                      }}
                    >
                      Pair {step.actionSlot}
                    </button>
                  )}
                  {!readOnly && step.verifyAction && onVerifyChain && (
                    <button
                      type="button"
                      onClick={onVerifyChain}
                      disabled={isBackendOffline}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--fs-border)',
                        backgroundColor: 'var(--fs-surface)',
                        color: 'var(--fs-cyan)',
                      }}
                    >
                      Verify Vault
                    </button>
                  )}
                  {!readOnly && step.endSessionAction && (
                    <button
                      type="button"
                      onClick={handleEndDemoSession}
                      disabled={isBackendOffline || endingSession}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--fs-error-border)',
                        backgroundColor: 'var(--fs-error-bg)',
                        color: 'var(--fs-red)',
                      }}
                    >
                      End Session
                    </button>
                  )}
                  {step.tab && onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate(step.tab)}
                      className="px-2 py-1 rounded-lg border font-bold transition hover:brightness-110"
                      style={{
                        borderColor: 'var(--fs-border)',
                        backgroundColor: 'var(--fs-surface)',
                        color: 'var(--fs-blue)',
                      }}
                    >
                      Open View
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </DashboardPanel>
      </div>

      {/* Real-Time Device Activity Feed & Device Command Overview */}
      <div data-wall-enter className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Device Activity Feed (4 cols) */}
        <div className="xl:col-span-4 min-w-0">
          <DashboardPanel
            title="Device Activity Feed"
            subtitle="Live pairing, WebRTC, pause/resume & interruption events"
            icon={Activity}
            status={{ label: `${deviceFeed.length} Events`, tone: 'neutral' }}
          >
            {deviceFeed.length === 0 ? (
              <EmptyState
                compact
                icon={Wifi}
                title="No Device Activity Yet"
                description="Events appear in real time when mobile cameras pair, connect, start/pause streams, or disconnect."
              />
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {deviceFeed.map((ev) => {
                  const meta = getDeviceEventMeta(ev.kind);
                  return (
                    <div
                      key={ev.id}
                      className="p-2.5 rounded-xl border text-xs space-y-1"
                      style={{
                        backgroundColor: 'var(--fs-surface-2)',
                        borderColor:
                          ev.kind === 'interrupted' ? 'var(--fs-error-border)' : 'var(--fs-border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <StatusIndicator label={meta.label} tone={meta.tone} size="xs" />
                        <span className="text-[10px] font-mono fs-text-subtle shrink-0">
                          {formatUtcShort(ev.timestamp)}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono fs-text-muted break-words">{ev.message}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </DashboardPanel>
        </div>

        {/* Registered Device Fleet Table (8 cols) */}
        <div className="xl:col-span-8 min-w-0">
          <DashboardPanel
            title="Registered Device Command Fleet"
            subtitle="Server-authoritative connection, streaming, heartbeat, FPS & integrity states"
            icon={Shield}
            actions={
              <button
                type="button"
                onClick={refreshDevices}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-semibold fs-surface-2 hover:border-[var(--fs-card-hover-border)] rounded-xl transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            }
          >
            {devices.length === 0 ? (
              <EmptyState
                compact
                icon={Smartphone}
                title="No Registered Devices"
                description="Pair Phone 1 or Phone 2 via QR code or activate host webcam monitoring."
              />
            ) : (
              <div className="overflow-x-auto rounded-xl border fs-divider">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr
                      className="border-b fs-divider fs-text-muted font-mono text-[10px] uppercase"
                      style={{ backgroundColor: 'var(--fs-surface-2)' }}
                    >
                      <th className="py-2.5 px-3.5 font-semibold">Device</th>
                      <th className="py-2.5 px-3 font-semibold">Source ID</th>
                      <th className="py-2.5 px-3 font-semibold">Connection</th>
                      <th className="py-2.5 px-3 font-semibold">Streaming</th>
                      <th className="py-2.5 px-3 font-semibold">FPS / Frames</th>
                      <th className="py-2.5 px-3 font-semibold">Integrity</th>
                      <th className="py-2.5 px-3 font-semibold">Heartbeat</th>
                      <th className="py-2.5 px-3.5 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y fs-divider font-mono text-[11px]">
                    {devices.map((dev) => {
                      const srcMeta =
                        sources.find(
                          (s) =>
                            (dev.source_id && s.source_id === dev.source_id) || s.device_id === dev.device_id
                        ) || null;
                      const st = resolveDeviceStates(dev, dev.status === 'streaming', dev.status);
                      const intg = resolveSourceIntegrity(srcMeta);
                      const isClosed = dev.status === 'disconnected' || dev.status === 'expired';
                      const rowFps = srcMeta?.fps ?? dev.fps ?? 0;
                      const rowFrames = srcMeta?.total_frames ?? dev.frame_count ?? 0;

                      return (
                        <tr key={dev.device_id} className="hover:bg-[var(--fs-surface-2)] transition-colors">
                          <td className="py-2.5 px-3.5 font-sans">
                            <div className="font-semibold text-xs">{dev.device_name}</div>
                            <div className="text-[10px] font-mono fs-text-subtle">
                              {dev.device_type === 'mobile_camera' ? 'Mobile Camera' : dev.device_type || 'Host'}
                            </div>
                          </td>
                          <td className="py-2.5 px-3" style={{ color: 'var(--fs-cyan)' }}>
                            {dev.source_id || dev.device_id}
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusIndicator label={st.connectionState} tone={st.tone} size="xs" />
                          </td>
                          <td className="py-2.5 px-3 fs-text-muted">{st.streamingState}</td>
                          <td className="py-2.5 px-3">
                            {rowFps > 0 ? `${Number(rowFps).toFixed(1)} FPS` : '--'} ·{' '}
                            <strong>{rowFrames}</strong>
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusIndicator label={intg.label} tone={intg.tone} size="xs" />
                          </td>
                          <td className="py-2.5 px-3 fs-text-muted">
                            {dev.last_heartbeat ? new Date(dev.last_heartbeat).toLocaleTimeString() : '--'}
                          </td>
                          <td className="py-2.5 px-3.5 text-right">
                            {readOnly ? (
                              <span className="text-[10px] fs-text-subtle">Read-Only</span>
                            ) : dev.device_id !== 'dev_laptop_webcam' ? (
                              <button
                                type="button"
                                onClick={() => handleDisconnect(dev.device_id, isClosed)}
                                className="px-2.5 py-1 text-[11px] font-semibold rounded-lg transition-colors"
                                style={{ color: 'var(--fs-red)' }}
                              >
                                {isClosed ? 'Purge' : 'Disconnect'}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </DashboardPanel>
        </div>
      </div>

      {/* Real-Time Sealed Stream (Per Source Attribution) */}
      <div data-wall-enter>
        <DashboardPanel
          title="Real-Time Sealed Stream (Per-Source Attribution)"
          subtitle="Click any frame row to inspect forensic metadata & pixel fingerprint"
          icon={Radio}
          actions={
            <div className="flex items-center gap-3 text-[11px] font-mono">
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--fs-green)' }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--fs-green)' }} />
                <span>Verified</span>
              </span>
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--fs-red)' }}>
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--fs-red)' }} />
                <span>Compromised</span>
              </span>
            </div>
          }
        >
          <div className="overflow-x-auto rounded-xl border fs-divider">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className="border-b fs-divider fs-text-muted font-mono text-[10px] uppercase"
                  style={{ backgroundColor: 'var(--fs-surface-2)' }}
                >
                  <th className="py-2.5 px-4 font-semibold">Source Device / ID</th>
                  <th className="py-2.5 px-3 font-semibold">Session ID</th>
                  <th className="py-2.5 px-3 font-semibold">Frame / Src Seq</th>
                  <th className="py-2.5 px-3 font-semibold">UTC Time</th>
                  <th className="py-2.5 px-3 font-semibold">SHA-256 Hash</th>
                  <th className="py-2.5 px-3 font-semibold">Source Chain Head</th>
                  <th className="py-2.5 px-4 font-semibold text-right">State</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider font-mono text-[11px]">
                {recentFrames.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center fs-text-muted">
                      No frames sealed yet. Connect Phone 1 or Phone 2 to observe isolated source-attributed sealing.
                    </td>
                  </tr>
                ) : (
                  [...recentFrames].slice(-12).reverse().map((frame) => {
                    const isTampered = frame.verification_state === 'tampered' || frame.is_compromised;
                    return (
                      <tr
                        key={`${frame.frame_id}-${frame.sequence_index}`}
                        onClick={() => onOpenFrameDetail && onOpenFrameDetail(frame)}
                        className="hover:bg-[var(--fs-surface-2)] cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-4 font-sans">
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md fs-surface-2 text-[10px] font-mono">
                            {frame.source_type === 'mobile_camera' ? (
                              <Smartphone className="w-3 h-3" style={{ color: 'var(--fs-cyan)' }} />
                            ) : (
                              <Monitor className="w-3 h-3" style={{ color: 'var(--fs-blue)' }} />
                            )}
                            <span>{frame.source_id || frame.device_id || 'dev_laptop_webcam'}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 fs-text-muted">{frame.session_id || 'default'}</td>
                        <td className="py-2.5 px-3 font-bold">
                          #{frame.frame_id || frame.seq}
                          {frame.source_seq ? (
                            <span className="ml-1.5 text-[10px] font-normal" style={{ color: 'var(--fs-cyan)' }}>
                              (S#{frame.source_seq})
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2.5 px-3 fs-text-muted">{formatUtcShort(frame.timestamp)}</td>
                        <td className="py-2.5 px-3" style={{ color: 'var(--fs-green)' }}>
                          {frame.frame_hash ? `${frame.frame_hash.slice(0, 12)}...` : '--'}
                        </td>
                        <td className="py-2.5 px-3" style={{ color: 'var(--fs-cyan)' }}>
                          {frame.source_chain_hash || frame.chain_hash
                            ? `${(frame.source_chain_hash || frame.chain_hash).slice(0, 12)}...`
                            : '--'}
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {isTampered ? (
                            <StatusIndicator label="Compromised" tone="red" size="xs" />
                          ) : frame.ingestion_status === 'delayed' ? (
                            <StatusIndicator label="Delayed" tone="amber" size="xs" />
                          ) : (
                            <StatusIndicator label="Verified" tone="green" size="xs" />
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </DashboardPanel>
      </div>

      {/* Isolated Per-Source Chain Histories Inspector */}
      <div data-wall-enter>
        <DashboardPanel
          title="Isolated Per-Source Cryptographic Chains"
          subtitle="Each camera maintains its own genesis hash, monotonic source sequence, and independent FS1-LINK chain"
          icon={Link2}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {selectedSourceId && onVerifySource && (
                <button
                  type="button"
                  onClick={() => handleVerifySource(selectedSourceId)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-semibold rounded-xl border transition-colors"
                  style={{
                    backgroundColor: 'var(--fs-info-bg)',
                    borderColor: 'var(--fs-info-border)',
                    color: 'var(--fs-info-text)',
                  }}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>Verify {selectedSourceId}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => selectedSourceId && loadSelectedSourceChain(selectedSourceId)}
                disabled={sourceChainView.loading || !selectedSourceId}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono font-semibold fs-surface-2 hover:border-[var(--fs-card-hover-border)] rounded-xl transition-colors disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sourceChainView.loading ? 'animate-spin' : ''}`} />
                <span>Reload Chain</span>
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Source Selector Tabs */}
            <div className="flex flex-wrap items-center gap-2">
              {sources.length === 0 ? (
                <span className="text-xs font-mono fs-text-muted">No active or registered sources yet.</span>
              ) : (
                sources.map((src) => {
                  const isSelected = src.source_id === selectedSourceId;
                  return (
                    <button
                      type="button"
                      key={src.source_id}
                      onClick={() => setSelectedSourceId(src.source_id)}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-mono border transition-colors"
                      style={{
                        backgroundColor: isSelected ? 'var(--fs-accent-soft)' : 'var(--fs-surface-2)',
                        borderColor: isSelected ? 'var(--fs-glass-border)' : 'var(--fs-border)',
                        color: isSelected ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                        fontWeight: isSelected ? 700 : 500,
                      }}
                    >
                      {src.source_type === 'mobile_camera' ? (
                        <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                      ) : (
                        <Monitor className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                      )}
                      <span>{src.device_name || src.source_id}</span>
                      <span className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 text-[10px]">
                        {src.total_frames || 0}f
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {activeSourceMeta && (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 text-[11px] font-mono">
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <span className="fs-text-subtle block text-[9px] uppercase">Source Seq Head</span>
                  <span className="font-bold">#{activeSourceMeta.latest_source_seq || 0}</span>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <span className="fs-text-subtle block text-[9px] uppercase">FPS / Frames</span>
                  <span className="font-bold">
                    {(activeSourceMeta.fps || 0).toFixed(1)} FPS · {activeSourceMeta.total_frames || 0}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <span className="fs-text-subtle block text-[9px] uppercase">Verification</span>
                  <span
                    className="font-bold"
                    style={{
                      color:
                        activeSourceMeta.verification_status === 'INTACT'
                          ? 'var(--fs-green)'
                          : ['TAMPERED', 'COMPROMISED'].includes(activeSourceMeta.verification_status)
                          ? 'var(--fs-red)'
                          : 'var(--fs-amber)',
                    }}
                  >
                    {activeSourceMeta.verification_status || 'UNVERIFIED'}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <span className="fs-text-subtle block text-[9px] uppercase">Gaps / Dup / Delay</span>
                  <span className="font-bold">
                    {activeSourceMeta.missing_seq_count || 0} / {activeSourceMeta.duplicate_count || 0} /{' '}
                    {activeSourceMeta.delayed_count || 0}
                  </span>
                </div>
                <div
                  className="p-2.5 rounded-xl border col-span-2 truncate"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <span className="fs-text-subtle block text-[9px] uppercase">Source Chain Head</span>
                  <span style={{ color: 'var(--fs-green)' }} className="font-semibold">
                    {activeSourceMeta.chain_head || '—'}
                  </span>
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border fs-divider">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr
                    className="border-b fs-divider fs-text-muted font-mono text-[10px] uppercase"
                    style={{ backgroundColor: 'var(--fs-surface-2)' }}
                  >
                    <th className="py-2.5 px-3 font-semibold">Source Seq #</th>
                    <th className="py-2.5 px-3 font-semibold">Client Seq</th>
                    <th className="py-2.5 px-3 font-semibold">Global Frame</th>
                    <th className="py-2.5 px-3 font-semibold">Ingestion</th>
                    <th className="py-2.5 px-3 font-semibold">Backend SHA-256</th>
                    <th className="py-2.5 px-3 font-semibold">Source Prev &rarr; Chain</th>
                    <th className="py-2.5 px-3 font-semibold">UTC Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y fs-divider font-mono text-[11px]">
                  {sourceChainView.records.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center fs-text-muted">
                        {sourceChainView.loading
                          ? 'Loading isolated source chain records...'
                          : 'No frames sealed yet on this source.'}
                      </td>
                    </tr>
                  ) : (
                    [...sourceChainView.records].slice(-12).reverse().map((rec) => (
                      <tr
                        key={`${rec.source_id}-${rec.source_seq}-${rec.frame_id}`}
                        onClick={() => onOpenFrameDetail && onOpenFrameDetail(rec)}
                        className="hover:bg-[var(--fs-surface-2)] cursor-pointer transition-colors"
                      >
                        <td className="py-2 px-3 font-bold" style={{ color: 'var(--fs-cyan)' }}>
                          S#{rec.source_seq || rec.sequence_index}
                        </td>
                        <td className="py-2 px-3 fs-text-muted">
                          {rec.client_seq ? `#${rec.client_seq}` : '--'}
                        </td>
                        <td className="py-2 px-3 font-semibold">#{rec.frame_id}</td>
                        <td className="py-2 px-3">
                          <StatusIndicator
                            label={rec.ingestion_status || 'sealed'}
                            tone={rec.ingestion_status === 'delayed' ? 'amber' : 'green'}
                            size="xs"
                          />
                        </td>
                        <td className="py-2 px-3" style={{ color: 'var(--fs-green)' }}>
                          {rec.frame_hash ? `${rec.frame_hash.slice(0, 12)}...` : '--'}
                        </td>
                        <td className="py-2 px-3 fs-text-muted">
                          {(rec.source_previous_hash || rec.previous_hash || '').slice(0, 8)} &rarr;{' '}
                          <span style={{ color: 'var(--fs-cyan)' }}>
                            {(rec.source_chain_hash || rec.chain_hash || '').slice(0, 10)}...
                          </span>
                        </td>
                        <td className="py-2 px-3 fs-text-muted">{formatUtcShort(rec.timestamp)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </DashboardPanel>
      </div>

      {/* QR Pairing Modal (Host Controller Only) */}
      {!readOnly && (
        <DevicePairingModal
          isOpen={pairingModalOpen}
          onClose={() => setPairingModalOpen(false)}
          defaultDeviceName={pairingDefaultName}
          onDevicePaired={() => {
            refreshDevices();
          }}
        />
      )}
    </div>
  );
}

export default MultiDeviceWallView;
