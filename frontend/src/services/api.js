/**
 * FrameSeal — Centralized Production API Client
 * Location: frontend/src/services/api.js
 *
 * Strictly communicates with the live FastAPI backend (zero mock mode).
 */

const STORAGE_KEY_BASE_URL = 'videointegrity_base_url';
const STORAGE_KEY_HOST_TOKEN = 'frameseal_host_token';
const STORAGE_KEY_OBSERVER_TOKEN = 'frameseal_observer_token';

function safeSessionGet(key) {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSessionSet(key, value) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (value) {
      sessionStorage.setItem(key, value);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore restricted storage
  }
}

export const authStorage = {
  getHostToken() {
    return safeSessionGet(STORAGE_KEY_HOST_TOKEN);
  },
  setHostToken(token) {
    safeSessionSet(STORAGE_KEY_HOST_TOKEN, token || null);
  },
  getObserverToken() {
    return safeSessionGet(STORAGE_KEY_OBSERVER_TOKEN);
  },
  setObserverToken(token) {
    safeSessionSet(STORAGE_KEY_OBSERVER_TOKEN, token || null);
  },
  clearAll() {
    safeSessionSet(STORAGE_KEY_HOST_TOKEN, null);
    safeSessionSet(STORAGE_KEY_OBSERVER_TOKEN, null);
  },
  getActiveBearerToken() {
    return this.getHostToken() || this.getObserverToken() || null;
  },
};

function resolveDefaultBaseUrl() {
  if (import.meta.env.VITE_API_BASE_URL) {
    return String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const { protocol, hostname, port } = window.location;
    const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1';
    // Use same-origin relative /api requests when served via Vite (5173), HTTPS, or LAN IP
    if (protocol === 'https:' || port === '5173' || !isLoopback) {
      return '';
    }
  }
  return 'http://localhost:8000';
}

function getInitialBaseUrl() {
  const defaultUrl = resolveDefaultBaseUrl();
  const saved = localStorage.getItem(STORAGE_KEY_BASE_URL);
  if (!saved) return defaultUrl;

  if (typeof window !== 'undefined') {
    const isRemoteOrHttps =
      window.location.protocol === 'https:' ||
      !['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (isRemoteOrHttps && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(saved.trim())) {
      return defaultUrl;
    }
  }
  return saved.replace(/\/+$/, '');
}

const DEFAULT_API_BASE_URL = resolveDefaultBaseUrl();
let currentBaseUrl = getInitialBaseUrl();
const configListeners = new Set();

export const apiConfig = {
  getBaseUrl() {
    return currentBaseUrl;
  },

  setBaseUrl(url) {
    const next = url === '' ? '' : String(url || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    currentBaseUrl = next;
    if (next === '') {
      localStorage.removeItem(STORAGE_KEY_BASE_URL);
    } else {
      localStorage.setItem(STORAGE_KEY_BASE_URL, currentBaseUrl);
    }
    configListeners.forEach((fn) => {
      try {
        fn(currentBaseUrl);
      } catch (err) {
        console.error('API config listener error:', err);
      }
    });
  },

  onBaseUrlChange(callback) {
    configListeners.add(callback);
    return () => configListeners.delete(callback);
  },
};

export function fs1LinkPayload(frame) {
  if (!frame) return '';
  if (frame.dhash) {
    return `FS1-LINK|${frame.previous_hash}|${frame.frame_hash}|${frame.dhash}|${frame.frame_id}|${frame.timestamp}`;
  }
  return JSON.stringify({
    frame_hash: frame.frame_hash,
    frame_id: frame.frame_id,
    previous_hash: frame.previous_hash,
    timestamp: frame.timestamp,
  });
}

export function canonicalJson(frameId, timestamp, frameHash, previousHash) {
  return JSON.stringify({
    frame_hash: frameHash,
    frame_id: frameId,
    previous_hash: previousHash,
    timestamp,
  });
}

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message || code || 'API Request Failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request(endpoint, options = {}) {
  const url = `${currentBaseUrl}${endpoint}`;
  const isFormData = options.body instanceof FormData;
  const activeBearer = authStorage.getActiveBearerToken();
  const baseHeaders = {
    Accept: 'application/json',
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(!options.skipAuthHeader && activeBearer ? { Authorization: `Bearer ${activeBearer}` } : {}),
    ...(options.headers || {}),
  };

  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: baseHeaders,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();

    if (!res.ok) {
      if (data && typeof data === 'object' && data.error) {
        throw new ApiError(
          res.status,
          data.error.code || 'UNKNOWN_ERROR',
          data.error.message || `HTTP ${res.status}`,
          data.error.details || {}
        );
      }
      throw new ApiError(res.status, 'HTTP_ERROR', `Request failed with HTTP status ${res.status}`);
    }
    return data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      err.message || `Cannot reach FrameSeal backend at ${currentBaseUrl}.`
    );
  }
}

export function getFrameImageUrl(frameId, view = 'received', download = false) {
  const qs = new URLSearchParams({ view, download: String(Boolean(download)) });
  return `${currentBaseUrl}/api/frames/${frameId}/image?${qs.toString()}`;
}

export function getFrameThumbnailUrl(frameId, view = 'received') {
  const qs = new URLSearchParams({ view });
  return `${currentBaseUrl}/api/frames/${frameId}/thumbnail?${qs.toString()}`;
}

export const getThumbnailUrl = getFrameThumbnailUrl;

export function getVideoStreamUrl(uploadId) {
  return `${currentBaseUrl}/api/videos/${uploadId}/stream`;
}

export function getCropImageUrl(cropId) {
  return `${currentBaseUrl}/api/crops/${cropId}/image`;
}

// --- Core Stream & Chain Endpoints ---

export async function startStream({
  source = 'webcam',
  fps = 2.0,
  device_index = 0,
  file_path = null,
  reset_existing = false,
  jpeg_quality = 85,
} = {}) {
  return await request('/api/stream/start', {
    method: 'POST',
    body: JSON.stringify({
      source,
      fps: Number(fps),
      device_index: Number(device_index),
      file_path,
      reset_existing: Boolean(reset_existing),
      jpeg_quality: Number(jpeg_quality),
    }),
  });
}

export async function stopStream() {
  return await request('/api/stream/stop', { method: 'POST', body: JSON.stringify({}) });
}

export async function getStreamStatus() {
  return await request('/api/stream/status', { method: 'GET' });
}

export async function getFrames({ limit = 100, offset = 0, include_image = false, order = 'desc', device_id = null } = {}) {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    include_image: String(include_image),
    order: String(order),
  });
  if (device_id) params.set('device_id', String(device_id));
  return await request(`/api/frames?${params.toString()}`, { method: 'GET' });
}

export async function getChain({ limit = 200, offset = 0, device_id = null } = {}) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (device_id) params.set('device_id', String(device_id));
  return await request(`/api/chain?${params.toString()}`, { method: 'GET' });
}

// --- Verification & Tamper Simulation ---

export async function verifyChain({ start_frame_id = null, end_frame_id = null, device_id = null, source_id = null } = {}) {
  return await request('/api/verify', {
    method: 'POST',
    body: JSON.stringify({ start_frame_id, end_frame_id, device_id, source_id }),
  });
}

// --- Multi-Source Telemetry & Per-Source Chain Endpoints ---

export async function listSources() {
  return await request('/api/sources', { method: 'GET' });
}

export async function getSourceChain(sourceId, { limit = 500, offset = 0 } = {}) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return await request(`/api/sources/${encodeURIComponent(sourceId)}/chain?${params.toString()}`, {
    method: 'GET',
  });
}

export async function verifySourceChain(sourceId) {
  return await request(`/api/sources/${encodeURIComponent(sourceId)}/verify`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function simulateTamper({
  tamper_type,
  target_frame_id = null,
  swap_with_frame_id = null,
  source_id = null,
  session_id = null,
  upload_id = null,
  fresh_snapshot = false,
  details = {},
}) {
  return await request('/api/tamper/simulate', {
    method: 'POST',
    body: JSON.stringify({
      tamper_type,
      target_frame_id,
      swap_with_frame_id,
      source_id,
      session_id,
      upload_id,
      fresh_snapshot: Boolean(fresh_snapshot),
      details,
    }),
  });
}

export async function resetTamper({ clear_all = false } = {}) {
  return await request('/api/tamper/reset', {
    method: 'POST',
    body: JSON.stringify({ clear_all: Boolean(clear_all) }),
  });
}

// --- Ed25519 Signed Checkpoints ---

export async function getCheckpoints() {
  return await request('/api/checkpoints', { method: 'GET' });
}

export async function getPublicKeyIdentity() {
  return await request('/api/checkpoints/public-key', { method: 'GET' });
}

export async function verifyCheckpoints() {
  return await request('/api/checkpoints/verify', { method: 'POST', body: JSON.stringify({}) });
}

// --- Video Upload, Extraction & Authenticity Assessment ---

export function uploadVideoFile(file, { onProgress = null, signal = null } = {}) {
  const form = new FormData();
  form.append('file', file);

  if (!onProgress && !signal) {
    return request('/api/videos/upload', { method: 'POST', body: form });
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `${currentBaseUrl}/api/videos/upload`;

    const onAbortSignal = () => {
      xhr.abort();
    };
    if (signal) {
      if (signal.aborted) {
        reject(new ApiError(0, 'UPLOAD_CANCELLED', 'Upload cancelled by user.'));
        return;
      }
      signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    const activeBearer = authStorage.getActiveBearerToken();
    if (activeBearer) {
      xhr.setRequestHeader('Authorization', `Bearer ${activeBearer}`);
    }

    xhr.upload.onprogress = (ev) => {
      if (onProgress && ev.lengthComputable) {
        const percent = Math.min(100, Math.round((ev.loaded / Math.max(1, ev.total)) * 100));
        onProgress({ loaded: ev.loaded, total: ev.total, percent });
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      let data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
        return;
      }
      if (data && typeof data === 'object' && data.error) {
        reject(
          new ApiError(
            xhr.status,
            data.error.code || 'UPLOAD_ERROR',
            data.error.message || `HTTP ${xhr.status}`,
            data.error.details || {}
          )
        );
        return;
      }
      reject(new ApiError(xhr.status, 'HTTP_ERROR', `Upload failed with HTTP status ${xhr.status}`));
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      reject(new ApiError(0, 'NETWORK_ERROR', `Cannot reach FrameSeal backend at ${currentBaseUrl || 'same-origin'}.`));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbortSignal);
      reject(new ApiError(0, 'UPLOAD_CANCELLED', 'Upload cancelled cleanly before completion.'));
    };

    xhr.send(form);
  });
}

export async function listUploadedVideos() {
  return await request('/api/videos', { method: 'GET' });
}

export async function analyzeVideo(
  uploadId,
  {
    mode = 'verify_reference',
    reference_id = null,
    extract_fps = 2.0,
    max_frames = 40,
    jpeg_quality = 85,
    reset_existing = false,
  } = {}
) {
  return await request(`/api/videos/${uploadId}/analyze`, {
    method: 'POST',
    body: JSON.stringify({
      mode,
      reference_id,
      extract_fps: Number(extract_fps),
      max_frames: Number(max_frames),
      jpeg_quality: Number(jpeg_quality),
      reset_existing: Boolean(reset_existing),
    }),
  });
}

export async function getAnalysisJob(jobId) {
  return await request(`/api/videos/jobs/${jobId}`, { method: 'GET' });
}

export async function listTrustedReferences() {
  return await request('/api/references', { method: 'GET' });
}

export async function listVerificationHistory(limit = 25) {
  return await request(`/api/verifications/history?limit=${limit}`, { method: 'GET' });
}

export async function extractVideoFrames(
  uploadId,
  { extract_fps = 2.0, max_frames = 30, jpeg_quality = 85, reset_existing = true } = {}
) {
  return await request(`/api/videos/${uploadId}/extract`, {
    method: 'POST',
    body: JSON.stringify({
      extract_fps: Number(extract_fps),
      max_frames: Number(max_frames),
      jpeg_quality: Number(jpeg_quality),
      reset_existing: Boolean(reset_existing),
    }),
  });
}

export async function getExtractionProgress(uploadId) {
  return await request(`/api/videos/${uploadId}/progress`, { method: 'GET' });
}

export async function cancelExtraction(uploadId) {
  return await request(`/api/videos/${uploadId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
}

export async function analyzeVideoAuthenticity(uploadId, referenceSessionId = null) {
  return await request('/api/assessment/analyze', {
    method: 'POST',
    body: JSON.stringify({ upload_id: uploadId, reference_session_id: referenceSessionId }),
  });
}

// --- Frame Forensics, Cropping, Incidents & Reports ---

export async function compareFrame(frameId) {
  return await request(`/api/frames/${frameId}/compare`, { method: 'GET' });
}

export async function listReplaySessions() {
  return await request('/api/replay/sessions', { method: 'GET' });
}

export async function getReplayIndex({
  source_id = null,
  session_id = null,
  upload_id = null,
  limit = 500,
  offset = 0,
  verify = true,
} = {}) {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    verify: String(Boolean(verify)),
  });
  if (source_id) params.set('source_id', String(source_id));
  if (session_id) params.set('session_id', String(session_id));
  if (upload_id) params.set('upload_id', String(upload_id));
  return await request(`/api/replay/index?${params.toString()}`, { method: 'GET' });
}

export async function createFrameCrop(frameId, cropPayload) {
  return await request(`/api/frames/${frameId}/crop`, {
    method: 'POST',
    body: JSON.stringify(cropPayload),
  });
}

export async function listFrameCrops(frameId) {
  return await request(`/api/frames/${frameId}/crops`, { method: 'GET' });
}

export async function listIncidents(limit = 100) {
  return await request(`/api/incidents?limit=${limit}`, { method: 'GET' });
}

export async function exportVerificationReport() {
  return await request('/api/reports/export', { method: 'GET' });
}

export async function probeBackendHealth(customUrl = null) {
  const raw = customUrl !== null ? customUrl : currentBaseUrl;
  const url = raw ? String(raw).replace(/\/+$/, '') : '';
  try {
    const res = await fetch(`${url}/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = await res.json();
      return { online: true, status: res.status, data };
    }
    return { online: false, error: `HTTP ${res.status}` };
  } catch (err) {
    return { online: false, error: err.message };
  }
}

// --- FrameSeal 2.0 Multi-Device & Mobile Camera APIs ---

export async function getDeviceNetworkInfo() {
  return await request('/api/devices/network-info', { method: 'GET' });
}

export async function createPairingSession(deviceName = 'Mobile Camera', { ttlSeconds = 300, originOverride = null } = {}) {
  return await request('/api/devices/pairing-session', {
    method: 'POST',
    body: JSON.stringify({
      device_name: deviceName,
      ttl_seconds: Number(ttlSeconds),
      origin_override: originOverride || null,
    }),
  });
}

export async function getPairingSession(token) {
  return await request(`/api/devices/pairing-session/${encodeURIComponent(token)}`, {
    method: 'GET',
  });
}

export async function completePairing(token, deviceName = null, clientInfo = {}, cameraFacing = null) {
  return await request(`/api/devices/pairing-session/${encodeURIComponent(token)}/pair`, {
    method: 'POST',
    body: JSON.stringify({
      device_name: deviceName,
      client_info: clientInfo,
      camera_facing: cameraFacing,
    }),
  });
}

export async function reconnectDevice(deviceId, reconnectToken, { deviceName = null, clientInfo = {} } = {}) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}/reconnect`, {
    method: 'POST',
    skipAuthHeader: true,
    headers: reconnectToken ? { Authorization: `Bearer ${reconnectToken}` } : {},
    body: JSON.stringify({
      reconnect_token: reconnectToken,
      device_name: deviceName,
      client_info: clientInfo,
    }),
  });
}

export async function updateDeviceState(
  deviceId,
  {
    status,
    reconnectToken = null,
    sessionId = null,
    lastError = null,
    cameraFacing = null,
    webrtcState = null,
    availableCameras = null,
  }
) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}/state`, {
    method: 'POST',
    skipAuthHeader: Boolean(reconnectToken),
    headers: reconnectToken ? { Authorization: `Bearer ${reconnectToken}` } : {},
    body: JSON.stringify({
      status,
      reconnect_token: reconnectToken,
      session_id: sessionId,
      last_error: lastError,
      camera_facing: cameraFacing,
      webrtc_state: webrtcState,
      available_cameras: availableCameras,
    }),
  });
}

export async function sendDeviceCommand(deviceId, command, { cameraFacing = null } = {}) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}/command`, {
    method: 'POST',
    body: JSON.stringify({
      command,
      camera_facing: cameraFacing,
    }),
  });
}

export async function listDevices() {
  return await request('/api/devices', { method: 'GET' });
}

export async function cleanupDevices(purgeDisconnected = true) {
  return await request(`/api/devices/cleanup?purge_disconnected=${Boolean(purgeDisconnected)}`, {
    method: 'POST',
  });
}

export async function sendDeviceHeartbeat(
  deviceId,
  { fps = 0.0, frameCount = null, batteryLevel = null, latencyMs = null, reconnectToken = null } = {}
) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
    method: 'POST',
    skipAuthHeader: Boolean(reconnectToken),
    headers: reconnectToken ? { Authorization: `Bearer ${reconnectToken}` } : {},
    body: JSON.stringify({
      fps: Number(fps || 0),
      frame_count: frameCount !== null ? Number(frameCount) : null,
      battery_level: batteryLevel,
      latency_ms: latencyMs,
      reconnect_token: reconnectToken,
    }),
  });
}

export async function ingestDeviceFrame(
  deviceId,
  imageBase64,
  { timestamp = null, sessionId = null, reconnectToken = null, clientSeq = null, clientFrameHash = null, fps = null } = {}
) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}/frames`, {
    method: 'POST',
    skipAuthHeader: Boolean(reconnectToken),
    headers: reconnectToken ? { Authorization: `Bearer ${reconnectToken}` } : {},
    body: JSON.stringify({
      image_base64: imageBase64,
      timestamp,
      session_id: sessionId,
      device_id: deviceId,
      reconnect_token: reconnectToken,
      client_seq: clientSeq,
      client_frame_hash: clientFrameHash,
      fps,
    }),
  });
}

export async function disconnectDevice(deviceId, { purge = false } = {}) {
  return await request(`/api/devices/${encodeURIComponent(deviceId)}?purge=${Boolean(purge)}`, {
    method: 'DELETE',
  });
}

// --- Phase 9: Server-Side RBAC, Observer Sessions, WS Tickets & Operational Health ---

export async function getAuthStatus() {
  return await request('/api/auth/status', { method: 'GET' });
}

export async function bootstrapHostSession() {
  return await request('/api/auth/host/bootstrap', { method: 'POST', body: JSON.stringify({}) });
}

export async function setHostAuthLock(locked = true) {
  return await request('/api/auth/host/lock', {
    method: 'POST',
    body: JSON.stringify({ locked: Boolean(locked) }),
  });
}

export async function startDemoSession(label = 'Four-Device Live Demonstration') {
  return await request('/api/auth/session', {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
}

export async function shutdownDemoSession() {
  return await request('/api/auth/session/shutdown', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function createObserverSession({
  label = 'Laptop 2 Observer',
  inviteTtlSeconds = 600,
  sessionTtlSeconds = 14400,
  originOverride = null,
} = {}) {
  return await request('/api/auth/observer-session', {
    method: 'POST',
    body: JSON.stringify({
      label,
      invite_ttl_seconds: Number(inviteTtlSeconds),
      session_ttl_seconds: Number(sessionTtlSeconds),
      origin_override: originOverride || null,
    }),
  });
}

export async function exchangeObserverInvite(inviteCode, clientInfo = {}) {
  return await request('/api/auth/observer/exchange', {
    method: 'POST',
    skipAuthHeader: true,
    body: JSON.stringify({
      invite_code: String(inviteCode || '').trim(),
      client_info: clientInfo,
    }),
  });
}

export async function logoutObserverSession() {
  return await request('/api/auth/observer/logout', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function listObservers() {
  return await request('/api/auth/observers', { method: 'GET' });
}

export async function revokeObserver(observerId) {
  return await request(`/api/auth/observers/${encodeURIComponent(observerId)}/revoke`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function createWsTicket() {
  return await request('/api/auth/ws-ticket', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function getOperationalHealth() {
  return await request('/api/system/health', { method: 'GET' });
}
