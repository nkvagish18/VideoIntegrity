/**
 * FrameSeal — Forensic Workspace Global State Hook
 * Connects live REST APIs + WebSocket events (frame_update, integrity_update,
 * verification_result, tamper_alert, stream_status, checkpoint_signed, upload_progress).
 */

import { useState, useEffect, useCallback } from 'react';
import * as api from '../services/api';
import { socketService } from '../services/socket';

export function useVideoIntegrity() {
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
    public_key_fingerprint: null,
    connected_ws_clients: 0,
  });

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
  const [activityLogs, setActivityLogs] = useState([]);
  const [performanceHistory, setPerformanceHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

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

  const refreshChain = useCallback(async () => {
    try {
      const data = await api.getChain({ limit: 200, offset: 0 });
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

  const hydrateFromBackend = useCallback(async () => {
    try {
      const status = await api.getStreamStatus();
      if (status) {
        setStreamState((prev) => ({ ...prev, ...status }));
      }
      const frames = await api.getFrames({ limit: 1, order: 'desc', include_image: true });
      if (frames && Array.isArray(frames.frames) && frames.frames.length > 0) {
        setLatestFrame(frames.frames[0]);
      } else {
        setLatestFrame(null);
      }
      await Promise.all([
        refreshChain(),
        refreshCheckpoints(),
        refreshIncidents(),
        refreshUploads(),
        refreshReferences(),
        refreshVerificationHistory(),
      ]);
    } catch (err) {
      console.warn('Backend hydration error:', err);
    }
  }, [
    refreshChain,
    refreshCheckpoints,
    refreshIncidents,
    refreshUploads,
    refreshReferences,
    refreshVerificationHistory,
  ]);

  useEffect(() => {
    const unsubBaseUrl = api.apiConfig.onBaseUrlChange((newUrl) => {
      addLog('STREAM_EVENT', `FrameSeal backend endpoint updated to ${newUrl}`);
      hydrateFromBackend();
    });

    const unsubWsState = socketService.onStateChange((state) => {
      setWsState(state);
    });

    const unsubFrame = socketService.subscribe('frame_update', (frameData) => {
      setLatestFrame(frameData);

      setChainRecords((prev) => {
        const exists = prev.some(
          (r) => r.sequence_index === frameData.sequence_index && r.frame_id === frameData.frame_id
        );
        if (exists) return prev;
        return [...prev, frameData];
      });

      setStreamState((prev) => ({
        ...prev,
        latest_frame_id: frameData.frame_id,
        latest_chain_hash: frameData.chain_hash,
      }));

      setPerformanceHistory((prev) => [
        ...prev.slice(-39),
        {
          frame_id: frameData.frame_id,
          byte_size: frameData.byte_size || 0,
          timestamp: frameData.timestamp ? frameData.timestamp.split('T')[1].slice(0, 8) : '',
          intact: 1,
        },
      ]);

      addLog(
        'FRAME_CAPTURED',
        `Sealed Frame #${frameData.frame_id} [${frameData.source_type || 'stream'}] — SHA-256 ${frameData.frame_hash.slice(0, 12)}...`,
        {
          frame_id: frameData.frame_id,
          dhash: frameData.dhash,
          chain_hash: frameData.chain_hash,
        }
      );
    });

    const unsubIntegrity = socketService.subscribe('integrity_update', (integrityData) => {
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
        latest_frame_id: integrityData.latest_frame_id ?? null,
        latest_chain_hash: integrityData.latest_chain_hash ?? null,
      }));
    });

    const unsubCheckpoint = socketService.subscribe('checkpoint_signed', (cp) => {
      addLog(
        'VERIFICATION',
        `Ed25519 Checkpoint #${cp.checkpoint_number} signed (frames ${cp.start_frame_id}–${cp.end_frame_id})`,
        cp
      );
      refreshCheckpoints();
    });

    const unsubUploadProg = socketService.subscribe('upload_progress', (prog) => {
      setUploadProgress(prog);
      if (prog.status === 'COMPLETED' || prog.status === 'ERROR' || prog.status === 'CANCELLED') {
        hydrateFromBackend();
      }
    });

    const unsubVerify = socketService.subscribe('verification_result', (report) => {
      setVerificationReport(report);
      setStreamState((prev) => ({
        ...prev,
        integrity_status: report.status,
      }));
      refreshCheckpoints();
      refreshIncidents();
      addLog(
        'VERIFICATION',
        `Verification ${report.status}: ${report.valid_records}/${report.total_records} valid, ${report.checkpoints_verified || 0} checkpoint(s) verified in ${report.duration_ms}ms`,
        report
      );
    });

    const unsubTamper = socketService.subscribe('tamper_alert', (alert) => {
      setTamperAlert(alert);
      refreshIncidents();
      addLog('TAMPER_DETECTED', `INCIDENT ALERT [${alert.severity}]: ${alert.summary}`, alert);
    });

    const unsubStatus = socketService.subscribe('stream_status', (statusData) => {
      setStreamState((prev) => ({ ...prev, ...statusData }));
    });

    socketService.connect();
    hydrateFromBackend();

    return () => {
      unsubBaseUrl();
      unsubWsState();
      unsubFrame();
      unsubIntegrity();
      unsubCheckpoint();
      unsubUploadProg();
      unsubVerify();
      unsubTamper();
      unsubStatus();
      socketService.disconnect();
    };
  }, [addLog, hydrateFromBackend, refreshCheckpoints, refreshIncidents]);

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
      setStreamState((prev) => ({ ...prev, integrity_status: report.status }));
      await Promise.all([refreshCheckpoints(), refreshIncidents()]);
      return report;
    } catch (err) {
      setErrorMessage(err.message || 'Verification failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const simulateTamper = async (params) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.simulateTamper(params);
      if (res.verification) {
        setVerificationReport(res.verification);
        setStreamState((prev) => ({
          ...prev,
          integrity_status: res.verification.status,
          tamper_active: true,
        }));
      }
      await Promise.all([refreshChain(), refreshCheckpoints(), refreshIncidents()]);
      return res;
    } catch (err) {
      setErrorMessage(err.message || 'Attack simulation failed');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const resetTamper = async (clearAll = false) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await api.resetTamper({ clear_all: clearAll });
      setTamperAlert(null);
      setVerificationReport(res.verification || null);
      if (clearAll) {
        setChainRecords([]);
        setLatestFrame(null);
        setPerformanceHistory([]);
        setCheckpoints([]);
        setIncidents([]);
        setTrustedReferences([]);
        setVerificationHistory([]);
      }
      await hydrateFromBackend();
      addLog(
        'STREAM_EVENT',
        clearAll
          ? 'Cleared all FrameSeal session records and checkpoints'
          : 'Discarded isolated attack simulation; original vault verified intact'
      );
      return res;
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
    dismissTamperAlert: () => setTamperAlert(null),
    activityLogs,
    clearLogs: () => setActivityLogs([]),
    performanceHistory,
    isLoading,
    errorMessage,
    clearError: () => setErrorMessage(null),
    startStream,
    stopStream,
    verifyChain,
    simulateTamper,
    resetTamper,
    refreshChain,
    refreshCheckpoints,
    refreshIncidents,
    refreshUploads,
    refreshReferences,
    refreshVerificationHistory,
    hydrateFromBackend,
  };
}
