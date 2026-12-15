import React, { useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Clock,
  RotateCw,
  AlertOctagon,
  FileCheck,
} from 'lucide-react';
import { DashboardPanel, StatusIndicator } from './ui/DashboardPrimitives';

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
    <DashboardPanel
      title="Cryptographic Verification Panel"
      subtitle="Full vault byte recomputation, FS1-LINK validation & Ed25519 signature audit"
      icon={FileCheck}
      actions={
        onVerify ? (
          <button
            type="button"
            onClick={handleVerifyClick}
            disabled={isLoading || isScanning}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl font-mono font-bold text-xs transition-all hover:brightness-110 disabled:opacity-50 fs-touch-target text-white dark:text-[#0B0D12]"
            style={{
              backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
            }}
          >
            <RotateCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? 'Scanning Vault...' : 'Verify Chain Now'}</span>
          </button>
        ) : (
          <span className="text-[11px] font-mono fs-text-muted px-2.5 py-1 rounded-lg fs-surface-2">
            Read-Only Verification View
          </span>
        )
      }
    >
      <div className="space-y-5">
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
          <div className="flex items-center gap-4 min-w-0">
            <div
              className="p-3 rounded-xl border shrink-0"
              style={{
                backgroundColor: 'var(--fs-surface)',
                borderColor: 'var(--fs-border)',
              }}
            >
              {isIntact ? (
                <ShieldCheck className="w-7 h-7" style={{ color: 'var(--fs-green)' }} />
              ) : isCompromised ? (
                <ShieldAlert className="w-7 h-7" style={{ color: 'var(--fs-red)' }} />
              ) : (
                <Clock className="w-7 h-7 fs-text-muted" />
              )}
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-mono uppercase tracking-wider opacity-80">
                  Verification Status
                </span>
                <StatusIndicator
                  size="xs"
                  label={status}
                  tone={isIntact ? 'green' : isCompromised ? 'red' : 'neutral'}
                />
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

              <div className="text-xs font-mono opacity-80 mt-1">
                {verificationReport?.verified_at
                  ? `Last verified: ${verificationReport.verified_at}`
                  : 'Recomputes SHA-256 from original stored frame bytes + checks Ed25519 signatures'}
              </div>
            </div>
          </div>

          {isCompromised && verificationReport?.first_compromised_frame_id && (
            <div className="p-3.5 rounded-xl border fs-surface-2 text-center sm:text-right shrink-0">
              <span
                className="text-[10px] font-mono uppercase block font-bold"
                style={{ color: 'var(--fs-red)' }}
              >
                First Invalid Frame
              </span>
              <span className="text-lg sm:text-xl font-bold font-mono">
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
              <span className="text-lg font-bold" style={{ color: 'var(--fs-green)' }}>
                {verificationReport.valid_records}
              </span>
            </div>
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">COMPROMISED</span>
              <span
                className="text-lg font-bold"
                style={{
                  color:
                    verificationReport.compromised_records > 0 ? 'var(--fs-red)' : 'var(--fs-text)',
                }}
              >
                {verificationReport.compromised_records}
              </span>
            </div>
            <div className="p-3.5 rounded-xl fs-surface-2">
              <span className="fs-text-muted block text-[10px]">EXECUTION TIME</span>
              <span className="text-lg font-bold" style={{ color: 'var(--fs-cyan)' }}>
                {verificationReport.duration_ms} ms
              </span>
            </div>
          </div>
        )}

        {/* Violations List */}
        {isCompromised && verificationReport?.violations?.length > 0 && (
          <div className="space-y-2.5">
            <div
              className="text-xs font-mono font-bold flex items-center gap-1.5"
              style={{ color: 'var(--fs-red)' }}
            >
              <AlertOctagon className="w-4 h-4" />
              <span>Detected Cryptographic Violations ({verificationReport.violations.length})</span>
            </div>

            <div className="space-y-2.5 max-h-72 overflow-y-auto">
              {verificationReport.violations.map((v, i) => (
                <div
                  key={i}
                  className="p-3.5 rounded-xl fs-surface-2 text-xs font-mono space-y-2"
                  style={{ borderColor: 'var(--fs-error-border)' }}
                >
                  <div className="font-bold" style={{ color: 'var(--fs-red)' }}>
                    #{i + 1} {v.violation_type} (Frame #{v.frame_id}, Seq {v.sequence_index})
                  </div>
                  <p className="text-xs">{v.message}</p>
                  <div
                    className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10px] p-2.5 rounded-lg border fs-divider"
                    style={{ backgroundColor: 'var(--fs-bg)' }}
                  >
                    <div>
                      <span className="fs-text-muted block">Expected:</span>
                      <span className="break-all select-all" style={{ color: 'var(--fs-green)' }}>
                        {v.expected || '—'}
                      </span>
                    </div>
                    <div>
                      <span className="fs-text-muted block">Actual / Observed:</span>
                      <span className="break-all select-all font-semibold" style={{ color: 'var(--fs-red)' }}>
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
    </DashboardPanel>
  );
}
