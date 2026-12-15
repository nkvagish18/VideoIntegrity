import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import gsap from 'gsap';
import {
  Activity,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  Film,
  Hash,
  HeartPulse,
  Key,
  Link2,
  Maximize2,
  Minimize2,
  Play,
  Radio,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Square,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  DashboardPanel,
  EmptyState,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';
import { FS_TRANSITIONS, fsFadeIn, fsSlideUp } from '../ui/CommandSurface';
import { getFrameThumbnailUrl } from '../../services/api';
import { WS_EVENTS, socketService } from '../../services/socket';

const MAX_TIMELINE_EVENTS = 28;

const INCIDENT_LABELS = {
  FRAME_HASH_MISMATCH: 'Frame Hash Mismatch',
  MISSING_FRAME_BYTES: 'Missing Frame Data',
  DELETED_RECORD: 'Deleted Frame Record',
  INSERTED_FAKE_FRAME: 'Inserted Unauthorized Frame',
  REORDERED_RECORD: 'Reordered Frame Sequence',
  BROKEN_PREVIOUS_LINK: 'Broken FS1-LINK Continuity',
  CHAIN_HASH_MISMATCH: 'Chain Hash Mismatch',
  REPLAY_ATTACK_DETECTED: 'Replay Attack Detected',
  STREAM_CUT_DETECTED: 'Stream Interrupted',
  STREAM_INTERRUPTED: 'Stream Interrupted',
  CHECKPOINT_SIGNATURE_INVALID: 'Invalid Ed25519 Checkpoint',
  SMART_CHAIN_FORGERY: 'Checkpoint History Forgery',
};

function formatUtcShort(ts) {
  if (!ts) return '--';
  const str = String(ts);
  if (str.includes('T')) {
    return str.split('T')[1].replace('Z', '').slice(0, 12);
  }
  return str;
}

function CopyableHashBox({ label, value, placeholder = 'Awaiting sealed frame...', icon: Icon = null, accent = 'cyan' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable
    }
  };

  const accentColor =
    accent === 'green'
      ? 'var(--fs-green)'
      : accent === 'amber'
      ? 'var(--fs-amber)'
      : accent === 'red'
      ? 'var(--fs-red)'
      : accent === 'muted'
      ? 'var(--fs-text-muted)'
      : 'var(--fs-cyan)';

  return (
    <div
      className="rounded-xl border p-2.5 space-y-1.5"
      style={{
        backgroundColor: 'var(--fs-surface-2)',
        borderColor: 'var(--fs-border)',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-mono fs-text-subtle uppercase tracking-wider flex items-center gap-1.5 min-w-0 truncate">
          {Icon && <Icon className="w-3 h-3 shrink-0" />}
          <span className="truncate">{label}</span>
        </span>
        {value && (
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-mono fs-text-muted hover:text-[var(--fs-text)] transition-colors shrink-0"
            title={`Copy ${label}`}
            aria-label={`Copy ${label}`}
          >
            {copied ? (
              <>
                <Check className="w-3 h-3" style={{ color: 'var(--fs-green)' }} />
                <span style={{ color: 'var(--fs-green)' }}>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        )}
      </div>
      <div
        className="text-[11px] font-mono break-all leading-relaxed select-all"
        style={{ color: value ? accentColor : 'var(--fs-text-subtle)' }}
      >
        {value || placeholder}
      </div>
    </div>
  );
}

function getSeverityMeta(severity) {
  switch (severity) {
    case 'critical':
      return { tone: 'red', label: 'ALERT', icon: ShieldAlert };
    case 'warning':
      return { tone: 'amber', label: 'WARN', icon: AlertTriangle };
    case 'verified':
      return { tone: 'green', label: 'VERIFIED', icon: ShieldCheck };
    case 'checkpoint':
      return { tone: 'blue', label: 'SIGN', icon: Key };
    case 'source':
      return { tone: 'blue', label: 'SOURCE', icon: Radio };
    case 'seal':
    default:
      return { tone: 'cyan', label: 'SEAL', icon: Film };
  }
}

function seedTimelineFromProps({ incidents = [], checkpoints = [], activityLogs = [] }) {
  const items = [];

  for (const inc of (incidents || []).slice(0, 6)) {
    items.push({
      id: `seed-inc-${inc.incident_id}`,
      severity: 'critical',
      title: INCIDENT_LABELS[inc.incident_type] || inc.incident_type || 'Integrity Violation',
      detail: `${inc.frame_id ? `Frame #${inc.frame_id} · ` : ''}${inc.description || 'Verification violation logged'}`,
      timestamp: inc.timestamp || null,
      animateNew: false,
    });
  }

  for (const cp of (checkpoints || []).slice(-4).reverse()) {
    items.push({
      id: `seed-cp-${cp.checkpoint_number}`,
      severity: cp.signature_valid === false ? 'critical' : 'checkpoint',
      title: `Checkpoint #${cp.checkpoint_number} Signed`,
      detail: `Frames #${cp.start_frame_id}–#${cp.end_frame_id} · Ed25519 ${cp.signature_valid === false ? 'INVALID' : 'sealed'}`,
      timestamp: cp.created_at || null,
      animateNew: false,
    });
  }

  for (const log of (activityLogs || []).slice(0, 8)) {
    if (items.some((i) => i.detail === log.message)) continue;
    const sev =
      log.type === 'TAMPER_DETECTED'
        ? 'critical'
        : log.type === 'VERIFICATION'
        ? 'verified'
        : log.type === 'STREAM_EVENT'
        ? 'source'
        : 'seal';
    items.push({
      id: `seed-log-${log.id}`,
      severity: sev,
      title:
        log.type === 'TAMPER_DETECTED'
          ? 'Integrity Incident'
          : log.type === 'VERIFICATION'
          ? 'Verification Audit'
          : log.type === 'FRAME_CAPTURED'
          ? 'Frame Sealed'
          : 'System Event',
      detail: log.message,
      timestamp: log.timestamp || null,
      animateNew: false,
    });
  }

  items.sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) || 0 : 0;
    const tb = b.timestamp ? Date.parse(b.timestamp) || 0 : 0;
    return tb - ta;
  });

  return items.slice(0, MAX_TIMELINE_EVENTS);
}

export function LiveMonitorView({
  streamState = {},
  latestFrame = null,
  checkpoints = [],
  incidents = [],
  sources = [],
  devices = [],
  verificationReport = null,
  tamperAlert = null,
  activityLogs = [],
  backendStatus = 'connecting',
  wsState = 'DISCONNECTED',
  onStart,
  onStop,
  onVerifyChain = null,
  onNavigate = null,
  onInspectFrame = null,
  isLoading = false,
  readOnly = false,
}) {
  const reducedMotion = useReducedMotion();
  const rootRef = useRef(null);
  const stageRef = useRef(null);
  const lastCaptureUiAtRef = useRef(0);
  const lastSealUiAtRef = useRef(0);

  const [source, setSource] = useState(streamState.source || 'webcam');
  const [fps, setFps] = useState(streamState.fps || 2.0);
  const [deviceIndex, setDeviceIndex] = useState(0);
  const [filePath, setFilePath] = useState('');
  const [resetExisting, setResetExisting] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [verifyingManual, setVerifyingManual] = useState(false);
  const [availableCameras, setAvailableCameras] = useState([]);
  const [timelineFilter, setTimelineFilter] = useState('all');
  const [timelineEvents, setTimelineEvents] = useState(() =>
    seedTimelineFromProps({ incidents, checkpoints, activityLogs })
  );

  const pushTimelineEvent = useCallback((ev, { throttleMs = 0, lastAtRef = null } = {}) => {
    const now = Date.now();
    if (throttleMs > 0 && lastAtRef && now - lastAtRef.current < throttleMs) {
      return;
    }
    if (lastAtRef) {
      lastAtRef.current = now;
    }
    setTimelineEvents((prev) => {
      if (prev.some((p) => p.id === ev.id)) return prev;
      return [{ ...ev, animateNew: true }, ...prev].slice(0, MAX_TIMELINE_EVENTS);
    });
  }, []);

  // GSAP subtle mount choreography (one-time entry, honors prefers-reduced-motion)
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const ctx = gsap.context(() => {
        gsap.from('[data-live-enter]', {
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

  // Keep local source/fps form defaults aligned when idle -> running
  useEffect(() => {
    if (streamState.status === 'RUNNING') {
      if (streamState.source) setSource(streamState.source);
      if (streamState.fps) setFps(streamState.fps);
    }
  }, [streamState.status, streamState.source, streamState.fps]);

  // Enumerate connected browser video devices if mediaDevices API is available
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return undefined;
    }
    let mounted = true;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        if (!mounted) return;
        const cams = list
          .filter((d) => d.kind === 'videoinput')
          .map((d, idx) => ({
            index: idx,
            deviceId: d.deviceId,
            label: d.label || `Camera Device #${idx}`,
          }));
        setAvailableCameras(cams);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Track real browser fullscreen exit (e.g. Escape key)
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Subscribe cleanly to real backend forensic WebSocket events for the live timeline
  useEffect(() => {
    const unsubs = [
      socketService.subscribe(WS_EVENTS.FRAME_CAPTURED, (cap) => {
        pushTimelineEvent(
          {
            id: `cap-${cap.source_id || 'host'}-${cap.client_seq || cap.timestamp || Date.now()}`,
            severity: 'seal',
            title: 'Frame Captured',
            detail: `${cap.source_id || 'Host webcam'} acquired raw frame for sealing`,
            timestamp: cap.timestamp || new Date().toISOString(),
          },
          { throttleMs: 2500, lastAtRef: lastCaptureUiAtRef }
        );
      }),
      socketService.subscribe(WS_EVENTS.FRAME_SEALED, (sealed) => {
        pushTimelineEvent(
          {
            id: `seal-${sealed.frame_id}-${sealed.frame_hash?.slice(0, 8) || ''}`,
            severity: 'seal',
            title: `Frame #${sealed.frame_id} Sealed`,
            detail: `${sealed.source_id || 'Host'} · SHA-256 ${sealed.frame_hash?.slice(0, 12) || '--'}...`,
            timestamp: sealed.timestamp || new Date().toISOString(),
          },
          { throttleMs: 1400, lastAtRef: lastSealUiAtRef }
        );
      }),
      socketService.subscribe(WS_EVENTS.CHECKPOINT_CREATED, (cp) => {
        pushTimelineEvent({
          id: `cp-${cp.checkpoint_number}-${cp.end_frame_id}`,
          severity: 'checkpoint',
          title: `Ed25519 Checkpoint #${cp.checkpoint_number} Sealed`,
          detail: `Signed frames #${cp.start_frame_id}–#${cp.end_frame_id} (${cp.source_id || 'global chain'})`,
          timestamp: cp.created_at || new Date().toISOString(),
        });
      }),
      socketService.subscribe(WS_EVENTS.VERIFICATION_RESULT, (rep) => {
        const ok = Boolean(rep.is_valid);
        pushTimelineEvent({
          id: `ver-${rep.verification_id || Date.now()}`,
          severity: ok ? 'verified' : 'critical',
          title: ok ? 'Chain Verification Passed' : 'Verification Violation Found',
          detail: `${rep.valid_records}/${rep.total_records} valid in ${rep.duration_ms}ms${rep.first_compromised_frame_id ? ` · First failed #${rep.first_compromised_frame_id}` : ''}`,
          timestamp: rep.verified_at || new Date().toISOString(),
        });
      }),
      socketService.subscribe(WS_EVENTS.INCIDENT_CREATED, (inc) => {
        pushTimelineEvent({
          id: `inc-${inc.incident_id}`,
          severity: 'critical',
          title: INCIDENT_LABELS[inc.incident_type] || inc.incident_type || 'Integrity Violation',
          detail: `${inc.frame_id ? `Frame #${inc.frame_id} · ` : ''}${inc.description || 'Violation recorded'}`,
          timestamp: inc.timestamp || new Date().toISOString(),
        });
      }),
      socketService.subscribe(WS_EVENTS.STREAM_INTERRUPTED, (info) => {
        pushTimelineEvent({
          id: `int-${info.source_id || info.device_id || 'host'}-${Date.now()}`,
          severity: 'critical',
          title: 'Stream Interrupted',
          detail: `${info.source_id || info.device_id || 'Camera'} · ${info.reason || 'Unexpected stream loss'}`,
          timestamp: new Date().toISOString(),
        });
      }),
      socketService.subscribe(WS_EVENTS.DEVICE_CONNECTED, (dev) => {
        pushTimelineEvent({
          id: `dev-on-${dev.device_id}-${Date.now()}`,
          severity: 'source',
          title: 'Source Connected',
          detail: `${dev.device_name || dev.device_id} (${dev.source_id || dev.device_id}) linked`,
          timestamp: new Date().toISOString(),
        });
      }),
      socketService.subscribe(WS_EVENTS.DEVICE_DISCONNECTED, (dev) => {
        pushTimelineEvent({
          id: `dev-off-${dev.device_id}-${Date.now()}`,
          severity: 'warning',
          title: 'Source Disconnected',
          detail: `${dev.source_id || dev.device_id} (${dev.reason || 'disconnected'})`,
          timestamp: new Date().toISOString(),
        });
      }),
    ];

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [pushTimelineEvent]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && stageRef.current) {
        await stageRef.current.requestFullscreen?.();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleStart = () => {
    onStart?.({
      source,
      fps: Number(fps),
      device_index: Number(deviceIndex),
      file_path: source === 'file' ? filePath.trim() || null : null,
      reset_existing: resetExisting,
      jpeg_quality: 85,
    });
  };

  const handleManualVerify = async () => {
    if (!onVerifyChain) return;
    setVerifyingManual(true);
    try {
      await onVerifyChain();
    } finally {
      setVerifyingManual(false);
    }
  };

  const isRunning = streamState.status === 'RUNNING';
  const isInterrupted = streamState.status === 'CUT' || streamState.heartbeat_ok === false;
  const activeSource = isRunning ? streamState.source || source : source;

  // Honest camera display status
  let cameraStatus = 'IDLE';
  let cameraStatusTone = 'neutral';
  if (backendStatus === 'unavailable') {
    cameraStatus = 'UNAVAILABLE';
    cameraStatusTone = 'amber';
  } else if (isInterrupted) {
    cameraStatus = 'INTERRUPTED';
    cameraStatusTone = 'red';
  } else if (isRunning) {
    cameraStatus = 'LIVE';
    cameraStatusTone = 'green';
  } else if ((isLoading && !isRunning) || (backendStatus === 'connecting' && wsState === 'CONNECTING')) {
    cameraStatus = 'CONNECTING';
    cameraStatusTone = 'blue';
  }

  // Honest cryptographic state (never VERIFIED solely because WS is connected)
  const isCompromised =
    streamState.integrity_status === 'COMPROMISED' ||
    Boolean(streamState.tamper_active) ||
    verificationReport?.status === 'COMPROMISED' ||
    isInterrupted ||
    Boolean(tamperAlert);

  const hasCapturedFrames = Number(streamState.frames_captured || 0) > 0 || Boolean(latestFrame?.frame_id);

  let integrityIndicator = { label: 'AWAITING CAPTURE', tone: 'neutral', pulse: false };
  if (backendStatus === 'unavailable') {
    integrityIndicator = { label: 'UNAVAILABLE', tone: 'amber', pulse: false };
  } else if (verifyingManual) {
    integrityIndicator = { label: 'VERIFYING', tone: 'blue', pulse: true };
  } else if (isCompromised) {
    integrityIndicator = { label: 'COMPROMISED', tone: 'red', pulse: true };
  } else if (
    hasCapturedFrames &&
    (streamState.integrity_status === 'INTACT' || verificationReport?.is_valid === true)
  ) {
    integrityIndicator = { label: 'VERIFIED', tone: 'green', pulse: false };
  }

  const latestCp = checkpoints?.[checkpoints.length - 1] || null;
  const interval = Math.max(1, Number(streamState.checkpoint_interval || 15));
  const capturedCount = Number(streamState.frames_captured || 0);
  const cycleFrames = capturedCount % interval;
  const framesUntilNextCp = capturedCount > 0 && cycleFrames === 0 ? interval : interval - cycleFrames;
  const progressPct =
    capturedCount === 0 ? 0 : cycleFrames === 0 ? 100 : Math.round((cycleFrames / interval) * 100);

  // Active source display label
  const matchedSourceObj =
    sources.find((s) => s.source_id === latestFrame?.source_id || s.device_id === latestFrame?.device_id) || null;
  const sourceDisplayLabel =
    matchedSourceObj?.device_name ||
    (activeSource === 'webcam'
      ? `Host Webcam #${deviceIndex}`
      : activeSource === 'synthetic'
      ? 'Synthetic Reference Stream'
      : 'Local Video File Feed');

  // Feed image URL if live frame or persisted preview exists
  const framePreviewSrc = latestFrame?.image_base64
    ? `data:image/jpeg;base64,${latestFrame.image_base64}`
    : isRunning && latestFrame?.frame_id
    ? getFrameThumbnailUrl(latestFrame.frame_id)
    : null;

  // Resolve active incident metadata for the incident banner (ONLY when compromised)
  const latestIncident = incidents?.[0] || null;
  const firstFailedFrameId =
    tamperAlert?.frame_id ||
    verificationReport?.first_compromised_frame_id ||
    latestIncident?.frame_id ||
    null;
  const incidentTypeCode = isInterrupted
    ? 'STREAM_INTERRUPTED'
    : tamperAlert?.incident_type || latestIncident?.incident_type || 'INTEGRITY_VIOLATION';
  const incidentTypeReadable = INCIDENT_LABELS[incidentTypeCode] || incidentTypeCode;
  const incidentTimestamp =
    tamperAlert?.timestamp || latestIncident?.timestamp || streamState.last_heartbeat_at || null;

  const filteredTimeline = useMemo(() => {
    if (timelineFilter === 'all') return timelineEvents;
    if (timelineFilter === 'alerts') {
      return timelineEvents.filter((e) => e.severity === 'critical' || e.severity === 'warning');
    }
    if (timelineFilter === 'checkpoints') {
      return timelineEvents.filter((e) => e.severity === 'checkpoint' || e.severity === 'verified');
    }
    return timelineEvents.filter((e) => e.severity === 'seal' || e.severity === 'source');
  }, [timelineEvents, timelineFilter]);

  const activeMobileNodes = (devices || []).filter(
    (d) => d.device_type === 'mobile_camera' && d.status === 'streaming'
  ).length;

  return (
    <div ref={rootRef} className="space-y-6">
      {/* Header */}
      <div data-live-enter>
        <SectionHeader
          eyebrow="LIVE SURVEILLANCE CONSOLE"
          icon={Video}
          title="Host Camera Capture & Real-Time Cryptographic Seal"
          description="Monitor live OpenCV or video-file acquisition with per-frame SHA-256 sealing, FS1-LINK chain continuity, and automatic Ed25519 checkpoint signing."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StatusIndicator label={cameraStatus} tone={cameraStatusTone} pulse={cameraStatus === 'LIVE' || cameraStatus === 'INTERRUPTED'} />
              <StatusIndicator label={integrityIndicator.label} tone={integrityIndicator.tone} pulse={integrityIndicator.pulse} />
              {activeMobileNodes > 0 && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('multidevice')}
                  className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Radio className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                  <span>{activeMobileNodes} Mobile Live in Wall →</span>
                </button>
              )}
            </div>
          }
        />
      </div>

      {/* Incident Banner (Strictly rendered ONLY when integrity is actually compromised or interrupted) */}
      {isCompromised && (
        <motion.div
          variants={fsSlideUp}
          initial={reducedMotion ? false : 'hidden'}
          animate="visible"
          transition={FS_TRANSITIONS.base}
          className="fs-alert-danger p-4 sm:p-5 space-y-3"
          role="alert"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5"
                style={{
                  backgroundColor: 'var(--fs-error-bg)',
                  borderColor: 'var(--fs-error-border)',
                }}
              >
                <ShieldAlert className={`w-5 h-5 ${!reducedMotion ? 'animate-pulse' : ''}`} style={{ color: 'var(--fs-red)' }} />
              </div>
              <div className="space-y-1 min-w-0 font-mono text-xs">
                <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                  <span>{incidentTypeReadable}</span>
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] border uppercase"
                    style={{ borderColor: 'var(--fs-error-border)' }}
                  >
                    {incidentTypeCode}
                  </span>
                </div>
                <div className="text-[11px] opacity-90 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Affected Frame:{' '}
                    <strong>{firstFailedFrameId ? `#${firstFailedFrameId}` : 'Stream Link'}</strong>
                  </span>
                  <span>
                    Timestamp:{' '}
                    <strong>
                      {incidentTimestamp ? `${formatUtcShort(incidentTimestamp)} UTC` : 'Detected live'}
                    </strong>
                  </span>
                </div>
                {(tamperAlert?.summary || latestIncident?.description) && (
                  <div className="text-[11px] opacity-85">
                    {tamperAlert?.summary || latestIncident?.description}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('incidents')}
                  className="px-3.5 py-2 rounded-xl text-xs font-mono font-bold text-white transition-all hover:brightness-110 inline-flex items-center gap-1.5"
                  style={{ backgroundColor: 'var(--fs-red)' }}
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>Incident Forensics</span>
                </button>
              )}
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('replay')}
                  className="px-3.5 py-2 rounded-xl text-xs font-mono font-semibold border transition-colors inline-flex items-center gap-1.5"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-error-border)',
                    color: 'var(--fs-text)',
                  }}
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    Forensic Replay{firstFailedFrameId ? ` (#${firstFailedFrameId})` : ''}
                  </span>
                </button>
              )}
              {firstFailedFrameId && onInspectFrame && (
                <button
                  type="button"
                  onClick={() => onInspectFrame(firstFailedFrameId)}
                  className="px-3 py-2 rounded-xl text-xs font-mono font-semibold border transition-colors inline-flex items-center gap-1.5"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-border)',
                    color: 'var(--fs-text)',
                  }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Inspect Frame</span>
                </button>
              )}
            </div>
          </div>
        </motion.div>
      )}

      {/* Main Two-Column Surveillance Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Primary Video Stage + Capture Controls (8 cols) */}
        <div data-live-enter className="xl:col-span-8 space-y-6 min-w-0">
          <div ref={stageRef} className="min-w-0">
            <DashboardPanel
              title="Live Surveillance Viewport"
              subtitle={`${sourceDisplayLabel} · Protocol FS1-LINK`}
              icon={Camera}
              padding="none"
              glow={isCompromised ? 'red' : isRunning ? 'cyan' : 'none'}
              status={{
                label: cameraStatus,
                tone: cameraStatusTone,
                pulse: cameraStatus === 'LIVE' || cameraStatus === 'INTERRUPTED',
              }}
              actions={
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="p-2 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors fs-touch-target flex items-center justify-center"
                  title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                >
                  {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
              }
            >
              {/* 16:9 Video Viewport */}
              <div
                className="relative aspect-video w-full overflow-hidden flex items-center justify-center fs-grid-bg"
                style={{ backgroundColor: 'var(--fs-bg)' }}
              >
                {isRunning && framePreviewSrc ? (
                  <img
                    src={framePreviewSrc}
                    alt={`Live frame ${latestFrame?.frame_id ?? ''}`}
                    className="w-full h-full object-contain bg-black"
                  />
                ) : framePreviewSrc && !isRunning ? (
                  <>
                    <img
                      src={framePreviewSrc}
                      alt={`Last sealed snapshot frame ${latestFrame?.frame_id ?? ''}`}
                      className="w-full h-full object-contain bg-black opacity-35"
                    />
                    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center pointer-events-none">
                      <div className="px-5 py-4 rounded-2xl fs-glass max-w-sm space-y-1.5">
                        <div className="text-[10px] font-mono uppercase tracking-widest" style={{ color: 'var(--fs-amber)' }}>
                          Capture Idle · Persisted Frame #{latestFrame?.frame_id}
                        </div>
                        <div className="text-sm font-display font-bold">
                          Camera Standby
                        </div>
                        <p className="text-xs fs-text-muted">
                          Showing last sealed database frame. Press <strong>Start Capture</strong> below to stream live camera video.
                        </p>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="text-center p-8 max-w-md space-y-3">
                    <div
                      className="w-12 h-12 rounded-2xl border mx-auto flex items-center justify-center"
                      style={{
                        backgroundColor: 'var(--fs-surface-2)',
                        borderColor: 'var(--fs-border-strong)',
                      }}
                    >
                      <VideoOff className="w-6 h-6 fs-text-subtle" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-sm font-display font-bold">
                        {backendStatus === 'unavailable'
                          ? 'Surveillance Backend Offline'
                          : cameraStatus === 'INTERRUPTED'
                          ? 'Feed Interrupted'
                          : 'Awaiting Live Camera Feed'}
                      </div>
                      <p className="text-xs fs-text-muted leading-relaxed">
                        {backendStatus === 'unavailable'
                          ? 'Start the FastAPI backend to initialize webcam, file, or synthetic capture.'
                          : 'Select your video source and frame rate below, then press Start Capture to seal real frames.'}
                      </p>
                    </div>
                  </div>
                )}

                {/* Subtle Tactical Corner Reticles (non-blocking perimeter) */}
                <div className="pointer-events-none absolute inset-2.5">
                  <span
                    className="absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 rounded-tl-sm"
                    style={{ borderColor: isCompromised ? 'var(--fs-red)' : 'var(--fs-cyan)', opacity: 0.55 }}
                  />
                  <span
                    className="absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 rounded-tr-sm"
                    style={{ borderColor: isCompromised ? 'var(--fs-red)' : 'var(--fs-cyan)', opacity: 0.55 }}
                  />
                  <span
                    className="absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 rounded-bl-sm"
                    style={{ borderColor: isCompromised ? 'var(--fs-red)' : 'var(--fs-cyan)', opacity: 0.55 }}
                  />
                  <span
                    className="absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 rounded-br-sm"
                    style={{ borderColor: isCompromised ? 'var(--fs-red)' : 'var(--fs-cyan)', opacity: 0.55 }}
                  />
                </div>

                {/* Subtle CSS Scanline only when LIVE and reduced motion is off */}
                {isRunning && !reducedMotion && (
                  <div
                    className="pointer-events-none absolute inset-x-0 top-0 h-px animate-fs-scanline opacity-35"
                    style={{
                      background: 'linear-gradient(90deg, transparent, var(--fs-cyan), transparent)',
                    }}
                  />
                )}

                {/* Perimeter Top HUD Overlay */}
                <div className="pointer-events-none absolute top-4 left-4 right-4 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="px-2.5 py-1 rounded-lg fs-glass inline-flex items-center gap-1.5 font-bold"
                      style={{
                        color: isRunning
                          ? 'var(--fs-green)'
                          : isInterrupted
                          ? 'var(--fs-red)'
                          : 'var(--fs-text)',
                      }}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          isRunning && !reducedMotion ? 'animate-pulse' : ''
                        }`}
                        style={{
                          backgroundColor: isRunning
                            ? 'var(--fs-green)'
                            : isInterrupted
                            ? 'var(--fs-red)'
                            : cameraStatus === 'CONNECTING'
                            ? 'var(--fs-blue)'
                            : 'var(--fs-text-subtle)',
                        }}
                      />
                      <span>{cameraStatus}</span>
                      {isRunning && (
                        <>
                          <span className="opacity-45">|</span>
                          <span style={{ color: 'var(--fs-red)' }}>CAPTURING</span>
                        </>
                      )}
                    </span>

                    <span className="px-2.5 py-1 rounded-lg fs-glass fs-text-muted font-semibold hidden sm:inline-flex items-center gap-1.5">
                      <span>{sourceDisplayLabel}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-1 rounded-lg fs-glass font-bold" style={{ color: 'var(--fs-cyan)' }}>
                      FRAME #{String(latestFrame?.frame_id ?? streamState.latest_frame_id ?? 0).padStart(5, '0')}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg fs-glass font-semibold">
                      {isRunning ? `${Number(streamState.fps || fps).toFixed(1)} FPS` : `${Number(fps).toFixed(1)} FPS SET`}
                    </span>
                  </div>
                </div>

                {/* Perimeter Bottom Technical Metadata Strip */}
                <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-center justify-between gap-2 pointer-events-none font-mono text-[10px]">
                  <div className="px-2.5 py-1 rounded-lg fs-glass flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" style={{ color: 'var(--fs-cyan)' }} />
                      <span>UTC {formatUtcShort(latestFrame?.timestamp || streamState.last_heartbeat_at)}</span>
                    </span>
                    {latestFrame?.byte_size != null && (
                      <span className="fs-text-muted">
                        {(Number(latestFrame.byte_size) / 1024).toFixed(1)} KB JPEG
                      </span>
                    )}
                    {latestFrame?.source_seq != null && (
                      <span className="fs-text-muted">SRC SEQ #{latestFrame.source_seq}</span>
                    )}
                  </div>

                  <div className="pointer-events-auto">
                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      className="px-2.5 py-1 rounded-lg fs-glass inline-flex items-center gap-1 hover:border-[var(--fs-card-hover-border)] transition-colors"
                      aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen viewport'}
                    >
                      {isFullscreen ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
                      <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Expand'}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Capture & Source Control Console */}
              <div className="p-4 sm:p-5 border-t fs-divider space-y-4">
                <div className="flex items-center justify-between gap-2 text-[11px] font-mono fs-text-muted">
                  <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider">
                    <Sliders className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                    Capture &amp; Ingestion Controls
                  </span>
                  <span className="hidden sm:inline">
                    Host OpenCV pipeline uses discrete Start / Stop sealing
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
                  <div>
                    <label htmlFor="fs-live-source" className="fs-text-muted block mb-1.5 text-[11px]">
                      Source Selection
                    </label>
                    <select
                      id="fs-live-source"
                      value={source}
                      disabled={isRunning}
                      onChange={(e) => setSource(e.target.value)}
                      className="fs-input w-full disabled:opacity-50"
                    >
                      <option value="webcam">Host Webcam (OpenCV)</option>
                      <option value="synthetic">Synthetic Test Stream</option>
                      <option value="file">Local Video File</option>
                    </select>
                  </div>

                  {source === 'webcam' && (
                    <div>
                      <label htmlFor="fs-live-camera" className="fs-text-muted block mb-1.5 text-[11px]">
                        Camera Selection
                      </label>
                      {availableCameras.length > 0 ? (
                        <select
                          id="fs-live-camera"
                          value={deviceIndex}
                          disabled={isRunning}
                          onChange={(e) => setDeviceIndex(Number(e.target.value))}
                          className="fs-input w-full disabled:opacity-50"
                        >
                          {availableCameras.map((cam) => (
                            <option key={cam.deviceId || cam.index} value={cam.index}>
                              #{cam.index} — {cam.label}
                            </option>
                          ))}
                          {!availableCameras.some((c) => c.index === Number(deviceIndex)) && (
                            <option value={deviceIndex}>Camera Index #{deviceIndex}</option>
                          )}
                        </select>
                      ) : (
                        <input
                          id="fs-live-camera"
                          type="number"
                          min="0"
                          disabled={isRunning}
                          value={deviceIndex}
                          onChange={(e) => setDeviceIndex(Number(e.target.value))}
                          className="fs-input w-full disabled:opacity-50"
                          aria-label="Webcam device index"
                        />
                      )}
                    </div>
                  )}

                  {source === 'file' && (
                    <div>
                      <label htmlFor="fs-live-filepath" className="fs-text-muted block mb-1.5 text-[11px]">
                        Video File Path
                      </label>
                      <input
                        id="fs-live-filepath"
                        type="text"
                        disabled={isRunning}
                        placeholder="C:\video\sample.mp4"
                        value={filePath}
                        onChange={(e) => setFilePath(e.target.value)}
                        className="fs-input w-full disabled:opacity-50"
                      />
                    </div>
                  )}

                  {source === 'synthetic' && (
                    <div className="flex flex-col justify-end">
                      <div className="fs-surface-2 rounded-xl px-3 py-2 text-[11px] fs-text-muted">
                        Deterministic OpenCV test feed (no physical webcam required)
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1.5 text-[11px]">
                      <label htmlFor="fs-live-fps" className="fs-text-muted">
                        FPS Selection
                      </label>
                      <span className="font-bold" style={{ color: 'var(--fs-cyan)' }}>
                        {Number(fps).toFixed(1)} FPS
                      </span>
                    </div>
                    <input
                      id="fs-live-fps"
                      type="range"
                      min="1"
                      max="10"
                      step="0.5"
                      disabled={isRunning}
                      value={fps}
                      onChange={(e) => setFps(parseFloat(e.target.value))}
                      className="w-full accent-[var(--fs-cyan)] mt-1.5"
                    />
                  </div>

                  <div className="flex items-end">
                    <label
                      className="flex items-center gap-2 cursor-pointer fs-surface-2 rounded-xl px-3 py-2 w-full text-[11px] fs-text-muted"
                      title="Clear existing vault records and start a fresh chain when monitoring starts"
                    >
                      <input
                        type="checkbox"
                        disabled={isRunning}
                        checked={resetExisting}
                        onChange={(e) => setResetExisting(e.target.checked)}
                        className="accent-[var(--fs-cyan)]"
                      />
                      <span>Reset vault before start</span>
                    </label>
                  </div>
                </div>

                {/* Status Indicators + Action Strip */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t fs-divider">
                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                    <span
                      className="inline-flex items-center gap-1.5 font-semibold"
                      style={{
                        color:
                          backendStatus === 'unavailable'
                            ? 'var(--fs-amber)'
                            : isCompromised
                            ? 'var(--fs-red)'
                            : hasCapturedFrames
                            ? 'var(--fs-green)'
                            : 'var(--fs-text-muted)',
                      }}
                    >
                      {isCompromised ? <ShieldAlert className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                      <span>Chain: {integrityIndicator.label}</span>
                    </span>

                    <span
                      className="inline-flex items-center gap-1.5 font-semibold"
                      style={{
                        color: isInterrupted ? 'var(--fs-red)' : 'var(--fs-text-muted)',
                      }}
                    >
                      <HeartPulse
                        className="w-4 h-4"
                        style={{ color: isInterrupted ? 'var(--fs-red)' : 'var(--fs-cyan)' }}
                      />
                      <span>{isInterrupted ? 'Stream Interrupted' : 'Heartbeat Normal'}</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      className="px-3.5 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 transition-colors fs-touch-target"
                    >
                      {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                      <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
                    </button>

                    {!isRunning ? (
                      <button
                        type="button"
                        onClick={handleStart}
                        disabled={readOnly || !onStart || isLoading || backendStatus === 'unavailable'}
                        title={readOnly ? 'Read-Only Observer Mode cannot start host capture' : undefined}
                        className="px-5 py-2.5 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-2 transition-all hover:brightness-110 disabled:opacity-45 text-white dark:text-[#0B0D12] fs-touch-target"
                        style={{
                          backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                        }}
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>{readOnly ? 'Observer (Read-Only)' : isLoading ? 'Starting...' : 'Start Capture'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => !readOnly && onStop?.()}
                        disabled={readOnly || !onStop || isLoading}
                        className="px-5 py-2.5 rounded-xl text-white font-mono font-bold text-xs inline-flex items-center gap-2 transition-all hover:brightness-110 disabled:opacity-45 fs-touch-target"
                        style={{ backgroundColor: 'var(--fs-red)' }}
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>{isLoading ? 'Stopping...' : 'Stop Capture'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </DashboardPanel>
          </div>

          {/* Live Event Timeline (Real Backend Events) */}
          <div data-live-enter>
            <DashboardPanel
              title="Live Forensic Event Timeline"
              subtitle="Stream of authenticated capture, hash sealing, checkpoint signing, verification, and incident events"
              icon={Activity}
              status={{
                label: `${filteredTimeline.length} Events`,
                tone: 'neutral',
              }}
              actions={
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'seals', label: 'Seals' },
                    { id: 'checkpoints', label: 'Verify/Sign' },
                    { id: 'alerts', label: 'Alerts' },
                  ].map((f) => {
                    const active = timelineFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setTimelineFilter(f.id)}
                        className="px-2.5 py-1 rounded-lg text-[10px] font-mono font-semibold border transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--fs-accent-soft)' : 'var(--fs-surface-2)',
                          borderColor: active ? 'var(--fs-glass-border)' : 'var(--fs-border)',
                          color: active ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                        }}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              }
            >
              {filteredTimeline.length === 0 ? (
                <EmptyState
                  compact
                  icon={Activity}
                  title="Awaiting Live Telemetry"
                  description="Start host monitoring or connect a mobile camera to populate real-time sealing, checkpoint, and verification events."
                />
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {filteredTimeline.map((ev) => {
                    const meta = getSeverityMeta(ev.severity);
                    const SevIcon = meta.icon;
                    return (
                      <div
                        key={ev.id}
                        className={`flex items-start gap-3 p-2.5 rounded-xl border text-xs ${
                          ev.animateNew && !reducedMotion ? 'animate-fs-fade' : ''
                        }`}
                        style={{
                          backgroundColor: 'var(--fs-surface-2)',
                          borderColor:
                            ev.severity === 'critical' ? 'var(--fs-error-border)' : 'var(--fs-border)',
                        }}
                      >
                        <SevIcon
                          className="w-4 h-4 shrink-0 mt-0.5"
                          style={{
                            color:
                              ev.severity === 'critical'
                                ? 'var(--fs-red)'
                                : ev.severity === 'verified'
                                ? 'var(--fs-green)'
                                : ev.severity === 'warning'
                                ? 'var(--fs-amber)'
                                : ev.severity === 'checkpoint' || ev.severity === 'source'
                                ? 'var(--fs-blue)'
                                : 'var(--fs-cyan)',
                          }}
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-display font-semibold text-xs truncate">
                              {ev.title}
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <StatusIndicator label={meta.label} tone={meta.tone} size="xs" />
                              <span className="text-[10px] font-mono fs-text-subtle">
                                {formatUtcShort(ev.timestamp)}
                              </span>
                            </div>
                          </div>
                          <p className="text-[11px] font-mono fs-text-muted break-words">
                            {ev.detail}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </DashboardPanel>
          </div>
        </div>

        {/* Right: Cryptographic Integrity Panel & Ed25519 Checkpoint Rail (4 cols) */}
        <div data-live-enter className="xl:col-span-4 space-y-6 min-w-0">
          <DashboardPanel
            title="Cryptographic Integrity Seal"
            subtitle="Per-frame SHA-256 & FS1-LINK chain head"
            icon={Hash}
            glow={isCompromised ? 'red' : 'none'}
            status={integrityIndicator}
            actions={
              onVerifyChain && (
                <button
                  type="button"
                  onClick={handleManualVerify}
                  disabled={isLoading || verifyingManual || backendStatus === 'unavailable' || !hasCapturedFrames}
                  className="px-2.5 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1 disabled:opacity-45 transition-colors"
                >
                  <RotateCw className={`w-3 h-3 ${verifyingManual ? 'animate-spin' : ''}`} />
                  <span>{verifyingManual ? 'Checking' : 'Verify'}</span>
                </button>
              )
            }
          >
            <motion.div
              variants={fsFadeIn}
              initial={reducedMotion ? false : 'hidden'}
              animate="visible"
              transition={FS_TRANSITIONS.fast}
              className="space-y-3"
            >
              {/* Frame Identity Row */}
              <div className="grid grid-cols-2 gap-2.5 font-mono text-xs">
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <div className="text-[10px] fs-text-subtle uppercase">Frame ID</div>
                  <div className="font-bold text-sm mt-0.5" style={{ color: 'var(--fs-cyan)' }}>
                    {latestFrame?.frame_id ?? streamState.latest_frame_id
                      ? `#${latestFrame?.frame_id ?? streamState.latest_frame_id}`
                      : 'Awaiting'}
                  </div>
                </div>
                <div
                  className="p-2.5 rounded-xl border"
                  style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                >
                  <div className="text-[10px] fs-text-subtle uppercase">Total Sealed</div>
                  <div className="font-bold text-sm mt-0.5">
                    {Number(streamState.frames_captured || 0).toLocaleString()}
                  </div>
                </div>
              </div>

              <CopyableHashBox
                label="Current SHA-256 Frame Hash"
                value={latestFrame?.frame_hash}
                icon={Hash}
                accent="cyan"
              />

              <CopyableHashBox
                label="Previous Chain Hash (FS1-LINK)"
                value={latestFrame?.previous_hash}
                icon={Link2}
                accent="muted"
              />

              <CopyableHashBox
                label="Current Chain Hash"
                value={latestFrame?.chain_hash || streamState.latest_chain_hash}
                icon={CheckCircle2}
                accent={isCompromised ? 'red' : 'green'}
              />

              <div className="text-[10px] font-mono fs-text-subtle leading-relaxed pt-1">
                Status reflects backend SHA-256 chain verification only and never assumes integrity from WebSocket transport health.
              </div>
            </motion.div>
          </DashboardPanel>

          {/* Signed Checkpoint Status */}
          <DashboardPanel
            title="Ed25519 Checkpoint Authority"
            subtitle={`Automatic sealing every ${interval} frames`}
            icon={Key}
            status={
              latestCp
                ? {
                    label: latestCp.signature_valid === false ? 'SIG INVALID' : `CP #${latestCp.checkpoint_number}`,
                    tone: latestCp.signature_valid === false ? 'red' : 'green',
                  }
                : { label: 'NO CHECKPOINT', tone: 'neutral' }
            }
          >
            <div className="space-y-3.5 font-mono text-xs">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="fs-text-muted">Next Checkpoint Progress</span>
                  <span className="font-bold">
                    {capturedCount === 0
                      ? `0 / ${interval} frames`
                      : `${cycleFrames === 0 ? interval : cycleFrames} / ${interval} (${framesUntilNextCp} left)`}
                  </span>
                </div>
                <div
                  className="h-2 rounded-full overflow-hidden border"
                  style={{
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border)',
                  }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${progressPct}%`,
                      backgroundImage: 'linear-gradient(90deg, var(--fs-blue), var(--fs-cyan))',
                    }}
                  />
                </div>
              </div>

              {latestCp ? (
                <div
                  className="rounded-xl border p-3 space-y-2 text-[11px]"
                  style={{
                    backgroundColor: 'var(--fs-surface-2)',
                    borderColor: 'var(--fs-border)',
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span className="fs-text-muted">Latest Signed Checkpoint</span>
                    <span className="font-bold" style={{ color: 'var(--fs-cyan)' }}>
                      #{latestCp.checkpoint_number}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="fs-text-muted">Covered Frame Range</span>
                    <span className="font-semibold">
                      #{latestCp.start_frame_id} – #{latestCp.end_frame_id}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="fs-text-muted">Ed25519 Signature</span>
                    <span
                      className="font-bold"
                      style={{
                        color: latestCp.signature_valid === false ? 'var(--fs-red)' : 'var(--fs-green)',
                      }}
                    >
                      {latestCp.signature_valid === false ? 'CHECK REQUIRED' : 'VALID'}
                    </span>
                  </div>
                  {latestCp.chain_head && (
                    <div className="pt-1 border-t fs-divider">
                      <div className="text-[9px] fs-text-subtle uppercase mb-0.5">Signed Chain Head</div>
                      <div className="break-all text-[10px] fs-text-muted">{latestCp.chain_head}</div>
                    </div>
                  )}
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={Key}
                  title="No Signed Checkpoints Yet"
                  description={`Seal ${interval} frames to generate the first hardware/server-key Ed25519 checkpoint.`}
                />
              )}

              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('checkpoints')}
                  className="w-full py-2 px-3 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold transition-colors"
                >
                  Inspect All Signed Checkpoints →
                </button>
              )}
            </div>
          </DashboardPanel>
        </div>
      </div>
    </div>
  );
}

export default LiveMonitorView;
