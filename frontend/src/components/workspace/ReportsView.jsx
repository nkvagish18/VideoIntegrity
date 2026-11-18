import React, { useState } from 'react';
import { Download, FileCheck, ShieldCheck, ShieldAlert } from 'lucide-react';
import * as api from '../../services/api';
import { VerificationPanel } from '../VerificationPanel';

export function ReportsView({ verificationReport, onVerify, isLoading }) {
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      const report = await api.exportVerificationReport();
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `frameseal-forensic-report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="fs-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display font-bold text-base flex items-center gap-2">
            <FileCheck className="w-5 h-5 text-sky-600 dark:text-cyan-400" />
            <span>Cryptographic Verification & Forensic Report Export</span>
          </h2>
          <p className="text-xs font-mono fs-text-muted mt-0.5">
            Exports complete SHA-256 + FS1-LINK verification findings, Ed25519 checkpoint signatures, incidents, and trust limitations.
          </p>
        </div>
        <button
          onClick={handleExport}
          disabled={exporting}
          className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-500 hover:brightness-110 text-white dark:text-slate-950 font-mono font-bold text-xs flex items-center gap-2 disabled:opacity-50 transition-all"
        >
          <Download className="w-4 h-4" />
          <span>{exporting ? 'Generating Report...' : 'Export Forensic Report (JSON)'}</span>
        </button>
      </div>

      <VerificationPanel
        verificationReport={verificationReport}
        onVerify={onVerify}
        isLoading={isLoading}
      />

      {verificationReport && (
        <div className="fs-card p-5 font-mono text-xs space-y-3">
          <div className="font-bold uppercase tracking-wider text-violet-700 dark:text-violet-400">
            Trust Boundaries & Cryptographic Distinction
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="p-3.5 fs-surface-2">
              <div className="text-[10px] fs-text-subtle">CHAIN CONSISTENCY</div>
              <div
                className={`font-bold mt-1 flex items-center gap-1.5 ${
                  verificationReport.chain_consistent
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {verificationReport.chain_consistent ? (
                  <ShieldCheck className="w-4 h-4" />
                ) : (
                  <ShieldAlert className="w-4 h-4" />
                )}
                <span>{verificationReport.chain_consistent ? 'CONSISTENT' : 'BROKEN'}</span>
              </div>
            </div>
            <div className="p-3.5 fs-surface-2">
              <div className="text-[10px] fs-text-subtle">ED25519 SIGNATURES</div>
              <div
                className={`font-bold mt-1 ${
                  verificationReport.signatures_valid
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {verificationReport.checkpoints_verified > 0
                  ? verificationReport.signatures_valid
                    ? `${verificationReport.checkpoints_verified} VALID`
                    : 'INVALID SIGNATURE'
                  : 'NO CHECKPOINTS YET (<15 FRAMES)'}
              </div>
            </div>
            <div className="p-3.5 fs-surface-2">
              <div className="text-[10px] fs-text-subtle">PUBLIC KEY FINGERPRINT</div>
              <div className="truncate text-sky-700 dark:text-cyan-400 mt-1 font-semibold">
                {verificationReport.public_key_fingerprint || '—'}
              </div>
            </div>
          </div>
          <p className="text-[11px] fs-text-muted pt-1 leading-relaxed">
            {verificationReport.trust_note}
          </p>
        </div>
      )}
    </div>
  );
}
