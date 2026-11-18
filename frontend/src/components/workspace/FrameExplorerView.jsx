import React, { useState, useRef, useEffect } from 'react';
import {
  Search,
  Download,
  Crop,
  ZoomIn,
  ZoomOut,
  ShieldCheck,
  ShieldAlert,
  Columns,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import * as api from '../../services/api';

const PAGE_SIZE = 24;

export function FrameExplorerView({
  chainRecords,
  verificationReport,
  initialFrameId = null,
  onClearInitialFrame,
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState(null);
  const [compareData, setCompareData] = useState(null);
  const [loadingCompare, setLoadingCompare] = useState(false);
  const [zoom, setZoom] = useState(1);

  // Non-destructive derived crop state
  const [cropMode, setCropMode] = useState(false);
  const [cropBox, setCropBox] = useState({ x: 0.2, y: 0.2, width: 0.45, height: 0.45 });
  const [dragStart, setDragStart] = useState(null);
  const [savingCrop, setSavingCrop] = useState(false);
  const [cropResult, setCropResult] = useState(null);
  const imgContainerRef = useRef(null);

  const violationMap = new Map();
  (verificationReport?.violations || []).forEach((v) => violationMap.set(v.frame_id, v));

  const filtered = chainRecords.filter((rec) => {
    const isComp = violationMap.has(rec.frame_id);
    if (statusFilter === 'VERIFIED' && isComp) return false;
    if (statusFilter === 'TAMPERED' && !isComp) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        String(rec.frame_id).includes(q) ||
        rec.frame_hash?.toLowerCase().includes(q) ||
        rec.timestamp?.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const openForensics = async (frameId) => {
    setSelectedId(frameId);
    setLoadingCompare(true);
    setCropMode(false);
    setCropResult(null);
    setZoom(1);
    try {
      const data = await api.compareFrame(frameId);
      setCompareData(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingCompare(false);
    }
  };

  useEffect(() => {
    if (initialFrameId !== null && initialFrameId !== undefined) {
      openForensics(initialFrameId);
      onClearInitialFrame?.();
    }
  }, [initialFrameId]);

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
    } finally {
      setSavingCrop(false);
    }
  };

  const activeViolation = selectedId !== null ? violationMap.get(selectedId) : null;

  return (
    <div className="space-y-6">
      {/* Search, Status Filters & Pagination Summary */}
      <div className="fs-card p-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by frame #, timestamp, or SHA-256..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 fs-input"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            {[
              { id: 'ALL', label: `All (${chainRecords.length})` },
              { id: 'VERIFIED', label: 'Verified' },
              { id: 'TAMPERED', label: 'Tampered' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setStatusFilter(st.id)}
                className={`px-3 py-1.5 rounded-lg border transition-colors ${
                  statusFilter === st.id
                    ? st.id === 'TAMPERED'
                      ? 'bg-rose-500/15 border-rose-500/50 text-rose-700 dark:text-rose-300 font-bold'
                      : st.id === 'VERIFIED'
                      ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-700 dark:text-emerald-300 font-bold'
                      : 'bg-sky-500/15 border-sky-500/50 text-sky-700 dark:text-cyan-300 font-bold'
                    : 'fs-divider fs-text-muted hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Paginated Responsive Frame Gallery (Lightweight Thumbnails) */}
      {pageItems.length === 0 ? (
        <div className="fs-card p-12 text-center font-mono text-xs fs-text-muted">
          No extracted frames match this filter. Verify a video or start Live Monitor to populate the gallery.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4">
            {pageItems.map((rec) => {
              const isComp = violationMap.has(rec.frame_id);
              const shortTs = rec.timestamp
                ? rec.timestamp.replace('T', ' ').replace('Z', '').slice(11, 19)
                : '—';
              return (
                <button
                  key={`${rec.sequence_index}-${rec.frame_id}`}
                  onClick={() => openForensics(rec.frame_id)}
                  className={`text-left rounded-2xl overflow-hidden border transition-all hover:-translate-y-0.5 ${
                    isComp
                      ? 'border-rose-500/80 bg-rose-500/8 dark:bg-rose-500/12 shadow-sm'
                      : 'fs-card hover:border-emerald-500/50'
                  }`}
                >
                  <div className="aspect-video bg-slate-950 relative overflow-hidden">
                    <img
                      src={api.getFrameThumbnailUrl(rec.frame_id, 'received')}
                      alt={`Frame ${rec.frame_id}`}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                    <span
                      className={`absolute top-2 right-2 px-2 py-0.5 rounded-full text-[9px] font-mono font-bold shadow ${
                        isComp ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'
                      }`}
                    >
                      {isComp ? 'TAMPERED' : 'VERIFIED'}
                    </span>
                  </div>
                  <div className="p-3 font-mono space-y-1">
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span>Frame #{rec.frame_id}</span>
                      <span className="text-[10px] fs-text-subtle">{shortTs}</span>
                    </div>
                    <div className="text-[10px] fs-text-muted truncate" title={rec.frame_hash}>
                      SHA: {rec.frame_hash?.slice(0, 14)}...
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="fs-card px-4 py-3 flex items-center justify-between font-mono text-xs">
              <span className="fs-text-muted">
                Showing {(safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, filtered.length)} of {filtered.length} frames
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  className="px-3 py-1.5 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev</span>
                </button>
                <span className="font-bold">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  className="px-3 py-1.5 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Forensic Frame Detail Modal */}
      {selectedId !== null && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setSelectedId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[92vh] overflow-y-auto fs-card shadow-2xl animate-fs-fade"
          >
            <div className="sticky top-0 z-10 px-5 py-4 border-b fs-divider bg-white/95 dark:bg-[#0d172a]/95 backdrop-blur-md flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 font-mono">
                <Columns className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
                <span className="font-bold">Frame #{selectedId} Forensic Detail</span>
                {compareData && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                      compareData.bytes_identical && compareData.hash_verified && !activeViolation
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/45'
                    }`}
                  >
                    {compareData.bytes_identical && compareData.hash_verified && !activeViolation
                      ? 'VERIFIED INTACT'
                      : 'TAMPERING DETECTED'}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                <button
                  onClick={() => setZoom((z) => Math.max(1, z - 0.25))}
                  className="p-1.5 rounded-lg fs-surface-2"
                  title="Zoom out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="w-11 text-center font-semibold">{Math.round(zoom * 100)}%</span>
                <button
                  onClick={() => setZoom((z) => Math.min(2.5, z + 0.25))}
                  className="p-1.5 rounded-lg fs-surface-2"
                  title="Zoom in"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setCropMode(!cropMode)}
                  className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 font-semibold ${
                    cropMode
                      ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950'
                      : 'fs-surface-2'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" />
                  <span>{cropMode ? 'Cancel Crop' : 'Crop Copy'}</span>
                </button>
                <a
                  href={api.getFrameImageUrl(selectedId, 'original', true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Original</span>
                </a>
                <button
                  onClick={() => setSelectedId(null)}
                  className="p-1.5 rounded-lg fs-text-muted hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {loadingCompare || !compareData ? (
              <div className="p-12 text-center font-mono text-xs fs-text-muted">
                Loading full original frame and cryptographic hashes...
              </div>
            ) : (
              <div className="p-5 space-y-5">
                {/* Reason Banner when mismatch exists */}
                {(compareData.mismatch_reason || activeViolation) && (
                  <div className="p-4 fs-alert-danger font-mono text-xs space-y-1">
                    <div className="font-bold flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>Mismatch Reason</span>
                    </div>
                    <p>{activeViolation?.message || compareData.mismatch_reason}</p>
                  </div>
                )}

                {/* Side-by-Side Original Stored vs Current Frame */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        ORIGINAL STORED FRAME (IMMUTABLE)
                      </span>
                      {cropMode && (
                        <span className="text-sky-600 dark:text-cyan-400 font-semibold">
                          Drag on image to crop
                        </span>
                      )}
                    </div>
                    <div
                      ref={imgContainerRef}
                      onMouseDown={handleMouseDown}
                      onMouseMove={handleMouseMove}
                      onMouseUp={handleMouseUp}
                      className={`relative aspect-video rounded-xl overflow-hidden border-2 border-emerald-500/45 select-none ${
                        compareData.original_image_base64 ? 'bg-slate-950' : 'fs-surface-2'
                      } ${cropMode ? 'cursor-crosshair' : ''}`}
                    >
                      {compareData.original_image_base64 ? (
                        <img
                          src={`data:image/jpeg;base64,${compareData.original_image_base64}`}
                          alt="Original Stored Frame"
                          draggable={false}
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                          className="w-full h-full object-contain transition-transform"
                        />
                      ) : (
                        <div className="h-full flex items-center justify-center text-xs font-mono fs-text-muted px-4 text-center">
                          Not present in original vault (injected frame)
                        </div>
                      )}
                      {cropMode && (
                        <div
                          className="absolute border-2 border-cyan-400 bg-cyan-400/20 pointer-events-none"
                          style={{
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
                          onClick={handleSaveCrop}
                          disabled={savingCrop}
                          className="px-3 py-1 rounded-lg bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 font-bold shrink-0"
                        >
                          {savingCrop ? 'Saving...' : 'Save Derived Copy'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span
                        className={`font-bold ${
                          compareData.bytes_identical
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        CURRENT FRAME {compareData.bytes_identical ? '(IDENTICAL)' : '(MODIFIED)'}
                      </span>
                      {compareData.bytes_identical ? (
                        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 animate-pulse" />
                      )}
                    </div>
                    <div
                      className={`aspect-video rounded-xl overflow-hidden border-2 ${
                        compareData.bytes_identical ? 'border-emerald-500/35' : 'border-rose-500/70'
                      } ${compareData.received_image_base64 ? 'bg-slate-950' : 'fs-surface-2'}`}
                    >
                      {compareData.received_image_base64 ? (
                        <img
                          src={`data:image/jpeg;base64,${compareData.received_image_base64}`}
                          alt="Current Frame"
                          style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                          className="w-full h-full object-contain transition-transform"
                        />
                      ) : (
                        <div className="h-full flex items-center justify-center text-xs font-mono text-rose-600 dark:text-rose-400 font-semibold px-4 text-center">
                          Frame bytes missing in current channel
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Cryptographic Comparison Values */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
                  <div className="p-3.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">ORIGINAL SHA-256 (STORED)</div>
                    <div className="text-emerald-700 dark:text-emerald-400 break-all mt-1">
                      {compareData.expected_sha256 || '—'}
                    </div>
                  </div>
                  <div className="p-3.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">RECOMPUTED SHA-256 (CURRENT)</div>
                    <div
                      className={`break-all mt-1 ${
                        compareData.hash_verified
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400 font-bold'
                      }`}
                    >
                      {compareData.actual_sha256 || 'MISSING'}
                    </div>
                  </div>
                  <div className="p-3.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">PREVIOUS CHAIN HASH</div>
                    <div className="break-all fs-text-muted mt-1">
                      {compareData.previous_hash || compareData.received_record?.previous_hash || '—'}
                    </div>
                  </div>
                  <div className="p-3.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">CURRENT CHAIN HASH</div>
                    <div className="break-all text-sky-700 dark:text-cyan-300 mt-1 font-semibold">
                      {compareData.chain_hash || compareData.received_record?.chain_hash || '—'}
                    </div>
                  </div>
                </div>

                {/* Derived Crops Gallery */}
                {(cropResult || (compareData.crops && compareData.crops.length > 0)) && (
                  <div className="p-4 fs-alert-warning space-y-3">
                    <div className="text-xs font-mono font-bold">
                      SAVED DERIVED CROPS (NON-ORIGINAL COPIES — ORIGINAL FRAME PRESERVED)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {(compareData.crops || []).map((c) => (
                        <div key={c.crop_id} className="fs-card overflow-hidden">
                          <div className="bg-slate-950 h-28 flex items-center justify-center">
                            <img
                              src={api.getCropImageUrl(c.crop_id)}
                              alt={c.label}
                              className="w-full h-full object-contain"
                            />
                          </div>
                          <div className="p-2 text-[10px] font-mono">
                            <div className="font-bold truncate">{c.label}</div>
                            <div className="fs-text-muted">
                              {c.width}×{c.height}px • SHA {c.crop_hash.slice(0, 12)}...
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
