import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Clock,
  Eye,
  FileCheck2,
  Film,
  FlaskConical,
  Hash,
  History,
  KeyRound,
  Link2,
  Lock,
  Monitor,
  Play,
  PlusSquare,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Smartphone,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import { apiConfig } from '../../services/api';
import { FrameDetailModal } from '../FrameDetailModal';
import {
  CryptographicEvidenceInspector,
  LAB_STATES,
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

const AttackSimulationVisualizer = lazy(() =>
  import('./AttackSimulationVisualizer')
);

const ATTACK_SCENARIOS = [
  {
    id: 'pixel_manipulation',
    number: 1,
    name: 'Pixel Modification',
    badge: 'SHA-256 + dHash',
    icon: Skull,
    desc: 'Alters rendered pixel regions in an isolated frame copy while leaving stored hashes intact.',
    whatSimulated: 'Erases/blurs a central pixel region inside the isolated JPEG copy (`sim_frame_blobs`).',
    affectedComponent: 'Isolated JPEG Frame Payload (`sim_frame_blobs`)',
    expectedDetection: 'FRAME_HASH_MISMATCH (plus perceptual dHash drift)',
    mechanism: 'SHA-256 byte digest recomputation & perceptual 64-bit dHash comparison',
    requiresTwoFrames: false,
    requiresCheckpoint: false,
  },
  {
    id: 'delete_frames',
    number: 2,
    name: 'Frame Deletion / Stream Cut',
    badge: 'Sequence Continuity',
    icon: Trash2,
    desc: 'Removes a sealed frame from the isolated chain (or simulates an abrupt live stream heartbeat cut).',
    whatSimulated: 'Deletes the selected frame record from `sim_chain_records`, or drops stream heartbeat (`cut_video_stream`).',
    affectedComponent: 'Isolated Chain Sequence (`sim_chain_records`) / Stream Continuity',
    expectedDetection: 'DELETED_RECORD + BROKEN_PREVIOUS_LINK (or STREAM_CUT_DETECTED)',
    mechanism: 'Monotonic `frame_id` continuity check & FS1-LINK `previous_hash` chain check',
    requiresTwoFrames: false,
    requiresCheckpoint: false,
    supportsStreamCutMode: true,
  },
  {
    id: 'insert_fake_frame',
    number: 3,
    name: 'Frame Insertion',
    badge: 'Unauthorized Inject',
    icon: PlusSquare,
    desc: 'Injects an unauthorized synthetic frame into the isolated sequence without producer signing.',
    whatSimulated: 'Inserts a forged JPEG frame marked `injected_fake` into the isolated chain sequence.',
    affectedComponent: 'Isolated Chain Sequence & Downstream Pointer Links',
    expectedDetection: 'INSERTED_FAKE_FRAME + REORDERED_RECORD / BROKEN_PREVIOUS_LINK',
    mechanism: 'Producer source authentication & strict FS1-LINK sequence continuity',
    requiresTwoFrames: false,
    requiresCheckpoint: false,
  },
  {
    id: 'swap_frames',
    number: 4,
    name: 'Frame Reordering',
    badge: 'Link Order',
    icon: ArrowLeftRight,
    desc: 'Swaps the positions of two frames in the isolated sequence, breaking monotonic linkage.',
    whatSimulated: 'Transposes two sealed records inside `sim_chain_records` without re-signing sequence.',
    affectedComponent: 'Isolated Record Order & Adjacent `previous_hash` Links',
    expectedDetection: 'REORDERED_RECORD + BROKEN_PREVIOUS_LINK',
    mechanism: 'Strict increasing `frame_id` sequence enforcement & FS1-LINK chaining',
    requiresTwoFrames: true,
    requiresCheckpoint: false,
  },
  {
    id: 'replay_old_footage',
    number: 5,
    name: 'Replay of Earlier Frame',
    badge: 'Session Binding',
    icon: History,
    desc: 'Replays an earlier frame carrying stale session credentials into the end of the active stream.',
    whatSimulated: 'Appends an older captured frame stamped with `replayed_old_session_20250101`.',
    affectedComponent: 'Session Provenance Binding (`session_id`)',
    expectedDetection: 'REPLAY_ATTACK_DETECTED (+ broken sequence monotonicity)',
    mechanism: 'Expected producer `session_id` provenance check per stream/device',
    requiresTwoFrames: false,
    requiresCheckpoint: false,
  },
  {
    id: 'chain_alteration',
    number: 6,
    name: 'Chain Hash Modification',
    badge: 'FS1-LINK + Ed25519',
    icon: Link2,
    desc: 'Corrupts a stored chain hash link directly, or recomputes downstream hashes (`smart_chain_forgery`).',
    whatSimulated: 'Mutates `chain_hash` directly, or tampers pixels AND recomputes all downstream FS1-LINK hashes.',
    affectedComponent: 'Isolated FS1-LINK Chain Hashes (`chain_hash` / `previous_hash`)',
    expectedDetection: 'CHAIN_HASH_MISMATCH (or SMART_CHAIN_FORGERY against signed checkpoint)',
    mechanism: 'Deterministic FS1-LINK hash recomputation & Ed25519 signed checkpoint head anchor',
    requiresTwoFrames: false,
    requiresCheckpoint: false,
    supportsSmartMode: true,
  },
  {
    id: 'checkpoint_alteration',
    number: 7,
    name: 'Signed Checkpoint Alteration',
    badge: 'Ed25519 Signature',
    icon: KeyRound,
    desc: 'Modifies checkpoint metadata or signature in isolated checkpoint storage to break Ed25519 verification.',
    whatSimulated: 'Alters `chain_head` or `signature_hex` inside isolated `sim_signed_checkpoints`.',
    affectedComponent: 'Isolated Ed25519 Signed Checkpoint Record (`sim_signed_checkpoints`)',
    expectedDetection: 'CHECKPOINT_SIGNATURE_INVALID (and SMART_CHAIN_FORGERY if head diverges)',
    mechanism: 'Ed25519 asymmetric verification using producer public key (`FS1-CHECKPOINT|...`)',
    requiresTwoFrames: false,
    requiresCheckpoint: true,
  },
];

function resolveAssetUrl(pathOrUrl) {
  if (!pathOrUrl) return null;
  if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) return pathOrUrl;
  return `${apiConfig.getBaseUrl()}${pathOrUrl}`;
}

function formatUtcCompact(iso) {
  if (!iso) return '--';
  return String(iso).replace('T', ' ').replace('Z', ' UTC').slice(0, 23);
}

export function AttackLabView({
  streamState,
  sources = [],
  uploadedVideos = [],
  trustedReferences = [],
  chainRecords = [],
  checkpoints = [],
  incidents = [],
  publicKeyInfo = null,
  verificationReport = null,
  tamperAlert = null,
  backendStatus = 'connected',
  lastSimulationResult = null,
  lastResetResult = null,
  simulationHistory = [],
  onSimulateTamper,
  onResetSimulation,
  onInspectFrame,
  onOpenReplay,
  onNavigate,
  isLoading = false,
  readOnly = false,
}) {
  const reducedMotion = useReducedMotion();

  const [selectedScopeKey, setSelectedScopeKey] = useState('global');
  const [selectedAttack, setSelectedAttack] = useState('pixel_manipulation');
  const [smartChainMode, setSmartChainMode] = useState(false);
  const [streamCutMode, setStreamCutMode] = useState(false);
  const [checkpointField, setCheckpointField] = useState('chain_head');
  const [targetFrameId, setTargetFrameId] = useState('');
  const [swapFrameId, setSwapFrameId] = useState('');

  const [localError, setLocalError] = useState(null);
  const [runningMode, setRunningMode] = useState(null); // null | 'simulate' | 'reset'
  const [inspectedNode, setInspectedNode] = useState(null); // { kind: 'frame'|'checkpoint', frame, checkpoint }
  const [byteModalFrame, setByteModalFrame] = useState(null);

  const diffSectionRef = useRef(null);
  const inspectorRef = useRef(null);

  // Unified scope list: Global Vault, Live Sources, Uploaded Video Baselines
  const scopeOptions = useMemo(() => {
    const opts = [
      {
        key: 'global',
        kind: 'global',
        label: 'Global Vault (All Sealed Frames)',
        sublabel: `${chainRecords.length} total frame(s) · ${checkpoints.length} checkpoint(s)`,
        sourceId: null,
        sessionId: null,
        uploadId: null,
        frameCount: chainRecords.length,
      },
    ];

    sources.forEach((src) => {
      if ((src.total_frames || 0) > 0 || src.source_type === 'mobile_camera' || src.source_type === 'webcam') {
        opts.push({
          key: `source:${src.source_id}`,
          kind: src.source_type === 'mobile_camera' ? 'mobile' : 'source',
          label: `${src.device_name || src.source_id} [${src.source_id}]`,
          sublabel: `${src.total_frames || 0} frame(s) · ${src.verification_status || 'UNVERIFIED'}`,
          sourceId: src.source_id,
          sessionId: src.session_id || null,
          uploadId: null,
          frameCount: src.total_frames || 0,
        });
      }
    });

    const refByUpload = new Map(trustedReferences.map((r) => [r.upload_id, r]));
    uploadedVideos.forEach((vid) => {
      const ref = refByUpload.get(vid.upload_id);
      const sessionId = vid.session_id || ref?.session_id || null;
      if (!sessionId) return;
      const matchingFrames = chainRecords.filter((r) => r.session_id === sessionId);
      opts.push({
        key: `upload:${vid.upload_id}`,
        kind: 'upload',
        label: `Upload Baseline: ${vid.filename}`,
        sublabel: `${matchingFrames.length || ref?.total_frames || 0} sealed frame(s) · session ${sessionId}`,
        sourceId: null,
        sessionId,
        uploadId: vid.upload_id,
        frameCount: matchingFrames.length || ref?.total_frames || 0,
      });
    });

    return opts;
  }, [chainRecords, checkpoints.length, sources, trustedReferences, uploadedVideos]);

  const activeScope = useMemo(
    () => scopeOptions.find((o) => o.key === selectedScopeKey) || scopeOptions[0],
    [scopeOptions, selectedScopeKey]
  );

  const scopedFrames = useMemo(() => {
    if (!activeScope || activeScope.kind === 'global') return chainRecords;
    return chainRecords.filter((r) => {
      if (activeScope.sourceId) {
        return (r.source_id || r.device_id || '') === activeScope.sourceId;
      }
      if (activeScope.sessionId) {
        return (r.session_id || '') === activeScope.sessionId;
      }
      return true;
    });
  }, [activeScope, chainRecords]);

  const scopedCheckpoints = useMemo(() => {
    if (!activeScope || activeScope.kind === 'global') return checkpoints;
    const fids = new Set(scopedFrames.map((f) => Number(f.frame_id)));
    return checkpoints.filter(
      (cp) => fids.has(Number(cp.end_frame_id)) || (activeScope.sessionId && cp.session_id === activeScope.sessionId)
    );
  }, [activeScope, checkpoints, scopedFrames]);

  useEffect(() => {
    if (!scopedFrames.length) {
      setTargetFrameId('');
      setSwapFrameId('');
      return;
    }
    const existingTarget = scopedFrames.find((f) => String(f.frame_id) === String(targetFrameId));
    if (!existingTarget) {
      const defaultIdx = scopedFrames.length === 2 ? 0 : Math.floor(scopedFrames.length / 2);
      setTargetFrameId(String(scopedFrames[defaultIdx].frame_id));
    }
    const existingSwap = scopedFrames.find((f) => String(f.frame_id) === String(swapFrameId));
    if (!existingSwap && scopedFrames.length >= 2) {
      const firstId = String(scopedFrames[0].frame_id);
      const secondId = String(scopedFrames[1].frame_id);
      setSwapFrameId(String(targetFrameId) === firstId ? secondId : firstId);
    }
  }, [scopedFrames, targetFrameId, swapFrameId]);

  const activeAttackDef =
    ATTACK_SCENARIOS.find((a) => a.id === selectedAttack) || ATTACK_SCENARIOS[0];

  const resolvedTamperType =
    selectedAttack === 'chain_alteration' && smartChainMode
      ? 'smart_chain_forgery'
      : selectedAttack === 'delete_frames' && streamCutMode
      ? 'cut_video_stream'
      : selectedAttack;

  const needsCheckpoint =
    resolvedTamperType === 'checkpoint_alteration' || resolvedTamperType === 'smart_chain_forgery';
  const checkpointMissing = needsCheckpoint && scopedCheckpoints.length === 0;
  const swapMissing = activeAttackDef.requiresTwoFrames && scopedFrames.length < 2;

  const lastResult = lastSimulationResult;
  const verification = lastResult?.verification || null;
  const diff = lastResult?.forensic_diff || null;
  const tamperingDetected = Boolean(verification && verification.is_valid === false);

  // Derive truthful Lab State Machine
  const labState = useMemo(() => {
    if (backendStatus === 'unavailable') return 'UNAVAILABLE';
    if (runningMode === 'simulate') return 'SIMULATION_RUNNING';
    if (runningMode === 'reset') return 'RESETTING';
    if (localError) return 'VERIFICATION_FAILED';
    if (lastResetResult?.verified_error || lastResetResult?.post_reset_verification?.is_valid === false) {
      return 'VERIFICATION_FAILED';
    }
    if (lastResult) {
      return lastResult.verification?.is_valid === false
        ? 'ATTACK_DETECTED'
        : 'SIMULATION_COMPLETED';
    }
    if (streamState?.tamper_active || tamperAlert) return 'ATTACK_DETECTED';
    if (
      chainRecords.length > 0 &&
      lastResetResult &&
      !lastResetResult.verified_error &&
      lastResetResult.post_reset_verification?.is_valid === true &&
      lastResetResult.integrity_status !== 'COMPROMISED'
    ) {
      return 'RECOVERED';
    }
    if (chainRecords.length === 0) return 'AWAITING_EVIDENCE';
    return 'READY';
  }, [
    backendStatus,
    runningMode,
    localError,
    lastResetResult,
    lastResult,
    streamState?.tamper_active,
    tamperAlert,
    chainRecords.length,
  ]);

  const labStateMeta = LAB_STATES[labState] || LAB_STATES.READY;

  const generatedIncidents = useMemo(() => {
    if (!lastResult?.incident_ids?.length) return [];
    const idSet = new Set(lastResult.incident_ids);
    return incidents.filter((inc) => idSet.has(inc.incident_id));
  }, [incidents, lastResult]);

  // Pre-select affected frame or checkpoint automatically when simulation arrives
  useEffect(() => {
    if (!lastResult) return;
    const firstFid =
      lastResult.verification?.first_compromised_frame_id ?? lastResult.target_frame_id;
    const cpResult = (lastResult.verification?.checkpoint_results || []).find(
      (c) => c.signature_valid === false || c.chain_consistent === false
    );
    if (lastResult.tamper_type === 'checkpoint_alteration' && (diff?.altered_checkpoint || cpResult)) {
      setInspectedNode({
        kind: 'checkpoint',
        checkpoint: cpResult || diff?.altered_checkpoint,
        frame: scopedFrames.find((f) => Number(f.frame_id) === Number(firstFid)) || null,
      });
      return;
    }
    const matchingRec = scopedFrames.find((f) => Number(f.frame_id) === Number(firstFid)) || null;
    if (matchingRec) {
      setInspectedNode({
        kind: 'frame',
        frame: matchingRec,
        checkpoint:
          scopedCheckpoints.find((c) => Number(c.end_frame_id) === Number(matchingRec.frame_id)) || null,
      });
    }
  }, [lastResult, diff?.altered_checkpoint, scopedFrames, scopedCheckpoints]);

  const handleLaunchSimulation = async () => {
    if (readOnly || !onSimulateTamper) return;
    setLocalError(null);
    setRunningMode('simulate');
    try {
      await onSimulateTamper({
        tamper_type: resolvedTamperType,
        target_frame_id:
          resolvedTamperType === 'cut_video_stream' || resolvedTamperType === 'checkpoint_alteration'
            ? targetFrameId
              ? Number(targetFrameId)
              : null
            : targetFrameId
            ? Number(targetFrameId)
            : null,
        swap_with_frame_id:
          activeAttackDef.requiresTwoFrames && swapFrameId && swapFrameId !== targetFrameId
            ? Number(swapFrameId)
            : null,
        source_id: activeScope?.sourceId || null,
        session_id: activeScope?.kind === 'upload' ? activeScope.sessionId : null,
        upload_id: activeScope?.uploadId || null,
        fresh_snapshot: true,
        details:
          resolvedTamperType === 'checkpoint_alteration'
            ? { field: checkpointField }
            : {},
      });
    } catch (err) {
      setLocalError(err?.message || 'Simulation request failed.');
    } finally {
      setRunningMode(null);
    }
  };

  const handleReset = async () => {
    if (readOnly || !onResetSimulation) return;
    setLocalError(null);
    setRunningMode('reset');
    setInspectedNode(null);
    try {
      await onResetSimulation(false, { sourceId: activeScope?.sourceId || null });
    } catch (err) {
      setLocalError(err?.message || 'Failed to discard simulation or verify production chain.');
    } finally {
      setRunningMode(null);
    }
  };

  // Phase 4: 10-Stage Forensic Lifecycle Timeline (strictly derived from real records/responses)
  const lifecycleStages = useMemo(() => {
    const stages = [];
    const genesisRec = scopedFrames[0] || null;
    const activeFid = verification?.first_compromised_frame_id ?? lastResult?.target_frame_id ?? targetFrameId;
    const focusRec =
      scopedFrames.find((f) => Number(f.frame_id) === Number(activeFid)) ||
      scopedFrames[Math.floor(scopedFrames.length / 2)] ||
      null;
    const focusCp =
      scopedCheckpoints.find(
        (cp) =>
          (focusRec && Number(cp.start_frame_id) <= Number(focusRec.frame_id) && Number(focusRec.frame_id) <= Number(cp.end_frame_id)) ||
          Number(cp.end_frame_id) === Number(focusRec?.frame_id)
      ) ||
      scopedCheckpoints[0] ||
      null;

    if (genesisRec) {
      stages.push({
        num: 1,
        title: 'Original Capture',
        timestamp: genesisRec.timestamp,
        detail: `Captured ${genesisRec.source_type || 'stream'} frame #${genesisRec.frame_id} in immutable vault.`,
        status: 'ok',
        onClick: () => setInspectedNode({ kind: 'frame', frame: genesisRec, checkpoint: null }),
        cta: `Inspect #${genesisRec.frame_id}`,
      });
    }

    if (focusRec) {
      stages.push({
        num: 2,
        title: 'Frame Sealing',
        timestamp: focusRec.timestamp,
        detail: `SHA-256 ${String(focusRec.frame_hash || '').slice(0, 12)}... · dHash ${focusRec.dhash || '--'}`,
        status: 'ok',
        onClick: () => setInspectedNode({ kind: 'frame', frame: focusRec, checkpoint: focusCp }),
        cta: `Inspect #${focusRec.frame_id}`,
      });
      stages.push({
        num: 3,
        title: 'Hash-Chain Creation',
        timestamp: scopedFrames[scopedFrames.length - 1]?.timestamp || focusRec.timestamp,
        detail: `Linked ${scopedFrames.length} frame record(s) under protocol ${focusRec.chain_protocol || 'FS1-LINK'}.`,
        status: 'ok',
        onClick: () => onNavigate?.('chain'),
        cta: 'Open Chain 3D',
      });
    }

    if (focusCp) {
      const cpFailed = focusCp.signature_valid === false || focusCp.chain_consistent === false;
      stages.push({
        num: 4,
        title: 'Checkpoint Signing',
        timestamp: focusCp.created_at,
        detail: `Ed25519 Checkpoint #${focusCp.checkpoint_number} anchored frames #${focusCp.start_frame_id}–#${focusCp.end_frame_id}.`,
        status: cpFailed ? 'error' : 'ok',
        onClick: () => setInspectedNode({ kind: 'checkpoint', checkpoint: focusCp, frame: focusRec }),
        cta: `Inspect CP #${focusCp.checkpoint_number}`,
      });
    }

    if (lastResult) {
      const launchStep = (lastResult.execution_timeline || []).find((s) => s.step_id === 'attack_initiated');
      stages.push({
        num: 5,
        title: 'Simulation Launch',
        timestamp: lastResult.applied_at,
        detail: launchStep?.description || `Launched '${lastResult.tamper_type}' against isolated copy.`,
        status: 'ok',
        onClick: () => inspectorRef.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'nearest' }),
        cta: `${lastResult.tamper_id}`,
      });
      stages.push({
        num: 6,
        title: 'Tampering Operation',
        timestamp: lastResult.applied_at,
        detail: lastResult.message,
        status: 'warning',
        onClick: () => diffSectionRef.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'nearest' }),
        cta: 'View Byte Diff',
      });
    }

    const activeVerify = lastResult?.verification || (!lastResetResult ? verificationReport : null);
    if (activeVerify) {
      stages.push({
        num: 7,
        title: 'Verification',
        timestamp: activeVerify.verified_at,
        detail: `${activeVerify.status}: ${activeVerify.valid_records}/${activeVerify.total_records} valid (${activeVerify.duration_ms}ms).`,
        status: activeVerify.is_valid ? 'ok' : 'error',
        onClick: () =>
          activeVerify.first_compromised_frame_id && onInspectFrame
            ? onInspectFrame(activeVerify.first_compromised_frame_id)
            : diffSectionRef.current?.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'nearest' }),
        cta: activeVerify.first_compromised_frame_id ? `Frame #${activeVerify.first_compromised_frame_id}` : activeVerify.verification_id,
      });
    }

    if (generatedIncidents.length > 0) {
      stages.push({
        num: 8,
        title: 'Incident Creation',
        timestamp: generatedIncidents[0].timestamp,
        detail: `${generatedIncidents.length} persisted incident(s) (${generatedIncidents[0].incident_type}).`,
        status: 'error',
        onClick: () => onNavigate?.('incidents'),
        cta: 'Open Incidents',
      });
    }

    if (lastResetResult) {
      stages.push({
        num: 9,
        title: 'Reset Simulation',
        timestamp: lastResetResult.reset_at,
        detail: `Mode '${lastResetResult.reset_mode}' · ${lastResetResult.message}`,
        status: lastResetResult.verified_error ? 'error' : 'ok',
        onClick: null,
        cta: `${lastResetResult.restored_records} vault record(s)`,
      });

      const postVer = lastResetResult.post_reset_verification;
      if (postVer || lastResetResult.verified_error) {
        stages.push({
          num: 10,
          title: 'Post-Reset Verification',
          timestamp: postVer?.verified_at || lastResetResult.reset_at,
          detail: lastResetResult.verified_error
            ? `Failed: ${lastResetResult.verified_error}`
            : `Original production vault verified ${postVer.status}: ${postVer.valid_records}/${postVer.total_records} valid.`,
          status: !lastResetResult.verified_error && postVer?.is_valid ? 'ok' : 'error',
          onClick: null,
          cta: postVer?.status || 'ERROR',
        });
      }
    }

    return stages;
  }, [
    scopedFrames,
    scopedCheckpoints,
    verification,
    lastResult,
    lastResetResult,
    verificationReport,
    generatedIncidents,
    targetFrameId,
    onNavigate,
    onInspectFrame,
    reducedMotion,
  ]);

  const origImageUrl = resolveAssetUrl(diff?.original_image_url);
  const simImageUrl = resolveAssetUrl(diff?.simulated_image_url);

  const selectedInspectionViolation = useMemo(() => {
    if (!inspectedNode || !verification?.violations?.length) return null;
    if (inspectedNode.kind === 'checkpoint') {
      return verification.violations.find(
        (v) => v.violation_type === 'CHECKPOINT_SIGNATURE_INVALID' || v.violation_type === 'SMART_CHAIN_FORGERY'
      ) || null;
    }
    const fid = Number(inspectedNode.frame?.frame_id);
    return verification.violations.find((v) => Number(v.frame_id) === fid) || null;
  }, [inspectedNode, verification]);

  const selectedInspectionIncident = useMemo(() => {
    if (!inspectedNode?.frame) return null;
    const fid = Number(inspectedNode.frame.frame_id);
    return generatedIncidents.find((i) => Number(i.frame_id) === fid) ||
      incidents.find((i) => Number(i.frame_id) === fid) ||
      null;
  }, [inspectedNode, generatedIncidents, incidents]);

  const recentCryptoVerdict = normalizeCryptoStatus({
    backendStatus,
    verificationReport: verification || lastResetResult?.post_reset_verification || verificationReport,
    integrityStatus: streamState?.integrity_status,
  });

  return (
    <div className="space-y-6 animate-fs-fade">
      {/* Control Centre Header */}
      <SectionHeader
        eyebrow="ATTACK SIMULATION & RECOVERY LAB"
        title="Adversarial Attack Simulation Control Centre"
        description="Execute all supported cryptographic attacks strictly on isolated simulation tables (sim_*). Production frame bytes, FS1-LINK chains, and Ed25519 checkpoints remain immutable."
        icon={FlaskConical}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusIndicator
              label={labStateMeta.label}
              tone={labStateMeta.tone}
              pulse={labStateMeta.pulse}
            />
            <button
              type="button"
              onClick={handleReset}
              disabled={readOnly || !onResetSimulation || isLoading || Boolean(runningMode)}
              title={readOnly ? 'Read-Only Observer Mode cannot reset host simulation' : undefined}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono font-bold rounded-xl border transition disabled:opacity-45 hover:brightness-110"
              style={{
                backgroundColor: 'var(--fs-success-bg)',
                borderColor: 'var(--fs-success-border)',
                color: 'var(--fs-success-text)',
              }}
            >
              <RotateCcw className={`w-4 h-4 ${runningMode === 'reset' ? 'animate-spin' : ''}`} />
              <span>{runningMode === 'reset' ? 'Resetting & Verifying...' : 'Reset & Verify Vault'}</span>
            </button>
          </div>
        }
      />

      {/* Top KPI Telemetry Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Production Vault Safety"
          value={
            lastResetResult?.verified_error
              ? 'Check Error'
              : streamState?.tamper_active
              ? 'Isolated Sim Active'
              : chainRecords.length > 0
              ? 'Immutable · Sealed'
              : 'Empty Vault'
          }
          sub="sim_* sandbox separated from frame_blobs"
          icon={Lock}
          tone={lastResetResult?.verified_error ? 'red' : streamState?.tamper_active ? 'amber' : 'green'}
        />
        <MetricCard
          label="Target Scope Frames"
          value={scopedFrames.length}
          sub={`${scopedCheckpoints.length} Ed25519 checkpoint(s) in scope`}
          icon={Film}
          tone="cyan"
        />
        <MetricCard
          label="Latest Backend Verdict"
          value={recentCryptoVerdict.status}
          sub={
            verification
              ? `${verification.valid_records}/${verification.total_records} valid (${verification.duration_ms}ms)`
              : lastResetResult?.post_reset_verification
              ? `Post-reset: ${lastResetResult.post_reset_verification.valid_records}/${lastResetResult.post_reset_verification.total_records} valid`
              : `Vault state: ${streamState?.integrity_status || 'EMPTY'}`
          }
          icon={recentCryptoVerdict.status === 'FAILED' ? ShieldAlert : ShieldCheck}
          tone={recentCryptoVerdict.tone}
          unavailable={backendStatus === 'unavailable'}
        />
        <MetricCard
          label="Incidents / Sim Runs"
          value={`${incidents.length} / ${simulationHistory.length}`}
          sub={
            generatedIncidents.length > 0
              ? `${generatedIncidents.length} generated by active simulation`
              : 'Persisted audit incidents · session runs'
          }
          icon={ShieldAlert}
          tone={incidents.length > 0 ? 'amber' : 'neutral'}
          onClick={() => onNavigate?.('incidents')}
        />
      </div>

      {/* Recovery & Post-Reset Verification Banner (Honest Proof) */}
      {(lastResetResult || localError) && (
        <div
          className={`p-4 border text-xs font-mono flex flex-wrap items-start justify-between gap-3 ${
            localError || lastResetResult?.verified_error || lastResetResult?.post_reset_verification?.is_valid === false
              ? 'fs-alert-danger'
              : 'fs-alert-success'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {localError || lastResetResult?.verified_error || lastResetResult?.post_reset_verification?.is_valid === false ? (
              <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            ) : (
              <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1 min-w-0">
              <div className="font-bold text-sm font-display">
                {localError
                  ? 'Operation Error'
                  : lastResetResult?.verified_error
                  ? 'Simulation Reset Encountered Verification Error'
                  : lastResetResult?.post_reset_verification?.is_valid === false
                  ? 'Production Chain Verification Failed After Reset'
                  : lastResetResult?.reset_mode === 'restore_snapshot'
                  ? 'Isolated Simulation Discarded — Original Vault Verified Intact'
                  : 'No Active Simulation to Discard — Original Vault Verified'}
              </div>
              <p className="font-sans text-xs opacity-95">
                {localError ||
                  lastResetResult?.verified_error ||
                  `${lastResetResult?.message || ''} Post-reset verification via POST /api/verify returned ${
                    lastResetResult?.post_reset_verification?.status || lastResetResult?.integrity_status
                  } (${lastResetResult?.post_reset_verification?.valid_records ?? lastResetResult?.restored_records}/${
                    lastResetResult?.post_reset_verification?.total_records ?? lastResetResult?.restored_records
                  } valid, Ed25519 signatures ${
                    lastResetResult?.post_reset_verification?.signatures_valid ? 'valid' : 'unchecked/none'
                  }).`}
              </p>
            </div>
          </div>
          {lastResetResult && !localError && (
            <span className="text-[11px] opacity-80 shrink-0">
              Reset UTC: {formatUtcCompact(lastResetResult.reset_at)}
            </span>
          )}
        </div>
      )}

      {/* Empty Vault Guidance */}
      {chainRecords.length === 0 && (
        <EmptyState
          icon={AlertTriangle}
          title="No Sealed Baseline Frames in Vault Yet"
          description="Seal frames via Live Monitor, connect a Mobile Camera in Multi-Device Wall, or create a baseline in Video Analysis before launching cryptographic simulations."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => onNavigate?.('upload')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white dark:text-[#0B0D12] transition hover:brightness-110"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                <Upload className="w-3.5 h-3.5" /> Video Analysis
              </button>
              <button
                type="button"
                onClick={() => onNavigate?.('live')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition"
              >
                <Film className="w-3.5 h-3.5" /> Live Monitor
              </button>
            </div>
          }
        />
      )}

      {/* Control Deck: Scope + 7 Supported Scenarios + Target Config */}
      <DashboardPanel
        title="Simulation Staging Console"
        subtitle="Select target scope, configure one of the seven supported backend attack scenarios, and launch against isolated simulation tables."
        icon={Skull}
        status={
          <span className="text-[11px] font-mono fs-text-muted">
            {scopedFrames.length} frame(s) · {scopedCheckpoints.length} checkpoint(s)
          </span>
        }
        bodyClassName="space-y-6"
      >
        {/* Step 1: Target Scope */}
        <div className="space-y-2.5">
          <div className="text-xs font-mono font-bold uppercase tracking-wider fs-text-muted flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md fs-surface-2 text-[10px]">STEP 1</span>
            <span>Select Target Source or Video Session</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {scopeOptions.map((opt) => {
              const isSelected = opt.key === activeScope?.key;
              const Icon = opt.kind === 'mobile' ? Smartphone : opt.kind === 'upload' ? Upload : Monitor;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSelectedScopeKey(opt.key)}
                  className="p-3.5 rounded-xl border text-left transition flex items-start gap-3"
                  style={{
                    backgroundColor: isSelected ? 'var(--fs-info-bg)' : 'var(--fs-surface-2)',
                    borderColor: isSelected ? 'var(--fs-blue)' : 'var(--fs-border)',
                    boxShadow: isSelected ? 'var(--fs-glow-blue)' : 'none',
                  }}
                >
                  <div
                    className="p-2 rounded-lg shrink-0"
                    style={{
                      backgroundColor: isSelected ? 'var(--fs-accent-soft)' : 'var(--fs-surface)',
                      color: isSelected ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                    }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{opt.label}</div>
                    <div className="text-[11px] font-mono fs-text-muted truncate mt-0.5">{opt.sublabel}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 2: 7 Backend Attack Scenarios */}
        <div className="space-y-3">
          <div className="text-xs font-mono font-bold uppercase tracking-wider fs-text-muted flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md fs-surface-2 text-[10px]">STEP 2</span>
            <span>Select Supported Adversarial Scenario (7 Backend Modules)</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {ATTACK_SCENARIOS.map((atk) => {
              const Icon = atk.icon;
              const isSelected = selectedAttack === atk.id;
              return (
                <button
                  key={atk.id}
                  type="button"
                  onClick={() => setSelectedAttack(atk.id)}
                  className="p-4 rounded-xl border text-left transition space-y-2 flex flex-col justify-between"
                  style={{
                    backgroundColor: isSelected ? 'var(--fs-error-bg)' : 'var(--fs-surface-2)',
                    borderColor: isSelected ? 'var(--fs-red)' : 'var(--fs-border)',
                    boxShadow: isSelected ? 'var(--fs-glow-red)' : 'none',
                  }}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                        <Icon
                          className="w-4 h-4 shrink-0"
                          style={{ color: isSelected ? 'var(--fs-red)' : 'var(--fs-text-muted)' }}
                        />
                        <span>
                          {atk.number}. {atk.name}
                        </span>
                      </span>
                    </div>
                    <p className="text-[11px] fs-text-muted leading-relaxed">{atk.desc}</p>
                  </div>
                  <div className="pt-1 flex flex-wrap items-center gap-1.5">
                    <span
                      className="px-2 py-0.5 text-[10px] font-mono rounded-md border"
                      style={{ backgroundColor: 'var(--fs-surface)', borderColor: 'var(--fs-border)' }}
                    >
                      {atk.id}
                    </span>
                    <span className="text-[10px] font-mono fs-text-subtle">{atk.badge}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Scenario Briefing Specification */}
          <div
            className="p-4 rounded-xl border grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border-strong)' }}
          >
            <div>
              <span className="text-[10px] fs-text-subtle uppercase block">What Is Simulated ({resolvedTamperType})</span>
              <p className="font-sans text-[11px] mt-1 leading-relaxed">{activeAttackDef.whatSimulated}</p>
            </div>
            <div>
              <span className="text-[10px] fs-text-subtle uppercase block">Affected Component</span>
              <p className="font-sans text-[11px] mt-1 leading-relaxed">{activeAttackDef.affectedComponent}</p>
            </div>
            <div>
              <span className="text-[10px] fs-text-subtle uppercase block">Expected Detection</span>
              <p className="font-semibold text-[11px] mt-1" style={{ color: 'var(--fs-red)' }}>
                {activeAttackDef.expectedDetection}
              </p>
            </div>
            <div>
              <span className="text-[10px] fs-text-subtle uppercase block">Verification Mechanism</span>
              <p className="font-sans text-[11px] mt-1 leading-relaxed">{activeAttackDef.mechanism}</p>
            </div>
          </div>
        </div>

        {/* Step 3 & 4: Target Controls & Execution */}
        <div
          className="p-4 rounded-xl border flex flex-col lg:flex-row lg:items-end justify-between gap-4"
          style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
        >
          <div className="flex flex-wrap items-end gap-4">
            {resolvedTamperType !== 'checkpoint_alteration' && resolvedTamperType !== 'cut_video_stream' ? (
              <div>
                <label className="text-[11px] font-mono fs-text-muted block mb-1.5">
                  STEP 3 · Target Frame # ({scopedFrames.length} sealed)
                </label>
                <select
                  value={targetFrameId}
                  disabled={!scopedFrames.length}
                  onChange={(e) => setTargetFrameId(e.target.value)}
                  className="fs-input min-w-[220px] disabled:opacity-50"
                >
                  {scopedFrames.length === 0 && <option value="">No sealed frames</option>}
                  {scopedFrames.map((rec) => (
                    <option key={`${rec.frame_id}-${rec.sequence_index}`} value={rec.frame_id}>
                      Frame #{rec.frame_id}
                      {rec.source_seq ? ` (Src Seq #${rec.source_seq})` : ''} ·{' '}
                      {rec.frame_hash ? `${rec.frame_hash.slice(0, 8)}...` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : resolvedTamperType === 'checkpoint_alteration' ? (
              <div>
                <label className="text-[11px] font-mono fs-text-muted block mb-1.5">
                  STEP 3 · Checkpoint Data Field to Alter
                </label>
                <select
                  value={checkpointField}
                  onChange={(e) => setCheckpointField(e.target.value)}
                  className="fs-input min-w-[260px]"
                >
                  <option value="chain_head">Signed Chain Head (breaks Ed25519 + head binding)</option>
                  <option value="signature_hex">Ed25519 Signature Hex (breaks authenticity signature)</option>
                </select>
              </div>
            ) : (
              <div className="text-xs font-mono fs-text-muted py-2 inline-flex items-center gap-2">
                <WifiOff className="w-4 h-4" style={{ color: 'var(--fs-amber)' }} />
                <span>Targets active stream tail frame (simulates heartbeat timeout cut)</span>
              </div>
            )}

            {activeAttackDef.requiresTwoFrames && scopedFrames.length >= 2 && (
              <div>
                <label className="text-[11px] font-mono fs-text-muted block mb-1.5">Swap With Frame #</label>
                <select
                  value={swapFrameId}
                  onChange={(e) => setSwapFrameId(e.target.value)}
                  className="fs-input min-w-[200px]"
                >
                  {scopedFrames
                    .filter((f) => String(f.frame_id) !== String(targetFrameId))
                    .map((rec) => (
                      <option key={`swap-${rec.frame_id}`} value={rec.frame_id}>
                        Frame #{rec.frame_id}
                        {rec.source_seq ? ` (Src Seq #${rec.source_seq})` : ''}
                      </option>
                    ))}
                </select>
              </div>
            )}

            {activeAttackDef.supportsSmartMode && (
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border fs-card text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={smartChainMode}
                  onChange={(e) => setSmartChainMode(e.target.checked)}
                  className="rounded"
                />
                <span>Recompute downstream links (`smart_chain_forgery` — requires Ed25519 checkpoint)</span>
              </label>
            )}

            {activeAttackDef.supportsStreamCutMode && (
              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border fs-card text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={streamCutMode}
                  onChange={(e) => setStreamCutMode(e.target.checked)}
                  className="rounded"
                />
                <span>Simulate abrupt heartbeat loss (`cut_video_stream`) instead of deleting frame</span>
              </label>
            )}
          </div>

          <div className="flex flex-col items-stretch sm:items-end gap-1.5 shrink-0">
            {(checkpointMissing || swapMissing) && (
              <span className="text-[11px] font-mono" style={{ color: 'var(--fs-amber)' }}>
                {checkpointMissing
                  ? 'Requires at least 1 Ed25519 checkpoint (>= 15 frames) in this selection.'
                  : 'Reordering requires at least 2 sealed frames.'}
              </span>
            )}
            <button
              type="button"
              onClick={handleLaunchSimulation}
              disabled={
                readOnly ||
                !onSimulateTamper ||
                isLoading ||
                Boolean(runningMode) ||
                scopedFrames.length === 0 ||
                checkpointMissing ||
                swapMissing ||
                backendStatus === 'unavailable'
              }
              title={readOnly ? 'Read-Only Observer Mode cannot launch simulations' : undefined}
              className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl text-white text-xs font-mono font-bold shadow-md active:scale-95 transition disabled:opacity-45 hover:brightness-110"
              style={{ backgroundColor: 'var(--fs-red)' }}
            >
              {runningMode === 'simulate' ? (
                <Activity className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              <span>
                {readOnly
                  ? 'Observer Mode (Read-Only)'
                  : runningMode === 'simulate'
                  ? 'Executing Simulation...'
                  : 'STEP 4 · Launch Attack Simulation'}
              </span>
            </button>
          </div>
        </div>
      </DashboardPanel>

      {/* Live 3D / 2D Interactive Topology Visualizer */}
      <Suspense
        fallback={
          <div className="fs-card p-8 rounded-2xl text-center font-mono text-xs fs-text-muted">
            Initializing attack propagation visualizer...
          </div>
        }
      >
        <AttackSimulationVisualizer
          labState={labState}
          frames={scopedFrames}
          checkpoints={scopedCheckpoints}
          selectedScope={activeScope}
          selectedAttack={resolvedTamperType}
          targetFrameId={targetFrameId ? Number(targetFrameId) : null}
          lastResult={lastResult}
          lastResetResult={lastResetResult}
          selectedNodeKey={
            inspectedNode?.kind === 'checkpoint'
              ? `cp:${inspectedNode.checkpoint?.checkpoint_number}`
              : inspectedNode?.kind === 'frame'
              ? `frame:${inspectedNode.frame?.frame_id}`
              : null
          }
          onSelectNode={(node) => {
            if (node.kind === 'frame' || node.kind === 'checkpoint') {
              setInspectedNode(node);
            }
          }}
        />
      </Suspense>

      {/* Inline Cryptographic Evidence Inspector (Node / First Compromised Target) */}
      {inspectedNode && (
        <div ref={inspectorRef}>
          <CryptographicEvidenceInspector
            mode={inspectedNode.kind === 'checkpoint' ? 'checkpoint' : 'record'}
            record={inspectedNode.kind === 'frame' ? inspectedNode.frame : null}
            checkpoint={
              inspectedNode.kind === 'checkpoint'
                ? inspectedNode.checkpoint
                : inspectedNode.checkpoint
            }
            associatedFrame={inspectedNode.frame || null}
            incident={selectedInspectionIncident}
            violation={selectedInspectionViolation}
            verificationReport={verification || verificationReport}
            backendStatus={backendStatus}
            publicKeyInfo={publicKeyInfo}
            onInspectFrame={onInspectFrame}
            onOpenByteModal={(rec) => setByteModalFrame(rec)}
            onClose={() => setInspectedNode(null)}
          />
        </div>
      )}

      {/* 10-Stage Evidence & Attack Forensic Timeline */}
      {lifecycleStages.length > 0 && (
        <DashboardPanel
          title="Forensic Attack & Recovery Timeline"
          subtitle="Chronological lifecycle stages backed strictly by sealed vault records, backend simulation responses, incidents, and post-reset verification."
          icon={Clock}
          status={
            <span className="text-[11px] font-mono fs-text-muted">
              {lifecycleStages.length} verified stage(s) recorded
            </span>
          }
          bodyClassName="space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {lifecycleStages.map((stage) => {
              const isErr = stage.status === 'error';
              const isWarn = stage.status === 'warning';
              return (
                <button
                  key={`stage-${stage.num}`}
                  type="button"
                  disabled={!stage.onClick}
                  onClick={() => stage.onClick?.()}
                  className={`p-3.5 rounded-xl border text-left space-y-1.5 transition ${
                    stage.onClick ? 'cursor-pointer hover:border-[var(--fs-card-hover-border)]' : 'cursor-default'
                  }`}
                  style={{
                    backgroundColor: isErr
                      ? 'var(--fs-error-bg)'
                      : isWarn
                      ? 'var(--fs-warning-bg)'
                      : 'var(--fs-surface-2)',
                    borderColor: isErr
                      ? 'var(--fs-error-border)'
                      : isWarn
                      ? 'var(--fs-warning-border)'
                      : 'var(--fs-border)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                    <span className="font-bold fs-text-subtle">STAGE {stage.num}</span>
                    <span
                      className="font-bold"
                      style={{
                        color: isErr ? 'var(--fs-red)' : isWarn ? 'var(--fs-amber)' : 'var(--fs-green)',
                      }}
                    >
                      {isErr ? 'ALERT' : isWarn ? 'MODIFIED' : 'OK'}
                    </span>
                  </div>
                  <div className="font-display font-bold text-xs">{stage.title}</div>
                  <p className="text-[11px] fs-text-muted leading-snug line-clamp-2">{stage.detail}</p>
                  <div className="pt-1 flex items-center justify-between gap-1 text-[10px] font-mono fs-text-subtle">
                    <span className="truncate">{formatUtcCompact(stage.timestamp)}</span>
                    {stage.cta && (
                      <span className="font-semibold shrink-0" style={{ color: 'var(--fs-cyan)' }}>
                        {stage.cta}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </DashboardPanel>
      )}

      {/* Active Simulation Results: Verdict, Image Diff, Hashes, Checkpoint & Incidents */}
      {lastResult && verification && (
        <div ref={diffSectionRef} className="space-y-6">
          <div className={`p-6 border space-y-4 ${tamperingDetected ? 'fs-alert-danger' : 'fs-alert-success'}`}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div
                  className="p-3 rounded-2xl border shrink-0"
                  style={{
                    backgroundColor: tamperingDetected ? 'var(--fs-error-bg)' : 'var(--fs-success-bg)',
                    borderColor: tamperingDetected ? 'var(--fs-error-border)' : 'var(--fs-success-border)',
                  }}
                >
                  {tamperingDetected ? <ShieldAlert className="w-7 h-7" /> : <ShieldCheck className="w-7 h-7" />}
                </div>
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusIndicator
                      label={tamperingDetected ? 'ATTACK DETECTED' : 'SIMULATION COMPLETED (NO VIOLATION)'}
                      tone={tamperingDetected ? 'red' : 'green'}
                      pulse={tamperingDetected}
                    />
                    <span className="text-xs font-mono">
                      Backend Status: <strong>{verification.status}</strong> ·{' '}
                      {verification.valid_records}/{verification.total_records} valid frame(s)
                    </span>
                  </div>
                  <h3 className="text-lg font-bold font-display">
                    {tamperingDetected
                      ? `First Affected Frame: #${verification.first_compromised_frame_id ?? lastResult.target_frame_id}`
                      : 'Backend Verification Passed on Isolated Selection'}
                  </h3>
                  <p className="text-xs font-sans leading-relaxed opacity-95">
                    {diff?.failure_explanation || lastResult.message}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {verification.first_compromised_frame_id && !diff?.simulated_missing && onInspectFrame && (
                  <button
                    type="button"
                    onClick={() => onInspectFrame(verification.first_compromised_frame_id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-mono font-bold fs-card hover:border-[var(--fs-card-hover-border)] transition"
                  >
                    <Eye className="w-4 h-4" /> Frame Explorer
                  </button>
                )}
                {onOpenReplay && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenReplay({
                        frameId: verification.first_compromised_frame_id ?? lastResult.target_frame_id,
                        sourceId: lastResult.source_id,
                        sessionId: lastResult.session_id,
                        uploadId: lastResult.upload_id,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-mono font-bold fs-card hover:border-[var(--fs-card-hover-border)] transition"
                  >
                    <Film className="w-4 h-4" /> Forensic Replay
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={readOnly || !onResetSimulation || isLoading || Boolean(runningMode)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-mono font-bold text-white dark:text-[#0B0D12] disabled:opacity-45 transition hover:brightness-110"
                  style={{ backgroundColor: 'var(--fs-green)' }}
                >
                  <RotateCcw className="w-4 h-4" /> Reset &amp; Verify Vault
                </button>
              </div>
            </div>

            {verification.violations?.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-2">
                {verification.violations.slice(0, 4).map((v, idx) => (
                  <div key={`${v.violation_type}-${v.frame_id}-${idx}`} className="p-3 rounded-xl fs-card text-xs font-mono space-y-1">
                    <div className="flex items-center justify-between gap-2 font-bold" style={{ color: 'var(--fs-red)' }}>
                      <span>{v.violation_type}</span>
                      <span>Frame #{v.frame_id}</span>
                    </div>
                    <div className="text-[10px] fs-text-subtle">
                      Category: {classifyViolationCategory(v.violation_type)}
                    </div>
                    <p className="font-sans text-[11px] fs-text-muted">{v.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Visual & Cryptographic Proof Comparison */}
          <DashboardPanel
            title="Forensic Visual & Cryptographic Proof Comparison"
            subtitle={`Simulation ID: ${lastResult.tamper_id} · Original immutable vault frame vs. isolated sim_* copy`}
            icon={FileCheck2}
            bodyClassName="space-y-5"
          >
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Original Vault Frame */}
              <div className="rounded-xl border fs-divider overflow-hidden fs-surface-2 flex flex-col">
                <div className="px-4 py-2.5 border-b fs-divider flex items-center justify-between text-xs font-mono">
                  <span className="font-bold" style={{ color: 'var(--fs-cyan)' }}>
                    ORIGINAL FRAME (IMMUTABLE VAULT)
                  </span>
                  <span className="fs-text-muted">Frame #{diff?.target_frame_id ?? lastResult.target_frame_id}</span>
                </div>
                <div className="relative aspect-video bg-[#0B0D12] flex items-center justify-center overflow-hidden">
                  {origImageUrl && !diff?.original_missing ? (
                    <img
                      src={origImageUrl}
                      alt={`Original Vault Frame ${diff?.target_frame_id}`}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="p-6 text-center space-y-2 text-[#F3F5FA]">
                      <PlusSquare className="w-8 h-8 mx-auto" style={{ color: 'var(--fs-cyan)' }} />
                      <div className="text-xs font-bold">No Original Frame in Trusted Vault</div>
                      <p className="text-[11px] text-[#9CA7B8] max-w-xs">
                        Unauthorized frame injected during simulation never existed in the producer vault.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Simulated Modified Frame */}
              <div className="rounded-xl border fs-divider overflow-hidden fs-surface-2 flex flex-col">
                <div className="px-4 py-2.5 border-b fs-divider flex items-center justify-between text-xs font-mono">
                  <span className="font-bold" style={{ color: tamperingDetected ? 'var(--fs-red)' : 'var(--fs-green)' }}>
                    SIMULATED COPY (ISOLATED SANDBOX)
                  </span>
                  <span className="fs-text-muted">
                    {diff?.simulated_missing
                      ? 'MISSING IN COPY'
                      : `Frame #${verification.first_compromised_frame_id ?? lastResult.target_frame_id}`}
                  </span>
                </div>
                <div className="relative aspect-video bg-[#0B0D12] flex items-center justify-center overflow-hidden">
                  {simImageUrl && !diff?.simulated_missing ? (
                    <>
                      <img src={simImageUrl} alt="Simulated Modified Frame" className="w-full h-full object-contain" />
                      {tamperingDetected && !reducedMotion && (
                        <div className="pointer-events-none absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-[#FF5364]/80 to-transparent animate-fs-scanline" />
                      )}
                    </>
                  ) : (
                    <div className="p-6 text-center space-y-2 text-[#F3F5FA]">
                      <Trash2 className="w-8 h-8 mx-auto" style={{ color: 'var(--fs-red)' }} />
                      <div className="text-xs font-bold">Frame Deleted from Isolated Chain</div>
                      <p className="text-[11px] text-[#9CA7B8] max-w-xs">
                        Target frame record was dropped from the isolated copy; sequence continuity broken.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Cryptographic Hash & Chain Link Diffs */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-2.5 p-4 rounded-xl fs-surface-2">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="inline-flex items-center gap-1.5">
                    <Hash className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                    <span>SHA-256 Digest Comparison</span>
                  </span>
                  <StatusIndicator
                    label={diff?.hashes_match ? 'SHA-256 MATCH' : 'SHA-256 MISMATCH / ALTERED'}
                    tone={diff?.hashes_match ? 'green' : 'red'}
                    size="xs"
                  />
                </div>
                <ForensicHashField
                  compact
                  label="Original Vault SHA-256"
                  value={diff?.original_sha256}
                  placeholder="ABSENT (NOT IN PRODUCER VAULT)"
                  tone="green"
                />
                <ForensicHashField
                  compact
                  label="Recomputed Simulated SHA-256"
                  value={diff?.recomputed_sha256}
                  placeholder="MISSING_FRAME_BYTES (DELETED)"
                  tone={diff?.hashes_match ? 'cyan' : 'red'}
                />
              </div>

              <div className="space-y-2.5 p-4 rounded-xl fs-surface-2">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="inline-flex items-center gap-1.5">
                    <Link2 className="w-4 h-4" style={{ color: 'var(--fs-green)' }} />
                    <span>FS1-LINK Chain Hash Pointer</span>
                  </span>
                  <StatusIndicator
                    label={diff?.chain_links_match ? 'CHAIN HEAD EQUAL' : 'CHAIN LINK ALTERED'}
                    tone={diff?.chain_links_match ? 'cyan' : 'red'}
                    size="xs"
                  />
                </div>
                <div className="p-3 rounded-xl fs-card font-mono text-[11px] space-y-1 break-all">
                  <span className="text-[10px] fs-text-subtle uppercase block">Original Vault Link</span>
                  <span className="fs-text-muted">{diff?.original_previous_hash || '--'}</span>
                  <ArrowRight className="inline w-3.5 h-3.5 mx-1.5" style={{ color: 'var(--fs-green)' }} />
                  <span style={{ color: 'var(--fs-green)' }}>{diff?.original_chain_hash || '--'}</span>
                </div>
                <div className="p-3 rounded-xl fs-card font-mono text-[11px] space-y-1 break-all">
                  <span className="text-[10px] fs-text-subtle uppercase block">Isolated Copy Link</span>
                  <span className="fs-text-muted">{diff?.simulated_previous_hash || '--'}</span>
                  <ArrowRight className="inline w-3.5 h-3.5 mx-1.5" style={{ color: 'var(--fs-red)' }} />
                  <span style={{ color: diff?.chain_links_match ? 'var(--fs-cyan)' : 'var(--fs-red)' }}>
                    {diff?.simulated_chain_hash || 'MISSING RECORD'}
                  </span>
                </div>
              </div>
            </div>

            {/* Checkpoint Verification Audit */}
            {(diff?.altered_checkpoint || verification.checkpoint_results?.length > 0) && (
              <div className="p-4 rounded-xl fs-surface-2 space-y-3 font-mono text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold font-sans">
                    <KeyRound className="w-4 h-4" style={{ color: 'var(--fs-amber)' }} />
                    <span>Ed25519 Signed Checkpoint Audit</span>
                  </span>
                  <StatusIndicator
                    label={`Signatures: ${verification.signatures_valid ? 'VALID' : 'INVALID (ALTERED)'}`}
                    tone={verification.signatures_valid ? 'green' : 'red'}
                    size="xs"
                  />
                </div>

                {diff?.original_checkpoint && diff?.altered_checkpoint ? (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="p-3 rounded-xl fs-card space-y-1 break-all">
                      <div className="font-bold" style={{ color: 'var(--fs-green)' }}>
                        ORIGINAL CHECKPOINT #{diff.original_checkpoint.checkpoint_number} (VALID)
                      </div>
                      <div>Head: {diff.original_checkpoint.chain_head}</div>
                      <div className="fs-text-muted">
                        Sig: {String(diff.original_checkpoint.signature_hex || '').slice(0, 48)}...
                      </div>
                    </div>
                    <div className="p-3 rounded-xl fs-card space-y-1 break-all" style={{ borderColor: 'var(--fs-error-border)' }}>
                      <div className="font-bold" style={{ color: 'var(--fs-red)' }}>
                        ALTERED CHECKPOINT #{diff.altered_checkpoint.checkpoint_number} (ISOLATED COPY)
                      </div>
                      <div style={{ color: 'var(--fs-red)' }}>Head: {diff.altered_checkpoint.chain_head}</div>
                      <div style={{ color: 'var(--fs-red)' }}>
                        Sig: {String(diff.altered_checkpoint.signature_hex || '').slice(0, 48)}...
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {verification.checkpoint_results.map((cp) => {
                      const cpOk = cp.signature_valid && cp.chain_consistent;
                      return (
                        <div key={cp.checkpoint_number} className="p-3 rounded-xl fs-card space-y-1">
                          <div className="flex items-center justify-between font-bold">
                            <span>Checkpoint #{cp.checkpoint_number} (Frames {cp.start_frame_id}–{cp.end_frame_id})</span>
                            <span style={{ color: cpOk ? 'var(--fs-green)' : 'var(--fs-red)' }}>
                              {cpOk ? 'VERIFIED' : 'FAILED'}
                            </span>
                          </div>
                          <p className="font-sans text-[11px] fs-text-muted">{cp.status_message}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </DashboardPanel>

          {/* Generated Forensic Incidents Table */}
          <DashboardPanel
            title={`Generated Forensic Incident(s) (${generatedIncidents.length})`}
            subtitle="Authoritative incident records created by the backend from this simulation's verification outcome."
            icon={ShieldAlert}
            actions={
              <button
                type="button"
                onClick={() => onNavigate?.('incidents')}
                className="text-xs font-mono font-semibold hover:underline"
                style={{ color: 'var(--fs-cyan)' }}
              >
                Open Incident Response Centre &rarr;
              </button>
            }
          >
            {generatedIncidents.length === 0 ? (
              <p className="text-xs fs-text-muted font-mono py-2">
                No incident generated because backend verification reported {verification.status}.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border fs-divider">
                <table className="w-full text-left border-collapse text-xs font-mono">
                  <thead>
                    <tr className="border-b fs-divider fs-surface-2 fs-text-muted text-[10px] uppercase">
                      <th className="py-2.5 px-4">Incident ID</th>
                      <th className="py-2.5 px-4">Category / Type</th>
                      <th className="py-2.5 px-4">Frame #</th>
                      <th className="py-2.5 px-4">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y fs-divider text-[11px]">
                    {generatedIncidents.map((inc) => (
                      <tr key={inc.incident_id} className="hover:bg-[var(--fs-surface-2)]">
                        <td className="py-2.5 px-4 font-bold">{inc.incident_id}</td>
                        <td className="py-2.5 px-4">
                          <div className="font-bold" style={{ color: 'var(--fs-red)' }}>{inc.incident_type}</div>
                          <div className="text-[10px] fs-text-subtle">{classifyViolationCategory(inc.incident_type)}</div>
                        </td>
                        <td className="py-2.5 px-4">{inc.frame_id ? `#${inc.frame_id}` : '--'}</td>
                        <td className="py-2.5 px-4 font-sans fs-text-muted">{inc.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </DashboardPanel>
        </div>
      )}

      {/* Session Simulation History */}
      <DashboardPanel
        title={`Recent Simulation History (${simulationHistory.length})`}
        subtitle="Real simulation runs and post-reset outcomes captured during this command session."
        icon={History}
      >
        {simulationHistory.length === 0 ? (
          <div className="text-xs font-mono fs-text-muted py-3">
            No simulation runs recorded in this session yet. Launch any scenario above to populate real run telemetry.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border fs-divider">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b fs-divider fs-surface-2 fs-text-muted text-[10px] uppercase">
                  <th className="py-2.5 px-4">Run ID</th>
                  <th className="py-2.5 px-4">Scenario</th>
                  <th className="py-2.5 px-4">Scope / Target</th>
                  <th className="py-2.5 px-4">Detection Verdict</th>
                  <th className="py-2.5 px-4">Reset / Vault Status</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider text-[11px]">
                {simulationHistory.map((item) => {
                  const detected = item.verification?.is_valid === false;
                  const resetOk = item.post_reset_verification?.is_valid === true;
                  return (
                    <tr key={item.tamper_id} className="hover:bg-[var(--fs-surface-2)]">
                      <td className="py-2.5 px-4 font-bold">
                        <div>{item.tamper_id}</div>
                        <div className="text-[10px] fs-text-subtle">{formatUtcCompact(item.applied_at)}</div>
                      </td>
                      <td className="py-2.5 px-4">{item.tamper_type}</td>
                      <td className="py-2.5 px-4 fs-text-muted">
                        {item.source_id || item.session_id || 'Global'} · Frame #{item.target_frame_id}
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusIndicator
                          label={detected ? 'FAILED / DETECTED' : 'NO VIOLATION'}
                          tone={detected ? 'red' : 'green'}
                          size="xs"
                        />
                      </td>
                      <td className="py-2.5 px-4">
                        {item.reset_at ? (
                          <StatusIndicator
                            label={resetOk ? 'RESET · VAULT INTACT' : 'RESET CHECK ISSUE'}
                            tone={resetOk ? 'green' : 'red'}
                            size="xs"
                          />
                        ) : (
                          <StatusIndicator label="ACTIVE OVERLAY" tone="amber" size="xs" />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DashboardPanel>

      {/* Optional Byte Diff Modal */}
      {byteModalFrame && (
        <FrameDetailModal
          frame={byteModalFrame}
          isViolated={Boolean(selectedInspectionViolation)}
          violation={selectedInspectionViolation}
          onClose={() => setByteModalFrame(null)}
        />
      )}
    </div>
  );
}

export default AttackLabView;
