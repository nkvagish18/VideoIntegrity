import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Eye,
  FileWarning,
  Film,
  FlaskConical,
  History,
  KeyRound,
  Link2,
  PlusSquare,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Trash2,
  X,
} from 'lucide-react';
import { FrameDetailModal } from '../FrameDetailModal';
import {
  CryptographicEvidenceInspector,
  classifyViolationCategory,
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

const PAGE_SIZE = 20;

const INCIDENT_LABELS = {
  FRAME_HASH_MISMATCH: 'Frame Hash Mismatch',
  DHASH_MISMATCH: 'Perceptual dHash Mismatch',
  MISSING_FRAME_BYTES: 'Missing Frame Data',
  DELETED_RECORD: 'Deleted Frame Record',
  INSERTED_FAKE_FRAME: 'Inserted Fake Frame',
  REORDERED_RECORD: 'Reordered Frame Record',
  BROKEN_PREVIOUS_LINK: 'Broken FS1-LINK Pointer',
  CHAIN_HASH_MISMATCH: 'Chain Hash Mismatch',
  INVALID_GENESIS_LINK: 'Invalid Genesis Link',
  REPLAY_ATTACK_DETECTED: 'Replay Attack Detected',
  STREAM_CUT_DETECTED: 'Abrupt Stream Cut',
  STREAM_INTERRUPTED: 'Stream Interrupted',
  CHECKPOINT_SIGNATURE_INVALID: 'Invalid Ed25519 Checkpoint Signature',
  SMART_CHAIN_FORGERY: 'Checkpoint History Forgery',
};

const QUICK_ATTACKS = [
  { id: 'pixel_manipulation', name: '1. Pixel Manipulation', icon: Skull },
  { id: 'delete_frames', name: '2. Frame Deletion', icon: Trash2 },
  { id: 'insert_fake_frame', name: '3. Frame Insertion', icon: PlusSquare },
  { id: 'swap_frames', name: '4. Frame Reordering', icon: ArrowLeftRight },
  { id: 'replay_old_footage', name: '5. Replay Attack', icon: History },
  { id: 'chain_alteration', name: '6. Chain Alteration', icon: FileWarning },
  { id: 'checkpoint_alteration', name: '7. Checkpoint Alteration', icon: Shield },
];

const ALL_CATEGORIES = [
  'ALL',
  'Frame Bytes Integrity',
  'FS1-LINK Chain Linkage',
  'Ed25519 Signature / Checkpoint Verification',
  'Live Stream Continuity',
];

function formatUtc(iso) {
  if (!iso) return '--';
  return String(iso).replace('T', ' ').replace('Z', ' UTC').slice(0, 23);
}

/**
 * Derive honest resolution / overlay state from real backend telemetry without inventing database columns.
 */
function deriveIncidentResolutionStatus({
  incident,
  streamState,
  verificationReport,
  lastResetResult,
}) {
  const isActiveTamper = Boolean(streamState?.tamper_active);
  const scenario = incident?.details?.attack_scenario;
  const resetAfterIncident =
    lastResetResult?.reset_at &&
    incident?.timestamp &&
    String(lastResetResult.reset_at) >= String(incident.timestamp) &&
    lastResetResult?.post_reset_verification?.is_valid === true &&
    !lastResetResult?.verified_error;

  if (isActiveTamper) {
    const matchesActiveReport =
      !verificationReport?.violations?.length ||
      verificationReport.violations.some(
        (v) =>
          (incident.frame_id != null && Number(v.frame_id) === Number(incident.frame_id)) ||
          v.violation_type === incident.incident_type
      );
    if (matchesActiveReport || scenario) {
      return {
        key: 'active_simulation',
        label: scenario ? 'Active Simulation Overlay' : 'Active Violation',
        tone: 'red',
        pulse: true,
        detail: 'Isolated simulation overlay or active verification violation is currently flagged in telemetry.',
      };
    }
  }

  if (scenario && (!isActiveTamper && (resetAfterIncident || streamState?.integrity_status === 'INTACT'))) {
    return {
      key: 'simulation_reset',
      label: 'Simulation Reset · Vault Intact',
      tone: 'green',
      pulse: false,
      detail: 'Simulation copy was discarded cleanly; historical audit record preserved and original vault verified INTACT.',
    };
  }

  if (verificationReport?.is_valid === false) {
    const stillFlagged = verificationReport.violations?.some(
      (v) =>
        (incident.frame_id != null && Number(v.frame_id) === Number(incident.frame_id)) ||
        v.violation_type === incident.incident_type
    );
    if (stillFlagged) {
      return {
        key: 'active_violation',
        label: 'Active Violation',
        tone: 'red',
        pulse: true,
        detail: 'Current backend verification still detects this violation.',
      };
    }
  }

  if (streamState?.integrity_status === 'INTACT' || verificationReport?.is_valid === true) {
    return {
      key: 'verified_since',
      label: 'Vault Verified Intact',
      tone: 'cyan',
      pulse: false,
      detail: 'Latest backend verification confirmed production records intact since this historical event.',
    };
  }

  return {
    key: 'logged',
    label: 'Logged · Audit Record',
    tone: 'amber',
    pulse: false,
    detail: 'Recorded backend forensic incident.',
  };
}

export function IncidentForensicsView({
  streamState,
  tamperAlert,
  incidents = [],
  chainRecords = [],
  checkpoints = [],
  sources = [],
  publicKeyInfo = null,
  verificationReport = null,
  backendStatus = 'connected',
  simulationHistory = [],
  lastResetResult = null,
  onSimulateTamper,
  onResetDemonstration,
  onInspectFrame,
  onOpenReplay,
  onOpenAttackLab,
  onNavigate,
  onVerifyChain,
  isLoading = false,
  readOnly = false,
}) {
  const [search, setSearch] = useState('');
  const [severityFilter, setSeverityFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);

  const [selectedIncidentId, setSelectedIncidentId] = useState(null);
  const [showInspector, setShowInspector] = useState(true);
  const [byteModalFrame, setByteModalFrame] = useState(null);

  // Collapsible Quick Sandbox Launch (preserves direct quick trigger compatibility)
  const [showQuickLab, setShowQuickLab] = useState(false);
  const [selectedAttack, setSelectedAttack] = useState('pixel_manipulation');
  const [targetFrameId, setTargetFrameId] = useState('');
  const [swapFrameId, setSwapFrameId] = useState('');
  const [quickError, setQuickError] = useState(null);

  const recordByFrameId = useMemo(() => {
    const m = new Map();
    (chainRecords || []).forEach((r) => m.set(Number(r.frame_id), r));
    return m;
  }, [chainRecords]);

  const sourceById = useMemo(() => {
    const m = new Map();
    (sources || []).forEach((s) => m.set(s.source_id, s));
    return m;
  }, [sources]);

  const enrichIncident = useMemo(() => {
    return (incidents || []).map((inc) => {
      const rec = inc.frame_id != null ? recordByFrameId.get(Number(inc.frame_id)) || null : null;
      const srcId = rec?.source_id || null;
      const srcObj = srcId ? sourceById.get(srcId) || null : null;
      const cp =
        (checkpoints || []).find(
          (c) =>
            (inc.frame_id != null && Number(c.end_frame_id) === Number(inc.frame_id)) ||
            (inc.incident_type === 'CHECKPOINT_SIGNATURE_INVALID' &&
              inc.frame_id != null &&
              Number(c.start_frame_id) <= Number(inc.frame_id) &&
              Number(inc.frame_id) <= Number(c.end_frame_id))
        ) ||
        (inc.frame_id != null
          ? (checkpoints || []).find(
              (c) =>
                Number(c.start_frame_id) <= Number(inc.frame_id) &&
                Number(inc.frame_id) <= Number(c.end_frame_id)
            )
          : null) ||
        null;

      const category = classifyViolationCategory(inc.incident_type);
      const resStatus = deriveIncidentResolutionStatus({
        incident: inc,
        streamState,
        verificationReport,
        lastResetResult,
      });

      const verCp = cp
        ? (verificationReport?.checkpoint_results || []).find(
            (r) => Number(r.checkpoint_number) === Number(cp.checkpoint_number)
          ) || cp
        : null;

      return {
        inc,
        record: rec,
        sourceId: srcId,
        sourceLabel: srcObj
          ? `${srcObj.device_name || srcId} [${srcId}]`
          : srcId || rec?.device_id || inc.session_id || 'default',
        checkpoint: verCp,
        category,
        resolutionStatus: resStatus,
      };
    });
  }, [incidents, recordByFrameId, sourceById, checkpoints, streamState, verificationReport, lastResetResult]);

  const severityOptions = useMemo(() => {
    const set = new Set((incidents || []).map((i) => i.severity).filter(Boolean));
    return ['ALL', ...Array.from(set)];
  }, [incidents]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichIncident.filter(({ inc, sourceLabel, category, resolutionStatus, checkpoint }) => {
      if (severityFilter !== 'ALL' && inc.severity !== severityFilter) return false;
      if (categoryFilter !== 'ALL' && category !== categoryFilter) return false;
      if (statusFilter !== 'ALL' && resolutionStatus.key !== statusFilter) return false;
      if (!q) return true;
      return (
        String(inc.incident_id || '').toLowerCase().includes(q) ||
        String(inc.incident_type || '').toLowerCase().includes(q) ||
        String(inc.description || '').toLowerCase().includes(q) ||
        String(inc.session_id || '').toLowerCase().includes(q) ||
        String(sourceLabel || '').toLowerCase().includes(q) ||
        String(inc.frame_id ?? '').includes(q) ||
        String(inc.details?.attack_scenario || '').toLowerCase().includes(q) ||
        String(inc.expected_hash || '').toLowerCase().includes(q) ||
        String(inc.actual_hash || '').toLowerCase().includes(q) ||
        (checkpoint && `cp #${checkpoint.checkpoint_number}`.includes(q))
      );
    });
  }, [enrichIncident, search, severityFilter, categoryFilter, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, safePage]);

  useEffect(() => {
    setPage(1);
  }, [search, severityFilter, categoryFilter, statusFilter]);

  // Keep detail panel synced with first available or clicked incident
  const selectedEntry = useMemo(() => {
    if (!enrichIncident.length) return null;
    if (selectedIncidentId) {
      const match = enrichIncident.find((e) => e.inc.incident_id === selectedIncidentId);
      if (match) return match;
    }
    return filteredRows[0] || enrichIncident[0] || null;
  }, [enrichIncident, filteredRows, selectedIncidentId]);

  const criticalCount = useMemo(
    () => incidents.filter((i) => String(i.severity || '').toUpperCase() === 'CRITICAL').length,
    [incidents]
  );
  const warningCount = useMemo(
    () => incidents.filter((i) => String(i.severity || '').toUpperCase() === 'WARNING').length,
    [incidents]
  );

  // Timeline events strictly grounded in backend telemetry for selectedEntry
  const selectedIncidentTimeline = useMemo(() => {
    if (!selectedEntry) return [];
    const { inc, record, checkpoint, resolutionStatus } = selectedEntry;
    const events = [];

    if (record?.timestamp) {
      events.push({
        id: 'sealed',
        title: `Frame #${record.frame_id} Sealed`,
        timestamp: record.timestamp,
        desc: `SHA-256 ${String(record.frame_hash || '').slice(0, 14)}... chained under ${record.chain_protocol || 'FS1-LINK'}.`,
        tone: 'cyan',
        onClick: onInspectFrame ? () => onInspectFrame(record.frame_id) : null,
      });
    }

    if (checkpoint?.created_at) {
      events.push({
        id: 'cp',
        title: `Ed25519 Checkpoint #${checkpoint.checkpoint_number} Signed`,
        timestamp: checkpoint.created_at,
        desc: `Anchored frames #${checkpoint.start_frame_id}–#${checkpoint.end_frame_id}.`,
        tone: checkpoint.signature_valid === false ? 'red' : 'green',
        onClick: onNavigate ? () => onNavigate('checkpoints') : null,
      });
    }

    const simRun = simulationHistory.find(
      (s) =>
        (s.incident_ids && s.incident_ids.includes(inc.incident_id)) ||
        (inc.details?.verification_id && s.verification?.verification_id === inc.details.verification_id)
    );
    if (simRun?.applied_at) {
      events.push({
        id: 'sim',
        title: `Simulation '${simRun.tamper_type}' Executed`,
        timestamp: simRun.applied_at,
        desc: `Run ${simRun.tamper_id} targeted isolated sandbox table sim_*.`,
        tone: 'amber',
        onClick: onOpenAttackLab || null,
      });
    }

    events.push({
      id: 'incident',
      title: `Incident Created: ${INCIDENT_LABELS[inc.incident_type] || inc.incident_type}`,
      timestamp: inc.timestamp,
      desc: inc.description,
      tone: 'red',
      onClick: null,
    });

    const resetTimestamp = simRun?.reset_at || lastResetResult?.reset_at;
    const postVer = simRun?.post_reset_verification || lastResetResult?.post_reset_verification;
    if (resetTimestamp && (!inc.timestamp || String(resetTimestamp) >= String(inc.timestamp))) {
      events.push({
        id: 'reset',
        title: `Simulation Reset & Post-Reset Verification (${postVer?.status || resolutionStatus.label})`,
        timestamp: postVer?.verified_at || resetTimestamp,
        desc: `Isolated sim_* discarded; backend verified ${postVer?.valid_records ?? 0}/${postVer?.total_records ?? 0} production record(s).`,
        tone: postVer?.is_valid ? 'green' : 'amber',
        onClick: null,
      });
    }

    return events;
  }, [selectedEntry, simulationHistory, lastResetResult, onInspectFrame, onNavigate, onOpenAttackLab]);

  const handleRunQuickAttack = async () => {
    if (!onSimulateTamper) return;
    setQuickError(null);
    try {
      await onSimulateTamper({
        tamper_type: selectedAttack,
        target_frame_id: targetFrameId ? Number(targetFrameId) : null,
        swap_with_frame_id: swapFrameId ? Number(swapFrameId) : null,
        fresh_snapshot: true,
        details: {},
      });
    } catch (err) {
      setQuickError(err?.message || 'Simulation launch failed.');
    }
  };

  const handleReset = async () => {
    if (!onResetDemonstration) return;
    setQuickError(null);
    try {
      await onResetDemonstration(false);
    } catch (err) {
      setQuickError(err?.message || 'Reset failed.');
    }
  };

  const verdictMeta = normalizeCryptoStatus({
    backendStatus,
    verificationReport,
    integrityStatus: streamState?.integrity_status,
  });

  const inspectorViolation = useMemo(() => {
    if (!selectedEntry) return null;
    const { inc } = selectedEntry;
    return {
      violation_type: inc.incident_type,
      message: inc.description,
      expected: inc.expected_hash,
      actual: inc.actual_hash,
      frame_id: inc.frame_id,
    };
  }, [selectedEntry]);

  return (
    <div className="space-y-6 animate-fs-fade">
      {/* Header */}
      <SectionHeader
        eyebrow="INCIDENT RESPONSE CENTRE"
        title="Forensic Security Incident Registry & Response"
        description="Audit cryptographically verified security incidents, inspect expected-vs-actual hash evidence, trace timelines, and navigate directly to affected frames or Forensic Replay."
        icon={ShieldAlert}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!readOnly && onVerifyChain && (
              <button
                type="button"
                onClick={onVerifyChain}
                disabled={isLoading || backendStatus === 'unavailable'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] disabled:opacity-45 transition"
              >
                <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                <span>Verify Vault</span>
              </button>
            )}
            {!readOnly && (tamperAlert || streamState?.tamper_active) && onResetDemonstration && (
              <button
                type="button"
                onClick={handleReset}
                disabled={isLoading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] disabled:opacity-45 transition hover:brightness-110"
                style={{ backgroundColor: 'var(--fs-green)' }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset &amp; Verify Vault</span>
              </button>
            )}
            {onOpenAttackLab && (
              <button
                type="button"
                onClick={onOpenAttackLab}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                <span>{readOnly ? 'View Attack Lab' : 'Open Attack Lab'}</span>
              </button>
            )}
          </div>
        }
      />

      {/* Top KPI Telemetry */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Persisted Incidents"
          value={incidents.length}
          sub={`${filteredRows.length} matching active filter(s)`}
          icon={ShieldAlert}
          tone={incidents.length > 0 ? 'amber' : 'neutral'}
        />
        <MetricCard
          label="Severity Breakdown"
          value={`${criticalCount} CRIT · ${warningCount} WARN`}
          sub="Real AlertSeverity values logged by backend"
          icon={AlertTriangle}
          tone={criticalCount > 0 ? 'red' : 'neutral'}
        />
        <MetricCard
          label="Simulation Overlay"
          value={streamState?.tamper_active ? 'ACTIVE' : 'CLEAN'}
          sub={
            streamState?.tamper_active
              ? 'Isolated sim_* tampering active (vault safe)'
              : 'No active simulation overlay on active view'
          }
          icon={FlaskConical}
          tone={streamState?.tamper_active ? 'red' : 'green'}
        />
        <MetricCard
          label="Vault Integrity State"
          value={verdictMeta.status}
          sub={
            verificationReport
              ? `${verificationReport.valid_records}/${verificationReport.total_records} valid (${verificationReport.duration_ms}ms)`
              : `Backend integrity status: ${streamState?.integrity_status || 'EMPTY'}`
          }
          icon={verdictMeta.status === 'FAILED' ? ShieldAlert : ShieldCheck}
          tone={verdictMeta.tone}
          unavailable={backendStatus === 'unavailable'}
        />
      </div>

      {/* Active Tamper Alert Banner */}
      {(tamperAlert || streamState?.tamper_active) && (
        <div className="p-4 fs-alert-danger font-mono text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: 'var(--fs-red)' }} />
            <div className="min-w-0">
              <div className="font-bold text-sm font-display">
                Active Security Violation Flagged
                {tamperAlert?.affected_frame_ids?.[0] ? ` — Frame #${tamperAlert.affected_frame_ids[0]}` : ''}
              </div>
              <p className="font-sans text-xs opacity-95 mt-0.5">
                {tamperAlert?.summary || 'An active simulation overlay or verification violation requires review or simulation reset.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {tamperAlert?.affected_frame_ids?.[0] && onInspectFrame && (
              <button
                type="button"
                onClick={() => onInspectFrame(tamperAlert.affected_frame_ids[0])}
                className="px-3.5 py-1.5 rounded-xl text-white font-bold inline-flex items-center gap-1.5 transition hover:brightness-110"
                style={{ backgroundColor: 'var(--fs-red)' }}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Inspect Frame #{tamperAlert.affected_frame_ids[0]}</span>
              </button>
            )}
            {onResetDemonstration && (
              <button
                type="button"
                onClick={handleReset}
                disabled={isLoading}
                className="px-3.5 py-1.5 rounded-xl text-white dark:text-[#0B0D12] font-bold inline-flex items-center gap-1.5 transition hover:brightness-110 disabled:opacity-45"
                style={{ backgroundColor: 'var(--fs-green)' }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Simulation</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Incident Registry & Filters */}
      <DashboardPanel
        title={`Security Incident Registry (${filteredRows.length})`}
        subtitle="Select any incident to open full forensic detail, expected-vs-actual hashes, event timeline, and cryptographic inspector."
        icon={ShieldAlert}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {(search || severityFilter !== 'ALL' || categoryFilter !== 'ALL' || statusFilter !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSeverityFilter('ALL');
                  setCategoryFilter('ALL');
                  setStatusFilter('ALL');
                }}
                className="px-2.5 py-1 rounded-lg fs-surface-2 text-[11px] font-mono fs-text-muted hover:text-[var(--fs-text)]"
              >
                Clear Filters
              </button>
            )}
          </div>
        }
        bodyClassName="space-y-4"
      >
        {/* Filter Toolbar */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, violation, session, source, frame #, or hash..."
              className="fs-input w-full pl-9"
            />
          </div>
          <div className="md:col-span-2">
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              aria-label="Filter by severity"
              className="fs-input w-full"
            >
              {severityOptions.map((sev) => (
                <option key={sev} value={sev}>
                  {sev === 'ALL' ? 'All Severities' : sev}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="fs-input w-full"
            >
              {ALL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === 'ALL' ? 'All Attack Categories' : cat}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="fs-input w-full"
            >
              <option value="ALL">All Statuses</option>
              <option value="active_simulation">Active Sim / Overlay</option>
              <option value="active_violation">Active Violation</option>
              <option value="simulation_reset">Simulation Reset</option>
              <option value="verified_since">Vault Verified Intact</option>
            </select>
          </div>
        </div>

        {/* Paginated Incident Table */}
        {filteredRows.length === 0 ? (
          <EmptyState
            compact
            icon={ShieldCheck}
            title={
              incidents.length === 0
                ? 'No Security Incidents Logged'
                : 'No Incidents Match Current Filters'
            }
            description={
              incidents.length === 0
                ? 'Your video streams and baselines have generated zero tamper or stream-continuity alerts.'
                : 'Try clearing the search query or filter dropdowns above.'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto rounded-xl border fs-divider">
              <table className="w-full text-left font-mono text-xs border-collapse">
                <thead>
                  <tr className="border-b fs-divider fs-surface-2 fs-text-muted text-[10px] uppercase">
                    <th className="py-2.5 px-3.5">Incident / Time</th>
                    <th className="py-2.5 px-3.5">Severity</th>
                    <th className="py-2.5 px-3.5">Category &amp; Violation</th>
                    <th className="py-2.5 px-3.5">Source / Session</th>
                    <th className="py-2.5 px-3.5">Frame / CP</th>
                    <th className="py-2.5 px-3.5">Status</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y fs-divider text-[11px]">
                  {pagedRows.map((entry) => {
                    const { inc, sourceLabel, checkpoint, category, resolutionStatus } = entry;
                    const isSelected = selectedEntry?.inc.incident_id === inc.incident_id;
                    const isCritical = String(inc.severity || '').toUpperCase() === 'CRITICAL';
                    return (
                      <tr
                        key={inc.incident_id}
                        onClick={() => setSelectedIncidentId(inc.incident_id)}
                        className="cursor-pointer transition-colors"
                        style={{
                          backgroundColor: isSelected ? 'var(--fs-accent-soft)' : undefined,
                        }}
                      >
                        <td className="py-2.5 px-3.5">
                          <div className="font-bold">{inc.incident_id}</div>
                          <div className="text-[10px] fs-text-subtle">{formatUtc(inc.timestamp)}</div>
                        </td>
                        <td className="py-2.5 px-3.5">
                          <StatusIndicator
                            label={inc.severity || 'UNKNOWN'}
                            tone={isCritical ? 'red' : 'amber'}
                            size="xs"
                          />
                        </td>
                        <td className="py-2.5 px-3.5 max-w-[240px]">
                          <div className="font-bold truncate" style={{ color: 'var(--fs-red)' }}>
                            {INCIDENT_LABELS[inc.incident_type] || inc.incident_type}
                          </div>
                          <div className="text-[10px] fs-text-muted truncate">{category}</div>
                        </td>
                        <td className="py-2.5 px-3.5 max-w-[180px]">
                          <div className="truncate font-semibold">{sourceLabel}</div>
                          <div className="text-[10px] fs-text-subtle truncate">
                            {inc.details?.attack_scenario
                              ? `sim:${inc.details.attack_scenario}`
                              : `sess:${inc.session_id}`}
                          </div>
                        </td>
                        <td className="py-2.5 px-3.5">
                          <div className="font-bold" style={{ color: 'var(--fs-cyan)' }}>
                            {inc.frame_id != null ? `Frame #${inc.frame_id}` : '--'}
                          </div>
                          {checkpoint && (
                            <div className="text-[10px] fs-text-subtle">CP #{checkpoint.checkpoint_number}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3.5">
                          <StatusIndicator
                            label={resolutionStatus.label}
                            tone={resolutionStatus.tone}
                            pulse={resolutionStatus.pulse}
                            size="xs"
                          />
                        </td>
                        <td className="py-2.5 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                            {inc.frame_id != null && onInspectFrame && (
                              <button
                                type="button"
                                onClick={() => onInspectFrame(inc.frame_id)}
                                className="px-2 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[10px] font-semibold"
                              >
                                Explorer
                              </button>
                            )}
                            {onOpenReplay && (
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenReplay({
                                    frameId: inc.frame_id,
                                    sessionId: inc.session_id,
                                    sourceId: entry.sourceId,
                                  })
                                }
                                className="px-2 py-1 rounded-lg fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[10px] font-semibold"
                              >
                                Replay
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono fs-text-muted">
                <span>
                  Page {safePage} of {totalPages} ({filteredRows.length} total)
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded-lg fs-surface-2 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </DashboardPanel>

      {/* Selected Incident Detail Drawer + Timeline + Inline Evidence Inspector */}
      {selectedEntry && (
        <DashboardPanel
          title={`Incident Investigation Detail — ${selectedEntry.inc.incident_id}`}
          subtitle={`${selectedEntry.category} · Detected ${formatUtc(selectedEntry.inc.timestamp)}`}
          icon={Eye}
          glow={selectedEntry.resolutionStatus.tone === 'red' ? 'red' : 'none'}
          status={
            <StatusIndicator
              label={selectedEntry.resolutionStatus.label}
              tone={selectedEntry.resolutionStatus.tone}
              pulse={selectedEntry.resolutionStatus.pulse}
            />
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {selectedEntry.inc.frame_id != null && onInspectFrame && (
                <button
                  type="button"
                  onClick={() => onInspectFrame(selectedEntry.inc.frame_id)}
                  className="px-3 py-1.5 rounded-xl text-[11px] font-mono font-bold text-white dark:text-[#0B0D12] inline-flex items-center gap-1.5 transition hover:brightness-110"
                  style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Open Frame #{selectedEntry.inc.frame_id}</span>
                </button>
              )}
              {onOpenReplay && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenReplay({
                      frameId: selectedEntry.inc.frame_id,
                      sessionId: selectedEntry.inc.session_id,
                      sourceId: selectedEntry.sourceId,
                    })
                  }
                  className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1.5"
                >
                  <Film className="w-3.5 h-3.5" />
                  <span>Forensic Replay</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowInspector((prev) => !prev)}
                className="px-3 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono font-semibold inline-flex items-center gap-1.5"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{showInspector ? 'Hide Evidence Inspector' : 'Open Evidence Inspector'}</span>
              </button>
            </div>
          }
          bodyClassName="space-y-5"
        >
          {/* Structured Backend Metadata Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 font-mono text-xs">
            <div className="p-3 rounded-xl fs-surface-2">
              <span className="text-[9px] fs-text-subtle uppercase block">Severity</span>
              <span className="font-bold mt-0.5 block" style={{ color: 'var(--fs-red)' }}>
                {selectedEntry.inc.severity || '--'}
              </span>
            </div>
            <div className="p-3 rounded-xl fs-surface-2 truncate">
              <span className="text-[9px] fs-text-subtle uppercase block">Violation Type</span>
              <span className="font-bold mt-0.5 block truncate">{selectedEntry.inc.incident_type}</span>
            </div>
            <div className="p-3 rounded-xl fs-surface-2 truncate">
              <span className="text-[9px] fs-text-subtle uppercase block">Source / Session</span>
              <span className="font-semibold mt-0.5 block truncate">{selectedEntry.sourceLabel}</span>
            </div>
            <div className="p-3 rounded-xl fs-surface-2">
              <span className="text-[9px] fs-text-subtle uppercase block">Affected Frame / CP</span>
              <span className="font-bold mt-0.5 block" style={{ color: 'var(--fs-cyan)' }}>
                {selectedEntry.inc.frame_id != null ? `#${selectedEntry.inc.frame_id}` : '--'}
                {selectedEntry.checkpoint ? ` · CP #${selectedEntry.checkpoint.checkpoint_number}` : ''}
              </span>
            </div>
            <div className="p-3 rounded-xl fs-surface-2">
              <span className="text-[9px] fs-text-subtle uppercase block">Verification Result</span>
              <span className="font-bold mt-0.5 block">{selectedEntry.inc.verification_result || '--'}</span>
            </div>
            <div className="p-3 rounded-xl fs-surface-2">
              <span className="text-[9px] fs-text-subtle uppercase block">Signature Status</span>
              <span className="font-bold mt-0.5 block">{selectedEntry.inc.signature_status || '--'}</span>
            </div>
          </div>

          {/* Description + Expected vs Actual Values */}
          <div className="p-3.5 rounded-xl border fs-divider fs-surface-2 space-y-3">
            <div className="text-xs font-sans leading-relaxed">{selectedEntry.inc.description}</div>
            {(selectedEntry.inc.expected_hash || selectedEntry.inc.actual_hash) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <ForensicHashField
                  compact
                  label="Expected Hash / Binding Value"
                  value={selectedEntry.inc.expected_hash}
                  tone="green"
                />
                <ForensicHashField
                  compact
                  label="Actual Observed Value"
                  value={selectedEntry.inc.actual_hash || 'MISSING'}
                  tone="red"
                />
              </div>
            )}
            <div className="text-[11px] font-mono fs-text-muted">
              Status Context: {selectedEntry.resolutionStatus.detail}
            </div>
          </div>

          {/* Incident Event Timeline */}
          <div className="space-y-2.5">
            <div className="text-xs font-mono font-bold uppercase tracking-wider fs-text-muted flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
              <span>Incident Event Timeline</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {selectedIncidentTimeline.map((ev) => (
                <div
                  key={ev.id}
                  onClick={() => ev.onClick?.()}
                  className={`p-3 rounded-xl border fs-surface-2 space-y-1 ${
                    ev.onClick ? 'cursor-pointer hover:border-[var(--fs-card-hover-border)]' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] font-mono fs-text-subtle">
                    <span>{formatUtc(ev.timestamp)}</span>
                    <StatusIndicator label={ev.id.toUpperCase()} tone={ev.tone} size="xs" />
                  </div>
                  <div className="font-display font-bold text-xs">{ev.title}</div>
                  <p className="text-[11px] fs-text-muted leading-snug">{ev.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Embedded Cryptographic Evidence Inspector */}
          {showInspector && (selectedEntry.record || selectedEntry.checkpoint) && (
            <CryptographicEvidenceInspector
              mode={
                selectedEntry.inc.incident_type === 'CHECKPOINT_SIGNATURE_INVALID' && selectedEntry.checkpoint
                  ? 'checkpoint'
                  : selectedEntry.record
                  ? 'record'
                  : 'checkpoint'
              }
              record={selectedEntry.record}
              checkpoint={selectedEntry.checkpoint}
              associatedFrame={selectedEntry.record}
              incident={selectedEntry.inc}
              violation={inspectorViolation}
              verificationReport={verificationReport}
              backendStatus={backendStatus}
              publicKeyInfo={publicKeyInfo}
              onInspectFrame={onInspectFrame}
              onOpenByteModal={(rec) => setByteModalFrame(rec)}
            />
          )}
        </DashboardPanel>
      )}

      {/* Collapsible Quick Attack Sandbox Drawer (hidden in Read-Only Observer Mode) */}
      {!readOnly && onSimulateTamper && (
        <DashboardPanel
          title="Quick Isolated Simulation Trigger"
          subtitle="Need to generate a fresh isolated incident quickly while viewing the registry? Expand to launch any scenario into sim_*."
          icon={FlaskConical}
          actions={
            <button
              type="button"
              onClick={() => setShowQuickLab((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl fs-surface-2 text-xs font-mono font-semibold"
            >
              {showQuickLab ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              <span>{showQuickLab ? 'Collapse Quick Trigger' : 'Expand Quick Trigger'}</span>
            </button>
          }
          bodyClassName={showQuickLab ? 'space-y-4' : 'hidden'}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {QUICK_ATTACKS.map((atk) => {
              const Icon = atk.icon;
              const active = selectedAttack === atk.id;
              return (
                <button
                  key={atk.id}
                  type="button"
                  onClick={() => setSelectedAttack(atk.id)}
                  className="text-left p-3 rounded-xl border text-xs font-mono transition flex items-center gap-2"
                  style={{
                    backgroundColor: active ? 'var(--fs-error-bg)' : 'var(--fs-surface-2)',
                    borderColor: active ? 'var(--fs-red)' : 'var(--fs-border)',
                  }}
                >
                  <Icon className="w-4 h-4 shrink-0" style={{ color: active ? 'var(--fs-red)' : 'var(--fs-text-muted)' }} />
                  <span className="font-bold truncate">{atk.name}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3 p-3.5 rounded-xl fs-surface-2 font-mono text-xs">
            <div className="flex flex-wrap gap-3">
              <div>
                <label className="text-[10px] fs-text-muted block mb-1">Target Frame # (Optional)</label>
                <input
                  type="number"
                  min="1"
                  placeholder="Auto"
                  value={targetFrameId}
                  onChange={(e) => setTargetFrameId(e.target.value)}
                  className="fs-input w-36"
                />
              </div>
              {selectedAttack === 'swap_frames' && (
                <div>
                  <label className="text-[10px] fs-text-muted block mb-1">Swap With Frame #</label>
                  <input
                    type="number"
                    min="1"
                    placeholder="Adjacent"
                    value={swapFrameId}
                    onChange={(e) => setSwapFrameId(e.target.value)}
                    className="fs-input w-36"
                  />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleRunQuickAttack}
              disabled={isLoading || (streamState?.frames_captured || 0) === 0 || backendStatus === 'unavailable'}
              className="px-5 py-2 rounded-xl text-white font-bold inline-flex items-center gap-2 transition hover:brightness-110 disabled:opacity-45"
              style={{ backgroundColor: 'var(--fs-red)' }}
            >
              <Skull className="w-4 h-4" />
              <span>Launch Isolated Attack</span>
            </button>
          </div>

          {quickError && <div className="p-3 fs-alert-danger text-xs font-mono">{quickError}</div>}
        </DashboardPanel>
      )}

      {byteModalFrame && (
        <FrameDetailModal
          frame={byteModalFrame}
          isViolated
          violation={inspectorViolation}
          onClose={() => setByteModalFrame(null)}
        />
      )}
    </div>
  );
}

export default IncidentForensicsView;
