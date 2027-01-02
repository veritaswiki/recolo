export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

// The stdio daemon is a local file API. Browser clients only get operations
// on the open vault. All paths for imports and exports come from the gateway.
const READ_METHODS = new Set([
  'vault.state', 'review.render', 'browser.query', 'browser.card_detail',
  'editor.load_note', 'editor.preview', 'stats.report',
  'tag.list', 'editor.check_duplicate', 'media.check',
]);

const WRITE_METHODS = new Set([
  'deck.create', 'deck.rename', 'deck.delete', 'deck.set_limits',
  'review.commit', 'review.undo', 'review.bury', 'review.suspend', 'review.custom_study',
  'browser.bulk', 'editor.save_note', 'editor.save_template', 'editor.delete_note',
  'preset.update', 'preset.evaluate_fsrs',
  'settings.update', 'scheduler.switch', 'scheduler.step_rebuild', 'demo.seed',
]);

export function isWebMethod(method) {
  return READ_METHODS.has(method) || WRITE_METHODS.has(method);
}

export function isMutatingMethod(method, params = {}) {
  if (method === 'media.check') return params.delete_unused === true;
  if (method === 'preset.evaluate_fsrs') return params.optimize === true && params.apply === true;
  return WRITE_METHODS.has(method) || ['anki.import', 'backup.restore', 'scheduler.import_gguf'].includes(method);
}

export function authority(host, port) {
  const name = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${name.toLowerCase()}${port === 80 ? '' : ':' + port}`;
}

export function checkOrigin(req, serverHost, port) {
  const host = req.headers.host?.toLowerCase();
  const accepted = new Set([authority(serverHost, port)]);
  const local = req.socket.localAddress;
  if (local) accepted.add(authority(local.replace(/^::ffff:/, ''), port));
  if (['localhost', '127.0.0.1', '::1', '[::1]'].includes(serverHost)) {
    accepted.add(authority('localhost', port));
    accepted.add(authority('127.0.0.1', port));
    accepted.add(authority('::1', port));
  }
  if (!accepted.has(host)) return false;
  // Native tools have no Origin header. Browser requests must be same-origin,
  // including the port, even when the other origin also runs on localhost.
  if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

export function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
    "form-action 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "media-src 'self' blob:",
  ].join('; '));
}
