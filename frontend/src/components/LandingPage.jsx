import React, { useState, useEffect } from 'react';
import {
  Shield,
  ShieldCheck,
  ShieldAlert,
  ArrowRight,
  Cpu,
  Key,
  Link2,
  Video,
  FileCheck,
  AlertTriangle,
  Building2,
  Scale,
  Camera,
  Factory,
  Fingerprint,
  Clock,
  Layers,
  Cloud,
  CheckCircle2,
  Skull,
  Trash2,
  PlusSquare,
  ArrowLeftRight,
  History,
  FileWarning,
  WifiOff,
  Sparkles,
} from 'lucide-react';
import { ThemeToggle } from './ThemeToggle';

const PIPELINE_STEPS = [
  { label: 'VIDEO SOURCE', sub: 'Webcam / Uploaded MP4', icon: Video },
  { label: 'FRAME EXTRACTION', sub: 'OpenCV JPEG Encoding', icon: Layers },
  { label: 'SHA-256 FINGERPRINT', sub: 'Bytes + 64-bit dHash', icon: Fingerprint },
  { label: 'HASH CHAIN', sub: 'FS1-LINK Continuity', icon: Link2 },
  { label: 'ED25519 SIGNATURE', sub: '15-Frame Checkpoints', icon: Key },
  { label: 'VERIFICATION', sub: 'Public-Key Forensics', icon: ShieldCheck },
];

const ATTACK_SCENARIOS = [
  {
    id: 'erase_object',
    title: '1. Erase an Object',
    icon: Skull,
    attack: 'Attacker alters or masks pixels inside a stored frame.',
    caughtBy: 'SHA-256 Frame Hash Mismatch + Perceptual dHash Drift',
  },
  {
    id: 'delete_frames',
    title: '2. Delete Frames',
    icon: Trash2,
    attack: 'Attacker drops incriminating frames from the sequence.',
    caughtBy: 'Sequence Gap Detection + Broken FS1-LINK Predecessor',
  },
  {
    id: 'insert_fake_frame',
    title: '3. Insert a Fake Frame',
    icon: PlusSquare,
    attack: 'Attacker injects an unauthorized frame into the stream.',
    caughtBy: 'Untrusted Sequence Break + Chain Continuity Failure',
  },
  {
    id: 'swap_frames',
    title: '4. Swap Frames',
    icon: ArrowLeftRight,
    attack: 'Attacker reorders two captured frames chronologically.',
    caughtBy: 'Out-of-Order Sequence Check + Broken Chain Link',
  },
  {
    id: 'replay_old_footage',
    title: '5. Replay Old Footage',
    icon: History,
    attack: 'Attacker replays authentic frames from a prior session.',
    caughtBy: 'Session Identity Mismatch + Sequence Rollback Check',
  },
  {
    id: 'smart_chain_forgery',
    title: '6. Smart Chain Forgery',
    icon: FileWarning,
    attack: 'Attacker alters a frame and recomputes the entire downstream chain.',
    caughtBy: 'Ed25519 Signed Checkpoint Rejects Forged Chain Head',
  },
  {
    id: 'cut_video_stream',
    title: '7. Cut the Video Stream',
    icon: WifiOff,
    attack: 'Attacker abruptly kills the camera feed without stopping cleanly.',
    caughtBy: 'Producer Heartbeat Timeout & Stream Interruption Detection',
  },
];

const APPLICATIONS = [
  { title: 'CCTV Surveillance', icon: Camera, desc: 'Continuous tamper-evident sealing for facility and perimeter camera streams.' },
  { title: 'Digital Forensics', icon: Fingerprint, desc: 'Frame-level cryptographic chain of custody with original vault preservation.' },
  { title: 'Law Enforcement', icon: Scale, desc: 'Verifiable evidentiary integrity for body-worn and dashcam recordings.' },
  { title: 'Smart City Monitoring', icon: Building2, desc: 'Authenticated traffic and public-safety video feeds across urban nodes.' },
  { title: 'Industrial Security', icon: Factory, desc: 'Auditable operational monitoring for critical infrastructure and plants.' },
  { title: 'Video Evidence Authenticity', icon: FileCheck, desc: 'Independent public-key verification against signed producer checkpoints.' },
];

const FUTURE_SCOPE = [
  { title: 'Hardware Security Module (HSM) Integration', icon: Cpu, desc: 'Hardware-backed Ed25519 private key isolation inside TPM/HSM enclaves.' },
  { title: 'External Timestamp Anchoring', icon: Clock, desc: 'RFC-3161 TSA or external transparency-log anchoring for independent time proofs.' },
  { title: 'Multi-Camera Verification', icon: Camera, desc: 'Cross-camera synchronized sealing and federated verifier console.' },
  { title: 'Scalable Cloud Deployment', icon: Cloud, desc: 'Distributed ingestion workers with immutable object-store archival vaults.' },
];

export function LandingPage({ onLaunchDashboard, streamState, latestFrame, wsState, publicKeyInfo }) {
  const [activeStage, setActiveStage] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setActiveStage((prev) => (prev + 1) % PIPELINE_STEPS.length);
    }, 1800);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="min-h-screen fs-page overflow-x-hidden">
      {/* Top Navigation (Full Light / Dark / System Support) */}
      <nav className="sticky top-0 z-50 border-b fs-divider bg-white/85 dark:bg-[#050a14]/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500/20 to-violet-500/20 border border-sky-500/40 dark:border-cyan-400/40 flex items-center justify-center shadow-sm">
              <Shield className="w-5 h-5 text-sky-600 dark:text-cyan-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-display font-bold tracking-wider text-lg">
                  FRAME<span className="text-sky-600 dark:text-cyan-400">SEAL</span>
                </span>
                <span className="hidden sm:inline-block text-[10px] font-mono px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-500/30 font-semibold">
                  TEAM MINUSZERO
                </span>
              </div>
              <p className="text-[10px] font-mono fs-text-muted hidden md:block">
                Every Frame Sealed. Every Edit Caught.
              </p>
            </div>
          </div>

          <div className="hidden xl:flex items-center gap-6 text-xs font-mono fs-text-muted">
            <a href="#problem" className="hover:text-sky-600 dark:hover:text-cyan-400 transition-colors">Problem</a>
            <a href="#architecture" className="hover:text-sky-600 dark:hover:text-cyan-400 transition-colors">Architecture</a>
            <a href="#cryptography" className="hover:text-sky-600 dark:hover:text-cyan-400 transition-colors">FS1-LINK & Ed25519</a>
            <a href="#attacks" className="hover:text-sky-600 dark:hover:text-cyan-400 transition-colors">7 Attacks</a>
            <a href="#applications" className="hover:text-sky-600 dark:hover:text-cyan-400 transition-colors">Applications</a>
          </div>

          <div className="flex items-center gap-2.5">
            <ThemeToggle compact />
            <div className="hidden md:flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-1.5 rounded-xl fs-surface-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  wsState === 'CONNECTED' ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                }`}
              />
              <span>{wsState === 'CONNECTED' ? 'API LIVE' : 'STANDBY'}</span>
            </div>
            <button
              onClick={() => onLaunchDashboard('overview')}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-400 hover:opacity-95 text-white dark:text-slate-950 font-semibold text-xs font-mono flex items-center gap-1.5 shadow-md transition-all"
            >
              <span>Launch Console</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </nav>

      {/* SECTION 1: CINEMATIC FULL-SCREEN 3D HERO */}
      <section className="relative min-h-[88vh] flex items-center fs-grid-bg overflow-hidden border-b fs-divider">
        <div
          className="pointer-events-none absolute -top-32 -left-24 w-[520px] h-[520px] rounded-full blur-[130px]"
          style={{ background: 'var(--fs-hero-glow-1)' }}
        />
        <div
          className="pointer-events-none absolute -bottom-32 right-0 w-[520px] h-[520px] rounded-full blur-[140px]"
          style={{ background: 'var(--fs-hero-glow-2)' }}
        />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          {/* Left Hero Copy & Animated Pipeline */}
          <div className="lg:col-span-6 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-sky-500/10 dark:bg-cyan-950/60 border border-sky-500/30 dark:border-cyan-500/35 text-sky-700 dark:text-cyan-300 text-xs font-mono font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>SHA-256 + FS1-LINK HASH CHAIN + ED25519 CHECKPOINTS</span>
            </div>

            <div className="space-y-3">
              <h1 className="font-display text-5xl sm:text-6xl lg:text-7xl font-bold tracking-tight leading-none">
                FRAME
                <span className="bg-gradient-to-r from-sky-600 via-teal-500 to-violet-600 dark:from-cyan-400 dark:via-teal-300 dark:to-violet-400 bg-clip-text text-transparent">
                  SEAL
                </span>
              </h1>
              <p className="text-xl sm:text-2xl font-display font-semibold text-sky-700 dark:text-cyan-200">
                Every Frame Sealed. Every Edit Caught.
              </p>
              <p className="text-sm sm:text-base fs-text-muted leading-relaxed max-w-xl">
                A real-time video integrity and tamper detection system that fingerprints individual
                video frames, links them through deterministic cryptographic hash chains, and
                verifies stream authenticity using Ed25519 digitally signed checkpoints.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                onClick={() => onLaunchDashboard('live')}
                className="px-6 py-3 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-400 hover:opacity-95 text-white dark:text-slate-950 font-bold text-sm font-mono flex items-center gap-2 shadow-lg transition-all"
              >
                <Video className="w-4 h-4" />
                <span>Open Live Forensic Workspace</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => onLaunchDashboard('upload')}
                className="px-5 py-3 rounded-xl fs-card hover:border-sky-500/50 dark:hover:border-cyan-400/50 text-sky-700 dark:text-cyan-200 font-semibold text-sm font-mono transition-all"
              >
                Upload & Verify Video
              </button>
            </div>

            {/* Animated 6-Stage Pipeline */}
            <div className="pt-3">
              <div className="text-[11px] font-mono uppercase tracking-widest fs-text-muted mb-3">
                Cryptographic Pipeline Sequence
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {PIPELINE_STEPS.map((step, idx) => {
                  const Icon = step.icon;
                  const active = idx === activeStage;
                  return (
                    <button
                      key={step.label}
                      onClick={() => setActiveStage(idx)}
                      className={`text-left p-3 rounded-xl border font-mono transition-all duration-300 ${
                        active
                          ? 'bg-sky-50 dark:bg-cyan-950/60 border-sky-500 dark:border-cyan-400 shadow-md -translate-y-0.5'
                          : 'fs-card opacity-90 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span
                          className={`text-[10px] font-bold ${
                            active ? 'text-sky-600 dark:text-cyan-300' : 'fs-text-subtle'
                          }`}
                        >
                          0{idx + 1}
                        </span>
                        <Icon
                          className={`w-3.5 h-3.5 ${
                            active ? 'text-sky-600 dark:text-cyan-300' : 'fs-text-subtle'
                          }`}
                        />
                      </div>
                      <div className="text-[11px] font-bold">{step.label}</div>
                      <div className="text-[10px] fs-text-muted truncate">{step.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: Theme-Aware Cinematic 3D Cryptographic Shield */}
          <div className="lg:col-span-6 flex items-center justify-center">
            <div className="relative w-full max-w-[490px] aspect-square fs-perspective flex items-center justify-center">
              <div className="absolute inset-6 rounded-full border border-sky-500/30 dark:border-cyan-400/25 animate-fs-orbit-cw" />
              <div className="absolute inset-14 rounded-full border border-violet-500/30 dark:border-violet-400/25 border-dashed animate-fs-orbit-ccw" />
              <div
                className="absolute inset-24 rounded-full blur-2xl animate-fs-pulse-ring"
                style={{ background: 'var(--fs-hero-glow-1)' }}
              />

              {/* Floating Frame Card Top-Left */}
              <div className="absolute top-6 left-2 sm:left-4 fs-glass rounded-xl p-3 w-44 animate-fs-drift">
                <div className="flex items-center justify-between text-[10px] font-mono text-sky-700 dark:text-cyan-300 mb-1">
                  <span className="font-bold">FRAME #0014</span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                    SEALED
                  </span>
                </div>
                <div className="h-9 rounded-lg fs-surface-2 flex items-center justify-center text-[10px] font-mono text-sky-700 dark:text-cyan-200">
                  JPEG + dHash 8f3a...
                </div>
                <div className="mt-1.5 text-[9px] font-mono fs-text-muted truncate">
                  SHA256: c32872a33b9346...
                </div>
              </div>

              {/* Floating FS1-LINK Block Top-Right */}
              <div
                className="absolute top-12 right-2 sm:right-4 fs-glass rounded-xl p-3 w-44 animate-fs-drift"
                style={{ animationDelay: '1.2s' }}
              >
                <div className="flex items-center justify-between text-[10px] font-mono text-violet-700 dark:text-violet-300 font-bold mb-1">
                  <span>FS1-LINK</span>
                  <Link2 className="w-3 h-3 text-sky-600 dark:text-cyan-400" />
                </div>
                <div className="text-[9px] font-mono space-y-0.5">
                  <div className="truncate fs-text-muted">prev: 4e8db6e9abf3...</div>
                  <div className="truncate text-sky-700 dark:text-cyan-300 font-semibold">
                    curr: 8977be4f7320...
                  </div>
                </div>
              </div>

              {/* Floating Signed Checkpoint Bottom-Right */}
              <div
                className="absolute bottom-8 right-2 sm:right-6 fs-glass rounded-xl p-3 w-52 animate-fs-drift border-emerald-500/40"
                style={{ animationDelay: '0.6s' }}
              >
                <div className="flex items-center gap-1.5 text-[10px] font-mono text-emerald-700 dark:text-emerald-300 font-bold mb-1">
                  <Key className="w-3.5 h-3.5" />
                  <span>ED25519 CHECKPOINT #1</span>
                </div>
                <div className="text-[9px] font-mono fs-text-muted">
                  Frames 1–15 • Public-Key Verified
                </div>
                <div className="mt-1 text-[9px] font-mono text-emerald-600 dark:text-emerald-400 truncate">
                  sig: 9a4f1058ce0ef161...
                </div>
              </div>

              {/* Active Stage Pill Bottom-Left */}
              <div
                className="absolute bottom-14 left-2 sm:left-6 fs-glass rounded-xl px-3 py-2 font-mono text-[10px] animate-fs-drift"
                style={{ animationDelay: '1.8s' }}
              >
                <div className="text-[9px] fs-text-muted">ACTIVE STAGE</div>
                <div className="font-bold text-sky-700 dark:text-cyan-300">
                  {PIPELINE_STEPS[activeStage].label}
                </div>
              </div>

              {/* Central 3D Cryptographic Shield */}
              <div className="relative w-52 h-60 fs-preserve-3d animate-fs-float flex items-center justify-center">
                <div
                  className="relative w-44 h-52 rounded-[2rem] border-2 border-sky-500/60 dark:border-cyan-400/60 shadow-2xl overflow-hidden flex flex-col items-center justify-center p-4"
                  style={{
                    background:
                      'linear-gradient(180deg, var(--fs-shield-top), var(--fs-shield-mid), var(--fs-shield-bot))',
                  }}
                >
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-transparent via-sky-400/35 dark:via-cyan-400/35 to-transparent animate-fs-scanline" />
                  <ShieldCheck className="w-16 h-16 text-sky-600 dark:text-cyan-300" />
                  <div className="mt-3 text-center font-mono">
                    <div className="text-xs font-bold tracking-widest">FRAMESEAL</div>
                    <div className="text-[10px] text-sky-700 dark:text-cyan-300 mt-0.5 font-semibold">
                      FS1-LINK + Ed25519
                    </div>
                  </div>
                  <div className="mt-3 flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-[9px] font-mono text-emerald-700 dark:text-emerald-300 font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping" />
                    <span>ZERO-TRUST VERIFIER</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 2: THE PROBLEM */}
      <section id="problem" className="py-20 border-b fs-divider">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="max-w-3xl mb-12">
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-sky-600 dark:text-cyan-400">
              01 // The Video Authenticity Problem
            </span>
            <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold">
              Raw Video Evidence Has Zero Built-In Tamper Proof
            </h2>
            <p className="mt-3 fs-text-muted leading-relaxed">
              Standard CCTV streams and MP4 files store pixels without cryptographic proof of origin or sequence.
              An adversary with access to the network or storage can erase an object, drop frames, splice footage,
              or replay an older clip without leaving obvious visual artifacts.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                title: 'Silent Pixel & Frame Editing',
                desc: 'Erasing a person or license plate from a single frame leaves no structural error in standard video containers.',
                icon: AlertTriangle,
              },
              {
                title: 'Frame Deletion & Replay Attacks',
                desc: 'Dropping 10 seconds of CCTV footage or looping an earlier calm scene defeats simple file-level checksums.',
                icon: History,
              },
              {
                title: 'Why AI Detectors Alone Fail',
                desc: 'Probabilistic AI detectors guess after the fact and suffer false positives. FrameSeal provides deterministic cryptographic proof at capture time.',
                icon: ShieldAlert,
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="fs-card fs-card-hover rounded-2xl p-6 space-y-3">
                  <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-600 dark:text-rose-400">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h3 className="font-display text-lg font-bold">{item.title}</h3>
                  <p className="text-sm fs-text-muted leading-relaxed">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION 3: HOW FRAMESEAL WORKS */}
      <section className="py-20 border-b fs-divider fs-page-alt">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-teal-600 dark:text-teal-400">
            02 // How FrameSeal Works
          </span>
          <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold mb-10">
            Deterministic Cryptographic Sealing From Lens to Verifier
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
            {[
              { n: '01', title: 'Encode & Vault Original', desc: 'Capture webcam or uploaded video frames as JPEG bytes and persist originals immutably.' },
              { n: '02', title: 'SHA-256 + dHash Fingerprint', desc: 'Compute cryptographic SHA-256 over raw JPEG bytes and 64-bit perceptual dHash for visual drift forensics.' },
              { n: '03', title: 'FS1-LINK Hash Chain', desc: 'Bind each frame to the previous chain hash, sequence number, dHash, and UTC timestamp.' },
              { n: '04', title: 'Ed25519 Signed Checkpoints', desc: 'Every 15 frames, sign the chain head with the producer private key; verifiers check via public key only.' },
            ].map((s) => (
              <div key={s.n} className="fs-card fs-card-hover rounded-2xl p-6 space-y-2">
                <div className="text-xs font-mono text-sky-600 dark:text-cyan-400 font-bold">STEP {s.n}</div>
                <h3 className="font-display text-lg font-bold">{s.title}</h3>
                <p className="text-sm fs-text-muted leading-relaxed">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION 4: SYSTEM ARCHITECTURE */}
      <section id="architecture" className="py-20 border-b fs-divider">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-sky-600 dark:text-cyan-400">
            03 // System Architecture
          </span>
          <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold mb-10">
            Producer → Untrusted Channel → Verifier → Live Dashboard
          </h2>
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
            {[
              {
                role: 'PRODUCER (TRUSTED CAMERA SIDE)',
                accent: 'border-sky-500/40 bg-sky-50/70 dark:bg-cyan-950/20',
                badge: 'PRIVATE KEY ISOLATED',
                items: ['Webcam or uploaded video source', 'JPEG frame encoding', 'SHA-256 + dHash fingerprinting', 'FS1-LINK hash chain generation', 'Ed25519 signed checkpoints (every 15 frames)', 'Immutable original frame vault'],
              },
              {
                role: 'CHANNEL (UNTRUSTED NETWORK)',
                accent: 'border-rose-500/40 bg-rose-50/70 dark:bg-rose-950/20',
                badge: 'ADVERSARIAL ZONE',
                items: ['Video frame transmission', 'Isolated attack simulation overlay', 'Modify / Erase pixels', 'Delete / Insert / Swap frames', 'Replay old footage / Smart forgery', 'Abrupt stream cut'],
              },
              {
                role: 'VERIFIER (VIEWER SIDE)',
                accent: 'border-emerald-500/40 bg-emerald-50/70 dark:bg-emerald-950/20',
                badge: 'PUBLIC KEY ONLY',
                items: ['Ed25519 public-key signature check', 'Frame byte SHA-256 recomputation', 'FS1-LINK chain consistency validation', 'Sequence & session continuity check', 'Heartbeat timeout monitoring', 'Exact first-invalid-frame incident detection'],
              },
              {
                role: 'LIVE FORENSIC DASHBOARD',
                accent: 'border-violet-500/40 bg-violet-50/70 dark:bg-violet-950/20',
                badge: 'REAL-TIME WEBSOCKET',
                items: ['Live webcam & uploaded video preview', 'Real-time integrity timeline', 'Interactive hash-chain block explorer', 'Original vs received comparison & crop', '7-scenario attack lab', 'Exportable verification reports'],
              },
            ].map((col) => (
              <div key={col.role} className={`rounded-2xl border p-5 space-y-3 ${col.accent}`}>
                <div className="text-[10px] font-mono font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full fs-card inline-block">
                  {col.badge}
                </div>
                <h3 className="font-display font-bold text-sm">{col.role}</h3>
                <ul className="space-y-1.5 text-xs font-mono fs-text-muted">
                  {col.items.map((it) => (
                    <li key={it} className="flex items-start gap-2">
                      <CheckCircle2 className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0 mt-0.5" />
                      <span>{it}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTIONS 5 & 6: SHA-256 HASH CHAIN & ED25519 */}
      <section id="cryptography" className="py-20 border-b fs-divider fs-page-alt">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="fs-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2 text-sky-600 dark:text-cyan-400 font-mono text-xs font-bold uppercase">
              <Link2 className="w-4 h-4" />
              <span>04 // SHA-256 & FS1-LINK Hash Chaining</span>
            </div>
            <h3 className="font-display text-2xl font-bold">
              Every Frame Cryptographically Bound to Its History
            </h3>
            <p className="text-sm fs-text-muted leading-relaxed">
              Each JPEG frame is hashed from its actual encoded bytes, paired with a 64-bit perceptual
              dHash, and chained deterministically so altering a single bit cascades through every subsequent link.
            </p>
            <pre className="p-4 rounded-xl fs-surface-2 text-xs font-mono text-sky-800 dark:text-cyan-200 overflow-x-auto leading-relaxed">
{`H[i] = SHA256(encoded_jpeg_bytes[i])
dHash[i] = PerceptualDiffHash64(frame[i])

chain_hash[i] = SHA256(
  "FS1-LINK|" +
  prev_chain_hash + "|" +
  frame_hash      + "|" +
  dhash           + "|" +
  seq             + "|" +
  timestamp
)`}
            </pre>
          </div>

          <div className="fs-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="flex items-center gap-2 text-violet-600 dark:text-violet-300 font-mono text-xs font-bold uppercase">
              <Key className="w-4 h-4" />
              <span>05 // Ed25519 Signed Checkpoints</span>
            </div>
            <h3 className="font-display text-2xl font-bold">
              Defeating Smart Chain Forgery Every 15 Frames
            </h3>
            <p className="text-sm fs-text-muted leading-relaxed">
              Even if an attacker modifies frame #5 and recomputes every hash from frame #5 to #20,
              they lack the producer&apos;s private Ed25519 key. When the verifier checks Checkpoint #1
              (frame #15) using the public key, the forged chain head is immediately rejected.
            </p>
            <div className="p-4 rounded-xl fs-surface-2 space-y-2 text-xs font-mono">
              <div className="flex justify-between">
                <span className="fs-text-muted">Signature Scheme</span>
                <span className="text-violet-700 dark:text-violet-300 font-semibold">Ed25519 (RFC 8032)</span>
              </div>
              <div className="flex justify-between">
                <span className="fs-text-muted">Checkpoint Interval</span>
                <span className="text-sky-700 dark:text-cyan-300 font-semibold">Every 15 Frames</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="fs-text-muted">Producer Public Key FP</span>
                <span className="text-emerald-700 dark:text-emerald-300 truncate max-w-[200px]">
                  {publicKeyInfo?.public_key_fingerprint
                    ? `${publicKeyInfo.public_key_fingerprint.slice(0, 20)}...`
                    : 'Loaded from persistent keystore'}
                </span>
              </div>
              <p className="pt-2 border-t fs-divider text-[11px] fs-text-muted">
                Trust boundary: Private key remains strictly producer-side and is never sent to the frontend.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 7: LIVE BACKEND TELEMETRY PREVIEW */}
      <section className="py-20 border-b fs-divider">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
            <div>
              <span className="text-xs font-mono font-bold uppercase tracking-widest text-sky-600 dark:text-cyan-400">
                06 // Live Monitoring Preview
              </span>
              <h2 className="mt-2 font-display text-3xl font-bold">
                Real-Time Telemetry From Your Running FrameSeal Node
              </h2>
            </div>
            <button
              onClick={() => onLaunchDashboard('live')}
              className="px-4 py-2 rounded-xl bg-sky-500/10 dark:bg-cyan-500/15 hover:bg-sky-500/20 border border-sky-500/35 text-sky-700 dark:text-cyan-300 text-xs font-mono font-semibold flex items-center gap-1.5"
            >
              <span>Open Full Live Monitor</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="fs-card rounded-2xl p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-5 aspect-video rounded-xl fs-surface-2 overflow-hidden flex items-center justify-center">
              {latestFrame?.image_base64 ? (
                <img
                  src={`data:image/jpeg;base64,${latestFrame.image_base64}`}
                  alt="Live FrameSeal Preview"
                  className="w-full h-full object-contain bg-slate-950"
                />
              ) : (
                <div className="text-center p-6 font-mono text-xs fs-text-muted space-y-2">
                  <Video className="w-8 h-8 mx-auto opacity-50" />
                  <div>No frames captured in active session yet.</div>
                  <div className="text-[11px] text-sky-600 dark:text-cyan-400">
                    Launch Console to start webcam or upload a video.
                  </div>
                </div>
              )}
            </div>
            <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-4 font-mono">
              <div className="p-4 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-muted">STREAM STATE</div>
                <div className="mt-1 text-lg font-bold">{streamState.status}</div>
              </div>
              <div className="p-4 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-muted">SEALED FRAMES</div>
                <div className="mt-1 text-lg font-bold text-sky-600 dark:text-cyan-300">
                  {streamState.frames_captured}
                </div>
              </div>
              <div className="p-4 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-muted">SIGNED CHECKPOINTS</div>
                <div className="mt-1 text-lg font-bold text-violet-600 dark:text-violet-300">
                  {streamState.checkpoints_count ?? 0}
                </div>
              </div>
              <div className="p-4 rounded-xl fs-surface-2">
                <div className="text-[10px] fs-text-muted">CHAIN INTEGRITY</div>
                <div
                  className={`mt-1 text-lg font-bold ${
                    streamState.integrity_status === 'INTACT'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : streamState.integrity_status === 'COMPROMISED'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'fs-text-muted'
                  }`}
                >
                  {streamState.integrity_status}
                </div>
              </div>
              <div className="p-4 rounded-xl fs-surface-2 col-span-2">
                <div className="text-[10px] fs-text-muted">LATEST FS1-LINK CHAIN HEAD</div>
                <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300 truncate">
                  {streamState.latest_chain_hash || 'Waiting for genesis frame...'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECTION 8: SEVEN ATTACK SCENARIOS */}
      <section id="attacks" className="py-20 border-b fs-divider fs-page-alt">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
            <div>
              <span className="text-xs font-mono font-bold uppercase tracking-widest text-rose-600 dark:text-rose-400">
                07 // Adversarial Coverage
              </span>
              <h2 className="mt-2 font-display text-3xl sm:text-4xl font-bold">
                Seven Real-World Attack Scenarios — All Caught Deterministically
              </h2>
            </div>
            <button
              onClick={() => onLaunchDashboard('incidents')}
              className="px-4 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/35 text-rose-700 dark:text-rose-300 text-xs font-mono font-semibold"
            >
              Test All 7 Attacks in Isolated Lab →
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {ATTACK_SCENARIOS.map((atk) => {
              const Icon = atk.icon;
              return (
                <div key={atk.id} className="fs-card fs-card-hover rounded-2xl p-5 space-y-2.5">
                  <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="font-display font-bold text-sm text-slate-900 dark:text-white">
                      {atk.title}
                    </span>
                  </div>
                  <p className="text-xs fs-text-muted leading-relaxed">{atk.attack}</p>
                  <div className="pt-2 border-t fs-divider text-[11px] font-mono text-sky-700 dark:text-cyan-300">
                    Caught by: {atk.caughtBy}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION 9: SECURITY ADVANTAGES */}
      <section className="py-20 border-b fs-divider">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
            08 // Security Advantages
          </span>
          <h2 className="mt-2 font-display text-3xl font-bold mb-8">
            Engineered for Cryptographic Certainty & Real-Time Speed
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {[
              ['Deterministic Proof, Not Guesswork', 'SHA-256 + Ed25519 gives mathematical tamper detection with zero AI hallucination or false positives.'],
              ['Immutable Original Frame Vault', 'All attack simulations and forensic crops operate on isolated copies; original stored evidence is never overwritten.'],
              ['Lightweight Real-Time Overhead', 'Zero blockchain gas, zero mining latency — sub-millisecond SHA-256 and Ed25519 operations run live at capture rate.'],
            ].map(([title, desc]) => (
              <div key={title} className="fs-card fs-card-hover rounded-2xl p-6 space-y-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h3 className="font-display font-bold">{title}</h3>
                <p className="text-sm fs-text-muted leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* SECTION 10: REAL-WORLD APPLICATIONS */}
      <section id="applications" className="py-20 border-b fs-divider fs-page-alt">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-sky-600 dark:text-cyan-400">
            09 // Real-World Applications
          </span>
          <h2 className="mt-2 font-display text-3xl font-bold mb-10">
            Built for High-Stakes Video Accountability
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {APPLICATIONS.map((app) => {
              const Icon = app.icon;
              return (
                <div key={app.title} className="fs-card fs-card-hover rounded-2xl p-6 flex items-start gap-4">
                  <div className="p-2.5 rounded-xl bg-sky-500/10 border border-sky-500/25 text-sky-600 dark:text-cyan-400 shrink-0">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-display font-bold">{app.title}</h3>
                    <p className="mt-1 text-xs fs-text-muted leading-relaxed">{app.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION 11: FUTURE SCOPE */}
      <section className="py-20 border-b fs-divider">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3 mb-2">
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-violet-600 dark:text-violet-400">
              10 // Future Scope
            </span>
            <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 font-semibold uppercase">
              Roadmap — Not Yet Implemented
            </span>
          </div>
          <h2 className="font-display text-3xl font-bold mb-8">
            Planned Production-Scale Extensions
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {FUTURE_SCOPE.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="fs-card rounded-2xl border-dashed p-5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <Icon className="w-5 h-5 text-violet-600 dark:text-violet-400" />
                    <span className="text-[9px] font-mono px-2 py-0.5 rounded fs-surface-2 fs-text-muted font-bold">
                      PLANNED
                    </span>
                  </div>
                  <h3 className="font-display font-bold text-sm">{item.title}</h3>
                  <p className="text-xs fs-text-muted leading-relaxed">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* SECTION 12: FINAL CTA */}
      <section className="py-20 fs-page-alt border-b fs-divider">
        <div className="max-w-4xl mx-auto px-4 text-center space-y-6">
          <h2 className="font-display text-3xl sm:text-5xl font-bold">
            Ready to Seal & Verify Live Footage?
          </h2>
          <p className="fs-text-muted max-w-2xl mx-auto">
            Launch the FrameSeal Forensic Operations Workspace to capture live webcam frames,
            upload videos, inspect FS1-LINK chains, verify Ed25519 checkpoints, and test all seven attack scenarios.
          </p>
          <div className="flex flex-wrap justify-center gap-4">
            <button
              onClick={() => onLaunchDashboard('overview')}
              className="px-7 py-3.5 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-400 hover:opacity-95 text-white dark:text-slate-950 font-bold text-sm font-mono inline-flex items-center gap-2 shadow-lg"
            >
              <Shield className="w-4 h-4" />
              <span>Launch FrameSeal Dashboard</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {/* SECTION 13: FOOTER */}
      <footer className="fs-page py-8 px-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs font-mono fs-text-muted">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
            <span className="font-bold text-slate-900 dark:text-slate-100">FRAMESEAL</span>
            <span>— Every Frame Sealed. Every Edit Caught.</span>
          </div>
          <div>Team MINUSZERO • Deterministic SHA-256 FS1-LINK + Ed25519</div>
        </div>
      </footer>
    </div>
  );
}
