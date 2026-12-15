/**
 * FrameSeal — Authoritative Multi-Source Forensic Workspace State Hook
 * Connects live REST APIs + all 10 standardized Phase 3 WebSocket events:
 * device_connected | device_disconnected | frame_captured | frame_sealed |
 * integrity_update | verification_result | incident_created | checkpoint_created |
 * stream_interrupted | processing_progress
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import * as api from '../services/api';
import { WS_EVENTS, socketService } from '../services/socket';

function mergeSortedRecord(list, item) {
  if (!item || item.frame_id == null) return list;
  const idx = list.findIndex((r) => r.frame_id === item.frame_id);
  if (idx !== -1) {
    const updated = [...list];
    updated[idx] = { ...updated[idx], ...item };
    return updated;
  }
  const next = [...list, item];
  next.sort((a, b) => (a.sequence_index ?? a.frame_id) - (b.sequence_index ?? b.frame_id));
  return next.slice(-500);
}

export function useVideoIntegrity({
  authReady = true,
  authRole = 'host',
  onAuthRevoked = null,
} = {}) {
  const [wsState, setWsState] = useState(socketService.getConnectionState());

  const [streamState, setStreamState] = useState({
    status: 'IDLE',
    stream_id: null,
    source: 'webcam',
    fps: 2.0,
    started_at: null,
    stopped_at: null,
    frames_captured: 0,
    valid_records: 0,
    compromised_records: 0,
    latest_frame_id: null,
    latest_chain_hash: null,
    integrity_status: 'EMPTY',
    tamper_active: false,
    active_tamper_count: 0,
    checkpoints_count: 0,
    checkpoint_interval: 15,
    heartbeat_ok: true,
    last_heartbeat_at: null,
    incidents_count: 0,
    connected_devices: 0,
    public_key_fingerprint: null,
    connected_ws_clients: 0,
  });

  const [devices, setDevices] = useState([]);
  const [sources, setSources] = useState([]);
  const [latestFrame, setLatestFrame] = useState(null);
  const [chainRecords, setChainRecords] = useState([]);
  const [checkpoints, setCheckpoints] = useState([]);
  const [publicKeyInfo, setPublicKeyInfo] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [uploadedVideos, setUploadedVideos] = useState([]);
  const [trustedReferences, setTrustedReferences] = useState([]);
  const [verificationHistory, setVerificationHistory] = useState([]);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [verificationReport, setVerificationReport] = useState(null);
  const [tamperAlert, setTamperAlert] = useState(null);
  const [lastSimulationResult, setLastSimulationResult] = useState(null);
  const [lastResetResult, setLastResetResult] = useState(null);
  const [simulationHistory, setSimulationHistory] = useState([]);
  const [activityLogs, setActivityLogs] = useState([]);
  const [performanceHistory, setPerformanceHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [backendStatus, setBackendStatus] = useState('connecting'); // 'connecting' | 'connected' | 'unavailable'
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [lastEventName, setLastEventName] = useState(null);
  const [wsHealth, setWsHealth] = useState(() => socketService.getHealth());
  const [operationalHealth, setOperationalHealth] = useState(null);
  const [observers, setObservers] = useState([]);
  const [sessionShutdownCount, setSessionShutdownCount] = useState(0);
  const deviceStatusMapRef = useRef({});
  const seenEventKeysRef = useRef(new Set());
  const onAuthRevokedRef = useRef(onAuthRevoked);
  onAuthRevokedRef.current = onAuthRevoked;

  const markEventOnce = useCallback((key) => {
    if (!key) return true;
    const set = seenEventKeysRef.current;
    if (set.has(key)) return false;
    set.add(key);
    if (set.size > 600) {
      const oldest = set.values().next().value;
      set.delete(oldest);
    }
    return true;
  }, []);

  const addLog = useCallback((type, message, details = null) => {
    const entry = {
      id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      type,
      message,
      details,
    };
    setActivityLogs((prev) => [entry, ...prev.slice(0, 199)]);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const data = await api.listDevices();
      if (data && Array.isArray(data.devices)) {
        setDevices(data.devices);
      }
    } catch (err) {
      console.warn('Failed to refresh devices:', err);
    }
  }, []);

  const refreshSources = useCallback(async () => {
    try {
      const data = await api.listSources();
      if (data && Array.isArray(data.sources)) {
        setSources(data.sources);
        setStreamState((prev) => ({
          ...prev,
          connected_devices: data.connected_devices ?? prev.connected_devices,
        }));
      }
    } catch (err) {
      console.warn('Failed to refresh sources:', err);
    }
  }, []);

  const refreshChain = useCallback(async () => {
    try {
      const data = await api.getChain({ limit: 500, offset: 0 });
      if (data && Array.isArray(data.records)) {
        setChainRecords(data.records);
      }
    } catch (err) {
      console.warn('Failed to refresh chain:', err);
    }
  }, []);

  const refreshCheckpoints = useCallback(async () => {
    try {
      const data = await api.getCheckpoints();
      if (data) {
        setCheckpoints(data.checkpoints || []);
        if (data.public_key) setPublicKeyInfo(data.public_key);
      }
    } catch (err) {
      console.warn('Failed to refresh checkpoints:', err);
    }
  }, []);

  const refreshIncidents = useCallback(async () => {
    try {
      const data = await api.listIncidents(100);
      if (data && Array.isArray(data.incidents)) {
        setIncidents(data.incidents);
      }
    } catch (err) {
      console.warn('Failed to refresh incidents:', err);
    }
  }, []);

  const refreshUploads = useCallback(async () => {
    try {
      const data = await api.listUploadedVideos();
      if (data && Array.isArray(data.videos)) {
        setUploadedVideos(data.videos);
      }
    } catch (err) {
      console.warn('Failed to refresh uploaded videos:', err);
    }
  }, []);

  const refreshReferences = useCallback(async () => {
    try {
      const data = await api.listTrustedReferences();
      if (data && Array.isArray(data.references)) {
        setTrustedReferences(data.references);
      }
    } catch (err) {
      console.warn('Failed to refresh trusted references:', err);
    }
  }, []);

  const refreshVerificationHistory = useCallback(async () => {
    try {
      const data = await api.listVerificationHistory(25);
      if (data && Array.isArray(data.verifications)) {
        setVerificationHistory(data.verifications);
      }
    } catch (err) {
      console.warn('Failed to refresh verification history:', err);
    }
  }, []);

  const refreshStreamStatus = useCallback(async () => {
    try {
      const status = await api.getStreamStatus();
      if (status) {
        setStreamState((prev) => ({ ...prev, ...status }));
        setBackendStatus('connected');
      }
    } catch (err) {
      console.warn('Failed to refresh stream status:', err);
      if (err?.status === 401 || err?.status === 403) {
        onAuthRevokedRef.current?.({ code: err.code, message: err.message });
      }
      setBackendStatus('unavailable');
    }
  }, []);

  const refreshOperationalHealth = useCallback(async () => {
    try {
      const data = await api.getOperationalHealth();
      if (data) setOperationalHealth(data);
    } catch (err) {
      if (err?.status === 401) {
        onAuthRevokedRef.current?.({ code: err.code, message: err.message });
      }
    }
  }, []);

  const refreshObservers = useCallback(async () => {
    if (authRole !== 'host') return;
    try {
      const data = await api.listObservers();
      if (data && Array.isArray(data.observers)) {
        setObservers(data.observers);
      }
    } catch {
      // Non-host or unauthenticated silently skipped
    }
  }, [authRole]);

  const hydrateFromBackend = useCallback(async () => {
    if (!authReady) return;
    try {
      const status = await api.getStreamStatus();
      if (status) {
        setStreamState((prev) => ({ ...prev, ...status }));
      }
      setBackendStatus('connected');
      setLastUpdatedAt(new Date().toISOString());
      const frames = await api.getFrames({ limit: 1, order: 'desc', include_image: true });
      if (frames && Array.isArray(frames.frames) && frames.frames.length > 0) {
        setLatestFrame(frames.frames[0]);
      } else {
        setLatestFrame(null);
      }
      await Promise.all([
        refreshDevices(),
        refreshSources(),
        refreshChain(),
        refreshCheckpoints(),
        refreshIncidents(),
        refreshUploads(),
        refreshReferences(),
        refreshVerificationHistory(),
        refreshOperationalHealth(),
        refreshObservers(),
      ]);
    } catch (err) {
      console.warn('Backend hydration error:', err);
      if (err?.status === 401) {
        onAuthRevokedRef.current?.({ code: err.code, message: err.message });
      }
      setBackendStatus('unavailable');
    }
  }, [
    authReady,
    refreshChain,
    refreshCheckpoints,
    refreshDevices,
    refreshIncidents,
    refreshObservers,
    refreshOperationalHealth,
    refreshReferences,
    refreshSources,
    refreshUploads,
    refreshVerificationHistory,
  ]);

  useEffect(() => {
    if (!authReady) {
      socketService.disconnect(true);
      return undefined;
    }

    const unsubBaseUrl = api.apiConfig.onBaseUrlChange((newUrl) => {
      addLog('STREAM_EVENT', `FrameSeal backend endpoint updated to ${newUrl || 'same-origin'}`);
      hydrateFromBackend();
    });

    const unsubWsState = socketService.onStateChange((state, health) => {
      setWsState(state);
      if (health) setWsHealth(health);
      if (state === 'CONNECTED') {
        setBackendStatus('connected');
        hydrateFromBackend();
      } else if (state === 'ERROR') {
        setBackendStatus((prev) => (prev === 'connecting' ? 'unavailable' : prev));
      }
    });

    const unsubAnyEvent = socketService.subscribe('*', (eventName, _payload, ts) => {
      setLastEventName(eventName);
      setLastUpdatedAt(ts || new Date().toISOString());
      setWsHealth(socketService.getHealth());
    });

    // 1. device_connected + pairing / state transitions
    const unsubDevPaired = socketService.subscribe('device_paired', (dev) => {
      refreshDevices();
      refreshSources();
      if (dev?.device_id) {
        deviceStatusMapRef.current[dev.device_id] = 'paired';
      }
      addLog(
        'STREAM_EVENT',
        `Device paired: ${dev.device_name || dev.device_id} [${dev.source_id || dev.device_id}]`,
        { ...dev, deviceEventKind: 'paired' }
      );
    });
    const unsubDevConnected = socketService.subscribe(WS_EVENTS.DEVICE_CONNECTED, (dev) => {
      refreshDevices();
      refreshSources();
      if (dev?.device_id) {
        deviceStatusMapRef.current[dev.device_id] = dev.status || 'connected';
      }
      addLog(
        'STREAM_EVENT',
        `Device connected: ${dev.device_name || dev.device_id} [${dev.source_id || dev.device_id}]`,
        { ...dev, deviceEventKind: 'connected' }
      );
    });
    const unsubDevReconnected = socketService.subscribe('device_reconnected', (dev) => {
      refreshDevices();
      refreshSources();
      const prevStatus = dev?.device_id ? deviceStatusMapRef.current[dev.device_id] : null;
      if (dev?.device_id) {
        deviceStatusMapRef.current[dev.device_id] = dev.status || 'connected';
      }
      addLog(
        'STREAM_EVENT',
        `Stream resumed: ${dev.device_name || dev.device_id} reconnected [${dev.source_id || dev.device_id}]`,
        { ...dev, prevStatus, deviceEventKind: 'resumed' }
      );
    });
    const unsubDevSynced = socketService.subscribe('device_state_updated', (dev) => {
      refreshDevices();
      refreshSources();
      if (!dev?.device_id) return;
      const nextStatus = String(dev.status || '').toLowerCase();
      const prevStatus = deviceStatusMapRef.current[dev.device_id];
      if (prevStatus === nextStatus) return;
      deviceStatusMapRef.current[dev.device_id] = nextStatus;
      const label = dev.device_name || dev.device_id;
      if (nextStatus === 'streaming') {
        const resumed = prevStatus === 'paused' || prevStatus === 'reconnecting';
        addLog(
          'STREAM_EVENT',
          `${resumed ? 'Stream resumed' : 'Stream started'}: ${label} [${dev.source_id || dev.device_id}]`,
          { ...dev, deviceEventKind: resumed ? 'resumed' : 'started' }
        );
      } else if (nextStatus === 'paused') {
        addLog(
          'STREAM_EVENT',
          `Stream paused: ${label} [${dev.source_id || dev.device_id}]`,
          { ...dev, deviceEventKind: 'paused' }
        );
      } else if (nextStatus === 'reconnecting' || nextStatus === 'camera_error' || nextStatus === 'permission_denied') {
        addLog(
          nextStatus === 'reconnecting' ? 'STREAM_EVENT' : 'TAMPER_DETECTED',
          `Stream interrupted (${nextStatus}): ${label}${dev.last_error ? ` — ${dev.last_error}` : ''}`,
          { ...dev, deviceEventKind: 'interrupted' }
        );
      }
    });
    const unsubDevHb = socketService.subscribe('device_heartbeat', (hb) => {
      setSources((prev) =>
        prev.map((s) =>
          s.device_id === hb.device_id
            ? { ...s, fps: hb.fps ?? s.fps, last_heartbeat: new Date().toISOString() }
            : s
        )
      );
      setDevices((prev) =>
        prev.map((d) =>
          d.device_id === hb.device_id
            ? { ...d, fps: hb.fps ?? d.fps, frame_count: hb.frame_count ?? d.frame_count }
            : d
        )
      );
    });

    // 2. device_disconnected (+ devices_cleaned)
    const unsubDevDisconnected = socketService.subscribe(WS_EVENTS.DEVICE_DISCONNECTED, (ev) => {
      refreshDevices();
      refreshSources();
      if (ev?.device_id) {
        deviceStatusMapRef.current[ev.device_id] = 'disconnected';
      }
      addLog(
        'STREAM_EVENT',
        `Device disconnected: ${ev.source_id || ev.device_id} (${ev.reason || 'disconnected'})`,
        { ...ev, deviceEventKind: 'disconnected' }
      );
    });
    const unsubDevCleaned = socketService.subscribe('devices_cleaned', () => {
      refreshDevices();
      refreshSources();
    });

    // 3. frame_captured
    const unsubCaptured = socketService.subscribe(WS_EVENTS.FRAME_CAPTURED, (cap) => {
      setSources((prev) =>
        prev.map((s) =>
          s.source_id === cap.source_id
            ? { ...s, status: 'streaming', last_heartbeat: cap.timestamp || s.last_heartbeat }
            : s
        )
      );
    });

    // 4. frame_sealed (+ legacy frame_update for base64 preview if present)
    const unsubFrameSealed = socketService.subscribe(WS_EVENTS.FRAME_SEALED, (sealed) => {
      const normalized = {
        ...sealed,
        device_id: sealed.device_id || sealed.source_device || 'dev_laptop_webcam',
        source_id: sealed.source_id || sealed.device_id || 'src_laptop_webcam',
      };
      const evKey = normalized.frame_id != null
        ? `frame_sealed:${normalized.frame_id}:${normalized.source_chain_hash || normalized.chain_hash || ''}`
        : null;
      if (!markEventOnce(evKey)) return;

      if (normalized.image_base64) {
        setLatestFrame(normalized);
      } else {
        setLatestFrame((prev) => ({
          ...(prev || {}),
          ...normalized,
          image_base64: prev?.frame_id === normalized.frame_id ? prev.image_base64 : undefined,
        }));
      }

      setChainRecords((prev) => mergeSortedRecord(prev, normalized));

      setSources((prev) =>
        prev.map((s) =>
          s.source_id === normalized.source_id
            ? {
                ...s,
                status: 'streaming',
                fps: normalized.fps ?? s.fps,
                total_frames: normalized.source_total_frames ?? (s.total_frames + 1),
                latest_frame_id: normalized.frame_id,
                latest_source_seq: normalized.source_seq ?? s.latest_source_seq,
                latest_frame_hash: normalized.frame_hash,
                chain_head: normalized.source_chain_hash || normalized.chain_hash,
                latest_timestamp: normalized.timestamp,
                last_heartbeat: normalized.timestamp,
                verification_status:
                  s.verification_status === 'COMPROMISED' ? 'COMPROMISED' : 'INTACT',
              }
            : s
        )
      );

      setStreamState((prev) => ({
        ...prev,
        latest_frame_id: normalized.frame_id,
        latest_chain_hash: normalized.chain_hash,
      }));
      setBackendStatus('connected');
      setLastUpdatedAt(new Date().toISOString());

      setPerformanceHistory((prev) => {
        if (prev.some((p) => p.frame_id === normalized.frame_id)) return prev;
        return [
          ...prev.slice(-39),
          {
            frame_id: normalized.frame_id,
            byte_size: normalized.byte_size || 0,
            timestamp: normalized.timestamp ? normalized.timestamp.split('T')[1]?.slice(0, 8) : '',
            intact: 1,
          },
        ];
      });

      addLog(
        'FRAME_CAPTURED',
        `Sealed #${normalized.frame_id} [${normalized.source_id} seq=${normalized.source_seq ?? '-'}] SHA-256 ${normalized.frame_hash.slice(0, 12)}...`,
        {
          frame_id: normalized.frame_id,
          source_id: normalized.source_id,
          chain_hash: normalized.source_chain_hash || normalized.chain_hash,
        }
      );
    });

    const unsubLegacyFrame = socketService.subscribe('frame_update', (frameData) => {
      setLatestFrame(frameData);
      setChainRecords((prev) => mergeSortedRecord(prev, frameData));
    });

    // 5. integrity_update (authoritative counts + sources snapshot for Laptop 1 & Laptop 2)
    const unsubIntegrity = socketService.subscribe(WS_EVENTS.INTEGRITY_UPDATE, (integrityData) => {
      setBackendStatus('connected');
      setLastUpdatedAt(new Date().toISOString());
      if (integrityData.tamper_active === false) {
        setTamperAlert(null);
      }
      setStreamState((prev) => ({
        ...prev,
        integrity_status: integrityData.integrity_status,
        frames_captured: integrityData.total_records ?? prev.frames_captured,
        valid_records: integrityData.valid_records ?? prev.valid_records,
        compromised_records: integrityData.compromised_records ?? prev.compromised_records,
        tamper_active: integrityData.tamper_active,
        active_tamper_count: integrityData.active_tamper_count,
        checkpoints_count: integrityData.checkpoints_count ?? prev.checkpoints_count,
        incidents_count: integrityData.incidents_count ?? prev.incidents_count,
        heartbeat_ok: integrityData.heartbeat_ok ?? prev.heartbeat_ok,
        connected_devices: integrityData.connected_devices ?? prev.connected_devices,
        latest_frame_id: integrityData.latest_frame_id ?? null,
        latest_chain_hash: integrityData.latest_chain_hash ?? null,
      }));
      if (Array.isArray(integrityData.sources)) {
        setSources(integrityData.sources);
      }
    });

    // 6. checkpoint_created
    const unsubCheckpoint = socketService.subscribe(WS_EVENTS.CHECKPOINT_CREATED, (cp) => {
      const cpKey = cp?.checkpoint_number != null
        ? `cp:${cp.checkpoint_number}:${cp.chain_head || ''}`
        : null;
      if (!markEventOnce(cpKey)) return;
      addLog(
        'VERIFICATION',
        `Ed25519 Checkpoint #${cp.checkpoint_number} created (frames ${cp.start_frame_id}–${cp.end_frame_id})`,
        cp
      );
      refreshCheckpoints();
    });

    // 7. processing_progress
    const unsubProgress = socketService.subscribe(WS_EVENTS.PROCESSING_PROGRESS, (prog) => {
      setUploadProgress(prog);
      if (prog.status === 'COMPLETED' || prog.status === 'ERROR' || prog.status === 'CANCELLED') {
        hydrateFromBackend();
      }
    });

    // 8. verification_result
    const unsubVerify = socketService.subscribe(WS_EVENTS.VERIFICATION_RESULT, (report) => {
      const verKey = report?.verification_id
        ? `ver:${report.verification_id}:${report.source_id || 'global'}`
        : null;
      if (!markEventOnce(verKey)) return;
      setBackendStatus('connected');
      setLastUpdatedAt(new Date().toISOString());
      setVerificationReport(report);
      if (!report.source_id) {
        if (report.is_valid) {
          setTamperAlert(null);
        }
        setStreamState((prev) => ({
          ...prev,
          integrity_status: report.status,
        }));
      }
      refreshCheckpoints();
      refreshIncidents();
      refreshSources();
      addLog(
        'VERIFICATION',
        `Verification ${report.status}${report.source_id ? ` [${report.source_id}]` : ''}: ${report.valid_records}/${report.total_records} valid in ${report.duration_ms}ms`,
        report
      );
    });

    // 9. incident_created (+ legacy tamper_alert)
    const unsubIncident = socketService.subscribe(WS_EVENTS.INCIDENT_CREATED, (inc) => {
      if (inc?.incident_id && !markEventOnce(`inc:${inc.incident_id}`)) return;
      setIncidents((prev) => {
        if (prev.some((p) => p.incident_id === inc.incident_id)) return prev;
        return [inc, ...prev];
      });
      addLog('TAMPER_DETECTED', `INCIDENT [${inc.incident_type}]: ${inc.description}`, inc);
    });

    const unsubTamper = socketService.subscribe('tamper_alert', (alert) => {
      if (alert?.alert_id && !markEventOnce(`alert:${alert.alert_id}`)) return;
      setTamperAlert(alert);
      refreshIncidents();
    });

    // 10. stream_interrupted (+ stream_status)
    const unsubInterrupted = socketService.subscribe(WS_EVENTS.STREAM_INTERRUPTED, (info) => {
      const intKey = info?.incident_id
        ? `int:${info.incident_id}`
        : `int:${info?.source_id || info?.device_id || ''}:${info?.interrupted_at || ''}:${info?.reason || ''}`;
      if (!markEventOnce(intKey)) return;
      setStreamState((prev) => ({ ...prev, heartbeat_ok: false }));
      refreshSources();
      refreshDevices();
      refreshIncidents();
      addLog('TAMPER_DETECTED', `STREAM INTERRUPTED [${info.source_id || info.device_id}]: ${info.reason}`, info);
    });

    const unsubStatus = socketService.subscribe('stream_status', (statusData) => {
      setStreamState((prev) => ({ ...prev, ...statusData }));
    });

    const unsubObsInvite = socketService.subscribe('observer_invite_created', () => {
      refreshObservers();
      refreshOperationalHealth();
    });

    const unsubObsConnected = socketService.subscribe('observer_connected', (obs) => {
      refreshObservers();
      refreshOperationalHealth();
      addLog('STREAM_EVENT', `Observer connected: ${obs?.label || obs?.observer_id || 'Laptop 2'}`, obs);
    });

    const unsubObsRevoked = socketService.subscribe(WS_EVENTS.OBSERVER_REVOKED, (ev) => {
      refreshObservers();
      refreshOperationalHealth();
      if (authRole === 'observer') {
        onAuthRevokedRef.current?.({
          code: 'OBSERVER_REVOKED',
          message: ev?.reason || 'Observer access was revoked by Host Laptop 1.',
        });
      }
    });

    const unsubSessionShutdown = socketService.subscribe(WS_EVENTS.SESSION_SHUTDOWN, (ev) => {
      setSessionShutdownCount((c) => c + 1);
      refreshDevices();
      refreshSources();
      refreshObservers();
      refreshOperationalHealth();
      if (authRole === 'observer') {
        onAuthRevokedRef.current?.({
          code: 'SESSION_SHUTDOWN',
          message: 'Host ended the live demonstration session.',
        });
      } else {
        addLog('STREAM_EVENT', 'Host safely shut down live multi-device session.', ev);
      }
    });

    const unsubDemoSess = socketService.subscribe('demo_session_updated', () => {
      refreshObservers();
      refreshOperationalHealth();
    });

    const unsubAuthRevoked = socketService.subscribe(WS_EVENTS.AUTH_REVOKED, (ev) => {
      onAuthRevokedRef.current?.(ev);
    });

    socketService.connect();
    hydrateFromBackend();

    const syncInterval = setInterval(() => {
      if (socketService.getConnectionState() === 'CONNECTED') {
        refreshStreamStatus();
        refreshDevices();
        refreshOperationalHealth();
        if (authRole === 'host') {
          refreshObservers();
        }
      }
    }, 8000);

    return () => {
      clearInterval(syncInterval);
      unsubBaseUrl();
      unsubWsState();
      unsubAnyEvent();
      unsubDevPaired();
      unsubDevConnected();
      unsubDevReconnected();
      unsubDevSynced();
      unsubDevHb();
      unsubDevDisconnected();
      unsubDevCleaned();
      unsubCaptured();
      unsubFrameSealed();
      unsubLegacyFrame();
      unsubIntegrity();
      unsubCheckpoint();
      unsubProgress();
      unsubVerify();
      unsubIncident();
      unsubTamper();
      unsubInterrupted();
      unsubStatus();
      unsubObsInvite();
      unsubObsConnected();
      unsubObsRevoked();
      unsubSessionShutdown();
      unsubDemoSess();
      unsubAuthRevoked();
      socketService.disconnect();
    };
  }, [
    authReady,
    authRole,
    addLog,
    hydrateFromBackend,
    markEventOnce,
    refreshCheckpoints,
    refreshDevices,
    refreshIncidents,
    refreshObservers,
    refreshOperationalHealth,
    refreshSources,
    refreshStreamStatus,
  ]);

  // --- Actions ---

  const startStream = async (config = {}) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.startStream(config);
      if (config.reset_existing) {
        setChainRecords([]);
        setLatestFrame(null);
        setPerformanceHistory([]);
        setVerificationReport(null);
        setTamperAlert(null);
        setCheckpoints([]);
      }
      setStreamState((prev) => ({ ...prev, status: 'RUNNING', ...res }));
      addLog('STREAM_EVENT', `Started ${res.source} monitoring @ ${res.fps} FPS (${res.stream_id})`);
      await Promise.all([refreshSources(), refreshDevices()]);
      return res;
    } catch (err) {
      setErrorMessage(err.message || 'Failed to start stream');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const stopStream = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.stopStream();
      setStreamState((prev) => ({ ...prev, status: 'IDLE', ...res }));
      addLog('STREAM_EVENT', `Stopped stream (${res.frames_captured} total sealed frames)`);
      await Promise.all([refreshSources(), refreshDevices()]);
      return res;
    } catch (err) {
      setErrorMessage(err.message || 'Failed to stop stream');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const verifyChain = async (bounds = {}) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const report = await api.verifyChain(bounds);
      setVerificationReport(report);
      if (!bounds?.device_id && !bounds?.source_id) {
        setStreamState((prev) => ({ ...prev, integrity_status: report.status }));
      }
      await Promise.all([refreshCheckpoints(), refreshIncidents(), refreshSources()]);
      return report;
    } catch (err) {
      setErrorMessage(err.message || 'Verification failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const verifySource = async (sourceId) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const report = await api.verifySourceChain(sourceId);
      setVerificationReport(report);
      await Promise.all([refreshSources(), refreshIncidents()]);
      return report;
    } catch (err) {
      setErrorMessage(err.message || 'Source verification failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const simulateTamper = async (params) => {
    setIsLoading(true);
    setErrorMessage(null);
    setLastResetResult(null);
    try {
      const res = await api.simulateTamper(params);
      setLastSimulationResult(res);
      if (res.verification) {
        setVerificationReport(res.verification);
        setStreamState((prev) => ({
          ...prev,
          integrity_status: res.verification.status,
          tamper_active: true,
        }));
      }
      setSimulationHistory((prev) => [
        {
          tamper_id: res.tamper_id,
          tamper_type: res.tamper_type,
          target_frame_id: res.target_frame_id,
          affected_frame_ids: res.affected_frame_ids || [],
          applied_at: res.applied_at,
          source_id: res.source_id || params?.source_id || null,
          session_id: res.session_id || params?.session_id || null,
          upload_id: res.upload_id || params?.upload_id || null,
          snapshot_available: res.snapshot_available,
          message: res.message,
          incident_ids: res.incident_ids || [],
          forensic_diff: res.forensic_diff || null,
          verification: res.verification || null,
          execution_timeline: res.execution_timeline || [],
          reset_at: null,
          reset_mode: null,
          post_reset_verification: null,
        },
        ...prev.slice(0, 24),
      ]);
      await Promise.all([refreshChain(), refreshCheckpoints(), refreshIncidents(), refreshSources()]);
      return res;
    } catch (err) {
      setErrorMessage(err.message || 'Attack simulation failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const resetTamper = async (clearAll = false, verifyScope = null) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.resetTamper({ clear_all: clearAll });
      setTamperAlert(null);
      setLastSimulationResult(null);
      let postResetVerification = res.verification || null;

      if (clearAll) {
        setChainRecords([]);
        setLatestFrame(null);
        setPerformanceHistory([]);
        setCheckpoints([]);
        setIncidents([]);
        setTrustedReferences([]);
        setVerificationHistory([]);
        setSources([]);
        setSimulationHistory([]);
      }

      await hydrateFromBackend();

      if (!clearAll) {
        try {
          if (verifyScope?.sourceId) {
            await api.verifySourceChain(verifyScope.sourceId);
          }
          postResetVerification = await api.verifyChain({});
          if (postResetVerification) {
            setVerificationReport(postResetVerification);
            setStreamState((prev) => ({
              ...prev,
              integrity_status: postResetVerification.status,
              tamper_active: false,
            }));
          }
          await Promise.all([refreshCheckpoints(), refreshSources()]);
        } catch (verifyErr) {
          const failedReset = {
            ...res,
            post_reset_verification: null,
            verified_error: verifyErr?.message || 'Post-reset verification failed.',
          };
          setLastResetResult(failedReset);
          setErrorMessage(failedReset.verified_error);
          throw verifyErr;
        }
      } else {
        setVerificationReport(res.verification || null);
      }

      const finalReset = {
        ...res,
        post_reset_verification: postResetVerification,
        verified_error: null,
      };
      setLastResetResult(finalReset);
      if (!clearAll) {
        setSimulationHistory((prev) =>
          prev.map((entry, idx) =>
            idx === 0 || !entry.reset_at
              ? {
                  ...entry,
                  reset_at: res.reset_at,
                  reset_mode: res.reset_mode,
                  post_reset_verification: postResetVerification,
                }
              : entry
          )
        );
      }
      addLog(
        'STREAM_EVENT',
        clearAll
          ? 'Cleared all FrameSeal session records and checkpoints'
          : `Simulation reset (${res.reset_mode}); production chain re-verified ${postResetVerification?.status || res.integrity_status}`
      );
      return finalReset;
    } catch (err) {
      setErrorMessage(err.message || 'Reset failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  return {
    wsState,
    streamState,
    devices,
    sources,
    latestFrame,
    chainRecords,
    checkpoints,
    publicKeyInfo,
    incidents,
    uploadedVideos,
    trustedReferences,
    verificationHistory,
    uploadProgress,
    setUploadProgress,
    verificationReport,
    tamperAlert,
    lastSimulationResult,
    lastResetResult,
    simulationHistory,
    dismissTamperAlert: () => setTamperAlert(null),
    activityLogs,
    clearLogs: () => setActivityLogs([]),
    performanceHistory,
    isLoading,
    errorMessage,
    backendStatus,
    lastUpdatedAt,
    lastEventName,
    wsHealth,
    operationalHealth,
    observers,
    sessionShutdownCount,
    markSessionShutdown: () => setSessionShutdownCount((c) => c + 1),
    clearError: () => setErrorMessage(null),
    startStream,
    stopStream,
    verifyChain,
    verifySource,
    simulateTamper,
    resetTamper,
    refreshStreamStatus,
    refreshOperationalHealth,
    refreshObservers,
    refreshDevices,
    refreshSources,
    refreshChain,
    refreshCheckpoints,
    refreshIncidents,
    refreshUploads,
    refreshReferences,
    refreshVerificationHistory,
    hydrateFromBackend,
  };
}
