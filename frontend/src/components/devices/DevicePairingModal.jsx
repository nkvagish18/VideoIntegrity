import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Smartphone,
  Wifi,
  X,
} from 'lucide-react';
import { createPairingSession, getDeviceNetworkInfo } from '../../services/api';
import { socketService } from '../../services/socket';
import { FS_TRANSITIONS, fsScaleReveal } from '../ui/CommandSurface';
import { StatusIndicator } from '../ui/DashboardPrimitives';

const PAIRING_FLOW_STEPS = [
  { id: 1, title: 'Temporary Session', desc: 'Generate ephemeral token' },
  { id: 2, title: 'Display QR', desc: 'Render isolated QR code' },
  { id: 3, title: 'Scan QR', desc: 'Scan with mobile device' },
  { id: 4, title: 'Secure Page', desc: 'Open HTTPS camera route' },
  { id: 5, title: 'Camera Access', desc: 'Grant browser permission' },
  { id: 6, title: 'WebRTC Link', desc: 'Establish media peer link' },
  { id: 7, title: 'Live in Wall', desc: 'Display stream simultaneously' },
];

export default function DevicePairingModal({
  isOpen,
  onClose,
  onDevicePaired,
  defaultDeviceName = 'Phone 1',
}) {
  const reducedMotion = useReducedMotion();
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState(null);
  const [networkInfo, setNetworkInfo] = useState(null);
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [selectedOrigin, setSelectedOrigin] = useState('');
  const [ttlSeconds] = useState(300);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [timeLeft, setTimeLeft] = useState(null);
  const [pairedDevice, setPairedDevice] = useState(null);
  const [liveDeviceStatus, setLiveDeviceStatus] = useState(null);
  const canvasRef = useRef(null);

  const initSession = useCallback(
    async ({ nameOverride = null, originOverride = null, ttlOverride = null } = {}) => {
      try {
        setLoading(true);
        setError(null);
        setPairedDevice(null);
        setLiveDeviceStatus(null);
        setTimeLeft(null);

        let net = networkInfo;
        if (!net) {
          try {
            net = await getDeviceNetworkInfo();
            setNetworkInfo(net);
            if (!selectedOrigin && net?.recommended_pairing_origin) {
              setSelectedOrigin(net.recommended_pairing_origin);
            }
          } catch (netErr) {
            console.warn('Network discovery warning:', netErr);
          }
        }

        const effName = (nameOverride !== null ? nameOverride : deviceName) || 'Mobile Camera';
        const effOrigin =
          originOverride !== null ? originOverride : selectedOrigin || net?.recommended_pairing_origin || null;
        const effTtl = ttlOverride !== null ? ttlOverride : ttlSeconds;

        const res = await createPairingSession(effName, {
          ttlSeconds: effTtl,
          originOverride: effOrigin,
        });
        setSession(res);

        // Only populate expiry countdown when actual backend expiry metadata exists
        if (typeof res?.expires_in_sec === 'number' && res.expires_in_sec > 0) {
          setTimeLeft(Math.floor(res.expires_in_sec));
        } else if (res?.expires_at) {
          const parsed = Date.parse(res.expires_at);
          if (Number.isFinite(parsed)) {
            setTimeLeft(Math.max(0, Math.floor((parsed - Date.now()) / 1000)));
          }
        }
      } catch (err) {
        setError(err.message || 'Failed to generate temporary pairing session.');
      } finally {
        setLoading(false);
      }
    },
    [deviceName, networkInfo, selectedOrigin, ttlSeconds]
  );

  useEffect(() => {
    if (isOpen) {
      setDeviceName(defaultDeviceName);
      setNetworkInfo(null);
      setSelectedOrigin('');
      initSession({ nameOverride: defaultDeviceName, originOverride: '' });
    } else {
      setSession(null);
      setPairedDevice(null);
      setLiveDeviceStatus(null);
      setTimeLeft(null);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, defaultDeviceName]);

  // Close cleanly on Escape key
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Listen in real time for the phone scanning & completing pairing or updating WebRTC/camera state
  useEffect(() => {
    if (!isOpen || !session?.device_id) return undefined;
    const unsubPaired = socketService.subscribe('device_paired', (payload) => {
      if (
        payload?.device_id === session.device_id ||
        (session.token && payload?.token === session.token)
      ) {
        setPairedDevice(payload);
        setLiveDeviceStatus(payload.status || 'paired');
        onDevicePaired?.(payload);
      }
    });

    const unsubState = socketService.subscribe('device_state_updated', (payload) => {
      if (payload?.device_id === session.device_id) {
        setLiveDeviceStatus(payload.status || null);
      }
    });

    return () => {
      unsubPaired();
      unsubState();
    };
  }, [isOpen, session?.device_id, session?.token, onDevicePaired]);

  // Live countdown timer strictly when actual expiry seconds were provided by backend
  useEffect(() => {
    if (!isOpen || !session || pairedDevice || timeLeft === null || timeLeft <= 0) return undefined;
    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isOpen, session, pairedDevice, timeLeft]);

  // Render high-contrast QR Code onto canvas
  useEffect(() => {
    if (!session?.pairing_url || !canvasRef.current || (timeLeft !== null && timeLeft <= 0) || pairedDevice) {
      return;
    }
    QRCode.toCanvas(
      canvasRef.current,
      session.pairing_url,
      {
        width: 224,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0B0D12',
          light: '#FFFFFF',
        },
      },
      (err) => {
        if (err) console.error('QR rendering error:', err);
      }
    );
  }, [session?.pairing_url, timeLeft, pairedDevice]);

  const copyUrl = async () => {
    if (!session?.pairing_url) return;
    try {
      await navigator.clipboard.writeText(session.pairing_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  // Derive truthful 7-step progress indicator
  const completedStepCount = useMemo(() => {
    if (error || loading || !session) return 0;
    if (!pairedDevice) return 2; // Steps 1 & 2 complete (session generated + QR displayed)
    const st = String(liveDeviceStatus || '').toLowerCase();
    if (st === 'streaming') return 7;
    if (st === 'connected' || st === 'reconnecting') return 6;
    if (st === 'permission_denied' || st === 'camera_error') return 4;
    return 4; // Paired & mobile page opened
  }, [error, loading, session, pairedDevice, liveDeviceStatus]);

  if (!isOpen) return null;

  const hasExpiry = timeLeft !== null;
  const isExpired = Boolean(session && hasExpiry && timeLeft <= 0 && !pairedDevice);
  const minutes = hasExpiry ? Math.floor(timeLeft / 60) : 0;
  const seconds = hasExpiry ? timeLeft % 60 : 0;
  const formattedTime = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  const isHttpsUrl = Boolean(session?.pairing_url?.startsWith('https://'));
  const isLoopbackUrl = /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(session?.pairing_url || '');

  let pairingStatusBadge = { label: 'AWAITING QR SCAN', tone: 'cyan', pulse: true };
  if (loading) {
    pairingStatusBadge = { label: 'GENERATING TOKEN', tone: 'blue', pulse: true };
  } else if (error) {
    pairingStatusBadge = { label: 'CONNECTION ERROR', tone: 'red', pulse: false };
  } else if (isExpired) {
    pairingStatusBadge = { label: 'TOKEN EXPIRED', tone: 'amber', pulse: false };
  } else if (pairedDevice) {
    const st = String(liveDeviceStatus || '').toLowerCase();
    if (st === 'streaming') {
      pairingStatusBadge = { label: 'STREAMING IN WALL', tone: 'green', pulse: true };
    } else if (st === 'permission_denied' || st === 'camera_error') {
      pairingStatusBadge = { label: st === 'permission_denied' ? 'PERMISSION DENIED' : 'CAMERA ERROR', tone: 'red', pulse: false };
    } else {
      pairingStatusBadge = { label: 'PAIRED · CONNECTING WEBRTC', tone: 'blue', pulse: true };
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fs-pairing-title"
    >
      <motion.div
        variants={fsScaleReveal}
        initial={reducedMotion ? false : 'hidden'}
        animate="visible"
        transition={FS_TRANSITIONS.fast}
        className="relative w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border"
        style={{
          backgroundColor: 'var(--fs-surface)',
          borderColor: 'var(--fs-border-strong)',
          boxShadow: 'var(--fs-shadow-elevated)',
          color: 'var(--fs-text)',
        }}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b fs-divider"
          style={{ backgroundColor: 'var(--fs-surface-2)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--fs-accent-soft)',
                borderColor: 'var(--fs-glass-border)',
              }}
            >
              <Smartphone className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
            </div>
            <div className="min-w-0">
              <h3 id="fs-pairing-title" className="text-base font-bold font-display truncate">
                Connect Mobile Camera Source
              </h3>
              <p className="text-[11px] font-mono fs-text-muted truncate">
                Ephemeral QR token &rarr; HTTPS camera permission &rarr; WebRTC peer stream
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <StatusIndicator
              label={pairingStatusBadge.label}
              tone={pairingStatusBadge.tone}
              pulse={pairingStatusBadge.pulse}
              size="xs"
            />
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-text)] transition-colors"
              aria-label="Close pairing dialog"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 space-y-5">
          {/* 7-Step Visual Pairing Pipeline */}
          <div
            className="rounded-2xl border p-3.5 space-y-2.5"
            style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
          >
            <div className="text-[10px] font-mono uppercase tracking-wider fs-text-muted font-semibold">
              Pairing &amp; Stream Acquisition Flow (7 Stages)
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {PAIRING_FLOW_STEPS.map((st) => {
                const done = st.id <= completedStepCount;
                const current = st.id === completedStepCount + 1 && !error && !isExpired;
                return (
                  <div
                    key={st.id}
                    className="rounded-xl border p-2 text-left transition-colors"
                    style={{
                      backgroundColor: done
                        ? 'var(--fs-success-bg)'
                        : current
                        ? 'var(--fs-accent-soft)'
                        : 'var(--fs-surface)',
                      borderColor: done
                        ? 'var(--fs-success-border)'
                        : current
                        ? 'var(--fs-glass-border)'
                        : 'var(--fs-border)',
                    }}
                  >
                    <div
                      className="text-[10px] font-mono font-bold flex items-center justify-between"
                      style={{
                        color: done
                          ? 'var(--fs-green)'
                          : current
                          ? 'var(--fs-cyan)'
                          : 'var(--fs-text-subtle)',
                      }}
                    >
                      <span>0{st.id}</span>
                      {done && <Check className="w-3 h-3" />}
                    </div>
                    <div className="text-[11px] font-semibold mt-0.5 leading-tight">{st.title}</div>
                    <div className="text-[9px] fs-text-muted leading-snug mt-0.5">{st.desc}</div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Device Label & Host LAN Origin Controls */}
          {!pairedDevice && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="fs-pair-name" className="text-[11px] font-mono fs-text-muted">
                    Device Name
                  </label>
                  <div className="flex items-center gap-1">
                    {['Phone 1', 'Phone 2'].map((slot) => (
                      <button
                        key={slot}
                        type="button"
                        onClick={() => {
                          setDeviceName(slot);
                          initSession({ nameOverride: slot, originOverride: selectedOrigin });
                        }}
                        disabled={loading}
                        className="px-2 py-0.5 rounded-md border text-[10px] font-mono font-bold transition hover:brightness-110 disabled:opacity-50"
                        style={{
                          borderColor:
                            deviceName === slot ? 'var(--fs-cyan)' : 'var(--fs-border)',
                          backgroundColor:
                            deviceName === slot ? 'var(--fs-cyan-glow)' : 'var(--fs-surface-2)',
                          color: deviceName === slot ? 'var(--fs-cyan)' : 'var(--fs-text-muted)',
                        }}
                      >
                        {slot}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  id="fs-pair-name"
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="e.g. Phone 1 (Angle A)"
                  className="w-full fs-input"
                />
              </div>
              <div>
                <label htmlFor="fs-pair-origin" className="text-[11px] font-mono fs-text-muted block mb-1.5">
                  Host LAN HTTPS Origin (Wi-Fi IP)
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="fs-pair-origin"
                    type="text"
                    list="frameseal-lan-origins"
                    value={selectedOrigin}
                    onChange={(e) => setSelectedOrigin(e.target.value)}
                    placeholder="https://192.168.x.x:5173"
                    className="flex-1 fs-input"
                  />
                  <datalist id="frameseal-lan-origins">
                    {(networkInfo?.detected_lan_ips || []).map((ip) => (
                      <option key={ip} value={`https://${ip}:${networkInfo?.frontend_port || 5173}`} />
                    ))}
                  </datalist>
                  <button
                    type="button"
                    onClick={() => initSession({ nameOverride: deviceName, originOverride: selectedOrigin })}
                    disabled={loading}
                    className="px-3 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] shrink-0 transition hover:brightness-110 disabled:opacity-50"
                    style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                    title="Regenerate QR code with updated label or LAN origin"
                    aria-label="Regenerate QR code"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Network & HTTPS Security Warning if non-HTTPS or localhost */}
          {(!isHttpsUrl || isLoopbackUrl || networkInfo?.warning) && !loading && !pairedDevice && (
            <div className="fs-alert-warning p-3.5 text-[11px] font-mono flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--fs-amber)' }} />
              <div className="space-y-1">
                {isLoopbackUrl && (
                  <p className="font-semibold">
                    URL points to localhost/127.0.0.1 — phones cannot reach host loopback. Select your host Wi-Fi LAN IP above.
                  </p>
                )}
                {!isHttpsUrl && (
                  <p className="font-semibold">
                    HTTPS is required for mobile browser camera capture (getUserMedia fails over plain HTTP LAN IPs).
                  </p>
                )}
                {networkInfo?.warning && <p>{networkInfo.warning}</p>}
              </div>
            </div>
          )}

          {loading ? (
            <div
              className="flex flex-col items-center justify-center py-12 space-y-3 rounded-2xl border"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              <RefreshCw className="w-7 h-7 animate-spin" style={{ color: 'var(--fs-cyan)' }} />
              <p className="text-xs font-mono fs-text-muted">Generating isolated temporary pairing session...</p>
            </div>
          ) : error ? (
            <div className="fs-alert-danger p-5 text-center space-y-3 font-mono">
              <AlertTriangle className="w-8 h-8 mx-auto" style={{ color: 'var(--fs-red)' }} />
              <div className="text-sm font-bold">Pairing Session Error</div>
              <p className="text-xs opacity-90">{error}</p>
              <button
                type="button"
                onClick={() => initSession()}
                className="px-4 py-2 text-xs font-bold text-white rounded-xl transition hover:brightness-110"
                style={{ backgroundColor: 'var(--fs-red)' }}
              >
                Retry Session Creation
              </button>
            </div>
          ) : pairedDevice ? (
            <div
              className="flex flex-col items-center justify-center py-8 px-4 text-center space-y-4 rounded-2xl border"
              style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
            >
              <div
                className="p-4 rounded-2xl border"
                style={{
                  backgroundColor: 'var(--fs-success-bg)',
                  borderColor: 'var(--fs-success-border)',
                  color: 'var(--fs-green)',
                }}
              >
                <CheckCircle2 className="w-10 h-10" />
              </div>
              <div className="space-y-1">
                <h4 className="text-lg font-bold font-display">
                  {pairedDevice.device_name || deviceName} Paired
                </h4>
                <p className="text-xs font-mono fs-text-muted">
                  Source ID: {pairedDevice.source_id || pairedDevice.device_id} · Channel: {pairedDevice.channel_id}
                </p>
                <p className="text-xs fs-text-muted pt-1">
                  {liveDeviceStatus === 'streaming'
                    ? 'WebRTC media track active and visible in Multi-Device Wall.'
                    : liveDeviceStatus === 'permission_denied' || liveDeviceStatus === 'camera_error'
                    ? 'Mobile device reported a camera access error. Check phone browser permissions.'
                    : 'Allow camera permission on the phone to start the WebRTC video stream.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextNum = /\d+/.test(deviceName)
                      ? deviceName.replace(/\d+/, (n) => String(Number(n) + 1))
                      : `${deviceName} #2`;
                    setDeviceName(nextNum);
                    initSession({ nameOverride: nextNum });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-mono font-semibold rounded-xl border transition-colors"
                  style={{
                    backgroundColor: 'var(--fs-surface)',
                    borderColor: 'var(--fs-border-strong)',
                  }}
                >
                  <Plus className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                  <span>Pair Another Phone</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-5 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110"
                  style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                >
                  Display Source in Wall
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* QR Code Container */}
              <div
                className="flex flex-col items-center justify-center p-5 rounded-2xl border"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                {isExpired ? (
                  <div className="py-8 text-center space-y-3">
                    <AlertTriangle className="w-10 h-10 mx-auto" style={{ color: 'var(--fs-amber)' }} />
                    <div className="text-sm font-display font-bold">Pairing Token Expired</div>
                    <p className="text-xs fs-text-muted max-w-xs">
                      For session isolation, un-scanned pairing tokens expire automatically. Generate a fresh QR code to continue.
                    </p>
                    <button
                      type="button"
                      onClick={() => initSession()}
                      className="px-4 py-2 text-xs font-mono font-bold rounded-xl text-white dark:text-[#0B0D12] transition hover:brightness-110"
                      style={{ backgroundImage: 'linear-gradient(110deg, var(--fs-cyan), var(--fs-blue))' }}
                    >
                      Generate Fresh QR Code
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="p-3 bg-white rounded-2xl border-2 shadow-xl" style={{ borderColor: 'var(--fs-cyan)' }}>
                      <canvas ref={canvasRef} className="rounded-lg block" />
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-3 mt-4 text-xs font-mono">
                      <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--fs-cyan)' }}>
                        <Wifi className="w-3.5 h-3.5" />
                        <span>Ready for mobile scan</span>
                      </span>
                      {hasExpiry && (
                        <span className="fs-text-muted">
                          Expires in <strong style={{ color: 'var(--fs-amber)' }}>{formattedTime}</strong>
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2 text-[10px] font-mono fs-text-muted">
                      <span>Device: {session?.device_id}</span>
                      <span>&middot;</span>
                      <span>Source: {session?.source_id || 'isolated'}</span>
                      <span>&middot;</span>
                      <span className="inline-flex items-center gap-1">
                        <Lock className="w-3 h-3" style={{ color: 'var(--fs-green)' }} />
                        <span>{isHttpsUrl ? 'HTTPS TLS' : 'HTTP'}</span>
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Copy Pairing URL & Direct Link */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono fs-text-muted">
                  <span>Mobile Pairing URL (Scan or Open on Phone)</span>
                  {networkInfo?.ca_download_path && (
                    <a
                      href={networkInfo.ca_download_path}
                      className="inline-flex items-center gap-1 hover:underline"
                      style={{ color: 'var(--fs-cyan)' }}
                    >
                      <Download className="w-3 h-3" />
                      <span>Download Dev CA Cert (Optional LAN Trust)</span>
                    </a>
                  )}
                </div>
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={session?.pairing_url || ''}
                    aria-label="Mobile pairing URL"
                    className="flex-1 min-w-0 fs-input"
                  />
                  <button
                    type="button"
                    onClick={copyUrl}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-mono font-semibold rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors shrink-0 fs-touch-target"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
                        <span style={{ color: 'var(--fs-green)' }}>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Pairing URL</span>
                      </>
                    )}
                  </button>
                  <a
                    href={session?.pairing_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-2.5 rounded-xl fs-surface-2 fs-text-muted hover:text-[var(--fs-cyan)] transition-colors fs-touch-target flex items-center justify-center shrink-0"
                    title="Open secure mobile camera route in new tab"
                    aria-label="Open mobile pairing URL"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>
              </div>

              {/* Clear Security Guidance */}
              <div
                className="flex items-start gap-2.5 p-3.5 text-[11px] rounded-2xl border fs-text-muted"
                style={{ backgroundColor: 'var(--fs-surface-2)', borderColor: 'var(--fs-border)' }}
              >
                <Shield className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--fs-green)' }} />
                <div className="space-y-1 leading-relaxed">
                  <p>
                    <strong style={{ color: 'var(--fs-text)' }}>Cryptographic Session Isolation:</strong>{' '}
                    Each QR embeds only a short-lived, single-use pairing token (<code className="font-mono">?token=...</code>). After claiming, the phone receives a scoped reconnect token and independent FS1-LINK source chain — zero permanent credentials leave the host.
                  </p>
                  {networkInfo?.secondary_viewer_url && (
                    <div className="inline-flex items-center gap-2 flex-wrap font-mono">
                      <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--fs-blue)' }} />
                      <span>Secondary Observer (Laptop 2 Read-Only):</span>
                      <span className="px-2 py-0.5 rounded bg-black/10 dark:bg-white/10">
                        Use &ldquo;Mint &amp; Copy Observer Invite&rdquo; in Multi-Device Wall for a short-lived authorized Laptop 2 URL (no long-lived credentials in query URLs).
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </motion.div>
    </div>
  );
}
