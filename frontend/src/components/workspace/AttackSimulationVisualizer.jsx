import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei/web/Html.js';
import { Line } from '@react-three/drei/core/Line.js';
import { OrbitControls } from '@react-three/drei/core/OrbitControls.js';
import * as THREE from 'three';
import gsap from 'gsap';
import { useReducedMotion } from 'framer-motion';
import {
  Activity,
  Box,
  CheckCircle2,
  Cpu,
  Film,
  KeyRound,
  Layers,
  Lock,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { LAB_STATES } from '../ui/CryptographicEvidenceInspector';
import { DashboardPanel, StatusIndicator } from '../ui/DashboardPrimitives';

const MAX_VIZ_NODES = 42;

function detectWebGL() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') ||
          canvas.getContext('webgl') ||
          canvas.getContext('experimental-webgl'))
    );
  } catch {
    return false;
  }
}

class VisualizerErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err) {
    console.warn('AttackSimulationVisualizer 3D fallback activated:', err?.message || err);
    this.props.onError?.();
  }
  render() {
    if (this.state.hasError) return this.props.fallback || null;
    return this.props.children;
  }
}

function getColors(isDark) {
  return isDark
    ? {
        bg: '#0B0D12',
        surface: '#191E29',
        blue: '#55A6FF',
        cyan: '#39D8E8',
        green: '#43D69B',
        amber: '#FFB454',
        red: '#FF5364',
        muted: '#9CA7B8',
        lineHealthy: '#39D8E8',
        lineForged: '#FFB454',
        lineCompromised: '#FF5364',
        grid: '#252C3B',
      }
    : {
        bg: '#F6F8FC',
        surface: '#FFFFFF',
        blue: '#2879D8',
        cyan: '#087F91',
        green: '#16875C',
        amber: '#A96512',
        red: '#D9364A',
        muted: '#4A5568',
        lineHealthy: '#2879D8',
        lineForged: '#A96512',
        lineCompromised: '#D9364A',
        grid: '#D9E2EF',
      };
}

function PropagationPulse3D({
  fromPos,
  toPos,
  color,
  active,
  reducedMotion,
}) {
  const meshRef = useRef(null);
  const startVec = useMemo(() => new THREE.Vector3(...fromPos), [fromPos]);
  const endVec = useMemo(() => new THREE.Vector3(...toPos), [toPos]);

  useFrame(({ clock }) => {
    if (!meshRef.current || !active || reducedMotion) return;
    const t = (clock.getElapsedTime() * 0.85) % 1;
    meshRef.current.position.lerpVectors(startVec, endVec, t);
    const scale = 0.9 + Math.sin(t * Math.PI) * 0.55;
    meshRef.current.scale.setScalar(scale);
  });

  if (!active || reducedMotion) return null;
  return (
    <mesh ref={meshRef} position={fromPos}>
      <sphereGeometry args={[0.22, 14, 14]} />
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.6} />
    </mesh>
  );
}

function VizNodeMesh({
  position,
  kind = 'frame', // 'source' | 'video' | 'frame' | 'checkpoint'
  color,
  selected = false,
  compromised = false,
  isGenesis = false,
  label = null,
  sublabel = null,
  showLabel = false,
  isDark = true,
  reducedMotion = false,
  onClick,
}) {
  const meshRef = useRef(null);
  const [hovered, setHovered] = useState(false);

  useFrame((_, delta) => {
    if (!meshRef.current || reducedMotion) return;
    if (compromised || selected || kind === 'checkpoint' || kind === 'source') {
      meshRef.current.rotation.y += delta * (compromised ? 1.4 : 0.45);
    }
  });

  const scale = selected ? 1.32 : hovered ? 1.18 : compromised ? 1.16 : 1;

  return (
    <group position={position}>
      <mesh
        ref={meshRef}
        scale={scale}
        onClick={(e) => {
          e.stopPropagation();
          onClick?.();
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
        }}
        onPointerOut={() => setHovered(false)}
      >
        {kind === 'source' ? (
          <cylinderGeometry args={[0.65, 0.72, 0.95, 8]} />
        ) : kind === 'video' ? (
          <boxGeometry args={[1.15, 0.76, 0.65]} />
        ) : kind === 'checkpoint' ? (
          <octahedronGeometry args={[0.52, 0]} />
        ) : isGenesis ? (
          <octahedronGeometry args={[0.48, 0]} />
        ) : (
          <boxGeometry args={[0.72, 0.72, 0.72]} />
        )}
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={compromised ? 0.65 : selected ? 0.5 : 0.22}
          roughness={0.3}
          metalness={0.55}
        />
      </mesh>

      {compromised && (
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.58, 0.72, 24]} />
          <meshBasicMaterial color={color} side={THREE.DoubleSide} transparent opacity={0.75} />
        </mesh>
      )}

      {(showLabel || hovered || selected) && label && (
        <Html position={[0, kind === 'checkpoint' ? 0.92 : -0.82, 0]} center distanceFactor={16}>
          <div
            className="px-2 py-0.5 rounded-md border font-mono text-[10px] whitespace-nowrap pointer-events-none select-none shadow-sm"
            style={{
              backgroundColor: isDark ? 'rgba(11,13,18,0.92)' : 'rgba(255,255,255,0.95)',
              borderColor: compromised || selected ? color : isDark ? '#354057' : '#B9C7DC',
              color: isDark ? '#F3F5FA' : '#0D131F',
            }}
          >
            <div className="font-bold">{label}</div>
            {sublabel && <div className="opacity-75 text-[9px]">{sublabel}</div>}
          </div>
        </Html>
      )}
    </group>
  );
}

function AttackTopologyScene({
  layout,
  palette,
  isDark,
  reducedMotion,
  labState,
  selectedNodeKey,
  onSelectNode,
}) {
  const controlsRef = useRef(null);
  const { frameNodes, checkpointNodes, sourcePos, videoPos, compromisedPos, isPropagationActive, stageColor } = layout;

  return (
    <>
      <color attach="background" args={[palette.bg]} />
      <ambientLight intensity={isDark ? 0.7 : 0.9} />
      <pointLight position={[10, 14, 12]} intensity={1.1} />
      <pointLight position={[-12, -8, -8]} intensity={0.45} color={palette.cyan} />
      <gridHelper args={[60, 30, palette.grid, palette.grid]} position={[0, -2.8, 0]} />

      {/* Source / Device & Video Evidence Nodes */}
      <VizNodeMesh
        position={sourcePos}
        kind="source"
        color={palette.blue}
        label={layout.sourceLabel}
        sublabel="Origin Device / Scope"
        showLabel
        isDark={isDark}
        reducedMotion={reducedMotion}
        selected={selectedNodeKey === 'source'}
        onClick={() => onSelectNode?.({ kind: 'source' })}
      />

      <VizNodeMesh
        position={videoPos}
        kind="video"
        color={palette.cyan}
        label="Video Evidence"
        sublabel={labState === 'READY' || labState === 'RECOVERED' ? 'Isolated Copy Standby' : 'sim_* Sandbox Copy'}
        showLabel
        isDark={isDark}
        reducedMotion={reducedMotion}
        selected={selectedNodeKey === 'video'}
        onClick={() => onSelectNode?.({ kind: 'video' })}
      />

      <Line points={[sourcePos, videoPos]} color={palette.blue} lineWidth={2.2} />

      {frameNodes.length > 0 && (
        <Line
          points={[videoPos, frameNodes[0].pos]}
          color={frameNodes[0].compromised ? palette.red : palette.lineHealthy}
          lineWidth={2.2}
        />
      )}

      {/* FS1-LINK Connections & Frame Hash Nodes */}
      {frameNodes.map((node, idx) => {
        const nextNode = frameNodes[idx + 1];
        const edgeColor = node.compromised || nextNode?.compromised
          ? node.forged
            ? palette.lineForged
            : palette.lineCompromised
          : palette.lineHealthy;

        return (
          <React.Fragment key={`viz-f-${node.frame.frame_id}-${idx}`}>
            {nextNode && (
              <Line
                points={[node.pos, nextNode.pos]}
                color={edgeColor}
                lineWidth={node.compromised || nextNode.compromised ? 3.2 : 2}
              />
            )}
            <VizNodeMesh
              position={node.pos}
              kind="frame"
              color={node.color}
              isGenesis={Number(node.frame.sequence_index) === 0}
              compromised={node.compromised}
              selected={selectedNodeKey === `frame:${node.frame.frame_id}`}
              label={`#${node.frame.frame_id}${node.tag ? ` (${node.tag})` : ''}`}
              sublabel={node.shortHash}
              showLabel={node.showLabel}
              isDark={isDark}
              reducedMotion={reducedMotion}
              onClick={() => onSelectNode?.({ kind: 'frame', frame: node.frame })}
            />
          </React.Fragment>
        );
      })}

      {/* Signed Ed25519 Checkpoint Markers */}
      {checkpointNodes.map((cpNode) => (
        <React.Fragment key={`viz-cp-${cpNode.checkpoint.checkpoint_number}`}>
          <Line
            points={[cpNode.anchorPos, cpNode.pos]}
            color={cpNode.compromised ? palette.red : palette.green}
            lineWidth={1.8}
            dashed
            dashSize={0.25}
            gapSize={0.18}
          />
          <VizNodeMesh
            position={cpNode.pos}
            kind="checkpoint"
            color={cpNode.compromised ? palette.red : palette.green}
            compromised={cpNode.compromised}
            selected={selectedNodeKey === `cp:${cpNode.checkpoint.checkpoint_number}`}
            label={`CP #${cpNode.checkpoint.checkpoint_number}`}
            sublabel={cpNode.compromised ? 'ED25519 FAILED' : 'ED25519 SIGNED'}
            showLabel
            isDark={isDark}
            reducedMotion={reducedMotion}
            onClick={() => onSelectNode?.({ kind: 'checkpoint', checkpoint: cpNode.checkpoint })}
          />
        </React.Fragment>
      ))}

      {/* Deterministic Attack Propagation Pulse (only while running or truly detected) */}
      {isPropagationActive && compromisedPos && (
        <PropagationPulse3D
          fromPos={videoPos}
          toPos={compromisedPos}
          color={stageColor}
          active={isPropagationActive}
          reducedMotion={reducedMotion}
        />
      )}

      <OrbitControls
        ref={controlsRef}
        enableDamping
        dampingFactor={0.08}
        minDistance={6}
        maxDistance={46}
      />
    </>
  );
}

export function AttackSimulationVisualizer({
  labState = 'READY',
  frames = [],
  checkpoints = [],
  selectedScope = null,
  selectedAttack = 'pixel_manipulation',
  targetFrameId = null,
  lastResult = null,
  lastResetResult = null,
  selectedNodeKey = null,
  onSelectNode = null,
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const reducedMotion = useReducedMotion();
  const palette = useMemo(() => getColors(isDark), [isDark]);

  const [webglSupported] = useState(() => detectWebGL());
  const [viewMode, setViewMode] = useState(() => (detectWebGL() ? '3d' : '2d'));
  const [webglFailed, setWebglFailed] = useState(false);

  const stageBannerRef = useRef(null);
  const sweepBarRef = useRef(null);

  const verification = lastResult?.verification || null;
  const affectedSet = useMemo(() => {
    const s = new Set((lastResult?.affected_frame_ids || []).map((id) => Number(id)));
    if (verification?.first_compromised_frame_id != null) {
      s.add(Number(verification.first_compromised_frame_id));
    }
    (verification?.violations || []).forEach((v) => {
      if (v.frame_id != null) s.add(Number(v.frame_id));
    });
    return s;
  }, [lastResult, verification]);

  const violationMap = useMemo(() => {
    const m = new Map();
    (verification?.violations || []).forEach((v) => {
      if (v.frame_id != null && !m.has(Number(v.frame_id))) {
        m.set(Number(v.frame_id), v);
      }
    });
    return m;
  }, [verification]);

  const cpAlterNum = useMemo(() => {
    const altered = lastResult?.forensic_diff?.altered_checkpoint;
    if (altered?.checkpoint_number != null) return Number(altered.checkpoint_number);
    const failedCp = (verification?.checkpoint_results || []).find(
      (c) => c.signature_valid === false || c.chain_consistent === false
    );
    return failedCp ? Number(failedCp.checkpoint_number) : null;
  }, [lastResult, verification]);

  // Select bounded window of frames centered around first compromised / target frame
  const visibleFrames = useMemo(() => {
    if (!frames.length) return [];
    if (frames.length <= MAX_VIZ_NODES) return frames;
    const anchorId =
      verification?.first_compromised_frame_id ??
      lastResult?.target_frame_id ??
      (targetFrameId ? Number(targetFrameId) : null);
    let anchorIdx = anchorId != null
      ? frames.findIndex((f) => Number(f.frame_id) === Number(anchorId))
      : frames.length - 1;
    if (anchorIdx < 0) anchorIdx = frames.length - 1;
    const half = Math.floor(MAX_VIZ_NODES / 2);
    const start = Math.max(0, Math.min(frames.length - MAX_VIZ_NODES, anchorIdx - half));
    return frames.slice(start, start + MAX_VIZ_NODES);
  }, [frames, verification, lastResult, targetFrameId]);

  const layout = useMemo(() => {
    const count = visibleFrames.length;
    const spacing = count > 24 ? 1.55 : 1.95;
    const chainStartX = -((Math.max(1, count) - 1) * spacing) / 2 + 2.6;
    const sourcePos = [chainStartX - 5.2, 0.3, 0];
    const videoPos = [chainStartX - 2.6, 0.3, 0];

    const firstCompId = verification?.first_compromised_frame_id != null
      ? Number(verification.first_compromised_frame_id)
      : null;
    const isAttackDetected = labState === 'ATTACK_DETECTED' || verification?.is_valid === false;
    const isSmartForgery = lastResult?.tamper_type === 'smart_chain_forgery';

    const frameNodes = visibleFrames.map((frame, i) => {
      const fid = Number(frame.frame_id);
      const x = chainStartX + i * spacing;
      const y = Math.sin(i * 0.45) * 0.42;
      const violation = violationMap.get(fid);
      const isTarget =
        (targetFrameId != null && fid === Number(targetFrameId)) ||
        (lastResult?.target_frame_id != null && fid === Number(lastResult.target_frame_id));
      const isPrimaryComp =
        isAttackDetected &&
        (firstCompId === fid || Boolean(violation) || (affectedSet.has(fid) && !isSmartForgery));
      const isForged = isAttackDetected && isSmartForgery && affectedSet.has(fid) && firstCompId !== fid;

      let color = palette.green;
      let tag = null;
      if (labState === 'SIMULATION_RUNNING' && isTarget) {
        color = palette.blue;
        tag = 'TARGET';
      } else if (isPrimaryComp) {
        color = palette.red;
        tag = firstCompId === fid ? 'FIRST FAIL' : 'COMPROMISED';
      } else if (isForged) {
        color = palette.amber;
        tag = 'RECOMPUTED';
      } else if (frame.source_type === 'injected_fake') {
        color = palette.red;
        tag = 'INJECTED';
      } else if (Number(frame.sequence_index) === 0) {
        color = palette.cyan;
        tag = 'GENESIS';
      } else if (isTarget) {
        color = palette.blue;
        tag = 'TARGET';
      }

      const showLabel =
        isPrimaryComp ||
        isTarget ||
        Number(frame.sequence_index) === 0 ||
        i === count - 1;

      return {
        frame,
        pos: [x, y, 0],
        color,
        compromised: isPrimaryComp || isForged,
        forged: isForged,
        tag,
        shortHash: (frame.chain_hash || frame.frame_hash || '').slice(0, 8),
        showLabel,
      };
    });

    const nodeByFid = new Map(frameNodes.map((n) => [Number(n.frame.frame_id), n]));
    const checkpointNodes = (checkpoints || [])
      .filter((cp) => nodeByFid.has(Number(cp.end_frame_id)))
      .map((cp) => {
        const anchor = nodeByFid.get(Number(cp.end_frame_id));
        const verCp = (verification?.checkpoint_results || []).find(
          (r) => Number(r.checkpoint_number) === Number(cp.checkpoint_number)
        );
        const compromised =
          labState === 'ATTACK_DETECTED' &&
          (cpAlterNum === Number(cp.checkpoint_number) ||
            verCp?.signature_valid === false ||
            verCp?.chain_consistent === false);
        return {
          checkpoint: verCp || cp,
          anchorPos: anchor.pos,
          pos: [anchor.pos[0], anchor.pos[1] + 2.35, 0],
          compromised,
        };
      });

    const targetNode =
      frameNodes.find((n) => Number(n.frame.frame_id) === Number(firstCompId ?? lastResult?.target_frame_id ?? targetFrameId)) ||
      frameNodes[frameNodes.length - 1] ||
      null;
    const failedCpNode = checkpointNodes.find((c) => c.compromised) || null;
    const compromisedPos = failedCpNode ? failedCpNode.pos : targetNode ? targetNode.pos : null;

    const isPropagationActive =
      labState === 'SIMULATION_RUNNING' ||
      (labState === 'ATTACK_DETECTED' && verification?.is_valid === false);

    const stageColor =
      labState === 'ATTACK_DETECTED' || labState === 'VERIFICATION_FAILED'
        ? palette.red
        : labState === 'SIMULATION_RUNNING'
        ? palette.blue
        : palette.green;

    return {
      sourceLabel: selectedScope?.kind === 'global'
        ? 'Global Sealed Vault'
        : selectedScope?.sourceId || selectedScope?.sessionId || 'Producer Source',
      sourcePos,
      videoPos,
      frameNodes,
      checkpointNodes,
      compromisedPos,
      isPropagationActive,
      stageColor,
    };
  }, [
    visibleFrames,
    checkpoints,
    verification,
    lastResult,
    targetFrameId,
    labState,
    palette,
    violationMap,
    affectedSet,
    cpAlterNum,
    selectedScope,
  ]);

  // Deterministic GSAP visual feedback strictly coupled to authentic state transitions
  useEffect(() => {
    if (reducedMotion || !stageBannerRef.current) return undefined;
    const ctx = gsap.context(() => {
      if (labState === 'ATTACK_DETECTED' || labState === 'VERIFICATION_FAILED') {
        gsap.fromTo(
          stageBannerRef.current,
          { opacity: 0.65, y: -4 },
          { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' }
        );
      }
      if (
        sweepBarRef.current &&
        (labState === 'SIMULATION_RUNNING' ||
          labState === 'RESETTING' ||
          labState === 'ATTACK_DETECTED')
      ) {
        gsap.fromTo(
          sweepBarRef.current,
          { xPercent: -100, opacity: 0.85 },
          { xPercent: 100, opacity: 0.15, duration: 0.9, ease: 'power2.inOut' }
        );
      }
    });
    return () => ctx.revert();
  }, [labState, lastResult?.tamper_id, reducedMotion]);

  const stateMeta = LAB_STATES[labState] || LAB_STATES.READY;
  const effective2D = viewMode === '2d' || !webglSupported || webglFailed;

  const isAttackDetected = labState === 'ATTACK_DETECTED';
  const simStages = [
    {
      id: 'req',
      label: '1. Attack Request',
      done: Boolean(lastResult) || labState === 'SIMULATION_RUNNING',
      active: labState === 'SIMULATION_RUNNING',
    },
    {
      id: 'sim',
      label: '2. Isolated sim_* Mutation',
      done: Boolean(lastResult),
      active: false,
    },
    {
      id: 'ver',
      label: '3. Backend Verify',
      done: Boolean(lastResult?.verification),
      error: isAttackDetected || labState === 'VERIFICATION_FAILED',
    },
    {
      id: 'inc',
      label: lastResult?.incident_ids?.length
        ? `4. ${lastResult.incident_ids.length} Incident(s) Logged`
        : '4. Audit Verdict',
      done: Boolean(lastResult),
      warning: Boolean(lastResult?.incident_ids?.length),
    },
  ];

  const resetStages = [
    {
      id: 'rst',
      label: '1. Discard Isolated sim_*',
      done: Boolean(lastResetResult) || labState === 'RECOVERED',
      active: labState === 'RESETTING',
    },
    {
      id: 'ref',
      label: '2. Re-Fetch Production Vault',
      done: Boolean(lastResetResult),
    },
    {
      id: 'rev',
      label: '3. Re-Verify (/api/verify)',
      done: Boolean(lastResetResult?.post_reset_verification),
      error:
        lastResetResult?.verified_error != null ||
        lastResetResult?.post_reset_verification?.is_valid === false,
    },
  ];

  return (
    <DashboardPanel
      title="Live Attack Propagation & Integrity Topology"
      subtitle="Visualizes actual source, video evidence, FS1-LINK chain records, Ed25519 checkpoints, and compromised links reported by backend verification."
      icon={Zap}
      glow={
        isAttackDetected || labState === 'VERIFICATION_FAILED'
          ? 'red'
          : labState === 'RECOVERED'
          ? 'green'
          : 'none'
      }
      status={
        <StatusIndicator
          label={stateMeta.label}
          tone={stateMeta.tone}
          pulse={stateMeta.pulse}
        />
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border fs-divider p-0.5 fs-surface-2 text-[11px] font-mono">
            <button
              type="button"
              disabled={!webglSupported || webglFailed}
              onClick={() => setViewMode('3d')}
              className={`px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition disabled:opacity-40 ${
                !effective2D
                  ? 'bg-[var(--fs-surface)] shadow-sm font-bold text-[var(--fs-cyan)]'
                  : 'fs-text-muted'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              <span>3D Topology</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('2d')}
              className={`px-2.5 py-1 rounded-lg inline-flex items-center gap-1 transition ${
                effective2D
                  ? 'bg-[var(--fs-surface)] shadow-sm font-bold text-[var(--fs-cyan)]'
                  : 'fs-text-muted'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>2D Blueprint</span>
            </button>
          </div>
        </div>
      }
      bodyClassName="space-y-4"
    >
      {/* Honest API Stage Tracker + Real State Indicator */}
      <div
        ref={stageBannerRef}
        className="relative overflow-hidden rounded-xl border p-3.5 space-y-3"
        style={{
          backgroundColor: 'var(--fs-surface-2)',
          borderColor:
            isAttackDetected || labState === 'VERIFICATION_FAILED'
              ? 'var(--fs-error-border)'
              : labState === 'RECOVERED'
              ? 'var(--fs-success-border)'
              : 'var(--fs-border)',
        }}
      >
        <div
          ref={sweepBarRef}
          className="pointer-events-none absolute inset-y-0 left-0 w-1/3 opacity-0"
          style={{
            background: `linear-gradient(90deg, transparent, ${
              isAttackDetected ? 'rgba(255,83,100,0.16)' : 'rgba(57,216,232,0.14)'
            }, transparent)`,
          }}
        />

        <div className="relative flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold">
              {labState === 'SIMULATION_RUNNING' && 'Executing isolated backend attack simulation & cryptographic check...'}
              {labState === 'RESETTING' && 'Discarding isolated sim_* copy & verifying original production vault...'}
              {labState === 'ATTACK_DETECTED' &&
                `Attack Detected — Backend flagged Frame #${
                  verification?.first_compromised_frame_id ?? lastResult?.target_frame_id ?? '--'
                } (${verification?.violations?.[0]?.violation_type || 'INTEGRITY_VIOLATION'})`}
              {labState === 'SIMULATION_COMPLETED' &&
                'Simulation Completed — Backend verification passed cleanly (no violation triggered on this target).'}
              {labState === 'VERIFICATION_FAILED' &&
                'Verification Failed or Reset Error — inspect diagnostic output below.'}
              {labState === 'RECOVERED' &&
                `Recovered — Isolated simulation cleared; production vault verified INTACT (${
                  lastResetResult?.post_reset_verification?.valid_records ?? frames.length
                } frame(s)).`}
              {labState === 'READY' &&
                `Ready — ${frames.length} sealed frame(s) & ${checkpoints.length} checkpoint(s) in current scope (${selectedAttack}).`}
              {labState === 'AWAITING_EVIDENCE' &&
                'Awaiting Evidence — Seal frames from Live Monitor, Mobile Camera, or Video Analysis first.'}
              {labState === 'UNAVAILABLE' && 'Backend Unavailable — Unable to connect to verification API.'}
            </span>
          </div>

          <span className="text-[11px] fs-text-subtle">
            Showing {visibleFrames.length} / {frames.length} frame node(s)
          </span>
        </div>

        {/* Completed Real API Operation Chips */}
        <div className="relative flex flex-wrap items-center gap-2 text-[10px] font-mono">
          {(labState === 'RESETTING' || labState === 'RECOVERED' ? resetStages : simStages).map((st) => (
            <span
              key={st.id}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border"
              style={{
                backgroundColor: st.error
                  ? 'var(--fs-error-bg)'
                  : st.warning
                  ? 'var(--fs-warning-bg)'
                  : st.done
                  ? 'var(--fs-success-bg)'
                  : 'var(--fs-surface)',
                borderColor: st.error
                  ? 'var(--fs-error-border)'
                  : st.warning
                  ? 'var(--fs-warning-border)'
                  : st.done
                  ? 'var(--fs-success-border)'
                  : 'var(--fs-border)',
                color: st.error
                  ? 'var(--fs-error-text)'
                  : st.warning
                  ? 'var(--fs-warning-text)'
                  : st.done
                  ? 'var(--fs-success-text)'
                  : 'var(--fs-text-muted)',
              }}
            >
              {st.active ? (
                <Activity className="w-3 h-3 animate-spin" />
              ) : st.error ? (
                <ShieldAlert className="w-3 h-3" />
              ) : st.done ? (
                <CheckCircle2 className="w-3 h-3" />
              ) : (
                <span className="w-1.5 h-1.5 rounded-full bg-current opacity-60" />
              )}
              <span>{st.label}</span>
            </span>
          ))}
        </div>
      </div>

      {/* Main Visualization Canvas (3D Three.js OR 2D Interactive SVG/Node Fallback) */}
      {frames.length === 0 ? (
        <div className="h-[260px] rounded-2xl border border-dashed fs-divider fs-surface-2 flex flex-col items-center justify-center text-center p-6 font-mono text-xs fs-text-muted space-y-2">
          <Radio className="w-7 h-7 opacity-60" style={{ color: 'var(--fs-cyan)' }} />
          <div className="font-display font-bold text-sm" style={{ color: 'var(--fs-text)' }}>
            No Sealed Evidence Nodes in Selected Scope
          </div>
          <p className="max-w-md text-[11px]">
            Capture frames or ingest a video baseline to render the live cryptographic node topology.
          </p>
        </div>
      ) : !effective2D ? (
        <VisualizerErrorBoundary
          onError={() => setWebglFailed(true)}
          fallback={null}
        >
          <div
            className="relative h-[320px] sm:h-[360px] w-full rounded-2xl overflow-hidden border"
            style={{ backgroundColor: palette.bg, borderColor: 'var(--fs-border)' }}
          >
            <Canvas camera={{ position: [0, 3.8, 17], fov: 46 }} dpr={[1, 1.75]}>
              <AttackTopologyScene
                layout={layout}
                palette={palette}
                isDark={isDark}
                reducedMotion={Boolean(reducedMotion)}
                labState={labState}
                selectedNodeKey={selectedNodeKey}
                onSelectNode={onSelectNode}
              />
            </Canvas>

            {/* Production Vault Isolation Corner Overlay */}
            <div
              className="pointer-events-none absolute top-3 left-3 px-2.5 py-1.5 rounded-xl border text-[10px] font-mono flex items-center gap-2"
              style={{
                backgroundColor: isDark ? 'rgba(11,13,18,0.86)' : 'rgba(255,255,255,0.9)',
                borderColor: 'var(--fs-success-border)',
                color: 'var(--fs-green)',
              }}
            >
              <Lock className="w-3 h-3 shrink-0" />
              <span>Original Vault Read-Only · Mutating Isolated sim_* Copy Only</span>
            </div>

            <div
              className="pointer-events-none absolute bottom-3 right-3 px-2.5 py-1 rounded-lg border text-[10px] font-mono fs-text-muted"
              style={{
                backgroundColor: isDark ? 'rgba(11,13,18,0.8)' : 'rgba(255,255,255,0.88)',
                borderColor: 'var(--fs-border)',
              }}
            >
              Drag to orbit · Scroll to zoom · Click any node to inspect evidence
            </div>
          </div>
        </VisualizerErrorBoundary>
      ) : (
        /* Lightweight 2D Topology Blueprint Fallback */
        <div
          className="rounded-2xl border p-4 space-y-4 fs-grid-bg"
          style={{ backgroundColor: palette.bg, borderColor: 'var(--fs-border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--fs-green)' }}>
              <Lock className="w-3.5 h-3.5" />
              <span>2D Topology View · Production Vault Isolated from sim_* Sandbox</span>
            </span>
            <span className="fs-text-muted">Click any frame or checkpoint node to open evidence inspector</span>
          </div>

          <div className="overflow-x-auto pb-2">
            <div className="inline-flex items-center gap-2 min-w-max px-1 py-3">
              {/* Source Node */}
              <div
                className="px-3 py-2.5 rounded-xl border text-xs font-mono flex items-center gap-2 shrink-0"
                style={{
                  backgroundColor: 'var(--fs-surface)',
                  borderColor: 'var(--fs-blue)',
                }}
              >
                <Cpu className="w-4 h-4" style={{ color: 'var(--fs-blue)' }} />
                <div>
                  <div className="font-bold text-[11px]">{layout.sourceLabel}</div>
                  <div className="text-[9px] fs-text-subtle">SOURCE</div>
                </div>
              </div>

              <span className="font-mono text-xs" style={{ color: 'var(--fs-cyan)' }}>&mdash;&gt;</span>

              {/* Video Evidence Node */}
              <div
                className="px-3 py-2.5 rounded-xl border text-xs font-mono flex items-center gap-2 shrink-0"
                style={{
                  backgroundColor: 'var(--fs-surface)',
                  borderColor: 'var(--fs-cyan)',
                }}
              >
                <Film className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                <div>
                  <div className="font-bold text-[11px]">Video Evidence</div>
                  <div className="text-[9px] fs-text-subtle">SEALED STREAM</div>
                </div>
              </div>

              {layout.frameNodes.map((node, idx) => {
                const cpMatch = layout.checkpointNodes.find(
                  (c) => Number(c.checkpoint.end_frame_id) === Number(node.frame.frame_id)
                );
                const selected = selectedNodeKey === `frame:${node.frame.frame_id}`;
                return (
                  <React.Fragment key={`2d-node-${node.frame.frame_id}-${idx}`}>
                    <span
                      className="font-mono text-xs font-bold"
                      style={{ color: node.compromised ? palette.red : palette.cyan }}
                    >
                      &mdash;&gt;
                    </span>
                    <div className="flex flex-col items-center gap-1.5 shrink-0">
                      {cpMatch && (
                        <button
                          type="button"
                          onClick={() => onSelectNode?.({ kind: 'checkpoint', checkpoint: cpMatch.checkpoint })}
                          className="px-2 py-0.5 rounded-lg border text-[9px] font-mono font-bold inline-flex items-center gap-1 transition hover:brightness-110"
                          style={{
                            backgroundColor: cpMatch.compromised ? 'var(--fs-error-bg)' : 'var(--fs-success-bg)',
                            borderColor: cpMatch.compromised ? 'var(--fs-error-border)' : 'var(--fs-success-border)',
                            color: cpMatch.compromised ? 'var(--fs-red)' : 'var(--fs-green)',
                          }}
                        >
                          <KeyRound className="w-2.5 h-2.5" />
                          <span>CP #{cpMatch.checkpoint.checkpoint_number}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectNode?.({ kind: 'frame', frame: node.frame })}
                        className={`px-2.5 py-2 rounded-xl border font-mono text-[11px] text-left transition ${
                          selected ? 'ring-2 ring-[var(--fs-cyan)]' : ''
                        }`}
                        style={{
                          backgroundColor: node.compromised ? 'var(--fs-error-bg)' : 'var(--fs-surface)',
                          borderColor: node.color,
                        }}
                      >
                        <div className="font-bold flex items-center gap-1">
                          <span>#{node.frame.frame_id}</span>
                          {node.tag && (
                            <span
                              className="px-1 py-0.2 rounded text-[8px] font-bold"
                              style={{ backgroundColor: `${node.color}25`, color: node.color }}
                            >
                              {node.tag}
                            </span>
                          )}
                        </div>
                        <div className="text-[9px] fs-text-subtle">{node.shortHash}</div>
                      </button>
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono fs-text-muted pt-1">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: palette.blue }} />
            Source / Target
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: palette.cyan }} />
            Genesis / Video
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: palette.green }} />
            Verified Link / Checkpoint
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: palette.amber }} />
            Recomputed Forgery Link
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: palette.red }} />
            Compromised / Detection
          </span>
        </div>

        {lastResetResult && !lastResetResult.verified_error && (
          <span className="inline-flex items-center gap-1 font-semibold" style={{ color: 'var(--fs-green)' }}>
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              Post-reset verified: {lastResetResult.post_reset_verification?.status || lastResetResult.integrity_status}
            </span>
          </span>
        )}
      </div>
    </DashboardPanel>
  );
}

export default AttackSimulationVisualizer;
