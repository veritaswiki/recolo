/**
 * Recolo Web RPC Client, Binary File Transfer & SSE Event Subscriber
 * Zero external dependencies — pure ES module targeting Node 22 gateway (`recolo.rpc.v1`).
 */

// Per-page identity, never persisted or shared with another tab. It lets
// SSE ignore only this page's own writes, including long-running uploads.
export const clientId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
export const isCloud = typeof document !== 'undefined' && document.documentElement?.dataset.runtime === 'sites';
let lastCoreMs = null;
// Only a loaded snapshot or a contiguous local write can acknowledge a
// revision. This cursor also guards a destructive whole-vault restore.
let revision = null;
let requestRefresh = null;
let channel = null;

function clientHeaders() {
  const headers = { 'X-Recolo-Client': clientId };
  if (isCloud) headers['X-Recolo-Zone'] = String(-new Date().getTimezoneOffset() * 60);
  return headers;
}

function recordChange(res, method) {
  if (!isCloud || !res.headers.has('X-Recolo-Revision')) return;
  const current = Number(res.headers.get('X-Recolo-Revision'));
  if (!Number.isSafeInteger(current) || current < 0) return;
  if (method === 'vault.state') {
    revision = current;
  } else if (res.headers.has('X-Recolo-Changed')) {
    if (revision !== null && current > revision) {
      if (current === revision + 1) revision = current;
      else requestRefresh?.();
    }
    channel?.postMessage({ method, source: clientId, revision: current });
  }
}

// A short revision lookup also catches changes from other devices and
// background tabs that missed a broadcast. Only active pages poll the DB.
function subscribeCloud(onEvent) {
  let pending = false;
  let closed = false;
  requestRefresh = () => onEvent({ type: 'reconnected', data: null });
  async function refresh() {
    if (closed || pending || document.hidden) return;
    pending = true;
    try {
      const res = await fetch('/api/revision', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!closed && revision !== null && data.revision > revision) requestRefresh?.();
    } catch { /* Try again when connectivity returns. */ }
    finally { pending = false; }
  }
  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel('recolo-vault');
    channel.onmessage = ({ data }) => onEvent({ type: 'vault-changed', data });
  }
  const timer = setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('online', refresh);
  return () => {
    closed = true;
    requestRefresh = null;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('focus', refresh);
    window.removeEventListener('online', refresh);
    channel?.close();
    channel = null;
  };
}

export class RpcError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status = 400) {
    super(message || code || 'RPC error');
    this.name = 'RpcError';
    this.code = code || 'UNKNOWN_ERROR';
    this.status = status;
  }
}

/**
 * Parse `X-Recolo-Core-Ms` header when available, otherwise fallback to measured latency.
 * @param {Response} res
 * @param {number} fallbackMs
 */
function recordLatency(res, fallbackMs) {
  const hdr = res.headers.get('X-Recolo-Core-Ms');
  if (hdr !== null && hdr !== '') {
    const parsed = Number.parseFloat(hdr);
    if (Number.isFinite(parsed) && parsed >= 0) {
      lastCoreMs = Math.round(parsed * 10) / 10;
      return;
    }
  }
  if (Number.isFinite(fallbackMs) && fallbackMs >= 0) {
    lastCoreMs = Math.round(fallbackMs * 10) / 10;
  }
}

/**
 * Last recorded native Blood core execution time in milliseconds (or null before first call).
 * @returns {number | null}
 */
export function getLastCoreMs() {
  return lastCoreMs;
}

/**
 * Call a `recolo.rpc.v1` method on `/api/rpc`.
 * @param {string} method
 * @param {Record<string, unknown>} [params]
 * @param {{ signal?: AbortSignal, isCurrent?: () => boolean }} [options]
 * @returns {Promise<any>}
 */
export async function rpc(method, params = {}, options = {}) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let res;
  try {
    res = await fetch('/api/rpc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...clientHeaders(),
        Accept: 'application/json',
      },
      body: JSON.stringify({ method, params: params ?? {} }),
      signal: options.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    throw new RpcError('NETWORK_ERROR', err?.message || 'Unable to reach Recolo', 0);
  }

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
  recordLatency(res, elapsed);

  let payload = null;
  try {
    payload = await res.json();
  } catch (_err) {
    throw new RpcError('BAD_RESPONSE', `Invalid JSON response (HTTP ${res.status})`, res.status);
  }

  if (!res.ok || !payload || payload.ok === false) {
    const code = payload?.error?.code || `HTTP_${res.status}`;
    const message = payload?.error?.message || `Request failed (${method})`;
    throw new RpcError(code, message, res.status);
  }

  if (method !== 'vault.state' || !options.isCurrent || options.isCurrent()) recordChange(res, method);
  return payload.result;
}

/**
 * Upload a binary file (`.apkg`, `.gguf`, vault backup) to a gateway transfer endpoint.
 * @param {string} endpoint
 * @param {File | Blob} file
 * @param {Record<string, string>} [headers]
 * @returns {Promise<any>}
 */
export async function uploadFile(endpoint, file, headers = {}) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const reqHeaders = { ...headers, ...clientHeaders() };
  if (isCloud && endpoint === '/api/upload/backup' && revision !== null) reqHeaders['X-Recolo-Revision'] = String(revision);
  if (file && typeof file.name === 'string' && file.name && !reqHeaders['X-Filename'] && !reqHeaders['x-filename']) {
    reqHeaders['X-Filename'] = encodeURIComponent(file.name);
  }
  if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
    reqHeaders['Content-Type'] = 'application/octet-stream';
  }

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: reqHeaders,
      body: file,
    });
  } catch (err) {
    throw new RpcError('NETWORK_ERROR', err?.message || 'File upload failed', 0);
  }

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
  recordLatency(res, elapsed);

  let payload = null;
  try {
    payload = await res.json();
  } catch (_err) {
    throw new RpcError('BAD_RESPONSE', `Invalid JSON response (HTTP ${res.status})`, res.status);
  }

  if (!res.ok || payload?.ok !== true) {
    const code = payload?.error?.code || `HTTP_${res.status}`;
    const message = payload?.error?.message || `Upload failed (${res.status})`;
    throw new RpcError(code, message, res.status);
  }

  recordChange(res, endpoint === '/api/upload/backup' ? 'backup.restore' : 'file.upload');
  return payload && Object.prototype.hasOwnProperty.call(payload, 'result') ? payload.result : payload;
}

/**
 * Subscribe to real-time vault change SSE events from `/api/events` with clean reconnect.
 * @param {(event: { type: string, data: any }) => void} onEvent
 * @returns {() => void} unsubscribe
 */
export function subscribeEvents(onEvent) {
  if (isCloud && typeof onEvent === 'function') return subscribeCloud(onEvent);
  if (typeof EventSource === 'undefined' || typeof onEvent !== 'function') {
    return () => {};
  }

  let es = null;
  let closed = false;
  let connectedOnce = false;
  let retryTimer = null;
  let retryMs = 1000;

  function parseEventData(raw) {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_err) {
      return raw;
    }
  }

  function connect() {
    if (closed) return;
    try {
      es = new EventSource('/api/events');
    } catch (_err) {
      scheduleReconnect();
      return;
    }

    es.onopen = () => {
      retryMs = 1000;
      if (connectedOnce) onEvent({ type: 'reconnected', data: null });
      connectedOnce = true;
    };

    es.addEventListener('vault-changed', (ev) => {
      onEvent({ type: 'vault-changed', data: parseEventData(ev.data) });
    });

    es.onmessage = (ev) => {
      onEvent({ type: 'message', data: parseEventData(ev.data) });
    };

    es.onerror = () => {
      if (closed) return;
      if (es && es.readyState === EventSource.CLOSED) {
        es.close();
        es = null;
        scheduleReconnect();
      }
    };
  }

  function scheduleReconnect() {
    if (closed || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 15000);
  }

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (es) {
      es.close();
      es = null;
    }
  };
}
