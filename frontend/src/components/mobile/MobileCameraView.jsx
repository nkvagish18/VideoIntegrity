import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  FlipHorizontal,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sun,
  VideoOff,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  completePairing,
  disconnectDevice,
  ingestDeviceFrame,
  reconnectDevice,
  sendDeviceHeartbeat,
  updateDeviceState,
} from '../../services/api';
import { WebRTCConnection } from '../../services/webrtc';

function getSessionStorageKey(token) {
  return `frameseal_mobile_session_${token}`;
}

function classifyCameraError(err) {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return {
      status: 'camera_error',
      title: 'HTTPS Required for Phone Camera',
      message:
        'Mobile browsers block camera access (getUserMedia) on plain http:// LAN IPs. Open the https:// pairing URL shown in Device Manager.',
    };
  }
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      status: 'permission_denied',
      title: 'Camera Permission Denied',
      message:
        'Camera permission was blocked. Enable Camera access in your browser site settings (tap the Lock/AA icon in the address bar) and tap Retry.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      status: 'camera_error',
      title: 'No Camera Detected',
      message: 'No usable video camera was found on this device.',
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      status: 'camera_error',
      title: 'Camera Already In Use',
      message: 'The camera hardware is currently locked by another app or tab. Close other camera apps and tap Retry.',
    };
  }
  return {
    status: 'camera_error',
    title: 'Camera Unavailable',
    message: err?.message || 'Unable to start mobile camera capture.',
  };
}

export default function MobileCameraView({ token, onExit }) {
  const [status, setStatus] = useState('initializing');
  // 'initializing' | 'requesting_camera' | 'streaming' | 'paused' | 'permission_denied' | 'error' | 'reconnecting' | 'disconnected'
  const [deviceInfo, setDeviceInfo] = useState(null);
  const [errorDetails, setErrorDetails] = useState({ title: '', message: '' });
  const [facingMode, setFacingMode] = useState('environment');
  const [cameras, setCameras] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [sealedCount, setSealedCount] = useState(0);
  const [lastHash, setLastHash] = useState(null);
  const [lastChainHash, setLastChainHash] = useState(null);
  const [webrtcState, setWebrtcState] = useState('connecting');
  const [viewerCount, setViewerCount] = useState(0);
  const [videoFlowing, setVideoFlowing] = useState(false);
  const [cameraPermissionState, setCameraPermissionState] = useState('pending'); // 'pending' | 'granted' | 'denied' | 'error'
  const [wakeLockState, setWakeLockState] = useState(() =>
    typeof navigator !== 'undefined' && 'wakeLock' in navigator ? 'released' : 'unsupported'
  );
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [hostUnreachable, setHostUnreachable] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(null);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const webrtcRef = useRef(null);
  const wakeLockRef = useRef(null);
  const deviceInfoRef = useRef(null);
  const statusRef = useRef(status);
  const facingRef = useRef(facingMode);
  const webrtcStateRef = useRef(webrtcState);
  const hostUnreachableRef = useRef(false);
  const sealedCountRef = useRef(0);
  const clientSeqRef = useRef(0);
  const netFailStreakRef = useRef(0);
  const sampleIntervalRef = useRef(null);
  const heartbeatIntervalRef = useRef(null);
  const unmountedRef = useRef(false);

  statusRef.current = status;
  facingRef.current = facingMode;
  webrtcStateRef.current = webrtcState;
  hostUnreachableRef.current = hostUnreachable;

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      setWakeLockState('unsupported');
      return;
    }
    try {
      if (wakeLockRef.current) return;
      const sentinel = await navigator.wakeLock.request('screen');
      wakeLockRef.current = sentinel;
      setWakeLockState('active');
      sentinel.addEventListener?.('release', () => {
        if (wakeLockRef.current === sentinel) {
          wakeLockRef.current = null;
        }
        if (!unmountedRef.current) {
          setWakeLockState('released');
        }
      });
    } catch {
      setWakeLockState('released');
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch {
        // Ignore release race
      }
      wakeLockRef.current = null;
    }
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      setWakeLockState('released');
    }
  }, []);

  const stopLoops = useCallback(() => {
    if (sampleIntervalRef.current) {
      clearInterval(sampleIntervalRef.current);
      sampleIntervalRef.current = null;
    }
    if (heartbeatIntervalRef.current) {
      clearInterval(heartbeatIntervalRef.current);
      heartbeatIntervalRef.current = null;
    }
  }, []);

  const stopCameraTracks = useCallback(() => {
    setVideoFlowing(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.onmute = null;
        t.onunmute = null;
        t.stop();
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const reportDeviceState = useCallback(async (dev, nextStatus, extra = {}) => {
    if (!dev?.device_id) return;
    try {
      await updateDeviceState(dev.device_id, {
        status: nextStatus,
        reconnectToken: dev.reconnect_token || null,
        sessionId: dev.session_id || null,
        cameraFacing: extra.cameraFacing || facingRef.current,
        webrtcState: extra.webrtcState || null,
        lastError: extra.lastError || null,
        availableCameras: extra.availableCameras || null,
      });
      setHostUnreachable(false);
      netFailStreakRef.current = 0;
    } catch (err) {
      if (err?.status === 0 || err?.code === 'NETWORK_ERROR') {
        setHostUnreachable(true);
      }
      console.debug('Device state sync warning:', err.message);
    }
  }, []);

  const startCaptureLoops = useCallback(
    (dev) => {
      stopLoops();
      if (!dev?.device_id) return;

      // Capture & cryptographically seal a forensic JPEG snapshot every 1000ms while video flows (never sent over WS)
      sampleIntervalRef.current = setInterval(async () => {
        if (
          unmountedRef.current ||
          !videoRef.current ||
          !canvasRef.current ||
          statusRef.current !== 'streaming'
        ) {
          return;
        }
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video.videoWidth === 0 || video.videoHeight === 0 || video.readyState < 2) return;

        canvas.width = Math.min(640, video.videoWidth);
        canvas.height = Math.round((canvas.width / video.videoWidth) * video.videoHeight);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const b64 = canvas.toDataURL('image/jpeg', 0.85);
        clientSeqRef.current += 1;
        const seqToSend = clientSeqRef.current;
        if (typeof sessionStorage !== 'undefined' && token) {
          sessionStorage.setItem(`frameseal_seq_${token}`, String(seqToSend));
        }

        try {
          const res = await ingestDeviceFrame(dev.device_id, b64, {
            sessionId: dev.session_id,
            reconnectToken: dev.reconnect_token || null,
            clientSeq: seqToSend,
            fps: 1.0,
          });
          netFailStreakRef.current = 0;
          setHostUnreachable(false);
          sealedCountRef.current = res.source_total_frames || sealedCountRef.current + 1;
          setSealedCount(sealedCountRef.current);
          setLastHash(res.frame_hash);
          setLastChainHash(res.source_chain_hash || res.chain_hash || null);
        } catch (err) {
          console.warn('Frame ingest warning:', err.message);
          if (err.status === 0 || err.code === 'NETWORK_ERROR') {
            netFailStreakRef.current += 1;
            setHostUnreachable(true);
            if (netFailStreakRef.current >= 3 && statusRef.current === 'streaming') {
              setStatus('reconnecting');
            }
          } else if (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 410) {
            setStatus('error');
            setErrorDetails({
              title: 'Session Ended',
              message: err.message || 'This pairing session is no longer active on Host Laptop 1.',
            });
            stopLoops();
            stopCameraTracks();
            releaseWakeLock();
          }
        }
      }, 1000);

      // Keep session & heartbeat alive while connected/paused and detect host outages cleanly
      heartbeatIntervalRef.current = setInterval(async () => {
        if (unmountedRef.current || statusRef.current === 'disconnected') return;
        try {
          await sendDeviceHeartbeat(dev.device_id, {
            fps: statusRef.current === 'streaming' ? 1.0 : 0.0,
            frameCount: sealedCountRef.current,
            reconnectToken: dev.reconnect_token || null,
          });
          if (hostUnreachableRef.current || statusRef.current === 'reconnecting') {
            setHostUnreachable(false);
            hostUnreachableRef.current = false;
            netFailStreakRef.current = 0;
            if (streamRef.current && dev.reconnect_token) {
              await reconnectDevice(dev.device_id, dev.reconnect_token).catch(() => {});
              setStatus('streaming');
              webrtcRef.current?.reconnect();
              await reportDeviceState(dev, 'streaming');
            }
          }
        } catch (err) {
          if (err?.status === 0 || err?.code === 'NETWORK_ERROR') {
            setHostUnreachable(true);
            hostUnreachableRef.current = true;
          } else if (err?.status === 401 || err?.status === 403 || err?.status === 409 || err?.status === 404 || err?.status === 410) {
            setStatus('disconnected');
            stopLoops();
            stopCameraTracks();
            releaseWakeLock();
          }
        }
      }, 3000);
    },
    [releaseWakeLock, reportDeviceState, stopCameraTracks, stopLoops, token]
  );

  const ensureWebRTC = useCallback(
    (dev, stream) => {
      if (webrtcRef.current) {
        webrtcRef.current.updateLocalStream(stream);
        webrtcRef.current.setPaused(false);
        return;
      }

      webrtcRef.current = new WebRTCConnection({
        channelId: dev.channel_id,
        role: 'sender',
        token: dev.reconnect_token || token,
        localStream: stream,
        onStateChange: (state) => {
          setWebrtcState(state);
          if (state === 'session_closed') {
            stopLoops();
            stopCameraTracks();
            releaseWakeLock();
            if (typeof sessionStorage !== 'undefined') {
              sessionStorage.removeItem(getSessionStorageKey(token));
            }
            setStatus('disconnected');
            return;
          }
          const activeDev = deviceInfoRef.current;
          if (
            activeDev &&
            (state === 'connected' || state === 'reconnecting' || state === 'failed' || state === 'signaling_connected')
          ) {
            reportDeviceState(activeDev, statusRef.current === 'streaming' ? 'streaming' : 'connected', {
              webrtcState: state,
            });
          }
        },
        onViewerCountChange: (count) => setViewerCount(count),
        onCommand: (cmd) => {
          if (cmd.command === 'stop') {
            pauseCameraRef.current?.();
          } else if (cmd.command === 'start') {
            resumeCameraRef.current?.();
          } else if (cmd.command === 'switch_camera') {
            toggleCameraRef.current?.();
          }
        },
        onError: (err) => console.debug('Mobile WebRTC notice:', err.message),
      });
    },
    [releaseWakeLock, reportDeviceState, stopCameraTracks, stopLoops, token]
  );

  const openCamera = useCallback(
    async ({ mode = facingRef.current, camDeviceId = '', dev = deviceInfoRef.current } = {}) => {
      if (!dev) return;
      try {
        if (typeof window !== 'undefined' && (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)) {
          const info = classifyCameraError(null);
          setCameraPermissionState('error');
          setStatus('error');
          setErrorDetails(info);
          await reportDeviceState(dev, info.status, { lastError: info.message });
          return;
        }

        setStatus('requesting_camera');
        stopCameraTracks();

        const videoConstraints = camDeviceId
          ? { deviceId: { exact: camDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { facingMode: { ideal: mode }, width: { ideal: 1280 }, height: { ideal: 720 } };

        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
        } catch (constraintErr) {
          if (constraintErr?.name === 'OverconstrainedError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw constraintErr;
          }
        }

        if (unmountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        setCameraPermissionState('granted');
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }

        const track = stream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            if (unmountedRef.current || statusRef.current === 'paused' || statusRef.current === 'disconnected') {
              return;
            }
            setVideoFlowing(false);
            setStatus('reconnecting');
            reportDeviceState(dev, 'reconnecting', {
              lastError: 'Camera track interrupted (screen lock or OS camera switch)',
            });
          };
          track.onmute = () => {
            if (!unmountedRef.current) setVideoFlowing(false);
          };
          track.onunmute = () => {
            if (!unmountedRef.current && statusRef.current === 'streaming') {
              setVideoFlowing(true);
            }
          };
        }

        const trackSettings = track?.getSettings?.() || {};
        const actualDeviceId = trackSettings.deviceId || camDeviceId || '';
        const detectedFacing = trackSettings.facingMode || mode;
        setFacingMode(detectedFacing);
        if (actualDeviceId) setSelectedDeviceId(actualDeviceId);

        let camList = [];
        if (navigator.mediaDevices?.enumerateDevices) {
          try {
            const all = await navigator.mediaDevices.enumerateDevices();
            camList = all
              .filter((d) => d.kind === 'videoinput')
              .map((d, idx) => ({
                deviceId: d.deviceId,
                label: d.label || `Camera ${idx + 1}`,
              }));
            setCameras(camList);
          } catch {}
        }

        ensureWebRTC(dev, stream);
        setStatus('streaming');
        setErrorDetails({ title: '', message: '' });
        acquireWakeLock();
        startCaptureLoops(dev);
        await reportDeviceState(dev, 'streaming', {
          cameraFacing: detectedFacing,
          availableCameras: camList,
          webrtcState: webrtcStateRef.current,
        });
      } catch (err) {
        const info = classifyCameraError(err);
        setCameraPermissionState(info.status === 'permission_denied' ? 'denied' : 'error');
        setStatus(info.status === 'permission_denied' ? 'permission_denied' : 'error');
        setErrorDetails(info);
        await reportDeviceState(dev, info.status, { lastError: info.message });
      }
    },
    [acquireWakeLock, ensureWebRTC, reportDeviceState, startCaptureLoops, stopCameraTracks]
  );

  const pauseCamera = useCallback(async () => {
    const dev = deviceInfoRef.current;
    stopCameraTracks();
    await releaseWakeLock();
    if (webrtcRef.current) {
      webrtcRef.current.setPaused(true);
    }
    setStatus('paused');
    await reportDeviceState(dev, 'paused');
  }, [releaseWakeLock, reportDeviceState, stopCameraTracks]);

  const resumeCamera = useCallback(async () => {
    await openCamera({ mode: facingRef.current, camDeviceId: selectedDeviceId });
  }, [openCamera, selectedDeviceId]);

  const toggleCamera = useCallback(async () => {
    const dev = deviceInfoRef.current;
    if (!dev) return;
    if (cameras.length > 1) {
      const idx = cameras.findIndex((c) => c.deviceId === selectedDeviceId);
      const nextCam = cameras[(idx + 1) % cameras.length];
      setSelectedDeviceId(nextCam.deviceId);
      await openCamera({ camDeviceId: nextCam.deviceId, mode: facingRef.current, dev });
    } else {
      const nextMode = facingRef.current === 'environment' ? 'user' : 'environment';
      setFacingMode(nextMode);
      await openCamera({ mode: nextMode, dev });
    }
  }, [cameras, openCamera, selectedDeviceId]);

  const pauseCameraRef = useRef(pauseCamera);
  const resumeCameraRef = useRef(resumeCamera);
  const toggleCameraRef = useRef(toggleCamera);
  pauseCameraRef.current = pauseCamera;
  resumeCameraRef.current = resumeCamera;
  toggleCameraRef.current = toggleCamera;

  // Initial pairing or automatic session reconnect on page reload
  useEffect(() => {
    unmountedRef.current = false;
    let active = true;

    async function bootstrapPairing() {
      if (!token) {
        setStatus('error');
        setErrorDetails({
          title: 'Missing Pairing Token',
          message: 'Open Multi-Device Wall on Laptop 1 and scan a valid FrameSeal QR code.',
        });
        return;
      }

      const clientInfo = {
        userAgent: navigator.userAgent,
        platform: navigator.platform || 'mobile',
        screen: `${window.innerWidth}x${window.innerHeight}`,
        secureContext: window.isSecureContext,
      };

      try {
        setStatus('initializing');
        const storageKey = getSessionStorageKey(token);
        let sessionData = null;

        const cachedRaw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(storageKey) : null;
        if (cachedRaw) {
          try {
            const cached = JSON.parse(cachedRaw);
            if (cached?.device_id && cached?.reconnect_token) {
              const rec = await reconnectDevice(cached.device_id, cached.reconnect_token, {
                deviceName: cached.device_name,
                clientInfo,
              });
              sessionData = { ...rec, reconnect_token: cached.reconnect_token, token };
            }
          } catch (recErr) {
            if (typeof sessionStorage !== 'undefined') {
              sessionStorage.removeItem(storageKey);
            }
            if (recErr.status === 410) {
              throw recErr;
            }
          }
        }

        if (!sessionData) {
          sessionData = await completePairing(token, null, clientInfo, facingRef.current);
          if (typeof sessionStorage !== 'undefined' && sessionData?.reconnect_token) {
            sessionStorage.setItem(
              storageKey,
              JSON.stringify({
                device_id: sessionData.device_id,
                source_id: sessionData.source_id,
                device_name: sessionData.device_name,
                channel_id: sessionData.channel_id,
                session_id: sessionData.session_id,
                reconnect_token: sessionData.reconnect_token,
                session_expires_at: sessionData.session_expires_at,
              })
            );
          }
        }

        if (!active) return;
        deviceInfoRef.current = sessionData;
        setDeviceInfo(sessionData);
        if (typeof sessionStorage !== 'undefined') {
          const savedSeq = Number(sessionStorage.getItem(`frameseal_seq_${token}`) || '0');
          if (savedSeq > clientSeqRef.current) {
            clientSeqRef.current = savedSeq;
          }
        }

        if (sessionData.session_expires_at) {
          const rem = Math.max(
            0,
            Math.floor((new Date(sessionData.session_expires_at).getTime() - Date.now()) / 1000)
          );
          setSecondsLeft(rem);
        }

        await openCamera({ mode: facingRef.current, dev: sessionData });
      } catch (err) {
        if (!active) return;
        setStatus('error');
        setErrorDetails({
          title: 'Pairing Unavailable',
          message:
            err.message ||
            'Pairing token is invalid, expired, or already claimed. Generate a fresh QR code on Laptop 1.',
        });
      }
    }

    bootstrapPairing();

    return () => {
      active = false;
      unmountedRef.current = true;
      stopLoops();
      stopCameraTracks();
      releaseWakeLock();
      if (webrtcRef.current) {
        webrtcRef.current.close();
        webrtcRef.current = null;
      }
    };
  }, [openCamera, releaseWakeLock, stopCameraTracks, stopLoops, token]);

  // Recover wake lock + interrupted tracks when phone unlocks / tab returns visible
  useEffect(() => {
    const onVisibilityChange = async () => {
      if (document.visibilityState !== 'visible') return;
      const dev = deviceInfoRef.current;
      if (!dev) return;
      if (statusRef.current === 'streaming' || statusRef.current === 'reconnecting') {
        acquireWakeLock();
        const activeTrack = streamRef.current?.getVideoTracks?.()[0];
        if (!activeTrack || activeTrack.readyState !== 'live') {
          try {
            if (dev.reconnect_token) {
              await reconnectDevice(dev.device_id, dev.reconnect_token);
            }
            await openCamera({ mode: facingRef.current, camDeviceId: selectedDeviceId, dev });
          } catch {
            // Reconnect errors surfaced on next heartbeat/banner
          }
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [acquireWakeLock, openCamera, selectedDeviceId]);

  // Network online/offline recovery
  useEffect(() => {
    const onOffline = () => {
      setIsOnline(false);
      if (statusRef.current === 'streaming' || statusRef.current === 'paused') {
        setStatus('reconnecting');
      }
    };
    const onOnline = async () => {
      setIsOnline(true);
      const dev = deviceInfoRef.current;
      if (!dev?.device_id || !dev?.reconnect_token) return;
      try {
        await reconnectDevice(dev.device_id, dev.reconnect_token);
        setHostUnreachable(false);
        webrtcRef.current?.reconnect();
        const activeTrack = streamRef.current?.getVideoTracks?.()[0];
        if (streamRef.current && activeTrack?.readyState === 'live') {
          setStatus('streaming');
          await reportDeviceState(dev, 'streaming');
        } else {
          await openCamera({ mode: facingRef.current, camDeviceId: selectedDeviceId, dev });
        }
      } catch (err) {
        setStatus('error');
        setErrorDetails({ title: 'Reconnect Failed', message: err.message });
      }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [openCamera, reportDeviceState, selectedDeviceId]);

  // Countdown for active session TTL
  useEffect(() => {
    if (secondsLeft === null || secondsLeft <= 0 || status === 'disconnected') return undefined;
    const t = setInterval(() => {
      setSecondsLeft((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [secondsLeft, status]);

  const handleDisconnectSession = async () => {
    const dev = deviceInfoRef.current;
    stopLoops();
    stopCameraTracks();
    await releaseWakeLock();
    if (webrtcRef.current) {
      webrtcRef.current.close();
      webrtcRef.current = null;
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(getSessionStorageKey(token));
    }
    if (dev?.device_id) {
      await disconnectDevice(dev.device_id).catch(() => {});
    }
    setStatus('disconnected');
    if (onExit) onExit();
  };

  const sessionMins = secondsLeft !== null ? Math.floor(secondsLeft / 60) : null;
  const sessionSecs = secondsLeft !== null ? secondsLeft % 60 : null;
  const hasMultipleCameras = cameras.length > 1;
  const isSecureHttps = typeof window !== 'undefined' ? window.isSecureContext : true;

  const badgeStyle =
    status === 'streaming' && videoFlowing
      ? { bg: 'rgba(67,214,155,0.16)', border: 'rgba(67,214,155,0.4)', color: '#7BEAC0' }
      : status === 'streaming' || status === 'paused' || status === 'reconnecting'
      ? { bg: 'rgba(255,180,84,0.16)', border: 'rgba(255,180,84,0.4)', color: '#FFD194' }
      : { bg: 'rgba(255,83,100,0.16)', border: 'rgba(255,83,100,0.4)', color: '#FF94A0' };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0B0D12] text-[#F3F5FA] select-none min-h-[100dvh]">
      <canvas ref={canvasRef} className="hidden" />

      {/* Top Obsidian HUD Bar */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-4 py-3 bg-[#12151D]/95 border-b border-[#252C3B] backdrop-blur-sm">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-[#39D8E8]/15 border border-[#39D8E8]/35 text-[#39D8E8] shrink-0">
            <Shield className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-display font-bold tracking-wide uppercase text-[#39D8E8] truncate">
              {deviceInfo?.device_name || 'FrameSeal Mobile Node'}
            </div>
            <div className="text-[10px] text-[#9CA7B8] font-mono truncate">
              {deviceInfo?.source_id || deviceInfo?.device_id || 'Connecting...'} · Sess {deviceInfo?.session_id || '--'}
              {sessionMins !== null ? ` · TTL ${sessionMins}m${String(sessionSecs).padStart(2, '0')}s` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-mono font-bold rounded-full border"
            style={{
              backgroundColor: badgeStyle.bg,
              borderColor: badgeStyle.border,
              color: badgeStyle.color,
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-current" />
            <span>{status === 'streaming' && !videoFlowing ? 'CAMERA STARTING' : status.toUpperCase()}</span>
          </span>

          <button
            type="button"
            onClick={toggleCamera}
            disabled={status !== 'streaming' && status !== 'paused'}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#191E29] border border-[#252C3B] hover:border-[#39D8E8] disabled:opacity-40 active:scale-95 transition text-[11px] font-mono min-h-[36px]"
            title={hasMultipleCameras ? 'Switch Front / Rear Camera' : 'Toggle Camera Facing'}
          >
            <FlipHorizontal className="w-4 h-4 text-[#55A6FF]" />
            <span className="hidden sm:inline">{facingMode === 'user' ? 'Front' : 'Rear'}</span>
          </button>
        </div>
      </div>

      {/* Explicit 7-State Connection & Capture Strip */}
      <div className="px-3 py-1.5 bg-[#12151D] border-b border-[#252C3B] flex items-center gap-1.5 overflow-x-auto text-[10px] font-mono">
        <span className={`px-2 py-0.5 rounded-md border shrink-0 ${isSecureHttps ? 'border-[#43D69B]/40 text-[#43D69B]' : 'border-[#FF5364]/40 text-[#FF5364]'}`}>
          {isSecureHttps ? 'HTTPS OK' : 'NO HTTPS'}
        </span>
        <span className={`px-2 py-0.5 rounded-md border shrink-0 ${deviceInfo ? 'border-[#39D8E8]/40 text-[#39D8E8]' : 'border-[#252C3B] text-[#9CA7B8]'}`}>
          {deviceInfo ? 'PAIRED' : 'PAIRING'}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md border shrink-0 ${
            cameraPermissionState === 'granted'
              ? 'border-[#43D69B]/40 text-[#43D69B]'
              : cameraPermissionState === 'denied' || cameraPermissionState === 'error'
              ? 'border-[#FF5364]/40 text-[#FF5364]'
              : 'border-[#FFB454]/40 text-[#FFB454]'
          }`}
        >
          PERM: {cameraPermissionState.toUpperCase()}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md border shrink-0 ${
            webrtcState === 'connected' ? 'border-[#43D69B]/40 text-[#43D69B]' : 'border-[#55A6FF]/40 text-[#55A6FF]'
          }`}
        >
          WEBRTC: {String(webrtcState).toUpperCase()}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md border shrink-0 ${
            videoFlowing && status === 'streaming' ? 'border-[#43D69B]/40 text-[#43D69B]' : 'border-[#252C3B] text-[#9CA7B8]'
          }`}
        >
          VIDEO: {videoFlowing && status === 'streaming' ? 'FLOWING' : 'IDLE'}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md border shrink-0 ${
            sealedCount > 0 ? 'border-[#43D69B]/40 text-[#43D69B]' : 'border-[#252C3B] text-[#9CA7B8]'
          }`}
        >
          SEAL: {sealedCount > 0 ? `${sealedCount} FS1` : 'PENDING'}
        </span>
        <span
          className={`px-2 py-0.5 rounded-md border shrink-0 inline-flex items-center gap-1 ${
            wakeLockState === 'active'
              ? 'border-[#39D8E8]/40 text-[#39D8E8]'
              : 'border-[#252C3B] text-[#9CA7B8]'
          }`}
        >
          <Sun className="w-2.5 h-2.5" />
          <span>WAKE: {wakeLockState.toUpperCase()}</span>
        </span>
      </div>

      {/* Offline / Host Unreachable Banners */}
      {(!isOnline || hostUnreachable) && (
        <div className="px-4 py-2 bg-[#FFB454]/15 border-b border-[#FFB454]/40 text-[#FFD194] text-xs font-mono flex items-center justify-center gap-2 text-center">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>
            {!isOnline
              ? 'Wi-Fi connection dropped — automatically reconnecting once network returns.'
              : 'Host Laptop server unreachable — buffering retries until host resumes.'}
          </span>
        </div>
      )}

      {/* Main Camera Viewport */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden bg-[#0B0D12]">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onPlaying={() => setVideoFlowing(true)}
          onPause={() => setVideoFlowing(false)}
          onEmptied={() => setVideoFlowing(false)}
          className={`w-full h-full object-cover ${status === 'streaming' ? 'block' : 'hidden'}`}
        />

        {status === 'streaming' && (
          <div className="absolute inset-5 sm:inset-10 pointer-events-none border border-[#39D8E8]/25 rounded-2xl">
            <div className="absolute top-0 left-0 w-4 h-4 border-t-2 border-l-2 border-[#39D8E8] -mt-0.5 -ml-0.5" />
            <div className="absolute top-0 right-0 w-4 h-4 border-t-2 border-r-2 border-[#39D8E8] -mt-0.5 -mr-0.5" />
            <div className="absolute bottom-0 left-0 w-4 h-4 border-b-2 border-l-2 border-[#39D8E8] -mb-0.5 -ml-0.5" />
            <div className="absolute bottom-0 right-0 w-4 h-4 border-b-2 border-r-2 border-[#39D8E8] -mb-0.5 -mr-0.5" />
          </div>
        )}

        {(status === 'initializing' || status === 'requesting_camera' || status === 'reconnecting') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0D12]/90 backdrop-blur-sm p-6 text-center space-y-3">
            <RefreshCw className="w-10 h-10 text-[#39D8E8] animate-spin" />
            <h3 className="text-base font-display font-semibold">
              {status === 'reconnecting'
                ? 'Reconnecting Camera Stream...'
                : status === 'requesting_camera'
                ? 'Waiting for Camera Permission...'
                : 'Establishing Paired Session...'}
            </h3>
            <p className="text-xs text-[#9CA7B8] max-w-xs">
              {status === 'requesting_camera'
                ? 'Tap Allow when your browser prompts for camera access.'
                : 'Connecting WebRTC media peer & HTTPS FrameSeal ingestion over Wi-Fi.'}
            </p>
          </div>
        )}

        {status === 'paused' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0D12]/95 p-6 text-center space-y-4">
            <div className="p-4 rounded-full bg-[#FFB454]/15 text-[#FFB454] border border-[#FFB454]/35">
              <Pause className="w-8 h-8" />
            </div>
            <div>
              <h3 className="text-base font-display font-bold">Camera Capture Paused</h3>
              <p className="text-xs text-[#9CA7B8] mt-1 max-w-xs">
                Hardware camera stopped cleanly while preserving paired session ({deviceInfo?.source_id}).
              </p>
            </div>
            <button
              type="button"
              onClick={resumeCamera}
              className="inline-flex items-center gap-2 px-6 py-2.5 text-xs font-mono font-bold text-[#0B0D12] bg-[#43D69B] rounded-xl"
            >
              <Play className="w-4 h-4" />
              <span>Start Camera Stream</span>
            </button>
          </div>
        )}

        {(status === 'permission_denied' || status === 'error') && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0D12]/95 p-6 text-center space-y-4">
            <div className="p-3.5 rounded-full bg-[#FF5364]/15 text-[#FF5364] border border-[#FF5364]/35">
              {status === 'permission_denied' ? <Lock className="w-8 h-8" /> : <AlertTriangle className="w-8 h-8" />}
            </div>
            <div className="space-y-1.5">
              <h3 className="text-base font-display font-bold text-[#FF5364]">{errorDetails.title || 'Connection Error'}</h3>
              <p className="text-xs text-[#9CA7B8] max-w-xs leading-relaxed">{errorDetails.message}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {deviceInfo && (
                <button
                  type="button"
                  onClick={() => openCamera({ mode: facingRef.current, dev: deviceInfo })}
                  className="px-4 py-2 text-xs font-mono font-bold bg-[#43D69B] text-[#0B0D12] rounded-xl"
                >
                  Retry Camera Access
                </button>
              )}
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 text-xs font-mono font-semibold bg-[#191E29] border border-[#354057] rounded-xl"
              >
                Reload Page
              </button>
            </div>
          </div>
        )}

        {status === 'disconnected' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0D12]/95 p-6 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 text-[#43D69B]" />
            <h3 className="text-base font-display font-semibold">Session Disconnected</h3>
            <p className="text-xs text-[#9CA7B8] max-w-xs">
              Camera released cleanly and session closed on Host Device Manager. Scan a fresh QR code to pair again.
            </p>
          </div>
        )}
      </div>

      {/* Bottom Controls & Telemetry */}
      <div className="relative z-10 p-4 bg-[#12151D] border-t border-[#252C3B] space-y-3">
        {hasMultipleCameras && (status === 'streaming' || status === 'paused') && (
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[#39D8E8] shrink-0" />
            <select
              value={selectedDeviceId}
              onChange={(e) => {
                setSelectedDeviceId(e.target.value);
                openCamera({ camDeviceId: e.target.value, dev: deviceInfo });
              }}
              className="flex-1 px-3 py-2 text-xs font-mono rounded-xl bg-[#191E29] border border-[#252C3B] text-[#F3F5FA] focus:outline-none"
            >
              {cameras.map((cam) => (
                <option key={cam.deviceId} value={cam.deviceId} className="bg-[#191E29] text-[#F3F5FA]">
                  {cam.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="p-2 rounded-xl bg-[#191E29] border border-[#252C3B]">
            <div className="text-[9px] text-[#9CA7B8] uppercase tracking-wider">Frames Sealed</div>
            <div className="text-base font-bold font-mono text-[#43D69B]">{sealedCount}</div>
          </div>
          <div className="p-2 rounded-xl bg-[#191E29] border border-[#252C3B]">
            <div className="text-[9px] text-[#9CA7B8] uppercase tracking-wider">WebRTC Viewers</div>
            <div className="text-xs font-bold font-mono text-[#F3F5FA] mt-0.5 flex items-center justify-center gap-1 truncate">
              <Wifi className="w-3 h-3 text-[#39D8E8] shrink-0" />
              <span>{viewerCount}</span>
            </div>
          </div>
          <div className="p-2 rounded-xl bg-[#191E29] border border-[#252C3B]">
            <div className="text-[9px] text-[#9CA7B8] uppercase tracking-wider">Camera Lens</div>
            <div className="text-xs font-bold font-mono text-[#55A6FF] mt-0.5">
              {facingMode === 'user' ? 'Front' : 'Rear'}
            </div>
          </div>
        </div>

        {lastHash && (
          <div className="px-3 py-1.5 text-[10px] font-mono rounded-xl bg-[#0B0D12] border border-[#252C3B] text-[#9CA7B8] truncate flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 shrink-0 text-[#43D69B]">
              <ShieldCheck className="w-3 h-3" />
              <span>SHA-256:</span>
            </span>
            <span className="truncate text-[#F3F5FA]">{lastHash.slice(0, 18)}...</span>
            {lastChainHash && (
              <span className="truncate text-[#39D8E8] hidden sm:inline">Chain: {lastChainHash.slice(0, 12)}...</span>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          {status === 'streaming' ? (
            <button
              type="button"
              onClick={pauseCamera}
              className="flex items-center justify-center gap-1.5 py-3 text-xs font-mono font-bold uppercase tracking-wider text-[#FFD194] bg-[#FFB454]/15 border border-[#FFB454]/40 rounded-xl active:scale-[0.98] transition"
            >
              <Pause className="w-4 h-4" />
              <span>Stop Stream</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={resumeCamera}
              disabled={!deviceInfo || status === 'disconnected'}
              className="flex items-center justify-center gap-1.5 py-3 text-xs font-mono font-bold uppercase tracking-wider text-[#0B0D12] bg-[#43D69B] disabled:opacity-40 rounded-xl active:scale-[0.98] transition"
            >
              <Play className="w-4 h-4" />
              <span>Start Stream</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDisconnectSession}
            className="flex items-center justify-center gap-1.5 py-3 text-xs font-mono font-bold uppercase tracking-wider text-[#FF94A0] bg-[#FF5364]/15 border border-[#FF5364]/40 rounded-xl active:scale-[0.98] transition"
          >
            <VideoOff className="w-4 h-4" />
            <span>Disconnect</span>
          </button>
        </div>
      </div>
    </div>
  );
}
