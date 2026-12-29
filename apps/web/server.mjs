import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { RpcBridge, RpcError } from './rpc-bridge.mjs';

export const GATEWAY_VERSION = '0.6.0-web';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SERVER_DIR, '..', '..');
const DEFAULT_PUBLIC_DIR = path.join(SERVER_DIR, 'public');
const DEFAULT_KATEX_DIR = path.join(REPO_ROOT, 'assets', 'katex');
const DEFAULT_FAVICON_PATH = path.join(REPO_ROOT, 'assets', 'icons', 'Recolo.svg');

const MAX_RPC_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_APKG_UPLOAD_BYTES = 256 * 1024 * 1024; // 256 MiB
const MAX_GGUF_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const MAX_BACKUP_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MiB
const MAX_BACKUP_EXTRACT_BYTES = 1024 * 1024 * 1024; // 1 GiB
const MAX_BACKUP_EXTRACT_FILES = 20_000;
const SSE_PING_INTERVAL_MS = 25_000;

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

const MUTATING_EXACT_METHODS = new Set([
  'review.commit',
  'review.undo',
  'review.bury',
  'review.suspend',
  'browser.bulk',
  'settings.update',
  'anki.import',
  'backup.restore',
  'demo.seed',
]);

export function isMutatingMethod(method) {
  if (typeof method !== 'string') return false;
  if (MUTATING_EXACT_METHODS.has(method)) return true;
  if (method.startsWith('deck.')) return true;
  if (method.startsWith('scheduler.')) return true;
  if (method.startsWith('editor.save') || method.startsWith('editor.delete')) return true;
  return false;
}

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

export function detectCoreBinary(repoRoot = REPO_ROOT) {
  if (process.env.RECOLO_BIN) {
    return path.resolve(expandHome(process.env.RECOLO_BIN));
  }
  const candidates = [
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
    vault: env.RECOLO_VAULT || path.join(os.homedir(), '.recolo', 'vault'),
    port: Number.parseInt(env.RECOLO_PORT || '4173', 10),
    host: env.RECOLO_HOST || '127.0.0.1',
    bin: env.RECOLO_BIN || '',
    demo: env.RECOLO_DEMO === '1' || env.RECOLO_DEMO === 'true',
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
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
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case '--vault':
        opts.vault = readValue();
        break;
      case '--port': {
        const raw = readValue();
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          throw new Error(`Invalid --port value: ${raw}`);
        }
        opts.port = parsed;
        break;
      }
      case '--host':
        opts.host = readValue();
        break;
      case '--bin':
        opts.bin = readValue();
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`Invalid port: ${opts.port}`);
  }

  opts.vault = path.resolve(expandHome(opts.vault));
  opts.bin = opts.bin ? path.resolve(expandHome(opts.bin)) : detectCoreBinary(REPO_ROOT);
  return opts;
}

function isLocalHostname(hostname) {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function checkOrigin(req, serverHost, serverPort) {
  const origin = req.headers.origin;
  if (!origin) {
    return { allowed: true, reflectOrigin: null };
  }
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return { allowed: false, reflectOrigin: null };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reflectOrigin: null };
  }
  const reqHostHeader = req.headers.host || `${serverHost}:${serverPort}`;
  if (parsed.host === reqHostHeader || isLocalHostname(parsed.hostname)) {
    return { allowed: true, reflectOrigin: origin };
  }
  return { allowed: false, reflectOrigin: null };
}

function applySecurityHeaders(res, reflectOrigin) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (reflectOrigin) {
    res.setHeader('Access-Control-Allow-Origin', reflectOrigin);
    res.setHeader('Vary', 'Origin');
  }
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

class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

async function readJsonBody(req, maxBytes) {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declared = Number.parseInt(contentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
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

  const text = Buffer.concat(chunks, total).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  }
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

  // 1. Reject raw traversal / null-byte / backslash encodings BEFORE decoding or URL normalization.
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

  // 2. Re-check after percent-decoding (catches %2e%2e, %2f..%2f, encoded NUL/backslash).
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
    realRoot = await fsp.realpath(resolvedRoot);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { status: 404 };
    return { status: 403 };
  }
  const realRootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;

  // 3. Walk each component to detect symlinks escaping `realRoot` (including broken symlinks).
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
        // Broken symlink inside confined directory is rejected as 403.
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
  // Support single range (multiple comma-separated ranges return invalid/416 or first range).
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
    // Suffix byte range: bytes=-500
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
  const { cacheControl = 'no-cache', allowRange = false } = options;
  const mimeType = getMimeType(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();

  res.setHeader('Content-Type', mimeType);
  res.setHeader('ETag', etag);
  res.setHeader('Last-Modified', lastModified);
  res.setHeader('Cache-Control', cacheControl);
  if (allowRange) {
    res.setHeader('Accept-Ranges', 'bytes');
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
// Pure-Node POSIX ustar + gzip helpers for native Recolo directory backups
// ============================================================================

function writeOctal(buf, offset, width, value) {
  const oct = Math.max(0, Math.floor(value)).toString(8);
  const digits = width - 1;
  const padded = oct.length > digits ? '7'.repeat(digits) : oct.padStart(digits, '0');
  buf.write(padded, offset, digits, 'ascii');
  buf[offset + digits] = 0;
}

function buildTarHeader(relPath, size, mtimeSec, typeFlag) {
  const header = Buffer.alloc(512, 0);
  const normalized = relPath.replace(/^\/+/, '');
  const nameBytes = Buffer.from(normalized, 'utf8');

  if (nameBytes.length <= 100) {
    nameBytes.copy(header, 0);
  } else {
    const slashIdx = normalized.lastIndexOf('/');
    const prefix = slashIdx !== -1 ? normalized.slice(0, slashIdx) : '';
    const base = slashIdx !== -1 ? normalized.slice(slashIdx + 1) : normalized;
    const prefixBytes = Buffer.from(prefix, 'utf8');
    const baseBytes = Buffer.from(base, 'utf8');
    if (prefixBytes.length > 155 || baseBytes.length > 100) {
      throw new Error(`Tar path too long for ustar header: ${normalized}`);
    }
    baseBytes.copy(header, 0);
    prefixBytes.copy(header, 345);
  }

  writeOctal(header, 100, 8, typeFlag === '5' ? 0o755 : 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, typeFlag === '5' ? 0 : size);
  writeOctal(header, 136, 12, mtimeSec);

  // Fill checksum field with spaces before summing.
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0);
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');

  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  const chk = sum.toString(8).padStart(6, '0');
  header.write(chk, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

async function collectDirectoryEntries(rootDir, relPrefix = '', out = []) {
  const dirPath = relPrefix ? path.join(rootDir, relPrefix) : rootDir;
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, rel);
    const lst = await fsp.lstat(abs);
    if (lst.isDirectory()) {
      out.push({ type: 'dir', rel: `${rel}/`, abs, size: 0, mtimeSec: Math.floor(lst.mtimeMs / 1000) });
      await collectDirectoryEntries(rootDir, rel, out);
    } else if (lst.isFile()) {
      out.push({ type: 'file', rel, abs, size: lst.size, mtimeSec: Math.floor(lst.mtimeMs / 1000) });
    }
  }
  return out;
}

async function packDirectoryToTarGz(sourceDir, outFile) {
  const entries = await collectDirectoryEntries(sourceDir);
  const gzip = zlib.createGzip({ level: 6 });
  const sink = fs.createWriteStream(outFile, { flags: 'wx', mode: 0o600 });
  const done = pipeline(gzip, sink);

  const writeChunk = async (buf) => {
    if (!gzip.write(buf)) {
      await new Promise((resolve, reject) => {
        gzip.once('drain', resolve);
        gzip.once('error', reject);
      });
    }
  };

  try {
    for (const entry of entries) {
      const header = buildTarHeader(
        entry.rel,
        entry.size,
        entry.mtimeSec,
        entry.type === 'dir' ? '5' : '0',
      );
      await writeChunk(header);
      if (entry.type === 'file') {
        let written = 0;
        for await (const chunk of fs.createReadStream(entry.abs)) {
          written += chunk.length;
          await writeChunk(chunk);
        }
        const rem = written % 512;
        if (rem !== 0) {
          await writeChunk(Buffer.alloc(512 - rem, 0));
        }
      }
    }
    await writeChunk(Buffer.alloc(1024, 0));
    gzip.end();
    await done;
  } catch (err) {
    gzip.destroy(err);
    await done.catch(() => {});
    throw err;
  }
}

function isValidTarHeader(block) {
  if (block.length < 512) return false;
  let allZero = true;
  for (let i = 0; i < 512; i++) {
    if (block[i] !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) return false;
  const storedRaw = block.subarray(148, 156).toString('ascii').replace(/\0.*$/, '').trim();
  if (!/^[0-7]+$/.test(storedRaw)) return false;
  const stored = Number.parseInt(storedRaw, 8);
  let computed = 0;
  for (let i = 0; i < 512; i++) {
    computed += i >= 148 && i < 156 ? 0x20 : block[i];
  }
  return stored === computed;
}

function parseTarString(buf, start, end) {
  const slice = buf.subarray(start, end);
  const nul = slice.indexOf(0);
  return (nul === -1 ? slice : slice.subarray(0, nul)).toString('utf8');
}

function parseTarOctal(buf, start, end) {
  const raw = parseTarString(buf, start, end).trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Corrupt octal field in backup tar archive');
  }
  return Number.parseInt(raw, 8);
}

function validateTarRelativePath(rawName) {
  if (!rawName || rawName.includes('\0') || rawName.includes('\\')) {
    throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Unsafe path in backup archive');
  }
  const stripped = rawName.replace(/^\.\//, '').replace(/\/+$/, '');
  if (!stripped || stripped.startsWith('/')) {
    throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Absolute or empty path in backup archive');
  }
  const parts = stripped.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', `Unsafe path component in backup archive: ${rawName}`);
    }
    for (let i = 0; i < part.length; i++) {
      const code = part.charCodeAt(i);
      if (code < 0x20 || code === 0x7f) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Control character in backup archive path');
      }
    }
  }
  return parts.join('/');
}

async function gunzipFileLimited(srcPath, destPath, maxBytes) {
  const gunzip = zlib.createGunzip();
  const input = fs.createReadStream(srcPath);
  const output = fs.createWriteStream(destPath, { flags: 'wx', mode: 0o600 });
  let total = 0;

  await new Promise((resolve, reject) => {
    let failed = false;
    const abort = (err) => {
      if (failed) return;
      failed = true;
      input.destroy();
      gunzip.destroy();
      output.destroy();
      reject(err);
    };

    input.on('error', abort);
    gunzip.on('error', () => abort(new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Invalid gzip backup archive')));
    output.on('error', abort);

    gunzip.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        abort(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Decompressed backup exceeds safety limit'));
        return;
      }
      if (!output.write(chunk)) {
        gunzip.pause();
        output.once('drain', () => {
          if (!failed) gunzip.resume();
        });
      }
    });

    gunzip.on('end', () => {
      if (failed) return;
      output.end(() => {
        if (!failed) resolve();
      });
    });

    input.pipe(gunzip);
  });
}

async function extractTarSafe(tarFilePath, destDir) {
  await fsp.mkdir(destDir, { recursive: true, mode: 0o700 });
  const resolvedDest = path.resolve(destDir);
  const destPrefix = resolvedDest + path.sep;

  const fh = await fsp.open(tarFilePath, 'r');
  try {
    const stat = await fh.stat();
    const fileSize = stat.size;
    let pos = 0;
    let totalExtracted = 0;
    let fileCount = 0;
    let paxNextPath = null;
    const header = Buffer.alloc(512);

    while (pos + 512 <= fileSize) {
      const { bytesRead } = await fh.read(header, 0, 512, pos);
      if (bytesRead < 512) break;
      pos += 512;

      let allZero = true;
      for (let i = 0; i < 512; i++) {
        if (header[i] !== 0) {
          allZero = false;
          break;
        }
      }
      if (allZero) break;

      if (!isValidTarHeader(header)) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Corrupt tar header checksum in backup');
      }

      const typeByte = header[156];
      const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
      const entrySize = parseTarOctal(header, 124, 136);
      const dataBlocks = Math.ceil(entrySize / 512) * 512;

      if (pos + entrySize > fileSize) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Truncated tar entry in backup');
      }

      // Handle PAX extended header (path override) and GNU LongLink ('L') safely.
      if (typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L') {
        if (typeFlag === 'x' && entrySize <= 65_536) {
          const paxBuf = Buffer.alloc(entrySize);
          await fh.read(paxBuf, 0, entrySize, pos);
          const paxText = paxBuf.toString('utf8');
          for (const line of paxText.split('\n')) {
            const sp = line.indexOf(' ');
            if (sp !== -1 && line.slice(sp + 1).startsWith('path=')) {
              paxNextPath = line.slice(sp + 6);
            }
          }
        } else if (typeFlag === 'L' && entrySize <= 65_536) {
          const nameBuf = Buffer.alloc(entrySize);
          await fh.read(nameBuf, 0, entrySize, pos);
          const nul = nameBuf.indexOf(0);
          paxNextPath = (nul === -1 ? nameBuf : nameBuf.subarray(0, nul)).toString('utf8');
        }
        pos += dataBlocks;
        continue;
      }

      const prefix = parseTarString(header, 345, 500);
      const rawName = paxNextPath ?? (prefix ? `${prefix}/${parseTarString(header, 0, 100)}` : parseTarString(header, 0, 100));
      paxNextPath = null;

      if (typeFlag !== '0' && typeFlag !== '5') {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', `Unsupported tar entry type '${typeFlag}' (symlinks/special files are forbidden)`);
      }

      // Ignore root '.' directory entries.
      if (rawName === '.' || rawName === './') {
        pos += dataBlocks;
        continue;
      }

      const safeRel = validateTarRelativePath(rawName);
      const targetPath = path.resolve(resolvedDest, safeRel);
      if (!targetPath.startsWith(destPrefix)) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Backup archive entry escapes extraction directory');
      }

      fileCount += 1;
      if (fileCount > MAX_BACKUP_EXTRACT_FILES) {
        throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Backup archive contains too many entries');
      }

      if (typeFlag === '5') {
        await fsp.mkdir(targetPath, { recursive: true, mode: 0o700 });
      } else {
        totalExtracted += entrySize;
        if (totalExtracted > MAX_BACKUP_EXTRACT_BYTES) {
          throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Extracted backup exceeds safety limit');
        }
        await fsp.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
        const out = await fsp.open(targetPath, 'wx', 0o600);
        try {
          let remaining = entrySize;
          let readOffset = pos;
          const copyBuf = Buffer.allocUnsafe(Math.min(65_536, Math.max(1, remaining)));
          while (remaining > 0) {
            const toRead = Math.min(copyBuf.length, remaining);
            const r = await fh.read(copyBuf, 0, toRead, readOffset);
            if (r.bytesRead <= 0) {
              throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Unexpected EOF reading backup tar entry');
            }
            await out.write(copyBuf, 0, r.bytesRead);
            readOffset += r.bytesRead;
            remaining -= r.bytesRead;
          }
        } finally {
          await out.close();
        }
      }

      pos += dataBlocks;
    }
  } finally {
    await fh.close();
  }

  // If backup.json lives inside a single top-level directory, unwrap it cleanly.
  const directIndex = path.join(resolvedDest, 'backup.json');
  try {
    await fsp.access(directIndex);
    return resolvedDest;
  } catch {
    const entries = await fsp.readdir(resolvedDest, { withFileTypes: true });
    if (entries.length === 1 && entries[0].isDirectory()) {
      const nested = path.join(resolvedDest, entries[0].name);
      try {
        await fsp.access(path.join(nested, 'backup.json'));
        return nested;
      } catch {
        // Fall through and return resolvedDest.
      }
    }
  }
  return resolvedDest;
}

async function prepareUploadedBackupPath(uploadPath, tmpDir) {
  const fh = await fsp.open(uploadPath, 'r');
  const probe = Buffer.alloc(512);
  let bytesRead = 0;
  try {
    ({ bytesRead } = await fh.read(probe, 0, 512, 0));
  } finally {
    await fh.close();
  }

  const isGzip = bytesRead >= 2 && probe[0] === 0x1f && probe[1] === 0x8b;
  if (isGzip) {
    const tarPath = path.join(tmpDir, 'backup.tar');
    await gunzipFileLimited(uploadPath, tarPath, MAX_BACKUP_EXTRACT_BYTES);
    const tarFh = await fsp.open(tarPath, 'r');
    const tarHead = Buffer.alloc(512);
    let tarRead = 0;
    try {
      ({ bytesRead: tarRead } = await tarFh.read(tarHead, 0, 512, 0));
    } finally {
      await tarFh.close();
    }
    if (tarRead >= 512 && isValidTarHeader(tarHead)) {
      return await extractTarSafe(tarPath, path.join(tmpDir, 'extracted'));
    }
    return uploadPath;
  }

  if (bytesRead >= 512 && isValidTarHeader(probe)) {
    return await extractTarSafe(uploadPath, path.join(tmpDir, 'extracted'));
  }

  // Non-tar format (e.g. single-file archive handled directly by core).
  return uploadPath;
}

// ============================================================================
// Gateway Server Factory
// ============================================================================

export function createGatewayServer(options) {
  const vaultDir = path.resolve(options.vaultDir);
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const demo = Boolean(options.demo);
  const publicDir = path.resolve(options.publicDir ?? DEFAULT_PUBLIC_DIR);
  const katexDir = path.resolve(options.katexDir ?? DEFAULT_KATEX_DIR);
  const faviconPath = path.resolve(options.faviconPath ?? DEFAULT_FAVICON_PATH);
  const logger = options.logger ?? console;
  const ssePingIntervalMs = options.ssePingIntervalMs ?? SSE_PING_INTERVAL_MS;

  fs.mkdirSync(vaultDir, { recursive: true });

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
    const body = await readJsonBody(req, MAX_RPC_BODY_BYTES);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, 'INVALID_REQUEST', 'RPC payload must be a JSON object');
    }
    const { method } = body;
    const params = body.params === undefined || body.params === null ? {} : body.params;
    if (typeof method !== 'string' || method.length === 0 || method.length > 128) {
      throw new HttpError(400, 'INVALID_METHOD', 'Field "method" must be a non-empty string');
    }
    if (typeof params !== 'object' || Array.isArray(params)) {
      throw new HttpError(400, 'INVALID_PARAMS', 'Field "params" must be a JSON object');
    }

    try {
      const { result, coreMs } = await bridge.callTimed(method, params);
      if (isMutatingMethod(method)) {
        broadcastSse('vault-changed', { method, ts: Date.now() });
      }
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      if (err instanceof RpcError || err?.isRpcError) {
        const status = err.statusCode === 500 ? 500 : 400;
        const headers = typeof err.coreMs === 'number' ? { 'X-Recolo-Core-Ms': err.coreMs.toFixed(2) } : {};
        sendJson(res, status, { ok: false, error: { code: err.code, message: err.message } }, headers);
        return;
      }
      throw err;
    }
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
      broadcastSse('vault-changed', { method: 'anki.import', ts: Date.now() });
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      await cleanup();
      if (err instanceof RpcError || err?.isRpcError) {
        const status = err.statusCode === 500 ? 500 : 400;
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
        const status = err.statusCode === 500 ? 500 : 400;
        sendJson(res, status, { ok: false, error: { code: err.code, message: err.message } });
        return;
      }
      throw err;
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function handleUploadGguf(req, res) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-gguf-'));
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      const filename = sanitizeFilename(req.headers['x-filename'], 'model.gguf', ['.gguf']);
      const tmpPath = path.join(tmpDir, filename);
      await streamBodyToFile(req, tmpPath, MAX_GGUF_UPLOAD_BYTES);
      const { result, coreMs } = await bridge.callTimed('scheduler.import_gguf', { path: tmpPath });
      await cleanup();
      broadcastSse('vault-changed', { method: 'scheduler.import_gguf', ts: Date.now() });
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      await cleanup();
      if (err instanceof RpcError || err?.isRpcError) {
        const status = err.statusCode === 500 ? 500 : 400;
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

  async function handleDownloadBackup(req, res) {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'recolo-backup-out-'));
    try {
      // Pass a non-existent child path inside tmpDir (required by full_backup.blood).
      const exportTarget = path.join(tmpDir, 'backup');
      const { result, coreMs } = await bridge.callTimed('backup.export', { path: exportTarget });

      let actualPath = exportTarget;
      let stat;
      try {
        stat = await fsp.stat(actualPath);
      } catch {
        if (result && typeof result.path === 'string' && result.path.length > 0) {
          actualPath = result.path;
          stat = await fsp.stat(actualPath);
        } else {
          throw new HttpError(500, 'BACKUP_MISSING', 'Core did not produce backup output');
        }
      }

      let downloadPath = actualPath;
      let downloadName = `recolo-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
      let contentType = 'application/gzip';

      if (stat.isDirectory()) {
        downloadPath = path.join(tmpDir, 'recolo-backup.tar.gz');
        await packDirectoryToTarGz(actualPath, downloadPath);
      } else {
        const fh = await fsp.open(actualPath, 'r');
        const magic = Buffer.alloc(4);
        try {
          await fh.read(magic, 0, 4, 0);
        } finally {
          await fh.close();
        }
        if (magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04) {
          downloadName = `recolo-backup-${new Date().toISOString().slice(0, 10)}.zip`;
          contentType = 'application/zip';
        } else if (!(magic[0] === 0x1f && magic[1] === 0x8b)) {
          downloadName = `recolo-backup-${new Date().toISOString().slice(0, 10)}.recolo-backup`;
          contentType = 'application/octet-stream';
        }
      }

      const outStat = await fsp.stat(downloadPath);
      res.statusCode = 200;
      res.setHeader('Content-Type', contentType);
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
        const status = err.statusCode === 500 ? 500 : 400;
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
      const filename = sanitizeFilename(req.headers['x-filename'], 'backup.tar.gz');
      const uploadPath = path.join(tmpDir, filename);
      await streamBodyToFile(req, uploadPath, MAX_BACKUP_UPLOAD_BYTES);

      const restorePath = await prepareUploadedBackupPath(uploadPath, tmpDir);
      const { result, coreMs } = await bridge.callTimed('backup.restore', { path: restorePath });
      await cleanup();
      broadcastSse('vault-changed', { method: 'backup.restore', ts: Date.now() });
      sendJson(res, 200, { ok: true, result }, { 'X-Recolo-Core-Ms': coreMs.toFixed(2) });
    } catch (err) {
      await cleanup();
      if (err instanceof RpcError || err?.isRpcError) {
        const status = err.statusCode === 500 ? 500 : 400;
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
    // Reject obvious traversal/null-byte/backslash attempts even on trailing-slash paths.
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
      // Missing static asset with a known asset extension returns 404 (avoid serving HTML as JS/CSS).
      const ext = path.extname(cleanRaw).toLowerCase();
      if (ASSET_EXTENSIONS.has(ext)) {
        sendText(res, 404, 'Not Found');
        return;
      }
    }

    // SPA fallback to index.html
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
    const { allowed, reflectOrigin } = checkOrigin(req, host, boundPort);
    applySecurityHeaders(res, reflectOrigin);

    if (req.method === 'OPTIONS') {
      if (!allowed) {
        sendText(res, 403, 'Forbidden origin');
        return;
      }
      res.statusCode = 204;
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Filename');
      res.setHeader('Access-Control-Max-Age', '600');
      res.end();
      return;
    }

    if (!allowed && req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 403, { ok: false, error: { code: 'FORBIDDEN_ORIGIN', message: 'Cross-origin request denied' } });
      return;
    }

    // Preserve raw path BEFORE URL normalization so `/media/../vault.sqlite3` cannot escape `/media/` routing!
    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);

    let urlObj;
    try {
      urlObj = new URL(rawUrl, `http://${host}:${boundPort}`);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }

    const method = req.method || 'GET';

    // 1. Confined vault media serving (with full HTTP Range support)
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
      await serveFile(req, res, resolved.filePath, resolved.stat, {
        cacheControl: 'private, max-age=3600',
        allowRange: true,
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
      const payload = {
        ok: true,
        version: GATEWAY_VERSION,
        vault_path: vaultDir,
        core: bridge.health(),
      };
      if (method === 'HEAD') {
        const bodyLen = Buffer.byteLength(JSON.stringify(payload), 'utf8');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', bodyLen);
        res.setHeader('Cache-Control', 'no-store');
        res.end();
        return;
      }
      sendJson(res, 200, payload);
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

  // Disable request timeout for long-lived SSE connections and large file transfers.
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

  async function seedDemoIfEmpty() {
    const state = await bridge.call('vault.state', { include_review: false });
    const deckCount = Array.isArray(state?.decks) ? state.decks.length : (state?.totals?.decks ?? 0);
    if (deckCount === 0) {
      await bridge.call('demo.seed', {});
      return true;
    }
    return false;
  }

  async function listen() {
    bridge.start();

    let demoSeeded = false;
    if (demo) {
      demoSeeded = await seedDemoIfEmpty();
    }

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
      '  --vault <dir>   Vault directory (default: $RECOLO_VAULT or ~/.recolo/vault)',
      '  --port <n>      HTTP listen port (default: $RECOLO_PORT or 4173)',
      '  --host <ip>     HTTP listen host (default: $RECOLO_HOST or 127.0.0.1)',
      '  --bin <path>    Path to recolo native binary (default: auto-detected build/recolo-linux-desktop)',
      '  --demo          Seed demo vault via demo.seed on startup if vault has 0 decks',
      '  -h, --help      Show this help message',
      '',
    ].join('\n'),
  );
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
    fs.accessSync(opts.bin, fs.constants.X_OK);
  } catch {
    console.error(`[recolo-web] Recolo core binary not found or not executable: ${opts.bin}`);
    console.error('[recolo-web] Build it with `scripts/build-linux.sh --release` or pass `--bin <path>`.');
    process.exit(1);
  }

  const gateway = createGatewayServer({
    binPath: opts.bin,
    vaultDir: opts.vault,
    host: opts.host,
    port: opts.port,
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
