import React, { useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Clock,
  RotateCw,
  AlertOctagon,
  FileCheck,
} from 'lucide-react';

export function VerificationPanel({ verificationReport, onVerify, isLoading }) {
  const [isScanning, setIsScanning] = useState(false);

  const handleVerifyClick = async () => {
    setIsScanning(true);
    try {
      await onVerify();
    } finally {
      setTimeout(() => setIsScanning(false), 250);
    }
  };

  const status = verificationReport?.status || 'NOT RUN';
  const isIntact = status === 'INTACT';
  const isCompromised = status === 'COMPROMISED';
  const isEmpty = status === 'EMPTY';

  return (
    <div className="fs-card rounded-2xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FileCheck className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
          <h2 className="text-xs font-semibold font-mono tracking-wider uppercase">
            Cryptographic Verification Panel
          </h2>
        </div>

        <button
          onClick={handleVerifyClick}
          disabled={isLoading || isScanning}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-mono font-semibold transition-all disabled:opacity-50"
        >
          <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
          <span>{isScanning ? 'Scanning Vault & Signatures...' : 'Verify Chain Now'}</span>
        </button>
      </div>

      <div className="p-5 space-y-5">
        {/* Status Summary Banner */}
        <div
          className={`p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            isIntact
              ? 'fs-alert-success'
              : isCompromised
              ? 'fs-alert-danger'
              : 'fs-surface-2'
          }`}
        >
          <div className="flex items-center gap-4">
            <div
              className={`p-3 rounded-xl ${
                isIntact
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : isCompromised
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-slate-500/15 fs-text-muted'
              }`}
            >
              {isIntact ? (
                <ShieldCheck className="w-8 h-8" />
              ) : isCompromised ? (
                <ShieldAlert className="w-8 h-8 animate-pulse" />
              ) : (
                <Clock className="w-8 h-8" />
              )}
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono uppercase tracking-wider opacity-75">
                  Verification Status
                </span>
                <span
                  className={`text-[10px] font-mono px-2 py-0.5 rounded-full font-bold uppercase border ${
                    isIntact
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                      : isCompromised
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40'
                      : 'fs-surface-2 fs-text-muted'
                  }`}
                >
                  {status}
                </span>
              </div>

              <div className="text-base font-bold font-display mt-1">
                {isIntact
                  ? 'All Frame Hashes, FS1-LINK Links & Ed25519 Checkpoints Verified'
                  : isCompromised
                  ? 'Cryptographic Integrity Failure Detected'
                  : isEmpty
                  ? 'Chain is Empty — No Sealed Blocks Yet'
                  : 'Ready to Run Full Cryptographic Verification'}
              </div>

              <div className="text-xs font-mono opacity-75 mt-1">
                {verificationReport?.verified_at
                  ? `Last verified: ${verificationReport.verified_at}`
                  : 'Recomputes SHA-256 from original stored frame bytes + checks Ed25519 signatures'}
              </div>
            </div>
          </div>

          {isCompromised && verificationReport?.first_compromised_frame_id && (
            <div className="p-3.5 rounded-xl bg-white/80 dark:bg-rose-950/80 border border-rose-300 dark:border-rose-600/80 text-center sm:text-right shrink-0">
              <span className="text-[10px] font-mono text-rose-600 dark:text-rose-300 uppercase block font-bold">
                First Invalid Frame
              </span>
              <span className="text-xl font-bold font-mono text-rose-700 dark:text-rose-200">
                Frame #{String(verificationReport.first_compromised_frame_id).padStart(5, '0')}
              </span>
            </div>
          )}
        </div>

        {/* Metrics Grid */}
        {verificationReport && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">TOTAL VERIFIED</span>
              <span className="text-lg font-bold">{verificationReport.total_records}</span>
            </div>
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">VALID INTACT</span>
              <span className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {verificationReport.valid_records}
              </span>
            </div>
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">COMPROMISED</span>
              <span
                className={`text-lg font-bold ${
                  verificationReport.compromised_records > 0 ? 'text-rose-600 dark:text-rose-400' : ''
                }`}
              >
                {verificationReport.compromised_records}
              </span>
            </div>
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">EXECUTION TIME</span>
              <span className="text-lg font-bold text-sky-600 dark:text-cyan-400">
                {verificationReport.duration_ms} ms
              </span>
            </div>
          </div>
        )}

        {/* Violations List */}
        {isCompromised && verificationReport?.violations?.length > 0 && (
          <div className="space-y-2.5">
            <div className="text-xs font-mono font-bold text-rose-600 dark:text-rose-300 flex items-center gap-1.5">
              <AlertOctagon className="w-4 h-4" />
              <span>Detected Cryptographic Violations ({verificationReport.violations.length})</span>
            </div>

            <div className="space-y-2.5 max-h-72 overflow-y-auto">
              {verificationReport.violations.map((v, i) => (
                <div
                  key={i}
                  className="p-3.5 rounded-xl fs-surface-2 border-rose-300 dark:border-rose-500/40 text-xs font-mono space-y-2"
                >
                  <div className="font-bold text-rose-600 dark:text-rose-300">
                    #{i + 1} {v.violation_type} (Frame #{v.frame_id}, Seq {v.sequence_index})
                  </div>
                  <p className="text-xs">{v.message}</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10px] p-2.5 rounded-lg bg-white dark:bg-slate-950 border fs-divider">
                    <div>
                      <span className="fs-text-muted block">Expected:</span>
                      <span className="text-emerald-700 dark:text-emerald-400 break-all select-all">
                        {v.expected || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="fs-text-muted block">Actual / Observed:</span>
                      <span className="text-rose-600 dark:text-rose-400 break-all select-all font-semibold">
                        {v.actual || '—'}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
