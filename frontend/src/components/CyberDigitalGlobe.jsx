import React, { Component, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Line } from '@react-three/drei/core/Line.js';
import * as THREE from 'three';

function useResolvedDarkTheme() {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : true
  );

  useEffect(() => {
    const update = () =>
      setIsDark(document.documentElement.classList.contains('dark'));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e) => setReduced(e.matches);
    setReduced(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  return reduced;
}

function checkWebGLAvailable() {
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

class GlobeErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

// Node coordinates paired with cryptographic role for distinct semantic highlighting
const NODE_SPECS = [
  { pos: [0.62, 0.35, 0.7], role: 'ingest' },
  { pos: [-0.74, 0.25, 0.62], role: 'verified' },
  { pos: [0.18, -0.68, 0.71], role: 'checkpoint' },
  { pos: [-0.36, -0.45, -0.82], role: 'ingest' },
  { pos: [0.52, -0.18, -0.83], role: 'verified' },
  { pos: [-0.12, 0.78, -0.61], role: 'checkpoint' },
  { pos: [0.82, -0.32, -0.47], role: 'verified' },
  { pos: [-0.86, -0.12, 0.49], role: 'audit' },
];

const LINK_PAIRS = [
  [0, 1],
  [0, 2],
  [1, 3],
  [2, 4],
  [3, 5],
  [4, 6],
  [5, 0],
  [7, 1],
  [6, 0],
];

function StaticGlobeFallback({ isDark, integrityStatus, reason }) {
  const compromised = integrityStatus === 'COMPROMISED';
  const blue = isDark ? '#55A6FF' : '#2879D8';
  const cyan = isDark ? '#39D8E8' : '#087F91';
  const green = isDark ? '#43D69B' : '#16875C';
  const amber = isDark ? '#FFB454' : '#A96512';
  const red = isDark ? '#FF5364' : '#D9364A';
  const primary = compromised ? red : cyan;
  const ringStroke = isDark ? 'rgba(85, 166, 255, 0.24)' : 'rgba(40, 121, 216, 0.22)';

  return (
    <div
      className="relative w-full h-full flex items-center justify-center select-none"
      aria-label="FrameSeal security topology visualization"
    >
      <svg viewBox="0 0 420 420" className="w-full h-full max-w-[440px]">
        <defs>
          <radialGradient id="fsGlobeCore" cx="50%" cy="45%" r="50%">
            <stop offset="0%" stopColor={primary} stopOpacity={isDark ? '0.24' : '0.14'} />
            <stop offset="65%" stopColor={blue} stopOpacity={isDark ? '0.09' : '0.05'} />
            <stop offset="100%" stopColor={primary} stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="210" cy="210" r="174" fill="url(#fsGlobeCore)" />
        <circle cx="210" cy="210" r="168" fill="none" stroke={ringStroke} strokeWidth="1.2" strokeDasharray="5 6" />
        <ellipse cx="210" cy="210" rx="166" ry="58" transform="rotate(-18 210 210)" fill="none" stroke={ringStroke} strokeWidth="1.2" />
        <ellipse cx="210" cy="210" rx="166" ry="58" transform="rotate(32 210 210)" fill="none" stroke={ringStroke} strokeWidth="1.2" />
        <circle cx="210" cy="210" r="118" fill="none" stroke={primary} strokeOpacity="0.45" strokeWidth="1.5" />
        <ellipse cx="210" cy="210" rx="56" ry="118" fill="none" stroke={blue} strokeOpacity="0.24" strokeWidth="1" />
        <ellipse cx="210" cy="210" rx="95" ry="118" fill="none" stroke={primary} strokeOpacity="0.18" strokeWidth="1" />
        <line x1="92" y1="210" x2="328" y2="210" stroke={primary} strokeOpacity="0.2" strokeWidth="1" />
        <line x1="210" y1="92" x2="210" y2="328" stroke={primary} strokeOpacity="0.2" strokeWidth="1" />

        <path d="M136 150 Q210 102 288 156" fill="none" stroke={green} strokeWidth="1.8" strokeOpacity="0.72" />
        <path d="M128 242 Q210 296 286 244" fill="none" stroke={blue} strokeWidth="1.8" strokeOpacity="0.78" />
        <path d="M150 144 Q190 218 265 268" fill="none" stroke={amber} strokeWidth="1.5" strokeOpacity="0.65" />

        {[
          { x: 136, y: 150, c: primary },
          { x: 288, y: 156, c: green },
          { x: 128, y: 242, c: blue },
          { x: 286, y: 244, c: green },
          { x: 210, y: 112, c: amber },
          { x: 210, y: 306, c: blue },
        ].map((n, i) => (
          <g key={i}>
            <circle cx={n.x} cy={n.y} r="7.5" fill={n.c} fillOpacity="0.2" />
            <circle cx={n.x} cy={n.y} r="3.6" fill={n.c} />
          </g>
        ))}
      </svg>
      {reason && <span className="sr-only">{reason}</span>}
    </div>
  );
}

function SecurityGlobeScene({ isDark, integrityStatus, activeSourcesCount = 0 }) {
  const rootRef = useRef(null);
  const ringARef = useRef(null);
  const ringBRef = useRef(null);
  const dustRef = useRef(null);
  const packetsRef = useRef([]);
  const nodeHalosRef = useRef([]);
  const satellitesRef = useRef([]);

  const palette = useMemo(() => {
    const compromised = integrityStatus === 'COMPROMISED';
    return {
      blue: isDark ? '#55A6FF' : '#2879D8',
      cyan: isDark ? '#39D8E8' : '#087F91',
      green: isDark ? '#43D69B' : '#16875C',
      amber: isDark ? '#FFB454' : '#A96512',
      red: isDark ? '#FF5364' : '#D9364A',
      wireframe: compromised
        ? isDark ? '#FF5364' : '#D9364A'
        : isDark ? '#55A6FF' : '#2879D8',
      coreEmissive: compromised
        ? isDark ? '#7F1D2C' : '#9F1D32'
        : isDark ? '#12294A' : '#1E5FA6',
      arcPrimary: compromised
        ? isDark ? '#FF7585' : '#D9364A'
        : isDark ? '#39D8E8' : '#087F91',
      particleColor: isDark ? '#7FC4FF' : '#2879D8',
    };
  }, [isDark, integrityStatus]);

  const radius = 1.48;

  const anchorNodes = useMemo(
    () =>
      NODE_SPECS.map((spec) => ({
        vec: new THREE.Vector3(...spec.pos).normalize().multiplyScalar(radius),
        role: spec.role,
      })),
    []
  );

  const { arcData, arcCurves } = useMemo(() => {
    const items = [];
    const curves = [];
    LINK_PAIRS.forEach(([aIdx, bIdx], idx) => {
      const a = anchorNodes[aIdx].vec;
      const b = anchorNodes[bIdx].vec;
      const mid = a
        .clone()
        .add(b)
        .multiplyScalar(0.5)
        .normalize()
        .multiplyScalar(radius + 0.34);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      curves.push(curve);
      items.push({
        id: idx,
        points: curve.getPoints(26).map((p) => [p.x, p.y, p.z]),
        isCheckpointArc: idx % 3 === 0,
      });
    });
    return { arcData: items, arcCurves: curves };
  }, [anchorNodes]);

  const particlePositions = useMemo(() => {
    const count = 140;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      const theta = ((i * 137.5) % 360) * (Math.PI / 180);
      const phi = Math.acos(1 - (2 * (i + 0.5)) / count);
      const r = 1.98 + ((i * 29) % 100) / 120;
      arr[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      arr[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      arr[i * 3 + 2] = r * Math.cos(phi);
    }
    return arr;
  }, []);

  useFrame((state, delta) => {
    const t = state.clock.getElapsedTime();
    if (rootRef.current) {
      rootRef.current.rotation.y += delta * 0.16;
      rootRef.current.rotation.x = THREE.MathUtils.lerp(
        rootRef.current.rotation.x,
        0.16 + state.pointer.y * 0.12,
        0.04
      );
      rootRef.current.rotation.z = THREE.MathUtils.lerp(
        rootRef.current.rotation.z,
        -state.pointer.x * 0.09,
        0.04
      );
    }
    if (ringARef.current) ringARef.current.rotation.z += delta * 0.22;
    if (ringBRef.current) ringBRef.current.rotation.z -= delta * 0.15;
    if (dustRef.current) dustRef.current.rotation.y -= delta * 0.045;

    // Traveling cryptographic packet spheres along network arcs
    arcCurves.forEach((curve, idx) => {
      const mesh = packetsRef.current[idx];
      if (!mesh) return;
      const u = (t * (0.24 + (idx % 3) * 0.06) + idx * 0.19) % 1;
      mesh.position.copy(curve.getPoint(u));
    });

    // Subtle breathing scale pulse on node halos (no allocations or React setState)
    nodeHalosRef.current.forEach((halo, idx) => {
      if (!halo) return;
      const pulse = 1 + 0.18 * Math.sin(t * 2.1 + idx * 0.9);
      halo.scale.setScalar(pulse);
    });

    // Three lightweight orbital verifier satellites
    satellitesRef.current.forEach((sat, idx) => {
      if (!sat) return;
      const angle = t * (0.35 + idx * 0.12) + idx * 2.1;
      const orbitR = 1.94 + idx * 0.12;
      sat.position.set(
        Math.cos(angle) * orbitR,
        Math.sin(angle * 0.7) * 0.55,
        Math.sin(angle) * orbitR
      );
    });
  });

  const getRoleColor = (role, idx) => {
    if (integrityStatus === 'COMPROMISED' && idx === 0) return palette.red;
    if (role === 'verified') return palette.green;
    if (role === 'checkpoint') return palette.blue;
    if (role === 'audit') return palette.amber;
    return palette.cyan;
  };

  return (
    <>
      <ambientLight intensity={isDark ? 0.55 : 0.85} />
      <pointLight position={[4, 4, 4]} intensity={isDark ? 1.35 : 1.1} color={palette.cyan} />
      <pointLight position={[-4, -3, -2]} intensity={0.85} color={palette.blue} />

      {/* Outer atmospheric telemetry dust cloud */}
      <points ref={dustRef}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            count={particlePositions.length / 3}
            array={particlePositions}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial
          color={palette.particleColor}
          size={0.03}
          transparent
          opacity={isDark ? 0.62 : 0.48}
          sizeAttenuation
        />
      </points>

      {/* Main rotating globe assembly */}
      <group ref={rootRef}>
        {/* Geodesic wireframe hull */}
        <mesh>
          <icosahedronGeometry args={[radius, 3]} />
          <meshBasicMaterial
            color={palette.wireframe}
            wireframe
            transparent
            opacity={isDark ? 0.24 : 0.22}
          />
        </mesh>

        {/* Inner obsidian / slate cryptographic core */}
        <mesh>
          <sphereGeometry args={[radius * 0.73, 24, 24]} />
          <meshStandardMaterial
            color={palette.coreEmissive}
            emissive={palette.coreEmissive}
            emissiveIntensity={isDark ? 0.48 : 0.22}
            transparent
            opacity={isDark ? 0.34 : 0.18}
            roughness={0.38}
            metalness={0.22}
          />
        </mesh>

        {/* Surface integrity nodes grouped by functional role */}
        {anchorNodes.map((node, idx) => {
          const color = getRoleColor(node.role, idx);
          const highlighted = idx < Math.max(2, activeSourcesCount);
          return (
            <group key={idx} position={[node.vec.x, node.vec.y, node.vec.z]}>
              <mesh>
                <sphereGeometry args={[highlighted ? 0.055 : 0.044, 14, 14]} />
                <meshBasicMaterial color={color} />
              </mesh>
              <mesh
                ref={(el) => {
                  nodeHalosRef.current[idx] = el;
                }}
              >
                <sphereGeometry args={[highlighted ? 0.105 : 0.08, 12, 12]} />
                <meshBasicMaterial color={color} transparent opacity={0.22} />
              </mesh>
            </group>
          );
        })}

        {/* Curved data arcs + traveling frame packets */}
        {arcData.map((arc, idx) => (
          <React.Fragment key={arc.id}>
            <Line
              points={arc.points}
              color={arc.isCheckpointArc ? palette.blue : palette.arcPrimary}
              lineWidth={1.3}
              transparent
              opacity={isDark ? 0.5 : 0.44}
            />
            <mesh
              ref={(el) => {
                packetsRef.current[idx] = el;
              }}
            >
              <sphereGeometry args={[0.034, 10, 10]} />
              <meshBasicMaterial
                color={arc.isCheckpointArc ? palette.blue : palette.green}
              />
            </mesh>
          </React.Fragment>
        ))}

        {/* Two tilted orbital rings */}
        <mesh ref={ringARef} rotation={[Math.PI / 2.7, 0.35, 0]}>
          <torusGeometry args={[1.94, 0.01, 10, 96]} />
          <meshBasicMaterial color={palette.blue} transparent opacity={isDark ? 0.38 : 0.32} />
        </mesh>
        <mesh ref={ringBRef} rotation={[-Math.PI / 3.1, -0.5, 0]}>
          <torusGeometry args={[2.14, 0.0085, 10, 96]} />
          <meshBasicMaterial color={palette.cyan} transparent opacity={isDark ? 0.3 : 0.25} />
        </mesh>

        {/* Orbiting verifier beacon nodes */}
        {[palette.cyan, palette.green, palette.amber].map((satColor, idx) => (
          <mesh
            key={idx}
            ref={(el) => {
              satellitesRef.current[idx] = el;
            }}
          >
            <sphereGeometry args={[0.042, 10, 10]} />
            <meshBasicMaterial color={satColor} />
          </mesh>
        ))}
      </group>
    </>
  );
}

export function CyberDigitalGlobe({
  className = '',
  integrityStatus = 'EMPTY',
  activeSourcesCount = 0,
}) {
  const isDark = useResolvedDarkTheme();
  const reducedMotion = usePrefersReducedMotion();
  const [webglSupported, setWebglSupported] = useState(true);

  useEffect(() => {
    setWebglSupported(checkWebGLAvailable());
  }, []);

  const staticFallback = (
    <StaticGlobeFallback
      isDark={isDark}
      integrityStatus={integrityStatus}
      reason={reducedMotion ? 'Reduced motion enabled' : '2D SVG visualization fallback'}
    />
  );

  if (reducedMotion || !webglSupported) {
    return (
      <div className={`relative w-full h-full flex items-center justify-center ${className}`}>
        {staticFallback}
      </div>
    );
  }

  return (
    <div
      className={`relative w-full h-full flex items-center justify-center pointer-events-auto ${className}`}
      aria-label="Interactive 3D FrameSeal security topology visualization"
    >
      <GlobeErrorBoundary fallback={staticFallback}>
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [0, 0.2, 5.2], fov: 44, near: 0.1, far: 40 }}
          gl={{ antialias: true, alpha: true, powerPreference: 'default' }}
          style={{ width: '100%', height: '100%' }}
        >
          <SecurityGlobeScene
            isDark={isDark}
            integrityStatus={integrityStatus}
            activeSourcesCount={activeSourcesCount}
          />
        </Canvas>
      </GlobeErrorBoundary>
    </div>
  );
}

export default CyberDigitalGlobe;
