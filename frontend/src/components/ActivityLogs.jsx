import React, { useState } from 'react';
import {
  Terminal,
  Trash2,
  Download,
  Search,
  ChevronDown,
  ChevronRight,
  Film,
  Hash,
  Link2,
  ShieldCheck,
  AlertOctagon,
  Radio,
} from 'lucide-react';
import { DashboardPanel, EmptyState, StatusIndicator } from './ui/DashboardPrimitives';

export function ActivityLogs({ activityLogs = [], onClearLogs }) {
  const [filterType, setFilterType] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedLogId, setExpandedLogId] = useState(null);

  const categories = [
    { id: 'ALL', label: 'All Events' },
    { id: 'FRAME_CAPTURED', label: 'Frame Sealed' },
    { id: 'VERIFICATION', label: 'Verification' },
    { id: 'TAMPER_DETECTED', label: 'Incidents' },
    { id: 'STREAM_EVENT', label: 'System' },
  ];

  const filteredLogs = (activityLogs || []).filter((log) => {
    if (filterType !== 'ALL' && log.type !== filterType) return false;
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      const matchMsg = log.message?.toLowerCase().includes(term);
      const matchType = log.type?.toLowerCase().includes(term);
      const matchDetails = log.details
        ? JSON.stringify(log.details).toLowerCase().includes(term)
        : false;
      return matchMsg || matchType || matchDetails;
    }
    return true;
  });

  const getLogTone = (type) => {
    switch (type) {
      case 'FRAME_CAPTURED':
        return { icon: Film, tone: 'cyan', label: 'FRAME' };
      case 'HASH_GENERATED':
        return { icon: Hash, tone: 'blue', label: 'HASH' };
      case 'CHAIN_EXTENDED':
        return { icon: Link2, tone: 'blue', label: 'CHAIN' };
      case 'VERIFICATION':
        return { icon: ShieldCheck, tone: 'green', label: 'VERIFY' };
      case 'TAMPER_DETECTED':
        return { icon: AlertOctagon, tone: 'red', label: 'ALERT' };
      default:
        return { icon: Radio, tone: 'neutral', label: 'SYSTEM' };
    }
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(activityLogs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `frameseal-audit-log-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <DashboardPanel
      title="Activity Timeline & Real-Time Audit Feed"
      subtitle="Authentic WebSocket and verification events observed in this session"
      icon={Terminal}
      status={{ label: `${activityLogs.length} EVENTS`, tone: activityLogs.length > 0 ? 'blue' : 'neutral' }}
      padding="none"
      actions={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportJson}
            disabled={activityLogs.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono fs-text-muted hover:text-[var(--fs-text)] transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export</span>
          </button>

          <button
            type="button"
            onClick={onClearLogs}
            disabled={activityLogs.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-error-border)] text-xs font-mono fs-text-muted transition-colors disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Clear</span>
          </button>
        </div>
      }
    >
      {/* Filter & Search Bar */}
      <div className="px-4 sm:px-5 py-3 border-b fs-divider fs-page-alt flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => {
            const active = filterType === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setFilterType(c.id)}
                className="px-2.5 py-1 rounded-lg border transition-colors"
                style={{
                  backgroundColor: active ? 'var(--fs-accent-soft)' : 'transparent',
                  borderColor: active ? 'var(--fs-glass-border)' : 'transparent',
                  color: active ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {c.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-52">
          <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Filter audit events..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="fs-input pl-8 py-1.5 w-full"
          />
        </div>
      </div>

      {/* Log Stream */}
      <div className="p-4 space-y-2 max-h-80 overflow-y-auto">
        {filteredLogs.length === 0 ? (
          <EmptyState
            compact
            icon={Terminal}
            title="No Recorded Session Events"
            description="Events appear automatically as frames seal, devices connect, checkpoints sign, or integrity audits complete."
          />
        ) : (
          filteredLogs.map((log) => {
            const badge = getLogTone(log.type);
            const isExpanded = expandedLogId === log.id;

            return (
              <div key={log.id} className="rounded-xl fs-surface-2 p-3 text-xs font-mono">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <StatusIndicator size="xs" label={badge.label} tone={badge.tone} />
                    <span className="text-[11px] fs-text-muted">
                      {log.timestamp?.includes('T')
                        ? `${log.timestamp.split('T')[1].slice(0, 12)} UTC`
                        : log.timestamp}
                    </span>
                  </div>

                  {log.details && (
                    <button
                      type="button"
                      onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                      className="text-[10px] fs-text-muted hover:text-[var(--fs-cyan)] flex items-center gap-0.5 shrink-0"
                    >
                      <span>{isExpanded ? 'Hide' : 'Details'}</span>
                      {isExpanded ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>

                <div className="mt-1.5 text-xs break-words">{log.message}</div>

                {isExpanded && log.details && (
                  <pre
                    className="mt-2 p-2.5 rounded-lg border fs-divider text-[10px] overflow-x-auto whitespace-pre-wrap"
                    style={{ backgroundColor: 'var(--fs-bg)', color: 'var(--fs-cyan)' }}
                  >
                    {JSON.stringify(log.details, null, 2)}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>
    </DashboardPanel>
  );
}
