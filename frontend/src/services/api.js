/**
 * FrameSeal — Centralized Production API Client
 * Location: frontend/src/services/api.js
 *
 * Strictly communicates with the live FastAPI backend (zero mock mode).
 */

const DEFAULT_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';
const STORAGE_KEY_BASE_URL = 'videointegrity_base_url';

let currentBaseUrl = (localStorage.getItem(STORAGE_KEY_BASE_URL) || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
const configListeners = new Set();

export const apiConfig = {
  getBaseUrl() {
    return currentBaseUrl;
  },

  setBaseUrl(url) {
    currentBaseUrl = String(url || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    localStorage.setItem(STORAGE_KEY_BASE_URL, currentBaseUrl);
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
  const headers = {
    Accept: 'application/json',
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {}),
  };

  try {
    const res = await fetch(url, { ...options, headers });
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

export async function getFrames({ limit = 100, offset = 0, include_image = false, order = 'desc' } = {}) {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    include_image: String(include_image),
    order: String(order),
  });
  return await request(`/api/frames?${params.toString()}`, { method: 'GET' });
}

export async function getChain({ limit = 200, offset = 0 } = {}) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  return await request(`/api/chain?${params.toString()}`, { method: 'GET' });
}

// --- Verification & Tamper Simulation ---

export async function verifyChain({ start_frame_id = null, end_frame_id = null } = {}) {
  return await request('/api/verify', {
    method: 'POST',
    body: JSON.stringify({ start_frame_id, end_frame_id }),
  });
}

export async function simulateTamper({
  tamper_type,
  target_frame_id = null,
  swap_with_frame_id = null,
  details = {},
}) {
  return await request('/api/tamper/simulate', {
    method: 'POST',
    body: JSON.stringify({ tamper_type, target_frame_id, swap_with_frame_id, details }),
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

export async function uploadVideoFile(file) {
  const form = new FormData();
  form.append('file', file);
  return await request('/api/videos/upload', { method: 'POST', body: form });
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
    reset_existing = true,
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
  const url = (customUrl || currentBaseUrl).replace(/\/+$/, '');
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
