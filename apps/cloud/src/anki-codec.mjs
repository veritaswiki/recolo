import { unzipSync } from 'fflate';
import { decompress } from 'fzstd';
import { text, limits, tooLarge } from './storage.mjs';
import { requireValue } from './vault.mjs';

export const check = ok => requireValue(ok,'无法解析 Anki 卡包。Invalid Anki package.','INVALID_APKG');
const str = value => value instanceof Uint8Array ? text(value) : '';

// Anki 23.10+ uses a single size-bearing zstd frame per entry. Validate the
// declared size and frame boundary before delegating to the decoder.
function frame(input,budget) {
  const v = new DataView(input.buffer,input.byteOffset,input.length);
  check(v.getUint32(0,true) === 0xfd2fb528);
  const flag = input[4], single = (flag >> 5) & 1, code = flag >> 6;
  const width = code ? 1 << code : single;
  check(!(flag & 11) && width);
  let p = 6-single;
  const size = width === 1 ? v.getUint8(p) : width === 2 ? v.getUint16(p,true)+256 :
    width === 4 ? v.getUint32(p,true) : Number(v.getBigUint64(p,true));
  if (size > budget.left) throw tooLarge();
  budget.left -= size;
  p += width;
  let last = false;
  while (!last) {
    check(p + 3 <= input.length);
    const bits = input[p] | input[p+1]<<8 | input[p+2]<<16;
    const type = (bits >> 1) & 3;
    check(type !== 3);
    last = !!(bits & 1);
    p += 3 + (type === 1 ? 1 : bits >> 3);
  }
  check(p + (flag & 4) === input.length);
  const bytes = decompress(input,new Uint8Array(size));
  check(bytes.length === size);
  return bytes;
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
    if (file.originalSize > remaining || names.size > limits.files + 6) throw tooLarge();
    check(/^(collection\.anki(?:2|21|21b)|media|meta|\d+)$/.test(file.name) && !names.has(file.name));
    names.add(file.name);
    remaining -= file.originalSize;
    return true;
  }});
  const modern = !!parts['collection.anki21b'];
  const budget = {left:limits.archive};
  const read = name => modern ? frame(parts[name],budget) : parts[name];
  const db = read(modern ? 'collection.anki21b' : parts['collection.anki21'] ? 'collection.anki21' : 'collection.anki2');
  check(db && text(db.subarray(0,16)) === 'SQLite format 3\0');
  if (db.length > limits.json) throw tooLarge();
  const media = [];
  if (parts.media) {
    const manifest = read('media');
    if (modern) {
      for (const [key,entry] of fields(manifest)) {
        if (key !== 1) continue;
        const props = new Map(fields(entry));
        const bytes = read(String(media.length));
        check(bytes.length === props.get(2));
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
  for (const [id,ord,name] of rows('SELECT ntid,ord,name FROM fields ORDER BY ntid,ord')) {
    models.get(id).flds.push({ord,name});
  }
  for (const [id,ord,name,blob] of rows('SELECT ntid,ord,name,config FROM templates ORDER BY ntid,ord')) {
    const cfg = new Map(fields(blob));
    models.get(id).tmpls.push({ord,name,qfmt:str(cfg.get(1)),afmt:str(cfg.get(2))});
  }
  const decks = new Map(rows('SELECT id,name FROM decks').map(([id,name])=>[id,name.replaceAll('\x1f','::')]));
  return {models,decks};
}
