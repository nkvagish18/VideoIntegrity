import React, { useState } from 'react';
import {
  Key,
  ShieldCheck,
  ShieldAlert,
  Copy,
  Check,
  RotateCw,
  Info,
  Lock,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import * as api from '../../services/api';

export function CheckpointsView({ checkpoints, publicKeyInfo, onRefresh }) {
  const [verifying, setVerifying] = useState(false);
  const [verifySummary, setVerifySummary] = useState(null);
  const [copied, setCopied] = useState(false);
  const [showKeyDetails, setShowKeyDetails] = useState(false);

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await api.verifyCheckpoints();
      setVerifySummary(res);
      await onRefresh();
    } finally {
      setVerifying(false);
    }
  };

  const copyPem = () => {
    if (!publicKeyInfo?.public_key_pem) return;
    navigator.clipboard.writeText(publicKeyInfo.public_key_pem);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const displayCheckpoints = verifySummary?.checkpoints || checkpoints || [];

  return (
    <div className="space-y-6">
      {/* Plain-Language Overview Card */}
      <div className="fs-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-3xl">
            <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-wider text-violet-700 dark:text-violet-400">
              <Key className="w-4 h-4" />
              <span>Automatic Ed25519 Signed Checkpoints</span>
            </div>
            <p className="text-sm leading-relaxed">
              <strong>A signed checkpoint is a cryptographic proof of the chain state at a particular point in time.</strong>{' '}
              It helps detect changes to previously recorded history.
            </p>
            <p className="text-xs font-mono fs-text-muted leading-relaxed">
              FrameSeal automatically creates an Ed25519 signed checkpoint every <strong>15 sealed frames</strong> — no manual management is required.
              Checkpoint signatures are automatically verified during integrity checks.
            </p>
          </div>
          <button
            onClick={handleVerify}
            disabled={verifying || displayCheckpoints.length === 0}
            className="px-4 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-mono font-bold text-xs flex items-center gap-2 disabled:opacity-50 transition-colors shrink-0"
          >
            <RotateCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
            <span>{verifying ? 'Verifying...' : 'Verify Checkpoint Signatures'}</span>
          </button>
        </div>

        {/* Honest Trust Boundary Note */}
        <div className="p-3.5 fs-alert-info text-xs font-mono flex items-start gap-2.5">
          <Info className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="leading-relaxed">
            <strong>Trust Scope:</strong> A valid Ed25519 signature verifies that the chain state matches the trusted producer public key.
            Signing checkpoints alone does not defeat an attacker who controls both the stored database and the private signing key.
          </span>
        </div>
      </div>

      {/* Signed Checkpoints Table */}
      <div className="fs-card overflow-hidden">
        <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
          <span className="font-bold uppercase tracking-wider">
            Signed Checkpoints ({displayCheckpoints.length}) — Automatic Every 15 Frames
          </span>
          {verifySummary && (
            <span
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                verifySummary.is_valid
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/45'
              }`}
            >
              {verifySummary.is_valid ? 'ALL SIGNATURES VALID' : 'SIGNATURE / HEAD FAILURE DETECTED'}
            </span>
          )}
        </div>

        {displayCheckpoints.length === 0 ? (
          <div className="p-12 text-center font-mono text-xs fs-text-muted">
            No signed checkpoints yet. Seal at least 15 frames via <strong>Verify Video</strong> (Create Baseline) or{' '}
            <strong>Live Monitor</strong> to automatically generate Checkpoint #1.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="fs-page-alt text-[10px] uppercase fs-text-subtle border-b fs-divider">
                <tr>
                  <th className="py-3 px-4">Checkpoint #</th>
                  <th className="py-3 px-4">Frame Number</th>
                  <th className="py-3 px-4">Timestamp (UTC)</th>
                  <th className="py-3 px-4">Signed Chain Head</th>
                  <th className="py-3 px-4">Signature Verification Status</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider">
                {displayCheckpoints.map((cp) => {
                  const fullyValid = Boolean(cp.signature_valid && cp.chain_consistent);
                  return (
                    <tr
                      key={cp.checkpoint_number}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-bold text-violet-700 dark:text-violet-300">
                        <span className="inline-flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5" />
                          <span>CP #{cp.checkpoint_number}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 font-semibold">
                        Frame #{cp.end_frame_id}{' '}
                        <span className="fs-text-subtle text-[10px]">
                          (#{cp.start_frame_id}–#{cp.end_frame_id})
                        </span>
                      </td>
                      <td className="py-3 px-4 fs-text-muted text-[11px]">
                        {(cp.created_at || cp.verified_at || '').replace('T', ' ').replace('Z', '')}
                      </td>
                      <td
                        className="py-3 px-4 text-sky-700 dark:text-cyan-300 max-w-[220px] truncate"
                        title={cp.chain_head}
                      >
                        {cp.chain_head}
                      </td>
                      <td className="py-3 px-4">
                        {fullyValid ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 text-[10px] font-bold">
                            <ShieldCheck className="w-3 h-3" /> VALID SIGNATURE
                          </span>
                        ) : !cp.signature_valid ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/45 text-[10px] font-bold">
                            <ShieldAlert className="w-3 h-3" /> INVALID SIGNATURE
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/45 text-[10px] font-bold">
                            <ShieldAlert className="w-3 h-3" /> CHAIN HEAD MISMATCH
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Expandable Advanced Public Key Identity */}
      <div className="fs-card p-5 font-mono text-xs space-y-3">
        <button
          type="button"
          onClick={() => setShowKeyDetails(!showKeyDetails)}
          className="w-full flex items-center justify-between font-bold uppercase tracking-wider fs-text-muted hover:text-sky-600 dark:hover:text-cyan-400"
        >
          <span>Advanced Cryptographic Details — Producer Ed25519 Public Key</span>
          {showKeyDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>

        {showKeyDetails && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t fs-divider">
            <div className="lg:col-span-5 space-y-2">
              <div className="p-3.5 fs-surface-2">
                <div className="text-[10px] fs-text-subtle">PUBLIC KEY SHA-256 FINGERPRINT</div>
                <div className="text-emerald-700 dark:text-emerald-400 break-all mt-1 font-semibold">
                  {publicKeyInfo?.public_key_fingerprint || 'Loading...'}
                </div>
              </div>
              <p className="text-[11px] fs-text-muted">
                The private Ed25519 signing key remains strictly on the backend and is never exposed to the browser.
              </p>
            </div>
            <div className="lg:col-span-7">
              <div className="flex items-center justify-between text-[10px] fs-text-subtle mb-1.5">
                <span>TRUSTED PUBLIC KEY (PEM — SPKI)</span>
                <button
                  onClick={copyPem}
                  className="text-sky-600 dark:text-cyan-400 hover:underline flex items-center gap-1 font-semibold"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? 'Copied' : 'Copy PEM'}</span>
                </button>
              </div>
              <pre className="p-3.5 fs-code-box text-[11px] overflow-x-auto leading-relaxed">
                {publicKeyInfo?.public_key_pem || 'Waiting for backend...'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
