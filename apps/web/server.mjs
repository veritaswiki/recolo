import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { packDirectoryToTarGz, prepareUploadedBackupPath } from './backup-archive.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { RpcBridge, RpcError } from './rpc-bridge.mjs';
import { HttpError, applySecurityHeaders, authority, checkOrigin, isMutatingMethod, isWebMethod } from './gateway-policy.mjs';

export { isMutatingMethod };

export const GATEWAY_VERSION = '0.7.0-web';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SERVER_DIR, '..', '..');
const DEFAULT_PUBLIC_DIR = path.join(SERVER_DIR, 'public');
const DEFAULT_KATEX_DIR = path.join(REPO_ROOT, 'assets', 'katex');
const DEFAULT_FAVICON_PATH = path.join(REPO_ROOT, 'assets', 'icons', 'Recolo.svg');

const MAX_RPC_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_MEDIA_UPLOAD_BYTES = 64 * 1024 * 1024; // 64 MiB
const MAX_APKG_UPLOAD_BYTES = 256 * 1024 * 1024; // 256 MiB
const MAX_GGUF_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const MAX_BACKUP_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const SSE_PING_INTERVAL_MS = 25_000;

const MEDIA_CSP =
  "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

const ALLOWED_MEDIA_UPLOAD_EXTS = [
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg',
  '.mp3', '.wav', '.m4a', '.ogg', '.oga', '.opus', '.flac', '.aac', '.webm',
];

const DANGEROUS_MEDIA_SERVE_EXTS = new Set(['.html', '.htm', '.xhtml', '.js', '.mjs']);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
});

const ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.map', '.json', '.webmanifest',
  '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico',
  '.woff', '.woff2', '.ttf', '.otf',
  '.wav', '.mp3', '.m4a', '.ogg', '.opus', '.flac', '.webm', '.mp4',
]);


function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function detectCoreBinary(repoRoot = REPO_ROOT, env = process.env) {
  if (env.RECOLO_BIN) {
    return path.resolve(expandHome(env.RECOLO_BIN));
  }
  const candidates = [
    path.join(repoRoot, 'build', 'recolo-web-core'),
    path.join(repoRoot, 'build', 'recolo-linux'),
    path.join(repoRoot, 'build', 'recolo-linux-desktop'),
    path.join(repoRoot, 'build', 'recolo-linux-desktop-dev'),
    path.join(repoRoot, 'build', 'recolo-desktop'),
  ];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return candidates[0];
}

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const opts = {
    vault: env.RECOLO_VAULT || '',
    port: env.RECOLO_PORT || '4173',
    host: env.RECOLO_HOST || '127.0.0.1',
    bin: env.RECOLO_BIN || '',
    authToken: env.RECOLO_AUTH_TOKEN || '',
    demo: env.RECOLO_DEMO === '1' || env.RECOLO_DEMO === 'true',
    buildIfMissing: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--build-if-missing') {
      opts.buildIfMissing = true;
      continue;
    }
    if (arg === '--demo') {
      opts.demo = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx !== -1 ? arg.slice(eqIdx + 1) : null;

    const readValue = () => {
      if (inlineVal !== null && inlineVal.trim()) return inlineVal;
      if (inlineVal !== null || !argv[i + 1]?.trim() || argv[i + 1].startsWith('--') || argv[i + 1] === '-h') {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case '--vault':
        opts.vault = readValue();
        break;
      case '--port':
        opts.port = readValue();
        break;
      case '--host':
        opts.host = readValue();
        break;
      case '--bin':
        opts.bin = readValue();
        break;
      case '--token':
        opts.authToken = readValue();
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!/^\d+$/.test(opts.port) || Number(opts.port) > 65535) {
    throw new Error(`Invalid port: ${opts.port}`);
  }

  opts.port = Number(opts.port);
  if (opts.host === '[::1]') opts.host = '::1';
  opts.vault = path.resolve(expandHome(opts.vault || path.join(os.homedir(), '.recolo', opts.demo ? 'demo' : 'vault')));
  if (opts.bin) opts.buildIfMissing = false;
  opts.bin = opts.bin ? path.resolve(expandHome(opts.bin)) : detectCoreBinary(REPO_ROOT, env);
  return opts;
}

function isLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function verifyAuthToken(req, urlObj, expectedToken) {
  if (!expectedToken) return true;
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const headerTok = typeof req.headers['x-recolo-token'] === 'string' ? req.headers['x-recolo-token'].trim() : '';
  const queryTok = urlObj?.searchParams?.get('token') || '';
  const candidate = bearer || headerTok || queryTok;
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(body);
}

function sendText(res, statusCode, text, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(text, 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(body);
}

async function readRawBody(req, maxBytes) {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`);
    }
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    throw new HttpError(400, 'EMPTY_BODY', 'Request body is empty');
  }
  return Buffer.concat(chunks, total);
}

async function readJsonBody(req, maxBytes) {
  const buf = await readRawBody(req, maxBytes);
  const text = buf.toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
}

/**
 * Extracts `{ filename, data }` from either a raw binary upload (using `X-Filename`)
 * or a `multipart/form-data` single-file upload without external dependencies.
 */
function parseMultipartSingleFile(bodyBuf, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!match) {
    throw new HttpError(400, 'INVALID_MULTIPART', 'Missing multipart boundary');
  }
  const boundary = `--${match[1] || match[2]}`;
  const boundaryBytes = Buffer.from(boundary, 'utf8');
  const firstIdx = bodyBuf.indexOf(boundaryBytes);
  if (firstIdx === -1) {
    throw new HttpError(400, 'INVALID_MULTIPART', 'Multipart boundary not found in body');
  }

  let cursor = firstIdx + boundaryBytes.length;
  while (cursor < bodyBuf.length) {
    if (bodyBuf[cursor] === 0x2d && bodyBuf[cursor + 1] === 0x2d) break; // '--' end
    if (bodyBuf[cursor] === 0x0d && bodyBuf[cursor + 1] === 0x0a) cursor += 2;
    else if (bodyBuf[cursor] === 0x0a) cursor += 1;

    const headerEndCrlf = bodyBuf.indexOf(Buffer.from('\r\n\r\n'), cursor);
    const headerEndLf = headerEndCrlf === -1 ? bodyBuf.indexOf(Buffer.from('\n\n'), cursor) : -1;
    const headerEnd = headerEndCrlf !== -1 ? headerEndCrlf : headerEndLf;
    const sepLen = headerEndCrlf !== -1 ? 4 : 2;
    if (headerEnd === -1) break;

    const headersText = bodyBuf.subarray(cursor, headerEnd).toString('utf8');
    const dataStart = headerEnd + sepLen;
    const nextBoundary = bodyBuf.indexOf(boundaryBytes, dataStart);
    if (nextBoundary === -1) break;

    let dataEnd = nextBoundary;
    if (bodyBuf[dataEnd - 2] === 0x0d && bodyBuf[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (bodyBuf[dataEnd - 1] === 0x0a) dataEnd -= 1;

    const fnMatch = /filename="([^"]*)"/i.exec(headersText);
    if (fnMatch) {
      return {
        filename: fnMatch[1],
        data: bodyBuf.subarray(dataStart, dataEnd),
      };
    }
    cursor = nextBoundary + boundaryBytes.length;
  }
  throw new HttpError(400, 'INVALID_MULTIPART', 'No file part found in multipart upload');
}

async function streamBodyToFile(req, destPath, maxBytes) {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Upload exceeds maximum size of ${maxBytes} bytes`);
    }
  }

  const out = fs.createWriteStream(destPath, { flags: 'wx', mode: 0o600 });
  let total = 0;

  try {
    await new Promise((resolve, reject) => {
      let finished = false;
      const fail = (err) => {
        if (finished) return;
        finished = true;
        req.unpipe?.(out);
        out.destroy();
        reject(err);
      };

      out.on('error', fail);
      req.on('error', fail);
      req.on('aborted', () => fail(new HttpError(400, 'UPLOAD_ABORTED', 'Client aborted upload')));

      req.on('data', (chunk) => {
        if (finished) return;
        total += chunk.length;
        if (total > maxBytes) {
          req.pause();
          fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', `Upload exceeds maximum size of ${maxBytes} bytes`));
          return;
        }
        if (!out.write(chunk)) {
          req.pause();
          out.once('drain', () => {
            if (!finished) req.resume();
          });
        }
      });

      req.on('end', () => {
        if (finished) return;
        out.end(() => {
          if (finished) return;
          finished = true;
          resolve();
        });
      });
    });
  } catch (err) {
    await fsp.rm(destPath, { force: true }).catch(() => {});
    throw err;
  }

  if (total === 0) {
    await fsp.rm(destPath, { force: true }).catch(() => {});
    throw new HttpError(400, 'EMPTY_BODY', 'Uploaded file is empty');
  }

  return total;
}

function sanitizeFilename(rawHeader, fallbackName, allowedExtensions) {
  if (!rawHeader || typeof rawHeader !== 'string') return fallbackName;
  let decoded = rawHeader;
  try {
    decoded = decodeURIComponent(rawHeader);
  } catch {
    decoded = rawHeader;
  }
  const base = path.basename(decoded).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return fallbackName;
  if (allowedExtensions && allowedExtensions.length > 0) {
    const lower = base.toLowerCase();
    const matches = allowedExtensions.some((ext) => lower.endsWith(ext));
    if (!matches) return fallbackName;
  }
  return base.slice(0, 128);
}

/**
 * Strictly confines a raw URL subpath inside `rootDir`.
 * Rejects `..`, null bytes, backslashes, and symlinks escaping `rootDir` with HTTP 403.
 *
 * @param {string} rootDir
 * @param {string} rawSubpath
 * @returns {Promise<{ status: 200, filePath: string, stat: fs.Stats } | { status: 400 | 403 | 404 }>}
 */
export async function resolveConfinedFile(rootDir, rawSubpath) {
  if (typeof rawSubpath !== 'string') {
    return { status: 403 };
  }

  if (
    rawSubpath.includes('\0') ||
    /%00/i.test(rawSubpath) ||
    rawSubpath.includes('\\') ||
    /%5c/i.test(rawSubpath) ||
    /(^|\/)\.\.(\/|$)/.test(rawSubpath)
  ) {
    return { status: 403 };
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawSubpath);
  } catch {
    return { status: 400 };
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { status: 403 };
  }

  const trimmed = decoded.replace(/^\/+/, '');
  if (trimmed.length === 0) {
    return { status: 403 };
  }

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.' || seg.length === 0) {
      return { status: 403 };
    }
  }

  const resolvedRoot = path.resolve(rootDir);
  const candidate = path.resolve(resolvedRoot, ...segments);
  const rootPrefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  if (!candidate.startsWith(rootPrefix)) {
    return { status: 403 };
  }

  let realRoot;
  try {
    if ((await fsp.lstat(resolvedRoot)).isSymbolicLink()) return { status: 403 };
    realRoot = await fsp.realpath(resolvedRoot);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 404 };
    return { status: 403 };
  }
  const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;

  let current = realRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    let lst;
    try {
      lst = await fsp.lstat(current);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        return { status: 404 };
      }
      return { status: 403 };
    }
    if (lst.isSymbolicLink()) {
      let resolvedLink;
      try {
        resolvedLink = await fsp.realpath(current);
      } catch {
        return { status: 403 };
      }
      if (resolvedLink !== realRoot && !resolvedLink.startsWith(realRootPrefix)) {
        return { status: 403 };
      }
    }
  }

  let realTarget;
  try {
    realTarget = await fsp.realpath(candidate);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 404 };
    return { status: 403 };
  }

  if (!realTarget.startsWith(realRootPrefix)) {
    return { status: 403 };
  }

  let stat;
  try {
    stat = await fsp.stat(realTarget);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 404 };
    return { status: 403 };
  }

  if (!stat.isFile()) {
    return { status: 403 };
  }

  return { status: 200, filePath: realTarget, stat };
}

function parseByteRange(rangeHeader, fileSize) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { invalid: true };
  const spec = trimmed.slice(6).trim();
  if (spec.includes(',')) return { invalid: true };
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return { invalid: true };

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (fileSize === 0) {
    return { unsatisfiable: true };
  }

  let start;
  let end;
  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) return { invalid: true };
    const suffixLen = Number.parseInt(endStr, 10);
    if (suffixLen <= 0) return { unsatisfiable: true };
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    if (!/^\d+$/.test(startStr)) return { invalid: true };
    start = Number.parseInt(startStr, 10);
    if (endStr === '') {
      end = fileSize - 1;
    } else {
      if (!/^\d+$/.test(endStr)) return { invalid: true };
      end = Number.parseInt(endStr, 10);
    }
  }

  if (start < 0 || start >= fileSize || end < start) {
    return { unsatisfiable: true };
  }
  end = Math.min(end, fileSize - 1);
  return { start, end };
}

async function serveFile(req, res, filePath, stat, options = {}) {
  const { cacheControl = 'no-cache', allowRange = false, extraHeaders = {} } = options;
  const mimeType = extraHeaders['Content-Type'] ?? res.getHeader('Content-Type') ?? getMimeType(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();

  res.setHeader('Content-Type', mimeType);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', lastModified);
  res.setHeader('Cache-Control', cacheControl);
  if (allowRange) {
    res.setHeader('Accept-Ranges', 'bytes');
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }

  const isHead = req.method === 'HEAD';
  const rangeHeader = allowRange ? req.headers.range : undefined;

  if (!rangeHeader && req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    res.end();
    return;
  }

  let streamOpts;
  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, stat.size);
    if (!parsed || parsed.invalid || parsed.unsatisfiable) {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.setHeader('Content-Length', 0);
      res.end();
      return;
    }
    const { start, end } = parsed;
    const chunkLen = end - start + 1;
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', chunkLen);
    if (isHead) {
      res.end();
      return;
    }
    streamOpts = { start, end };
  } else {
    res.statusCode = 200;
    res.setHeader('Content-Length', stat.size);
    if (isHead) {
      res.end();
      return;
    }
  }

  const stream = fs.createReadStream(filePath, streamOpts);
  res.once('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      sendText(res, 500, 'Internal Server Error');
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  stream.pipe(res);
}

// ============================================================================
// Gateway Server Factory
// ============================================================================

export function createGatewayServer(options) {
  const vaultDir = path.resolve(options.vaultDir);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const demo = Boolean(options.demo);
  const authToken = options.authToken ? String(options.authToken) : '';
  const publicDir = path.resolve(options.publicDir ?? DEFAULT_PUBLIC_DIR);
  const katexDir = path.resolve(options.katexDir ?? DEFAULT_KATEX_DIR);
  const faviconPath = path.resolve(options.faviconPath ?? DEFAULT_FAVICON_PATH);
  const logger = options.logger ?? console;
  const ssePingIntervalMs = options.ssePingIntervalMs ?? SSE_PING_INTERVAL_MS;

  fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });

  const bridge =
    options.bridge ??
    new RpcBridge({
      binPath: options.binPath,
      vaultDir,
      defaultTimeoutMs: options.defaultTimeoutMs,
      longTimeoutMs: options.longTimeoutMs,
      baseBackoffMs: options.baseBackoffMs,
      maxBackoffMs: options.maxBackoffMs,
      shutdownGraceMs: options.shutdownGraceMs,
      logger,
    });

  /** @type {Set<http.ServerResponse>} */
  const sseClients = new Set();

  const pingTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, ssePingIntervalMs);
  pingTimer.unref?.();

  function broadcastSse(eventName, payload) {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        if (!client.writableEnded && !client.destroyed) {
          client.write(frame);
        } else {
          sseClients.delete(client);
        }
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function notifyChange(req, method) {
    const client = req.headers['x-recolo-client'];
    const source = typeof client === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(client) ? client : null;
    broadcastSse('vault-changed', { method, source, ts: Date.now() });
  }

  function handleSse(req, res) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write('retry: 3000\n: connected\n\n');

    sseClients.add(res);
    const cleanup = () => {
      sseClients.delete(res);
    };
    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);
  }

  async function handleRpc(req, res) {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new HttpError(415, 'INVALID_CONTENT_TYPE', 'RPC requests require application/json');
    }
    const body = await readJsonBody(req, MAX_RPC_BODY_BYTES);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'INVALID_REQUEST', 'RPC payload must be a JSON object');
    }
    const { method } = body;
    const params = body.params === undefined || body.params === null ? {} : body.params;
    if (typeof method !== 'string' || method.length === 0 || method.length > 128) {
      throw new HttpError(400, 'INVALID_METHOD', 'Field "method" must be a non-empty string');
    }
    if (!isWebMethod(method)) {
      throw new HttpError(403, 'METHOD_NOT_ALLOWED', 'This method is unavailable through the browser RPC endpoint');
    }
    if (typeof params !== 'object' || Array.isArray(params)) {
      throw new HttpError(400, 'INVALID_PARAMS', 'Field "params" must be a JSON object');
    }

    try {
      const { result, coreMs } = await bridge.callTimed(method, params);
      if (isMutatingMethod(method, params)) {
        notifyChange(req, method);
      }
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      if (err instanceof RpcError || err?.isRpcError) {
        const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
        const headers = typeof err.coreMs === 'number' ? { 'X-Recolo-Core-Ms': err.coreMs.toFixed(2) } : {};
        sendJson(res, status, { ok: false, error: { code: err.code, message: err.message } }, headers);
        return;
      }
      throw err;
    }
  }

  async function handleUploadMedia(req, res) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    let rawName = '';
    let dataBuf;

    if (ct.includes('multipart/form-data')) {
      const fullBuf = await readRawBody(req, MAX_MEDIA_UPLOAD_BYTES);
      const part = parseMultipartSingleFile(fullBuf, req.headers['content-type'] || '');
      rawName = part.filename || '';
      dataBuf = part.data;
    } else {
      rawName = typeof req.headers['x-filename'] === 'string' ? req.headers['x-filename'] : '';
      dataBuf = await readRawBody(req, MAX_MEDIA_UPLOAD_BYTES);
    }

    if (!dataBuf || dataBuf.length === 0) {
      throw new HttpError(400, 'EMPTY_BODY', 'Uploaded media file is empty');
    }

    let decodedName = rawName;
    try {
      decodedName = decodeURIComponent(rawName);
    } catch {
      decodedName = rawName;
    }
    const baseClean = path.basename(decodedName || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
    const ext = path.extname(baseClean).toLowerCase();
    if (!ext || !ALLOWED_MEDIA_UPLOAD_EXTS.includes(ext)) {
      throw new HttpError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        `Unsupported media file extension "${ext || '(none)'}" (allowed: ${ALLOWED_MEDIA_UPLOAD_EXTS.join(', ')})`,
      );
    }

    const stemRaw = baseClean
      .slice(0, baseClean.length - ext.length)
      .replace(/\.{2,}/g, '_')
      .replace(/^\.+|\.+$/g, '') || 'media';
    const stem = stemRaw.slice(0, 80).replace(/\.+$/, '') || 'media';
    const shaHex = crypto.createHash('sha256').update(dataBuf).digest('hex');

    const mediaDir = path.join(vaultDir, 'media');
    await fsp.mkdir(mediaDir, { recursive: true });

    const existingByKey = new Map();
    for (const entry of await fsp.readdir(mediaDir)) {
      const key = entry.normalize('NFC').toLowerCase();
      if (!existingByKey.has(key)) existingByKey.set(key, entry);
    }

    let finalName = null;
    for (const candidate of [`${stem}${ext}`, `${stem}-${shaHex.slice(0, 8)}${ext}`]) {
      const existingName = existingByKey.get(candidate.normalize('NFC').toLowerCase());
      if (!existingName) {
        finalName = candidate;
        break;
      }
      try {
        const existingBuf = await fsp.readFile(path.join(mediaDir, existingName));
        const existingSha = crypto.createHash('sha256').update(existingBuf).digest('hex');
        if (existingSha === shaHex) {
          sendJson(res, 200, {
            ok: true,
            result: {
              filename: existingName,
              rel_path: `media/${existingName}`,
              url: `/media/${encodeURIComponent(existingName)}`,
              bytes: dataBuf.length,
              mime: getMimeType(existingName),
              deduplicated: true,
            },
          });
          return;
        }
      } catch {
        // Entry disappeared or is unreadable; try the hashed candidate instead.
      }
    }
    if (!finalName) {
      throw new HttpError(409, 'MEDIA_CONFLICT', 'Media filename conflict');
    }

    const finalPath = path.join(mediaDir, finalName);
    const tmpPath = path.join(mediaDir, `.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`);
    try {
      await fsp.writeFile(tmpPath, dataBuf, { mode: 0o644, flag: 'wx' });
      await fsp.rename(tmpPath, finalPath);
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw err;
    }

    broadcastSse('vault-changed', { method: 'media.upload', filename: finalName, ts: Date.now() });
    sendJson(res, 200, {
      ok: true,
      result: {
        filename: finalName,
        rel_path: `media/${finalName}`,
        url: `/media/${encodeURIComponent(finalName)}`,
        bytes: dataBuf.length,
        mime: getMimeType(finalName),
        deduplicated: false,
      },
    });
  }

  async function handleUploadApkg(req, res) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-apkg-'));
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      const filename = sanitizeFilename(req.headers['x-filename'], 'upload.apkg', ['.apkg', '.colpkg']);
      const tmpPath = path.join(tmpDir, filename);
      await streamBodyToFile(req, tmpPath, MAX_APKG_UPLOAD_BYTES);
      const { result, coreMs } = await bridge.callTimed('anki.import', { path: tmpPath });
      await cleanup();
      notifyChange(req, 'anki.import');
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      await cleanup();
      if (err instanceof RpcError || err?.isRpcError) {
        const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
        sendJson(
          res,
          status,
          { ok: false, error: { code: err.code, message: err.message } },
          typeof err.coreMs === 'number' ? { 'X-Recolo-Core-Ms': err.coreMs.toFixed(2) } : {},
        );
        return;
      }
      throw err;
    } finally {
      await cleanup();
    }
  }

  async function handleDownloadApkg(req, res, urlObj) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-apkg-out-'));
    try {
      const deckPrefix = urlObj.searchParams.get('deck_prefix') || '';
      const outPath = path.join(tmpDir, 'recolo-export.apkg');
      const params = deckPrefix ? { path: outPath, deck_prefix: deckPrefix } : { path: outPath };
      const { coreMs } = await bridge.callTimed('anki.export', params);

      const stat = await fsp.stat(outPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="recolo-export.apkg"');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Recolo-Core-Ms', coreMs.toFixed(2));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await pipeline(fs.createReadStream(outPath), res);
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof RpcError || err?.isRpcError) {
        const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
        sendJson(res, status, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      throw err;
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function handleUploadGguf(req, res) {
    // The core persists this exact path for future launches. Keep successful
    // imports private and outside media/ so they cannot be served or exported.
    const modelDir = await fsp.mkdtemp(path.join(vaultDir, '.recolo-model-'));
    let imported = false;
    try {
      const filename = sanitizeFilename(req.headers['x-filename'], 'model.gguf', ['.gguf']);
      const modelPath = path.join(modelDir, filename);
      await streamBodyToFile(req, modelPath, MAX_GGUF_UPLOAD_BYTES);
      const { result, coreMs } = await bridge.callTimed('scheduler.import_gguf', { path: modelPath });
      imported = true;
      notifyChange(req, 'scheduler.import_gguf');
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      if (!imported) await fsp.rm(modelDir, { recursive: true, force: true });
      if (!err?.isRpcError) throw err;
      const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
      sendJson(
        res,
        status,
        { ok: false, error: { code: err.code, message: err.message } },
        typeof err.coreMs === 'number' ? { 'X-Recolo-Core-Ms': err.coreMs.toFixed(2) } : {},
      );
    }
  }

  async function handleDownloadBackup(req, res) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-backup-out-'));
    try {
      const exportTarget = path.join(tmpDir, 'backup');
      const { coreMs } = await bridge.callTimed('backup.export', { path: exportTarget });
      const downloadPath = path.join(tmpDir, 'recolo-backup.tar.gz');
      const downloadName = `recolo-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      await packDirectoryToTarGz(exportTarget, downloadPath);
      const outStat = await fsp.stat(downloadPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('Content-Length', outStat.size);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Recolo-Core-Ms', coreMs.toFixed(2));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await pipeline(fs.createReadStream(downloadPath), res);
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (err instanceof RpcError || err?.isRpcError) {
        const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
        sendJson(res, status, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      throw err;
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function handleUploadBackup(req, res) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-backup-in-'));
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      const uploadPath = path.join(tmpDir, 'upload.bin');
      await streamBodyToFile(req, uploadPath, MAX_BACKUP_UPLOAD_BYTES);

      const restorePath = await prepareUploadedBackupPath(uploadPath, tmpDir);
      const { result, coreMs } = await bridge.callTimed('backup.restore', { path: restorePath });
      await cleanup();
      notifyChange(req, 'backup.restore');
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      await cleanup();
      if (err instanceof RpcError || err?.isRpcError) {
        const status = Number.isInteger(err.statusCode) ? err.statusCode : 400;
        sendJson(
          res,
          status,
          { ok: false, error: { code: err.code, message: err.message } },
          typeof err.coreMs === 'number' ? { 'X-Recolo-Core-Ms': err.coreMs.toFixed(2) } : {},
        );
        return;
      }
      throw err;
    } finally {
      await cleanup();
    }
  }

  async function handleStatic(req, res, rawPath) {
    if (
      rawPath.includes('\0') ||
      /%00/i.test(rawPath) ||
      rawPath.includes('\\') ||
      /%5c/i.test(rawPath) ||
      /(^|\/)\.\.(\/|$)/.test(rawPath)
    ) {
      sendText(res, 403, 'Forbidden');
      return;
    }

    const cleanRaw = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
    const isRoot = cleanRaw === '/' || cleanRaw === '';
    if (!isRoot) {
      const resolved = await resolveConfinedFile(publicDir, cleanRaw.slice(1));
      if (resolved.status === 200) {
        await serveFile(req, res, resolved.filePath, resolved.stat, {
          cacheControl: 'no-cache',
          allowRange: false,
        });
        return;
      }
      if (resolved.status === 403 || resolved.status === 400) {
        sendText(res, resolved.status, resolved.status === 403 ? 'Forbidden' : 'Bad Request');
        return;
      }
      const ext = path.extname(cleanRaw).toLowerCase();
      if (ASSET_EXTENSIONS.has(ext)) {
        sendText(res, 404, 'Not Found');
        return;
      }
    }

    const indexPath = path.join(publicDir, 'index.html');
    try {
      const stat = await fsp.stat(indexPath);
      if (stat.isFile()) {
        await serveFile(req, res, indexPath, stat, {
          cacheControl: 'no-cache',
          allowRange: false,
        });
        return;
      }
    } catch {
      // Index not built yet.
    }
    sendText(res, 404, 'Web UI assets not found (apps/web/public/index.html missing)');
  }

  async function routeRequest(req, res) {
    const boundPort = server.address()?.port ?? port;
    applySecurityHeaders(res);
    if (!checkOrigin(req, host, boundPort)) {
      sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN_ORIGIN', message: 'Host or origin not allowed' } });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
      res.end();
      return;
    }

    // Preserve raw path BEFORE URL normalization so `/media/../vault.sqlite3` cannot escape `/media/` routing!
    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

    let urlObj;
    try {
      urlObj = new URL(rawUrl, `http://${authority(host, boundPort)}`);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    const method = req.method || 'GET';

    if (authToken && (rawPath.startsWith('/api/') && rawPath !== '/api/health' || rawPath.startsWith('/media/'))) {
      if (!verifyAuthToken(req, urlObj, authToken)) {
        sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Valid Recolo auth token required' } });
        return;
      }
    }

    // 1. Confined vault media serving (with full HTTP Range support + sandbox CSP)
    if (rawPath.startsWith('/media/') || rawPath === '/media') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed');
        return;
      }
      const sub = rawPath.startsWith('/media/') ? rawPath.slice('/media/'.length) : '';
      const resolved = await resolveConfinedFile(path.join(vaultDir, 'media'), sub);
      if (resolved.status !== 200) {
        sendText(res, resolved.status, resolved.status === 403 ? 'Forbidden' : resolved.status === 400 ? 'Bad Request' : 'Not Found');
        return;
      }
      // Imported attachments are data, never application code. Revalidate
      // on every load because restore can replace a file at the same URL.
      const ext = path.extname(resolved.filePath).toLowerCase();
      const mediaHeaders = { 'Content-Security-Policy': MEDIA_CSP };
      if (DANGEROUS_MEDIA_SERVE_EXTS.has(ext) || !/^(image|audio|video)\//.test(getMimeType(resolved.filePath))) {
        const baseName = path.basename(resolved.filePath);
        const asciiName = baseName.replace(/[^\x20-\x7e]|["\\]/g, '_') || 'attachment';
        mediaHeaders['Content-Disposition'] = `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(baseName)}`;
        mediaHeaders['Content-Type'] = 'application/octet-stream';
      }
      await serveFile(req, res, resolved.filePath, resolved.stat, {
        cacheControl: 'private, no-store',
        allowRange: true,
        extraHeaders: mediaHeaders,
      });
      return;
    }

    // 2. Confined offline KaTeX assets with immutable caching
    if (rawPath.startsWith('/katex/') || rawPath === '/katex') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed');
        return;
      }
      const sub = rawPath.startsWith('/katex/') ? rawPath.slice('/katex/'.length) : '';
      const resolved = await resolveConfinedFile(katexDir, sub);
      if (resolved.status !== 200) {
        sendText(res, resolved.status, resolved.status === 403 ? 'Forbidden' : resolved.status === 400 ? 'Bad Request' : 'Not Found');
        return;
      }
      await serveFile(req, res, resolved.filePath, resolved.stat, {
        cacheControl: 'public, max-age=31536000, immutable',
        allowRange: false,
      });
      return;
    }

    // 3. Favicon
    if (rawPath === '/favicon.svg') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed');
        return;
      }
      try {
        const stat = await fsp.stat(faviconPath);
        await serveFile(req, res, faviconPath, stat, {
          cacheControl: 'public, max-age=86400',
          allowRange: false,
        });
      } catch {
        sendText(res, 404, 'Not Found');
      }
      return;
    }

    // 4. API endpoints
    if (rawPath === '/api/health') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET /api/health' } });
        return;
      }
      const core = bridge.health();
      const payload = {
        ok: core.status === 'running',
        version: GATEWAY_VERSION,
        vault_path: vaultDir,
        auth_required: Boolean(authToken),
        core,
      };
      if (method === 'HEAD') {
        const bodyLen = Buffer.byteLength(JSON.stringify(payload), 'utf8');
        res.statusCode = payload.ok ? 200 : 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', bodyLen);
        res.setHeader('Cache-Control', 'no-store');
        res.end();
        return;
      }
      sendJson(res, payload.ok ? 200 : 503, payload);
      return;
    }

    if (rawPath === '/api/events') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET /api/events' } });
        return;
      }
      handleSse(req, res);
      return;
    }

    if (rawPath === '/api/rpc') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/rpc' } });
        return;
      }
      await handleRpc(req, res);
      return;
    }

    if (rawPath === '/api/upload/media') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/upload/media' } });
        return;
      }
      await handleUploadMedia(req, res);
      return;
    }

    if (rawPath === '/api/upload/apkg') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/upload/apkg' } });
        return;
      }
      await handleUploadApkg(req, res);
      return;
    }

    if (rawPath === '/api/download/apkg') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET /api/download/apkg' } });
        return;
      }
      await handleDownloadApkg(req, res, urlObj);
      return;
    }

    if (rawPath === '/api/upload/gguf') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/upload/gguf' } });
        return;
      }
      await handleUploadGguf(req, res);
      return;
    }

    if (rawPath === '/api/download/backup') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET /api/download/backup' } });
        return;
      }
      await handleDownloadBackup(req, res);
      return;
    }

    if (rawPath === '/api/upload/backup') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST /api/upload/backup' } });
        return;
      }
      await handleUploadBackup(req, res);
      return;
    }

    if (rawPath.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `Unknown API route: ${rawPath}` } });
      return;
    }

    // 5. Static frontend files & SPA fallback
    if (method !== 'GET' && method !== 'HEAD') {
      sendText(res, 405, 'Method Not Allowed');
      return;
    }
    await handleStatic(req, res, rawPath);
  }

  const server = http.createServer((req, res) => {
    routeRequest(req, res).catch((err) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      logger.error?.(`[recolo-web] unhandled error on ${req.method} ${req.url}:`, err);
      sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: err?.message || 'Internal server error' } });
    });
  });

  server.requestTimeout = 0;

  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(pingTimer);

    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already closed client.
      }
    }
    sseClients.clear();

    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });

    await bridge.close();
  }

  async function seedDemoIfEmpty(state) {
    const deckCount = Array.isArray(state?.decks) ? state.decks.length : (state?.totals?.decks ?? 0);
    if (deckCount === 0) {
      const seeded = await bridge.call('demo.seed', {});
      return seeded.seeded;
    }
    return false;
  }

  async function listen() {
    bridge.start();

    // A spawned process may immediately fail to open a locked or damaged
    // vault. Only advertise the gateway after a complete RPC round trip.
    const state = await bridge.call('vault.state', { include_review: false });
    const demoSeeded = demo && await seedDemoIfEmpty(state);

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
    const url = `http://${urlHost}:${actualPort}`;
    return { url, host, port: actualPort, demoSeeded };
  }

  return {
    server,
    bridge,
    listen,
    close,
    broadcastSse,
    getSseClientCount: () => sseClients.size,
  };
}

function printHelp() {
  process.stdout.write(
    [
      `Recolo Web Gateway v${GATEWAY_VERSION}`,
      '',
      'Usage: node apps/web/server.mjs [options]',
      '',
      'Options:',
      '  --vault <dir>   Vault directory (default: $RECOLO_VAULT or ~/.recolo/vault, ~/.recolo/demo with --demo)',
      '  --port <n>      HTTP listen port (default: $RECOLO_PORT or 4173)',
      '  --host <ip>     HTTP listen host (default: $RECOLO_HOST or 127.0.0.1)',
      '  --bin <path>    Path to recolo native binary (default: auto-detected build/recolo-web-core or build/recolo-linux)',
      '  --token <tok>   Optional shared secret token ($RECOLO_AUTH_TOKEN) for /api/* and /media/*',
      '  --demo          Seed an empty vault with examples (defaults to a separate demo vault)',
      '  --build-if-missing  Build the native RPC core if no binary was specified or found',
      '  -h, --help      Show this help message',
      '',
    ].join('\n'),
  );
}

function buildCore(destination) {
  const dir = path.dirname(destination);
  fs.mkdirSync(dir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dir, '.recolo-build-'));
  try {
    const output = path.join(staging, 'core');
    console.error('[recolo-web] Building native RPC core...');
    for (const [command, ...args] of [
      ['scripts/fetch-locked.sh'],
      ['blood', '--frozen', 'build', 'recolo.app.main', '--release', '-o', output],
    ]) {
      const result = spawnSync(command, args, { cwd: REPO_ROOT, stdio: 'inherit' });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`${command} failed. See the native build prerequisites in README.md.`);
    }
    fs.renameSync(output, destination);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(`[recolo-web] ${err.message}`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  try {
    if (opts.buildIfMissing && !fs.existsSync(opts.bin)) buildCore(opts.bin);
    if (!fs.statSync(opts.bin).isFile()) throw new Error('Expected an executable file');
    fs.accessSync(opts.bin, fs.constants.X_OK);
  } catch (err) {
    console.error(`[recolo-web] Cannot use ${opts.bin}: ${err.message}`);
    console.error('[recolo-web] Run `scripts/run-web.sh` or pass `--bin <path>`.');
    process.exit(1);
  }
  if (!isLocalHostname(opts.host) && !opts.authToken) {
    console.warn('[recolo-web] Bound to non-loopback host without --token / $RECOLO_AUTH_TOKEN; anyone who can connect can read and modify the vault.');
  }

  const gateway = createGatewayServer({
    binPath: opts.bin,
    vaultDir: opts.vault,
    host: opts.host,
    port: opts.port,
    authToken: opts.authToken,
    demo: opts.demo,
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`\n[recolo-web] Received ${signal}, shutting down cleanly...`);
    try {
      await gateway.close();
      process.exit(0);
    } catch (err) {
      console.error('[recolo-web] Shutdown error:', err);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    const { url, demoSeeded } = await gateway.listen();
    const health = gateway.bridge.health();
    console.log(`Recolo Web Gateway v${GATEWAY_VERSION}`);
    console.log(`  URL:    ${url}`);
    console.log(`  Vault:  ${opts.vault}`);
    console.log(`  Core:   ${opts.bin} (pid ${health.pid ?? 'starting'})`);
    if (opts.demo) {
      console.log(`  Demo:   ${demoSeeded ? 'seeded fresh showcase vault' : 'existing vault retained'}`);
    }
  } catch (err) {
    console.error(`[recolo-web] Failed to start: ${err.message}`);
    await gateway.close().catch(() => {});
    process.exit(1);
  }
}

const isMainModule =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainModule) {
  main();
}
