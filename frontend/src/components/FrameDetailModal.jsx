import React, { useState } from 'react';
import {
  X,
  Hash,
  Key,
  Copy,
  Check,
  ShieldCheck,
  ShieldAlert,
  FileText,
} from 'lucide-react';
import { fs1LinkPayload, getFrameImageUrl } from '../services/api';

export function FrameDetailModal({ frame, onClose, isViolated = false, violation = null }) {
  const [copiedKey, setCopiedKey] = useState(null);

  if (!frame) return null;

  const copyToClipboard = (text, key) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const serializedPayload = fs1LinkPayload(frame);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fs-fade">
      <div className="relative w-full max-w-2xl fs-card rounded-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b fs-divider flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`p-2 rounded-xl ${
                isViolated
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-sky-500/15 text-sky-600 dark:text-cyan-400'
              }`}
            >
              {isViolated ? <ShieldAlert className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="text-base font-bold font-mono flex items-center gap-2 flex-wrap">
                <span>Frame Block #{String(frame.frame_id).padStart(6, '0')}</span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border uppercase ${
                    isViolated
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/40'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                  }`}
                >
                  {isViolated ? 'Violation Detected' : 'Verified Intact'}
                </span>
              </h3>
              <p className="text-xs font-mono fs-text-muted">
                Sequence: {frame.sequence_index} • Protocol: {frame.chain_protocol || 'FS1-LINK'} • Source:{' '}
                {frame.source_type || 'stream'}
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg fs-text-muted hover:bg-[var(--fs-surface-2)] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-4">
          {isViolated && (
            <div className="fs-alert-danger p-4 text-xs font-mono space-y-1.5">
              <div className="font-bold flex items-center gap-1.5 text-rose-700 dark:text-rose-300">
                <ShieldAlert className="w-4 h-4" />
                <span>VIOLATION: {violation?.violation_type || 'COMPROMISED'}</span>
              </div>
              <p>{violation?.message || 'Hash chain integrity mismatch detected.'}</p>
              {violation?.expected && (
                <div className="mt-2 pt-2 border-t border-rose-300 dark:border-rose-800/60 grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <span className="font-semibold block">Expected:</span>
                    <span className="break-all">{violation.expected}</span>
                  </div>
                  <div>
                    <span className="font-semibold block">Actual:</span>
                    <span className="break-all font-bold">{violation.actual}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Frame Preview & Metadata */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div
              className="md:col-span-1 rounded-xl overflow-hidden border fs-divider aspect-video flex items-center justify-center"
              style={{ backgroundColor: 'var(--fs-bg)' }}
            >
              <img
                src={
                  frame.image_base64
                    ? `data:image/jpeg;base64,${frame.image_base64}`
                    : getFrameImageUrl(frame.frame_id, 'received')
                }
                alt={`Frame ${frame.frame_id}`}
                className="w-full h-full object-contain"
              />
            </div>

            <div className="md:col-span-2 grid grid-cols-2 gap-2.5 text-xs font-mono">
              <div className="p-3 rounded-xl fs-surface-2">
                <span className="fs-text-muted block text-[10px]">FRAME ID / DHASH</span>
                <span className="font-bold">
                  #{frame.frame_id} • {frame.dhash || '—'}
                </span>
              </div>
              <div className="p-3 rounded-xl fs-surface-2">
                <span className="fs-text-muted block text-[10px]">CHECKPOINT</span>
                <span className="font-bold text-violet-600 dark:text-violet-300">
                  {frame.checkpoint_id ? `Checkpoint #${frame.checkpoint_id}` : 'Pending 15-frame'}
                </span>
              </div>
              <div className="p-3 rounded-xl fs-surface-2">
                <span className="fs-text-muted block text-[10px]">PAYLOAD SIZE</span>
                <span className="font-bold">
                  {frame.byte_size ? `${(frame.byte_size / 1024).toFixed(1)} KB` : 'N/A'}
                </span>
              </div>
              <div className="p-3 rounded-xl fs-surface-2">
                <span className="fs-text-muted block text-[10px]">UTC TIMESTAMP</span>
                <span className="font-semibold truncate block" title={frame.timestamp}>
                  {frame.timestamp}
                </span>
              </div>
            </div>
          </div>

          {/* Cryptographic Hashes */}
          <div className="space-y-3 font-mono text-xs">
            {[
              {
                key: 'fh',
                title: 'SHA-256 Frame Hash (Encoded JPEG Bytes)',
                value: frame.frame_hash,
                icon: Hash,
                color: 'text-sky-700 dark:text-cyan-300',
              },
              {
                key: 'ph',
                title: 'Previous Chain Hash Pointer',
                value: frame.previous_hash,
                icon: Key,
                color: 'fs-text-muted',
              },
              {
                key: 'ch',
                title: 'Current FS1-LINK Chain Hash',
                value: frame.chain_hash,
                icon: ShieldCheck,
                color: 'text-emerald-700 dark:text-emerald-300 font-semibold',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.key} className="p-3 rounded-xl fs-surface-2 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] fs-text-muted">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Icon className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                      {item.title}
                    </span>
                    <button
                      onClick={() => copyToClipboard(item.value, item.key)}
                      className="hover:text-sky-600 dark:hover:text-cyan-300 flex items-center gap-1"
                    >
                      {copiedKey === item.key ? (
                        <Check className="w-3 h-3 text-emerald-500" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedKey === item.key ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <div
                    className={`p-2.5 rounded-lg border fs-divider break-all select-all ${item.color}`}
                    style={{ backgroundColor: 'var(--fs-bg)' }}
                  >
                    {item.value}
                  </div>
                </div>
              );
            })}

            <div className="p-3 rounded-xl fs-surface-2 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] fs-text-muted">
                <span className="flex items-center gap-1.5 font-semibold">
                  <FileText className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                  Deterministic Serialized Payload (FS1-LINK)
                </span>
                <button
                  onClick={() => copyToClipboard(serializedPayload, 'canon')}
                  className="hover:text-sky-600 dark:hover:text-cyan-300 flex items-center gap-1"
                >
                  {copiedKey === 'canon' ? (
                    <Check className="w-3 h-3 text-emerald-500" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedKey === 'canon' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre
                className="p-2.5 rounded-lg border fs-divider text-[11px] whitespace-pre-wrap break-all"
                style={{ backgroundColor: 'var(--fs-bg)' }}
              >
                {serializedPayload}
              </pre>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t fs-divider flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl fs-surface-2 hover:border-sky-500/40 text-xs font-mono font-semibold"
          >
            Close Inspector
          </button>
        </div>
      </div>
    </div>
  );
}
