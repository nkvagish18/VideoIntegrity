import React, { useMemo } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Activity,
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileSearch,
  FileText,
  Film,
  FlaskConical,
  HelpCircle,
  Key,
  Link2,
  Monitor,
  QrCode,
  Radio,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Upload,
  Video,
} from 'lucide-react';
import { MetricsCharts } from '../MetricsCharts';
import { ActivityLogs } from '../ActivityLogs';
import { OperationalHealthPanel } from './OperationalHealthPanel';
import {
  CommandSurface,
  fsStaggerContainer,
  fsStaggerItem,
} from '../ui/CommandSurface';
import {
  ConnectionBadge,
  DashboardPanel,
  EmptyState,
  MetricCard,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

function resolveIntegrityMonitor({
  backendStatus,
  isLoading,
  streamState,
  verificationReport,
  totalFrames,
}) {
  if (backendStatus === 'unavailable') {
    return {
      stateLabel: 'Verification Unavailable',
      tone: 'amber',
      glow: 'amber',
      Icon: AlertOctagon,
      headline: 'Backend API is unreachable — unable to read vault or verify integrity.',
      chainStatus: 'UNAVAILABLE',
    };
  }
  if (isLoading) {
    return {
      stateLabel: 'Verifying',
      tone: 'blue',
      glow: 'blue',
      Icon: RotateCw,
      headline: 'Running cryptographic hash & Ed25519 checkpoint verification...',
      chainStatus: 'SCANNING',
    };
  }
  const repStatus = verificationReport?.status;
  if (
    streamState?.integrity_status === 'COMPROMISED' ||
    repStatus === 'COMPROMISED' ||
    streamState?.tamper_active
  ) {
    return {
      stateLabel: 'Compromised',
      tone: 'red',
      glow: 'red',
      Icon: ShieldAlert,
      headline:
        'Integrity violation detected in active vault or isolated verification report.',
      chainStatus: 'BROKEN',
    };
  }
  if (
    totalFrames > 0 &&
    (verificationReport?.is_valid || streamState?.integrity_status === 'INTACT')
  ) {
    return {
      stateLabel: 'Integrity Verified',
      tone: 'green',
      glow: 'green',
      Icon: ShieldCheck,
      headline: 'All sealed frames, FS1-LINK chain digests & signed checkpoints verified intact.',
      chainStatus: 'CONSISTENT',
    };
  }
  return {
    stateLabel: 'Awaiting Evidence',
    tone: 'cyan',
    glow: 'none',
    Icon: Clock,
    headline:
      'No sealed video frames in vault yet. Capture live footage, pair mobile devices, or analyze an uploaded file.',
    chainStatus: 'EMPTY',
  };
}

function formatTime(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleTimeString([], { hour12: false });
  } catch {
    return String(iso);
  }
}

export function OverviewView({
  streamState = {},
  sources = [],
  devices = [],
  latestFrame = null,
  checkpoints = [],
  incidents = [],
  verificationReport = null,
  verificationHistory = [],
  performanceHistory = [],
  activityLogs = [],
  clearLogs,
  backendStatus = 'connected',
  wsState = 'DISCONNECTED',
  wsHealth = null,
  lastEventName = null,
  operationalHealth = null,
  onRefreshHealth,
  readOnly = false,
  lastUpdatedAt = null,
  isLoading = false,
  onVerifyChain,
  onNavigate,
  onVerifySource,
  onOpenVerificationReport,
}) {
  const reducedMotion = useReducedMotion();

  const isUnavailable = backendStatus === 'unavailable';
  const isConnecting = backendStatus === 'connecting';

  const totalFrames = streamState.frames_captured || 0;
  const checkpointCount = Math.max(checkpoints?.length || 0, streamState.checkpoints_count || 0);
  const incidentCount = Math.max(incidents?.length || 0, streamState.incidents_count || 0);
  const latestCheckpoint = checkpoints?.[checkpoints.length - 1] || null;
  const latestIncident = incidents?.[0] || null;

  // Merge active streaming/connected sources and registered/paired devices cleanly
  const mergedSources = useMemo(() => {
    const byKey = new Map();
    (sources || []).forEach((s) => {
      const key = s.device_id || s.source_id;
      byKey.set(key, {
        key,
        source_id: s.source_id,
        device_id: s.device_id,
        name: s.device_name || s.source_id,
        type: s.source_type || 'stream',
        status: (s.status || 'idle').toLowerCase(),
        fps: s.fps,
        total_frames: s.total_frames || 0,
        latest_frame_id: s.latest_frame_id,
        latest_source_seq: s.latest_source_seq,
        latest_frame_hash: s.latest_frame_hash,
        chain_head: s.chain_head,
        last_heartbeat: s.last_heartbeat,
        verification_status: s.verification_status || 'UNVERIFIED',
      });
    });

    (devices || []).forEach((d) => {
      const key = d.device_id || d.source_id;
      if (byKey.has(key)) {
        const cur = byKey.get(key);
        byKey.set(key, {
          ...cur,
          type: d.device_type || cur.type,
          status: cur.status === 'streaming' ? 'streaming' : (d.status || cur.status).toLowerCase(),
          fps: cur.fps ?? d.fps,
          total_frames: Math.max(cur.total_frames, d.frame_count || 0),
          last_heartbeat: cur.last_heartbeat || d.last_heartbeat,
        });
      } else {
        byKey.set(key, {
          key,
          source_id: d.source_id || d.device_id,
          device_id: d.device_id,
          name: d.device_name || d.device_id,
          type: d.device_type || 'mobile_camera',
          status: (d.status || 'idle').toLowerCase(),
          fps: d.fps,
          total_frames: d.frame_count || 0,
          latest_frame_id: null,
          latest_source_seq: null,
          latest_frame_hash: null,
          chain_head: null,
          last_heartbeat: d.last_heartbeat,
          verification_status: 'UNVERIFIED',
        });
      }
    });

    return Array.from(byKey.values());
  }, [sources, devices]);

  const activeStreamingCount = mergedSources.filter((s) =>
    ['streaming', 'connected', 'running'].includes(s.status)
  ).length;
  const pairedInactiveCount = mergedSources.filter((s) =>
    ['paused', 'idle'].includes(s.status)
  ).length;

  const monitor = resolveIntegrityMonitor({
    backendStatus,
    isLoading,
    streamState,
    verificationReport,
    totalFrames,
  });
  const MonitorIcon = monitor.Icon;

  const verdictBadge = (verdict) => {
    if (verdict === 'INTEGRITY_VERIFIED') {
      return { label: 'INTEGRITY VERIFIED', tone: 'green', Icon: ShieldCheck };
    }
    if (verdict === 'TAMPERING_DETECTED') {
      return { label: 'TAMPERING DETECTED', tone: 'red', Icon: ShieldAlert };
    }
    return { label: 'AUTHENTICITY UNVERIFIED', tone: 'amber', Icon: HelpCircle };
  };

  const quickActions = [
    {
      label: 'Start Live Monitoring',
      sub: 'Capture & seal local camera',
      tab: 'live',
      icon: Video,
      tone: 'cyan',
    },
    {
      label: 'Connect Mobile Camera',
      sub: 'QR pairing & WebRTC stream',
      tab: 'multidevice',
      icon: QrCode,
      tone: 'blue',
    },
    {
      label: 'Analyze Video',
      sub: 'Upload & verify MP4/MOV',
      tab: 'upload',
      icon: Upload,
      tone: 'green',
    },
    {
      label: 'Open Attack Lab',
      sub: 'Isolated 7-attack sandbox',
      tab: 'attack-lab',
      icon: FlaskConical,
      tone: 'red',
    },
    {
      label: 'View Reports',
      sub: 'Verification & JSON export',
      tab: 'reports',
      icon: FileText,
      tone: 'amber',
    },
  ];

  return (
    <div className="space-y-6">
      {/* A. WELCOME & SYSTEM COMMAND HEADER */}
      <CommandSurface glow={monitor.tone === 'red' ? 'red' : 'none'}>
        <SectionHeader
          eyebrow="FORENSIC OPERATIONS"
          title="Video Integrity Command Centre"
          description="Monitor live capture devices, inspect cryptographic FS1-LINK chain proofs, and review real-time forensic events across paired systems."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StatusIndicator
                label={monitor.stateLabel}
                tone={monitor.tone}
                pulse={monitor.tone === 'red' || monitor.tone === 'blue'}
              />
              <ConnectionBadge label="API" state={backendStatus} />
              <ConnectionBadge label="WS" state={wsState} />
              {lastUpdatedAt && (
                <span className="px-2.5 py-1 rounded-xl fs-surface-2 text-[11px] font-mono fs-text-muted">
                  Sync {formatTime(lastUpdatedAt)}
                </span>
              )}
            </div>
          }
        />

        {/* Quick Actions Strip (G) integrated cleanly inside Command Header */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-5 mt-5 border-t fs-divider">
          {quickActions.map((act) => {
            const Icon = act.icon;
            const iconColor =
              act.tone === 'cyan'
                ? 'var(--fs-cyan)'
                : act.tone === 'blue'
                ? 'var(--fs-blue)'
                : act.tone === 'green'
                ? 'var(--fs-green)'
                : act.tone === 'red'
                ? 'var(--fs-red)'
                : 'var(--fs-amber)';

            return (
              <button
                key={act.tab}
                type="button"
                onClick={() => onNavigate(act.tab)}
                className="group p-3 rounded-xl fs-surface-2 fs-card-hover text-left flex items-center gap-3 fs-touch-target"
              >
                <div
                  className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 transition-transform group-hover:scale-105"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-border)',
                  }}
                >
                  <Icon className="w-4 h-4" style={{ color: iconColor }} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-display font-semibold text-xs truncate">
                    {act.label}
                  </div>
                  <div className="text-[10px] font-mono fs-text-subtle truncate">
                    {act.sub}
                  </div>
                </div>
                <ArrowRight className="w-3.5 h-3.5 fs-text-subtle shrink-0 opacity-60 group-hover:opacity-100" />
              </button>
            );
          })}
        </div>
      </CommandSurface>

      {/* B. FOUR KPI METRIC CARDS */}
      <motion.div
        variants={fsStaggerContainer}
        initial={reducedMotion ? false : 'hidden'}
        animate="visible"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <motion.div variants={fsStaggerItem}>
          <MetricCard
            label="Sealed Frames"
            value={totalFrames}
            loading={isConnecting}
            unavailable={isUnavailable}
            icon={Film}
            tone={totalFrames > 0 ? 'cyan' : 'neutral'}
            sub={
              isUnavailable
                ? 'Backend API unavailable'
                : totalFrames > 0
                ? 'Immutable JPEG + SHA-256 vault'
                : 'Awaiting live or uploaded capture'
            }
            onClick={() => onNavigate('explorer')}
          />
        </motion.div>

        <motion.div variants={fsStaggerItem}>
          <MetricCard
            label="Active Sources"
            value={activeStreamingCount}
            loading={isConnecting}
            unavailable={isUnavailable}
            icon={Radio}
            tone={activeStreamingCount > 0 ? 'green' : 'neutral'}
            sub={
              isUnavailable
                ? 'Backend API unavailable'
                : pairedInactiveCount > 0
                ? `${pairedInactiveCount} paired inactive / standby`
                : activeStreamingCount > 0
                ? 'Streaming live into vault'
                : 'Connect camera or pair phone'
            }
            onClick={() => onNavigate('multidevice')}
          />
        </motion.div>

        <motion.div variants={fsStaggerItem}>
          <MetricCard
            label="Signed Checkpoints"
            value={checkpointCount}
            loading={isConnecting}
            unavailable={isUnavailable}
            icon={Key}
            tone={checkpointCount > 0 ? 'blue' : 'neutral'}
            sub={
              isUnavailable
                ? 'Backend API unavailable'
                : latestCheckpoint
                ? `Latest CP #${latestCheckpoint.checkpoint_number} (Frames #${latestCheckpoint.start_frame_id}–#${latestCheckpoint.end_frame_id})`
                : `Auto-signs every ${streamState.checkpoint_interval || 15} frames`
            }
            onClick={() => onNavigate('checkpoints')}
          />
        </motion.div>

        <motion.div variants={fsStaggerItem}>
          <MetricCard
            label="Detected Incidents"
            value={incidentCount}
            loading={isConnecting}
            unavailable={isUnavailable}
            icon={AlertOctagon}
            tone={incidentCount > 0 ? 'red' : 'neutral'}
            sub={
              isUnavailable
                ? 'Backend API unavailable'
                : latestIncident
                ? `Latest: ${latestIncident.incident_type}`
                : 'Zero integrity alerts logged'
            }
            onClick={() => onNavigate('incidents')}
          />
        </motion.div>
      </motion.div>

      {/* C. CENTRAL INTEGRITY MONITORING PANEL + LATEST SEALED EVIDENCE FRAME */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <DashboardPanel
          className="lg:col-span-7 flex flex-col justify-between"
          glow={monitor.glow}
          title="Integrity Monitoring Panel"
          subtitle="Independent cryptographic audit state — never inferred from WebSocket status"
          icon={MonitorIcon}
          status={{
            label: monitor.stateLabel,
            tone: monitor.tone,
            pulse: monitor.tone === 'red',
          }}
          actions={
            <div className="flex items-center gap-2">
              {onVerifyChain && (
                <button
                  type="button"
                  onClick={onVerifyChain}
                  disabled={isUnavailable || isLoading}
                  className="px-3.5 py-1.5 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-1.5 transition-all hover:brightness-110 disabled:opacity-45 text-white dark:text-[#0B0D12]"
                  style={{
                    backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                  }}
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>{isLoading ? 'Verifying...' : 'Run Verify'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold"
              >
                Reports →
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Integrity Explanation Banner */}
            <div
              className={`p-4 rounded-2xl border flex items-start gap-3 ${
                monitor.tone === 'green'
                  ? 'fs-alert-success'
                  : monitor.tone === 'red'
                  ? 'fs-alert-danger'
                  : monitor.tone === 'amber'
                  ? 'fs-alert-warning'
                  : 'fs-alert-info'
              }`}
            >
              <MonitorIcon
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  monitor.stateLabel === 'Verifying' && !reducedMotion ? 'animate-spin' : ''
                }`}
              />
              <div className="space-y-1 min-w-0">
                <div className="font-display font-bold text-sm">{monitor.stateLabel}</div>
                <p className="text-xs font-mono leading-relaxed opacity-90">
                  {monitor.headline}
                </p>
              </div>
            </div>

            {/* Cryptographic Verification Telemetry Readout */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 font-mono text-xs">
              <div className="p-3.5 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-subtle uppercase">Chain Verification</div>
                <div
                  className="font-bold mt-1"
                  style={{
                    color:
                      monitor.chainStatus === 'CONSISTENT'
                        ? 'var(--fs-green)'
                        : monitor.chainStatus === 'BROKEN'
                        ? 'var(--fs-red)'
                        : monitor.chainStatus === 'UNAVAILABLE'
                        ? 'var(--fs-amber)'
                        : 'var(--fs-text)',
                  }}
                >
                  {monitor.chainStatus}
                </div>
              </div>

              <div className="p-3.5 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-subtle uppercase">Last Verified Frame</div>
                <div className="font-bold mt-1 truncate">
                  {isUnavailable
                    ? 'Unavailable'
                    : latestFrame?.frame_id
                    ? `#${latestFrame.frame_id}`
                    : streamState?.latest_frame_id
                    ? `#${streamState.latest_frame_id}`
                    : 'None'}
                </div>
              </div>

              <div className="p-3.5 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-subtle uppercase">Last Checkpoint</div>
                <div className="font-bold mt-1 truncate" style={{ color: 'var(--fs-blue)' }}>
                  {isUnavailable
                    ? 'Unavailable'
                    : latestCheckpoint
                    ? `CP #${latestCheckpoint.checkpoint_number}`
                    : 'Pending 15f'}
                </div>
              </div>

              <div className="p-3.5 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-subtle uppercase">Verification Time</div>
                <div className="font-bold mt-1 truncate">
                  {verificationReport?.verified_at
                    ? formatTime(verificationReport.verified_at)
                    : 'Not verified yet'}
                </div>
              </div>
            </div>

            {/* Latest Incident Banner when present */}
            {latestIncident && (
              <div className="p-3.5 fs-alert-danger font-mono text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-bold">
                    Latest Alert: {latestIncident.incident_type} (Frame #{latestIncident.frame_id ?? 'N/A'})
                  </span>
                  <div className="text-[11px] opacity-90 truncate">{latestIncident.description}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('incidents')}
                  className="px-3 py-1 rounded-lg border font-bold text-[11px] shrink-0"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-error-border)',
                  }}
                >
                  Investigate →
                </button>
              </div>
            )}
          </div>
        </DashboardPanel>

        {/* Latest Sealed Frame Visual Card */}
        <DashboardPanel
          className="lg:col-span-5 flex flex-col justify-between"
          title="Latest Sealed Frame"
          subtitle={
            latestFrame?.frame_id
              ? `Source: ${latestFrame.source_id || latestFrame.source_type || 'stream'}`
              : 'Vault visual evidence preview'
          }
          icon={Film}
          actions={
            <button
              type="button"
              onClick={() => onNavigate('explorer')}
              className="text-xs font-mono font-semibold inline-flex items-center gap-1 hover:underline"
              style={{ color: 'var(--fs-cyan)' }}
            >
              <span>Explorer</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          }
        >
          <div className="space-y-4">
            <div
              className="aspect-video rounded-xl border fs-divider overflow-hidden flex items-center justify-center"
              style={{ backgroundColor: 'var(--fs-bg)' }}
            >
              {latestFrame?.image_base64 ? (
                <img
                  src={`data:image/jpeg;base64,${latestFrame.image_base64}`}
                  alt={`Latest sealed frame #${latestFrame.frame_id}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <EmptyState
                  compact
                  icon={Film}
                  title={isUnavailable ? 'Vault Unavailable' : 'No Sealed Frame Yet'}
                  description={
                    isUnavailable
                      ? 'Reconnect backend API to inspect vault frames.'
                      : 'Start capturing or analyze an uploaded video to inspect sealed frame bytes.'
                  }
                />
              )}
            </div>

            {latestFrame && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] font-mono">
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">SHA-256 Digest</div>
                  <div
                    className="font-bold mt-1 truncate"
                    style={{ color: 'var(--fs-cyan)' }}
                    title={latestFrame.frame_hash}
                  >
                    {latestFrame.frame_hash?.slice(0, 18)}...
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Chain Head</div>
                  <div
                    className="font-bold mt-1 truncate"
                    style={{ color: 'var(--fs-blue)' }}
                    title={latestFrame.chain_hash}
                  >
                    {latestFrame.chain_hash?.slice(0, 18)}...
                  </div>
                </div>
              </div>
            )}
          </div>
        </DashboardPanel>
      </div>

      {/* D. LIVE SOURCE MONITORING CARDS */}
      <DashboardPanel
        title={`Live Source Monitoring (${mergedSources.length})`}
        subtitle="Distinguishes active live streams from connected or paired-but-inactive devices"
        icon={Radio}
        status={{
          label: `${activeStreamingCount} ACTIVE`,
          tone: activeStreamingCount > 0 ? 'green' : 'neutral',
        }}
        actions={
          <button
            type="button"
            onClick={() => onNavigate('multidevice')}
            className="text-xs font-mono font-semibold hover:underline"
            style={{ color: 'var(--fs-cyan)' }}
          >
            Open Multi-Device Wall →
          </button>
        }
      >
        {isUnavailable ? (
          <EmptyState
            icon={Radio}
            title="Source Telemetry Unavailable"
            description="Backend connection is offline. Start FastAPI and refresh to monitor connected mobile and webcam sources."
          />
        ) : mergedSources.length === 0 ? (
          <EmptyState
            icon={Smartphone}
            title="No Camera Sources Paired or Streaming"
            description="Launch Live Monitor for laptop webcam capture or pair phones with QR codes in Multi-Device Wall."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('multidevice')}
                  className="px-4 py-2 rounded-xl font-mono font-bold text-xs text-white dark:text-[#0B0D12]"
                  style={{
                    backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                  }}
                >
                  Pair Mobile Camera
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('live')}
                  className="px-4 py-2 rounded-xl fs-card fs-card-hover font-mono font-semibold text-xs"
                >
                  Open Live Monitor
                </button>
              </div>
            }
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {mergedSources.map((src) => {
              const isStreaming = src.status === 'streaming' || src.status === 'running';
              const isConnected = src.status === 'connected';
              const isInactive = src.status === 'paused' || src.status === 'idle';
              const connStateLabel = isStreaming
                ? 'STREAMING'
                : isConnected
                ? 'CONNECTED'
                : isInactive
                ? 'PAIRED / INACTIVE'
                : src.status.toUpperCase();
              const connTone = isStreaming
                ? 'green'
                : isConnected
                ? 'cyan'
                : isInactive
                ? 'amber'
                : 'neutral';

              const verTone =
                src.verification_status === 'COMPROMISED'
                  ? 'red'
                  : src.verification_status === 'INTACT'
                  ? 'green'
                  : 'neutral';

              const DeviceIcon =
                src.type === 'mobile_camera'
                  ? Smartphone
                  : src.type === 'upload'
                  ? Film
                  : Monitor;

              return (
                <CommandSurface key={src.key} compact variant="recessed" hoverable>
                  <div className="flex items-start justify-between gap-2 pb-3 border-b fs-divider">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: 'var(--fs-surface)',
                          borderColor: 'var(--fs-border)',
                        }}
                      >
                        <DeviceIcon className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-display font-bold text-sm truncate" title={src.name}>
                          {src.name}
                        </div>
                        <div className="text-[10px] font-mono fs-text-subtle truncate">
                          {src.type} • {src.source_id}
                        </div>
                      </div>
                    </div>
                    <StatusIndicator
                      size="xs"
                      label={connStateLabel}
                      tone={connTone}
                      pulse={isStreaming}
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-3 font-mono text-[11px]">
                    <div>
                      <span className="text-[10px] fs-text-subtle block">FPS</span>
                      <span className="font-bold">
                        {isStreaming && src.fps ? `${Number(src.fps).toFixed(1)}` : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] fs-text-subtle block">LATEST #</span>
                      <span className="font-bold">
                        {src.latest_frame_id ? `#${src.latest_frame_id}` : `${src.total_frames}f`}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] fs-text-subtle block">INTEGRITY</span>
                      <StatusIndicator
                        size="xs"
                        label={src.verification_status}
                        tone={verTone}
                      />
                    </div>
                  </div>

                  <div className="mt-3 pt-2.5 border-t fs-divider flex items-center justify-between gap-2 text-[10px] font-mono">
                    <span className="fs-text-muted truncate" title={src.chain_head || ''}>
                      Head: {src.chain_head ? `${src.chain_head.slice(0, 12)}...` : '—'}
                    </span>
                    {onVerifySource && src.total_frames > 0 && (
                      <button
                        type="button"
                        onClick={() => onVerifySource(src.source_id)}
                        className="px-2.5 py-1 rounded-lg border font-bold shrink-0 hover:brightness-110"
                        style={{
                          backgroundColor: 'var(--fs-surface)',
                          borderColor: 'var(--fs-border-strong)',
                          color: 'var(--fs-cyan)',
                        }}
                      >
                        Verify Source
                      </button>
                    )}
                  </div>
                </CommandSurface>
              );
            })}
          </div>
        )}
      </DashboardPanel>

      {/* F. PERFORMANCE ANALYTICS */}
      <MetricsCharts
        performanceHistory={performanceHistory}
        verificationHistory={verificationHistory}
        incidents={incidents}
        fps={streamState?.status === 'RUNNING' ? streamState?.fps : null}
      />

      {/* RECENT UPLOADED VIDEO VERIFICATIONS TABLE */}
      <DashboardPanel
        title={`Recent Video Verifications (${(verificationHistory || []).length})`}
        subtitle="Cryptographic reference audits completed against uploaded media files"
        icon={FileSearch}
        padding="none"
        actions={
          <button
            type="button"
            onClick={() => onNavigate('upload')}
            className="text-xs font-mono font-semibold hover:underline"
            style={{ color: 'var(--fs-cyan)' }}
          >
            New Video Analysis →
          </button>
        }
      >
        {!verificationHistory || verificationHistory.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={FileSearch}
              title="No Video Analyses Completed Yet"
              description="Upload an MP4, MOV, or AVI file in Video Analysis to seal a trusted reference or verify candidate footage."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="fs-page-alt text-[10px] uppercase fs-text-subtle border-b fs-divider">
                <tr>
                  <th className="py-3 px-4">Video Filename</th>
                  <th className="py-3 px-4">Result</th>
                  <th className="py-3 px-4">Frames</th>
                  <th className="py-3 px-4">Duration</th>
                  <th className="py-3 px-4">Timestamp (UTC)</th>
                  <th className="py-3 px-4 text-right">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider">
                {verificationHistory.slice(0, 8).map((item) => {
                  const badge = verdictBadge(item.verdict);
                  return (
                    <tr key={item.job_id} className="hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 px-4 font-semibold max-w-[220px] truncate" title={item.filename}>
                        {item.filename}
                      </td>
                      <td className="py-3 px-4">
                        <StatusIndicator size="xs" label={badge.label} tone={badge.tone} />
                      </td>
                      <td className="py-3 px-4">
                        {item.verified_frames}/{item.total_frames}
                      </td>
                      <td className="py-3 px-4 fs-text-muted">
                        {(Number(item.duration_ms || 0) / 1000).toFixed(2)}s
                      </td>
                      <td className="py-3 px-4 fs-text-muted text-[11px]">
                        {item.created_at?.replace('T', ' ').replace('Z', '')}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenVerificationReport?.(item)}
                          className="px-3 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-semibold"
                          style={{ color: 'var(--fs-cyan)' }}
                        >
                          Open Report
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DashboardPanel>

      {/* E. OPERATIONAL HEALTH & AUTHORIZATION TELEMETRY */}
      <OperationalHealthPanel
        health={operationalHealth}
        backendStatus={backendStatus}
        wsState={wsState}
        wsHealth={wsHealth}
        streamState={streamState}
        sources={sources}
        devices={devices}
        checkpoints={checkpoints}
        lastEventName={lastEventName}
        lastUpdatedAt={lastUpdatedAt}
        readOnly={readOnly}
        onRefresh={onRefreshHealth}
        compact
      />

      {/* F. REAL-TIME ACTIVITY TIMELINE */}
      <ActivityLogs activityLogs={activityLogs} onClearLogs={clearLogs} />
    </div>
  );
}
