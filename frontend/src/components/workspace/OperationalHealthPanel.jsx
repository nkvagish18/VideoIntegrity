import React from 'react';
import {
  Activity,
  Database,
  Globe,
  Lock,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { DashboardPanel, StatusIndicator } from '../ui/DashboardPrimitives';

function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUtcShort(ts) {
  if (!ts) return 'Unavailable';
  const s = String(ts);
  return s.includes('T') ? `${s.split('T')[1].replace('Z', '').slice(0, 8)} UTC` : s;
}

/**
 * Phase 5 Operational Health Panel — displays strictly real backend, database,
 * WebSocket, WebRTC, and RBAC state. Never fabricates CPU, memory, or latency metrics.
 */
export function OperationalHealthPanel({
  health = null,
  backendStatus = 'connecting',
  wsState = 'DISCONNECTED',
  wsHealth = null,
  streamState = {},
  sources = [],
  devices = [],
  checkpoints = [],
  lastEventName = null,
  lastUpdatedAt = null,
  readOnly = false,
  onRefresh = null,
  compact = false,
}) {
  const isUnavailable = backendStatus === 'unavailable' || !health;
  const dbOk = health?.database?.ok === true;
  const backendOk = health?.backend?.status === 'ok' && backendStatus === 'connected';
  const latestCp =
    health?.latest_checkpoint ||
    (checkpoints && checkpoints.length > 0 ? checkpoints[checkpoints.length - 1] : null);

  const mobileCount =
    health?.devices?.mobile_total ??
    devices.filter((d) => d.device_type === 'mobile_camera').length;
  const connectedSources =
    health?.devices?.connected_sources ??
    sources.filter((s) => !['disconnected', 'expired', 'idle'].includes(String(s.status || '').toLowerCase())).length;
  const streamingSources =
    health?.devices?.streaming_sources ??
    sources.filter((s) => String(s.status || '').toLowerCase() === 'streaming').length;

  const webrtcPeers = health?.webrtc?.total_peers ?? 0;
  const webrtcChannels = health?.webrtc?.active_channels ?? 0;
  const wsClients = health?.websocket?.total_clients ?? streamState?.connected_ws_clients ?? 0;
  const hostClients = health?.websocket?.host_clients;
  const obsClients = health?.websocket?.observer_clients;

  const sessionInfo = health?.session || {};
  const principalInfo = health?.principal || {};
  const lastEventLabel = lastEventName || health?.websocket?.last_event_name || 'Unavailable';
  const lastEventTime = formatUtcShort(wsHealth?.lastEventAt || health?.websocket?.last_event_at || lastUpdatedAt);
  const latestFrameId = health?.capture?.latest_frame_id ?? streamState?.latest_frame_id;
  const latestChainHash = health?.capture?.latest_chain_hash ?? streamState?.latest_chain_hash;

  const tiles = [
    {
      key: 'backend',
      icon: Server,
      label: 'Backend API',
      value: backendOk ? 'ONLINE' : backendStatus === 'connecting' ? 'CONNECTING' : 'UNAVAILABLE',
      tone: backendOk ? 'green' : backendStatus === 'connecting' ? 'amber' : 'red',
      sub: health?.backend?.chain_protocol
        ? `${health.backend.chain_protocol} · ${health.backend.signature_algorithm}`
        : 'Host backend status',
    },
    {
      key: 'db',
      icon: Database,
      label: 'SQLite Vault DB',
      value: isUnavailable ? 'UNAVAILABLE' : dbOk ? 'HEALTHY' : 'ERROR',
      tone: isUnavailable ? 'amber' : dbOk ? 'green' : 'red',
      sub: isUnavailable
        ? 'Backend unreachable'
        : dbOk
        ? `${health.database.db_name} · ${formatBytes(health.database.size_bytes)}`
        : health?.database?.error || 'Database probe failed',
    },
    {
      key: 'ws',
      icon: Wifi,
      label: 'WebSocket Link',
      value: wsState || 'DISCONNECTED',
      tone: wsState === 'CONNECTED' ? 'green' : wsState === 'UNAUTHORIZED' ? 'red' : 'amber',
      sub:
        wsHealth?.reconnectAttempts > 0
          ? `Reconnect retries: ${wsHealth.reconnectAttempts}`
          : 'Live state event bus',
    },
    {
      key: 'webrtc',
      icon: Radio,
      label: 'WebRTC Peers',
      value: isUnavailable ? 'UNAVAILABLE' : `${webrtcPeers} PEERS`,
      tone: webrtcPeers > 0 ? 'cyan' : 'neutral',
      sub: isUnavailable
        ? 'Signaling unavailable'
        : `${webrtcChannels} channel(s) · ${health?.webrtc?.senders ?? 0} sender / ${health?.webrtc?.receivers ?? 0} rx`,
    },
    {
      key: 'clients',
      icon: Globe,
      label: 'Dashboard Clients',
      value: isUnavailable ? 'UNAVAILABLE' : `${wsClients} CONNECTED`,
      tone: wsClients >= 2 ? 'blue' : wsClients >= 1 ? 'cyan' : 'neutral',
      sub:
        hostClients != null && obsClients != null
          ? `${hostClients} host · ${obsClients} observer WS`
          : 'Live /ws/live subscribers',
    },
    {
      key: 'sources',
      icon: Smartphone,
      label: 'Camera Sources',
      value: `${connectedSources} READY · ${streamingSources} LIVE`,
      tone: streamingSources > 0 ? 'green' : connectedSources > 0 ? 'cyan' : 'neutral',
      sub: `${mobileCount} mobile paired · ${sources.length} total source(s)`,
    },
    {
      key: 'event',
      icon: Activity,
      label: 'Last Event / Sealed',
      value: latestFrameId != null ? `FRAME #${latestFrameId}` : '0 FRAMES',
      tone: latestFrameId != null ? 'cyan' : 'neutral',
      sub: `${lastEventLabel} · ${lastEventTime}`,
    },
    {
      key: 'checkpoint',
      icon: ShieldCheck,
      label: 'Last Ed25519 Checkpoint',
      value: latestCp ? `CP #${latestCp.checkpoint_number}` : 'NONE YET',
      tone: latestCp ? 'green' : 'neutral',
      sub: latestCp
        ? `Frames #${latestCp.start_frame_id}–#${latestCp.end_frame_id}`
        : `Sealed every ${streamState?.checkpoint_interval || 15} frames`,
    },
    {
      key: 'session',
      icon: Radio,
      label: 'Demo Session State',
      value: isUnavailable
        ? 'UNAVAILABLE'
        : String(sessionInfo.status || 'active').toUpperCase(),
      tone:
        sessionInfo.status === 'shutdown'
          ? 'red'
          : isUnavailable
          ? 'amber'
          : 'green',
      sub: sessionInfo.demo_session_id
        ? `ID: ${sessionInfo.demo_session_id}`
        : 'Session ID unavailable',
    },
    {
      key: 'observer_auth',
      icon: Lock,
      label: 'Observer RBAC',
      value: isUnavailable
        ? 'UNAVAILABLE'
        : readOnly
        ? principalInfo.role === 'observer'
          ? 'AUTHORIZED RO'
          : 'READ-ONLY VIEW'
        : `${sessionInfo.active_observers ?? 0} ACTIVE`,
      tone: isUnavailable
        ? 'amber'
        : readOnly
        ? 'blue'
        : (sessionInfo.active_observers || 0) > 0
        ? 'green'
        : 'neutral',
      sub: readOnly
        ? principalInfo.expires_at
          ? `Server-enforced RO · Exp ${formatUtcShort(principalInfo.expires_at)}`
          : `Role: ${principalInfo.role || 'observer'}`
        : `${sessionInfo.pending_invites ?? 0} pending · ${sessionInfo.revoked_observers ?? 0} revoked`,
    },
  ];

  const displayedTiles = compact ? tiles.slice(0, 8) : tiles;

  return (
    <DashboardPanel
      title="Operational System Health & Authorization Status"
      subtitle="Live telemetry queried from backend, SQLite, WebSocket, WebRTC signaling, and RBAC (unavailable metrics labeled cleanly)"
      icon={Server}
      compact={compact}
      actions={
        onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Health</span>
          </button>
        )
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {displayedTiles.map((tile) => {
            const Icon = tile.icon;
            return (
              <div
                key={tile.key}
                className="p-3 rounded-xl border space-y-1.5 min-w-0"
                style={{
                  backgroundColor: 'var(--fs-surface-2)',
                  borderColor: 'var(--fs-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase fs-text-muted truncate">
                    <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--fs-cyan)' }} />
                    <span className="truncate">{tile.label}</span>
                  </span>
                  <StatusIndicator label={tile.value} tone={tile.tone} size="xs" />
                </div>
                <div className="text-[10px] font-mono fs-text-subtle truncate" title={tile.sub}>
                  {tile.sub}
                </div>
              </div>
            );
          })}
        </div>

        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border text-[10px] font-mono fs-text-muted"
          style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
        >
          <span>
            Latest Chain Head:{' '}
            <code style={{ color: 'var(--fs-cyan)' }}>
              {latestChainHash ? `${latestChainHash.slice(0, 20)}...` : 'Unavailable (empty vault)'}
            </code>
          </span>
          <span>
            Principal:{' '}
            <strong>{principalInfo.label || (readOnly ? 'Observer' : 'Laptop 1 Host')}</strong>{' '}
            ({principalInfo.auth_method || 'pending'}) · CPU/RAM telemetry not fabricated in browser.
          </span>
        </div>
      </div>
    </DashboardPanel>
  );
}

export default OperationalHealthPanel;
