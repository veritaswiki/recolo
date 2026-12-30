import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { HttpError } from './gateway-policy.mjs';

const MAX_BACKUP_EXTRACT_BYTES = 1024 * 1024 * 1024; // Includes tar metadata.
const MAX_BACKUP_EXTRACT_FILES = 20_000;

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

  if (nameBytes.length > 100) throw new Error('Missing extended tar path header');
  nameBytes.copy(header, 0);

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

// POSIX pax counts the complete record in bytes, including the length
// itself. A short Unicode filename can already exceed ustar's 100 bytes.
function paxPath(name) {
  const suffix = ` path=${name}\n`;
  const bytes = Buffer.byteLength(suffix);
  let length = bytes + 1;
  while (length !== bytes + String(length).length) length = bytes + String(length).length;
  return Buffer.from(`${length}${suffix}`);
}

async function* tarChunks(entries) {
  for (const [i, entry] of entries.entries()) {
    let name = entry.rel;
    validateTarRelativePath(name);
    if (Buffer.byteLength(name) > 100) {
      const record = paxPath(name);
      yield buildTarHeader(`PaxHeaders/${i}`, record.length, entry.mtimeSec, 'x');
      yield record;
      if (record.length % 512) yield Buffer.alloc(512 - record.length % 512);
      name = `PaxEntry-${i}`;
    }
    yield buildTarHeader(name, entry.size, entry.mtimeSec, entry.type === 'dir' ? '5' : '0');
    if (entry.type === 'file') {
      yield* fs.createReadStream(entry.abs);
      if (entry.size % 512) yield Buffer.alloc(512 - entry.size % 512);
    }
  }
  yield Buffer.alloc(1024);
}

export async function packDirectoryToTarGz(sourceDir, outFile) {
  const entries = await collectDirectoryEntries(sourceDir);
  await pipeline(
    tarChunks(entries),
    zlib.createGzip({ level: 6 }),
    fs.createWriteStream(outFile, { flags: 'wx', mode: 0o600 }),
  );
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
  try {
    await pipeline(
      fs.createReadStream(srcPath),
      zlib.createGunzip(),
      async function* limit(chunks) {
        let total = 0;
        for await (const chunk of chunks) {
          total += chunk.length;
          if (total > maxBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Decompressed backup exceeds safety limit');
          yield chunk;
        }
      },
      fs.createWriteStream(destPath, { flags: 'wx', mode: 0o600 }),
    );
  } catch (err) {
    if (err.code?.startsWith('Z_')) throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Invalid gzip backup archive');
    throw err;
  }
}

function parsePaxPath(buf) {
  let name = null;
  for (let offset = 0; offset < buf.length;) {
    const sp = buf.indexOf(32, offset);
    const length = sp > offset ? Number(buf.toString('ascii', offset, sp)) : 0;
    const end = offset + length;
    if (sp <= offset || !Number.isSafeInteger(length) || end <= sp + 1 || end > buf.length || buf[end - 1] !== 10) {
      throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Invalid extended tar header');
    }
    const field = buf.toString('utf8', sp + 1, end - 1);
    if (field.startsWith('path=')) name = field.slice(5);
    offset = end;
  }
  return name;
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
    let terminated = false;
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
      if (allZero) {
        const second = await fh.read(header, 0, 512, pos);
        terminated = second.bytesRead === 512 && header.every((byte) => byte === 0);
        break;
      }

      if (!isValidTarHeader(header)) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Corrupt tar header checksum in backup');
      }

      const typeByte = header[156];
      const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
      const entrySize = parseTarOctal(header, 124, 136);
      const dataBlocks = Math.ceil(entrySize / 512) * 512;

      if (pos + dataBlocks > fileSize) {
        throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Truncated tar entry in backup');
      }

      // Handle PAX extended header (path override) and GNU LongLink ('L') safely.
      if (typeFlag === 'x' || typeFlag === 'g' || typeFlag === 'L') {
        if (entrySize > 65_536) {
          throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Extended tar header is too large');
        }
        if (typeFlag === 'x') {
          const paxBuf = Buffer.alloc(entrySize);
          await fh.read(paxBuf, 0, entrySize, pos);
          paxNextPath = parsePaxPath(paxBuf);
        } else if (typeFlag === 'L') {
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
            await out.writeFile(copyBuf.subarray(0, r.bytesRead));
            readOffset += r.bytesRead;
            remaining -= r.bytesRead;
          }
        } finally {
          await out.close();
        }
      }

      pos += dataBlocks;
    }
    if (!terminated || paxNextPath !== null) {
      throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Truncated backup archive');
    }
  } catch (err) {
    if (['EEXIST', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(err.code)) {
      throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Duplicate or invalid backup entry');
    }
    throw err;
  } finally {
    await fh.close();
  }

  // Only full backups have a media index. A single wrapping folder
  // is common when archiving a desktop backup on the command line.
  const entries = await fsp.readdir(resolvedDest, { withFileTypes: true });
  const root = entries.length === 1 && entries[0].isDirectory()
    ? path.join(resolvedDest, entries[0].name) : resolvedDest;
  const index = await fsp.stat(path.join(root, 'backup.json')).catch(() => null);
  if (!index?.isFile()) {
    throw new HttpError(400, 'INVALID_BACKUP_ARCHIVE', 'Expected a full Recolo backup containing backup.json');
  }
  return root;
}

export async function prepareUploadedBackupPath(uploadPath, tmpDir) {
  const fh = await fsp.open(uploadPath, 'r');
  const magic = Buffer.alloc(2);
  try {
    await fh.read(magic, 0, magic.length, 0);
  } finally {
    await fh.close();
  }
  let tarPath = uploadPath;
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    tarPath = path.join(tmpDir, 'backup.tar');
    await gunzipFileLimited(uploadPath, tarPath, MAX_BACKUP_EXTRACT_BYTES);
  }
  return extractTarSafe(tarPath, path.join(tmpDir, 'extracted'));
}
