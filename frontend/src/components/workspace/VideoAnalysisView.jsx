import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  Eye,
  FileText,
  FileVideo,
  Film,
  Hash,
  HelpCircle,
  Key,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import * as api from '../../services/api';
import { FS_TRANSITIONS, fsSlideUp } from '../ui/CommandSurface';
import {
  DashboardPanel,
  EmptyState,
  ForensicHashField,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

const SUPPORTED_EXT_SET = new Set(['.mp4', '.mov', '.avi', '.mkv', '.webm']);

const MODES = [
  {
    id: 'verify_reference',
    title: 'Verify against trusted reference',
    desc: 'Compare uploaded video against an existing FrameSeal baseline to detect modified, missing, inserted, or reordered frames.',
    tag: 'RECOMMENDED CHECK',
  },
  {
    id: 'create_baseline',
    title: 'Create new integrity baseline',
    desc: 'Extract and seal frames once with SHA-256 + FS1-LINK chaining and automatic Ed25519 checkpoints every 15 frames.',
    tag: 'SEALING',
  },
  {
    id: 'inspect_unreferenced',
    title: 'Inspect without trusted reference',
    desc: 'Examine file metadata and visual sequence continuity without altering the vault. Cannot verify prior originality or prove physical scene truth.',
    tag: 'NON-DESTRUCTIVE',
  },
];

const DEFAULT_STAGES = [
  { id: 'upload', label: 'Upload', status: 'pending' },
  { id: 'decode', label: 'Decode', status: 'pending' },
  { id: 'extract', label: 'Extract', status: 'pending' },
  { id: 'hash', label: 'Hash', status: 'pending' },
  { id: 'chain', label: 'Chain', status: 'pending' },
  { id: 'verify', label: 'Verify', status: 'pending' },
  { id: 'complete', label: 'Complete', status: 'pending' },
];

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (b <= 0) return '0 B';
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function deriveViolationBreakdown(resultCard) {
  if (!resultCard) return null;
  if (resultCard.verdict === 'AUTHENTICITY_UNVERIFIED') {
    return null;
  }
  const list = resultCard.verification_report?.violations ?? resultCard.violations ?? [];
  const counts = {
    missing: 0,
    modified: 0,
    inserted: 0,
    reordered: 0,
    brokenLinks: 0,
    invalidCheckpoints: 0,
  };
  for (const v of list) {
    const t = String(v?.violation_type || '').toUpperCase();
    if (t === 'DELETED_RECORD' || t === 'MISSING_FRAME_BYTES') {
      counts.missing += 1;
    } else if (t === 'FRAME_HASH_MISMATCH') {
      counts.modified += 1;
    } else if (t === 'INSERTED_FAKE_FRAME') {
      counts.inserted += 1;
    } else if (t === 'REORDERED_RECORD') {
      counts.reordered += 1;
    } else if (
      t === 'BROKEN_PREVIOUS_LINK' ||
      t === 'CHAIN_HASH_MISMATCH' ||
      t === 'INVALID_GENESIS_LINK' ||
      t === 'SMART_CHAIN_FORGERY'
    ) {
      counts.brokenLinks += 1;
    } else if (t === 'CHECKPOINT_SIGNATURE_INVALID') {
      counts.invalidCheckpoints += 1;
    }
  }
  return counts;
}

export function VideoAnalysisView({
  uploadedVideos = [],
  trustedReferences = [],
  uploadProgress = null,
  setUploadProgress,
  chainRecords = [],
  initialResult = null,
  onClearInitialResult,
  onRefreshUploads,
  onHydrate,
  onInspectFrame,
  onOpenReplay,
  onNavigate,
  onNotify,
  readOnly = false,
}) {
  const reducedMotion = useReducedMotion();
  const [selectedVideo, setSelectedVideo] = useState(uploadedVideos?.[0] || null);
  const [mode, setMode] = useState(() =>
    (trustedReferences?.length || 0) > 0 ? 'verify_reference' : 'create_baseline'
  );
  const [referenceId, setReferenceId] = useState(trustedReferences?.[0]?.reference_id || '');
  const [isDragging, setIsDragging] = useState(false);

  // Upload state & byte-level XHR progress (no whole-file JS heap buffering)
  const [uploading, setUploading] = useState(false);
  const [uploadStats, setUploadStats] = useState({ percent: 0, loaded: 0, total: 0 });
  const [pendingClientMeta, setPendingClientMeta] = useState(null);
  const [duplicateNotice, setDuplicateNotice] = useState(null);
  const [lastFailedFile, setLastFailedFile] = useState(null);

  // Analysis job state
  const [startingJob, setStartingJob] = useState(false);
  const [activeJobId, setActiveJobId] = useState(null);
  const [uploadError, setUploadError] = useState(null);
  const [analysisError, setAnalysisError] = useState(null);

  // Sampling config
  const [showSampling, setShowSampling] = useState(false);
  const [extractFps, setExtractFps] = useState(2.0);
  const [maxFrames, setMaxFrames] = useState(40);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [resultCard, setResultCard] = useState(null);

  const fileInputRef = useRef(null);
  const uploadAbortRef = useRef(null);
  const uploadLockRef = useRef(false);
  const analyzeLockRef = useRef(false);

  const activeVideo = selectedVideo || uploadedVideos?.[0] || null;

  useEffect(() => {
    if (!referenceId && trustedReferences && trustedReferences.length > 0) {
      setReferenceId(trustedReferences[0].reference_id);
    }
  }, [trustedReferences, referenceId]);

  useEffect(() => {
    if (initialResult) {
      setResultCard(initialResult);
      setAnalysisError(null);
      setShowTechDetails(false);
      onClearInitialResult?.();
    }
  }, [initialResult, onClearInitialResult]);

  // Sync WebSocket job completion or error
  useEffect(() => {
    if (!uploadProgress) return;
    if (activeVideo && uploadProgress.upload_id !== activeVideo.upload_id) return;
    if (uploadProgress.status === 'COMPLETED' && uploadProgress.result) {
      setResultCard(uploadProgress.result);
      setActiveJobId(null);
      analyzeLockRef.current = false;
    } else if (uploadProgress.status === 'ERROR') {
      setAnalysisError(uploadProgress.error || 'Video analysis failed.');
      setActiveJobId(null);
      analyzeLockRef.current = false;
    } else if (uploadProgress.status === 'CANCELLED') {
      setActiveJobId(null);
      analyzeLockRef.current = false;
    }
  }, [uploadProgress, activeVideo]);

  // Guarded job status poll while a background analysis job runs
  useEffect(() => {
    if (!activeJobId) return undefined;
    const timer = setInterval(async () => {
      try {
        const job = await api.getAnalysisJob(activeJobId);
        if (job) {
          setUploadProgress?.(job);
          if (job.status === 'COMPLETED') {
            setResultCard(job.result || null);
            setActiveJobId(null);
            analyzeLockRef.current = false;
            await onHydrate?.();
          } else if (job.status === 'ERROR' || job.status === 'CANCELLED') {
            if (job.error) setAnalysisError(job.error);
            setActiveJobId(null);
            analyzeLockRef.current = false;
          }
        }
      } catch {
        // Ignore transient poll glitches while WS updates arrive
      }
    }, 900);
    return () => clearInterval(timer);
  }, [activeJobId, onHydrate, setUploadProgress]);

  // Abort active XHR upload if component unmounts cleanly
  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  const currentProgress =
    uploadProgress && activeVideo && uploadProgress.upload_id === activeVideo.upload_id
      ? uploadProgress
      : null;

  const isRunning = Boolean(activeJobId) || currentProgress?.status === 'RUNNING';

  // Probe local video dimensions/duration via transient object URL without reading file into RAM
  const probeLocalVideoMeta = useCallback((file) => {
    const base = {
      name: file.name,
      size: file.size,
      durationSec: null,
      width: null,
      height: null,
    };
    setPendingClientMeta(base);
    if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
      return;
    }
    const objUrl = URL.createObjectURL(file);
    const vid = document.createElement('video');
    vid.preload = 'metadata';
    const cleanup = () => {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {
        // Ignore revoke error
      }
      vid.removeAttribute('src');
    };
    vid.onloadedmetadata = () => {
      setPendingClientMeta({
        name: file.name,
        size: file.size,
        durationSec: Number.isFinite(vid.duration) ? Number(vid.duration.toFixed(2)) : null,
        width: vid.videoWidth || null,
        height: vid.videoHeight || null,
      });
      cleanup();
    };
    vid.onerror = cleanup;
    vid.src = objUrl;
  }, []);

  const performUpload = useCallback(
    async (file) => {
      if (readOnly) {
        onNotify?.({
          variant: 'warning',
          title: 'Read-Only Observer Mode',
          message: 'Video uploads are disabled on Laptop 2 Observer. Upload from Host Laptop 1.',
        });
        return;
      }
      if (!file || uploadLockRef.current || isRunning) return;
      const extIdx = file.name.lastIndexOf('.');
      const ext = extIdx !== -1 ? file.name.slice(extIdx).toLowerCase() : '';
      if (ext && !SUPPORTED_EXT_SET.has(ext)) {
        setUploadError(
          `Unsupported video format "${ext}". Supported formats: MP4, MOV, AVI, MKV, WebM.`
        );
        return;
      }
      if (file.size === 0) {
        setUploadError('Selected file is empty (0 bytes).');
        return;
      }

      uploadLockRef.current = true;
      setUploading(true);
      setUploadError(null);
      setAnalysisError(null);
      setDuplicateNotice(null);
      setLastFailedFile(null);
      setResultCard(null);
      setUploadStats({ percent: 0, loaded: 0, total: file.size });
      probeLocalVideoMeta(file);

      const controller = new AbortController();
      uploadAbortRef.current = controller;

      try {
        const uploaded = await api.uploadVideoFile(file, {
          signal: controller.signal,
          onProgress: (p) => setUploadStats(p),
        });
        setSelectedVideo(uploaded);
        setPendingClientMeta(null);
        await onRefreshUploads?.();
        onNotify?.({
          variant: 'info',
          title: 'Video Uploaded to Session Store',
          message: `${uploaded.filename} (${uploaded.width}×${uploaded.height}, ${uploaded.duration_sec}s) ready.`,
        });
      } catch (err) {
        setLastFailedFile(file);
        setUploadError(err.message || 'Video upload failed.');
      } finally {
        uploadLockRef.current = false;
        uploadAbortRef.current = null;
        setUploading(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [isRunning, onNotify, onRefreshUploads, probeLocalVideoMeta]
  );

  const handleFileSelected = useCallback(
    (file, { force = false } = {}) => {
      if (!file || uploadLockRef.current || isRunning) return;
      if (!force) {
        const dup = (uploadedVideos || []).find(
          (v) => v.filename === file.name && Number(v.file_size_bytes) === Number(file.size)
        );
        if (dup) {
          setSelectedVideo(dup);
          setResultCard(null);
          setUploadError(null);
          setDuplicateNotice({ file, existing: dup });
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }
      }
      performUpload(file);
    },
    [isRunning, performUpload, uploadedVideos]
  );

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (uploading || isRunning) return;
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileSelected(file);
  };

  const handleCancelUpload = () => {
    uploadAbortRef.current?.abort();
  };

  const handleAnalyze = async (overrideMode = null) => {
    if (readOnly) {
      onNotify?.({
        variant: 'warning',
        title: 'Read-Only Observer Mode',
        message: 'Video analysis & baseline creation are controlled on Host Laptop 1.',
      });
      return;
    }
    if (!activeVideo || isRunning || startingJob || uploading || analyzeLockRef.current) return;
    analyzeLockRef.current = true;
    const chosenMode = overrideMode || mode;
    if (overrideMode) setMode(overrideMode);
    setStartingJob(true);
    setUploadError(null);
    setAnalysisError(null);
    setResultCard(null);
    setShowTechDetails(false);
    try {
      const job = await api.analyzeVideo(activeVideo.upload_id, {
        mode: chosenMode,
        reference_id: chosenMode === 'verify_reference' ? referenceId || null : null,
        extract_fps: Number(extractFps),
        max_frames: Number(maxFrames),
        jpeg_quality: 85,
        reset_existing: false,
      });
      setUploadProgress?.(job);
      setActiveJobId(job.job_id);
    } catch (err) {
      analyzeLockRef.current = false;
      setAnalysisError(err.message || 'Failed to start video analysis.');
    } finally {
      setStartingJob(false);
    }
  };

  const handleCancelProcessing = async () => {
    if (!activeVideo) return;
    try {
      await api.cancelExtraction(activeVideo.upload_id);
      setActiveJobId(null);
      analyzeLockRef.current = false;
      await onHydrate?.();
    } catch (err) {
      setAnalysisError(err.message || 'Failed to cancel processing job.');
    }
  };

  const stages =
    currentProgress?.stages ||
    (activeVideo
      ? DEFAULT_STAGES.map((s) =>
          s.id === 'upload' || s.id === 'decode' ? { ...s, status: 'done' } : s
        )
      : DEFAULT_STAGES);

  // Derive honest display verdict state
  let panelStatus = { label: 'READY', tone: 'neutral', pulse: false };
  if (isRunning || startingJob) {
    panelStatus = { label: 'PROCESSING', tone: 'blue', pulse: true };
  } else if (analysisError) {
    panelStatus = { label: 'FAILED', tone: 'red', pulse: false };
  } else if (resultCard) {
    if (resultCard.verdict === 'INTEGRITY_VERIFIED') {
      panelStatus = { label: 'INTEGRITY VERIFIED', tone: 'green', pulse: false };
    } else if (resultCard.verdict === 'TAMPERING_DETECTED') {
      panelStatus = { label: 'INTEGRITY COMPROMISED', tone: 'red', pulse: true };
    } else {
      panelStatus = { label: 'AUTHENTICITY UNVERIFIED', tone: 'amber', pulse: false };
    }
  }

  const breakdown = useMemo(() => deriveViolationBreakdown(resultCard), [resultCard]);
  const firstCandidateFrameId =
    resultCard?.first_affected_frame ||
    resultCard?.verification_report?.first_compromised_frame_id ||
    chainRecords?.[0]?.frame_id ||
    null;

  const checkpointSummaryLabel = useMemo(() => {
    if (!resultCard) return '—';
    const cpCount = Number(resultCard.checkpoints_verified ?? 0);
    if (cpCount === 0) {
      return resultCard.verdict === 'AUTHENTICITY_UNVERIFIED' ? 'None (Unsealed)' : '0 Signed (Under Interval)';
    }
    return resultCard.signatures_valid ? `VALID (${cpCount} signed)` : `INVALID SIGNATURE`;
  }, [resultCard]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <SectionHeader
        eyebrow="EVIDENCE INVESTIGATION · VIDEO ANALYSIS"
        icon={Sparkles}
        title="Video Ingestion, Reference Verification & Baseline Sealing"
        description="Stream MP4, MOV, or AVI evidence files cleanly, compare against trusted FrameSeal baselines, or establish a new SHA-256 + Ed25519 integrity reference."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusIndicator label={panelStatus.label} tone={panelStatus.tone} pulse={panelStatus.pulse} />
            <div
              className="px-3 py-1.5 rounded-xl border text-xs font-mono"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              <span className="fs-text-muted">Trusted References: </span>
              <strong style={{ color: 'var(--fs-cyan)' }}>{trustedReferences.length}</strong>
            </div>
          </div>
        }
      />

      {/* Explicit Processing / Failed Status Banner */}
      {(isRunning || analysisError) && !resultCard && (
        <div
          className={`p-4 sm:p-5 rounded-2xl border flex flex-wrap items-center justify-between gap-4 font-mono text-xs ${
            analysisError ? 'fs-alert-danger' : 'fs-alert-info'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            {analysisError ? (
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--fs-red)' }} />
            ) : (
              <Loader2 className="w-5 h-5 shrink-0 mt-0.5 animate-spin" style={{ color: 'var(--fs-blue)' }} />
            )}
            <div className="space-y-1 min-w-0">
              <div className="font-bold text-sm">
                {analysisError ? 'FAILED — Analysis Halted' : `PROCESSING — ${Math.round(currentProgress?.percent || 0)}%`}
              </div>
              <p className="text-[11px] opacity-90 break-words">
                {analysisError || currentProgress?.message || 'Executing frame extraction and cryptographic pipeline...'}
              </p>
            </div>
          </div>
          {analysisError && activeVideo && (
            <button
              type="button"
              onClick={() => handleAnalyze()}
              className="px-4 py-2 rounded-xl text-white font-bold text-xs inline-flex items-center gap-1.5 transition hover:brightness-110 shrink-0"
              style={{ backgroundColor: 'var(--fs-red)' }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry Analysis</span>
            </button>
          )}
        </div>
      )}

      {/* Honest Verification Result Card */}
      {resultCard && !isRunning && (
        <motion.div
          variants={fsSlideUp}
          initial={reducedMotion ? false : 'hidden'}
          animate="visible"
          transition={FS_TRANSITIONS.base}
        >
          <DashboardPanel
            title={`Verification Verdict · ${resultCard.filename || activeVideo?.filename || 'Video'}`}
            subtitle={`Job: ${resultCard.job_id || '--'} · Mode: ${resultCard.mode || '--'}${
              resultCard.reference_id ? ` · Ref: ${resultCard.reference_id}` : ''
            }`}
            icon={
              resultCard.verdict === 'INTEGRITY_VERIFIED'
                ? ShieldCheck
                : resultCard.verdict === 'TAMPERING_DETECTED'
                ? ShieldAlert
                : HelpCircle
            }
            glow={
              resultCard.verdict === 'INTEGRITY_VERIFIED'
                ? 'green'
                : resultCard.verdict === 'TAMPERING_DETECTED'
                ? 'red'
                : 'amber'
            }
            status={panelStatus}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {resultCard.verdict === 'AUTHENTICITY_UNVERIFIED' && activeVideo && (
                  <button
                    type="button"
                    onClick={() => handleAnalyze('create_baseline')}
                    className="px-3.5 py-2 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-1.5 text-white dark:text-[#0B0D12] transition hover:brightness-110"
                    style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Create Baseline</span>
                  </button>
                )}
                {onOpenReplay && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReplay({
                        uploadId: resultCard.upload_id || activeVideo?.upload_id || null,
                        sessionId:
                          resultCard.verification_report?.session_id || activeVideo?.session_id || null,
                        frameId: resultCard.first_affected_frame || null,
                      })
                    }
                    className="px-3 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Film className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                    <span>Forensic Replay</span>
                  </button>
                )}
                {onInspectFrame && (
                  <button
                    type="button"
                    onClick={() =>
                      firstCandidateFrameId
                        ? onInspectFrame(firstCandidateFrameId)
                        : onNavigate?.('explorer')
                    }
                    className="px-3 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                    <span>
                      {resultCard.first_affected_frame
                        ? `Inspect Frame #${resultCard.first_affected_frame}`
                        : 'Frame Explorer'}
                    </span>
                  </button>
                )}
                {onNavigate && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigate('incidents')}
                      className="px-3 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" style={{ color: 'var(--fs-amber)' }} />
                      <span>Incidents</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('reports')}
                      className="px-3 py-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <FileText className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                      <span>Reports</span>
                    </button>
                  </>
                )}
              </div>
            }
          >
            <div className="space-y-4">
              {/* Verdict Headline & Trust Note */}
              <div
                className={`p-4 rounded-2xl border space-y-1.5 ${
                  resultCard.verdict === 'INTEGRITY_VERIFIED'
                    ? 'fs-alert-success'
                    : resultCard.verdict === 'TAMPERING_DETECTED'
                    ? 'fs-alert-danger'
                    : 'fs-alert-warning'
                }`}
              >
                <div className="font-display font-bold text-lg sm:text-xl tracking-tight">
                  {panelStatus.label}
                </div>
                <p className="text-xs sm:text-sm font-mono opacity-95 leading-relaxed">
                  {resultCard.summary}
                </p>
                <p className="text-[11px] font-mono opacity-80 pt-1">
                  {resultCard.trust_note ||
                    'A valid cryptographic chain establishes continuity from the moment of FrameSeal sealing only — it does not prove physical scene authenticity prior to ingestion.'}
                </p>
              </div>

              {/* Complete Cryptographic Breakdown Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 font-mono text-xs">
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Frames Processed</div>
                  <div className="text-base font-bold mt-0.5">{resultCard.total_frames ?? 0}</div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Frames Verified</div>
                  <div className="text-base font-bold mt-0.5" style={{ color: 'var(--fs-green)' }}>
                    {resultCard.verified_frames ?? 0}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Missing Frames</div>
                  <div
                    className="text-base font-bold mt-0.5"
                    style={{ color: breakdown?.missing ? 'var(--fs-red)' : 'var(--fs-text)' }}
                  >
                    {breakdown ? breakdown.missing : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Modified Frames</div>
                  <div
                    className="text-base font-bold mt-0.5"
                    style={{ color: breakdown?.modified ? 'var(--fs-red)' : 'var(--fs-text)' }}
                  >
                    {breakdown ? breakdown.modified : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Inserted Frames</div>
                  <div
                    className="text-base font-bold mt-0.5"
                    style={{ color: breakdown?.inserted ? 'var(--fs-red)' : 'var(--fs-text)' }}
                  >
                    {breakdown ? breakdown.inserted : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Reordered Frames</div>
                  <div
                    className="text-base font-bold mt-0.5"
                    style={{ color: breakdown?.reordered ? 'var(--fs-amber)' : 'var(--fs-text)' }}
                  >
                    {breakdown ? breakdown.reordered : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Broken Chain Links</div>
                  <div
                    className="text-base font-bold mt-0.5"
                    style={{ color: breakdown?.brokenLinks ? 'var(--fs-red)' : 'var(--fs-text)' }}
                  >
                    {breakdown ? breakdown.brokenLinks : '—'}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2 sm:col-span-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Checkpoint Signatures</div>
                  <div
                    className="text-sm font-bold mt-1 truncate"
                    style={{
                      color:
                        resultCard.checkpoints_verified > 0 && resultCard.signatures_valid
                          ? 'var(--fs-green)'
                          : resultCard.checkpoints_verified > 0 && !resultCard.signatures_valid
                          ? 'var(--fs-red)'
                          : 'var(--fs-text-muted)',
                    }}
                  >
                    {checkpointSummaryLabel}
                  </div>
                </div>
                <div className="p-3 rounded-xl fs-surface-2">
                  <div className="text-[10px] fs-text-subtle uppercase">Processing Time</div>
                  <div className="text-sm font-bold mt-1">
                    {resultCard.duration_ms != null
                      ? `${(Number(resultCard.duration_ms) / 1000).toFixed(2)}s`
                      : '—'}
                  </div>
                </div>
              </div>

              {(resultCard.forensic_observations || []).length > 0 && (
                <div className="p-3.5 rounded-xl fs-surface-2 font-mono text-xs space-y-1">
                  <div className="font-bold text-[11px] uppercase fs-text-muted">
                    Container &amp; Sequence Observations (No Trusted Reference)
                  </div>
                  <ul className="space-y-1 text-[11px] fs-text-muted">
                    {resultCard.forensic_observations.map((obs, idx) => (
                      <li key={idx}>• {obs}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Expandable Violation & Signature Details */}
              <div className="pt-2 border-t fs-divider">
                <button
                  type="button"
                  onClick={() => setShowTechDetails((s) => !s)}
                  className="text-xs font-mono font-bold inline-flex items-center gap-1.5 hover:underline"
                  style={{ color: 'var(--fs-cyan)' }}
                >
                  {showTechDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  <span>{showTechDetails ? 'Hide Detailed Trace' : 'Show Detailed Cryptographic Trace'}</span>
                </button>
                {showTechDetails && (
                  <div className="mt-3 p-4 rounded-xl fs-surface-2 font-mono text-[11px] space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <span className="fs-text-subtle">Job ID:</span> {resultCard.job_id || '—'}
                      </div>
                      <div>
                        <span className="fs-text-subtle">Reference ID:</span> {resultCard.reference_id || 'None'}
                      </div>
                      <div>
                        <span className="fs-text-subtle">First Failed Frame:</span>{' '}
                        {resultCard.first_affected_frame ? `#${resultCard.first_affected_frame}` : 'None'}
                      </div>
                    </div>
                    {(resultCard.verification_report?.violations || resultCard.violations || []).length > 0 && (
                      <div className="space-y-1.5 pt-2 border-t fs-divider max-h-52 overflow-y-auto pr-1">
                        <div className="font-bold">
                          Recorded Violations (
                          {(resultCard.verification_report?.violations || resultCard.violations).length}):
                        </div>
                        {(resultCard.verification_report?.violations || resultCard.violations)
                          .slice(0, 25)
                          .map((v, i) => (
                            <div
                              key={i}
                              className="p-2 rounded-lg border text-[11px]"
                              style={{
                                backgroundColor: 'var(--fs-surface)',
                                borderColor: 'var(--fs-error-border)',
                              }}
                            >
                              <span className="font-bold" style={{ color: 'var(--fs-red)' }}>
                                [{v.violation_type}]
                              </span>{' '}
                              Frame #{v.frame_id}: {v.message}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </DashboardPanel>
        </motion.div>
      )}

      {/* Main 2-Column Investigation Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Streaming Upload & Video Preview (6 cols) */}
        <div className="xl:col-span-6 space-y-5 min-w-0">
          <DashboardPanel
            title="Step 1 — Evidence File Upload"
            subtitle="MP4, MOV, AVI streamed cleanly via multipart upload (no full-file RAM buffering)"
            icon={Upload}
            actions={
              uploadedVideos.length > 0 && (
                <select
                  value={activeVideo?.upload_id || ''}
                  disabled={uploading || isRunning}
                  onChange={(e) => {
                    const found = uploadedVideos.find((v) => v.upload_id === e.target.value);
                    setSelectedVideo(found || null);
                    setResultCard(null);
                    setUploadError(null);
                    setAnalysisError(null);
                    setDuplicateNotice(null);
                  }}
                  aria-label="Select previously uploaded video"
                  className="fs-input max-w-[215px]"
                >
                  {uploadedVideos.map((v) => (
                    <option key={v.upload_id} value={v.upload_id}>
                      {v.filename} ({v.width}×{v.height})
                    </option>
                  ))}
                </select>
              )
            }
          >
            <div className="space-y-4">
              {/* Drag & Drop Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!uploading && !isRunning) setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className="rounded-2xl border-2 border-dashed p-6 text-center transition-colors"
                style={{
                  backgroundColor: isDragging ? 'var(--fs-accent-soft)' : 'var(--fs-surface-2)',
                  borderColor: isDragging ? 'var(--fs-cyan)' : 'var(--fs-border-strong)',
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".mp4,.mov,.avi,.mkv,.webm,video/*"
                  className="hidden"
                  onChange={(e) => handleFileSelected(e.target.files?.[0])}
                />
                <div
                  className="w-11 h-11 rounded-2xl border mx-auto mb-3 flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-border)',
                  }}
                >
                  <Upload className="w-5 h-5" style={{ color: 'var(--fs-cyan)' }} />
                </div>
                <div className="font-display font-semibold text-sm">
                  {uploading ? 'Streaming Evidence File to Disk...' : 'Drop MP4, MOV, or AVI Evidence Video'}
                </div>
                <p className="text-xs font-mono fs-text-muted mt-1">
                  Files stream chunk-by-chunk up to 2 GB with SHA-256 container digesting.
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading || isRunning}
                    className="px-4 py-2 rounded-xl font-mono font-bold text-xs text-white dark:text-[#0B0D12] transition hover:brightness-110 disabled:opacity-45 fs-touch-target"
                    style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                  >
                    {uploading
                      ? `Uploading ${uploadStats.percent}%...`
                      : activeVideo
                      ? 'Upload Another Video'
                      : 'Select Video File'}
                  </button>
                  {uploading && (
                    <button
                      type="button"
                      onClick={handleCancelUpload}
                      className="px-3.5 py-2 rounded-xl text-white font-mono font-bold text-xs inline-flex items-center gap-1.5 transition hover:brightness-110 fs-touch-target"
                      style={{ backgroundColor: 'var(--fs-red)' }}
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>Cancel Upload</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Real Byte-Level Upload Progress Bar */}
              {uploading && (
                <div className="p-3.5 rounded-xl border fs-surface-2 space-y-2 font-mono text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">
                      {pendingClientMeta?.name || 'Uploading video...'}
                    </span>
                    <span style={{ color: 'var(--fs-cyan)' }} className="font-bold shrink-0">
                      {uploadStats.percent}% ({formatBytes(uploadStats.loaded)} / {formatBytes(uploadStats.total)})
                    </span>
                  </div>
                  <div
                    className="h-2 rounded-full overflow-hidden border"
                    style={{ backgroundColor: 'var(--fs-surface)', borderColor: 'var(--fs-border)' }}
                  >
                    <div
                      className="h-full transition-all duration-150"
                      style={{
                        width: `${uploadStats.percent}%`,
                        backgroundImage: 'linear-gradient(90deg, var(--fs-cyan), var(--fs-blue))',
                      }}
                    />
                  </div>
                  {pendingClientMeta && (pendingClientMeta.width || pendingClientMeta.durationSec) && (
                    <div className="text-[11px] fs-text-muted">
                      Detected Client Metadata: {pendingClientMeta.width || '--'}×
                      {pendingClientMeta.height || '--'} · {pendingClientMeta.durationSec ?? '--'}s
                    </div>
                  )}
                </div>
              )}

              {/* Duplicate Upload Prevention Notice */}
              {duplicateNotice && !uploading && (
                <div className="fs-alert-info p-3.5 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <strong>Duplicate File Guard:</strong> "{duplicateNotice.file.name}" (
                    {formatBytes(duplicateNotice.file.size)}) is already uploaded in this session and selected below.
                  </div>
                  <button
                    type="button"
                    onClick={() => handleFileSelected(duplicateNotice.file, { force: true })}
                    className="px-3 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-bold shrink-0"
                  >
                    Re-upload Copy Anyway
                  </button>
                </div>
              )}

              {/* Upload Error with Retry */}
              {uploadError && (
                <div className="fs-alert-danger p-3.5 text-xs font-mono flex flex-wrap items-center justify-between gap-2">
                  <span>{uploadError}</span>
                  {lastFailedFile && (
                    <button
                      type="button"
                      onClick={() => performUpload(lastFailedFile)}
                      className="px-3 py-1 rounded-lg text-white font-bold inline-flex items-center gap-1 shrink-0"
                      style={{ backgroundColor: 'var(--fs-red)' }}
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Retry Upload</span>
                    </button>
                  )}
                </div>
              )}

              {/* Active Uploaded Video Preview & Container Metadata */}
              {activeVideo ? (
                <div className="space-y-3 pt-1">
                  <div className="flex items-center justify-between gap-2 font-mono text-xs">
                    <span className="inline-flex items-center gap-2 font-bold min-w-0">
                      <FileVideo className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-cyan)' }} />
                      <span className="truncate">{activeVideo.filename}</span>
                    </span>
                    <span className="text-[10px] fs-text-subtle shrink-0">{activeVideo.upload_id}</span>
                  </div>

                  <div
                    className="rounded-2xl overflow-hidden bg-black aspect-video flex items-center justify-center border"
                    style={{ borderColor: 'var(--fs-border)' }}
                  >
                    <video
                      key={activeVideo.upload_id}
                      src={api.getVideoStreamUrl(activeVideo.upload_id)}
                      controls
                      preload="metadata"
                      className="w-full h-full object-contain"
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                    <div className="p-2.5 rounded-xl fs-surface-2">
                      <div className="text-[10px] fs-text-subtle uppercase">Resolution</div>
                      <div className="font-bold">
                        {activeVideo.width}×{activeVideo.height}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl fs-surface-2">
                      <div className="text-[10px] fs-text-subtle uppercase">Duration</div>
                      <div className="font-bold">{activeVideo.duration_sec}s</div>
                    </div>
                    <div className="p-2.5 rounded-xl fs-surface-2">
                      <div className="text-[10px] fs-text-subtle uppercase">Container FPS</div>
                      <div className="font-bold">{activeVideo.fps}</div>
                    </div>
                    <div className="p-2.5 rounded-xl fs-surface-2">
                      <div className="text-[10px] fs-text-subtle uppercase">File Size</div>
                      <div className="font-bold">{formatBytes(activeVideo.file_size_bytes)}</div>
                    </div>
                  </div>

                  {activeVideo.file_sha256 && (
                    <ForensicHashField
                      compact
                      label="Original Container SHA-256"
                      value={activeVideo.file_sha256}
                      icon={Hash}
                      tone="cyan"
                    />
                  )}
                </div>
              ) : (
                !uploading && (
                  <EmptyState
                    compact
                    icon={FileVideo}
                    title="No Evidence Video Selected"
                    description="Upload an MP4, MOV, or AVI file above to inspect metadata and run cryptographic verification."
                  />
                )
              )}
            </div>
          </DashboardPanel>
        </div>

        {/* Right: Step 2 Verification Modes + Step 3 Pipeline Execution (6 cols) */}
        <div className="xl:col-span-6 space-y-5 min-w-0">
          <DashboardPanel
            title="Step 2 — Verification Mode & Sampling Parameters"
            subtitle="Explicit cryptographic honesty: unreferenced uploads never falsify originality"
            icon={Key}
          >
            <div className="space-y-4">
              <div className="space-y-2.5" role="radiogroup" aria-label="Verification Mode">
                {MODES.map((m) => {
                  const selected = mode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={isRunning || startingJob}
                      onClick={() => setMode(m.id)}
                      className="w-full text-left p-3.5 rounded-2xl border transition-colors font-mono disabled:opacity-60"
                      style={{
                        backgroundColor: selected ? 'var(--fs-accent-soft)' : 'var(--fs-surface-2)',
                        borderColor: selected ? 'var(--fs-cyan)' : 'var(--fs-border)',
                      }}
                    >
                      <div className="flex items-start gap-2.5">
                        <span
                          className="mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0"
                          style={{
                            borderColor: selected ? 'var(--fs-cyan)' : 'var(--fs-border-strong)',
                          }}
                        >
                          {selected && (
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: 'var(--fs-cyan)' }}
                            />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-bold">{m.title}</span>
                            <span
                              className="text-[9px] px-2 py-0.5 rounded-full border"
                              style={{
                                borderColor: selected ? 'var(--fs-glass-border)' : 'var(--fs-border)',
                                color: selected ? 'var(--fs-cyan)' : 'var(--fs-text-subtle)',
                              }}
                            >
                              {m.tag}
                            </span>
                          </div>
                          <p className="text-[11px] fs-text-muted mt-1 leading-relaxed font-sans">
                            {m.desc}
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {mode === 'inspect_unreferenced' && (
                <div className="fs-alert-warning p-3.5 text-[11px] font-mono leading-relaxed">
                  <strong>Forensic Boundary Notice:</strong> Without an earlier FrameSeal baseline, this inspection analyzes container metadata and visual jump continuity only — it cannot verify historical integrity or physical origin.
                </div>
              )}

              {mode === 'verify_reference' && (
                <div className="p-3.5 rounded-xl fs-surface-2 font-mono text-xs space-y-2">
                  <label htmlFor="fs-trusted-ref" className="font-bold flex items-center gap-1.5">
                    <Key className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                    <span>Trusted Reference Baseline</span>
                  </label>
                  {trustedReferences.length > 0 ? (
                    <select
                      id="fs-trusted-ref"
                      value={referenceId}
                      onChange={(e) => setReferenceId(e.target.value)}
                      disabled={isRunning}
                      className="w-full fs-input"
                    >
                      {trustedReferences.map((r) => (
                        <option key={r.reference_id} value={r.reference_id}>
                          {r.filename} — {r.reference_id} ({r.total_frames} frames)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[11px] fs-text-muted leading-relaxed">
                      No baseline exists in the vault yet. Running verification will return{' '}
                      <strong>AUTHENTICITY UNVERIFIED</strong> with a one-click prompt to create a sealed baseline.
                    </p>
                  )}
                </div>
              )}

              {/* Sampling Controls */}
              <div>
                <button
                  type="button"
                  onClick={() => setShowSampling((s) => !s)}
                  className="text-xs font-mono fs-text-muted hover:text-[var(--fs-cyan)] inline-flex items-center gap-1.5 font-semibold transition-colors"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>
                    Extraction Sampling: {extractFps} FPS (cap {maxFrames} frames)
                  </span>
                  {showSampling ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>

                {showSampling && (
                  <div className="mt-3 p-3.5 rounded-xl fs-surface-2 grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs">
                    <div>
                      <label htmlFor="fs-extract-fps" className="fs-text-muted block mb-1">
                        Sampling Rate (FPS)
                      </label>
                      <input
                        id="fs-extract-fps"
                        type="number"
                        min="0.5"
                        max="15"
                        step="0.5"
                        disabled={isRunning}
                        value={extractFps}
                        onChange={(e) => setExtractFps(e.target.value)}
                        className="w-full fs-input"
                      />
                    </div>
                    <div>
                      <label htmlFor="fs-max-frames" className="fs-text-muted block mb-1">
                        Max Frames (≥15 for CP)
                      </label>
                      <input
                        id="fs-max-frames"
                        type="number"
                        min="1"
                        max="250"
                        disabled={isRunning}
                        value={maxFrames}
                        onChange={(e) => setMaxFrames(e.target.value)}
                        className="w-full fs-input"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Execution CTA + Cancel */}
              <div className="pt-1 flex gap-2.5">
                {!isRunning ? (
                  <button
                    type="button"
                    onClick={() => handleAnalyze()}
                    disabled={!activeVideo || startingJob || uploading}
                    className="flex-1 py-3 rounded-xl font-mono font-bold text-xs flex items-center justify-center gap-2 text-white dark:text-[#0B0D12] transition hover:brightness-110 disabled:opacity-45 fs-touch-target"
                    style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                  >
                    <Play className="w-4 h-4 fill-current" />
                    <span>{startingJob ? 'Starting Analysis Job...' : 'Step 3 — Run Cryptographic Analysis'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleCancelProcessing}
                    className="flex-1 py-3 rounded-xl text-white font-mono font-bold text-xs flex items-center justify-center gap-2 transition hover:brightness-110 fs-touch-target"
                    style={{ backgroundColor: 'var(--fs-red)' }}
                  >
                    <Square className="w-4 h-4 fill-current" />
                    <span>Cancel Processing</span>
                  </button>
                )}
              </div>
            </div>
          </DashboardPanel>

          {/* Processing Pipeline Telemetry */}
          <DashboardPanel
            title="Real-Time Processing Pipeline"
            subtitle={currentProgress?.job_id ? `Job ${currentProgress.job_id}` : '7-stage extraction & verification tracker'}
            icon={Clock}
            status={
              isRunning
                ? { label: `${Math.round(currentProgress?.percent || 0)}%`, tone: 'blue', pulse: true }
                : currentProgress?.status === 'ERROR'
                ? { label: 'ERROR', tone: 'red' }
                : currentProgress?.status === 'COMPLETED'
                ? { label: 'COMPLETE', tone: 'green' }
                : { label: 'IDLE', tone: 'neutral' }
            }
          >
            <div className="space-y-4 font-mono text-xs">
              <div className="p-3.5 rounded-xl fs-surface-2 space-y-2">
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="truncate">
                    {currentProgress?.message ||
                      (activeVideo ? 'Ready — select a verification mode and run analysis.' : 'Upload a video first.')}
                  </span>
                  <span className="shrink-0 font-bold" style={{ color: 'var(--fs-cyan)' }}>
                    {Math.round(currentProgress?.percent || 0)}%
                  </span>
                </div>
                <div
                  className="h-2 rounded-full overflow-hidden border"
                  style={{ backgroundColor: 'var(--fs-surface)', borderColor: 'var(--fs-border)' }}
                >
                  <div
                    className="h-full transition-all duration-300"
                    style={{
                      width: `${currentProgress?.percent || 0}%`,
                      backgroundImage: 'linear-gradient(90deg, var(--fs-blue), var(--fs-cyan))',
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 p-2.5 rounded-xl fs-surface-2">
                {stages.map((st, idx) => {
                  const isDone = st.status === 'done';
                  const isActive = st.status === 'active';
                  return (
                    <div key={st.id} className="flex items-center gap-1.5">
                      <div
                        className="px-2 py-1 rounded-lg border flex items-center gap-1.5 text-[11px]"
                        style={{
                          backgroundColor: isDone
                            ? 'var(--fs-success-bg)'
                            : isActive
                            ? 'var(--fs-info-bg)'
                            : 'transparent',
                          borderColor: isDone
                            ? 'var(--fs-success-border)'
                            : isActive
                            ? 'var(--fs-info-border)'
                            : 'transparent',
                          color: isDone
                            ? 'var(--fs-green)'
                            : isActive
                            ? 'var(--fs-blue)'
                            : 'var(--fs-text-subtle)',
                          fontWeight: isDone || isActive ? 700 : 400,
                        }}
                      >
                        {isDone ? (
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                        ) : isActive ? (
                          <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
                        ) : (
                          <Circle className="w-2.5 h-2.5 shrink-0" />
                        )}
                        <span>{st.label}</span>
                      </div>
                      {idx < stages.length - 1 && (
                        <span className="fs-text-subtle text-[10px] select-none">&rarr;</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </DashboardPanel>
        </div>
      </div>

      {/* Sealed Frame Preview Thumbnails Strip (Lightweight JPEG Thumbnails, never original bytes) */}
      {chainRecords.length > 0 && (
        <DashboardPanel
          title="Recent Sealed Evidence Previews"
          subtitle={`Thumbnail previews for first 16 of ${chainRecords.length} vault frames · Click any frame to inspect in Frame Explorer`}
          icon={Film}
          actions={
            onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('explorer')}
                className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-xs font-mono font-semibold transition-colors"
              >
                Open Full Gallery →
              </button>
            )
          }
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2.5">
            {chainRecords.slice(0, 16).map((rec) => (
              <button
                type="button"
                key={`${rec.sequence_index}-${rec.frame_id}`}
                onClick={() => onInspectFrame?.(rec.frame_id)}
                className="text-left rounded-xl overflow-hidden border fs-surface-2 hover:border-[var(--fs-cyan)] transition-colors"
              >
                <div className="aspect-video bg-black overflow-hidden relative">
                  <img
                    src={api.getFrameThumbnailUrl(rec.frame_id, 'received')}
                    alt={`Thumbnail preview frame ${rec.frame_id}`}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[8px] font-mono text-white/80">
                    THUMB
                  </span>
                </div>
                <div className="px-2 py-1 text-[10px] font-mono flex justify-between items-center">
                  <span className="font-semibold">#{rec.frame_id}</span>
                  {rec.checkpoint_id && (
                    <span className="font-bold" style={{ color: 'var(--fs-blue)' }}>
                      CP{rec.checkpoint_id}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </DashboardPanel>
      )}
    </div>
  );
}

export default VideoAnalysisView;
