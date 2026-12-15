import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Info,
  Key,
  Link2,
  Lock,
  RotateCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import * as api from '../../services/api';
import {
  CryptographicEvidenceInspector,
  normalizeCryptoStatus,
} from '../ui/CryptographicEvidenceInspector';
import {
  DashboardPanel,
  EmptyState,
  ForensicHashField,
  MetricCard,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

function CopyButton({ value, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e) => {
    e?.stopPropagation();
    if (!value) return;
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!value}
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold disabled:opacity-45 transition-colors shrink-0"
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

export function CheckpointsView({
  checkpoints = [],
  publicKeyInfo = null,
  sources = [],
  incidents = [],
  chainRecords = [],
  backendStatus = 'connected',
  onRefresh,
  onInspectFrame = null,
  readOnly = false,
}) {
  const [verifying, setVerifying] = useState(false);
  const [verifySummary, setVerifySummary] = useState(null);
  const [verifyError, setVerifyError] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [expandedCpNum, setExpandedCpNum] = useState(null);
  const [selectedCpNum, setSelectedCpNum] = useState(null);
  const [showPublicKeyPem, setShowPublicKeyPem] = useState(true);

  const displayCheckpoints = verifySummary?.checkpoints || checkpoints || [];

  const handleVerify = async () => {
    if (readOnly) return;
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await api.verifyCheckpoints();
      setVerifySummary(res);
      await onRefresh?.();
    } catch (err) {
      setVerifyError(err.message || 'Checkpoint signature verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const sourceLabelBySession = useMemo(() => {
    const m = new Map();
    (sources || []).forEach((s) => {
      if (s.session_id) {
        m.set(s.session_id, `${s.device_name || s.source_id} (${s.source_id})`);
      }
    });
    return m;
  }, [sources]);

  const frameById = useMemo(() => {
    const m = new Map();
    (chainRecords || []).forEach((r) => m.set(Number(r.frame_id), r));
    return m;
  }, [chainRecords]);

  const incidentByFrameId = useMemo(() => {
    const m = new Map();
    (incidents || []).forEach((inc) => {
      if (inc.frame_id != null && !m.has(Number(inc.frame_id))) {
        m.set(Number(inc.frame_id), inc);
      }
    });
    return m;
  }, [incidents]);

  const availableSessions = useMemo(() => {
    const set = new Set();
    displayCheckpoints.forEach((cp) => {
      if (cp.session_id) set.add(cp.session_id);
    });
    return Array.from(set);
  }, [displayCheckpoints]);

  const filteredCheckpoints = useMemo(() => {
    return displayCheckpoints.filter((cp) => {
      const status = normalizeCryptoStatus({ backendStatus, checkpoint: cp }).status;
      if (statusFilter === 'VERIFIED' && status !== 'VERIFIED') return false;
      if (statusFilter === 'FAILED' && status !== 'FAILED') return false;
      if (statusFilter === 'PENDING' && status !== 'PENDING') return false;

      if (sourceFilter !== 'ALL' && cp.session_id !== sourceFilter) return false;

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const hit =
          String(cp.checkpoint_number).includes(q) ||
          String(cp.end_frame_id).includes(q) ||
          cp.session_id?.toLowerCase().includes(q) ||
          cp.chain_head?.toLowerCase().includes(q) ||
          cp.signature_hex?.toLowerCase().includes(q) ||
          cp.public_key_fingerprint?.toLowerCase().includes(q);
        if (!hit) return false;
      }

      return true;
    });
  }, [displayCheckpoints, backendStatus, statusFilter, sourceFilter, searchTerm]);

  const overallStatus = useMemo(() => {
    if (backendStatus === 'unavailable') return { label: 'UNAVAILABLE', tone: 'amber', pulse: false };
    if (displayCheckpoints.length === 0) return { label: 'PENDING', tone: 'neutral', pulse: false };
    if (verifySummary) {
      return verifySummary.is_valid
        ? { label: 'VERIFIED', tone: 'green', pulse: false }
        : { label: 'FAILED', tone: 'red', pulse: true };
    }
    const anyFailed = displayCheckpoints.some(
      (cp) => cp.signature_valid === false || cp.chain_consistent === false
    );
    if (anyFailed) return { label: 'FAILED', tone: 'red', pulse: true };
    const allVerified = displayCheckpoints.every(
      (cp) => cp.signature_valid === true && cp.chain_consistent === true
    );
    if (allVerified) return { label: 'VERIFIED', tone: 'green', pulse: false };
    return { label: 'PENDING', tone: 'amber', pulse: false };
  }, [backendStatus, displayCheckpoints, verifySummary]);

  const selectedCheckpoint =
    selectedCpNum != null
      ? displayCheckpoints.find((cp) => Number(cp.checkpoint_number) === Number(selectedCpNum)) || null
      : null;

  const fpFull = verifySummary?.public_key_fingerprint || publicKeyInfo?.public_key_fingerprint || null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <SectionHeader
        eyebrow="CRYPTOGRAPHIC COMMAND CENTRE · ED25519 AUTHORITY"
        icon={Key}
        title="Signed Checkpoints & Public-Key Verification"
        description="Every 15 sealed frames, FrameSeal anchors the FS1-LINK chain head using producer-side Ed25519 asymmetric signatures. Inspect history timelines, verify public-key signatures, and audit anchored heads."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusIndicator
              label={overallStatus.label}
              tone={overallStatus.tone}
              pulse={overallStatus.pulse}
            />
            {!readOnly && (
              <button
                type="button"
                onClick={handleVerify}
                disabled={verifying || displayCheckpoints.length === 0 || backendStatus === 'unavailable'}
                className="px-4 py-2 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-2 text-white dark:text-[#0B0D12] disabled:opacity-45 transition hover:brightness-110 fs-touch-target"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                <RotateCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
                <span>{verifying ? 'Verifying Signatures...' : 'Verify Checkpoint Signatures'}</span>
              </button>
            )}
          </div>
        }
      />

      {/* Metric Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Signed Checkpoints"
          value={displayCheckpoints.length}
          unavailable={backendStatus === 'unavailable'}
          tone={displayCheckpoints.length > 0 ? 'cyan' : 'neutral'}
          icon={Lock}
          sub="Automatic cadence: 15 frames"
        />
        <MetricCard
          label="Signature Verification"
          value={overallStatus.label}
          tone={overallStatus.tone}
          icon={overallStatus.tone === 'red' ? ShieldAlert : ShieldCheck}
          sub={verifySummary?.is_valid === false ? 'Signature or chain-head mismatch' : 'Public-key Ed25519 check'}
        />
        <MetricCard
          label="Signing Algorithm"
          value="Ed25519"
          tone="blue"
          icon={Key}
          sub="64-byte deterministic RFC 8032"
        />
        <MetricCard
          label="Producer Key ID"
          value={publicKeyInfo?.key_id || (fpFull ? fpFull.slice(0, 12) : 'UNAVAILABLE')}
          unavailable={!publicKeyInfo && backendStatus === 'unavailable'}
          tone="green"
          icon={Shield}
          sub="Public key only (private key isolated)"
        />
      </div>

      {/* Ed25519 Trust Scope Banner */}
      <div className="fs-alert-info p-4 text-xs font-mono flex items-start gap-3">
        <Info className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--fs-blue)' }} />
        <div className="space-y-1 leading-relaxed">
          <p>
            <strong>What Ed25519 Checkpoints Prove:</strong> A valid signature mathematically proves that the signed payload (
            <code className="px-1 py-0.5 rounded bg-black/10 dark:bg-white/10">
              FS1-CHECKPOINT|num|session|start|end|chain_head|created_at
            </code>
            ) was signed with the corresponding producer private key and detects post-sealing Smart Chain Forgery.
          </p>
          <p className="opacity-85">
            <strong>Security Limitation:</strong> A valid signature confirms consistency relative to the trusted producer keypair from signing time onward — it never proves physical-world authenticity prior to camera ingestion, and backend private keys are never exposed.
          </p>
        </div>
      </div>

      {verifyError && (
        <div className="fs-alert-danger p-4 font-mono text-xs">{verifyError}</div>
      )}

      {/* Visual Checkpoint History Timeline */}
      <DashboardPanel
        title="Checkpoint History Timeline"
        subtitle="Chronological Ed25519 anchors · Click any checkpoint node to open Evidence Inspector"
        icon={Link2}
      >
        {filteredCheckpoints.length === 0 ? (
          <EmptyState
            compact
            icon={Key}
            title={displayCheckpoints.length === 0 ? 'No Signed Checkpoints Yet' : 'No Matching Checkpoints'}
            description={
              displayCheckpoints.length === 0
                ? 'Seal at least 15 frames in Live Monitor, Multi-Device Wall, or Video Analysis to mint Checkpoint #1.'
                : 'Clear source, status, or search filters below to see all checkpoints.'
            }
          />
        ) : (
          <div className="overflow-x-auto pb-2">
            <div className="flex items-center gap-2 min-w-max py-1">
              {filteredCheckpoints.map((cp, idx) => {
                const st = normalizeCryptoStatus({ backendStatus, checkpoint: cp });
                const isSelected = Number(selectedCpNum) === Number(cp.checkpoint_number);

                return (
                  <React.Fragment key={cp.checkpoint_number}>
                    {idx > 0 && (
                      <div className="flex items-center px-0.5">
                        <div
                          className="h-0.5 w-6"
                          style={{
                            backgroundColor: st.status === 'FAILED' ? 'var(--fs-red)' : 'var(--fs-cyan)',
                          }}
                        />
                        <ArrowRight
                          className="w-3.5 h-3.5 -ml-1"
                          style={{
                            color: st.status === 'FAILED' ? 'var(--fs-red)' : 'var(--fs-cyan)',
                          }}
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedCpNum(cp.checkpoint_number)}
                      className="text-left p-3.5 rounded-2xl border w-52 shrink-0 transition-colors space-y-2"
                      style={{
                        backgroundColor: isSelected
                          ? 'var(--fs-accent-soft)'
                          : st.status === 'FAILED'
                          ? 'var(--fs-error-bg)'
                          : 'var(--fs-surface-2)',
                        borderColor: isSelected
                          ? 'var(--fs-cyan)'
                          : st.status === 'FAILED'
                          ? 'var(--fs-error-border)'
                          : 'var(--fs-border)',
                        boxShadow: isSelected ? 'var(--fs-glow-cyan)' : undefined,
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-xs">
                          CP #{cp.checkpoint_number}
                        </span>
                        <StatusIndicator label={st.status} tone={st.tone} pulse={st.pulse} size="xs" />
                      </div>
                      <div className="text-[11px] font-mono fs-text-muted truncate">
                        Frames #{cp.start_frame_id}–#{cp.end_frame_id}
                      </div>
                      <div className="text-[10px] font-mono truncate" style={{ color: 'var(--fs-cyan)' }}>
                        Head: {cp.chain_head?.slice(0, 14)}...
                      </div>
                      <div className="text-[9px] font-mono fs-text-subtle truncate">
                        {cp.session_id} · {(cp.created_at || '').split('T')[1]?.replace('Z', '') || '--'}
                      </div>
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}
      </DashboardPanel>

      {/* Shared Cryptographic Evidence Inspector when Checkpoint Selected */}
      {selectedCheckpoint && (
        <CryptographicEvidenceInspector
          mode="checkpoint"
          checkpoint={selectedCheckpoint}
          associatedFrame={frameById.get(Number(selectedCheckpoint.end_frame_id)) || null}
          incident={incidentByFrameId.get(Number(selectedCheckpoint.end_frame_id)) || null}
          publicKeyInfo={publicKeyInfo}
          backendStatus={backendStatus}
          onInspectFrame={onInspectFrame}
          onClose={() => setSelectedCpNum(null)}
        />
      )}

      {/* Filterable Checkpoints Ledger with Expandable Details */}
      <DashboardPanel
        title="Checkpoint Verification Ledger"
        subtitle={`${filteredCheckpoints.length} of ${displayCheckpoints.length} checkpoints displayed · Click any row to expand signatures and payload details`}
        icon={ShieldCheck}
        padding="none"
      >
        <div
          className="px-4 py-3 border-b fs-divider grid grid-cols-1 md:grid-cols-12 gap-2.5 font-mono text-xs"
          style={{ backgroundColor: 'var(--fs-surface-2)' }}
        >
          <div className="relative md:col-span-5">
            <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Search CP #, chain head, signature hex, fingerprint..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 fs-input"
            />
          </div>

          <div className="md:col-span-4">
            <select
              aria-label="Filter checkpoints by source/session"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-full fs-input"
            >
              <option value="ALL">All Sessions / Sources ({availableSessions.length})</option>
              {availableSessions.map((sess) => (
                <option key={sess} value={sess}>
                  {sourceLabelBySession.get(sess) || sess}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 flex flex-wrap items-center gap-1">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'VERIFIED', label: 'VERIFIED' },
              { id: 'FAILED', label: 'FAILED' },
              { id: 'PENDING', label: 'PENDING' },
            ].map((st) => {
              const active = statusFilter === st.id;
              return (
                <button
                  type="button"
                  key={st.id}
                  onClick={() => setStatusFilter(st.id)}
                  className="px-2.5 py-1.5 rounded-lg border text-[10px] font-bold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--fs-accent-soft)' : 'var(--fs-surface)',
                    borderColor: active ? 'var(--fs-cyan)' : 'var(--fs-border)',
                    color: active ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                  }}
                >
                  {st.label}
                </button>
              );
            })}
          </div>
        </div>

        {filteredCheckpoints.length === 0 ? (
          <div className="p-8 text-center font-mono text-xs fs-text-muted">
            No checkpoint records match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs border-collapse">
              <thead>
                <tr
                  className="text-[10px] uppercase fs-text-subtle border-b fs-divider"
                  style={{ backgroundColor: 'var(--fs-surface-2)' }}
                >
                  <th className="py-3 px-4">Checkpoint ID</th>
                  <th className="py-3 px-4">Source / Session</th>
                  <th className="py-3 px-4">Seq / Frame Span</th>
                  <th className="py-3 px-4">Timestamp (UTC)</th>
                  <th className="py-3 px-4">Anchored Chain Head</th>
                  <th className="py-3 px-4">Algorithm</th>
                  <th className="py-3 px-4">Signature Status</th>
                  <th className="py-3 px-4 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider">
                {filteredCheckpoints.map((cp) => {
                  const st = normalizeCryptoStatus({ backendStatus, checkpoint: cp });
                  const isExpanded = expandedCpNum === cp.checkpoint_number;
                  const sigLabel =
                    st.status === 'VERIFIED'
                      ? 'VERIFIED'
                      : cp.signature_valid === false
                      ? 'INVALID SIGNATURE'
                      : cp.chain_consistent === false
                      ? 'HEAD MISMATCH'
                      : st.status;

                  return (
                    <React.Fragment key={cp.checkpoint_number}>
                      <tr
                        onClick={() =>
                          setExpandedCpNum(isExpanded ? null : cp.checkpoint_number)
                        }
                        className="cursor-pointer hover:bg-[var(--fs-surface-2)] transition-colors"
                        style={st.status === 'FAILED' ? { backgroundColor: 'var(--fs-error-bg)' } : undefined}
                      >
                        <td className="py-3 px-4 font-bold whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--fs-cyan)' }}>
                            <Lock className="w-3.5 h-3.5" />
                            <span>CP #{cp.checkpoint_number}</span>
                          </span>
                        </td>
                        <td className="py-3 px-4 fs-text-muted max-w-[160px] truncate">
                          {sourceLabelBySession.get(cp.session_id) || cp.session_id || 'default'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap font-semibold">
                          Seq #{cp.end_frame_id}{' '}
                          <span className="fs-text-subtle text-[10px]">
                            (#{cp.start_frame_id}–#{cp.end_frame_id})
                          </span>
                        </td>
                        <td className="py-3 px-4 fs-text-muted text-[11px] whitespace-nowrap">
                          {(cp.created_at || cp.verified_at || '').replace('T', ' ').replace('Z', '') || '--'}
                        </td>
                        <td
                          className="py-3 px-4 max-w-[190px] truncate"
                          style={{ color: 'var(--fs-cyan)' }}
                          title={cp.chain_head}
                        >
                          {cp.chain_head}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">{cp.algorithm || 'Ed25519'}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <StatusIndicator label={sigLabel} tone={st.tone} pulse={st.pulse} size="xs" />
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--fs-cyan)' }}>
                            <span>{isExpanded ? 'Hide' : 'Expand'}</span>
                            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          </span>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr>
                          <td colSpan={8} className="p-4" style={{ backgroundColor: 'var(--fs-bg-alt)' }}>
                            <div className="space-y-3">
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <ForensicHashField
                                  compact
                                  label="Anchored Chain Head (FS1-LINK)"
                                  value={cp.chain_head}
                                  icon={Link2}
                                  tone="cyan"
                                />
                                <ForensicHashField
                                  compact
                                  label="Public-Key SHA-256 Fingerprint"
                                  value={cp.public_key_fingerprint || fpFull}
                                  icon={Key}
                                  tone="green"
                                />
                              </div>

                              <ForensicHashField
                                compact
                                label="Ed25519 Signature Hex (64 bytes)"
                                value={cp.signature_hex}
                                icon={ShieldCheck}
                                tone={st.status === 'FAILED' ? 'red' : 'blue'}
                              />

                              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl fs-surface-2 text-[11px]">
                                <span className="fs-text-muted">
                                  <strong>Verification Note:</strong>{' '}
                                  {cp.status_message ||
                                    'Click Verify Checkpoint Signatures above to run live Ed25519 validation against the backend public key.'}
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedCpNum(cp.checkpoint_number)}
                                    className="px-3 py-1 rounded-lg fs-card hover:border-[var(--fs-card-hover-border)] font-semibold"
                                  >
                                    Open in Inspector
                                  </button>
                                  {onInspectFrame && (
                                    <button
                                      type="button"
                                      onClick={() => onInspectFrame(cp.end_frame_id)}
                                      className="px-3 py-1 rounded-lg font-bold text-white dark:text-[#0B0D12]"
                                      style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                                    >
                                      Frame #{cp.end_frame_id}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DashboardPanel>

      {/* Trusted Producer Ed25519 Public Key Authority Panel */}
      <DashboardPanel
        title="Producer Ed25519 Public Key Identity"
        subtitle={publicKeyInfo?.key_storage || 'Private signing key isolated strictly on the backend'}
        icon={Key}
        actions={
          <div className="flex items-center gap-2">
            <CopyButton value={publicKeyInfo?.public_key_pem} label="Copy Public Key" />
            <button
              type="button"
              onClick={() => setShowPublicKeyPem((s) => !s)}
              className="p-1.5 rounded-lg fs-surface-2 fs-text-muted hover:text-[var(--fs-text)]"
              aria-label={showPublicKeyPem ? 'Collapse public key details' : 'Expand public key details'}
            >
              {showPublicKeyPem ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>
        }
      >
        {showPublicKeyPem && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 font-mono text-xs">
            <div className="lg:col-span-5 space-y-3">
              <ForensicHashField
                compact
                label="Public-Key SHA-256 Fingerprint"
                value={fpFull}
                placeholder={backendStatus === 'unavailable' ? 'Backend offline' : 'Awaiting public key...'}
                icon={Key}
                tone="green"
              />
              {publicKeyInfo?.public_key_hex && (
                <ForensicHashField
                  compact
                  label="Raw 32-Byte Public Key Hex"
                  value={publicKeyInfo.public_key_hex}
                  icon={Shield}
                  tone="cyan"
                />
              )}
              <p className="text-[11px] fs-text-muted leading-relaxed">
                {publicKeyInfo?.trust_note ||
                  'Private key material never leaves the backend signer service. Verifier checks rely exclusively on this SPKI public key.'}
              </p>
            </div>
            <div className="lg:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] fs-text-subtle uppercase">
                <span>Trusted Public Key (PEM — SubjectPublicKeyInfo)</span>
                <CopyButton value={publicKeyInfo?.public_key_pem} label="Copy PEM" />
              </div>
              <pre
                className="p-3.5 rounded-xl border fs-divider text-[11px] overflow-x-auto leading-relaxed select-all"
                style={{ backgroundColor: 'var(--fs-surface-2)' }}
              >
                {publicKeyInfo?.public_key_pem ||
                  (backendStatus === 'unavailable' ? 'Backend connection unavailable.' : 'Waiting for backend...')}
              </pre>
            </div>
          </div>
        )}
      </DashboardPanel>
    </div>
  );
}

export default CheckpointsView;
