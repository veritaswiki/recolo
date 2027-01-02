// POSIX ustar + pax path records used by apps/web/backup-archive.mjs.
// Work entirely in memory, with no path resolution against a filesystem.
import { limits, text, utf8, tooLarge } from './storage.mjs';
import { requireValue } from './vault.mjs';
import { validPath } from './media.mjs';

const check = ok => requireValue(ok,'Invalid Recolo tar archive','INVALID_BACKUP');
const padding = n => (512 - n % 512) % 512;
const number = (n,size) => utf8.encode(n.toString(8).padStart(size-1,'0') + '\0');
const checksum = header => header.reduce((sum,b,i) => sum+(i >= 148 && i < 156 ? 32 : b),0);

function header(name,size,type) {
  const buf = new Uint8Array(512);
  buf.set(utf8.encode(name));
  buf.set(number(type === '5' ? 0o700 : 0o600,8),100);
  buf.set(number(0,8),108);
  buf.set(number(0,8),116);
  buf.set(number(size,12),124);
  buf.set(number(Math.floor(Date.now()/1000),12),136);
  buf[156] = type.charCodeAt(0);
  buf.set(utf8.encode('ustar\0' + '00'),257);
  buf.set(number(checksum(buf),7),148);
  buf[155] = 32;
  return buf;
}

export function pack(files, directories = []) {
  const chunks = [];
  function add(name,bytes,type) {
    chunks.push(header(name,bytes.length,type),bytes,new Uint8Array(padding(bytes.length)));
  }
  for (const dir of directories) {
    check(validPath(dir) && utf8.encode(dir).length < 100);
    add(dir+'/',new Uint8Array(0),'5');
  }
  let i = 0;
  for (const [path,data] of files) {
    check(validPath(path));
    if (utf8.encode(path).length <= 100) add(path,data,'0');
    else {
      const suffix = ' path=' + path + '\n';
      const n = utf8.encode(suffix).length;
      let length = n + 1;
      while (length !== n + String(length).length) length = n + String(length).length;
      add('PaxHeaders/'+i,utf8.encode(length + suffix),'x');
      add('PaxEntry-'+i,data,'0');
    }
    i++;
  }
  chunks.push(new Uint8Array(1024));
  if (chunks.reduce((sum,c) => sum+c.length,0) > limits.archive) throw tooLarge();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) if (chunk.length) controller.enqueue(chunk);
      controller.close();
    },
  }).pipeThrough(new CompressionStream('gzip'));
}

function octal(bytes) {
  const s = text(bytes).replace(/\0/g,'').trim();
  check(/^[0-7]+$/.test(s));
  return parseInt(s,8);
}
export function unpack(bytes) {
  const files = new Map();
  let previous, offset = 0, entries = 0;
  while (offset + 512 <= bytes.length) {
    const h = bytes.subarray(offset,offset+512);
    if (h.every(b => b === 0)) {
      check(!previous && bytes.length-offset >= 1024 && bytes.subarray(offset).every(b => b === 0));
      return files;
    }
    check(++entries <= 2048 && text(h.subarray(257,262)) === 'ustar' && octal(h.subarray(148,156)) === checksum(h));
    const size = octal(h.subarray(124,136));
    const str = (a,b) => text(h.subarray(a,b)).split('\0')[0];
    const prefix = str(345,500);
    const name = previous ?? ((prefix ? prefix + '/' : '') + str(0,100));
    offset += 512;
    const data = bytes.subarray(offset,offset+size);
    check(data.length === size);
    offset += size + padding(size);
    if (h[156] === 120) {
      const record = size <= 1024 && /^(\d+) path=([^\n]+)\n$/.exec(text(data));
      check(!previous && record && +record[1] === size);
      previous = record[2];
      continue;
    }
    previous = undefined;
    if (h[156] === 53) {
      check(validPath(name.replace(/\/$/,'')) && !size);
      continue;
    }
    check((h[156] === 48 || h[156] === 0) && validPath(name) && !files.has(name));
    files.set(name,data);
  }
  check(false);
}
