import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html } from '@react-three/drei/web/Html.js';
import { Line } from '@react-three/drei/core/Line.js';
import { OrbitControls } from '@react-three/drei/core/OrbitControls.js';
import * as THREE from 'three';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Crosshair,
  KeyRound,
  Layers,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { WS_EVENTS, socketService } from '../../services/socket';
import {
  CryptographicEvidenceInspector,
  classifyViolationCategory,
  normalizeCryptoStatus,
} from '../ui/CryptographicEvidenceInspector';
import {
  DashboardPanel,
  EmptyState,
  SectionHeader,
  StatusIndicator,
} from '../ui/DashboardPrimitives';

const MAX_RENDERED_3D_NODES = 180;

const NODE_PALETTE = {
  processing: {
    label: 'Processing',
    term: 'PENDING',
    darkColor: '#55A6FF',
    lightColor: '#2879D8',
    emissive: '#1D4ED8',
    tone: 'blue',
  },
  verified: {
    label: 'Verified',
    term: 'VERIFIED',
    darkColor: '#43D69B',
    lightColor: '#16875C',
    emissive: '#0F6B47',
    tone: 'green',
  },
  failure: {
    label: 'Integrity Failure',
    term: 'FAILED',
    darkColor: '#FF5364',
    lightColor: '#D9364A',
    emissive: '#9F1239',
    tone: 'red',
  },
  pending: {
    label: 'Pending Audit',
    term: 'PENDING',
    darkColor: '#FFB454',
    lightColor: '#A96512',
    emissive: '#92400E',
    tone: 'amber',
  },
  checkpoint: {
    label: 'Signed Checkpoint',
    term: 'VERIFIED',
    darkColor: '#39D8E8',
    lightColor: '#087F91',
    emissive: '#0E7490',
    tone: 'cyan',
  },
};

class WebGLErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err) {
    console.warn('3D WebGL Renderer fallback triggered:', err?.message || err);
    this.props.onFallback?.();
  }
  render() {
    if (this.state.hasError) {
      return this.props.fallback || null;
    }
    return this.props.children;
  }
}

function CameraController({ controlsRef, focusTarget, resetTrigger, zoomCommand }) {
  const { camera } = useThree();
  const desiredPosRef = useRef(null);
  const desiredLookRef = useRef(null);

  useEffect(() => {
    if (!focusTarget) return;
    desiredLookRef.current = new THREE.Vector3(focusTarget[0], focusTarget[1], focusTarget[2]);
    desiredPosRef.current = new THREE.Vector3(focusTarget[0], focusTarget[1] + 4.2, focusTarget[2] + 15);
  }, [focusTarget]);

  useEffect(() => {
    if (!resetTrigger) return;
    desiredLookRef.current = new THREE.Vector3(0, 0, 0);
    desiredPosRef.current = new THREE.Vector3(0, 8, 32);
  }, [resetTrigger]);

  useEffect(() => {
    if (!zoomCommand || !controlsRef.current) return;
    const ctrl = controlsRef.current;
    const dir = new THREE.Vector3().subVectors(camera.position, ctrl.target);
    const len = dir.length();
    const factor = zoomCommand.delta > 0 ? 0.78 : 1.28;
    const nextLen = Math.max(6, Math.min(115, len * factor));
    dir.setLength(nextLen);
    desiredPosRef.current = new THREE.Vector3().addVectors(ctrl.target, dir);
    desiredLookRef.current = ctrl.target.clone();
  }, [zoomCommand, camera, controlsRef]);

  useFrame((_, delta) => {
    if (!desiredPosRef.current || !desiredLookRef.current || !controlsRef.current) return;
    const step = Math.min(1, delta * 5.5);
    camera.position.lerp(desiredPosRef.current, step);
    controlsRef.current.target.lerp(desiredLookRef.current, step);
    controlsRef.current.update();
    if (
      camera.position.distanceTo(desiredPosRef.current) < 0.08 &&
      controlsRef.current.target.distanceTo(desiredLookRef.current) < 0.08
    ) {
      desiredPosRef.current = null;
      desiredLookRef.current = null;
    }
  });

  return null;
}

function ChainScene({
  nodes,
  positions,
  selectedIndex,
  hoveredIndex,
  firstBrokenIndex,
  isDark,
  onHoverNode,
  onSelectNode,
  onOpenFrameDetails,
  controlsRef,
  focusTarget,
  resetTrigger,
  zoomCommand,
}) {
  const sphereGeo = useMemo(() => new THREE.SphereGeometry(0.6, 16, 12), []);
  const genesisGeo = useMemo(() => new THREE.OctahedronGeometry(0.76, 0), []);
  const torusGeo = useMemo(() => new THREE.TorusGeometry(0.98, 0.075, 8, 22), []);
  const selectionRingGeo = useMemo(() => new THREE.TorusGeometry(1.18, 0.055, 8, 24), []);

  useEffect(() => {
    return () => {
      sphereGeo.dispose();
      genesisGeo.dispose();
      torusGeo.dispose();
      selectionRingGeo.dispose();
    };
  }, [sphereGeo, genesisGeo, torusGeo, selectionRingGeo]);

  // Single batched BufferGeometry for all FS1-LINK chain connections
  const baseEdgesGeo = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    if (positions.length < 2) return geo;

    const coords = new Float32Array((positions.length - 1) * 6);
    const colors = new Float32Array((positions.length - 1) * 6);

    const verifiedEdgeColor = new THREE.Color(isDark ? '#39D8E8' : '#2879D8');
    const pendingColor = new THREE.Color(isDark ? '#FFB454' : '#A96512');
    const brokenColor = new THREE.Color(isDark ? '#FF5364' : '#D9364A');
    const processingColor = new THREE.Color(isDark ? '#55A6FF' : '#2879D8');

    for (let i = 0; i < positions.length - 1; i++) {
      const p1 = positions[i];
      const p2 = positions[i + 1];
      const offset = i * 6;
      coords[offset] = p1[0];
      coords[offset + 1] = p1[1];
      coords[offset + 2] = p1[2];
      coords[offset + 3] = p2[0];
      coords[offset + 4] = p2[1];
      coords[offset + 5] = p2[2];

      const dst = nodes[i + 1];
      const edgeColor = dst.isEdgeBroken
        ? brokenColor
        : dst.stateKey === 'processing'
        ? processingColor
        : dst.stateKey === 'pending'
        ? pendingColor
        : verifiedEdgeColor;

      colors[offset] = edgeColor.r;
      colors[offset + 1] = edgeColor.g;
      colors[offset + 2] = edgeColor.b;
      colors[offset + 3] = edgeColor.r;
      colors[offset + 4] = edgeColor.g;
      colors[offset + 5] = edgeColor.b;
    }

    geo.setAttribute('position', new THREE.BufferAttribute(coords, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return geo;
  }, [nodes, positions, isDark]);

  useEffect(() => () => baseEdgesGeo.dispose(), [baseEdgesGeo]);

  const activeHover = hoveredIndex !== null ? nodes[hoveredIndex] : null;
  const activeHoverPos = hoveredIndex !== null ? positions[hoveredIndex] : null;

  const sceneBg = isDark ? '#0B0D12' : '#F6F8FC';
  const prevLinkColor = isDark ? '#39D8E8' : '#087F91';
  const nextLinkColor = isDark ? '#55A6FF' : '#2879D8';
  const brokenLinkColor = isDark ? '#FF5364' : '#D9364A';

  return (
    <>
      <color attach="background" args={[sceneBg]} />
      <fog attach="fog" args={[sceneBg, 46, 130]} />

      <ambientLight intensity={isDark ? 0.7 : 0.95} />
      <directionalLight position={[18, 28, 22]} intensity={isDark ? 1.15 : 0.95} color="#ffffff" />
      <directionalLight
        position={[-18, -14, -12]}
        intensity={0.45}
        color={isDark ? '#39D8E8' : '#2879D8'}
      />

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableRotate
        enableZoom
        enablePan
        enableDamping
        dampingFactor={0.08}
        minDistance={6}
        maxDistance={120}
      />

      <CameraController
        controlsRef={controlsRef}
        focusTarget={focusTarget}
        resetTrigger={resetTrigger}
        zoomCommand={zoomCommand}
      />

      {/* Base chain links */}
      {positions.length > 1 && (
        <lineSegments geometry={baseEdgesGeo}>
          <lineBasicMaterial vertexColors transparent opacity={isDark ? 0.78 : 0.88} />
        </lineSegments>
      )}

      {/* Highlight Previous & Next links around Selected Node */}
      {selectedIndex !== null && selectedIndex > 0 && positions[selectedIndex - 1] && positions[selectedIndex] && (
        <Line
          points={[positions[selectedIndex - 1], positions[selectedIndex]]}
          color={nodes[selectedIndex].isEdgeBroken ? brokenLinkColor : prevLinkColor}
          lineWidth={4}
        />
      )}
      {selectedIndex !== null &&
        selectedIndex < positions.length - 1 &&
        positions[selectedIndex + 1] && (
          <Line
            points={[positions[selectedIndex], positions[selectedIndex + 1]]}
            color={nodes[selectedIndex + 1].isEdgeBroken ? brokenLinkColor : nextLinkColor}
            lineWidth={4}
          />
        )}

      {/* Highlight First Broken Chain Link strictly from backend verification result */}
      {firstBrokenIndex !== null && firstBrokenIndex >= 0 && positions[firstBrokenIndex] && (
        <>
          {firstBrokenIndex > 0 && positions[firstBrokenIndex - 1] && (
            <Line
              points={[positions[firstBrokenIndex - 1], positions[firstBrokenIndex]]}
              color={brokenLinkColor}
              lineWidth={5}
              dashed
              dashSize={0.55}
              gapSize={0.3}
            />
          )}
          <Html
            position={[
              positions[firstBrokenIndex][0],
              positions[firstBrokenIndex][1] + 1.55,
              positions[firstBrokenIndex][2],
            ]}
            center
            distanceFactor={20}
          >
            <div
              className="px-2 py-0.5 rounded-full text-white text-[10px] font-mono font-bold shadow-lg whitespace-nowrap pointer-events-none"
              style={{ backgroundColor: brokenLinkColor }}
            >
              FIRST BROKEN LINK · #{nodes[firstBrokenIndex].frame.frame_id}
            </div>
          </Html>
        </>
      )}

      {/* Chain Nodes */}
      {nodes.map((node, idx) => {
        const pos = positions[idx];
        const pal = NODE_PALETTE[node.stateKey] || NODE_PALETTE.pending;
        const nodeColor = isDark ? pal.darkColor : pal.lightColor;
        const isSelected = idx === selectedIndex;
        const isHovered = idx === hoveredIndex;
        const scale = isSelected ? 1.38 : isHovered ? 1.2 : 1.0;

        return (
          <group key={`${node.frame.frame_id}-${node.frame.sequence_index ?? idx}`} position={pos}>
            <mesh
              geometry={node.isGenesis ? genesisGeo : sphereGeo}
              scale={scale}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode(idx);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenFrameDetails?.(node.frame);
              }}
              onPointerOver={(e) => {
                e.stopPropagation();
                onHoverNode(idx);
                document.body.style.cursor = 'pointer';
              }}
              onPointerOut={() => {
                onHoverNode(null);
                document.body.style.cursor = 'default';
              }}
            >
              <meshStandardMaterial
                color={nodeColor}
                emissive={pal.emissive}
                emissiveIntensity={isSelected || node.stateKey === 'failure' ? 0.85 : isDark ? 0.34 : 0.14}
                roughness={0.32}
                metalness={0.52}
              />
            </mesh>

            {/* Genesis Anchor Tag */}
            {node.isGenesis && (
              <Html position={[0, 1.32, 0]} center distanceFactor={22}>
                <span
                  className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold text-white shadow whitespace-nowrap pointer-events-none"
                  style={{ backgroundColor: isDark ? '#2879D8' : '#087F91' }}
                >
                  GENESIS
                </span>
              </Html>
            )}

            {/* Ed25519 Signed Checkpoint Ring */}
            {node.isCheckpoint && (
              <mesh geometry={torusGeo} rotation={[Math.PI / 2, 0, 0]}>
                <meshStandardMaterial
                  color={node.stateKey === 'failure' ? brokenLinkColor : prevLinkColor}
                  emissive={node.stateKey === 'failure' ? '#9F1239' : '#0E7490'}
                  emissiveIntensity={0.65}
                  roughness={0.28}
                />
              </mesh>
            )}

            {/* Selected Node Halo */}
            {isSelected && (
              <mesh geometry={selectionRingGeo} rotation={[Math.PI / 2, 0, 0]}>
                <meshBasicMaterial color={nextLinkColor} />
              </mesh>
            )}

            {node.checkpointNumber && (
              <Html position={[0, -1.38, 0]} center distanceFactor={22}>
                <button
                  type="button"
                  onClick={() => onSelectNode(idx)}
                  className="px-1.5 py-0.5 rounded text-white text-[9px] font-mono font-bold shadow whitespace-nowrap"
                  style={{ backgroundColor: isDark ? '#55A6FF' : '#2879D8' }}
                >
                  CP #{node.checkpointNumber}
                </button>
              </Html>
            )}
          </group>
        );
      })}

      {/* 3D Hover Tooltip */}
      {activeHover && activeHoverPos && (
        <Html
          position={[activeHoverPos[0], activeHoverPos[1] + 1.45, activeHoverPos[2]]}
          center
          zIndexRange={[100, 0]}
        >
          <div
            className="pointer-events-none w-60 p-2.5 rounded-xl border shadow-xl backdrop-blur-md text-[10px] font-mono space-y-1"
            style={{
              backgroundColor: 'var(--fs-glass-bg)',
              borderColor: 'var(--fs-border-strong)',
              color: 'var(--fs-text)',
            }}
          >
            <div className="flex items-center justify-between font-bold gap-2">
              <span>
                Frame #{activeHover.frame.frame_id} · Seq {activeHover.frame.sequence_index ?? 0}
              </span>
              <span
                style={{
                  color:
                    activeHover.stateKey === 'failure'
                      ? 'var(--fs-red)'
                      : activeHover.stateKey === 'verified' || activeHover.stateKey === 'checkpoint'
                      ? 'var(--fs-green)'
                      : 'var(--fs-amber)',
                }}
              >
                {activeHover.termStatus}
              </span>
            </div>
            <div className="truncate fs-text-muted">
              Prev: {(activeHover.frame.previous_hash || '').slice(0, 16)}...
            </div>
            <div className="truncate">
              Chain: {(activeHover.frame.chain_hash || '').slice(0, 16)}...
            </div>
            {activeHover.violation && (
              <div className="font-bold truncate" style={{ color: 'var(--fs-red)' }}>
                {activeHover.violation.violation_type}
              </div>
            )}
          </div>
        </Html>
      )}
    </>
  );
}

export default function Interactive3DHashChain({
  frames = [],
  checkpoints = [],
  incidents = [],
  sources = [],
  verificationReport = null,
  streamState = null,
  tamperAlert = null,
  backendStatus = 'connected',
  onVerifyChain,
  onSelectFrame,
}) {
  const [viewMode, setViewMode] = useState('3d');
  const [webglSupported, setWebglSupported] = useState(true);
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  );
  const [hoveredIndex, setHoveredIndex] = useState(null);
  const [selectedFrameId, setSelectedFrameId] = useState(null);
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [jumpFrameInput, setJumpFrameInput] = useState('');
  const [windowMode, setWindowMode] = useState('latest'); // 'latest' | 'first_broken' | 'genesis'
  const [focusTarget, setFocusTarget] = useState(null);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [zoomCommand, setZoomCommand] = useState(null);
  const [liveProcessingNode, setLiveProcessingNode] = useState(null);
  const [verifying, setVerifying] = useState(false);

  const controlsRef = useRef(null);
  const framesRef = useRef(frames);
  framesRef.current = frames;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const root = document.documentElement;
    const update = () => setIsDark(root.classList.contains('dark'));
    update();
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    try {
      const canvas = document.createElement('canvas');
      const gl =
        canvas.getContext('webgl2') ||
        canvas.getContext('webgl') ||
        canvas.getContext('experimental-webgl');
      if (!gl) {
        setWebglSupported(false);
        setViewMode('2d');
      }
    } catch {
      setWebglSupported(false);
      setViewMode('2d');
    }
  }, []);

  // Subscribe ONCE without rebuilding listeners on every incoming frame
  useEffect(() => {
    const unsubCap = socketService.subscribe(WS_EVENTS.FRAME_CAPTURED, (cap) => {
      const cur = framesRef.current || [];
      setLiveProcessingNode({
        frame_id: cap.frame_number || (cur[cur.length - 1]?.frame_id || 0) + 1,
        sequence_index: cur.length,
        timestamp: cap.timestamp || new Date().toISOString(),
        frame_hash: 'computing sha-256...',
        previous_hash: cur[cur.length - 1]?.chain_hash || '0'.repeat(64),
        chain_hash: 'pending fs1-link seal...',
        source_id: cap.source_id,
        __processing: true,
      });
    });
    const unsubSealed = socketService.subscribe(WS_EVENTS.FRAME_SEALED, () => {
      setLiveProcessingNode(null);
    });
    const unsubStopped = socketService.subscribe(WS_EVENTS.DEVICE_DISCONNECTED, () => {
      setLiveProcessingNode(null);
    });
    const unsubStatus = socketService.subscribe('stream_status', (st) => {
      if (st?.status && st.status !== 'RUNNING') setLiveProcessingNode(null);
    });
    return () => {
      unsubCap();
      unsubSealed();
      unsubStopped();
      unsubStatus();
    };
  }, []);

  // Authoritative backend violations & incidents maps
  const backendViolations = useMemo(() => {
    const list = verificationReport?.violations || tamperAlert?.violations || [];
    const byFid = new Map();
    list.forEach((v) => {
      if (v?.frame_id != null && !byFid.has(Number(v.frame_id))) {
        byFid.set(Number(v.frame_id), v);
      }
    });
    return { list, byFid };
  }, [verificationReport, tamperAlert]);

  const incidentByFrame = useMemo(() => {
    const m = new Map();
    (incidents || []).forEach((inc) => {
      if (inc?.frame_id != null && !m.has(Number(inc.frame_id))) {
        m.set(Number(inc.frame_id), inc);
      }
    });
    return m;
  }, [incidents]);

  const hasBackendFailureResult = useMemo(() => {
    if (verificationReport) return verificationReport.is_valid === false;
    if (tamperAlert) return true;
    return streamState?.integrity_status === 'COMPROMISED';
  }, [verificationReport, tamperAlert, streamState?.integrity_status]);

  const checkpointByEndFrame = useMemo(() => {
    const m = new Map();
    checkpoints.forEach((cp) => m.set(Number(cp.end_frame_id), cp));
    return m;
  }, [checkpoints]);

  const cpResultByNum = useMemo(() => {
    const m = new Map();
    (verificationReport?.checkpoint_results || []).forEach((c) => m.set(Number(c.checkpoint_number), c));
    return m;
  }, [verificationReport]);

  const firstBrokenFrameId = useMemo(() => {
    if (!hasBackendFailureResult) return null;
    if (verificationReport?.first_compromised_frame_id != null) {
      return Number(verificationReport.first_compromised_frame_id);
    }
    if (tamperAlert?.affected_frame_ids?.length) {
      return Number(tamperAlert.affected_frame_ids[0]);
    }
    const firstBackendComp = frames.find((f) => f.is_compromised || f.verification_state === 'tampered');
    return firstBackendComp ? Number(firstBackendComp.frame_id) : null;
  }, [hasBackendFailureResult, verificationReport, tamperAlert, frames]);

  const firstFailureViolation = useMemo(() => {
    if (firstBrokenFrameId == null) return backendViolations.list[0] || null;
    return backendViolations.byFid.get(firstBrokenFrameId) || backendViolations.list[0] || null;
  }, [firstBrokenFrameId, backendViolations]);

  // Available source options
  const availableSources = useMemo(() => {
    const map = new Map();
    (sources || []).forEach((s) => {
      const id = s.source_id || s.device_id;
      if (id) map.set(id, s.device_name ? `${s.device_name} (${id})` : id);
    });
    (frames || []).forEach((f) => {
      const id = f.source_id || f.device_id;
      if (id && !map.has(id)) map.set(id, id);
    });
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [sources, frames]);

  // Combine persisted frames + live processing marker cleanly, applying filters before windowing
  const mergedFrames = useMemo(() => {
    const base = !liveProcessingNode
      ? frames
      : frames.some(
          (f) =>
            f.frame_id === liveProcessingNode.frame_id && f.timestamp === liveProcessingNode.timestamp
        )
      ? frames
      : [...frames, liveProcessingNode];

    return base.filter((f) => {
      const fid = Number(f.frame_id);
      if (sourceFilter !== 'ALL') {
        const srcId = f.source_id || f.device_id || 'dev_laptop_webcam';
        if (srcId !== sourceFilter) return false;
      }

      if (statusFilter !== 'ALL') {
        const backendViol = hasBackendFailureResult ? backendViolations.byFid.get(fid) || null : null;
        const cp = checkpointByEndFrame.get(fid) || null;
        const cpRes = cp ? cpResultByNum.get(Number(cp.checkpoint_number)) : null;
        const cpFailed = Boolean(cpRes && (!cpRes.signature_valid || !cpRes.chain_consistent));
        const isFailure = Boolean(
          hasBackendFailureResult &&
            (backendViol || cpFailed || f.is_compromised || f.verification_state === 'tampered')
        );
        if (statusFilter === 'FAILED' && !isFailure) return false;
        if (statusFilter === 'CHECKPOINT' && !cp) return false;
        if (statusFilter === 'VERIFIED' && (isFailure || (!verificationReport && streamState?.integrity_status !== 'INTACT'))) {
          return false;
        }
        if (statusFilter === 'PENDING' && (isFailure || verificationReport || streamState?.integrity_status === 'INTACT')) {
          return false;
        }
      }

      if (searchTerm.trim()) {
        const q = searchTerm.trim().toLowerCase();
        const match =
          String(fid).includes(q) ||
          String(f.sequence_index ?? '').includes(q) ||
          f.frame_hash?.toLowerCase().includes(q) ||
          f.previous_hash?.toLowerCase().includes(q) ||
          f.chain_hash?.toLowerCase().includes(q);
        if (!match) return false;
      }

      return true;
    });
  }, [
    frames,
    liveProcessingNode,
    sourceFilter,
    statusFilter,
    searchTerm,
    hasBackendFailureResult,
    backendViolations,
    checkpointByEndFrame,
    cpResultByNum,
    verificationReport,
    streamState?.integrity_status,
  ]);

  const visibleSlice = useMemo(() => {
    if (mergedFrames.length <= MAX_RENDERED_3D_NODES) return mergedFrames;
    if (windowMode === 'genesis') {
      return mergedFrames.slice(0, MAX_RENDERED_3D_NODES);
    }
    if (windowMode === 'first_broken' && firstBrokenFrameId != null) {
      const brokenPos = mergedFrames.findIndex((f) => Number(f.frame_id) === firstBrokenFrameId);
      if (brokenPos !== -1) {
        const start = Math.max(0, brokenPos - Math.floor(MAX_RENDERED_3D_NODES / 3));
        return mergedFrames.slice(start, start + MAX_RENDERED_3D_NODES);
      }
    }
    return mergedFrames.slice(-MAX_RENDERED_3D_NODES);
  }, [mergedFrames, windowMode, firstBrokenFrameId]);

  const classifiedNodes = useMemo(() => {
    return visibleSlice.map((frame, idx) => {
      const fid = Number(frame.frame_id);
      const backendViol = hasBackendFailureResult ? backendViolations.byFid.get(fid) || null : null;
      const cp = checkpointByEndFrame.get(fid) || null;
      const cpRes = cp ? cpResultByNum.get(Number(cp.checkpoint_number)) : null;
      const cpFailed = Boolean(cpRes && (!cpRes.signature_valid || !cpRes.chain_consistent));
      const isFailure = Boolean(
        hasBackendFailureResult &&
          (backendViol || cpFailed || frame.is_compromised || frame.verification_state === 'tampered')
      );
      const isProcessing = Boolean(frame.__processing || frame.ingestion_status === 'processing');
      const isCheckpoint = Boolean(cp);
      const isGenesis = Number(frame.sequence_index) === 0 || (idx === 0 && windowMode === 'genesis');

      const termMeta = normalizeCryptoStatus({
        backendStatus,
        verificationReport,
        record: frame,
        checkpoint: cpRes || null,
        violation: backendViol,
        integrityStatus: streamState?.integrity_status,
      });

      let stateKey = 'pending';
      if (isFailure) {
        stateKey = 'failure';
      } else if (isProcessing) {
        stateKey = 'processing';
      } else if (isCheckpoint) {
        stateKey = 'checkpoint';
      } else if (termMeta.status === 'VERIFIED') {
        stateKey = 'verified';
      } else {
        stateKey = 'pending';
      }

      const isEdgeBroken = Boolean(
        hasBackendFailureResult &&
          (isFailure ||
            (backendViol &&
              [
                'BROKEN_PREVIOUS_LINK',
                'CHAIN_HASH_MISMATCH',
                'DELETED_RECORD',
                'REORDERED_RECORD',
                'INSERTED_FAKE_FRAME',
                'INVALID_GENESIS_LINK',
                'SMART_CHAIN_FORGERY',
              ].includes(backendViol.violation_type)))
      );

      return {
        frame,
        stateKey,
        termStatus: termMeta.status,
        termTone: termMeta.tone,
        isGenesis,
        isCheckpoint,
        checkpoint: cpRes || cp || null,
        checkpointNumber: cp?.checkpoint_number || null,
        violation: backendViol,
        incident: incidentByFrame.get(fid) || null,
        isEdgeBroken,
      };
    });
  }, [
    visibleSlice,
    hasBackendFailureResult,
    backendViolations,
    checkpointByEndFrame,
    cpResultByNum,
    windowMode,
    backendStatus,
    verificationReport,
    streamState?.integrity_status,
    incidentByFrame,
  ]);

  // 3D helix coordinates
  const positions = useMemo(() => {
    const n = classifiedNodes.length;
    return classifiedNodes.map((_, idx) => {
      const x = (idx - (n - 1) / 2) * 1.95;
      const angle = idx * 0.52;
      const y = Math.sin(angle) * 3.4;
      const z = Math.cos(angle) * 3.4;
      return [x, y, z];
    });
  }, [classifiedNodes]);

  const selectedIndex = useMemo(() => {
    if (selectedFrameId == null) return null;
    const idx = classifiedNodes.findIndex((n) => Number(n.frame.frame_id) === Number(selectedFrameId));
    return idx === -1 ? null : idx;
  }, [classifiedNodes, selectedFrameId]);

  const firstBrokenIndex = useMemo(() => {
    if (firstBrokenFrameId == null) return null;
    const idx = classifiedNodes.findIndex((n) => Number(n.frame.frame_id) === Number(firstBrokenFrameId));
    return idx === -1 ? null : idx;
  }, [classifiedNodes, firstBrokenFrameId]);

  const selectedNode = selectedIndex !== null ? classifiedNodes[selectedIndex] : null;
  const prevNode = selectedIndex !== null && selectedIndex > 0 ? classifiedNodes[selectedIndex - 1] : null;
  const nextNode =
    selectedIndex !== null && selectedIndex < classifiedNodes.length - 1
      ? classifiedNodes[selectedIndex + 1]
      : null;

  const focusNodeAt = useCallback(
    (idx) => {
      if (idx < 0 || idx >= classifiedNodes.length) return;
      setSelectedFrameId(classifiedNodes[idx].frame.frame_id);
      if (positions[idx]) {
        setFocusTarget([...positions[idx]]);
      }
    },
    [classifiedNodes, positions]
  );

  const handleJumpToFrame = (e) => {
    e.preventDefault();
    const num = Number(jumpFrameInput.trim());
    if (!num || Number.isNaN(num)) return;
    const idx = classifiedNodes.findIndex((n) => Number(n.frame.frame_id) === num);
    if (idx !== -1) {
      focusNodeAt(idx);
    } else {
      setWindowMode('genesis');
      setSelectedFrameId(num);
    }
  };

  const focusFirstBrokenLink = () => {
    if (firstBrokenFrameId == null) return;
    setWindowMode('first_broken');
    const idx = classifiedNodes.findIndex((n) => Number(n.frame.frame_id) === Number(firstBrokenFrameId));
    if (idx !== -1) {
      focusNodeAt(idx);
    } else {
      setSelectedFrameId(firstBrokenFrameId);
    }
  };

  const handleRunVerify = async () => {
    if (!onVerifyChain) return;
    setVerifying(true);
    try {
      await onVerifyChain();
    } finally {
      setVerifying(false);
    }
  };

  const overallChainTerm = normalizeCryptoStatus({
    backendStatus,
    verificationReport,
    record: frames[0] || null,
    integrityStatus: streamState?.integrity_status,
  });

  const render2DFallback = () => (
    <div className="w-full h-full p-4 sm:p-5 overflow-y-auto space-y-4 fs-page-alt">
      <div
        className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs font-mono"
        style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
      >
        <span className="fs-text-muted">
          {webglSupported
            ? '2D Chain Fallback active — click any block to highlight adjacent FS1-LINK nodes and open Cryptographic Evidence Inspector.'
            : 'WebGL unavailable — 2D Fallback automatically enabled.'}
        </span>
        <span className="fs-text-subtle">
          Showing {classifiedNodes.length} of {mergedFrames.length} filtered node(s)
        </span>
      </div>

      {classifiedNodes.length === 0 ? (
        <EmptyState
          compact
          icon={Layers}
          title="No Matching Chain Nodes"
          description="Seal frames in Live Monitor, pair a mobile camera, or clear search/source filters."
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {classifiedNodes.map((node, idx) => {
            const pal = NODE_PALETTE[node.stateKey];
            const dotColor = isDark ? pal.darkColor : pal.lightColor;
            const isSelected = idx === selectedIndex;
            const isNeighbor =
              selectedIndex !== null && (idx === selectedIndex - 1 || idx === selectedIndex + 1);

            return (
              <button
                type="button"
                key={`2d-${node.frame.frame_id}-${idx}`}
                onClick={() => focusNodeAt(idx)}
                className="p-3.5 rounded-xl border text-left transition-colors space-y-1.5"
                style={{
                  backgroundColor: isSelected
                    ? 'var(--fs-accent-soft)'
                    : isNeighbor
                    ? 'var(--fs-info-bg)'
                    : node.stateKey === 'failure'
                    ? 'var(--fs-error-bg)'
                    : 'var(--fs-surface)',
                  borderColor: isSelected
                    ? 'var(--fs-cyan)'
                    : isNeighbor
                    ? 'var(--fs-blue)'
                    : node.stateKey === 'failure'
                    ? 'var(--fs-error-border)'
                    : 'var(--fs-border)',
                }}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-mono">
                  <span className="font-bold inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />
                    <span>#{node.frame.frame_id}</span>
                    {node.isGenesis && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[9px] font-bold"
                        style={{ backgroundColor: 'var(--fs-info-bg)', color: 'var(--fs-blue)' }}
                      >
                        GENESIS
                      </span>
                    )}
                  </span>
                  <StatusIndicator
                    label={node.checkpointNumber ? `CP #${node.checkpointNumber}` : node.termStatus}
                    tone={node.termTone}
                    size="xs"
                  />
                </div>
                <div className="text-[10px] font-mono fs-text-muted truncate">
                  Prev: {(node.frame.previous_hash || '').slice(0, 18)}...
                </div>
                <div className="text-[10px] font-mono truncate">
                  Chain: {(node.frame.chain_hash || '').slice(0, 18)}...
                </div>
                {node.isEdgeBroken && (
                  <div className="text-[10px] font-mono font-bold" style={{ color: 'var(--fs-red)' }}>
                    Broken Link · {node.violation?.violation_type || 'VERIFICATION FAILED'}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        eyebrow="CRYPTOGRAPHIC COMMAND CENTRE · FS1-LINK"
        icon={Box}
        title="Interactive 3D Cryptographic Hash Chain"
        description="Inspect live SHA-256 frame seals, FS1-LINK previous-chain links, signed Ed25519 checkpoint rings, and backend verification failures."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusIndicator
              label={frames.length === 0 ? 'PENDING' : overallChainTerm.status}
              tone={frames.length === 0 ? 'neutral' : overallChainTerm.tone}
              pulse={overallChainTerm.pulse}
            />
            {onVerifyChain && (
              <button
                type="button"
                onClick={handleRunVerify}
                disabled={verifying || mergedFrames.length === 0 || backendStatus === 'unavailable'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] disabled:opacity-45 transition hover:brightness-110 fs-touch-target"
                style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{verifying ? 'Verifying...' : 'Verify Chain'}</span>
              </button>
            )}
          </div>
        }
      />

      {/* Backend Failure Diagnostic Banner (strictly backend-confirmed) */}
      {hasBackendFailureResult && (
        <div className="fs-alert-danger p-4 flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
          <div className="space-y-1 min-w-0">
            <div className="font-bold flex flex-wrap items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                Chain Verification FAILED
                {firstBrokenFrameId != null ? ` · First Failed Link: Frame #${firstBrokenFrameId}` : ''}
              </span>
            </div>
            {firstFailureViolation && (
              <div className="text-[11px] opacity-95">
                <strong>Category:</strong> {classifyViolationCategory(firstFailureViolation.violation_type)} (
                {firstFailureViolation.violation_type}) — {firstFailureViolation.message}
              </div>
            )}
          </div>
          {firstBrokenFrameId != null && (
            <button
              type="button"
              onClick={focusFirstBrokenLink}
              className="px-3.5 py-2 rounded-xl text-white font-bold text-xs inline-flex items-center gap-1.5 shrink-0"
              style={{ backgroundColor: 'var(--fs-red)' }}
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span>Focus Broken Node #{firstBrokenFrameId}</span>
            </button>
          )}
        </div>
      )}

      {/* Main 3D / 2D Stage Panel */}
      <DashboardPanel
        title="3D / 2D FS1-LINK Topology"
        subtitle={
          mergedFrames.length > MAX_RENDERED_3D_NODES
            ? `Windowed view rendering ${classifiedNodes.length} of ${mergedFrames.length} filtered records`
            : `${classifiedNodes.length} cryptographic node(s) rendered`
        }
        icon={Layers}
        padding="none"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {checkpoints.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const fid = Number(e.target.value);
                  if (!fid) return;
                  const idx = classifiedNodes.findIndex((n) => Number(n.frame.frame_id) === fid);
                  if (idx !== -1) focusNodeAt(idx);
                  else setSelectedFrameId(fid);
                }}
                className="fs-input py-1.5 text-xs"
                aria-label="Jump to Signed Checkpoint"
              >
                <option value="">Jump to Checkpoint ({checkpoints.length})...</option>
                {checkpoints.map((cp) => (
                  <option key={cp.checkpoint_number} value={cp.end_frame_id}>
                    CP #{cp.checkpoint_number} · Frame #{cp.end_frame_id}
                  </option>
                ))}
              </select>
            )}

            {webglSupported && (
              <div
                className="flex items-center p-1 rounded-xl border"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                <button
                  type="button"
                  onClick={() => setViewMode('3d')}
                  className="px-3 py-1 text-xs font-mono rounded-lg transition-colors"
                  style={{
                    backgroundColor: viewMode === '3d' ? 'var(--fs-cyan)' : 'transparent',
                    color: viewMode === '3d' ? '#0B0D12' : 'var(--fs-text-muted)',
                    fontWeight: viewMode === '3d' ? 700 : 500,
                  }}
                >
                  3D View
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('2d')}
                  className="px-3 py-1 text-xs font-mono rounded-lg transition-colors"
                  style={{
                    backgroundColor: viewMode === '2d' ? 'var(--fs-cyan)' : 'transparent',
                    color: viewMode === '2d' ? '#0B0D12' : 'var(--fs-text-muted)',
                    fontWeight: viewMode === '2d' ? 700 : 500,
                  }}
                >
                  2D Fallback
                </button>
              </div>
            )}
          </div>
        }
      >
        {/* Chain Traversal, Source Filter & Search Toolbar */}
        <div
          className="px-4 py-3 border-b fs-divider grid grid-cols-1 md:grid-cols-12 gap-2.5 font-mono text-xs"
          style={{ backgroundColor: 'var(--fs-surface-2)' }}
        >
          <div className="relative md:col-span-4">
            <Search className="w-3.5 h-3.5 fs-text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              placeholder="Search hash or sequence..."
              aria-label="Search chain nodes by hash or frame"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 fs-input"
            />
          </div>

          <div className="md:col-span-3">
            <select
              aria-label="Filter 3D chain by source"
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              className="w-full fs-input"
            >
              <option value="ALL">All Sources ({availableSources.length})</option>
              {availableSources.map((src) => (
                <option key={src.id} value={src.id}>
                  {src.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter 3D chain by verification status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full fs-input"
            >
              <option value="ALL">All States</option>
              <option value="VERIFIED">VERIFIED</option>
              <option value="FAILED">FAILED</option>
              <option value="PENDING">PENDING</option>
              <option value="CHECKPOINT">CHECKPOINTED</option>
            </select>
          </div>

          <form onSubmit={handleJumpToFrame} className="md:col-span-3 flex gap-1.5">
            <input
              type="number"
              min="1"
              placeholder="Jump Frame #"
              aria-label="Jump to Frame ID"
              value={jumpFrameInput}
              onChange={(e) => setJumpFrameInput(e.target.value)}
              className="w-full fs-input"
            />
            <button
              type="submit"
              className="px-3 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] font-semibold shrink-0"
            >
              Go
            </button>
          </form>
        </div>

        {/* Canvas or 2D Viewport */}
        <div className="relative w-full h-[500px] overflow-hidden select-none">
          {viewMode === '3d' && webglSupported ? (
            <WebGLErrorBoundary
              onFallback={() => {
                setWebglSupported(false);
                setViewMode('2d');
              }}
              fallback={render2DFallback()}
            >
              {classifiedNodes.length === 0 ? (
                <div className="w-full h-full fs-page-alt flex items-center justify-center p-6">
                  <EmptyState
                    icon={Layers}
                    title={
                      frames.length === 0 ? 'Waiting for Chain Records' : 'No Nodes Match Current Filters'
                    }
                    description={
                      frames.length === 0
                        ? 'Start Live Monitor, pair a mobile device, or create an upload baseline to build the FS1-LINK chain.'
                        : 'Clear the hash search, source selector, or status filter to inspect recorded chain nodes.'
                    }
                  />
                </div>
              ) : (
                <Canvas
                  dpr={[1, 1.5]}
                  camera={{ position: [0, 8, 32], fov: 45 }}
                  gl={{ antialias: true, powerPreference: 'high-performance' }}
                  onPointerMissed={() => setSelectedFrameId(null)}
                >
                  <ChainScene
                    nodes={classifiedNodes}
                    positions={positions}
                    selectedIndex={selectedIndex}
                    hoveredIndex={hoveredIndex}
                    firstBrokenIndex={firstBrokenIndex}
                    isDark={isDark}
                    onHoverNode={setHoveredIndex}
                    onSelectNode={focusNodeAt}
                    onOpenFrameDetails={onSelectFrame}
                    controlsRef={controlsRef}
                    focusTarget={focusTarget}
                    resetTrigger={resetTrigger}
                    zoomCommand={zoomCommand}
                  />
                </Canvas>
              )}
            </WebGLErrorBoundary>
          ) : (
            render2DFallback()
          )}

          {/* Legend Overlay */}
          <div className="absolute bottom-3 left-3 p-3 rounded-xl fs-glass text-[10px] font-mono space-y-1 pointer-events-none">
            {Object.entries(NODE_PALETTE).map(([key, pal]) => (
              <div key={key} className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: isDark ? pal.darkColor : pal.lightColor }}
                />
                <span>{pal.label}</span>
              </div>
            ))}
          </div>

          {/* 3D Camera Controls */}
          {viewMode === '3d' && webglSupported && classifiedNodes.length > 0 && (
            <div className="absolute top-3 right-3 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => focusNodeAt(0)}
                className="px-2.5 py-1.5 rounded-xl fs-glass text-[11px] font-mono font-semibold hover:opacity-90"
                title="Focus first node in window"
              >
                Start
              </button>
              <button
                type="button"
                onClick={() => focusNodeAt(classifiedNodes.length - 1)}
                className="px-2.5 py-1.5 rounded-xl fs-glass text-[11px] font-mono font-semibold hover:opacity-90"
                title="Focus chain head"
              >
                Head
              </button>
              <button
                type="button"
                onClick={() => setZoomCommand({ delta: 1, ts: Date.now() })}
                className="p-2 rounded-xl fs-glass hover:opacity-90"
                title="Zoom In"
                aria-label="Zoom In"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoomCommand({ delta: -1, ts: Date.now() })}
                className="p-2 rounded-xl fs-glass hover:opacity-90"
                title="Zoom Out"
                aria-label="Zoom Out"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setResetTrigger((n) => n + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl fs-glass text-[11px] font-mono hover:opacity-90"
                title="Reset Orbit & Pan Camera"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            </div>
          )}
        </div>

        {/* Traversal Footer Strip */}
        {selectedNode && (
          <div
            className="px-4 py-3 border-t fs-divider flex flex-wrap items-center justify-between gap-3 font-mono text-xs"
            style={{ backgroundColor: 'var(--fs-surface-2)' }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!prevNode}
                onClick={() => focusNodeAt(selectedIndex - 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg fs-card disabled:opacity-40"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{prevNode ? `Prev #${prevNode.frame.frame_id}` : 'Genesis'}</span>
              </button>
              <span className="font-bold px-2">Selected: Frame #{selectedNode.frame.frame_id}</span>
              <button
                type="button"
                disabled={!nextNode}
                onClick={() => focusNodeAt(selectedIndex + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg fs-card disabled:opacity-40"
              >
                <span>{nextNode ? `Next #${nextNode.frame.frame_id}` : 'Chain Head'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {selectedNode.checkpointNumber && (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold" style={{ color: 'var(--fs-blue)' }}>
                <KeyRound className="w-3.5 h-3.5" />
                <span>Ed25519 Checkpoint #{selectedNode.checkpointNumber}</span>
              </span>
            )}
          </div>
        )}
      </DashboardPanel>

      {/* Shared Cryptographic Evidence Inspector for Selected 3D/2D Node */}
      {selectedNode && (
        <CryptographicEvidenceInspector
          mode="record"
          record={selectedNode.frame}
          checkpoint={selectedNode.checkpoint}
          incident={selectedNode.incident}
          violation={selectedNode.violation}
          verificationReport={verificationReport}
          backendStatus={backendStatus}
          onInspectFrame={onSelectFrame ? () => onSelectFrame(selectedNode.frame) : null}
          onClose={() => setSelectedFrameId(null)}
        />
      )}
    </div>
  );
}
