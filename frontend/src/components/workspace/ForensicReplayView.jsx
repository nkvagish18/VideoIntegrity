import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Film,
  Hash,
  KeyRound,
  Layers,
  Link2,
  Pause,
  Play,
  RefreshCw,
  Shield,
  ShieldAlert,
  SkipBack,
  SkipForward,
  Split,
} from 'lucide-react';
import {
  apiConfig,
  compareFrame,
  getFrameThumbnailUrl,
  getReplayIndex,
  listReplaySessions,
} from '../../services/api';
import {
  DashboardPanel,
  EmptyState,
  ForensicHashField,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

const THUMB_WIDTH = 128;
const THUMB_GAP = 10;
const THUMB_STRIDE = THUMB_WIDTH + THUMB_GAP;
const VIRTUAL_OVERSCAN = 6;
const TIMELINE_BUCKETS = 160;

function formatMediaTime(ms) {
  const safeMs = Math.max(0, Number(ms || 0));
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const millis = Math.floor(safeMs % 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function resolveUrl(pathOrUrl) {
  if (!pathOrUrl) return null;
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) return pathOrUrl;
  return `${apiConfig.getBaseUrl()}${pathOrUrl}`;
}

export function ForensicReplayView({
  frames: fallbackFrames = [],
  checkpoints: fallbackCheckpoints = [],
  incidents: fallbackIncidents = [],
  streamState,
  initialTarget = null,
  onClearInitialTarget = null,
  onOpenFrameDetail,
  onNavigate = null,
}) {
  const [sessions, setSessions] = useState([]);
  const [selectedSessionKey, setSelectedSessionKey] = useState('global');
  const [sessionMeta, setSessionMeta] = useState(null);
  const [replayFrames, setReplayFrames] = useState([]);
  const [totalSessionFrames, setTotalSessionFrames] = useState(0);
  const [checkpoints, setCheckpoints] = useState(fallbackCheckpoints);
  const [incidents, setIncidents] = useState(fallbackIncidents);
  const [verification, setVerification] = useState(null);
  const [violationsByFrame, setViolationsByFrame] = useState({});
  const [firstFailedFrameId, setFirstFailedFrameId] = useState(null);
  const [selectedIncidentId, setSelectedIncidentId] = useState(null);
  const [loadingIndex, setLoadingIndex] = useState(false);

  const [activeFrameIndex, setActiveFrameIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [videoDecodeFailed, setVideoDecodeFailed] = useState(false);
  const [videoCurrentMs, setVideoCurrentMs] = useState(0);
  const [videoDurationMs, setVideoDurationMs] = useState(0);

  const [comparisonData, setComparisonData] = useState(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);

  // Virtualized thumbnail strip geometry
  const [stripScrollLeft, setStripScrollLeft] = useState(0);
  const [stripViewportWidth, setStripViewportWidth] = useState(800);

  const videoRef = useRef(null);
  const filmstripRef = useRef(null);
  const playTimerRef = useRef(null);
  const lastVideoSeekRef = useRef(0);
  const pendingTargetFrameIdRef = useRef(null);

  const refreshSessionsList = useCallback(async () => {
    try {
      const res = await listReplaySessions();
      const list = res?.sessions || [];
      setSessions(list);
      setSelectedSessionKey((prev) => {
        if (prev && list.some((s) => s.key === prev)) return prev;
        const firstUpload = list.find((s) => s.kind === 'upload' && s.frame_count > 0);
        return firstUpload ? firstUpload.key : list[0]?.key || 'global';
      });
    } catch {
      // Offline fallback handled cleanly by props
    }
  }, []);

  useEffect(() => {
    refreshSessionsList();
  }, [refreshSessionsList, fallbackFrames.length, streamState?.active_tamper_count]);

  // Honor navigation targets coming from Video Analysis or Frame Explorer
  useEffect(() => {
    if (!initialTarget) return;
    if (initialTarget.frameId != null) {
      pendingTargetFrameIdRef.current = Number(initialTarget.frameId);
    }
    if (sessions.length > 0) {
      let match = null;
      if (initialTarget.uploadId) {
        match = sessions.find((s) => s.key === `upload:${initialTarget.uploadId}` || s.upload_id === initialTarget.uploadId);
      }
      if (!match && initialTarget.sessionId) {
        match = sessions.find((s) => s.session_id === initialTarget.sessionId);
      }
      if (!match && initialTarget.sourceId) {
        match = sessions.find((s) => s.source_id === initialTarget.sourceId);
      }
      if (match) {
        setIsPlaying(false);
        setSelectedSessionKey(match.key);
      } else if (sessions.some((s) => s.key === 'global')) {
        setIsPlaying(false);
        setSelectedSessionKey('global');
      }
    }
    onClearInitialTarget?.();
  }, [initialTarget, onClearInitialTarget, sessions]);

  const activeSessionOption = useMemo(
    () => sessions.find((s) => s.key === selectedSessionKey) || null,
    [sessions, selectedSessionKey]
  );

  // Load synchronized paginated replay index (background chunked above 500 frames)
  const loadReplaySession = useCallback(async () => {
    setLoadingIndex(true);
    setVideoDecodeFailed(false);
    try {
      const query = {
        source_id: activeSessionOption?.source_id || null,
        session_id: activeSessionOption?.session_id || null,
        upload_id: activeSessionOption?.upload_id || null,
        limit: 500,
        offset: 0,
        verify: true,
      };
      const firstPage = await getReplayIndex(query);
      let accumulated = [...(firstPage.frames || [])];
      const total = Number(firstPage.pagination?.total ?? accumulated.length);

      setSessionMeta(firstPage.session || null);
      setTotalSessionFrames(total);
      setReplayFrames(accumulated);
      setCheckpoints(firstPage.checkpoints || []);
      setIncidents(firstPage.incidents || []);
      setVerification(firstPage.verification || null);
      setViolationsByFrame(firstPage.violations_by_frame || {});
      setFirstFailedFrameId(firstPage.first_failed_frame_id ?? null);
      setActiveFrameIndex((prev) => (prev < accumulated.length ? prev : 0));

      let nextOffset = accumulated.length;
      while (nextOffset < total) {
        const nextPage = await getReplayIndex({
          ...query,
          limit: 500,
          offset: nextOffset,
          verify: false,
        });
        const chunk = nextPage.frames || [];
        if (chunk.length === 0) break;
        accumulated = [...accumulated, ...chunk];
        nextOffset += chunk.length;
        setReplayFrames(accumulated);
      }
    } catch (err) {
      console.warn('Replay index fallback to props:', err);
      const t0 = fallbackFrames[0]?.timestamp ? Date.parse(fallbackFrames[0].timestamp) : 0;
      const mapped = fallbackFrames.map((f, i) => ({
        ...f,
        media_timestamp_ms:
          f.media_timestamp_ms ??
          (f.timestamp && t0 ? Math.max(0, Date.parse(f.timestamp) - t0) : i * 500),
      }));
      setReplayFrames(mapped);
      setTotalSessionFrames(mapped.length);
      setCheckpoints(fallbackCheckpoints);
      setIncidents(fallbackIncidents);
    } finally {
      setLoadingIndex(false);
    }
  }, [activeSessionOption, fallbackFrames, fallbackCheckpoints, fallbackIncidents]);

  useEffect(() => {
    loadReplaySession();
  }, [
    loadReplaySession,
    streamState?.active_tamper_count,
    streamState?.tamper_active,
  ]);

  // Measure horizontal virtualized filmstrip container
  useEffect(() => {
    const el = filmstripRef.current;
    if (!el) return undefined;
    const measure = () => setStripViewportWidth(el.clientWidth || 800);
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  const totalFrames = replayFrames.length;
  const currentFrame = replayFrames[activeFrameIndex] || replayFrames[0] || null;
  const hasPlayableVideo = Boolean(sessionMeta?.video_stream_url && !videoDecodeFailed);
  const videoStreamSrc = resolveUrl(sessionMeta?.video_stream_url);

  const effectiveDurationMs = useMemo(() => {
    if (videoDurationMs > 0) return videoDurationMs;
    const lastMs = replayFrames[replayFrames.length - 1]?.media_timestamp_ms || 0;
    const metaDurMs = (sessionMeta?.duration_sec || 0) * 1000;
    return Math.max(lastMs, metaDurMs, 1);
  }, [videoDurationMs, replayFrames, sessionMeta?.duration_sec]);

  // Fetch cryptographic diff for current active frame
  useEffect(() => {
    if (!currentFrame?.frame_id) {
      setComparisonData(null);
      return undefined;
    }
    let active = true;
    setComparisonLoading(true);
    compareFrame(currentFrame.frame_id)
      .then((data) => {
        if (active) setComparisonData(data);
      })
      .catch(() => {
        if (active) setComparisonData(null);
      })
      .finally(() => {
        if (active) setComparisonLoading(false);
      });
    return () => {
      active = false;
    };
  }, [currentFrame?.frame_id, streamState?.active_tamper_count]);

  const jumpToFrame = useCallback(
    (idx, { seekVideo = true, pause = false } = {}) => {
      if (totalFrames === 0) return;
      const clamped = Math.max(0, Math.min(totalFrames - 1, idx));
      setActiveFrameIndex(clamped);
      if (pause) {
        setIsPlaying(false);
        if (videoRef.current && !videoRef.current.paused) {
          videoRef.current.pause();
        }
      }
      const target = replayFrames[clamped];
      if (target) {
        const ms = Number(target.media_timestamp_ms || 0);
        setVideoCurrentMs(ms);
        if (seekVideo && videoRef.current && hasPlayableVideo) {
          lastVideoSeekRef.current = Date.now();
          try {
            videoRef.current.currentTime = ms / 1000.0;
          } catch {
            // Seek deferred until metadata loads
          }
        }
      }
    },
    [totalFrames, replayFrames, hasPlayableVideo]
  );

  const jumpToFrameId = useCallback(
    (fid) => {
      const idx = replayFrames.findIndex((f) => Number(f.frame_id) === Number(fid));
      if (idx !== -1) {
        jumpToFrame(idx, { seekVideo: true, pause: true });
        return true;
      }
      return false;
    },
    [replayFrames, jumpToFrame]
  );

  // Resolve pending initialTarget frameId once replayFrames arrive
  useEffect(() => {
    const targetFid = pendingTargetFrameIdRef.current;
    if (targetFid == null || replayFrames.length === 0) return;
    if (jumpToFrameId(targetFid)) {
      pendingTargetFrameIdRef.current = null;
    }
  }, [replayFrames, jumpToFrameId]);

  // Smooth horizontal virtualized strip scroll centering
  useEffect(() => {
    const el = filmstripRef.current;
    if (!el || totalFrames === 0) return;
    const targetLeft = activeFrameIndex * THUMB_STRIDE;
    const viewStart = el.scrollLeft;
    const viewEnd = viewStart + stripViewportWidth;
    if (targetLeft < viewStart + 40 || targetLeft + THUMB_WIDTH > viewEnd - 40) {
      const centered = Math.max(0, targetLeft - stripViewportWidth / 2 + THUMB_WIDTH / 2);
      el.scrollTo({ left: centered, behavior: isPlaying ? 'auto' : 'smooth' });
    }
  }, [activeFrameIndex, totalFrames, stripViewportWidth, isPlaying]);

  // Sealed-frame stepping timer when session has no MP4 video stream
  useEffect(() => {
    if (!isPlaying || hasPlayableVideo) {
      if (playTimerRef.current) clearInterval(playTimerRef.current);
      return undefined;
    }
    const fps = Math.max(0.5, Math.min(12, sessionMeta?.fps || 2.0));
    const intervalMs = Math.max(80, Math.round((1000 / fps) / playbackSpeed));
    playTimerRef.current = setInterval(() => {
      setActiveFrameIndex((prev) => {
        if (prev >= totalFrames - 1) {
          setIsPlaying(false);
          return prev;
        }
        const nxt = prev + 1;
        setVideoCurrentMs(Number(replayFrames[nxt]?.media_timestamp_ms || 0));
        return nxt;
      });
    }, intervalMs);

    return () => {
      if (playTimerRef.current) clearInterval(playTimerRef.current);
    };
  }, [isPlaying, hasPlayableVideo, playbackSpeed, totalFrames, sessionMeta?.fps, replayFrames]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  const handleVideoTimeUpdate = () => {
    if (!videoRef.current || totalFrames === 0) return;
    if (Date.now() - lastVideoSeekRef.current < 120) return;
    const curMs = (videoRef.current.currentTime || 0) * 1000.0;
    setVideoCurrentMs(curMs);
    let lo = 0;
    let hi = totalFrames - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((replayFrames[mid]?.media_timestamp_ms || 0) < curMs) lo = mid + 1;
      else hi = mid;
    }
    const candA = lo;
    const candB = Math.max(0, lo - 1);
    const diffA = Math.abs((replayFrames[candA]?.media_timestamp_ms || 0) - curMs);
    const diffB = Math.abs((replayFrames[candB]?.media_timestamp_ms || 0) - curMs);
    setActiveFrameIndex(diffB <= diffA ? candB : candA);
  };

  const togglePlayPause = useCallback(async () => {
    if (hasPlayableVideo && videoRef.current) {
      if (videoRef.current.paused) {
        if (activeFrameIndex >= totalFrames - 1) {
          videoRef.current.currentTime = 0;
          setActiveFrameIndex(0);
        }
        try {
          await videoRef.current.play();
          setIsPlaying(true);
        } catch {
          setIsPlaying(true);
          setVideoDecodeFailed(true);
        }
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    if (!isPlaying && activeFrameIndex >= totalFrames - 1) {
      jumpToFrame(0, { seekVideo: false });
    }
    setIsPlaying((p) => !p);
  }, [activeFrameIndex, hasPlayableVideo, isPlaying, jumpToFrame, totalFrames]);

  const jumpToFirstFailedFrame = () => {
    const targetFid = firstFailedFrameId ?? replayFrames.find((f) => f.is_compromised)?.frame_id;
    if (targetFid != null) {
      jumpToFrameId(targetFid);
    }
  };

  // Frame-by-frame keyboard shortcuts (ignored when focus is inside inputs/selects)
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        jumpToFrame(activeFrameIndex - 1, { seekVideo: true, pause: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        jumpToFrame(activeFrameIndex + 1, { seekVideo: true, pause: true });
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeFrameIndex, jumpToFrame, togglePlayPause]);

  // Distinct lookup sets for Normal vs Checkpoint vs Incident vs First Failed frame
  const incidentFrameIds = useMemo(() => {
    const set = new Set();
    incidents.forEach((inc) => {
      if (inc.frame_id != null) set.add(Number(inc.frame_id));
    });
    return set;
  }, [incidents]);

  const checkpointEndSet = useMemo(() => {
    const set = new Set();
    checkpoints.forEach((cp) => {
      if (cp.end_frame_id != null) set.add(Number(cp.end_frame_id));
    });
    return set;
  }, [checkpoints]);

  const frameIndexById = useMemo(() => {
    const m = new Map();
    replayFrames.forEach((f, idx) => m.set(Number(f.frame_id), idx));
    return m;
  }, [replayFrames]);

  // Virtualization slice
  const virtualStartIdx = Math.max(0, Math.floor(stripScrollLeft / THUMB_STRIDE) - VIRTUAL_OVERSCAN);
  const virtualEndIdx = Math.min(
    Math.max(0, totalFrames - 1),
    Math.ceil((stripScrollLeft + stripViewportWidth) / THUMB_STRIDE) + VIRTUAL_OVERSCAN
  );
  const visibleFrames = totalFrames > 0 ? replayFrames.slice(virtualStartIdx, virtualEndIdx + 1) : [];

  // Bucketed horizontal scrubber distinguishing Normal / Checkpoint / Incident / First Failed
  const timelineBuckets = useMemo(() => {
    if (totalFrames === 0) return [];
    const bucketCount = Math.min(totalFrames, TIMELINE_BUCKETS);
    const out = [];
    for (let b = 0; b < bucketCount; b++) {
      const start = Math.floor((b * totalFrames) / bucketCount);
      const end = Math.max(start + 1, Math.floor(((b + 1) * totalFrames) / bucketCount));
      let hasFirstFailed = false;
      let hasCompromised = false;
      let hasCheckpoint = false;
      for (let i = start; i < end; i++) {
        const f = replayFrames[i];
        const fid = Number(f?.frame_id);
        if (firstFailedFrameId != null && fid === Number(firstFailedFrameId)) {
          hasFirstFailed = true;
        }
        if (f?.is_compromised || incidentFrameIds.has(fid)) {
          hasCompromised = true;
        }
        if (checkpointEndSet.has(fid)) {
          hasCheckpoint = true;
        }
      }
      const midIdx = Math.floor((start + end - 1) / 2);
      out.push({
        bucketIndex: b,
        start,
        end,
        midIdx,
        hasFirstFailed,
        hasCompromised,
        hasCheckpoint,
      });
    }
    return out;
  }, [checkpointEndSet, firstFailedFrameId, incidentFrameIds, replayFrames, totalFrames]);

  const activeViolations = currentFrame ? violationsByFrame[String(currentFrame.frame_id)] || [] : [];
  const isFirstFailedNow =
    firstFailedFrameId != null && currentFrame && Number(currentFrame.frame_id) === Number(firstFailedFrameId);
  const isCurrentCompromised = Boolean(
    currentFrame?.is_compromised ||
      activeViolations.length > 0 ||
      comparisonData?.verification_result === 'MISMATCH_DETECTED'
  );
  const isCurrentIncident = currentFrame && incidentFrameIds.has(Number(currentFrame.frame_id));

  const cpForCurrentFrame = useMemo(() => {
    if (!currentFrame) return null;
    if (currentFrame.checkpoint_id) {
      return checkpoints.find((c) => c.checkpoint_number === currentFrame.checkpoint_id) || null;
    }
    return (
      checkpoints.find(
        (c) => currentFrame.frame_id >= c.start_frame_id && currentFrame.frame_id <= c.end_frame_id
      ) || null
    );
  }, [checkpoints, currentFrame]);

  const chainVerificationBadge = useMemo(() => {
    if (totalFrames === 0) return { label: 'NO FRAMES', tone: 'neutral', pulse: false };
    if (!verification) return { label: 'UNVERIFIED', tone: 'amber', pulse: false };
    if (verification.is_valid) return { label: 'CHAIN VERIFIED INTACT', tone: 'green', pulse: false };
    return { label: 'CHAIN COMPROMISED', tone: 'red', pulse: true };
  }, [totalFrames, verification]);

  const origImgSrc =
    resolveUrl(comparisonData?.original_image_url) ||
    (comparisonData?.original_image_base64 ? `data:image/jpeg;base64,${comparisonData.original_image_base64}` : null);
  const recvImgSrc =
    resolveUrl(comparisonData?.received_image_url) ||
    (comparisonData?.received_image_base64 ? `data:image/jpeg;base64,${comparisonData.received_image_base64}` : null);

  return (
    <div className="space-y-6">
      {/* Header */}
      <SectionHeader
        eyebrow="EVIDENCE INVESTIGATION · FORENSIC REPLAY"
        icon={Film}
        title="Synchronized Video Playback & Chain Timeline"
        description="Replay original uploaded video alongside sealed frames, incident alerts, Ed25519 checkpoint pins, and side-by-side SHA-256 verification."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusIndicator
              label={chainVerificationBadge.label}
              tone={chainVerificationBadge.tone}
              pulse={chainVerificationBadge.pulse}
            />

            <select
              value={selectedSessionKey}
              onChange={(e) => {
                setIsPlaying(false);
                setSelectedSessionKey(e.target.value);
              }}
              aria-label="Select Replay Session"
              className="fs-input min-w-[220px]"
            >
              {sessions.length === 0 ? (
                <option value="global">Active Chain Vault ({totalFrames} frames)</option>
              ) : (
                sessions.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label} ({s.frame_count}f)
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={loadReplaySession}
              disabled={loadingIndex}
              className="p-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors fs-touch-target flex items-center justify-center"
              title="Reload Replay Session"
              aria-label="Reload Replay Session"
            >
              <RefreshCw className={`w-4 h-4 ${loadingIndex ? 'animate-spin' : ''}`} />
            </button>

            {firstFailedFrameId && (
              <button
                type="button"
                onClick={jumpToFirstFailedFrame}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-bold text-white rounded-xl transition hover:brightness-110 fs-touch-target"
                style={{ backgroundColor: 'var(--fs-red)' }}
              >
                <ShieldAlert className="w-4 h-4" />
                <span>First Failed Frame (#{firstFailedFrameId})</span>
              </button>
            )}
          </div>
        }
      />

      {/* Main Split: Synchronized Player (Left) & Cryptographic Diff Inspector (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Video / Playhead Viewport & Transport Controls (6 cols) */}
        <div className="xl:col-span-6 min-w-0">
          <DashboardPanel
            title={hasPlayableVideo ? 'Original Container Playback + Frame Sync' : 'Sealed Frame Sequence Playhead'}
            subtitle={`Playhead #${currentFrame?.frame_id ?? '--'} · Frame ${totalFrames ? activeFrameIndex + 1 : 0} of ${totalFrames} · ${formatMediaTime(
              videoCurrentMs || currentFrame?.media_timestamp_ms
            )}`}
            icon={Film}
            padding="none"
            status={
              currentFrame
                ? isFirstFailedNow
                  ? { label: `FIRST FAIL #${currentFrame.frame_id}`, tone: 'red', pulse: true }
                  : isCurrentCompromised
                  ? { label: 'COMPROMISED', tone: 'red', pulse: true }
                  : isCurrentIncident
                  ? { label: 'INCIDENT PIN', tone: 'amber', pulse: false }
                  : cpForCurrentFrame && cpForCurrentFrame.end_frame_id === currentFrame.frame_id
                  ? { label: `CP #${cpForCurrentFrame.checkpoint_number}`, tone: 'blue', pulse: false }
                  : { label: 'VERIFIED NORMAL', tone: 'green', pulse: false }
                : { label: 'NO FRAMES', tone: 'neutral' }
            }
          >
            {/* 16:9 Media Surface */}
            <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
              {hasPlayableVideo && videoStreamSrc ? (
                <video
                  ref={videoRef}
                  src={videoStreamSrc}
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={() => {
                    if (videoRef.current?.duration && Number.isFinite(videoRef.current.duration)) {
                      setVideoDurationMs(videoRef.current.duration * 1000);
                    }
                  }}
                  onTimeUpdate={handleVideoTimeUpdate}
                  onEnded={() => setIsPlaying(false)}
                  onError={() => setVideoDecodeFailed(true)}
                  className="w-full h-full object-contain"
                />
              ) : currentFrame?.frame_id ? (
                <img
                  src={
                    resolveUrl(currentFrame.original_image_url) ||
                    resolveUrl(currentFrame.thumbnail_url) ||
                    getFrameThumbnailUrl(currentFrame.frame_id, 'original')
                  }
                  alt={`Playhead frame #${currentFrame.frame_id}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="p-8 text-center font-mono text-xs fs-text-muted max-w-sm">
                  No sealed frames available in this session. Seal frames in Live Monitor or Video Analysis to begin replay.
                </div>
              )}

              {/* Perimeter Playhead Marker Pill */}
              {currentFrame && (
                <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className="px-2.5 py-1 rounded-lg fs-glass font-semibold">
                    {hasPlayableVideo ? 'ORIGINAL STREAM' : 'SEALED FRAME STEPPING'} ·{' '}
                    {formatMediaTime(videoCurrentMs || currentFrame?.media_timestamp_ms)}
                  </span>
                  {cpForCurrentFrame && cpForCurrentFrame.end_frame_id === currentFrame.frame_id && (
                    <span
                      className="px-2.5 py-1 rounded-lg text-[10px] font-bold text-white"
                      style={{ backgroundColor: 'var(--fs-blue)' }}
                    >
                      ED25519 CP #{cpForCurrentFrame.checkpoint_number}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Frame-by-Frame Transport & Speed Controls */}
            <div className="p-4 border-t fs-divider flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => jumpToFrame(0, { seekVideo: true, pause: true })}
                  disabled={activeFrameIndex <= 0}
                  className="p-2 rounded-xl fs-surface-2 disabled:opacity-35 hover:border-[var(--fs-card-hover-border)] transition-colors"
                  title="Jump to first frame"
                  aria-label="First frame"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpToFrame(activeFrameIndex - 1, { seekVideo: true, pause: true })}
                  disabled={activeFrameIndex <= 0}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl fs-surface-2 disabled:opacity-35 hover:border-[var(--fs-card-hover-border)] text-xs font-mono transition-colors"
                  title="Previous frame (Left Arrow)"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Prev</span>
                </button>

                <button
                  type="button"
                  onClick={togglePlayPause}
                  disabled={totalFrames === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono font-bold text-white dark:text-[#0B0D12] disabled:opacity-40 rounded-xl transition hover:brightness-110 fs-touch-target"
                  style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  <span>{isPlaying ? 'Pause' : hasPlayableVideo ? 'Play Video' : 'Step Play'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => jumpToFrame(activeFrameIndex + 1, { seekVideo: true, pause: true })}
                  disabled={activeFrameIndex >= totalFrames - 1}
                  className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl fs-surface-2 disabled:opacity-35 hover:border-[var(--fs-card-hover-border)] text-xs font-mono transition-colors"
                  title="Next frame (Right Arrow)"
                >
                  <span>Next</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => jumpToFrame(totalFrames - 1, { seekVideo: true, pause: true })}
                  disabled={activeFrameIndex >= totalFrames - 1}
                  className="p-2 rounded-xl fs-surface-2 disabled:opacity-35 hover:border-[var(--fs-card-hover-border)] transition-colors"
                  title="Jump to last frame"
                  aria-label="Last frame"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              </div>

              {/* Speed Controls */}
              <div
                className="flex items-center gap-1 p-1 rounded-xl border"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                {[0.25, 0.5, 1, 2].map((spd) => {
                  const active = playbackSpeed === spd;
                  return (
                    <button
                      type="button"
                      key={spd}
                      onClick={() => setPlaybackSpeed(spd)}
                      className="px-2.5 py-1 text-[11px] font-mono rounded-lg transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--fs-cyan)' : 'transparent',
                        color: active ? '#0B0D12' : 'var(--fs-text-muted)',
                        fontWeight: active ? 700 : 500,
                      }}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            </div>
          </DashboardPanel>
        </div>

        {/* Cryptographic Comparison & Current Frame Metadata (6 cols) */}
        <div className="xl:col-span-6 min-w-0">
          <DashboardPanel
            title="Playhead Evidence Comparator & Metadata"
            subtitle="Original vault bytes vs. active channel bytes and FS1-LINK chain status"
            icon={Split}
            glow={isCurrentCompromised ? 'red' : 'none'}
            status={
              comparisonData
                ? comparisonData.verification_result === 'MISMATCH_DETECTED' || isCurrentCompromised
                  ? { label: 'MISMATCH / VIOLATION', tone: 'red', pulse: true }
                  : { label: 'BYTES & HASH VERIFIED', tone: 'green', pulse: false }
                : { label: 'SELECT FRAME', tone: 'neutral' }
            }
            actions={
              currentFrame && (
                <div className="flex items-center gap-1.5">
                  {onOpenFrameDetail && (
                    <button
                      type="button"
                      onClick={() => onOpenFrameDetail(currentFrame)}
                      className="px-2.5 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                      <span>Open in Explorer</span>
                    </button>
                  )}
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('reports')}
                      className="px-2.5 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1"
                    >
                      <FileText className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                      <span>Reports</span>
                    </button>
                  )}
                </div>
              )
            }
          >
            <div className="space-y-4">
              {comparisonLoading ? (
                <div className="flex flex-col items-center justify-center h-44 space-y-2 fs-text-muted text-xs font-mono">
                  <RefreshCw className="w-6 h-6 animate-spin" style={{ color: 'var(--fs-cyan)' }} />
                  <p>Verifying vault bytes and recomputing SHA-256 / dHash diff...</p>
                </div>
              ) : comparisonData ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-mono font-bold uppercase fs-text-muted">
                        Original Vault Evidence
                      </div>
                      <div className="aspect-video rounded-xl overflow-hidden border fs-divider bg-black flex items-center justify-center">
                        {origImgSrc ? (
                          <img src={origImgSrc} alt="Original Vault Evidence" className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-[11px] font-mono fs-text-muted px-3 text-center">
                            Absent from vault (injected)
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-[10px] font-mono font-bold uppercase fs-text-muted">
                        Active / Verified Channel
                      </div>
                      <div className="aspect-video rounded-xl overflow-hidden border fs-divider bg-black flex items-center justify-center">
                        {recvImgSrc ? (
                          <img src={recvImgSrc} alt="Active Channel Frame" className="w-full h-full object-contain" />
                        ) : (
                          <span className="text-[11px] font-mono px-3 text-center" style={{ color: 'var(--fs-red)' }}>
                            Missing in active stream
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div
                    className={`p-3 rounded-xl text-xs font-mono ${
                      comparisonData.verification_result === 'MISMATCH_DETECTED' || isCurrentCompromised
                        ? 'fs-alert-danger'
                        : 'fs-alert-success'
                    }`}
                  >
                    <div className="font-bold">
                      {comparisonData.verification_result === 'MISMATCH_DETECTED'
                        ? 'CRYPTOGRAPHIC MISMATCH AT PLAYHEAD'
                        : isCurrentCompromised
                        ? 'FORENSIC SEQUENCE / LINK VIOLATION AT PLAYHEAD'
                        : 'SHA-256 & FS1-LINK VERIFIED INTACT'}
                    </div>
                    <p className="text-[11px] mt-0.5 opacity-95">
                      {comparisonData.mismatch_reason ||
                        activeViolations[0]?.message ||
                        'Immutable vault bytes match recorded SHA-256 fingerprint cleanly.'}
                    </p>
                  </div>
                </>
              ) : (
                <EmptyState
                  compact
                  icon={Split}
                  title="No Frame Selected"
                  description="Pick any frame along the synchronized timeline below to inspect bytes and cryptographic proof."
                />
              )}

              {/* Current Frame Metadata & Copyable Hashes */}
              {currentFrame && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <ForensicHashField
                      compact
                      label="Original SHA-256"
                      value={comparisonData?.original_sha256 || currentFrame.frame_hash}
                      icon={Hash}
                      tone="green"
                    />
                    <ForensicHashField
                      compact
                      label={`Recomputed SHA-256 · dHash Drift ${comparisonData?.dhash_hamming_distance ?? 0}/64`}
                      value={comparisonData?.actual_sha256 || currentFrame.frame_hash}
                      icon={Hash}
                      tone={comparisonData?.tampered ? 'red' : 'cyan'}
                    />
                  </div>

                  <div className="p-3 rounded-xl fs-surface-2 font-mono text-[11px] space-y-1 break-all">
                    <div className="text-[9px] fs-text-subtle uppercase">
                      Chain Link ({currentFrame.chain_protocol || 'FS1-LINK'}
                      {currentFrame.source_id ? ` · ${currentFrame.source_id}` : ''})
                    </div>
                    <div>
                      <span className="fs-text-muted">{currentFrame.previous_hash}</span>
                      <ArrowRight className="inline w-3 h-3 mx-1.5" style={{ color: 'var(--fs-cyan)' }} />
                      <span style={{ color: 'var(--fs-cyan)' }}>{currentFrame.chain_hash}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono">
                    <div className="p-2 rounded-xl fs-surface-2 truncate">
                      <span className="fs-text-subtle block text-[9px] uppercase">UTC Timestamp</span>
                      <span className="font-semibold">
                        {currentFrame.timestamp?.split('T')[1]?.replace('Z', '') || '--'}
                      </span>
                    </div>
                    <div className="p-2 rounded-xl fs-surface-2 truncate">
                      <span className="fs-text-subtle block text-[9px] uppercase">Payload Size</span>
                      <span className="font-semibold">{(Number(currentFrame.byte_size || 0) / 1024).toFixed(1)} KB JPEG</span>
                    </div>
                    <div className="p-2 rounded-xl fs-surface-2 truncate col-span-2 sm:col-span-1">
                      <span className="fs-text-subtle block text-[9px] uppercase">Ed25519 Checkpoint</span>
                      <span className="font-semibold" style={{ color: 'var(--fs-blue)' }}>
                        {cpForCurrentFrame ? `CP #${cpForCurrentFrame.checkpoint_number}` : 'Pending Window'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </DashboardPanel>
        </div>
      </div>

      {/* Interactive Synchronized Timeline & Distinct 4-State Marker Strip */}
      <DashboardPanel
        title="Synchronized Multi-Track Forensic Timeline"
        subtitle={`Virtualized strip (${visibleFrames.length} / ${totalFrames} thumbs mounted) · Total Duration ${formatMediaTime(effectiveDurationMs)}`}
        icon={Clock}
        actions={
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--fs-green)' }} />
              <span>Normal</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--fs-blue)' }} />
              <span>Checkpoint</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--fs-amber)' }} />
              <span>Incident</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: 'var(--fs-red)' }} />
              <span>First Failed</span>
            </span>
          </div>
        }
      >
        <div className="space-y-5">
          {/* Track 1: Incident, Checkpoint & First-Failed Pin Rail */}
          <div
            className="relative h-9 rounded-xl border px-2 flex items-center"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            {checkpoints.map((cp) => {
              const idx = frameIndexById.get(Number(cp.end_frame_id));
              if (idx === undefined) return null;
              const pct = totalFrames > 1 ? (idx / (totalFrames - 1)) * 100 : 0;
              const cpFailed = cp.signature_valid === false || cp.chain_consistent === false;
              return (
                <button
                  type="button"
                  key={`cp-${cp.checkpoint_number}`}
                  onClick={() => jumpToFrameId(cp.end_frame_id)}
                  style={{
                    left: `${Math.min(98, Math.max(2, pct))}%`,
                    backgroundColor: cpFailed ? 'var(--fs-error-bg)' : 'var(--fs-info-bg)',
                    borderColor: cpFailed ? 'var(--fs-error-border)' : 'var(--fs-info-border)',
                    color: cpFailed ? 'var(--fs-red)' : 'var(--fs-blue)',
                  }}
                  className="absolute -translate-x-1/2 p-1 rounded-md border hover:scale-110 transition-transform z-10"
                  title={`Ed25519 Checkpoint #${cp.checkpoint_number} (Frames ${cp.start_frame_id}–${cp.end_frame_id})`}
                >
                  <Shield className="w-3.5 h-3.5" />
                </button>
              );
            })}

            {incidents.map((inc) => {
              if (!inc.frame_id) return null;
              const idx = frameIndexById.get(Number(inc.frame_id));
              if (idx === undefined) return null;
              const pct = totalFrames > 1 ? (idx / (totalFrames - 1)) * 100 : 0;
              const isPrimaryFail =
                firstFailedFrameId != null && Number(inc.frame_id) === Number(firstFailedFrameId);
              return (
                <button
                  type="button"
                  key={`inc-${inc.incident_id}`}
                  onClick={() => {
                    setSelectedIncidentId(inc.incident_id);
                    jumpToFrameId(inc.frame_id);
                  }}
                  style={{
                    left: `${Math.min(98, Math.max(2, pct))}%`,
                    backgroundColor: isPrimaryFail ? 'var(--fs-red)' : 'var(--fs-warning-bg)',
                    borderColor: isPrimaryFail ? 'var(--fs-red)' : 'var(--fs-warning-border)',
                    color: isPrimaryFail ? '#FFFFFF' : 'var(--fs-amber)',
                  }}
                  className={`absolute -translate-x-1/2 p-1 rounded-md border hover:scale-110 transition-transform ${
                    isPrimaryFail ? 'z-30 shadow-md' : 'z-20'
                  }`}
                  title={`${isPrimaryFail ? '[FIRST FAILED] ' : ''}${inc.incident_type} @ Frame #${inc.frame_id}: ${inc.description}`}
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>

          {/* Track 2: Bucketed Horizontal Timeline Scrubber */}
          <div className="space-y-1.5">
            <div
              className="relative h-4 rounded-full overflow-hidden border flex"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              {timelineBuckets.map((b) => {
                let bg = 'var(--fs-green)';
                if (b.hasFirstFailed) bg = 'var(--fs-red)';
                else if (b.hasCompromised) bg = 'var(--fs-amber)';
                else if (b.hasCheckpoint) bg = 'var(--fs-blue)';

                return (
                  <button
                    key={b.bucketIndex}
                    type="button"
                    onClick={() => jumpToFrame(b.midIdx, { seekVideo: true, pause: true })}
                    className="flex-1 h-full transition-opacity hover:opacity-80"
                    style={{ backgroundColor: bg }}
                    title={`Frames ${b.start + 1}–${b.end} (${formatMediaTime(
                      replayFrames[b.midIdx]?.media_timestamp_ms
                    )})`}
                  />
                );
              })}
              {totalFrames > 0 && (
                <div
                  className="pointer-events-none absolute inset-y-0 w-1 bg-white shadow"
                  style={{
                    left: `${totalFrames > 1 ? (activeFrameIndex / (totalFrames - 1)) * 100 : 0}%`,
                  }}
                />
              )}
            </div>
            <div className="flex justify-between text-[10px] font-mono fs-text-subtle">
              <span>00:00.000</span>
              <span>Keyboard: ← / → Step Frame · Space Play/Pause · Click pins or bars to seek</span>
              <span>{formatMediaTime(effectiveDurationMs)}</span>
            </div>
          </div>

          {/* Track 3: Virtualized Thumbnail Filmstrip */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono fs-text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                <span>
                  Windowed Filmstrip · Mounted {visibleFrames.length} / {totalFrames} thumbnails (THUMBNAIL PREVIEW)
                </span>
              </span>
              <span>Click thumbnail to jump synchronized video &amp; hash proof</span>
            </div>

            <div
              ref={filmstripRef}
              onScroll={(e) => setStripScrollLeft(e.currentTarget.scrollLeft)}
              className="relative overflow-x-auto pb-3 pt-1 rounded-xl border px-2"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              data-virtualized-total={totalFrames}
              data-virtualized-mounted={visibleFrames.length}
            >
              {totalFrames === 0 ? (
                <div className="py-6 text-center text-xs font-mono fs-text-muted">
                  No extracted frame thumbnails available in this session.
                </div>
              ) : (
                <div
                  style={{
                    width: `${Math.max(stripViewportWidth - 16, totalFrames * THUMB_STRIDE)}px`,
                    height: '116px',
                    position: 'relative',
                  }}
                >
                  {visibleFrames.map((frame, offsetInSlice) => {
                    const idx = virtualStartIdx + offsetInSlice;
                    const fid = Number(frame.frame_id);
                    const isActive = idx === activeFrameIndex;
                    const isFirstFail = firstFailedFrameId != null && fid === Number(firstFailedFrameId);
                    const isIncidentOrComp = Boolean(frame.is_compromised) || incidentFrameIds.has(fid);
                    const hasCp = checkpointEndSet.has(fid);

                    let borderCol = 'var(--fs-border)';
                    let bgCol = 'var(--fs-surface)';
                    if (isActive) {
                      borderCol = 'var(--fs-cyan)';
                      bgCol = 'var(--fs-accent-soft)';
                    } else if (isFirstFail) {
                      borderCol = 'var(--fs-red)';
                      bgCol = 'var(--fs-error-bg)';
                    } else if (isIncidentOrComp) {
                      borderCol = 'var(--fs-amber)';
                      bgCol = 'var(--fs-warning-bg)';
                    } else if (hasCp) {
                      borderCol = 'var(--fs-blue)';
                    }

                    return (
                      <button
                        type="button"
                        key={`${fid}-${idx}`}
                        onClick={() => jumpToFrame(idx, { seekVideo: true, pause: false })}
                        style={{
                          position: 'absolute',
                          top: '4px',
                          left: `${idx * THUMB_STRIDE}px`,
                          width: `${THUMB_WIDTH}px`,
                          backgroundColor: bgCol,
                          borderColor: borderCol,
                          boxShadow: isFirstFail ? 'var(--fs-glow-red)' : isActive ? 'var(--fs-glow-cyan)' : undefined,
                        }}
                        className={`p-1.5 border-2 rounded-xl text-left transition-colors ${isActive ? 'z-10' : ''}`}
                      >
                        <div className="relative aspect-video rounded-lg overflow-hidden bg-black mb-1">
                          <img
                            src={resolveUrl(frame.thumbnail_url) || getFrameThumbnailUrl(fid)}
                            alt={`Frame #${fid}`}
                            className="w-full h-full object-cover"
                            loading="lazy"
                          />
                          {(isFirstFail || isIncidentOrComp) && (
                            <span
                              className="absolute top-1 right-1 px-1 py-0.5 rounded text-[8px] font-mono font-bold text-white"
                              style={{ backgroundColor: isFirstFail ? 'var(--fs-red)' : 'var(--fs-amber)' }}
                            >
                              {isFirstFail ? '1ST FAIL' : 'ALERT'}
                            </span>
                          )}
                          {hasCp && (
                            <span
                              className="absolute top-1 left-1 px-1 py-0.5 rounded text-[8px] font-mono font-bold text-white"
                              style={{ backgroundColor: 'var(--fs-blue)' }}
                            >
                              CP
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span className="font-bold">#{fid}</span>
                          <span className="fs-text-subtle">
                            {formatMediaTime(frame.media_timestamp_ms).slice(0, 8)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Interactive Incident Navigator List (Select an incident -> seek playhead to frame) */}
          {incidents.length > 0 && (
            <div className="pt-2 border-t fs-divider space-y-2.5">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--fs-red)' }}>
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Session Incidents ({incidents.length}) — Click to Seek Frame</span>
                </span>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('incidents')}
                    className="text-[11px] font-semibold hover:underline"
                    style={{ color: 'var(--fs-cyan)' }}
                  >
                    Open Full Incident Forensics →
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-48 overflow-y-auto pr-1">
                {incidents.map((inc) => {
                  const hasTarget = inc.frame_id != null && frameIndexById.has(Number(inc.frame_id));
                  const isSelected = selectedIncidentId === inc.incident_id;
                  const isPrimary =
                    firstFailedFrameId != null && Number(inc.frame_id) === Number(firstFailedFrameId);

                  return (
                    <button
                      type="button"
                      key={inc.incident_id}
                      disabled={!hasTarget}
                      onClick={() => {
                        setSelectedIncidentId(inc.incident_id);
                        jumpToFrameId(inc.frame_id);
                      }}
                      className="text-left p-2.5 rounded-xl border font-mono text-[11px] space-y-1 transition-colors disabled:opacity-55"
                      style={{
                        backgroundColor: isSelected ? 'var(--fs-error-bg)' : 'var(--fs-surface-2)',
                        borderColor: isSelected || isPrimary ? 'var(--fs-error-border)' : 'var(--fs-border)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold truncate" style={{ color: 'var(--fs-red)' }}>
                          {inc.incident_type}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 text-[10px] shrink-0">
                          {inc.frame_id ? `Frame #${inc.frame_id}` : 'Stream Event'}
                        </span>
                      </div>
                      <p className="text-[10px] fs-text-muted truncate" title={inc.description}>
                        {inc.description}
                      </p>
                      <div className="text-[9px] fs-text-subtle">
                        {hasTarget ? 'Click to seek replay playhead' : 'Frame not in loaded session window'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </DashboardPanel>
    </div>
  );
}

export default ForensicReplayView;
