import React from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Eye,
  FileText,
  Hash,
  Key,
  Link2,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { fs1LinkPayload, getFrameImageUrl } from '../../services/api';
import { ForensicHashField, StatusIndicator } from './DashboardPrimitives';

/**
 * Canonical Phase 7 Attack Simulation & Recovery Lab state terminology.
 */
export const LAB_STATES = {
  AWAITING_EVIDENCE: { label: 'AWAITING EVIDENCE', tone: 'neutral', pulse: false },
  UNAVAILABLE: { label: 'UNAVAILABLE', tone: 'amber', pulse: false },
  READY: { label: 'READY', tone: 'cyan', pulse: false },
  SIMULATION_RUNNING: { label: 'SIMULATION RUNNING', tone: 'blue', pulse: true },
  ATTACK_DETECTED: { label: 'ATTACK DETECTED', tone: 'red', pulse: true },
  VERIFICATION_FAILED: { label: 'VERIFICATION FAILED', tone: 'red', pulse: true },
  SIMULATION_COMPLETED: { label: 'SIMULATION COMPLETED', tone: 'green', pulse: false },
  RESETTING: { label: 'RESETTING', tone: 'amber', pulse: true },
  RECOVERED: { label: 'RECOVERED', tone: 'green', pulse: false },
};

/**
 * Canonical Phase 6 Cryptographic Terminology System:
 * VERIFIED | FAILED | PENDING | UNAVAILABLE | UNTRUSTED
 */
export function normalizeCryptoStatus({
  backendStatus = 'connected',
  verificationReport = null,
  record = null,
  checkpoint = null,
  violation = null,
  integrityStatus = null,
} = {}) {
  if (backendStatus === 'unavailable') {
    return { status: 'UNAVAILABLE', tone: 'amber', pulse: false };
  }

  if (checkpoint) {
    if (checkpoint.signature_valid === false || checkpoint.chain_consistent === false) {
      return { status: 'FAILED', tone: 'red', pulse: true };
    }
    if (checkpoint.signature_valid === true && checkpoint.chain_consistent === true) {
      return { status: 'VERIFIED', tone: 'green', pulse: false };
    }
    if (checkpoint.signature_valid === true && checkpoint.chain_consistent == null) {
      return { status: 'PENDING', tone: 'amber', pulse: false };
    }
    return { status: 'PENDING', tone: 'amber', pulse: false };
  }

  if (record?.__processing) {
    return { status: 'PENDING', tone: 'blue', pulse: true };
  }

  if (
    violation ||
    record?.is_compromised ||
    record?.verification_state === 'tampered' ||
    integrityStatus === 'COMPROMISED'
  ) {
    return { status: 'FAILED', tone: 'red', pulse: true };
  }

  if (verificationReport?.verdict === 'AUTHENTICITY_UNVERIFIED' || integrityStatus === 'UNTRUSTED') {
    return { status: 'UNTRUSTED', tone: 'amber', pulse: false };
  }

  if (verificationReport) {
    return verificationReport.is_valid
      ? { status: 'VERIFIED', tone: 'green', pulse: false }
      : { status: 'FAILED', tone: 'red', pulse: true };
  }

  if (integrityStatus === 'INTACT' && record) {
    return { status: 'VERIFIED', tone: 'green', pulse: false };
  }

  return { status: 'PENDING', tone: 'amber', pulse: false };
}

/**
 * Classify a backend violation type strictly into frame bytes, chain linkage, signature, or stream.
 */
export function classifyViolationCategory(violationType) {
  const t = String(violationType || '').toUpperCase();
  if (t === 'FRAME_HASH_MISMATCH' || t === 'MISSING_FRAME_BYTES' || t === 'DHASH_MISMATCH') {
    return 'Frame Bytes Integrity';
  }
  if (t === 'CHECKPOINT_SIGNATURE_INVALID' || t === 'SMART_CHAIN_FORGERY') {
    return 'Ed25519 Signature / Checkpoint Verification';
  }
  if (t === 'STREAM_CUT_DETECTED' || t === 'STREAM_INTERRUPTED') {
    return 'Live Stream Continuity';
  }
  return 'FS1-LINK Chain Linkage';
}

function CopySnippetButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = React.useState(false);
  const handleCopy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(String(text));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!text}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold disabled:opacity-45 transition-colors"
    >
      {copied ? (
        <>
          <Check className="w-3 h-3" style={{ color: 'var(--fs-green)' }} />
          <span style={{ color: 'var(--fs-green)' }}>Copied</span>
        </>
      ) : (
        <>
          <Copy className="w-3 h-3" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

/**
 * Shared reusable Phase 6 Cryptographic Evidence Inspector
 * Supports both mode="record" (chain frame record) and mode="checkpoint" (Ed25519 signed checkpoint).
 */
export function CryptographicEvidenceInspector({
  mode = 'record',
  record = null,
  checkpoint = null,
  associatedFrame = null,
  incident = null,
  violation = null,
  verificationReport = null,
  backendStatus = 'connected',
  publicKeyInfo = null,
  onInspectFrame = null,
  onOpenByteModal = null,
  onClose = null,
}) {
  if (mode === 'record' && !record) return null;
  if (mode === 'checkpoint' && !checkpoint) return null;

  const isCheckpointMode = mode === 'checkpoint';
  const statusMeta = normalizeCryptoStatus({
    backendStatus,
    verificationReport: isCheckpointMode ? null : verificationReport,
    record: isCheckpointMode ? null : record,
    checkpoint: isCheckpointMode ? checkpoint : null,
    violation,
  });

  const frameObj = associatedFrame || (!isCheckpointMode ? record : null);
  const cpSignedPayload = isCheckpointMode
    ? `FS1-CHECKPOINT|${checkpoint.checkpoint_number}|${checkpoint.session_id}|${checkpoint.start_frame_id}|${checkpoint.end_frame_id}|${checkpoint.chain_head}|${checkpoint.created_at}`
    : null;
  const serializedLinkPayload = !isCheckpointMode ? fs1LinkPayload(record) : null;

  let summaryText = '';
  if (isCheckpointMode) {
    if (statusMeta.status === 'FAILED') {
      summaryText =
        checkpoint.status_message ||
        'Checkpoint verification failed: either the Ed25519 signature is invalid or the anchored chain head no longer matches stored chain records.';
    } else if (statusMeta.status === 'VERIFIED') {
      summaryText = `Ed25519 Checkpoint #${checkpoint.checkpoint_number} cryptographically binds frames #${checkpoint.start_frame_id}–#${checkpoint.end_frame_id} to the producer public key. Proves integrity since sealing; does not verify pre-capture physical scene authenticity.`;
    } else {
      summaryText = `Checkpoint #${checkpoint.checkpoint_number} covers frames #${checkpoint.start_frame_id}–#${checkpoint.end_frame_id}. Run checkpoint signature verification to confirm cryptographic validity.`;
    }
  } else {
    const isGenesis = Number(record.sequence_index) === 0;
    if (statusMeta.status === 'FAILED') {
      const cat = classifyViolationCategory(violation?.violation_type);
      summaryText = `${cat} failure detected on Frame #${record.frame_id}: ${
        violation?.message || incident?.description || 'Backend verification flagged this record as compromised.'
      }`;
    } else if (statusMeta.status === 'VERIFIED') {
      summaryText = `${isGenesis ? 'Genesis record' : 'Chained record'} #${record.frame_id} passed backend SHA-256 and FS1-LINK continuity verification${
        checkpoint ? ` under signed Checkpoint #${checkpoint.checkpoint_number}` : ''
      }.`;
    } else if (statusMeta.status === 'PENDING') {
      summaryText = record.__processing
        ? `Frame #${record.frame_id} was captured and is awaiting backend cryptographic sealing.`
        : `Frame #${record.frame_id} is sealed locally in the ledger; trigger backend chain verification to certify byte and linkage status.`;
    } else {
      summaryText = `Status is ${statusMeta.status} based strictly on current backend telemetry.`;
    }
  }

  return (
    <div
      className="rounded-2xl border p-4 sm:p-5 space-y-4 font-mono text-xs"
      style={{
        backgroundColor: 'var(--fs-surface)',
        borderColor:
          statusMeta.status === 'FAILED' ? 'var(--fs-error-border)' : 'var(--fs-border-strong)',
        boxShadow: statusMeta.status === 'FAILED' ? 'var(--fs-glow-red)' : 'var(--fs-shadow-card)',
      }}
    >
      {/* Inspector Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b fs-divider pb-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
            style={{
              backgroundColor:
                statusMeta.status === 'FAILED'
                  ? 'var(--fs-error-bg)'
                  : statusMeta.status === 'VERIFIED'
                  ? 'var(--fs-success-bg)'
                  : 'var(--fs-accent-soft)',
              borderColor:
                statusMeta.status === 'FAILED'
                  ? 'var(--fs-error-border)'
                  : statusMeta.status === 'VERIFIED'
                  ? 'var(--fs-success-border)'
                  : 'var(--fs-glass-border)',
            }}
          >
            {isCheckpointMode ? (
              <Key
                className="w-4 h-4"
                style={{
                  color: statusMeta.status === 'FAILED' ? 'var(--fs-red)' : 'var(--fs-cyan)',
                }}
              />
            ) : statusMeta.status === 'FAILED' ? (
              <ShieldAlert className="w-4 h-4" style={{ color: 'var(--fs-red)' }} />
            ) : (
              <ShieldCheck
                className="w-4 h-4"
                style={{
                  color: statusMeta.status === 'VERIFIED' ? 'var(--fs-green)' : 'var(--fs-cyan)',
                }}
              />
            )}
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="text-[10px] uppercase tracking-wider fs-text-subtle">
              Cryptographic Evidence Inspector
            </div>
            <div className="font-display font-bold text-sm sm:text-base flex flex-wrap items-center gap-2">
              <span>
                {isCheckpointMode
                  ? `Signed Checkpoint #${checkpoint.checkpoint_number}`
                  : `Frame Block #${record.frame_id} (Seq ${record.sequence_index})`}
              </span>
              <StatusIndicator
                label={statusMeta.status}
                tone={statusMeta.tone}
                pulse={statusMeta.pulse}
                size="xs"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {frameObj?.frame_id != null && !frameObj.__processing && onInspectFrame && (
            <button
              type="button"
              onClick={() => onInspectFrame(frameObj.frame_id)}
              className="px-3 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1.5 text-white dark:text-[#0B0D12] transition hover:brightness-110"
              style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Frame #{frameObj.frame_id} in Explorer</span>
            </button>
          )}
          {!isCheckpointMode && !record.__processing && onOpenByteModal && (
            <button
              type="button"
              onClick={() => onOpenByteModal(record)}
              className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-semibold"
            >
              Full Byte Diff Modal
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-text)]"
              aria-label="Close inspector"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Human-Readable Summary */}
      <div
        className={`p-3.5 rounded-xl border leading-relaxed text-xs font-sans ${
          statusMeta.status === 'FAILED'
            ? 'fs-alert-danger'
            : statusMeta.status === 'VERIFIED'
            ? 'fs-alert-success'
            : 'fs-alert-info'
        }`}
      >
        {summaryText}
      </div>

      {/* Associated Incident Alert (when present) */}
      {(incident || violation) && (
        <div className="p-3.5 fs-alert-danger space-y-1.5 text-[11px]">
          <div className="font-bold flex flex-wrap items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Failure Category: {classifyViolationCategory(violation?.violation_type || incident?.incident_type)}
            </span>
            <span className="px-2 py-0.5 rounded bg-black/15 dark:bg-white/10 text-[10px]">
              {violation?.violation_type || incident?.incident_type}
            </span>
          </div>
          <p>{violation?.message || incident?.description}</p>
          {(violation?.expected || incident?.expected_hash) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1.5 border-t border-current/20">
              <div className="break-all">
                <span className="opacity-75 block text-[10px]">EXPECTED:</span>
                <span>{violation?.expected || incident?.expected_hash}</span>
              </div>
              <div className="break-all">
                <span className="opacity-75 block text-[10px]">ACTUAL:</span>
                <span className="font-bold">{violation?.actual || incident?.actual_hash || 'MISSING'}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Technical Metadata & Associated Frame Thumbnail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {frameObj?.frame_id != null && !frameObj.__processing && (
          <div className="lg:col-span-3 space-y-1.5">
            <div className="text-[10px] fs-text-subtle uppercase">
              Associated Frame #{frameObj.frame_id}
            </div>
            <div
              className="aspect-video rounded-xl overflow-hidden border bg-black flex items-center justify-center relative"
              style={{ borderColor: 'var(--fs-border)' }}
            >
              <img
                src={
                  frameObj.image_base64
                    ? `data:image/jpeg;base64,${frameObj.image_base64}`
                    : getFrameImageUrl(frameObj.frame_id, 'received')
                }
                alt={`Evidence frame #${frameObj.frame_id}`}
                loading="lazy"
                className="w-full h-full object-contain"
              />
            </div>
          </div>
        )}

        <div
          className={`${
            frameObj?.frame_id != null && !frameObj.__processing ? 'lg:col-span-9' : 'lg:col-span-12'
          } grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]`}
        >
          {isCheckpointMode ? (
            <>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Checkpoint ID</span>
                <span className="font-bold">CP #{checkpoint.checkpoint_number}</span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                <span className="text-[9px] fs-text-subtle block uppercase">Session / Source</span>
                <span className="font-semibold">{checkpoint.session_id || 'default'}</span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Covered Range</span>
                <span className="font-bold">
                  #{checkpoint.start_frame_id} – #{checkpoint.end_frame_id}
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Algorithm</span>
                <span className="font-bold">{checkpoint.algorithm || 'Ed25519'}</span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                <span className="text-[9px] fs-text-subtle block uppercase">Timestamp (UTC)</span>
                <span className="font-semibold">
                  {(checkpoint.created_at || '').replace('T', ' ').replace('Z', '') || '--'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                <span className="text-[9px] fs-text-subtle block uppercase">Signature Verification</span>
                <span
                  className="font-bold"
                  style={{
                    color:
                      statusMeta.status === 'VERIFIED'
                        ? 'var(--fs-green)'
                        : statusMeta.status === 'FAILED'
                        ? 'var(--fs-red)'
                        : 'var(--fs-amber)',
                  }}
                >
                  {checkpoint.signature_valid === true
                    ? checkpoint.chain_consistent === false
                      ? 'HEAD MISMATCH'
                      : 'SIGNATURE VALID'
                    : checkpoint.signature_valid === false
                    ? 'INVALID SIGNATURE'
                    : 'PENDING'}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Frame / Sequence</span>
                <span className="font-bold">
                  #{record.frame_id} (Seq {record.sequence_index})
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                <span className="text-[9px] fs-text-subtle block uppercase">Source / Session</span>
                <span className="font-semibold">
                  {record.source_id || record.device_id || 'host'} · {record.session_id || 'default'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2 truncate">
                <span className="text-[9px] fs-text-subtle block uppercase">Timestamp (UTC)</span>
                <span className="font-semibold inline-flex items-center gap-1">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>{(record.timestamp || '').replace('T', ' ').replace('Z', '') || '--'}</span>
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Checkpoint Link</span>
                <span className="font-bold" style={{ color: 'var(--fs-blue)' }}>
                  {checkpoint
                    ? `CP #${checkpoint.checkpoint_number}`
                    : record.checkpoint_id
                    ? `CP #${record.checkpoint_id}`
                    : 'Uncheckpointed'}
                </span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Perceptual dHash</span>
                <span className="font-semibold">{record.dhash || '—'}</span>
              </div>
              <div className="p-2.5 rounded-xl fs-surface-2">
                <span className="text-[9px] fs-text-subtle block uppercase">Payload Size</span>
                <span className="font-semibold">
                  {record.byte_size ? `${(Number(record.byte_size) / 1024).toFixed(1)} KB` : '--'}
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Copyable Relevant Hashes & Signed/Serialized Material */}
      {isCheckpointMode ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <ForensicHashField
              compact
              label="Anchored Chain Head"
              value={checkpoint.chain_head}
              icon={Link2}
              tone="cyan"
            />
            <ForensicHashField
              compact
              label="Producer Public-Key Fingerprint"
              value={checkpoint.public_key_fingerprint || publicKeyInfo?.public_key_fingerprint}
              icon={Key}
              tone="green"
            />
          </div>
          <ForensicHashField
            compact
            label="Ed25519 Signature Hex (64 bytes)"
            value={checkpoint.signature_hex}
            icon={ShieldCheck}
            tone={statusMeta.status === 'FAILED' ? 'red' : 'blue'}
          />
          <div className="p-3 rounded-xl fs-surface-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] fs-text-subtle uppercase">
              <span className="inline-flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                <span>Canonical Signed Checkpoint Payload</span>
              </span>
              <CopySnippetButton text={cpSignedPayload} label="Copy Payload" />
            </div>
            <pre
              className="p-2.5 rounded-lg border fs-divider text-[11px] whitespace-pre-wrap break-all"
              style={{ backgroundColor: 'var(--fs-bg)' }}
            >
              {cpSignedPayload}
            </pre>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <ForensicHashField
              compact
              label="SHA-256 Frame Hash"
              value={record.frame_hash}
              icon={Hash}
              tone="cyan"
            />
            <ForensicHashField
              compact
              label="Previous Chain Hash Pointer"
              value={record.previous_hash}
              icon={Link2}
              tone="muted"
            />
            <ForensicHashField
              compact
              label="Current FS1-LINK Chain Hash"
              value={record.chain_hash}
              icon={Link2}
              tone={statusMeta.status === 'FAILED' ? 'red' : 'green'}
            />
            {record.source_chain_hash && (
              <ForensicHashField
                compact
                label="Isolated Source Chain Hash"
                value={record.source_chain_hash}
                icon={Key}
                tone="blue"
              />
            )}
          </div>
          <div className="p-3 rounded-xl fs-surface-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] fs-text-subtle uppercase">
              <span className="inline-flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                <span>Deterministic FS1-LINK Serialized Payload</span>
              </span>
              <CopySnippetButton text={serializedLinkPayload} label="Copy Payload" />
            </div>
            <pre
              className="p-2.5 rounded-lg border fs-divider text-[11px] whitespace-pre-wrap break-all"
              style={{ backgroundColor: 'var(--fs-bg)' }}
            >
              {serializedLinkPayload}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export default CryptographicEvidenceInspector;
