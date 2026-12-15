import React, { useState } from 'react';
import { Server, CheckCircle2, AlertTriangle, Trash2, Shield, Palette } from 'lucide-react';
import { apiConfig, probeBackendHealth } from '../../services/api';
import { socketService } from '../../services/socket';
import { useTheme } from '../../context/ThemeContext';
import { ThemeToggle } from '../ThemeToggle';

export function SettingsView({ onClearAll, isLoading, onNotify, readOnly = false }) {
  const { theme, resolvedTheme } = useTheme();
  const [restUrl, setRestUrl] = useState(apiConfig.getBaseUrl() || window.location.origin);
  const [wsUrl, setWsUrl] = useState(socketService.getWsUrl());
  const [probe, setProbe] = useState(null);
  const [probing, setProbing] = useState(false);

  const handleProbe = async () => {
    setProbing(true);
    const res = await probeBackendHealth(restUrl);
    setProbe(res);
    setProbing(false);
  };

  const handleSave = () => {
    apiConfig.setBaseUrl(restUrl);
    socketService.setWsUrl(wsUrl);
    onNotify?.({
      variant: 'success',
      title: 'Endpoints Saved',
      message: 'Backend REST and WebSocket URLs updated.',
    });
  };

  return (
    <div className="max-w-3xl space-y-6 font-mono text-xs">
      {/* Appearance Theme */}
      <div className="fs-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-sky-700 dark:text-cyan-400">
              <Palette className="w-4 h-4" />
              <span>Global Appearance Theme</span>
            </div>
            <p className="text-[11px] fs-text-muted mt-1">
              Synchronized across the Landing Page, all Dashboard views, charts, and forensic modals.
              Active mode: <span className="font-bold uppercase">{theme}</span> (rendering{' '}
              <span className="font-bold uppercase">{resolvedTheme}</span>).
            </p>
          </div>
          <ThemeToggle />
        </div>
      </div>

      {/* Backend Endpoint Configuration */}
      <div className="fs-card p-6 space-y-4">
        <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-sky-700 dark:text-cyan-400">
          <Server className="w-4 h-4" />
          <span>FrameSeal Backend Connection</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="fs-text-muted block mb-1.5">REST Base URL</label>
            <input
              type="text"
              value={restUrl}
              onChange={(e) => setRestUrl(e.target.value)}
              className="w-full px-3 py-2 fs-input"
            />
          </div>
          <div>
            <label className="fs-text-muted block mb-1.5">WebSocket URL</label>
            <input
              type="text"
              value={wsUrl}
              onChange={(e) => setWsUrl(e.target.value)}
              className="w-full px-3 py-2 fs-input"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={handleProbe}
              disabled={probing}
              className="px-3.5 py-2 rounded-xl fs-surface-2 hover:border-sky-500/50 text-sky-700 dark:text-cyan-400 font-semibold transition-colors"
            >
              {probing ? 'Probing...' : 'Probe /health'}
            </button>
            {probe && (
              <span
                className={`flex items-center gap-1.5 font-semibold ${
                  probe.online
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {probe.online ? (
                  <CheckCircle2 className="w-4 h-4" />
                ) : (
                  <AlertTriangle className="w-4 h-4" />
                )}
                {probe.online
                  ? `Online (${probe.data?.product || 'FrameSeal'} • ${probe.data?.chain_protocol || 'FS1-LINK'})`
                  : `Offline: ${probe.error}`}
              </span>
            )}
          </div>
          <button
            onClick={handleSave}
            className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 dark:bg-cyan-500 dark:hover:bg-cyan-400 text-white dark:text-slate-950 font-bold transition-colors"
          >
            Save & Reconnect
          </button>
        </div>
      </div>

      {/* Cryptographic Policy Summary */}
      <div className="fs-card p-6 space-y-3">
        <div className="flex items-center gap-2 font-bold uppercase tracking-wider text-violet-700 dark:text-violet-400">
          <Shield className="w-4 h-4" />
          <span>Active Cryptographic Seal Specification</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-3 fs-surface-2">
            <div className="text-[10px] fs-text-subtle">CHAIN PROTOCOL</div>
            <div className="font-bold mt-0.5">FS1-LINK (SHA-256)</div>
          </div>
          <div className="p-3 fs-surface-2">
            <div className="text-[10px] fs-text-subtle">PERCEPTUAL HASH</div>
            <div className="font-bold mt-0.5">64-bit OpenCV dHash</div>
          </div>
          <div className="p-3 fs-surface-2">
            <div className="text-[10px] fs-text-subtle">CHECKPOINT SIGNING</div>
            <div className="font-bold mt-0.5">Ed25519 / 15 Frames</div>
          </div>
        </div>
      </div>

      {/* Danger Zone: Clear Session Vault */}
      <div className="fs-alert-danger p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-bold uppercase">Reset Local Demo Database</div>
          <p className="opacity-85 text-[11px] mt-1">
            Clears stored frames, hash chain, checkpoints, and incidents to begin a fresh demonstration session.
          </p>
        </div>
        <button
          onClick={() => !readOnly && onClearAll?.()}
          disabled={isLoading || readOnly || !onClearAll}
          title={readOnly ? 'Read-Only Observer Mode cannot erase vault' : undefined}
          className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-2 disabled:opacity-45 transition-colors"
        >
          <Trash2 className="w-4 h-4" />
          <span>{readOnly ? 'Read-Only Observer' : 'Clear All Session Data'}</span>
        </button>
      </div>
    </div>
  );
}
