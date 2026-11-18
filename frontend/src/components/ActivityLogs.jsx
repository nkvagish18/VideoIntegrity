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

export function ActivityLogs({ activityLogs, onClearLogs }) {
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

  const filteredLogs = activityLogs.filter((log) => {
    if (filterType !== 'ALL' && log.type !== filterType) return false;
    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      const matchMsg = log.message.toLowerCase().includes(term);
      const matchType = log.type.toLowerCase().includes(term);
      const matchDetails = log.details
        ? JSON.stringify(log.details).toLowerCase().includes(term)
        : false;
      return matchMsg || matchType || matchDetails;
    }
    return true;
  });

  const getLogBadge = (type) => {
    switch (type) {
      case 'FRAME_CAPTURED':
        return {
          icon: Film,
          bg: 'bg-sky-500/10 text-sky-700 dark:text-cyan-300 border-sky-500/30',
          label: 'FRAME',
        };
      case 'HASH_GENERATED':
        return {
          icon: Hash,
          bg: 'bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/30',
          label: 'HASH',
        };
      case 'CHAIN_EXTENDED':
        return {
          icon: Link2,
          bg: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30',
          label: 'CHAIN',
        };
      case 'VERIFICATION':
        return {
          icon: ShieldCheck,
          bg: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
          label: 'VERIFY',
        };
      case 'TAMPER_DETECTED':
        return {
          icon: AlertOctagon,
          bg: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
          label: 'ALERT',
        };
      default:
        return {
          icon: Radio,
          bg: 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-400/30',
          label: 'SYSTEM',
        };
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
    <div className="fs-card rounded-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
          <h2 className="text-xs font-semibold font-mono tracking-wider uppercase">
            Real-Time Activity & Forensic Logs
          </h2>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded-full fs-surface-2 fs-text-muted">
            {activityLogs.length} Events
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleExportJson}
            disabled={activityLogs.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-sky-500/40 text-xs font-mono fs-text-muted hover:text-sky-600 dark:hover:text-cyan-300 transition-colors disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export JSON</span>
          </button>

          <button
            onClick={onClearLogs}
            disabled={activityLogs.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 hover:border-rose-500/40 text-xs font-mono fs-text-muted hover:text-rose-600 dark:hover:text-rose-400 transition-colors disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Clear</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="px-5 py-2.5 border-b fs-divider fs-page-alt flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setFilterType(c.id)}
              className={`px-2.5 py-1 rounded-lg transition-colors border ${
                filterType === c.id
                  ? 'bg-sky-500/15 text-sky-700 dark:text-cyan-300 border-sky-500/40 font-semibold'
                  : 'border-transparent fs-text-muted hover:bg-slate-200/60 dark:hover:bg-slate-800/70'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search logs..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="fs-input pl-8 py-1.5 w-48"
          />
        </div>
      </div>

      {/* Log Stream */}
      <div className="p-4 space-y-2 max-h-80 overflow-y-auto">
        {filteredLogs.length === 0 ? (
          <div className="py-10 text-center text-xs font-mono fs-text-muted">
            No activity log entries match the current filter.
          </div>
        ) : (
          filteredLogs.map((log) => {
            const badge = getLogBadge(log.type);
            const Icon = badge.icon;
            const isExpanded = expandedLogId === log.id;

            return (
              <div
                key={log.id}
                className="rounded-xl fs-surface-2 p-3 text-xs font-mono transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold border inline-flex items-center gap-1 uppercase ${badge.bg}`}
                    >
                      <Icon className="w-3 h-3" />
                      {badge.label}
                    </span>
                    <span className="text-[11px] fs-text-muted">
                      {log.timestamp.split('T')[1].slice(0, 12)} UTC
                    </span>
                  </div>

                  {log.details && (
                    <button
                      onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                      className="text-[10px] fs-text-muted hover:text-sky-600 dark:hover:text-cyan-300 flex items-center gap-0.5"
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
                  <pre className="mt-2 p-2.5 rounded-lg bg-white dark:bg-slate-950 border fs-divider text-[10px] text-sky-700 dark:text-cyan-200 overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(log.details, null, 2)}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
