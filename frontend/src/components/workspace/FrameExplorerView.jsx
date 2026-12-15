import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns,
  Crop,
  Download,
  Film,
  Hash,
  Images,
  KeyRound,
  Link2,
  Maximize2,
  Minimize2,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as api from '../../services/api';
import {
  DashboardPanel,
  EmptyState,
  ForensicHashField,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

const PAGE_SIZE = 24;

function matchesFrameRange(frameId, rangeText) {
  const raw = String(rangeText || '').trim();
  if (!raw) return true;
  const fid = Number(frameId);
  if (raw.includes('-')) {
    const [aStr, bStr] = raw.split('-', 2);
    const min = aStr.trim() === '' ? -Infinity : Number(aStr.trim());
    const max = bStr.trim() === '' ? Infinity : Number(bStr.trim());
    if (Number.isNaN(min) || Number.isNaN(max)) return false;
    return fid >= Math.min(min, max) && fid <= Math.max(min, max);
  }
  const exact = Number(raw);
  if (Number.isNaN(exact)) return false;
  return fid === exact;
}

export function FrameExplorerView({
  chainRecords = [],
  verificationReport = null,
  checkpoints = [],
  incidents = [],
  sources = [],
  initialFrameId = null,
  onClearInitialFrame,
  onNavigate = null,
  onOpenReplay = null,
  readOnly = false,
}) {
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [frameRangeFilter, setFrameRangeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);

  // Single-frame detail modal state
  const [selectedId, setSelectedId] = useState(null);
  const [compareData, setCompareData] = useState(null);
  const [loadingCompare, setLoadingCompare] = useState(false);
  const [modalError, setModalError] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [isModalFullscreen, setIsModalFullscreen] = useState(false);

  // Two-frame side-by-side comparison state
  const [pairCompareActive, setPairCompareActive] = useState(false);
  const [pairSlotA, setPairSlotA] = useState(null);
  const [pairSlotB, setPairSlotB] = useState(null);
  const [pairViewMode, setPairViewMode] = useState('received'); // 'received' | 'original'
  const [pairModalOpen, setPairModalOpen] = useState(false);

  // Non-destructive derived crop state
  const [cropMode, setCropMode] = useState(false);
  const [cropBox, setCropBox] = useState({ x: 0.2, y: 0.2, width: 0.45, height: 0.45 });
  const [dragStart, setDragStart] = useState(null);
  const [savingCrop, setSavingCrop] = useState(false);
  const [cropResult, setCropResult] = useState(null);

  const imgContainerRef = useRef(null);
  const modalStageRef = useRef(null);

  // Maps derived strictly from authoritative backend structures
  const violationMap = useMemo(() => {
    const m = new Map();
    (verificationReport?.violations || []).forEach((v) => {
      if (v.frame_id != null) m.set(Number(v.frame_id), v);
    });
    return m;
  }, [verificationReport]);

  const incidentMap = useMemo(() => {
    const m = new Map();
    (incidents || []).forEach((inc) => {
      if (inc.frame_id != null) m.set(Number(inc.frame_id), inc);
    });
    return m;
  }, [incidents]);

  const checkpointEndMap = useMemo(() => {
    const m = new Map();
    (checkpoints || []).forEach((cp) => {
      if (cp.end_frame_id != null) m.set(Number(cp.end_frame_id), cp);
    });
    return m;
  }, [checkpoints]);

  const recordById = useMemo(() => {
    const m = new Map();
    (chainRecords || []).forEach((r) => m.set(Number(r.frame_id), r));
    return m;
  }, [chainRecords]);

  // Available source filter options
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

  // Filtered records
  const filtered = useMemo(() => {
    return (chainRecords || []).filter((rec) => {
      const fid = Number(rec.frame_id);
      const isTampered = violationMap.has(fid) || Boolean(rec.is_compromised) || rec.verification_state === 'tampered';
      const hasIncident = incidentMap.has(fid) || violationMap.has(fid);
      const isCpEnd = checkpointEndMap.has(fid) || Boolean(rec.checkpoint_id);

      if (statusFilter === 'VERIFIED' && isTampered) return false;
      if (statusFilter === 'TAMPERED' && !isTampered) return false;
      if (statusFilter === 'INCIDENT' && !hasIncident) return false;
      if (statusFilter === 'CHECKPOINTED' && !isCpEnd) return false;

      if (sourceFilter !== 'ALL') {
        const recSource = rec.source_id || rec.device_id || 'dev_laptop_webcam';
        if (recSource !== sourceFilter) return false;
      }

      if (frameRangeFilter.trim() && !matchesFrameRange(fid, frameRangeFilter)) {
        return false;
      }

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hit =
          String(fid).includes(q) ||
          rec.frame_hash?.toLowerCase().includes(q) ||
          rec.chain_hash?.toLowerCase().includes(q) ||
          rec.timestamp?.toLowerCase().includes(q) ||
          rec.source_id?.toLowerCase().includes(q) ||
          rec.session_id?.toLowerCase().includes(q);
        if (!hit) return false;
      }

      return true;
    });
  }, [
    chainRecords,
    checkpointEndMap,
    frameRangeFilter,
    incidentMap,
    search,
    sourceFilter,
    statusFilter,
    violationMap,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, sourceFilter, frameRangeFilter]);

  // Fullscreenchange listener & Escape key close
  useEffect(() => {
    const onFsChange = () => {
      setIsModalFullscreen(document.fullscreenElement === modalStageRef.current);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (pairModalOpen) setPairModalOpen(false);
        else if (selectedId !== null && !document.fullscreenElement) setSelectedId(null);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pairModalOpen, selectedId]);

  const openForensics = useCallback(async (frameId) => {
    setSelectedId(frameId);
    setLoadingCompare(true);
    setModalError(null);
    setCropMode(false);
    setCropResult(null);
    setZoom(1);
    try {
      const data = await api.compareFrame(frameId);
      setCompareData(data);
    } catch (err) {
      setModalError(err.message || `Unable to load frame #${frameId} evidence comparison.`);
      setCompareData(null);
    } finally {
      setLoadingCompare(false);
    }
  }, []);

  useEffect(() => {
    if (initialFrameId !== null && initialFrameId !== undefined) {
      openForensics(initialFrameId);
      onClearInitialFrame?.();
    }
  }, [initialFrameId, onClearInitialFrame, openForensics]);

  const handleCardSelect = (rec) => {
    const fid = Number(rec.frame_id);
    if (!pairCompareActive) {
      openForensics(fid);
      return;
    }
    if (pairSlotA === fid) {
      setPairSlotA(null);
      return;
    }
    if (pairSlotB === fid) {
      setPairSlotB(null);
      return;
    }
    if (pairSlotA === null) {
      setPairSlotA(fid);
    } else if (pairSlotB === null) {
      setPairSlotB(fid);
      setPairModalOpen(true);
    } else {
      setPairSlotB(fid);
      setPairModalOpen(true);
    }
  };

  const toggleModalFullscreen = async () => {
    try {
      if (document.fullscreenElement === modalStageRef.current) {
        await document.exitFullscreen?.();
      } else if (modalStageRef.current) {
        await modalStageRef.current.requestFullscreen?.();
      }
    } catch {
      // Fullscreen denied
    }
  };

  const handleMouseDown = (e) => {
    if (!cropMode || !imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDragStart({ x, y });
    setCropBox({ x, y, width: 0.01, height: 0.01 });
  };

  const handleMouseMove = (e) => {
    if (!dragStart || !imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const curX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const curY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setCropBox({
      x: Math.min(dragStart.x, curX),
      y: Math.min(dragStart.y, curY),
      width: Math.max(0.02, Math.abs(curX - dragStart.x)),
      height: Math.max(0.02, Math.abs(curY - dragStart.y)),
    });
  };

  const handleMouseUp = () => setDragStart(null);

  const handleSaveCrop = async () => {
    if (!selectedId) return;
    setSavingCrop(true);
    try {
      const saved = await api.createFrameCrop(selectedId, {
        ...cropBox,
        normalized: true,
      });
      setCropResult(saved);
      const updated = await api.compareFrame(selectedId);
      setCompareData(updated);
      setCropMode(false);
    } catch (err) {
      setModalError(err.message || 'Failed to save non-destructive crop copy.');
    } finally {
      setSavingCrop(false);
    }
  };

  const activeViolation = selectedId !== null ? violationMap.get(Number(selectedId)) : null;
  const activeIncident = selectedId !== null ? incidentMap.get(Number(selectedId)) : null;
  const selectedRecord = selectedId !== null ? recordById.get(Number(selectedId)) : null;

  const selectedFilteredIdx =
    selectedId !== null ? filtered.findIndex((r) => Number(r.frame_id) === Number(selectedId)) : -1;

  const recA = pairSlotA !== null ? recordById.get(pairSlotA) : null;
  const recB = pairSlotB !== null ? recordById.get(pairSlotB) : null;

  const countsSummary = useMemo(() => {
    let tampered = 0;
    let checkpointed = 0;
    let incCount = 0;
    for (const r of chainRecords) {
      const fid = Number(r.frame_id);
      if (violationMap.has(fid) || r.is_compromised) tampered += 1;
      if (checkpointEndMap.has(fid)) checkpointed += 1;
      if (incidentMap.has(fid) || violationMap.has(fid)) incCount += 1;
    }
    return { tampered, checkpointed, incCount };
  }, [chainRecords, checkpointEndMap, incidentMap, violationMap]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <SectionHeader
        eyebrow="EVIDENCE INVESTIGATION · FRAME EXPLORER"
        icon={Images}
        title="Forensic Evidence Gallery & Frame Comparator"
        description="Filter sealed evidence frames by source, frame range, checkpoint signatures, or incidents. Gallery cards display lightweight JPEG thumbnails — full original vault bytes load strictly inside the inspector."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPairCompareActive((v) => !v);
                if (pairCompareActive) {
                  setPairSlotA(null);
                  setPairSlotB(null);
                  setPairModalOpen(false);
                }
              }}
              className="px-3.5 py-2 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-1.5 border transition-colors fs-touch-target"
              style={{
                backgroundColor: pairCompareActive ? 'var(--fs-accent-soft)' : 'var(--fs-surface-2)',
                borderColor: pairCompareActive ? 'var(--fs-cyan)' : 'var(--fs-border)',
                color: pairCompareActive ? 'var(--fs-cyan)' : 'var(--fs-text)',
              }}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>{pairCompareActive ? 'Exit 2-Frame Compare' : 'Compare Two Frames'}</span>
            </button>

            {pairCompareActive && pairSlotA !== null && pairSlotB !== null && (
              <button
                type="button"
                onClick={() => setPairModalOpen(true)}
                className="px-4 py-2 rounded-xl font-mono font-bold text-xs text-white dark:text-[#0B0D12] inline-flex items-center gap-1.5 fs-touch-target"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                <Columns className="w-3.5 h-3.5" />
                <span>
                  Open Compare (#{pairSlotA} vs #{pairSlotB})
                </span>
              </button>
            )}

            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('replay')}
                className="px-3.5 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 fs-touch-target"
              >
                <Film className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                <span>Forensic Replay</span>
              </button>
            )}
          </div>
        }
      />

      {/* Compare Two Frames Selection Helper Banner */}
      {pairCompareActive && (
        <div className="fs-alert-info p-3.5 text-xs font-mono flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold">Two-Frame Comparison Active:</span>
            <span>
              Slot A:{' '}
              <strong style={{ color: 'var(--fs-cyan)' }}>
                {pairSlotA !== null ? `#${pairSlotA}` : 'Click a frame card'}
              </strong>
            </span>
            <span>
              Slot B:{' '}
              <strong style={{ color: 'var(--fs-blue)' }}>
                {pairSlotB !== null ? `#${pairSlotB}` : 'Click a second frame card'}
              </strong>
            </span>
          </div>
          {(pairSlotA !== null || pairSlotB !== null) && (
            <button
              type="button"
              onClick={() => {
                setPairSlotA(null);
                setPairSlotB(null);
              }}
              className="px-2.5 py-1 rounded-lg fs-surface-2 text-[11px] font-semibold"
            >
              Clear Selection
            </button>
          )}
        </div>
      )}

      {/* Search & Multi-Faceted Forensic Filter Bar */}
      <DashboardPanel compact>
        <div className="space-y-3 font-mono text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
            <div className="relative lg:col-span-5">
              <Search className="w-4 h-4 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Search frames by hash, timestamp, source, or ID"
                placeholder="Search SHA-256, chain hash, timestamp, session, or frame #..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-3 fs-input"
              />
            </div>

            <div className="lg:col-span-4">
              <select
                aria-label="Filter by source"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                className="w-full fs-input"
              >
                <option value="ALL">All Camera / Evidence Sources ({availableSources.length})</option>
                {availableSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-3 flex gap-1.5">
              <input
                type="text"
                aria-label="Filter by frame number or range"
                placeholder="Frame # or range (e.g. 1-20)"
                value={frameRangeFilter}
                onChange={(e) => setFrameRangeFilter(e.target.value)}
                className="w-full fs-input"
              />
              {(search || sourceFilter !== 'ALL' || frameRangeFilter || statusFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setSourceFilter('ALL');
                    setFrameRangeFilter('');
                    setStatusFilter('ALL');
                  }}
                  className="px-2.5 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-text)] shrink-0"
                  title="Reset all filters"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t fs-divider">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'ALL', label: `All (${chainRecords.length})` },
                { id: 'VERIFIED', label: 'Verified' },
                { id: 'TAMPERED', label: `Tampered (${countsSummary.tampered})` },
                { id: 'CHECKPOINTED', label: `Checkpoint Signed (${countsSummary.checkpointed})` },
                { id: 'INCIDENT', label: `Incident Flagged (${countsSummary.incCount})` },
              ].map((st) => {
                const active = statusFilter === st.id;
                const activeColor =
                  st.id === 'TAMPERED' || st.id === 'INCIDENT'
                    ? 'var(--fs-red)'
                    : st.id === 'VERIFIED'
                    ? 'var(--fs-green)'
                    : st.id === 'CHECKPOINTED'
                    ? 'var(--fs-blue)'
                    : 'var(--fs-cyan)';
                return (
                  <button
                    type="button"
                    key={st.id}
                    onClick={() => setStatusFilter(st.id)}
                    className="px-3 py-1.5 rounded-xl border text-[11px] font-semibold transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--fs-surface)' : 'var(--fs-surface-2)',
                      borderColor: active ? activeColor : 'var(--fs-border)',
                      color: active ? activeColor : 'var(--fs-text-muted)',
                    }}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>

            <div className="text-[11px] fs-text-subtle">
              Matching frames: <strong style={{ color: 'var(--fs-text)' }}>{filtered.length}</strong>
            </div>
          </div>
        </div>
      </DashboardPanel>

      {/* Gallery Grid */}
      {pageItems.length === 0 ? (
        <EmptyState
          icon={Images}
          title={chainRecords.length === 0 ? 'No Sealed Frames in Evidence Vault' : 'No Matching Frames Found'}
          description={
            chainRecords.length === 0
              ? 'Capture live frames in Live Monitor or seal a baseline in Video Analysis to populate Frame Explorer.'
              : 'Adjust your search query, source filter, or frame number range.'
          }
          action={
            chainRecords.length === 0 && onNavigate ? (
              <button
                type="button"
                onClick={() => onNavigate('upload')}
                className="px-4 py-2 rounded-xl font-mono font-bold text-xs text-white dark:text-[#0B0D12]"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                Open Video Analysis
              </button>
            ) : null
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4">
            {pageItems.map((rec) => {
              const fid = Number(rec.frame_id);
              const isComp = violationMap.has(fid) || Boolean(rec.is_compromised);
              const inc = incidentMap.get(fid);
              const cpEnd = checkpointEndMap.get(fid);
              const isSelectedA = pairSlotA === fid;
              const isSelectedB = pairSlotB === fid;

              const shortTs = rec.timestamp
                ? rec.timestamp.replace('T', ' ').replace('Z', '').slice(11, 19)
                : '—';

              return (
                <button
                  type="button"
                  key={`${rec.sequence_index}-${fid}`}
                  onClick={() => handleCardSelect(rec)}
                  className="text-left rounded-2xl overflow-hidden border transition-colors hover:border-[var(--fs-card-hover-border)] min-w-0 flex flex-col"
                  style={{
                    backgroundColor: isComp ? 'var(--fs-error-bg)' : 'var(--fs-surface)',
                    borderColor: isSelectedA
                      ? 'var(--fs-cyan)'
                      : isSelectedB
                      ? 'var(--fs-blue)'
                      : isComp
                      ? 'var(--fs-error-border)'
                      : 'var(--fs-border)',
                    boxShadow: isSelectedA || isSelectedB ? 'var(--fs-glow-cyan)' : 'var(--fs-shadow-card)',
                  }}
                >
                  <div className="aspect-video bg-black relative overflow-hidden w-full">
                    <img
                      src={api.getFrameThumbnailUrl(fid, 'received')}
                      alt={`Thumbnail preview frame #${fid}`}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />

                    {/* Explicit Thumbnail Label (never claims thumbnail = original bytes) */}
                    <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[8px] font-mono text-white/80 tracking-wider">
                      THUMBNAIL
                    </span>

                    {/* Pair compare slot indicator */}
                    {(isSelectedA || isSelectedB) && (
                      <span
                        className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold text-white dark:text-[#0B0D12]"
                        style={{ backgroundColor: isSelectedA ? 'var(--fs-cyan)' : 'var(--fs-blue)' }}
                      >
                        {isSelectedA ? 'COMPARE A' : 'COMPARE B'}
                      </span>
                    )}

                    {/* Top-right markers: Checkpoint / Incident / State */}
                    <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
                      {cpEnd && (
                        <span
                          className="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold text-white"
                          style={{ backgroundColor: 'var(--fs-blue)' }}
                          title={`Ed25519 Checkpoint #${cpEnd.checkpoint_number} seal boundary`}
                        >
                          CP#{cpEnd.checkpoint_number}
                        </span>
                      )}
                      {inc && (
                        <span
                          className="p-1 rounded-full text-white"
                          style={{ backgroundColor: 'var(--fs-amber)' }}
                          title={`Incident: ${inc.incident_type}`}
                        >
                          <AlertTriangle className="w-2.5 h-2.5" />
                        </span>
                      )}
                      <span
                        className="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold text-white"
                        style={{ backgroundColor: isComp ? 'var(--fs-red)' : 'var(--fs-green)' }}
                      >
                        {isComp ? 'TAMPERED' : 'VERIFIED'}
                      </span>
                    </div>
                  </div>

                  <div className="p-3 font-mono space-y-1 flex-1 w-full">
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span>Frame #{fid}</span>
                      <span className="text-[10px] fs-text-subtle">{shortTs}</span>
                    </div>
                    <div className="text-[10px] fs-text-muted truncate">
                      {rec.source_id || rec.device_id || 'src_laptop_webcam'}
                      {rec.checkpoint_id ? ` · CP#${rec.checkpoint_id}` : ''}
                    </div>
                    <div className="text-[10px] fs-text-subtle truncate" title={rec.frame_hash}>
                      SHA {rec.frame_hash?.slice(0, 14)}...
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div
              className="rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 font-mono text-xs"
              style={{ backgroundColor: 'var(--fs-surface)', borderColor: 'var(--fs-border)' }}
            >
              <span className="fs-text-muted">
                Showing {(safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length} frames
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  className="px-3 py-1.5 rounded-xl fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <span className="font-bold">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  className="px-3 py-1.5 rounded-xl fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modal 1: Two-Frame Side-by-Side Comparison */}
      {pairModalOpen && recA && recB && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          onClick={() => setPairModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-6xl max-h-[92vh] overflow-y-auto rounded-2xl border"
            style={{
              backgroundColor: 'var(--fs-surface)',
              borderColor: 'var(--fs-border-strong)',
              boxShadow: 'var(--fs-shadow-elevated)',
              color: 'var(--fs-text)',
            }}
          >
            <div
              className="sticky top-0 z-10 px-5 py-4 border-b fs-divider flex flex-wrap items-center justify-between gap-2"
              style={{ backgroundColor: 'var(--fs-surface-2)' }}
            >
              <div className="flex items-center gap-2.5 font-mono text-xs">
                <ArrowLeftRight className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                <span className="font-display font-bold text-sm">
                  Dual-Frame Evidence Comparison (#{recA.frame_id} vs #{recB.frame_id})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                <button
                  type="button"
                  onClick={() => setPairViewMode((v) => (v === 'received' ? 'original' : 'received'))}
                  className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-semibold"
                >
                  Showing: {pairViewMode === 'original' ? 'Original Vault Bytes' : 'Active Channel Bytes'}
                </button>
                <button
                  type="button"
                  onClick={() => setPairModalOpen(false)}
                  className="p-1.5 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-text)]"
                  aria-label="Close comparison"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { rec: recA, slot: 'FRAME A', color: 'var(--fs-cyan)' },
                  { rec: recB, slot: 'FRAME B', color: 'var(--fs-blue)' },
                ].map(({ rec, slot, color }) => (
                  <div
                    key={`${slot}-${rec.frame_id}`}
                    className="p-3.5 rounded-2xl border space-y-3"
                    style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
                  >
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="font-bold" style={{ color }}>
                        {slot} · Frame #{rec.frame_id} (Seq {rec.sequence_index})
                      </span>
                      <span className="text-[11px] fs-text-muted">
                        {(Number(rec.byte_size || 0) / 1024).toFixed(1)} KB
                      </span>
                    </div>
                    <div className="aspect-video rounded-xl overflow-hidden bg-black border fs-divider flex items-center justify-center">
                      <img
                        src={api.getFrameImageUrl(rec.frame_id, pairViewMode)}
                        alt={`${slot} Frame #${rec.frame_id}`}
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="space-y-2">
                      <ForensicHashField
                        compact
                        label="SHA-256 Frame Hash"
                        value={rec.frame_hash}
                        icon={Hash}
                        tone="cyan"
                      />
                      <ForensicHashField
                        compact
                        label="Chain Hash (FS1-LINK)"
                        value={rec.chain_hash}
                        icon={Link2}
                        tone="green"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div
                className="p-4 rounded-2xl border grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono text-xs"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                <div>
                  <span className="fs-text-subtle block text-[10px] uppercase">SHA-256 Comparison</span>
                  <span
                    className="font-bold"
                    style={{
                      color: recA.frame_hash === recB.frame_hash ? 'var(--fs-green)' : 'var(--fs-amber)',
                    }}
                  >
                    {recA.frame_hash === recB.frame_hash ? 'EXACT HASH MATCH' : 'DISTINCT FRAME BYTES'}
                  </span>
                </div>
                <div>
                  <span className="fs-text-subtle block text-[10px] uppercase">Byte Size Delta</span>
                  <span className="font-bold">
                    {Math.abs(Number(recA.byte_size || 0) - Number(recB.byte_size || 0))} bytes
                  </span>
                </div>
                <div>
                  <span className="fs-text-subtle block text-[10px] uppercase">Direct Sequence Link</span>
                  <span className="font-bold">
                    {recB.previous_hash === recA.chain_hash
                      ? 'Frame B follows Frame A in chain'
                      : recA.previous_hash === recB.chain_hash
                      ? 'Frame A follows Frame B in chain'
                      : 'Non-adjacent sequence frames'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Full Single-Frame Forensic Detail & Original Evidence Modal */}
      {selectedId !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedId(null)}
        >
          <div
            ref={modalStageRef}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-6xl max-h-[92vh] overflow-y-auto rounded-2xl border"
            style={{
              backgroundColor: 'var(--fs-surface)',
              borderColor: 'var(--fs-border-strong)',
              boxShadow: 'var(--fs-shadow-elevated)',
              color: 'var(--fs-text)',
            }}
          >
            {/* Sticky Modal Toolbar */}
            <div
              className="sticky top-0 z-10 px-4 sm:px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-2"
              style={{ backgroundColor: 'var(--fs-surface-2)' }}
            >
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                <Columns className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                <span className="font-display font-bold text-sm">Frame #{selectedId} Evidence Detail</span>
                {compareData && (
                  <StatusIndicator
                    label={
                      compareData.bytes_identical && compareData.hash_verified && !activeViolation
                        ? 'VERIFIED INTACT'
                        : 'TAMPERING DETECTED'
                    }
                    tone={
                      compareData.bytes_identical && compareData.hash_verified && !activeViolation
                        ? 'green'
                        : 'red'
                    }
                    pulse={!(compareData.bytes_identical && compareData.hash_verified && !activeViolation)}
                    size="xs"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
                {selectedFilteredIdx !== -1 && (
                  <>
                    <button
                      type="button"
                      disabled={selectedFilteredIdx <= 0}
                      onClick={() => openForensics(filtered[selectedFilteredIdx - 1].frame_id)}
                      className="p-1.5 rounded-lg fs-surface-2 disabled:opacity-35"
                      title="Previous frame in gallery"
                      aria-label="Previous frame"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={selectedFilteredIdx >= filtered.length - 1}
                      onClick={() => openForensics(filtered[selectedFilteredIdx + 1].frame_id)}
                      className="p-1.5 rounded-lg fs-surface-2 disabled:opacity-35"
                      title="Next frame in gallery"
                      aria-label="Next frame"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg fs-surface-2"
                  title="Zoom out"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="w-11 text-center font-semibold">{Math.round(zoom * 100)}%</span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                  className="p-1.5 rounded-lg fs-surface-2"
                  title="Zoom in"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={toggleModalFullscreen}
                  className="p-1.5 rounded-lg fs-surface-2 hover:text-[var(--fs-cyan)]"
                  title={isModalFullscreen ? 'Exit fullscreen inspection' : 'Fullscreen image inspection'}
                  aria-label={isModalFullscreen ? 'Exit fullscreen' : 'Fullscreen inspection'}
                >
                  {isModalFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>

                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setCropMode((c) => !c)}
                    className="px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1.5 font-semibold border"
                    style={{
                      backgroundColor: cropMode ? 'var(--fs-accent-soft)' : 'var(--fs-surface)',
                      borderColor: cropMode ? 'var(--fs-cyan)' : 'var(--fs-border)',
                      color: cropMode ? 'var(--fs-cyan)' : 'var(--fs-text)',
                    }}
                  >
                    <Crop className="w-3.5 h-3.5" />
                    <span>{cropMode ? 'Cancel Crop' : 'Derived Crop'}</span>
                  </button>
                )}

                {onOpenReplay && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetFid = selectedId;
                      setSelectedId(null);
                      onOpenReplay({
                        frameId: targetFid,
                        sourceId: selectedRecord?.source_id || null,
                        sessionId: selectedRecord?.session_id || null,
                      });
                    }}
                    className="px-2.5 py-1.5 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] inline-flex items-center gap-1.5 font-semibold"
                  >
                    <Film className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                    <span>Replay Here</span>
                  </button>
                )}

                <a
                  href={api.getFrameImageUrl(selectedId, 'original', true)}
                  className="px-3 py-1.5 rounded-lg font-semibold inline-flex items-center gap-1.5 text-white dark:text-[#0B0D12]"
                  style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Original JPEG</span>
                </a>

                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="p-1.5 rounded-lg fs-text-muted hover:text-[var(--fs-text)]"
                  aria-label="Close detail modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {modalError ? (
              <div className="p-8">
                <div className="fs-alert-danger p-4 font-mono text-xs">{modalError}</div>
              </div>
            ) : loadingCompare || !compareData ? (
              <div className="p-14 text-center font-mono text-xs fs-text-muted">
                Loading full immutable vault frame and cryptographic hashes...
              </div>
            ) : (
              <div className="p-5 space-y-5">
                {/* Mismatch or Active Incident Reason Banner */}
                {(compareData.mismatch_reason || activeViolation || activeIncident) && (
                  <div className="p-4 fs-alert-danger font-mono text-xs space-y-1">
                    <div className="font-bold flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>
                        Forensic Violation{activeIncident ? ` (${activeIncident.incident_type})` : ''}
                      </span>
                    </div>
                    <p>
                      {activeViolation?.message ||
                        compareData.mismatch_reason ||
                        activeIncident?.description}
                    </p>
                  </div>
                )}

                {/* Original Vault Frame vs Active Frame Preview */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="font-bold" style={{ color: 'var(--fs-green)' }}>
                        ORIGINAL VAULT FRAME (IMMUTABLE EVIDENCE)
                      </span>
                      {cropMode && (
                        <span className="font-semibold" style={{ color: 'var(--fs-cyan)' }}>
                          Drag on image to select derived crop
                        </span>
                      )}
                    </div>
                    <div
                      ref={imgContainerRef}
                      onMouseDown={handleMouseDown}
                      onMouseMove={handleMouseMove}
                      onMouseUp={handleMouseUp}
                      className={`relative aspect-video rounded-xl overflow-hidden border-2 select-none bg-black ${
                        cropMode ? 'cursor-crosshair' : ''
                      }`}
                      style={{ borderColor: 'var(--fs-success-border)' }}
                    >
                      {compareData.original_image_base64 || compareData.original_image_url ? (
                        <img
                          src={
                            compareData.original_image_base64
                              ? `data:image/jpeg;base64,${compareData.original_image_base64}`
                              : api.getFrameImageUrl(selectedId, 'original')
                          }
                          alt="Original Immutable Vault Frame"
                          draggable={false}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <div className="h-full flex items-center justify-center text-xs font-mono fs-text-muted px-4 text-center">
                          Absent from original vault (unauthorized injected frame)
                        </div>
                      )}
                      {cropMode && (
                        <div
                          className="absolute border-2 pointer-events-none"
                          style={{
                            borderColor: 'var(--fs-cyan)',
                            backgroundColor: 'rgba(57, 216, 232, 0.18)',
                            left: `${cropBox.x * 100}%`,
                            top: `${cropBox.y * 100}%`,
                            width: `${cropBox.width * 100}%`,
                            height: `${cropBox.height * 100}%`,
                          }}
                        />
                      )}
                    </div>
                    {cropMode && (
                      <div className="flex items-center justify-between gap-2 text-xs font-mono p-3 fs-alert-info">
                        <span>
                          Region: ({Math.round(cropBox.x * 100)}%, {Math.round(cropBox.y * 100)}%) —{' '}
                          {Math.round(cropBox.width * 100)}% × {Math.round(cropBox.height * 100)}%
                        </span>
                        <button
                          type="button"
                          onClick={handleSaveCrop}
                          disabled={savingCrop}
                          className="px-3 py-1 rounded-lg font-bold shrink-0 text-white dark:text-[#0B0D12]"
                          style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                        >
                          {savingCrop ? 'Saving...' : 'Save Derived Copy'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span
                        className="font-bold"
                        style={{ color: compareData.bytes_identical ? 'var(--fs-green)' : 'var(--fs-red)' }}
                      >
                        CURRENT CHANNEL FRAME {compareData.bytes_identical ? '(IDENTICAL)' : '(MODIFIED)'}
                      </span>
                      {compareData.bytes_identical ? (
                        <ShieldCheck className="w-4 h-4" style={{ color: 'var(--fs-green)' }} />
                      ) : (
                        <ShieldAlert className="w-4 h-4" style={{ color: 'var(--fs-red)' }} />
                      )}
                    </div>
                    <div
                      className="aspect-video rounded-xl overflow-hidden border-2 bg-black"
                      style={{
                        borderColor: compareData.bytes_identical
                          ? 'var(--fs-success-border)'
                          : 'var(--fs-error-border)',
                      }}
                    >
                      {compareData.received_image_base64 || compareData.received_image_url ? (
                        <img
                          src={
                            compareData.received_image_base64
                              ? `data:image/jpeg;base64,${compareData.received_image_base64}`
                              : api.getFrameImageUrl(selectedId, 'received')
                          }
                          alt="Current Active Frame"
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <div
                          className="h-full flex items-center justify-center text-xs font-mono font-semibold px-4 text-center"
                          style={{ color: 'var(--fs-red)' }}
                        >
                          Frame bytes missing in current channel
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Forensic Metadata Panel */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 font-mono text-xs">
                  <div className="p-2.5 rounded-xl fs-surface-2">
                    <span className="text-[10px] fs-text-subtle block uppercase">Frame / Seq</span>
                    <span className="font-bold">
                      #{selectedId} (S{selectedRecord?.sequence_index ?? '--'})
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                    <span className="text-[10px] fs-text-subtle block uppercase">Source / Session</span>
                    <span className="font-semibold">
                      {selectedRecord?.source_id || compareData.received_record?.source_id || 'host'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                    <span className="text-[10px] fs-text-subtle block uppercase">Timestamp (UTC)</span>
                    <span className="font-semibold">
                      {compareData.timestamp ? compareData.timestamp.replace('T', ' ').replace('Z', '') : '--'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl fs-surface-2">
                    <span className="text-[10px] fs-text-subtle block uppercase">Payload Size</span>
                    <span className="font-semibold">
                      {selectedRecord?.byte_size
                        ? `${(Number(selectedRecord.byte_size) / 1024).toFixed(1)} KB`
                        : '--'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl fs-surface-2">
                    <span className="text-[10px] fs-text-subtle block uppercase">Checkpoint</span>
                    <span className="font-semibold" style={{ color: 'var(--fs-blue)' }}>
                      {compareData.checkpoint_id ? `CP #${compareData.checkpoint_id}` : 'Pending / Unsealed'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl fs-surface-2">
                    <span className="text-[10px] fs-text-subtle block uppercase">dHash Hamming</span>
                    <span
                      className="font-bold"
                      style={{
                        color:
                          Number(compareData.dhash_hamming_distance || 0) > 0
                            ? 'var(--fs-amber)'
                            : 'var(--fs-green)',
                      }}
                    >
                      {compareData.dhash_hamming_distance ?? 0} / 64 bits
                    </span>
                  </div>
                </div>

                {/* Copyable Cryptographic Hashes */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <ForensicHashField
                    label="Original SHA-256 (Immutable Vault)"
                    value={compareData.expected_sha256}
                    icon={Hash}
                    tone="green"
                  />
                  <ForensicHashField
                    label="Recomputed SHA-256 (Current Channel)"
                    value={compareData.actual_sha256}
                    placeholder="MISSING"
                    icon={Hash}
                    tone={compareData.hash_verified ? 'green' : 'red'}
                  />
                  <ForensicHashField
                    label="Previous Chain Hash (FS1-LINK)"
                    value={compareData.previous_hash || compareData.received_record?.previous_hash}
                    icon={Link2}
                    tone="muted"
                  />
                  <ForensicHashField
                    label="Current Chain Hash (FS1-LINK)"
                    value={compareData.chain_hash || compareData.received_record?.chain_hash}
                    icon={Link2}
                    tone="cyan"
                  />
                  {compareData.source_chain_hash && (
                    <ForensicHashField
                      label="Isolated Source Chain Hash"
                      value={compareData.source_chain_hash}
                      icon={KeyRound}
                      tone="blue"
                    />
                  )}
                  {(compareData.expected_dhash || compareData.actual_dhash) && (
                    <ForensicHashField
                      label="Perceptual Difference Hash (dHash)"
                      value={compareData.actual_dhash || compareData.expected_dhash}
                      icon={Hash}
                      tone="muted"
                    />
                  )}
                </div>

                {/* Non-Destructive Derived Crops */}
                {(cropResult || (compareData.crops && compareData.crops.length > 0)) && (
                  <div className="p-4 fs-alert-warning space-y-3">
                    <div className="text-xs font-mono font-bold">
                      SAVED DERIVED CROPS (NON-ORIGINAL COPIES — IMMUTABLE ORIGINAL FRAME PRESERVED)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {(compareData.crops || []).map((c) => (
                        <div key={c.crop_id} className="fs-card overflow-hidden">
                          <div className="bg-black h-28 flex items-center justify-center">
                            <img
                              src={api.getCropImageUrl(c.crop_id)}
                              alt={c.label}
                              loading="lazy"
                              className="w-full h-full object-contain"
                            />
                          </div>
                          <div className="p-2 text-[10px] font-mono">
                            <div className="font-bold truncate">{c.label}</div>
                            <div className="fs-text-muted">
                              {c.width}×{c.height}px · SHA {c.crop_hash?.slice(0, 12)}...
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default FrameExplorerView;
