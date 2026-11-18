import React, { useState } from 'react';
import {
  Link2,
  ShieldCheck,
  ShieldAlert,
  ArrowRight,
  ExternalLink,
  Layers,
  Search,
  CheckCircle,
  AlertTriangle,
} from 'lucide-react';
import { FrameDetailModal } from './FrameDetailModal';

export function HashChainExplorer({ chainRecords, verificationReport }) {
  const [selectedFrame, setSelectedFrame] = useState(null);
  const [filterMode, setFilterMode] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  const violationMap = new Map();
  if (verificationReport && verificationReport.violations) {
    verificationReport.violations.forEach((v) => {
      violationMap.set(v.frame_id, v);
    });
  }

  const filteredRecords = chainRecords.filter((rec) => {
    const isViolated = violationMap.has(rec.frame_id);
    if (filterMode === 'VERIFIED' && isViolated) return false;
    if (filterMode === 'TAMPERED' && !isViolated) return false;

    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      return (
        String(rec.frame_id).includes(term) ||
        rec.chain_hash?.toLowerCase().includes(term) ||
        rec.frame_hash?.toLowerCase().includes(term) ||
        rec.dhash?.toLowerCase().includes(term)
      );
    }
    return true;
  });

  return (
    <div className="fs-card rounded-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Link2 className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
          <h2 className="text-xs font-semibold font-mono tracking-wider uppercase">
            FS1-LINK Hash Chain Explorer
          </h2>
          <span className="text-[11px] font-mono px-2 py-0.5 rounded-full fs-surface-2 text-sky-700 dark:text-cyan-300">
            {chainRecords.length} Blocks
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search frame # or hash..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="fs-input pl-8 py-1.5 w-48"
            />
          </div>

          <div className="inline-flex rounded-xl fs-surface-2 p-0.5 text-xs font-mono">
            {['ALL', 'VERIFIED', 'TAMPERED'].map((mode) => (
              <button
                key={mode}
                onClick={() => setFilterMode(mode)}
                className={`px-2.5 py-1 rounded-lg transition-colors ${
                  filterMode === mode
                    ? mode === 'TAMPERED'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 font-semibold'
                      : mode === 'VERIFIED'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold'
                      : 'bg-white dark:bg-cyan-500/20 text-sky-700 dark:text-cyan-300 font-semibold shadow-sm'
                    : 'fs-text-muted'
                }`}
              >
                {mode === 'ALL' ? 'All' : mode === 'VERIFIED' ? 'Verified' : 'Tampered'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Connected Chain Block Visualizer Track */}
      <div className="p-5 border-b fs-divider fs-page-alt overflow-x-auto">
        <div className="text-xs font-mono fs-text-muted mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Layers className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
            Connected Cryptographic Blocks (Click any block to inspect FS1-LINK payload)
          </span>
          <span className="text-[11px]">← Genesis (#1) ... Latest Head →</span>
        </div>

        {chainRecords.length === 0 ? (
          <div className="py-10 text-center text-xs font-mono fs-text-muted">
            No frames sealed yet. Start Live Monitor or upload a video to build the FS1-LINK hash chain.
          </div>
        ) : (
          <div className="flex items-center gap-2 py-2 min-w-max">
            {chainRecords.map((rec, index) => {
              const isViolated = violationMap.has(rec.frame_id);
              const prevRec = index > 0 ? chainRecords[index - 1] : null;
              const linkBroken = prevRec && rec.previous_hash !== prevRec.chain_hash;

              return (
                <React.Fragment key={`${rec.sequence_index}-${rec.frame_id}`}>
                  {index > 0 && (
                    <div className="flex items-center px-0.5">
                      <div
                        className={`h-0.5 w-6 transition-all ${
                          linkBroken ? 'bg-rose-500 animate-pulse' : 'bg-emerald-500/70'
                        }`}
                      />
                      <ArrowRight
                        className={`w-3.5 h-3.5 -ml-1 ${
                          linkBroken ? 'text-rose-500' : 'text-emerald-500'
                        }`}
                      />
                    </div>
                  )}

                  <button
                    onClick={() => setSelectedFrame(rec)}
                    className={`relative text-left p-3 rounded-2xl border transition-all duration-200 flex flex-col justify-between w-44 hover:-translate-y-0.5 ${
                      isViolated || linkBroken
                        ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-400 dark:border-rose-500/80 shadow-sm'
                        : 'fs-card hover:border-sky-500/60 dark:hover:border-cyan-400/60'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-bold font-mono">
                        #{String(rec.frame_id).padStart(4, '0')}
                      </span>
                      <div className="flex items-center gap-1">
                        {rec.checkpoint_id && (
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-600 dark:text-violet-300 font-bold">
                            CP{rec.checkpoint_id}
                          </span>
                        )}
                        {isViolated || linkBroken ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-rose-500 animate-pulse" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                        )}
                      </div>
                    </div>

                    <div className="space-y-1 font-mono text-[10px]">
                      <div className="truncate fs-text-muted">
                        P: {rec.previous_hash ? rec.previous_hash.slice(0, 10) : '0000000000'}...
                      </div>
                      <div
                        className={`truncate font-semibold ${
                          isViolated
                            ? 'text-rose-600 dark:text-rose-300'
                            : 'text-sky-700 dark:text-cyan-300'
                        }`}
                      >
                        C: {rec.chain_hash ? rec.chain_hash.slice(0, 10) : '—'}...
                      </div>
                      {rec.dhash && (
                        <div className="truncate text-teal-600 dark:text-teal-300">
                          dHash: {rec.dhash}
                        </div>
                      )}
                    </div>

                    <div className="mt-2 text-[9px] font-mono fs-text-subtle border-t fs-divider pt-1.5 flex items-center justify-between">
                      <span>{rec.timestamp ? rec.timestamp.split('T')[1].slice(0, 8) : ''}</span>
                      <span className="text-sky-600 dark:text-cyan-400 font-semibold">INSPECT ↗</span>
                    </div>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>

      {/* Sequential Records Table */}
      <div className="overflow-x-auto max-h-96 overflow-y-auto">
        <table className="w-full text-left border-collapse text-xs font-mono">
          <thead className="sticky top-0 z-10 fs-page-alt fs-text-muted uppercase text-[10px] border-b fs-divider">
            <tr>
              <th className="py-3 px-4">Frame</th>
              <th className="py-3 px-4">Timestamp (UTC)</th>
              <th className="py-3 px-4">SHA-256 Frame Hash</th>
              <th className="py-3 px-4">dHash</th>
              <th className="py-3 px-4">FS1-LINK Chain Hash</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y fs-divider">
            {filteredRecords.length === 0 ? (
              <tr>
                <td colSpan="7" className="py-10 text-center fs-text-muted">
                  No records match current filter criteria.
                </td>
              </tr>
            ) : (
              filteredRecords.map((rec) => {
                const isViolated = violationMap.has(rec.frame_id);
                return (
                  <tr
                    key={`${rec.sequence_index}-${rec.frame_id}`}
                    onClick={() => setSelectedFrame(rec)}
                    className={`cursor-pointer transition-colors ${
                      isViolated
                        ? 'bg-rose-50/70 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-2.5 px-4 font-bold">
                      #{String(rec.frame_id).padStart(5, '0')}
                    </td>
                    <td className="py-2.5 px-4 fs-text-muted whitespace-nowrap">
                      {rec.timestamp}
                    </td>
                    <td className="py-2.5 px-4 text-sky-700 dark:text-cyan-300 truncate max-w-[140px]">
                      {rec.frame_hash}
                    </td>
                    <td className="py-2.5 px-4 text-teal-700 dark:text-teal-300">
                      {rec.dhash || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-emerald-700 dark:text-emerald-300 truncate max-w-[140px]">
                      {rec.chain_hash}
                    </td>
                    <td className="py-2.5 px-4">
                      {isViolated ? (
                        <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35 font-semibold">
                          <AlertTriangle className="w-3 h-3" />
                          COMPROMISED
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 font-semibold">
                          <CheckCircle className="w-3 h-3" />
                          VERIFIED
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <span className="text-[11px] text-sky-600 dark:text-cyan-400 inline-flex items-center gap-1 font-semibold">
                        Inspect
                        <ExternalLink className="w-3 h-3" />
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {selectedFrame && (
        <FrameDetailModal
          frame={selectedFrame}
          onClose={() => setSelectedFrame(null)}
          isViolated={violationMap.has(selectedFrame.frame_id)}
          violation={violationMap.get(selectedFrame.frame_id)}
        />
      )}
    </div>
  );
}
