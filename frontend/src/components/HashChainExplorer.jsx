import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Layers,
  Link2,
  Search,
} from 'lucide-react';
import { FrameDetailModal } from './FrameDetailModal';
import {
  CryptographicEvidenceInspector,
  normalizeCryptoStatus,
} from './ui/CryptographicEvidenceInspector';
import { DashboardPanel, EmptyState, StatusIndicator } from './ui/DashboardPrimitives';

const PAGE_SIZE = 30;

export function HashChainExplorer({
  chainRecords = [],
  verificationReport = null,
  checkpoints = [],
  incidents = [],
  sources = [],
  backendStatus = 'connected',
  onOpenExplorer = null,
}) {
  const [selectedRecordId, setSelectedRecordId] = useState(null);
  const [modalFrame, setModalFrame] = useState(null);
  const [filterMode, setFilterMode] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [jumpInput, setJumpInput] = useState('');
  const [page, setPage] = useState(1);

  const violationMap = useMemo(() => {
    const m = new Map();
    if (verificationReport?.violations) {
      verificationReport.violations.forEach((v) => {
        if (v?.frame_id != null && !m.has(Number(v.frame_id))) {
          m.set(Number(v.frame_id), v);
        }
      });
    }
    return m;
  }, [verificationReport]);

  const incidentMap = useMemo(() => {
    const m = new Map();
    (incidents || []).forEach((inc) => {
      if (inc?.frame_id != null && !m.has(Number(inc.frame_id))) {
        m.set(Number(inc.frame_id), inc);
      }
    });
    return m;
  }, [incidents]);

  const checkpointByFrame = useMemo(() => {
    const m = new Map();
    (checkpoints || []).forEach((cp) => {
      if (cp?.end_frame_id != null) m.set(Number(cp.end_frame_id), cp);
    });
    return m;
  }, [checkpoints]);

  const availableSources = useMemo(() => {
    const map = new Map();
    (sources || []).forEach((s) => {
      const id = s.source_id || s.device_id;
      if (id) map.set(id, s.device_name ? `${s.device_name} (${id})` : id);
    });
    (chainRecords || []).forEach((r) => {
      const id = r.source_id || r.device_id;
      if (id && !map.has(id)) map.set(id, id);
    });
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [sources, chainRecords]);

  const filteredRecords = useMemo(() => {
    return (chainRecords || []).filter((rec) => {
      const fid = Number(rec.frame_id);
      const viol = violationMap.get(fid) || null;
      const status = normalizeCryptoStatus({
        backendStatus,
        verificationReport,
        record: rec,
        violation: viol,
      }).status;

      if (filterMode === 'VERIFIED' && status !== 'VERIFIED') return false;
      if (filterMode === 'FAILED' && status !== 'FAILED') return false;
      if (filterMode === 'PENDING' && status !== 'PENDING') return false;

      if (sourceFilter !== 'ALL') {
        const recSrc = rec.source_id || rec.device_id || 'dev_laptop_webcam';
        if (recSrc !== sourceFilter) return false;
      }

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const hit =
          String(fid).includes(q) ||
          String(rec.sequence_index ?? '').includes(q) ||
          rec.chain_hash?.toLowerCase().includes(q) ||
          rec.previous_hash?.toLowerCase().includes(q) ||
          rec.frame_hash?.toLowerCase().includes(q) ||
          rec.dhash?.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [
    chainRecords,
    violationMap,
    backendStatus,
    verificationReport,
    filterMode,
    sourceFilter,
    searchTerm,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filteredRecords.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const selectedIndex =
    selectedRecordId != null
      ? filteredRecords.findIndex((r) => Number(r.frame_id) === Number(selectedRecordId))
      : -1;
  const selectedRecord = selectedIndex !== -1 ? filteredRecords[selectedIndex] : null;

  const handleJump = (e) => {
    e.preventDefault();
    const fid = Number(jumpInput.trim());
    if (!fid || Number.isNaN(fid)) return;
    const idx = filteredRecords.findIndex((r) => Number(r.frame_id) === fid);
    if (idx !== -1) {
      setPage(Math.floor(idx / PAGE_SIZE) + 1);
      setSelectedRecordId(fid);
    }
  };

  return (
    <div className="space-y-5">
      <DashboardPanel
        title="FS1-LINK Sequential Hash Chain Ledger"
        subtitle={`Showing ${pageItems.length} of ${filteredRecords.length} matching records (${chainRecords.length} total sealed)`}
        icon={Link2}
        padding="none"
        status={
          chainRecords.length === 0
            ? { label: 'PENDING', tone: 'neutral' }
            : verificationReport
            ? verificationReport.is_valid
              ? { label: 'VERIFIED', tone: 'green' }
              : { label: 'FAILED', tone: 'red', pulse: true }
            : { label: 'PENDING VERIFY', tone: 'amber' }
        }
      >
        {/* Filter & Traversal Bar */}
        <div
          className="px-4 py-3 border-b fs-divider grid grid-cols-1 md:grid-cols-12 gap-2.5 font-mono text-xs"
          style={{ backgroundColor: 'var(--fs-surface-2)' }}
        >
          <div className="relative md:col-span-4">
            <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Search hash, dHash, seq, or frame #..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setPage(1);
              }}
              className="fs-input pl-8 w-full"
            />
          </div>

          <div className="md:col-span-3">
            <select
              aria-label="Filter ledger by source"
              value={sourceFilter}
              onChange={(e) => {
                setSourceFilter(e.target.value);
                setPage(1);
              }}
              className="fs-input w-full"
            >
              <option value="ALL">All Sources ({availableSources.length})</option>
              {availableSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 flex flex-wrap items-center gap-1">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'VERIFIED', label: 'VERIFIED' },
              { id: 'FAILED', label: 'FAILED' },
              { id: 'PENDING', label: 'PENDING' },
            ].map((mode) => {
              const active = filterMode === mode.id;
              return (
                <button
                  type="button"
                  key={mode.id}
                  onClick={() => {
                    setFilterMode(mode.id);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border text-[10px] font-bold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--fs-accent-soft)' : 'var(--fs-surface)',
                    borderColor: active ? 'var(--fs-cyan)' : 'var(--fs-border)',
                    color: active ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                  }}
                >
                  {mode.label}
                </button>
              );
            })}
          </div>

          <form onSubmit={handleJump} className="md:col-span-2 flex gap-1.5">
            <input
              type="number"
              min="1"
              placeholder="Jump #"
              aria-label="Jump ledger to Frame ID"
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              className="fs-input w-full"
            />
            <button
              type="submit"
              className="px-2.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] font-semibold shrink-0"
            >
              Go
            </button>
          </form>
        </div>

        {/* Windowed Chain Block Trail */}
        <div className="p-4 sm:p-5 border-b fs-divider fs-page-alt overflow-x-auto">
          <div className="text-xs font-mono fs-text-muted mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--fs-text)' }}>
              <Layers className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
              <span>Connected Cryptographic Blocks (Page {safePage} / {totalPages})</span>
            </span>
            <span className="text-[11px]">Click any block to load Cryptographic Evidence Inspector</span>
          </div>

          {pageItems.length === 0 ? (
            <EmptyState
              compact
              icon={Link2}
              title={chainRecords.length === 0 ? 'No Sealed Chain Records Yet' : 'No Matching Chain Blocks'}
              description={
                chainRecords.length === 0
                  ? 'Start Live Monitor or create a video baseline to seal FS1-LINK chain records.'
                  : 'Adjust filter status, source, or search term above.'
              }
            />
          ) : (
            <div className="flex items-center gap-2 py-2 min-w-max">
              {pageItems.map((rec, index) => {
                const fid = Number(rec.frame_id);
                const hasFailure = Boolean(verificationReport && verificationReport.is_valid === false);
                const viol = violationMap.get(fid) || null;
                const statusMeta = normalizeCryptoStatus({
                  backendStatus,
                  verificationReport,
                  record: rec,
                  violation: viol,
                });
                const prevRec = index > 0 ? pageItems[index - 1] : null;
                const linkBroken = Boolean(hasFailure && prevRec && rec.previous_hash !== prevRec.chain_hash);
                const isSelected = Number(selectedRecordId) === fid;
                const isGenesis = Number(rec.sequence_index) === 0;

                return (
                  <React.Fragment key={`${rec.sequence_index}-${fid}`}>
                    {index > 0 && (
                      <div className="flex items-center px-0.5">
                        <div
                          className="h-0.5 w-6"
                          style={{
                            backgroundColor: linkBroken
                              ? 'var(--fs-red)'
                              : statusMeta.status === 'PENDING'
                              ? 'var(--fs-amber)'
                              : 'var(--fs-cyan)',
                          }}
                        />
                        <ArrowRight
                          className="w-3.5 h-3.5 -ml-1"
                          style={{
                            color: linkBroken
                              ? 'var(--fs-red)'
                              : statusMeta.status === 'PENDING'
                              ? 'var(--fs-amber)'
                              : 'var(--fs-cyan)',
                          }}
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedRecordId(fid)}
                      className="text-left p-3 rounded-2xl border transition-colors flex flex-col justify-between w-48 shrink-0"
                      style={{
                        backgroundColor: isSelected
                          ? 'var(--fs-accent-soft)'
                          : statusMeta.status === 'FAILED' || linkBroken
                          ? 'var(--fs-error-bg)'
                          : 'var(--fs-surface)',
                        borderColor: isSelected
                          ? 'var(--fs-cyan)'
                          : statusMeta.status === 'FAILED' || linkBroken
                          ? 'var(--fs-error-border)'
                          : 'var(--fs-border)',
                        boxShadow: isSelected ? 'var(--fs-glow-cyan)' : 'var(--fs-shadow-card)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1.5">
                        <span className="text-xs font-bold font-mono">
                          #{String(fid).padStart(4, '0')}
                        </span>
                        <div className="flex items-center gap-1">
                          {isGenesis && (
                            <span
                              className="text-[9px] font-mono px-1.5 py-0.5 rounded font-bold"
                              style={{ backgroundColor: 'var(--fs-info-bg)', color: 'var(--fs-blue)' }}
                            >
                              GEN
                            </span>
                          )}
                          {rec.checkpoint_id && (
                            <span
                              className="text-[9px] font-mono px-1.5 py-0.5 rounded font-bold"
                              style={{ backgroundColor: 'var(--fs-accent-soft)', color: 'var(--fs-cyan)' }}
                            >
                              CP{rec.checkpoint_id}
                            </span>
                          )}
                          <StatusIndicator label={statusMeta.status} tone={statusMeta.tone} size="xs" />
                        </div>
                      </div>

                      <div className="space-y-1 font-mono text-[10px]">
                        <div className="truncate fs-text-muted">
                          Prev: {(rec.previous_hash || '').slice(0, 12)}...
                        </div>
                        <div
                          className="truncate font-semibold"
                          style={{
                            color: statusMeta.status === 'FAILED' ? 'var(--fs-red)' : 'var(--fs-cyan)',
                          }}
                        >
                          Chain: {(rec.chain_hash || '').slice(0, 12)}...
                        </div>
                      </div>

                      <div className="mt-2 text-[9px] font-mono fs-text-subtle border-t fs-divider pt-1.5 flex items-center justify-between">
                        <span>Seq {rec.sequence_index}</span>
                        <span style={{ color: 'var(--fs-cyan)' }} className="font-semibold">
                          Inspect ↗
                        </span>
                      </div>
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>

        {/* Sequential Ledger Table (Current Page) */}
        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs font-mono">
            <thead
              className="sticky top-0 z-10 fs-text-muted uppercase text-[10px] border-b fs-divider"
              style={{ backgroundColor: 'var(--fs-surface-2)' }}
            >
              <tr>
                <th className="py-3 px-4">Frame / Seq</th>
                <th className="py-3 px-4">Source</th>
                <th className="py-3 px-4">Timestamp (UTC)</th>
                <th className="py-3 px-4">SHA-256 Frame Hash</th>
                <th className="py-3 px-4">FS1-LINK Chain Hash</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y fs-divider">
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-10 text-center fs-text-muted">
                    No records match current filter criteria.
                  </td>
                </tr>
              ) : (
                pageItems.map((rec) => {
                  const fid = Number(rec.frame_id);
                  const viol = violationMap.get(fid) || null;
                  const statusMeta = normalizeCryptoStatus({
                    backendStatus,
                    verificationReport,
                    record: rec,
                    violation: viol,
                  });
                  const isSelected = Number(selectedRecordId) === fid;

                  return (
                    <tr
                      key={`${rec.sequence_index}-${fid}`}
                      onClick={() => setSelectedRecordId(fid)}
                      className="cursor-pointer transition-colors hover:bg-[var(--fs-surface-2)]"
                      style={
                        isSelected
                          ? { backgroundColor: 'var(--fs-accent-soft)' }
                          : statusMeta.status === 'FAILED'
                          ? { backgroundColor: 'var(--fs-error-bg)' }
                          : undefined
                      }
                    >
                      <td className="py-2.5 px-4 font-bold whitespace-nowrap">
                        #{String(fid).padStart(5, '0')}{' '}
                        <span className="text-[10px] fs-text-subtle font-normal">S{rec.sequence_index}</span>
                      </td>
                      <td className="py-2.5 px-4 fs-text-muted whitespace-nowrap">
                        {rec.source_id || rec.device_id || 'host'}
                      </td>
                      <td className="py-2.5 px-4 fs-text-muted whitespace-nowrap">
                        {rec.timestamp?.replace('T', ' ').replace('Z', '') || '--'}
                      </td>
                      <td className="py-2.5 px-4 truncate max-w-[150px]" style={{ color: 'var(--fs-cyan)' }}>
                        {rec.frame_hash}
                      </td>
                      <td className="py-2.5 px-4 truncate max-w-[150px]" style={{ color: 'var(--fs-green)' }}>
                        {rec.chain_hash}
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusIndicator
                          label={statusMeta.status}
                          tone={statusMeta.tone}
                          pulse={statusMeta.pulse}
                          size="xs"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setModalFrame(rec);
                          }}
                          className="text-[11px] inline-flex items-center gap-1 font-semibold hover:underline"
                          style={{ color: 'var(--fs-cyan)' }}
                        >
                          <span>Byte Modal</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div
            className="px-4 py-3 border-t fs-divider flex flex-wrap items-center justify-between gap-2 font-mono text-xs"
            style={{ backgroundColor: 'var(--fs-surface-2)' }}
          >
            <span className="fs-text-muted">
              Showing {(safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, filteredRecords.length)} of {filteredRecords.length} records
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 rounded-lg fs-card disabled:opacity-40 inline-flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span className="font-bold">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 rounded-lg fs-card disabled:opacity-40 inline-flex items-center gap-1"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </DashboardPanel>

      {/* Inline Shared Inspector for Selected Ledger Record */}
      {selectedRecord && (
        <div className="space-y-2">
          <div className="flex items-center justify-between font-mono text-xs px-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedIndex <= 0}
                onClick={() => setSelectedRecordId(filteredRecords[selectedIndex - 1].frame_id)}
                className="px-2.5 py-1 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Prev Record</span>
              </button>
              <button
                type="button"
                disabled={selectedIndex >= filteredRecords.length - 1}
                onClick={() => setSelectedRecordId(filteredRecords[selectedIndex + 1].frame_id)}
                className="px-2.5 py-1 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <span>Next Record</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <CryptographicEvidenceInspector
            mode="record"
            record={selectedRecord}
            checkpoint={
              checkpointByFrame.get(Number(selectedRecord.frame_id)) ||
              (selectedRecord.checkpoint_id
                ? checkpoints.find((c) => c.checkpoint_number === selectedRecord.checkpoint_id) || null
                : null)
            }
            incident={incidentMap.get(Number(selectedRecord.frame_id)) || null}
            violation={violationMap.get(Number(selectedRecord.frame_id)) || null}
            verificationReport={verificationReport}
            backendStatus={backendStatus}
            onInspectFrame={onOpenExplorer || null}
            onOpenByteModal={(rec) => setModalFrame(rec)}
            onClose={() => setSelectedRecordId(null)}
          />
        </div>
      )}

      {modalFrame && (
        <FrameDetailModal
          frame={modalFrame}
          onClose={() => setModalFrame(null)}
          isViolated={violationMap.has(Number(modalFrame.frame_id))}
          violation={violationMap.get(Number(modalFrame.frame_id))}
        />
      )}
    </div>
  );
}
export default HashChainExplorer;
