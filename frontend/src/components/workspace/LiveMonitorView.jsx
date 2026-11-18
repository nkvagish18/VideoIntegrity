import React, { useState, useRef } from 'react';
import {
  Play,
  Square,
  Video,
  VideoOff,
  Maximize2,
  Minimize2,
  HeartPulse,
  ShieldCheck,
  ShieldAlert,
  Hash,
  Link2,
  AlertTriangle,
  Key,
} from 'lucide-react';

export function LiveMonitorView({
  streamState,
  latestFrame,
  checkpoints,
  tamperAlert,
  onStart,
  onStop,
  isLoading,
}) {
  const [source, setSource] = useState(streamState.source || 'webcam');
  const [fps, setFps] = useState(streamState.fps || 2.0);
  const [deviceIndex, setDeviceIndex] = useState(0);
  const [filePath, setFilePath] = useState('');
  const [resetExisting, setResetExisting] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const stageRef = useRef(null);

  const isRunning = streamState.status === 'RUNNING';
  const isInterrupted = streamState.status === 'CUT' || !streamState.heartbeat_ok;
  const activeSource = isRunning ? streamState.source || source : source;

  const sourceBadge =
    activeSource === 'webcam'
      ? {
          text: 'LIVE WEBCAM',
          cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
        }
      : activeSource === 'synthetic'
      ? {
          text: 'SYNTHETIC TEST FEED',
          cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
        }
      : {
          text: 'VIDEO FILE STREAM',
          cls: 'bg-sky-500/15 text-sky-700 dark:text-cyan-300 border-sky-500/40',
        };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement && stageRef.current) {
      stageRef.current.requestFullscreen?.();
      setIsFullscreen(true);
    } else if (document.fullscreenElement) {
      document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  };

  const handleStart = () => {
    onStart({
      source,
      fps: Number(fps),
      device_index: Number(deviceIndex),
      file_path: source === 'file' ? filePath.trim() || null : null,
      reset_existing: resetExisting,
      jpeg_quality: 85,
    });
  };

  const latestCp = checkpoints?.[checkpoints.length - 1] || null;
  const interval = streamState.checkpoint_interval || 15;
  const framesUntilNextCp = interval - ((streamState.frames_captured || 0) % interval);

  return (
    <div className="space-y-6">
      {/* Unexpected Stream Interruption or Live Tamper Banner (never shown on manual stop) */}
      {(tamperAlert || isInterrupted) && (
        <div className="fs-alert-danger p-4 text-xs font-mono flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 animate-pulse" />
          <div>
            <div className="font-bold">
              {isInterrupted
                ? 'STREAM INTERRUPTED — Unexpected loss of live feed detected'
                : tamperAlert.summary}
            </div>
            <div className="opacity-85 text-[11px]">
              An incident has been automatically logged in Incident Forensics. Normal manual stops are never flagged as attacks.
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Main Video Stage + Simple Controls */}
        <div
          ref={stageRef}
          className="xl:col-span-8 fs-card rounded-2xl overflow-hidden flex flex-col"
        >
          <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Video className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
              <span className="text-xs font-mono font-bold uppercase tracking-wider">
                Live Integrity Monitor
              </span>
              <span
                className={`text-[10px] font-mono font-semibold px-2.5 py-0.5 rounded-full border ${sourceBadge.cls}`}
              >
                {sourceBadge.text}
              </span>
            </div>
            <button
              onClick={toggleFullscreen}
              className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-sky-600 dark:hover:text-cyan-400"
              title="Toggle fullscreen"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>

          {/* Live Video Canvas */}
          <div className="relative fs-page-alt aspect-video flex items-center justify-center overflow-hidden">
            {latestFrame?.image_base64 ? (
              <img
                src={`data:image/jpeg;base64,${latestFrame.image_base64}`}
                alt="Live Sealed Video Feed"
                className="w-full h-full object-contain bg-slate-950"
              />
            ) : (
              <div className="text-center p-8 space-y-2.5 fs-text-muted font-mono text-xs">
                <VideoOff className="w-10 h-10 mx-auto opacity-40" />
                <div className="font-semibold text-sm text-slate-800 dark:text-slate-200">
                  Camera Standby
                </div>
                <div>Choose your camera and capture rate below, then click Start Monitoring.</div>
              </div>
            )}

            {/* Top HUD */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between pointer-events-none font-mono text-[11px]">
              <span
                className={`px-2.5 py-1 rounded-lg border backdrop-blur-md flex items-center gap-1.5 font-semibold ${
                  isRunning ? 'bg-rose-600/90 border-rose-400/60 text-white' : 'fs-glass'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isRunning ? 'bg-white animate-ping' : 'bg-slate-400'
                  }`}
                />
                {isRunning ? `LIVE ● ${(streamState.fps || fps).toFixed(1)} FPS` : streamState.status}
              </span>
              {latestFrame && (
                <span className="px-2.5 py-1 rounded-lg fs-glass text-sky-700 dark:text-cyan-300 font-bold">
                  FRAME #{String(latestFrame.frame_id).padStart(5, '0')}
                </span>
              )}
            </div>

            {latestFrame && (
              <div className="absolute bottom-3 left-3 right-3 px-3 py-1.5 rounded-lg fs-glass font-mono text-[10px] flex flex-wrap justify-between gap-2">
                <span>UTC: {latestFrame.timestamp}</span>
                <span>{(latestFrame.byte_size / 1024).toFixed(1)} KB JPEG</span>
              </div>
            )}
          </div>

          {/* Simple Controls Bar */}
          <div className="p-5 border-t fs-divider space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
              <div>
                <label className="fs-text-muted block mb-1">Camera / Source</label>
                <select
                  value={source}
                  disabled={isRunning}
                  onChange={(e) => setSource(e.target.value)}
                  className="fs-input w-full disabled:opacity-50"
                >
                  <option value="webcam">Webcam</option>
                  <option value="synthetic">Synthetic Test Feed</option>
                  <option value="file">Local Video File</option>
                </select>
              </div>
              <div>
                <label className="fs-text-muted block mb-1">Capture Rate: {fps} FPS</label>
                <input
                  type="range"
                  min="1"
                  max="10"
                  step="0.5"
                  disabled={isRunning}
                  value={fps}
                  onChange={(e) => setFps(parseFloat(e.target.value))}
                  className="w-full accent-sky-600 dark:accent-cyan-400 mt-2"
                />
              </div>
              {source === 'webcam' && (
                <div>
                  <label className="fs-text-muted block mb-1">Webcam Device</label>
                  <input
                    type="number"
                    min="0"
                    disabled={isRunning}
                    value={deviceIndex}
                    onChange={(e) => setDeviceIndex(e.target.value)}
                    className="fs-input w-full"
                  />
                </div>
              )}
              {source === 'file' && (
                <div>
                  <label className="fs-text-muted block mb-1">Video File Path</label>
                  <input
                    type="text"
                    disabled={isRunning}
                    placeholder="C:\video\clip.mp4"
                    value={filePath}
                    onChange={(e) => setFilePath(e.target.value)}
                    className="fs-input w-full"
                  />
                </div>
              )}
              <div className="flex items-end">
                <label className="flex items-center gap-2 cursor-pointer fs-text-muted pb-2">
                  <input
                    type="checkbox"
                    disabled={isRunning}
                    checked={resetExisting}
                    onChange={(e) => setResetExisting(e.target.checked)}
                    className="accent-sky-600 dark:accent-cyan-400"
                  />
                  <span>Start fresh session</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t fs-divider">
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                <span
                  className={`flex items-center gap-1.5 font-semibold ${
                    streamState.integrity_status === 'COMPROMISED'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {streamState.integrity_status === 'COMPROMISED' ? (
                    <ShieldAlert className="w-4 h-4" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  <span>Verification: {streamState.integrity_status}</span>
                </span>
                <span
                  className={`flex items-center gap-1.5 font-semibold ${
                    streamState.heartbeat_ok
                      ? 'text-teal-600 dark:text-teal-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  <HeartPulse className="w-4 h-4" />
                  <span>{streamState.heartbeat_ok ? 'Heartbeat OK' : 'Stream Interrupted'}</span>
                </span>
              </div>

              {!isRunning ? (
                <button
                  onClick={handleStart}
                  disabled={isLoading}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-400 hover:brightness-110 text-white dark:text-slate-950 font-bold text-xs font-mono inline-flex items-center gap-2 shadow-sm disabled:opacity-50 transition-all"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Start Monitoring</span>
                </button>
              ) : (
                <button
                  onClick={onStop}
                  disabled={isLoading}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs font-mono inline-flex items-center gap-2 disabled:opacity-50 transition-colors"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Stop Monitoring</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Live Cryptographic Seal Panel */}
        <div className="xl:col-span-4 space-y-4">
          <div className="fs-card rounded-2xl p-5 space-y-3 font-mono text-xs">
            <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-sky-600 dark:text-cyan-400">
              <Hash className="w-4 h-4" />
              <span>Live Cryptographic Seal</span>
            </div>
            <div>
              <div className="text-[10px] fs-text-subtle mb-1">CURRENT SHA-256 FRAME HASH</div>
              <div className="p-2.5 rounded-xl fs-surface-2 break-all text-sky-700 dark:text-cyan-300">
                {latestFrame?.frame_hash || 'Waiting for captured frame...'}
              </div>
            </div>
            <div>
              <div className="text-[10px] fs-text-subtle mb-1 flex items-center gap-1">
                <Link2 className="w-3 h-3" /> PREVIOUS CHAIN HASH
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 break-all fs-text-muted">
                {latestFrame?.previous_hash || '—'}
              </div>
            </div>
            <div>
              <div className="text-[10px] fs-text-subtle mb-1">CURRENT CHAIN HASH</div>
              <div className="p-2.5 rounded-xl fs-surface-2 border-emerald-500/35 break-all text-emerald-700 dark:text-emerald-300 font-semibold">
                {latestFrame?.chain_hash || streamState.latest_chain_hash || '—'}
              </div>
            </div>
          </div>

          <div className="fs-card rounded-2xl p-5 space-y-3 font-mono text-xs">
            <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
              <Key className="w-4 h-4" />
              <span>Automatic Checkpoint Status</span>
            </div>
            <div className="text-[11px] fs-text-muted">
              Next Ed25519 checkpoint seals automatically in <strong>{framesUntilNextCp}</strong> frame(s).
            </div>
            {latestCp && (
              <div className="p-3 fs-surface-2 space-y-1.5 text-[11px]">
                <div className="flex justify-between">
                  <span className="fs-text-muted">Latest Checkpoint</span>
                  <span className="font-bold">#{latestCp.checkpoint_number}</span>
                </div>
                <div className="flex justify-between">
                  <span className="fs-text-muted">Sealed at Frame</span>
                  <span>#{latestCp.end_frame_id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="fs-text-muted">Signature</span>
                  <span
                    className={
                      latestCp.signature_valid
                        ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                        : 'text-rose-600 dark:text-rose-400 font-bold'
                    }
                  >
                    {latestCp.signature_valid ? 'VALID' : 'CHECK REQUIRED'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
