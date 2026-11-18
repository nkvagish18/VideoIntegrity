import React, { useState, useRef, useEffect } from 'react';
import {
  Upload,
  Play,
  Square,
  ShieldCheck,
  ShieldAlert,
  HelpCircle,
  FileVideo,
  CheckCircle2,
  Circle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Eye,
  SlidersHorizontal,
  Sparkles,
  Clock,
  Key,
} from 'lucide-react';
import * as api from '../../services/api';

const MODES = [
  {
    id: 'verify_reference',
    title: 'Verify against an existing trusted FrameSeal reference',
    desc: 'Compare this video against a previously sealed FrameSeal baseline to detect altered, missing, inserted, or reordered frames.',
  },
  {
    id: 'create_baseline',
    title: 'Create a new FrameSeal integrity baseline',
    desc: 'Extract frames once, seal each frame with SHA-256 + FS1-LINK hash chaining, and sign automatic Ed25519 checkpoints every 15 frames.',
  },
  {
    id: 'inspect_unreferenced',
    title: 'Inspect a video without a trusted reference',
    desc: 'Examine video metadata and frame continuity without altering the trusted vault. Cannot prove prior originality without a reference.',
  },
];

const DEFAULT_STAGES = [
  { id: 'uploaded', label: 'Video uploaded', status: 'pending' },
  { id: 'metadata', label: 'Video metadata extracted', status: 'pending' },
  { id: 'extracting', label: 'Frames being extracted', status: 'pending' },
  { id: 'hashing', label: 'SHA-256 hashes generated', status: 'pending' },
  { id: 'chain', label: 'Hash chain constructed or checked', status: 'pending' },
  { id: 'completed', label: 'Verification completed', status: 'pending' },
];

export function VideoAnalysisView({
  uploadedVideos,
  trustedReferences,
  uploadProgress,
  setUploadProgress,
  chainRecords,
  initialResult,
  onClearInitialResult,
  onRefreshUploads,
  onHydrate,
  onInspectFrame,
  onNotify,
}) {
  const [selectedVideo, setSelectedVideo] = useState(uploadedVideos?.[0] || null);
  const [mode, setMode] = useState(() =>
    (trustedReferences?.length || 0) > 0 ? 'verify_reference' : 'create_baseline'
  );
  const [referenceId, setReferenceId] = useState(trustedReferences?.[0]?.reference_id || '');
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [startingJob, setStartingJob] = useState(false);
  const [activeJobId, setActiveJobId] = useState(null);
  const [uploadError, setUploadError] = useState(null);

  // Sensible defaults: 2 FPS, 40 frames (can be increased by user)
  const [showSampling, setShowSampling] = useState(false);
  const [extractFps, setExtractFps] = useState(2.0);
  const [maxFrames, setMaxFrames] = useState(40);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [resultCard, setResultCard] = useState(null);
  const fileInputRef = useRef(null);

  const activeVideo = selectedVideo || uploadedVideos?.[0] || null;

  // Keep selected reference synced if references list updates
  useEffect(() => {
    if (!referenceId && trustedReferences && trustedReferences.length > 0) {
      setReferenceId(trustedReferences[0].reference_id);
    }
  }, [trustedReferences, referenceId]);

  // Support "Open Report" navigation from Overview -> Recent Verifications
  useEffect(() => {
    if (initialResult) {
      setResultCard(initialResult);
      setShowTechDetails(false);
      onClearInitialResult?.();
    }
  }, [initialResult, onClearInitialResult]);

  // Sync live WebSocket progress -> final result card ONLY when backend truly finishes
  useEffect(() => {
    if (!uploadProgress) return;
    if (activeVideo && uploadProgress.upload_id !== activeVideo.upload_id) return;
    if (uploadProgress.status === 'COMPLETED' && uploadProgress.result) {
      setResultCard(uploadProgress.result);
      setActiveJobId(null);
    } else if (uploadProgress.status === 'ERROR') {
      setUploadError(uploadProgress.error || 'Video analysis failed.');
      setActiveJobId(null);
    } else if (uploadProgress.status === 'CANCELLED') {
      setActiveJobId(null);
    }
  }, [uploadProgress, activeVideo]);

  // Lightweight fallback polling while a job is actively running (guards against any missed WS message)
  useEffect(() => {
    if (!activeJobId) return;
    const timer = setInterval(async () => {
      try {
        const job = await api.getAnalysisJob(activeJobId);
        if (job) {
          setUploadProgress?.(job);
          if (job.status === 'COMPLETED') {
            setResultCard(job.result || null);
            setActiveJobId(null);
            await onHydrate?.();
          } else if (job.status === 'ERROR' || job.status === 'CANCELLED') {
            if (job.error) setUploadError(job.error);
            setActiveJobId(null);
          }
        }
      } catch {
        // Ignore transient poll errors; WS will continue delivering updates
      }
    }, 900);
    return () => clearInterval(timer);
  }, [activeJobId, onHydrate, setUploadProgress]);

  const currentProgress =
    uploadProgress && activeVideo && uploadProgress.upload_id === activeVideo.upload_id
      ? uploadProgress
      : null;

  const isRunning = Boolean(activeJobId) || currentProgress?.status === 'RUNNING';

  const handleFileSelected = async (file) => {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    setResultCard(null);
    try {
      const uploaded = await api.uploadVideoFile(file);
      setSelectedVideo(uploaded);
      await onRefreshUploads?.();
      onNotify?.({
        variant: 'info',
        title: 'Video Uploaded',
        message: `${uploaded.filename} (${uploaded.width}×${uploaded.height}, ${uploaded.duration_sec}s) ready for analysis.`,
      });
    } catch (err) {
      setUploadError(err.message || 'Video upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileSelected(file);
  };

  const handleAnalyze = async (overrideMode = null) => {
    if (!activeVideo || isRunning || startingJob) return;
    const chosenMode = overrideMode || mode;
    if (overrideMode) setMode(overrideMode);
    setStartingJob(true);
    setUploadError(null);
    setResultCard(null);
    setShowTechDetails(false);
    try {
      const job = await api.analyzeVideo(activeVideo.upload_id, {
        mode: chosenMode,
        reference_id: chosenMode === 'verify_reference' ? referenceId || null : null,
        extract_fps: Number(extractFps),
        max_frames: Number(maxFrames),
        jpeg_quality: 85,
        reset_existing: true,
      });
      setUploadProgress?.(job);
      setActiveJobId(job.job_id);
    } catch (err) {
      setUploadError(err.message || 'Failed to start video analysis.');
    } finally {
      setStartingJob(false);
    }
  };

  const handleCancel = async () => {
    if (!activeVideo) return;
    try {
      await api.cancelExtraction(activeVideo.upload_id);
      setActiveJobId(null);
      await onHydrate?.();
    } catch (err) {
      setUploadError(err.message || 'Failed to cancel analysis.');
    }
  };

  const stages = currentProgress?.stages || (activeVideo
    ? DEFAULT_STAGES.map((s) =>
        s.id === 'uploaded' || s.id === 'metadata' ? { ...s, status: 'done' } : s
      )
    : DEFAULT_STAGES);

  return (
    <div className="space-y-6">
      {/* Guided Workflow Header */}
      <div className="fs-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold uppercase tracking-wider text-sky-600 dark:text-cyan-400">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Guided Video Integrity Workflow</span>
          </div>
          <h2 className="font-display font-bold text-lg mt-0.5">
            Verify a Video in Three Simple Steps
          </h2>
          <p className="text-xs font-mono fs-text-muted mt-0.5">
            Upload a video, choose whether to verify against a trusted baseline or create one, and get an immediate cryptographic verdict.
          </p>
        </div>
        {trustedReferences?.length > 0 && (
          <div className="px-3.5 py-2 rounded-xl fs-surface-2 text-xs font-mono">
            <span className="fs-text-muted">Trusted References in Vault: </span>
            <span className="font-bold text-emerald-700 dark:text-emerald-400">
              {trustedReferences.length}
            </span>
          </div>
        )}
      </div>

      {/* STEP 5 — PROMINENT RESULT CARD (Rendered at top immediately when analysis completes!) */}
      {resultCard && !isRunning && (
        <div
          className={`rounded-2xl border-2 p-6 space-y-5 shadow-md animate-fs-fade ${
            resultCard.verdict === 'INTEGRITY_VERIFIED'
              ? 'fs-alert-success'
              : resultCard.verdict === 'TAMPERING_DETECTED'
              ? 'fs-alert-danger'
              : 'fs-alert-warning'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="p-2.5 rounded-2xl bg-white/70 dark:bg-slate-950/50 border border-current/20 shrink-0">
                {resultCard.verdict === 'INTEGRITY_VERIFIED' ? (
                  <ShieldCheck className="w-7 h-7" />
                ) : resultCard.verdict === 'TAMPERING_DETECTED' ? (
                  <ShieldAlert className="w-7 h-7" />
                ) : (
                  <HelpCircle className="w-7 h-7" />
                )}
              </div>
              <div className="space-y-1">
                <div className="text-[11px] font-mono font-bold uppercase tracking-widest opacity-80">
                  Verification Result • {resultCard.filename}
                </div>
                <h3 className="font-display font-extrabold text-xl sm:text-2xl tracking-tight">
                  {resultCard.verdict === 'INTEGRITY_VERIFIED'
                    ? 'INTEGRITY VERIFIED'
                    : resultCard.verdict === 'TAMPERING_DETECTED'
                    ? 'TAMPERING DETECTED'
                    : 'AUTHENTICITY UNVERIFIED'}
                </h3>
                <p className="text-xs sm:text-sm font-mono opacity-95 max-w-3xl leading-relaxed">
                  {resultCard.summary}
                </p>
              </div>
            </div>

            {/* Primary Result Actions */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {resultCard.verdict === 'TAMPERING_DETECTED' &&
                resultCard.first_affected_frame &&
                onInspectFrame && (
                  <button
                    onClick={() => onInspectFrame(resultCard.first_affected_frame)}
                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-mono font-bold text-xs flex items-center gap-2 shadow-sm transition-colors"
                  >
                    <Eye className="w-4 h-4" />
                    <span>Inspect Affected Frame #{resultCard.first_affected_frame}</span>
                  </button>
                )}

              {resultCard.verdict === 'AUTHENTICITY_UNVERIFIED' && activeVideo && (
                <button
                  onClick={() => handleAnalyze('create_baseline')}
                  className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 dark:bg-cyan-500 dark:hover:bg-cyan-400 text-white dark:text-slate-950 font-mono font-bold text-xs flex items-center gap-2 shadow-sm transition-colors"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Create FrameSeal Integrity Baseline</span>
                </button>
              )}
            </div>
          </div>

          {/* Result Key Metrics Row */}
          {resultCard.verdict === 'INTEGRITY_VERIFIED' && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono text-xs">
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/15">
                <div className="text-[10px] opacity-75">VERIFIED FRAMES</div>
                <div className="text-lg font-bold mt-0.5">
                  {resultCard.verified_frames} / {resultCard.total_frames}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/15">
                <div className="text-[10px] opacity-75">VERIFICATION SCORE</div>
                <div className="text-lg font-bold mt-0.5">
                  {Number(resultCard.verification_percent ?? 100).toFixed(1)}%
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/15">
                <div className="text-[10px] opacity-75">TRUSTED REFERENCE ID</div>
                <div className="font-bold mt-1 truncate" title={resultCard.reference_id || ''}>
                  {resultCard.reference_id || '—'}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/15">
                <div className="text-[10px] opacity-75">SIGNED CHECKPOINTS / TIME</div>
                <div className="font-bold mt-1 flex items-center gap-2">
                  <span>{resultCard.checkpoints_verified || 0} Ed25519</span>
                  <span className="opacity-60">•</span>
                  <span>{(Number(resultCard.duration_ms || 0) / 1000).toFixed(2)}s</span>
                </div>
              </div>
            </div>
          )}

          {resultCard.verdict === 'TAMPERING_DETECTED' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono text-xs">
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/20">
                <div className="text-[10px] opacity-75">FIRST AFFECTED FRAME</div>
                <div className="text-lg font-bold mt-0.5">
                  #{resultCard.first_affected_frame ?? 'N/A'}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/20">
                <div className="text-[10px] opacity-75">AFFECTED FRAMES</div>
                <div className="text-lg font-bold mt-0.5">
                  {resultCard.affected_frames} of {resultCard.total_frames}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/20">
                <div className="text-[10px] opacity-75">REASON DETECTED</div>
                <div className="font-bold mt-1 leading-snug">{resultCard.reason || 'Hash mismatch'}</div>
              </div>
              <div className="p-3.5 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/20">
                <div className="text-[10px] opacity-75">AFFECTED TIMESTAMP (UTC)</div>
                <div className="font-bold mt-1 break-all text-[11px]">
                  {resultCard.affected_timestamp || resultCard.created_at}
                </div>
              </div>
            </div>
          )}

          {resultCard.verdict === 'AUTHENTICITY_UNVERIFIED' && (
            <div className="p-4 rounded-xl bg-white/75 dark:bg-slate-950/50 border border-current/15 font-mono text-xs space-y-1.5">
              <div className="font-bold">Why is authenticity unverified?</div>
              <p className="opacity-90 leading-relaxed">
                FrameSeal proves cryptographic integrity by comparing frames against a trusted reference sealed at capture or baseline time.
                It does not guess originality or claim AI deepfake detection on unknown videos.
              </p>
              {(resultCard.forensic_observations || []).length > 0 && (
                <ul className="pt-2 space-y-1 text-[11px] opacity-85 border-t border-current/15">
                  {resultCard.forensic_observations.map((obs, idx) => (
                    <li key={idx}>• {obs}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Expandable Advanced Cryptographic Details */}
          <div className="pt-2 border-t border-current/15">
            <button
              type="button"
              onClick={() => setShowTechDetails(!showTechDetails)}
              className="text-xs font-mono font-bold inline-flex items-center gap-1.5 hover:underline"
            >
              {showTechDetails ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
              <span>{showTechDetails ? 'Hide Technical Details' : 'View Cryptographic & Job Details'}</span>
            </button>
            {showTechDetails && (
              <div className="mt-3 p-4 rounded-xl bg-white/80 dark:bg-slate-950/65 border border-current/15 font-mono text-[11px] space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <span className="opacity-70">Job ID:</span> {resultCard.job_id}
                  </div>
                  <div>
                    <span className="opacity-70">Reference:</span> {resultCard.reference_id || 'None'}
                  </div>
                  <div>
                    <span className="opacity-70">Duration:</span> {resultCard.duration_ms} ms
                  </div>
                </div>
                {resultCard.trust_note && <p className="opacity-85">{resultCard.trust_note}</p>}
                {(resultCard.violations || []).length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-current/15">
                    <div className="font-bold">Detected Violations ({resultCard.violations.length}):</div>
                    {resultCard.violations.slice(0, 6).map((v, i) => (
                      <div key={i} className="p-2 rounded-lg bg-black/5 dark:bg-white/5">
                        <span className="font-bold">[{v.violation_type}]</span> Frame #{v.frame_id}: {v.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main 2-Column Guided Flow */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left Column: Step 1 (Upload + Preview) */}
        <div className="xl:col-span-6 space-y-5">
          {/* Step 1: Upload Video */}
          <div className="fs-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-sky-600 dark:text-cyan-400">
                <span className="w-5 h-5 rounded-full bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 inline-flex items-center justify-center text-[11px]">
                  1
                </span>
                <span>Step 1 — Upload a Video (MP4, MOV, AVI)</span>
              </div>
              {uploadedVideos.length > 1 && activeVideo && (
                <select
                  value={activeVideo.upload_id}
                  onChange={(e) => {
                    const found = uploadedVideos.find((v) => v.upload_id === e.target.value);
                    setSelectedVideo(found || null);
                    setResultCard(null);
                    setUploadError(null);
                  }}
                  className="text-xs font-mono px-2.5 py-1 fs-input max-w-[210px]"
                >
                  {uploadedVideos.map((v) => (
                    <option key={v.upload_id} value={v.upload_id}>
                      {v.filename} ({v.width}×{v.height})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-2xl border-2 border-dashed p-6 text-center transition-all ${
                isDragging
                  ? 'border-sky-500 dark:border-cyan-400 bg-sky-500/10'
                  : 'fs-surface-2 hover:border-sky-500/50 dark:hover:border-cyan-500/50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".mp4,.mov,.avi,.mkv,.webm,video/*"
                className="hidden"
                onChange={(e) => handleFileSelected(e.target.files?.[0])}
              />
              <Upload className="w-7 h-7 mx-auto text-sky-600 dark:text-cyan-400 mb-2" />
              <p className="text-xs font-mono fs-text-muted">
                Drag & drop MP4, MOV, or AVI here (streamed directly to disk).
              </p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading || isRunning}
                className="mt-3 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 dark:bg-cyan-500 dark:hover:bg-cyan-400 text-white dark:text-slate-950 font-mono font-bold text-xs disabled:opacity-50 transition-colors"
              >
                {uploading ? 'Uploading & Reading Metadata...' : activeVideo ? 'Upload Another Video' : 'Select Video File'}
              </button>
            </div>

            {uploadError && (
              <div className="p-3 fs-alert-danger text-xs font-mono">{uploadError}</div>
            )}

            {/* Selected Video Preview & Metadata */}
            {activeVideo && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center gap-2 font-mono text-xs font-bold">
                  <FileVideo className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
                  <span className="truncate">{activeVideo.filename}</span>
                </div>
                <div className="rounded-xl overflow-hidden bg-slate-950 aspect-video flex items-center justify-center border fs-divider">
                  <video
                    key={activeVideo.upload_id}
                    src={api.getVideoStreamUrl(activeVideo.upload_id)}
                    controls
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
                  <div className="p-2.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">RESOLUTION</div>
                    <div className="font-bold">
                      {activeVideo.width}×{activeVideo.height}
                    </div>
                  </div>
                  <div className="p-2.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">DURATION</div>
                    <div className="font-bold">{activeVideo.duration_sec}s</div>
                  </div>
                  <div className="p-2.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">SOURCE FPS</div>
                    <div className="font-bold">{activeVideo.fps}</div>
                  </div>
                  <div className="p-2.5 fs-surface-2">
                    <div className="text-[10px] fs-text-subtle">SIZE</div>
                    <div className="font-bold">
                      {(activeVideo.file_size_bytes / (1024 * 1024)).toFixed(2)} MB
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Step 2 (Mode), Step 3 (Analyze CTA), Step 4 (Real-Time Progress) */}
        <div className="xl:col-span-6 space-y-5">
          {/* Step 2 & Step 3: Verification Mode + Analyze Video */}
          <div className="fs-card p-5 space-y-4">
            <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-sky-600 dark:text-cyan-400">
              <span className="w-5 h-5 rounded-full bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 inline-flex items-center justify-center text-[11px]">
                2
              </span>
              <span>Step 2 — Select Verification Mode</span>
            </div>

            <div className="space-y-2.5">
              {MODES.map((m) => {
                const selected = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setMode(m.id)}
                    className={`w-full text-left p-3.5 rounded-xl border transition-all font-mono ${
                      selected
                        ? 'bg-sky-500/10 dark:bg-cyan-500/12 border-sky-500 dark:border-cyan-400 ring-1 ring-sky-500/30'
                        : 'fs-surface-2 hover:border-sky-500/40'
                    } disabled:opacity-60`}
                  >
                    <div className="flex items-start gap-2.5">
                      <span
                        className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          selected
                            ? 'border-sky-600 dark:border-cyan-400'
                            : 'border-slate-400 dark:border-slate-600'
                        }`}
                      >
                        {selected && (
                          <span className="w-2 h-2 rounded-full bg-sky-600 dark:bg-cyan-400" />
                        )}
                      </span>
                      <div>
                        <div className="text-xs font-bold">{m.title}</div>
                        <div className="text-[11px] fs-text-muted mt-0.5 leading-relaxed">
                          {m.desc}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Trusted Reference Picker when verifying against a reference */}
            {mode === 'verify_reference' && (
              <div className="p-3.5 fs-surface-2 font-mono text-xs space-y-1.5">
                <label className="font-bold flex items-center gap-1.5">
                  <Key className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                  <span>Trusted Reference Baseline</span>
                </label>
                {trustedReferences && trustedReferences.length > 0 ? (
                  <select
                    value={referenceId}
                    onChange={(e) => setReferenceId(e.target.value)}
                    disabled={isRunning}
                    className="w-full px-3 py-2 fs-input"
                  >
                    {trustedReferences.map((r) => (
                      <option key={r.reference_id} value={r.reference_id}>
                        {r.filename} — {r.reference_id} ({r.total_frames} frames)
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-[11px] fs-text-muted">
                    No trusted reference saved yet. Running verification will report{' '}
                    <strong>AUTHENTICITY UNVERIFIED</strong> with a one-click option to create a baseline.
                  </p>
                )}
              </div>
            )}

            {/* Collapsible Sampling Settings (Default 2 FPS / 40 frames) */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowSampling(!showSampling)}
                className="text-xs font-mono fs-text-muted hover:text-sky-600 dark:hover:text-cyan-400 inline-flex items-center gap-1.5 font-semibold"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>
                  Frame Sampling: {extractFps} FPS (up to {maxFrames} frames)
                </span>
                {showSampling ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {showSampling && (
                <div className="mt-3 p-3.5 fs-surface-2 grid grid-cols-2 gap-3 font-mono text-xs">
                  <div>
                    <label className="fs-text-muted block mb-1">Sampling Rate (FPS)</label>
                    <input
                      type="number"
                      min="0.5"
                      max="15"
                      step="0.5"
                      disabled={isRunning}
                      value={extractFps}
                      onChange={(e) => setExtractFps(e.target.value)}
                      className="w-full px-3 py-1.5 fs-input"
                    />
                  </div>
                  <div>
                    <label className="fs-text-muted block mb-1">Max Frames (≥15 for CP)</label>
                    <input
                      type="number"
                      min="1"
                      max="250"
                      disabled={isRunning}
                      value={maxFrames}
                      onChange={(e) => setMaxFrames(e.target.value)}
                      className="w-full px-3 py-1.5 fs-input"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Step 3: Action Button */}
            <div className="pt-2 flex gap-2">
              {!isRunning ? (
                <button
                  type="button"
                  onClick={() => handleAnalyze()}
                  disabled={!activeVideo || startingJob || uploading}
                  className="flex-1 py-3 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-500 hover:brightness-110 text-white dark:text-slate-950 font-mono font-bold text-xs flex items-center justify-center gap-2 shadow-sm disabled:opacity-45 transition-all"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{startingJob ? 'Starting Analysis Job...' : 'Step 3 — Analyze Video'}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleCancel}
                  className="flex-1 py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-mono font-bold text-xs flex items-center justify-center gap-2 transition-colors"
                >
                  <Square className="w-4 h-4 fill-current" />
                  <span>Cancel Processing</span>
                </button>
              )}
            </div>
          </div>

          {/* Step 4: Real-Time 6-Stage Progress Card */}
          <div className="fs-card p-5 space-y-4 font-mono text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold uppercase tracking-wider text-sky-600 dark:text-cyan-400 flex items-center gap-2">
                <Clock className="w-4 h-4" />
                <span>Real-Time Processing Progress</span>
              </span>
              {currentProgress?.job_id && (
                <span className="text-[10px] fs-text-subtle">Job: {currentProgress.job_id}</span>
              )}
            </div>

            {/* Progress Bar & Human Status Line */}
            <div className="p-3.5 fs-surface-2 space-y-2">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="truncate">
                  {currentProgress?.message ||
                    (activeVideo ? 'Ready — click Analyze Video to begin.' : 'Upload a video to start.')}
                </span>
                <span className="shrink-0 text-sky-700 dark:text-cyan-300">
                  {Math.round(currentProgress?.percent || 0)}%
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-500 to-teal-500 dark:from-cyan-400 dark:to-teal-400 transition-all duration-300"
                  style={{ width: `${currentProgress?.percent || 0}%` }}
                />
              </div>
            </div>

            {/* 6 Stages Checklist */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {stages.map((st) => (
                <div
                  key={st.id}
                  className={`px-3 py-2 rounded-xl border flex items-center gap-2 text-[11px] ${
                    st.status === 'done'
                      ? 'bg-emerald-500/8 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold'
                      : st.status === 'active'
                      ? 'bg-sky-500/10 border-sky-500/40 text-sky-700 dark:text-cyan-300 font-semibold'
                      : 'fs-surface-2 fs-text-subtle'
                  }`}
                >
                  {st.status === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : st.status === 'active' ? (
                    <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Circle className="w-3.5 h-3.5 shrink-0 opacity-50" />
                  )}
                  <span className="truncate">{st.label}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Quick Sealed Thumbnails Strip (uses lightweight /thumbnail endpoint!) */}
      {chainRecords.length > 0 && (
        <div className="fs-card p-5 space-y-3">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="font-bold uppercase tracking-wider">
              Sealed Frame Previews ({chainRecords.length} total — showing first 16)
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2.5">
            {chainRecords.slice(0, 16).map((rec) => (
              <button
                key={`${rec.sequence_index}-${rec.frame_id}`}
                onClick={() => onInspectFrame?.(rec.frame_id)}
                className="text-left rounded-xl overflow-hidden border fs-divider bg-white dark:bg-[#0d172a] hover:border-sky-500/60 dark:hover:border-cyan-400/60 transition-all"
              >
                <div className="aspect-video bg-slate-950 overflow-hidden">
                  <img
                    src={api.getFrameThumbnailUrl(rec.frame_id, 'received')}
                    alt={`Frame ${rec.frame_id}`}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="px-2 py-1 text-[10px] font-mono flex justify-between items-center">
                  <span className="font-semibold">#{rec.frame_id}</span>
                  {rec.checkpoint_id && (
                    <span className="text-violet-600 dark:text-violet-400 font-bold">
                      CP{rec.checkpoint_id}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
