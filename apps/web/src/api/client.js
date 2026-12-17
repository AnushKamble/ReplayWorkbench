const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const TOKEN_KEY = 'rw_owner_token';

export function getStoredToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      sessionStorage.setItem(TOKEN_KEY, token);
    } else {
      sessionStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

let onUnauthorizedHandler = null;
export function setOnUnauthorized(fn) {
  onUnauthorizedHandler = fn;
}

async function requestJson(path, options = {}) {
  const headers = { ...options.headers };
  const token = getStoredToken();
  if (token && !headers.authorization) {
    headers.authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined && !headers['content-type']) {
    headers['content-type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return null;
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-json response
  }

  if (res.status === 401) {
    setStoredToken('');
    if (onUnauthorizedHandler) onUnauthorizedHandler();
  }

  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed with status ${res.status}`);
    err.status = res.status;
    err.code = data?.error?.code || 'HTTP_ERROR';
    err.details = data?.error?.details;
    throw err;
  }

  return data;
}

export const api = {
  baseUrl: API_BASE,
  getAuthMode: () => requestJson('/auth/mode'),
  listProjects: () => requestJson('/api/v1/projects'),
  createProject: (payload) =>
    requestJson('/api/v1/projects', { method: 'POST', body: JSON.stringify(payload) }),
  updateProject: (projectId, payload) =>
    requestJson(`/api/v1/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteProject: (projectId) => requestJson(`/api/v1/projects/${projectId}`, { method: 'DELETE' }),
  listRedactionRules: (projectId) => requestJson(`/api/v1/projects/${projectId}/redaction-rules`),
  replaceRedactionRules: (projectId, rules) =>
    requestJson(`/api/v1/projects/${projectId}/redaction-rules`, {
      method: 'PUT',
      body: JSON.stringify({ rules }),
    }),
  listEnvironments: (projectId) => requestJson(`/api/v1/projects/${projectId}/environments`),
  createEnvironment: (projectId, payload) =>
    requestJson(`/api/v1/projects/${projectId}/environments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listCaptures: (projectId, params = {}) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
    }
    const qs = sp.toString();
    return requestJson(`/api/v1/projects/${projectId}/captures${qs ? `?${qs}` : ''}`);
  },
  getCapture: (captureId) => requestJson(`/api/v1/captures/${captureId}`),
  deleteCapture: (captureId) => requestJson(`/api/v1/captures/${captureId}`, { method: 'DELETE' }),
  listAssertions: (captureId) => requestJson(`/api/v1/captures/${captureId}/assertions`),
  createAssertion: (captureId, payload) =>
    requestJson(`/api/v1/captures/${captureId}/assertions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteAssertion: (assertionId) =>
    requestJson(`/api/v1/assertions/${assertionId}`, { method: 'DELETE' }),
  enqueueReplay: (captureId, environmentId, idempotencyKey) =>
    requestJson(`/api/v1/captures/${captureId}/replays`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(environmentId ? { environmentId } : {}),
    }),
  getReplay: (replayId) => requestJson(`/api/v1/replays/${replayId}`),
  listCaptureReplays: (captureId) => requestJson(`/api/v1/captures/${captureId}/replays`),
};
