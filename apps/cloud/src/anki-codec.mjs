import { unzipSync } from 'fflate';
import { Decompress } from 'fzstd';
import { text, limits, tooLarge } from './storage.mjs';
import { Problem, requireValue } from './vault.mjs';

export const check = ok => requireValue(ok,'无法解析 Anki 卡包。Invalid Anki package.','INVALID_APKG');
const str = value => value instanceof Uint8Array ? text(value) : '';

// Anki 23.10+ uses a single zstd frame per entry (with or without a declared
// Frame_Content_Size). Validate the header, window size, and frame boundary
// before bounded streaming decompression into a single growing buffer.
function frame(input,budget,maxBytes = budget.left) {
  check(input instanceof Uint8Array && input.length >= 6);
  const v = new DataView(input.buffer,input.byteOffset,input.length);
  check(v.getUint32(0,true) === 0xfd2fb528);
  const flag = input[4], single = (flag >> 5) & 1, code = flag >> 6;
  const width = code ? 1 << code : single;
  check(!(flag & 11));
  let p = 6-single;
  check(p + width <= input.length);
  if (!single) {
    const wd = input[5];
    const windowBase = 2 ** (10 + (wd >> 3));
    const windowSize = windowBase + (windowBase / 8) * (wd & 7);
    if (windowSize > limits.archive) throw tooLarge();
  }
  const limit = Math.min(maxBytes,budget.left);
  let declared = -1;
  if (width > 0) {
    declared = width === 1 ? v.getUint8(p) : width === 2 ? v.getUint16(p,true)+256 :
      width === 4 ? v.getUint32(p,true) : Number(v.getBigUint64(p,true));
    if (declared > limit) throw tooLarge();
    check(Number.isSafeInteger(declared) && declared >= 0);
    p += width;
  }
  let last = false, rawOut = 0;
  while (!last) {
    check(p + 3 <= input.length);
    const bits = input[p] | input[p+1]<<8 | input[p+2]<<16;
    const type = (bits >> 1) & 3;
    const blockSize = bits >> 3;
    check(type !== 3);
    if (type < 2) {
      rawOut += blockSize;
      if (rawOut > limit) throw tooLarge();
    }
    last = !!(bits & 1);
    p += 3 + (type === 1 ? 1 : blockSize);
    check(p <= input.length);
  }
  check(p + (flag & 4) === input.length);
  let out = new Uint8Array(declared >= 0 ? declared : Math.min(limit,Math.max(input.length * 2,4096)));
  let total = 0;
  const stream = new Decompress(chunk => {
    if (!chunk.length) return;
    const next = total + chunk.length;
    if (next > limit) throw tooLarge();
    if (declared >= 0 && next > declared) check(false);
    if (next > out.length) {
      let cap = out.length || 4096;
      while (cap < next) cap = Math.min(limit,cap * 2);
      const grown = new Uint8Array(cap);
      grown.set(out.subarray(0,total));
      out = grown;
    }
    out.set(chunk,total);
    total = next;
  });
  try { stream.push(input,true); }
  catch (e) { if (e instanceof Problem) throw e; check(false); }
  if (declared >= 0) check(total === declared);
  budget.left -= total;
  return total === out.length ? out : out.slice(0,total);
}

// The small protobuf subset shared with pkg/domain/anki_codec.blood.
function fields(bytes) {
  let i = 0;
  const result = [];
  function number() {
    let n = 0;
    for (let shift = 0; shift < 70; shift += 7) {
      check(i < bytes.length);
      const b = bytes[i++];
      n += (b & 127) * 2 ** shift;
      if (!(b & 128)) return n;
    }
    check(false);
  }
  while (i < bytes.length) {
    const tag = number(), field = tag >> 3, wire = tag & 7;
    check(field && result.length < 4096);
    if (!wire) result.push([field,number()]);
    else if (wire === 1 || wire === 5) i += wire === 1 ? 8 : 4;
    else {
      check(wire === 2);
      const length = number();
      result.push([field,bytes.subarray(i,i + length)]);
      i += length;
    }
    check(i <= bytes.length);
  }
  return result;
}

export function readPackage(data) {
  const names = new Set();
  let remaining = limits.archive;
  const parts = unzipSync(data,{filter:file => {
    const entrySize = Math.max(file.originalSize, file.size);
    if (entrySize > remaining || names.size > limits.files + 6) throw tooLarge();
    check((file.compression !== 0 || file.size === file.originalSize) &&
      /^(collection\.anki(?:2|21|21b)|media|meta|\d+)$/.test(file.name) && !names.has(file.name));
    names.add(file.name);
    remaining -= entrySize;
    return true;
  }});
  const modern = !!parts['collection.anki21b'];
  const budget = {left:limits.archive};
  const read = (name,maxBytes = budget.left) => {
    check(parts[name]);
    return modern ? frame(parts[name],budget,maxBytes) : parts[name];
  };
  const db = read(modern ? 'collection.anki21b' : parts['collection.anki21'] ? 'collection.anki21' : 'collection.anki2',limits.json);
  check(db && text(db.subarray(0,16)) === 'SQLite format 3\0');
  if (db.length > limits.json) throw tooLarge();
  const media = [];
  if (parts.media?.length) {
    const manifest = read('media',limits.json);
    if (modern) {
      for (const [key,entry] of fields(manifest)) {
        if (key !== 1) continue;
        const props = new Map(fields(entry));
        const declared = props.get(2);
        const mediaLimit = Math.min(limits.media,budget.left);
        check(Number.isSafeInteger(declared) && declared >= 0);
        if (declared > mediaLimit) throw tooLarge();
        const bytes = read(String(media.length),mediaLimit);
        check(bytes.length === declared);
        media.push([str(props.get(1)),bytes]);
      }
    } else {
      for (const [id,name] of Object.entries(JSON.parse(text(manifest)))) {
        check(/^\d+$/.test(id) && parts[id]);
        media.push([name,parts[id]]);
      }
    }
  }
  return {db,media,modern};
}

export function modernModels(rows) {
  const models = new Map();
  for (const [id,name,blob] of rows('SELECT id,name,config FROM notetypes')) {
    const cfg = new Map(fields(blob));
    models.set(id,{name,type:cfg.get(1) || 0,css:str(cfg.get(3)),flds:[],tmpls:[]});
  }
  for (const [id,ord,name] of rows('SELECT f.ntid,f.ord,f.name FROM fields f JOIN notetypes n ON n.id=f.ntid ORDER BY f.ntid,f.ord')) {
    const model = models.get(id);
    if (!model) continue;
    model.flds.push({ord,name});
  }
  for (const [id,ord,name,blob] of rows('SELECT t.ntid,t.ord,t.name,t.config FROM templates t JOIN notetypes n ON n.id=t.ntid ORDER BY t.ntid,t.ord')) {
    const model = models.get(id);
    if (!model) continue;
    const cfg = new Map(fields(blob));
    model.tmpls.push({ord,name,qfmt:str(cfg.get(1)),afmt:str(cfg.get(2))});
  }
  const decks = new Map(rows('SELECT id,name FROM decks').map(([id,name])=>[id,name.replaceAll('\x1f','::')]));
  return {models,decks};
}
