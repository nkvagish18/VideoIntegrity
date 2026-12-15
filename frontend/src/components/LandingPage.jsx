import React, { Suspense, lazy, useLayoutEffect, useRef, useState } from 'react';
import { MotionConfig, motion, useReducedMotion } from 'framer-motion';
import gsap from 'gsap';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Box,
  CheckCircle2,
  Cpu,
  Film,
  Fingerprint,
  FlaskConical,
  Key,
  Link2,
  Lock,
  PlusSquare,
  QrCode,
  Radio,
  ServerCrash,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Skull,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { ThemeToggle } from './ThemeToggle';
import {
  CommandSurface,
  FS_TRANSITIONS,
  fsScaleReveal,
  fsSlideUp,
  fsStaggerContainer,
  fsStaggerItem,
} from './ui/CommandSurface';
import { MaskedText } from './ui/MaskedText';

const CyberDigitalGlobe = lazy(() => import('./CyberDigitalGlobe'));

const HOW_IT_WORKS_STAGES = [
  {
    step: '01',
    shortLabel: 'Capture',
    title: 'Capture',
    subtitle: 'WebRTC phones, live webcams & uploaded video',
    detail:
      'Frames enter through FrameSeal’s trusted ingest boundary with per-source sequence numbers and exact UTC capture timestamps.',
    input: 'Raw video stream or upload container',
    output: 'Normalized frame bytes & source sequence',
    accentVar: '--fs-cyan',
    icon: Smartphone,
  },
  {
    step: '02',
    shortLabel: 'SHA-256',
    title: 'SHA-256 Frame Hashing',
    subtitle: 'Backend-computed byte & perceptual digest',
    detail:
      'The backend hashes original stored frame bytes directly—rejecting client-supplied proofs—paired with a 64-bit dHash for spatial diffing.',
    input: 'Original encoded JPEG frame bytes',
    output: '256-bit SHA-256 + 64-bit dHash',
    accentVar: '--fs-blue',
    icon: Fingerprint,
  },
  {
    step: '03',
    shortLabel: 'FS1-LINK',
    title: 'FS1-LINK Hash Chaining',
    subtitle: 'Cryptographic linkage across sequential frames',
    detail:
      'Each record hashes its previous chain head with current frame metadata (`FS1-LINK`) so deletions, insertions, swaps, or replays shatter continuity.',
    input: 'Previous chain hash + current frame digest',
    output: 'Deterministic FS1-LINK block digest',
    accentVar: '--fs-cyan',
    icon: Link2,
  },
  {
    step: '04',
    shortLabel: 'Ed25519',
    title: 'Ed25519 Signed Checkpoints',
    subtitle: 'Asymmetric history anchor every 15 frames',
    detail:
      'Every 15 sealed frames, the producer private key signs the running checkpoint root and frame bounds to expose retroactive history rewrites.',
    input: '15-frame window root & sequence bounds',
    output: 'Signed Ed25519 checkpoint record',
    accentVar: '--fs-blue',
    icon: Key,
  },
  {
    step: '05',
    shortLabel: 'Verify',
    title: 'Integrity Verification',
    subtitle: 'End-to-end audit, 3D chain & forensic replay',
    detail:
      'Inspect every frame in 3D or timeline replay, run full cryptographic audits, and isolate exact tampered frames without altering original vault data.',
    input: 'Vault records + public key + frame bytes',
    output: 'Verified integrity report & evidence trace',
    accentVar: '--fs-green',
    icon: ShieldCheck,
  },
];

const SEVEN_ATTACKS = [
  {
    id: 'pixel_manipulation',
    code: 'ATK-01',
    name: 'Pixel Manipulation',
    invariant: 'SHA-256 Byte Digest + dHash',
    vector: 'Modifies pixels in an isolated frame copy while leaving stored chain metadata untouched.',
    detection: 'Backend byte recomputation detects hash mismatch and pinpoints the edited frame.',
    severity: 'CRITICAL',
    icon: Skull,
  },
  {
    id: 'delete_frames',
    code: 'ATK-02',
    name: 'Frame Deletion',
    invariant: 'Sequence Contiguity & FS1-LINK',
    vector: 'Removes sealed frames from the sequence to conceal elapsed activity.',
    detection: 'Successor previous-hash and monotonic ID checks catch the exact omission gap.',
    severity: 'CRITICAL',
    icon: Trash2,
  },
  {
    id: 'insert_fake_frame',
    code: 'ATK-03',
    name: 'Frame Insertion',
    invariant: 'Producer Trust & Link Validity',
    vector: 'Injects an unauthorized synthetic frame into an existing chain copy.',
    detection: 'Verification rejects injected bytes and mismatched predecessor link digests.',
    severity: 'CRITICAL',
    icon: PlusSquare,
  },
  {
    id: 'swap_frames',
    code: 'ATK-04',
    name: 'Frame Reordering',
    invariant: 'Ordered Chain Head Binding',
    vector: 'Swaps timeline order between captured frames to distort sequence of events.',
    detection: 'Ordered FS1-LINK recomputation fails immediately at the out-of-order position.',
    severity: 'HIGH',
    icon: Activity,
  },
  {
    id: 'replay_old_footage',
    code: 'ATK-05',
    name: 'Earlier Frame Replay',
    invariant: 'Session & Predecessor Context',
    vector: 'Replays authentic historical footage from an earlier session into the stream.',
    detection: 'Session ID binding and link depth check flag replayed footage immediately.',
    severity: 'HIGH',
    icon: Film,
  },
  {
    id: 'chain_alteration',
    code: 'ATK-06',
    name: 'Chain Hash Forgery',
    invariant: 'Deterministic FS1-LINK Recalc',
    vector: 'Rewrites stored chain digest metadata without possessing matching valid successors.',
    detection: 'Re-deriving deterministic FS1-LINK exposes metadata alteration downstream.',
    severity: 'CRITICAL',
    icon: Link2,
  },
  {
    id: 'checkpoint_alteration',
    code: 'ATK-07',
    name: 'Signed Checkpoint Alteration',
    invariant: 'Ed25519 Public-Key Signature',
    vector: 'Modifies signed checkpoint frame range, timestamp, or anchored chain head.',
    detection: 'Ed25519 signature verification against the producer public key fails at the boundary.',
    severity: 'CRITICAL',
    icon: Key,
  },
];

const COMMAND_MODULES = [
  { id: 'overview', label: 'Overview', icon: Activity, tag: 'Telemetry' },
  { id: 'multidevice', label: 'Device Manager', icon: QrCode, tag: 'QR + WebRTC' },
  { id: 'live', label: 'Live Surveillance', icon: Radio, tag: 'Real-Time' },
  { id: 'upload', label: 'Video Verification', icon: Upload, tag: 'Baselines' },
  { id: 'attack-lab', label: 'Attack Simulation Lab', icon: FlaskConical, tag: '7 Attacks' },
  { id: 'replay', label: 'Forensic Replay', icon: Film, tag: 'Timeline' },
  { id: 'chain', label: '3D Hash Chain', icon: Box, tag: 'R3F Graph' },
  { id: 'checkpoints', label: 'Signed Checkpoints', icon: Key, tag: 'Ed25519' },
];

function GlobeLoadingFallback({ isCompromised }) {
  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-3">
      <div
        className="w-32 h-32 sm:w-40 sm:h-40 rounded-full border-2 border-dashed animate-spin"
        style={{
          borderColor: isCompromised ? 'var(--fs-red)' : 'var(--fs-cyan)',
          animationDuration: '9s',
        }}
      />
      <span className="text-[11px] font-mono fs-text-muted">
        Initializing 3D Security Topology...
      </span>
    </div>
  );
}

function getHeroVaultStatus({ streamState, wsState, publicKeyInfo }) {
  const framesCount = streamState?.frames_captured || 0;
  const rawIntegrity = streamState?.integrity_status || 'EMPTY';
  const hasHydratedData = Boolean(
    publicKeyInfo ||
      framesCount > 0 ||
      wsState === 'CONNECTED' ||
      (streamState?.status && streamState.status !== 'IDLE')
  );

  if (!hasHydratedData) {
    if (wsState === 'CONNECTING') {
      return {
        label: 'CONNECTING...',
        color: 'var(--fs-blue)',
        glow: 'blue',
        tone: 'blue',
        sub: 'Syncing backend telemetry',
        available: false,
      };
    }
    return {
      label: 'UNAVAILABLE',
      color: 'var(--fs-amber)',
      glow: 'amber',
      tone: 'amber',
      sub: 'Backend unreachable',
      available: false,
    };
  }

  if (rawIntegrity === 'COMPROMISED') {
    return {
      label: 'COMPROMISED',
      color: 'var(--fs-red)',
      glow: 'red',
      tone: 'red',
      sub: 'Confirmed integrity violation',
      available: true,
    };
  }

  if (rawIntegrity === 'INTACT' && framesCount > 0) {
    return {
      label: 'INTEGRITY VERIFIED',
      color: 'var(--fs-green)',
      glow: 'green',
      tone: 'green',
      sub: 'Hash chain & signatures intact',
      available: true,
    };
  }

  return {
    label: 'AWAITING CAPTURE',
    color: 'var(--fs-cyan)',
    glow: 'cyan',
    tone: 'cyan',
    sub: 'Ready to seal live or uploaded frames',
    available: true,
  };
}

export function LandingPage({
  onLaunchDashboard,
  streamState,
  latestFrame,
  wsState,
  publicKeyInfo,
  sources = [],
  devices = [],
}) {
  const [activeStage, setActiveStage] = useState(0);
  const [selectedAttackIdx, setSelectedAttackIdx] = useState(0);
  const heroRef = useRef(null);
  const prefersReducedMotion = useReducedMotion();

  const vaultStatus = getHeroVaultStatus({ streamState, wsState, publicKeyInfo });
  const isCompromised = vaultStatus.label === 'COMPROMISED';
  const activeStep = HOW_IT_WORKS_STAGES[activeStage];
  const selectedAttack = SEVEN_ATTACKS[selectedAttackIdx];

  const connectedSources = Array.isArray(sources)
    ? sources.filter((s) => s.status === 'streaming' || s.status === 'connected' || s.status === 'RUNNING')
    : [];
  const pairedDevices = Array.isArray(devices)
    ? devices.filter((d) => d.status && !['idle', 'disconnected', 'expired'].includes(d.status))
    : [];

  useLayoutEffect(() => {
    const el = heroRef.current;
    if (!el) return undefined;
    const mm = gsap.matchMedia();
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const ctx = gsap.context(() => {
        gsap.from('[data-hero-enter]', {
          y: 20,
          opacity: 0,
          duration: 0.62,
          stagger: 0.08,
          delay: 0.16,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        });
        gsap.from('[data-hero-visual]', {
          scale: 0.95,
          opacity: 0,
          duration: 0.78,
          delay: 0.1,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        });
      }, el);
      return () => ctx.revert();
    });
    return () => mm.revert();
  }, []);

  const viewportConfig = { once: true, amount: 0.12 };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen fs-page relative overflow-x-clip">
        {/* TOP COMMAND HEADER */}
        <header className="sticky top-0 z-40 fs-glass border-b fs-divider">
          <div className="max-w-[1360px] mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center border shrink-0"
                style={{
                  backgroundColor: 'var(--fs-accent-soft)',
                  borderColor: 'var(--fs-glass-border)',
                }}
              >
                <Shield className="w-5 h-5" style={{ color: 'var(--fs-cyan)' }} />
              </div>
              <div className="min-w-0">
                <div className="font-display font-bold text-sm sm:text-base tracking-wider leading-none flex items-center gap-1.5">
                  <span>
                    FRAME<span style={{ color: 'var(--fs-cyan)' }}>SEAL</span>
                  </span>
                  <span
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded border"
                    style={{
                      backgroundColor: 'var(--fs-accent-soft)',
                      borderColor: 'var(--fs-glass-border)',
                      color: 'var(--fs-cyan)',
                    }}
                  >
                    2.0
                  </span>
                </div>
                <div className="text-[10px] font-mono fs-text-muted tracking-wide mt-0.5 truncate hidden sm:block">
                  Cryptographic Video Integrity • Team MINUSZERO
                </div>
              </div>
            </div>

            <nav className="hidden lg:flex items-center gap-5 text-xs font-mono fs-text-muted">
              <a href="#why-frameseal" className="hover:text-[var(--fs-cyan)] transition-colors">
                Why FrameSeal
              </a>
              <a href="#how-it-works" className="hover:text-[var(--fs-cyan)] transition-colors">
                How It Works
              </a>
              <a href="#live-surveillance" className="hover:text-[var(--fs-cyan)] transition-colors">
                Live Preview
              </a>
              <a href="#attack-preview" className="hover:text-[var(--fs-cyan)] transition-colors">
                Attack Lab
              </a>
              <a href="#crypto-security" className="hover:text-[var(--fs-cyan)] transition-colors">
                Cryptography
              </a>
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              <ThemeToggle compact />
              <button
                type="button"
                onClick={() => onLaunchDashboard('overview')}
                className="px-3 sm:px-4 py-2 rounded-xl font-mono font-bold text-[11px] sm:text-xs inline-flex items-center gap-1.5 sm:gap-2 transition-all hover:brightness-110 active:scale-[0.98] fs-touch-target"
                style={{
                  backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                  color: '#0B0D12',
                  boxShadow: 'var(--fs-glow-cyan)',
                }}
              >
                <span className="sm:hidden">Dashboard</span>
                <span className="hidden sm:inline">Launch Dashboard</span>
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
          </div>
        </header>

        {/* FULL-VIEWPORT CINEMATIC HERO */}
        <section
          ref={heroRef}
          className="relative min-h-[calc(100vh-4rem)] flex items-center overflow-hidden border-b fs-divider"
        >
          {/* Layered Atmospheric Lighting, Grid & Forensic Optical Reticle */}
          <div className="absolute inset-0 fs-grid-bg opacity-70 pointer-events-none" aria-hidden="true" />
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'var(--fs-hero-vignette)' }}
            aria-hidden="true"
          />
          <div
            className="absolute -top-32 -left-24 w-[480px] h-[480px] rounded-full blur-3xl pointer-events-none"
            style={{ background: 'var(--fs-hero-glow-1)' }}
            aria-hidden="true"
          />
          <div
            className="absolute -bottom-32 right-0 w-[520px] h-[520px] rounded-full blur-3xl pointer-events-none"
            style={{ background: 'var(--fs-hero-glow-2)' }}
            aria-hidden="true"
          />

          {/* Subtle Forensic Optical Reticle Overlay */}
          <svg
            className="absolute inset-0 w-full h-full pointer-events-none opacity-25"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <line x1="6%" y1="12%" x2="9%" y2="12%" stroke="var(--fs-blue)" strokeWidth="1" />
            <line x1="6%" y1="12%" x2="6%" y2="17%" stroke="var(--fs-blue)" strokeWidth="1" />
            <line x1="94%" y1="88%" x2="91%" y2="88%" stroke="var(--fs-cyan)" strokeWidth="1" />
            <line x1="94%" y1="88%" x2="94%" y2="83%" stroke="var(--fs-cyan)" strokeWidth="1" />
          </svg>

          <div className="relative max-w-[1360px] mx-auto w-full px-4 sm:px-6 py-7 sm:py-9 lg:py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-8 xl:gap-10 items-center">
            {/* Left Editorial Forensics Column */}
            <div className="lg:col-span-7 space-y-4 sm:space-y-5">
              <div
                data-hero-enter
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border text-xs font-mono"
                style={{
                  backgroundColor: 'var(--fs-surface)',
                  borderColor: 'var(--fs-border-strong)',
                  boxShadow: 'var(--fs-shadow-card)',
                }}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      wsState === 'CONNECTED' ? 'var(--fs-green)' : 'var(--fs-blue)',
                  }}
                />
                <span className="font-semibold tracking-wide" style={{ color: 'var(--fs-cyan)' }}>
                  TEAM MINUSZERO • DIGITAL FORENSICS COMMAND CENTRE
                </span>
              </div>

              <div className="space-y-3">
                <MaskedText
                  as="h1"
                  engine="gsap"
                  trigger="mount"
                  duration={0.76}
                  stagger={0.11}
                  className="font-display font-bold tracking-tight"
                  lineClassName="xl:whitespace-nowrap pb-[0.06em]"
                  style={{
                    fontSize: 'clamp(2.15rem, 3.2vw + 0.7rem, 4.1rem)',
                    lineHeight: 1.05,
                    letterSpacing: '-0.03em',
                  }}
                  lines={[
                    'Every Frame Sealed.',
                    <span
                      key="l2"
                      className="bg-clip-text text-transparent inline-block"
                      style={{
                        backgroundImage:
                          'linear-gradient(95deg, var(--fs-cyan), var(--fs-blue))',
                      }}
                    >
                      Every Edit Caught.
                    </span>,
                  ]}
                />

                <p
                  data-hero-enter
                  className="fs-type-body fs-text-muted max-w-2xl"
                >
                  Real-time cryptographic authentication across mobile cameras, live streams, and evidentiary uploads—anchored by{' '}
                  <span className="font-semibold" style={{ color: 'var(--fs-text)' }}>
                    SHA-256 sealing
                  </span>
                  ,{' '}
                  <span className="font-semibold" style={{ color: 'var(--fs-text)' }}>
                    FS1-LINK chaining
                  </span>
                  , and{' '}
                  <span className="font-semibold" style={{ color: 'var(--fs-text)' }}>
                    Ed25519 checkpoints
                  </span>
                  .
                </p>
              </div>

              {/* Three Preserved Primary Hero Actions */}
              <div data-hero-enter className="flex flex-wrap gap-2.5 sm:gap-3 pt-0.5">
                <button
                  type="button"
                  onClick={() => onLaunchDashboard('overview')}
                  className="px-5 py-3 rounded-xl font-mono font-bold text-xs sm:text-sm inline-flex items-center gap-2 transition-all hover:brightness-110 hover:-translate-y-0.5 active:translate-y-0 fs-touch-target"
                  style={{
                    backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                    color: '#0B0D12',
                    boxShadow: 'var(--fs-glow-cyan)',
                  }}
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Launch Dashboard</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={() => onLaunchDashboard('multidevice')}
                  className="px-4 py-3 rounded-xl fs-card fs-card-hover font-mono font-semibold text-xs sm:text-sm inline-flex items-center gap-2 fs-touch-target"
                >
                  <QrCode className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-blue)' }} />
                  <span>Pair Mobile Camera</span>
                </button>

                <button
                  type="button"
                  onClick={() => onLaunchDashboard('attack-lab')}
                  className="px-4 py-3 rounded-xl fs-card fs-card-hover font-mono font-semibold text-xs sm:text-sm inline-flex items-center gap-2 fs-touch-target"
                >
                  <FlaskConical className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-red)' }} />
                  <span>Open Attack Lab</span>
                </button>
              </div>

              {/* Hero Telemetry Cards — Real Backend Status Only */}
              <div data-hero-enter className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 max-w-2xl">
                <CommandSurface compact glow={vaultStatus.glow} variant="default">
                  <div className="text-[10px] font-mono fs-text-subtle uppercase tracking-wider">
                    Vault Status
                  </div>
                  <div
                    className="font-mono font-bold text-xs sm:text-sm mt-1 truncate"
                    style={{ color: vaultStatus.color }}
                    title={vaultStatus.sub}
                  >
                    {vaultStatus.label}
                  </div>
                </CommandSurface>

                <CommandSurface compact variant="default">
                  <div className="text-[10px] font-mono fs-text-subtle uppercase tracking-wider">
                    Sealed Frames
                  </div>
                  <div className="font-mono font-bold text-xs sm:text-sm mt-1">
                    {vaultStatus.available
                      ? (streamState?.frames_captured || 0).toLocaleString()
                      : '—'}
                  </div>
                </CommandSurface>

                <CommandSurface compact variant="default">
                  <div className="text-[10px] font-mono fs-text-subtle uppercase tracking-wider">
                    Checkpoints
                  </div>
                  <div
                    className="font-mono font-bold text-xs sm:text-sm mt-1"
                    style={{ color: 'var(--fs-blue)' }}
                  >
                    {vaultStatus.available
                      ? `${streamState?.checkpoints_count || 0} Ed25519`
                      : '—'}
                  </div>
                </CommandSurface>
              </div>
            </div>

            {/* Right Interactive 3D Security Globe Focal Composition */}
            <div data-hero-visual className="lg:col-span-5 flex flex-col items-center justify-center">
              <div className="relative w-full max-w-[290px] sm:max-w-[380px] lg:max-w-[420px] xl:max-w-[455px] aspect-square flex items-center justify-center">
                {/* Outer Calibrated Orbital Reticle Ring */}
                <div
                  className="absolute inset-6 sm:inset-8 rounded-full border pointer-events-none"
                  style={{ borderColor: 'var(--fs-border)' }}
                  aria-hidden="true"
                />
                <div
                  className="absolute inset-12 sm:inset-16 rounded-full border border-dashed pointer-events-none opacity-65"
                  style={{ borderColor: 'var(--fs-glass-border)' }}
                  aria-hidden="true"
                />

                <Suspense fallback={<GlobeLoadingFallback isCompromised={isCompromised} />}>
                  <CyberDigitalGlobe
                    integrityStatus={
                      vaultStatus.label === 'COMPROMISED'
                        ? 'COMPROMISED'
                        : vaultStatus.label === 'INTEGRITY VERIFIED'
                        ? 'INTACT'
                        : 'EMPTY'
                    }
                    activeSourcesCount={connectedSources.length}
                  />
                </Suspense>

                {/* Floating Cryptographic Architecture Labels */}
                <div
                  className="hidden sm:flex absolute top-5 right-2 lg:right-4 px-3 py-2 rounded-xl fs-glass text-[11px] font-mono items-center gap-2 pointer-events-none"
                  style={{ boxShadow: 'var(--fs-shadow-elevated)' }}
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: 'var(--fs-green)' }}
                  />
                  <span>SHA-256 + dHash</span>
                </div>

                <div
                  className="hidden sm:flex absolute top-1/2 -left-2 lg:-left-4 -translate-y-1/2 px-3 py-2 rounded-xl fs-glass text-[11px] font-mono items-center gap-2 pointer-events-none"
                  style={{ boxShadow: 'var(--fs-shadow-elevated)' }}
                >
                  <Link2 className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                  <span>FS1-LINK Chain</span>
                </div>

                <div
                  className="hidden sm:flex absolute bottom-6 right-4 px-3 py-2 rounded-xl fs-glass text-[11px] font-mono items-center gap-2 pointer-events-none"
                  style={{ boxShadow: 'var(--fs-shadow-elevated)' }}
                >
                  <Key className="w-3.5 h-3.5" style={{ color: 'var(--fs-blue)' }} />
                  <span>Ed25519 • {streamState?.checkpoint_interval || 15}f Interval</span>
                </div>
              </div>

              {/* Honest Topology Visualization Caption & Node Role Legend */}
              <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] font-mono fs-text-muted px-2 text-center">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--fs-cyan)' }} />
                  Ingest Node
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--fs-green)' }} />
                  Verified Chain
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--fs-blue)' }} />
                  Signed Checkpoint
                </span>
                <span className="fs-text-subtle hidden sm:inline">
                  • Integrity Topology Visualization
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION A: WHY FRAMESEAL */}
        <motion.section
          id="why-frameseal"
          variants={fsSlideUp}
          initial={prefersReducedMotion ? false : 'hidden'}
          whileInView="visible"
          viewport={viewportConfig}
          transition={FS_TRANSITIONS.base}
          className="max-w-7xl mx-auto px-4 sm:px-6 py-16 lg:py-24 space-y-10"
        >
          <div className="max-w-3xl space-y-3">
            <div className="fs-type-mono-meta" style={{ color: 'var(--fs-cyan)' }}>
              Section 01 • Why FrameSeal Exists
            </div>
            <MaskedText as="h2" engine="motion" trigger="inView" className="fs-type-display">
              Deterministic Evidence Over Fragile Video Containers
            </MaskedText>
            <p className="fs-type-body fs-text-muted">
              Standard MP4 or surveillance files store pixels and loose timestamps without any mathematical bond between frames. Removing critical seconds or swapping frame sequence leaves no container error.
            </p>
          </div>

          <motion.div
            variants={fsStaggerContainer}
            initial={prefersReducedMotion ? false : 'hidden'}
            whileInView="visible"
            viewport={viewportConfig}
            className="grid grid-cols-1 md:grid-cols-3 gap-5"
          >
            <motion.div variants={fsStaggerItem}>
              <CommandSurface hoverable glow="none" className="h-full">
                <div
                  className="w-10 h-10 rounded-xl border flex items-center justify-center mb-4"
                  style={{
                    backgroundColor: 'var(--fs-error-bg)',
                    borderColor: 'var(--fs-error-border)',
                  }}
                >
                  <ServerCrash className="w-5 h-5" style={{ color: 'var(--fs-red)' }} />
                </div>
                <h3 className="fs-type-title mb-2">Silent Frame Omission</h3>
                <p className="text-xs font-mono fs-text-muted leading-relaxed">
                  Ordinary recordings cannot prove whether intermediate frames were trimmed out or replaced between capture and review.
                </p>
              </CommandSurface>
            </motion.div>

            <motion.div variants={fsStaggerItem}>
              <CommandSurface hoverable glow="none" className="h-full">
                <div
                  className="w-10 h-10 rounded-xl border flex items-center justify-center mb-4"
                  style={{
                    backgroundColor: 'var(--fs-info-bg)',
                    borderColor: 'var(--fs-info-border)',
                  }}
                >
                  <Lock className="w-5 h-5" style={{ color: 'var(--fs-blue)' }} />
                </div>
                <h3 className="fs-type-title mb-2">Trusted Ingest Boundary</h3>
                <p className="text-xs font-mono fs-text-muted leading-relaxed">
                  FrameSeal computes SHA-256 digests strictly server-side over stored raw frame bytes—rejecting forged client hashes and enforcing source sequence counters.
                </p>
              </CommandSurface>
            </motion.div>

            <motion.div variants={fsStaggerItem}>
              <CommandSurface hoverable glow="none" className="h-full">
                <div
                  className="w-10 h-10 rounded-xl border flex items-center justify-center mb-4"
                  style={{
                    backgroundColor: 'var(--fs-success-bg)',
                    borderColor: 'var(--fs-success-border)',
                  }}
                >
                  <CheckCircle2 className="w-5 h-5" style={{ color: 'var(--fs-green)' }} />
                </div>
                <h3 className="fs-type-title mb-2">Auditable Cryptographic Proof</h3>
                <p className="text-xs font-mono fs-text-muted leading-relaxed">
                  Inspect sequence health on a synchronized replay timeline, interactive 3D graph, or independent Ed25519 checkpoint verifier without touching originals.
                </p>
              </CommandSurface>
            </motion.div>
          </motion.div>
        </motion.section>

        {/* SECTION B: HOW IT WORKS (5 STAGES WITH ANIMATED CONNECTORS) */}
        <section
          id="how-it-works"
          className="fs-page-alt border-y fs-divider py-16 lg:py-24 relative overflow-hidden"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-2 max-w-2xl">
                <div className="fs-type-mono-meta" style={{ color: 'var(--fs-blue)' }}>
                  Section 02 • How It Works
                </div>
                <MaskedText as="h2" engine="motion" trigger="inView" className="fs-type-display">
                  Five Stages From Frame Capture to Verified Evidence
                </MaskedText>
              </div>
              <button
                type="button"
                onClick={() => onLaunchDashboard('chain')}
                className="px-4 py-2.5 rounded-xl fs-card fs-card-hover font-mono font-semibold text-xs inline-flex items-center gap-2 fs-touch-target"
              >
                <Box className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                <span>Inspect Live 3D Chain →</span>
              </button>
            </div>

            {/* Interactive 5-Node Horizontal Pipeline Track with Animated Connecting Line */}
            <div className="relative pt-2 pb-1">
              <div
                className="hidden md:block absolute top-9 left-8 right-8 h-[2px] rounded-full"
                style={{ backgroundColor: 'var(--fs-border)' }}
                aria-hidden="true"
              >
                <motion.div
                  className="h-full rounded-full origin-left"
                  style={{
                    backgroundImage: 'linear-gradient(90deg, var(--fs-cyan), var(--fs-blue), var(--fs-green))',
                  }}
                  initial={{ scaleX: 0.2 }}
                  animate={{ scaleX: (activeStage + 1) / HOW_IT_WORKS_STAGES.length }}
                  transition={FS_TRANSITIONS.base}
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3 relative z-10">
                {HOW_IT_WORKS_STAGES.map((stage, idx) => {
                  const Icon = stage.icon;
                  const active = idx === activeStage;
                  const reached = idx <= activeStage;
                  return (
                    <button
                      key={stage.step}
                      type="button"
                      onClick={() => setActiveStage(idx)}
                      className="text-left p-3.5 rounded-2xl border transition-all flex flex-col gap-2.5 fs-touch-target"
                      style={{
                        backgroundColor: active ? 'var(--fs-surface)' : 'var(--fs-surface-2)',
                        borderColor: active
                          ? 'var(--fs-cyan)'
                          : reached
                          ? 'var(--fs-border-strong)'
                          : 'var(--fs-border)',
                        boxShadow: active ? 'var(--fs-glow-cyan)' : 'none',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className="w-8 h-8 rounded-lg font-mono font-bold text-xs flex items-center justify-center"
                          style={{
                            backgroundColor: active
                              ? 'var(--fs-cyan)'
                              : 'var(--fs-surface)',
                            color: active ? '#0B0D12' : 'var(--fs-text-muted)',
                            border: '1px solid var(--fs-border)',
                          }}
                        >
                          {stage.step}
                        </span>
                        <Icon
                          className="w-4 h-4 shrink-0"
                          style={{ color: active ? 'var(--fs-cyan)' : 'var(--fs-text-subtle)' }}
                        />
                      </div>
                      <div>
                        <div className="font-display font-bold text-xs sm:text-sm truncate">
                          {stage.title}
                        </div>
                        <div className="text-[11px] font-mono fs-text-muted truncate">
                          {stage.shortLabel}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active Stage Inspector Card */}
            <CommandSurface
              glow="cyan"
              title={`Stage ${activeStep.step} — ${activeStep.title}`}
              subtitle={activeStep.subtitle}
              icon={activeStep.icon}
              status={{ label: activeStep.shortLabel, tone: 'cyan' }}
            >
              <div className="space-y-5">
                <p className="fs-type-body fs-text-muted">{activeStep.detail}</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 font-mono text-xs">
                  <div className="p-3.5 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Input Artifact</div>
                    <div className="font-semibold mt-1">{activeStep.input}</div>
                  </div>
                  <div className="p-3.5 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Trust Control</div>
                    <div className="font-semibold mt-1" style={{ color: 'var(--fs-green)' }}>
                      Server-Side Verification
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Produced Output</div>
                    <div className="font-semibold mt-1" style={{ color: 'var(--fs-cyan)' }}>
                      {activeStep.output}
                    </div>
                  </div>
                </div>
              </div>
            </CommandSurface>
          </div>
        </section>

        {/* SECTION C: LIVE PREVIEW */}
        <motion.section
          id="live-surveillance"
          variants={fsSlideUp}
          initial={prefersReducedMotion ? false : 'hidden'}
          whileInView="visible"
          viewport={viewportConfig}
          transition={FS_TRANSITIONS.base}
          className="max-w-7xl mx-auto px-4 sm:px-6 py-16 lg:py-24 space-y-8"
        >
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2 max-w-2xl">
              <div className="fs-type-mono-meta" style={{ color: 'var(--fs-green)' }}>
                Section 03 • Multi-Source Surveillance Preview
              </div>
              <MaskedText as="h2" engine="motion" trigger="inView" className="fs-type-display">
                Synchronized Live Cameras & Mobile QR Ingestion
              </MaskedText>
              <p className="fs-type-body fs-text-muted">
                Connect phones over HTTPS QR WebRTC channels or capture from local devices. Each active camera builds an isolated hash chain broadcast live via WebSockets.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => onLaunchDashboard('multidevice')}
                className="px-4 py-2.5 rounded-xl fs-card fs-card-hover font-mono font-semibold text-xs inline-flex items-center gap-2 fs-touch-target"
              >
                <QrCode className="w-4 h-4" style={{ color: 'var(--fs-blue)' }} />
                <span>Device Manager</span>
              </button>
              <button
                type="button"
                onClick={() => onLaunchDashboard('live')}
                className="px-4 py-2.5 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-2 transition-all hover:brightness-110 fs-touch-target"
                style={{
                  backgroundImage: 'linear-gradient(110deg, var(--fs-blue), var(--fs-cyan))',
                  color: '#0B0D12',
                }}
              >
                <Radio className="w-4 h-4" />
                <span>Open Live Surveillance</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Live Sealed Frame Stage / Honest Illustrative Standby */}
            <CommandSurface
              className="lg:col-span-7 flex flex-col"
              padding="none"
              icon={Radio}
              title={
                latestFrame?.image_base64
                  ? `Latest Sealed Evidence Frame (#${latestFrame.frame_id})`
                  : 'Camera Feed Preview (Awaiting Live Capture)'
              }
              subtitle={
                latestFrame?.image_base64
                  ? 'Real frame bytes stored in backend vault'
                  : 'Illustrative standby stage — pair a phone or start webcam capture for real frames'
              }
              status={{
                label: latestFrame?.image_base64 ? 'LIVE VAULT FRAME' : 'ILLUSTRATIVE STANDBY',
                tone: latestFrame?.image_base64 ? 'green' : 'amber',
              }}
            >
              <div
                className="aspect-video flex items-center justify-center overflow-hidden relative"
                style={{ backgroundColor: 'var(--fs-bg)' }}
              >
                {latestFrame?.image_base64 ? (
                  <img
                    src={`data:image/jpeg;base64,${latestFrame.image_base64}`}
                    alt={`Latest cryptographically sealed frame #${latestFrame.frame_id}`}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="p-6 sm:p-8 text-center space-y-3 max-w-md font-mono text-xs">
                    <div
                      className="w-12 h-12 mx-auto rounded-2xl border flex items-center justify-center"
                      style={{
                        backgroundColor: 'var(--fs-surface)',
                        borderColor: 'var(--fs-border-strong)',
                      }}
                    >
                      <Radio className="w-6 h-6" style={{ color: 'var(--fs-cyan)' }} />
                    </div>
                    <div className="font-display font-bold text-sm">
                      {vaultStatus.available
                        ? 'No Sealed Video Frames in Active Session'
                        : 'Backend Stream Telemetry Offline'}
                    </div>
                    <p className="fs-text-muted leading-relaxed">
                      {vaultStatus.available
                        ? 'Open Device Manager to scan a QR pairing code on Phone 1 / Phone 2, or open Live Surveillance to start capturing real sealed frames.'
                        : 'Start the FastAPI backend and connect to view live sealed camera feeds and real-time chain telemetry.'}
                    </p>
                  </div>
                )}
              </div>
            </CommandSurface>

            {/* Real Telemetry Readout + Real Connected Device List */}
            <CommandSurface
              className="lg:col-span-5 flex flex-col justify-between"
              title="Real-Time Device & Chain State"
              subtitle={`WebSocket: ${wsState || 'DISCONNECTED'}`}
              icon={Activity}
              status={{
                label: vaultStatus.label,
                tone: vaultStatus.tone,
              }}
            >
              <div className="space-y-4 font-mono text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Connected Devices</div>
                    <div className="font-bold text-sm mt-1">
                      {vaultStatus.available ? pairedDevices.length : '—'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Heartbeat</div>
                    <div
                      className="font-bold text-sm mt-1"
                      style={{
                        color: !vaultStatus.available
                          ? 'var(--fs-text-muted)'
                          : streamState?.heartbeat_ok
                          ? 'var(--fs-green)'
                          : 'var(--fs-red)',
                      }}
                    >
                      {!vaultStatus.available
                        ? 'UNAVAILABLE'
                        : streamState?.heartbeat_ok
                        ? 'ACTIVE OK'
                        : 'INTERRUPTED'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Active Sources</div>
                    <div className="font-bold text-sm mt-1">
                      {vaultStatus.available ? sources.length : '—'}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl fs-surface-2">
                    <div className="text-[10px] fs-text-subtle uppercase">Latest Frame</div>
                    <div className="font-bold text-sm mt-1">
                      {latestFrame?.frame_id ? `#${latestFrame.frame_id}` : '—'}
                    </div>
                  </div>
                </div>

                {/* Actual Connected Sources or Honest Empty Notice */}
                <div className="p-3.5 rounded-xl fs-surface-2 space-y-2">
                  <div className="text-[10px] fs-text-subtle uppercase">
                    Active Backend Sources ({sources.length})
                  </div>
                  {sources.length > 0 ? (
                    <div className="space-y-1.5 max-h-24 overflow-y-auto">
                      {sources.slice(0, 4).map((src) => (
                        <div
                          key={src.source_id}
                          className="flex items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="truncate font-semibold">
                            {src.device_name || src.source_id}
                          </span>
                          <span style={{ color: 'var(--fs-cyan)' }}>
                            {src.total_frames || 0}f • {(src.status || 'idle').toUpperCase()}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] fs-text-muted">
                      No real camera sources paired or streaming yet.
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl fs-surface-2 space-y-1">
                  <div className="text-[10px] fs-text-subtle uppercase">Latest Chain Head</div>
                  <div className="text-[11px] font-bold break-all" style={{ color: 'var(--fs-cyan)' }}>
                    {latestFrame?.chain_hash || 'Awaiting first cryptographically sealed frame'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onLaunchDashboard('replay')}
                  className="w-full py-2.5 px-4 rounded-xl fs-surface-2 fs-card-hover font-semibold flex items-center justify-between fs-touch-target"
                >
                  <span>Open Forensic Replay Timeline</span>
                  <ArrowRight className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                </button>
              </div>
            </CommandSurface>
          </div>
        </motion.section>

        {/* SECTION D: ATTACK LAB (ALL 7 SUPPORTED TAMPERING SIMULATIONS) */}
        <section id="attack-preview" className="fs-page-alt border-y fs-divider py-16 lg:py-24">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="space-y-2 max-w-2xl">
                <div className="fs-type-mono-meta" style={{ color: 'var(--fs-red)' }}>
                  Section 04 • Isolated Attack Simulation Lab
                </div>
                <MaskedText as="h2" engine="motion" trigger="inView" className="fs-type-display">
                  Seven Controlled Tampering Scenarios on Isolated Copies
                </MaskedText>
                <p className="fs-type-body fs-text-muted">
                  Every attack clones selected session data into isolated simulation tables, runs the real cryptographic verification engine, and leaves production vault evidence untouched.
                </p>
              </div>

              <button
                type="button"
                onClick={() => onLaunchDashboard('attack-lab')}
                className="px-5 py-2.5 rounded-xl font-mono font-bold text-xs inline-flex items-center gap-2 transition-all hover:brightness-110 fs-touch-target"
                style={{
                  backgroundColor: 'var(--fs-red)',
                  color: '#FFFFFF',
                  boxShadow: 'var(--fs-glow-red)',
                }}
              >
                <FlaskConical className="w-4 h-4" />
                <span>Open Attack Lab →</span>
              </button>
            </div>

            {/* 7 Interactive Attack Cards */}
            <motion.div
              variants={fsStaggerContainer}
              initial={prefersReducedMotion ? false : 'hidden'}
              whileInView="visible"
              viewport={viewportConfig}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"
            >
              {SEVEN_ATTACKS.map((atk, idx) => {
                const Icon = atk.icon;
                const active = idx === selectedAttackIdx;
                return (
                  <motion.div key={atk.id} variants={fsStaggerItem}>
                    <CommandSurface
                      compact
                      hoverable
                      glow={active ? 'red' : 'none'}
                      className="h-full cursor-pointer flex flex-col justify-between"
                      style={{
                        borderColor: active ? 'var(--fs-red)' : undefined,
                      }}
                      onClick={() => setSelectedAttackIdx(idx)}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="font-bold" style={{ color: 'var(--fs-red)' }}>
                            {atk.code}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded border text-[10px] font-bold"
                            style={{
                              backgroundColor: 'var(--fs-error-bg)',
                              borderColor: 'var(--fs-error-border)',
                              color: 'var(--fs-error-text)',
                            }}
                          >
                            {atk.severity}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Icon className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-red)' }} />
                          <h3 className="font-display font-bold text-sm">{atk.name}</h3>
                        </div>
                        <p className="text-[11px] font-mono fs-text-muted leading-relaxed">
                          {atk.vector}
                        </p>
                      </div>

                      <div className="pt-3 mt-3 border-t fs-divider flex items-center justify-between text-[11px] font-mono">
                        <span className="fs-text-subtle truncate">{atk.invariant}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onLaunchDashboard('attack-lab');
                          }}
                          className="font-bold shrink-0 hover:underline"
                          style={{ color: 'var(--fs-red)' }}
                        >
                          Test →
                        </button>
                      </div>
                    </CommandSurface>
                  </motion.div>
                );
              })}

              {/* 8th Card: Focused Invariant Breakdown & Launch CTA */}
              <motion.div variants={fsStaggerItem}>
                <CommandSurface
                  compact
                  glow="amber"
                  variant="recessed"
                  className="h-full flex flex-col justify-between"
                >
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 font-mono text-xs font-bold" style={{ color: 'var(--fs-amber)' }}>
                      <ShieldAlert className="w-4 h-4" />
                      <span>SELECTED: {selectedAttack.name}</span>
                    </div>
                    <div className="text-[11px] font-mono font-semibold" style={{ color: 'var(--fs-text)' }}>
                      Checks: {selectedAttack.invariant}
                    </div>
                    <p className="text-[11px] font-mono fs-text-muted leading-relaxed">
                      {selectedAttack.detection}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => onLaunchDashboard('attack-lab')}
                    className="mt-4 w-full py-2.5 px-3 rounded-xl font-mono font-bold text-xs flex items-center justify-center gap-2 transition-colors fs-touch-target"
                    style={{
                      backgroundColor: 'var(--fs-error-bg)',
                      border: '1px solid var(--fs-error-border)',
                      color: 'var(--fs-error-text)',
                    }}
                  >
                    <span>Simulate in Attack Lab</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </CommandSurface>
              </motion.div>
            </motion.div>
          </div>
        </section>

        {/* SECTION E: CRYPTOGRAPHIC ARCHITECTURE (WITH EXPLICIT TRUST BOUNDARY) */}
        <motion.section
          id="crypto-security"
          variants={fsSlideUp}
          initial={prefersReducedMotion ? false : 'hidden'}
          whileInView="visible"
          viewport={viewportConfig}
          transition={FS_TRANSITIONS.base}
          className="max-w-7xl mx-auto px-4 sm:px-6 py-16 lg:py-24 space-y-8"
        >
          <div className="max-w-3xl space-y-2">
            <div className="fs-type-mono-meta" style={{ color: 'var(--fs-blue)' }}>
              Section 05 • Cryptographic Architecture
            </div>
            <MaskedText as="h2" engine="motion" trigger="inView" className="fs-type-display">
              Defense in Depth Across Bytes, Order, and Time
            </MaskedText>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <CommandSurface
              hoverable
              title="SHA-256 + 64-bit dHash"
              subtitle="Layer 1 • Frame Bytes"
              icon={Cpu}
              status={{ label: 'BYTE LEVEL', tone: 'cyan' }}
            >
              <p className="text-xs font-mono fs-text-muted leading-relaxed">
                Computes SHA-256 directly over raw stored frame bytes at the backend to detect any post-capture pixel edit, paired with perceptual dHash spatial attribution.
              </p>
            </CommandSurface>

            <CommandSurface
              hoverable
              title="FS1-LINK Chain Seal"
              subtitle="Layer 2 • Sequence Order"
              icon={Link2}
              status={{ label: 'ORDERING', tone: 'green' }}
            >
              <p className="text-xs font-mono fs-text-muted leading-relaxed">
                Chains each frame digest to its predecessor’s hash, sequence index, session ID, and UTC timestamp so dropped, inserted, replayed, or swapped frames break verification.
              </p>
            </CommandSurface>

            <CommandSurface
              hoverable
              title="Ed25519 Signed Checkpoints"
              subtitle="Layer 3 • History Anchor"
              icon={Key}
              status={{
                label: publicKeyInfo?.algorithm || 'ED25519',
                tone: 'blue',
              }}
            >
              <p className="text-xs font-mono fs-text-muted leading-relaxed">
                Automatically signs checkpoints every 15 frames with the producer private key so verifiers validate historical state using only the public key.
              </p>
            </CommandSurface>
          </div>

          {/* Explicit Cryptographic Honesty & Scope Notice */}
          <div
            className="p-4 sm:p-5 rounded-2xl border flex items-start gap-3 text-xs font-mono"
            style={{
              backgroundColor: 'var(--fs-warning-bg)',
              borderColor: 'var(--fs-warning-border)',
              color: 'var(--fs-warning-text)',
            }}
          >
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="space-y-1 leading-relaxed">
              <div className="font-bold uppercase tracking-wider">
                Cryptographic Trust Boundary Notice
              </div>
              <p className="opacity-95">
                SHA-256 hashes, FS1-LINK chains, and Ed25519 checkpoints prove integrity and continuity{' '}
                <strong>from the moment frames enter FrameSeal’s trusted capture boundary</strong>. Cryptographic sealing does not verify the physical truth of the scene in front of a camera lens, nor detect synthetic or deepfake imagery created before trusted capture.
              </p>
            </div>
          </div>
        </motion.section>

        {/* SECTION F: FINAL LAUNCH FRAMESEAL CTA & MODULE MATRIX */}
        <motion.section
          id="launch-frameseal"
          variants={fsScaleReveal}
          initial={prefersReducedMotion ? false : 'hidden'}
          whileInView="visible"
          viewport={viewportConfig}
          transition={FS_TRANSITIONS.cinematic}
          className="fs-page-alt border-t fs-divider py-16 lg:py-20"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-8">
            <CommandSurface glow="cyan">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div className="space-y-2 max-w-2xl">
                  <div className="fs-type-mono-meta" style={{ color: 'var(--fs-cyan)' }}>
                    Section 06 • Launch FrameSeal
                  </div>
                  <h2 className="fs-type-display">
                    Enter the Digital-Forensics Operations Console
                  </h2>
                  <p className="fs-type-body fs-text-muted">
                    Monitor simultaneous mobile streams, run isolated attack simulations, scrub frame-level forensic replays, or verify complete cryptographic chains in 3D.
                  </p>
                </div>

                <div className="flex flex-wrap gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => onLaunchDashboard('overview')}
                    className="px-6 py-3.5 rounded-xl font-mono font-bold text-xs sm:text-sm inline-flex items-center gap-2 transition-all hover:brightness-110 fs-touch-target"
                    style={{
                      backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))',
                      color: '#0B0D12',
                      boxShadow: 'var(--fs-glow-cyan)',
                    }}
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Launch FrameSeal Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-6 mt-6 border-t fs-divider">
                {COMMAND_MODULES.map((mod) => {
                  const Icon = mod.icon;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => onLaunchDashboard(mod.id)}
                      className="p-3.5 rounded-xl fs-surface-2 fs-card-hover text-left flex items-center gap-3 group fs-touch-target"
                    >
                      <Icon
                        className="w-4 h-4 shrink-0 transition-transform group-hover:scale-110"
                        style={{ color: 'var(--fs-cyan)' }}
                      />
                      <div className="min-w-0">
                        <div className="font-display font-semibold text-xs truncate">
                          {mod.label}
                        </div>
                        <div className="text-[10px] font-mono fs-text-subtle truncate">
                          {mod.tag}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </CommandSurface>
          </div>
        </motion.section>

        {/* FOOTER */}
        <footer className="border-t fs-divider fs-page py-8">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs font-mono fs-text-muted">
            <div className="flex items-center gap-2.5">
              <Shield className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
              <span>
                <strong style={{ color: 'var(--fs-text)' }}>FRAMESEAL 2.0</strong> — Cryptographic Video Integrity • Team MINUSZERO
              </span>
            </div>
            <button
              type="button"
              onClick={() => onLaunchDashboard('overview')}
              className="font-semibold hover:underline"
              style={{ color: 'var(--fs-cyan)' }}
            >
              Launch Dashboard →
            </button>
          </div>
        </footer>
      </div>
    </MotionConfig>
  );
}
