import initSqlJs from 'sql.js/dist/sql-asm.js';
import { check, readPackage, modernModels } from './anki-codec.mjs';
import { exportPackage } from './anki-export.mjs';
import { allocateModelId, context, counters, dayAt, effectiveEvents, materializeModelIds, Problem, strings, uid, requireValue, validModelId } from './vault.mjs';
import { ensureDeck, saveNote } from './library.mjs';
import { replay } from './study.mjs';
import { pathKey, validPath } from './media.mjs';
import { limits, hash, tooLarge } from './storage.mjs';
import { DAY } from './fsrs.mjs';

// Sites does not allow runtime compilation of WebAssembly. sql.js's asm.js
// distribution only runs for Anki transfer. It never opens the user's D1 DB.
export async function downloadApkg(ctx,io,prefix) {
  return exportPackage(await initSqlJs(),ctx,io,prefix);
}

const IDENT_START = /[A-Za-z_]/;
const IDENT = /[A-Za-z0-9_$]/;
const WS = /\s/;
const MODERN_UNICASE_SCHEMA =
  "SELECT rowid, sql FROM sqlite_master WHERE type IN ('table','index')" +
  " AND tbl_name IN ('notetypes','fields','templates','decks') AND sql IS NOT NULL";

export function normalizeUnicase(sql) {
  let out = '', i = 0;
  const n = sql.length;
  const scanUntil = (from, delim) => {
    const end = sql.indexOf(delim, from);
    return end === -1 ? n : end + delim.length;
  };
  while (i < n) {
    const ch = sql[i];
    if (ch === '-' && sql[i + 1] === '-') {
      const stop = scanUntil(i + 2, '\n');
      out += sql.slice(i, stop);
      i = stop;
    } else if (ch === '/' && sql[i + 1] === '*') {
      const stop = scanUntil(i + 2, '*/');
      out += sql.slice(i, stop);
      i = stop;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      const start = i++;
      while (i < n) {
        if (sql[i++] === ch) {
          if (sql[i] === ch) { i++; continue; }
          break;
        }
      }
      out += sql.slice(start, i);
    } else if (ch === '[') {
      const stop = scanUntil(i + 1, ']');
      out += sql.slice(i, stop);
      i = stop;
    } else if (IDENT_START.test(ch)) {
      const start = i++;
      while (i < n && IDENT.test(sql[i])) i++;
      const word = sql.slice(start, i);
      if (word.toLowerCase() === 'collate') {
        let j = i;
        while (j < n && WS.test(sql[j])) j++;
        const ws = sql.slice(i, j);
        let k = -1;
        if (ws.length && j < n && IDENT_START.test(sql[j])) {
          let e = j + 1;
          while (e < n && IDENT.test(sql[e])) e++;
          if (sql.slice(j, e).toLowerCase() === 'unicase') k = e;
        } else if (j < n && (sql[j] === '"' || sql[j] === "'" || sql[j] === '`' || sql[j] === '[')) {
          const close = sql[j] === '[' ? ']' : sql[j];
          if (sql.slice(j + 1, j + 8).toLowerCase() === 'unicase' &&
              sql[j + 8] === close && (close === ']' || sql[j + 9] !== close)) k = j + 9;
        }
        if (k !== -1) {
          out += 'COLLATE' + (ws || ' ') + 'NOCASE';
          i = k;
          continue;
        }
      }
      out += word;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function readRows(SQL, input, modern) {
  const db = new SQL.Database(input);
  try {
    db.run('PRAGMA trusted_schema=OFF;');
    if (modern) {
      const master = db.exec(MODERN_UNICASE_SCHEMA)[0]?.values || [];
      const updates = [];
      for (const [rowid, sql] of master) {
        if (typeof sql !== 'string') continue;
        const next = normalizeUnicase(sql);
        if (next !== sql) updates.push([rowid, next]);
      }
      if (updates.length) {
        db.run('PRAGMA writable_schema=ON;');
        try {
          for (const [rowid, next] of updates) {
            db.run('UPDATE sqlite_master SET sql = ? WHERE rowid = ?', [next, rowid]);
          }
        } finally {
          db.run('PRAGMA writable_schema=RESET;');
        }
      }
    }
    db.run('PRAGMA query_only=ON;');
    function rows(sql,max=512) {
      const result = db.exec(sql + ' LIMIT ' + (max+1))[0]?.values || [];
      if (result.length > max) throw tooLarge();
      return result;
    }
    const names = new Set(rows("SELECT name FROM sqlite_master WHERE type='table'").map(r=>r[0]));
    for (const t of ['notes','cards',...(modern ? ['decks','notetypes','fields','templates'] : ['col'])]) check(names.has(t));
    let metadata;
    if (modern) metadata = modernModels(rows);
    else {
      const [[models,decks]] = rows('SELECT models,decks FROM col',1);
      const map = raw => Object.entries(JSON.parse(raw)).map(([id,entry])=>[+id,entry]);
      metadata = {models:new Map(map(models)),decks:new Map(map(decks).map(([id,d])=>[id,d.name]))};
    }
    return {...metadata,
      notes:rows('SELECT id,guid,mid,tags,flds FROM notes ORDER BY id',1500),
      cards:rows('SELECT id,nid,did,ord,type,queue,ivl,reps,lapses FROM cards ORDER BY id',3000),
      // Manual rescheduling (type 4) is not a grade, even with nonzero ease.
      history:names.has('revlog') ? rows('SELECT id,cid,ease,time,type FROM revlog WHERE ease BETWEEN 1 AND 4 AND type != 4 ORDER BY id',6000) : []};
  } finally { db.close(); }
}

const BUILTIN_TYPE_UIDS = new Set([
  '01900000-0000-7000-8000-000000000001',
  '01900000-0000-7000-8000-000000000002',
  '01900000-0000-7000-8000-000000000003',
  '01900000-0000-7000-8000-000000000004',
]);

function hasExistingVaultState(ctx) {
  return ctx.s.notes.length > 0 || ctx.s.note_types.some(
    t => !BUILTIN_TYPE_UIDS.has(t.note_type.uid) || validModelId(t.note_type.anki_mid),
  );
}

function resolveModel(ctx, id, m, claimedMids, reservedMids) {
  const kind = m.type === 1 ? 'cloze' : 'normal';
  const fields = m.flds.map(({name},ord) => ({ord,name,sticky:false,rtl:false,plain_text:false}));
  const templates = m.tmpls.map(({name,qfmt,afmt},ord) => ({ord,name,qfmt,afmt}));
  check(fields.length && fields.length <= 128 && templates.length && templates.length <= 100);
  strings([m.name,m.css || '',...fields.map(f=>f.name)],130);
  for (const t of templates) strings([t.name,t.qfmt,t.afmt]);
  const validMid = validModelId(id) ? id : null;
  const midClaimed = validMid != null && claimedMids.has(validMid);
  let match = null;
  for (const t of ctx.types.values()) {
    if (t.note_type.kind === kind && t.note_type.name === m.name && t.note_type.css === (m.css || '') &&
        t.fields.length === fields.length && t.fields.every((f,i)=>fields[i].name === f.name) &&
        t.templates.length === templates.length && t.templates.every((f,i)=>templates[i].qfmt === f.qfmt && templates[i].afmt === f.afmt)) {
      if (validMid != null && t.note_type.anki_mid === validMid) return t;
      if (!match) match = t;
    }
  }
  if (match) {
    // A matching built-in may not yet have an external Anki identity.
    if (!validModelId(match.note_type.anki_mid) && validMid != null && !midClaimed) {
      match.note_type.anki_mid = validMid;
      claimedMids.add(validMid);
      reservedMids.add(validMid);
    }
    return match;
  }
  const assignedMid = validMid != null && !midClaimed ? validMid : allocateModelId(reservedMids);
  claimedMids.add(assignedMid);
  reservedMids.add(assignedMid);
  const note_type_uid = uid();
  const row = {note_type:{uid:note_type_uid,name:m.name,kind,css:m.css || '',sort_field_ord:0,
    anki_mid:assignedMid,updated_at_ms:ctx.stamp,deleted_at_ms:null},
    fields:fields.map(f=>({...f,note_type_uid})),templates:templates.map(t=>({...t,note_type_uid}))};
  ctx.s.note_types.push(row);
  ctx.types.set(note_type_uid,row);
  return row;
}

// Match Blood's map_anki_rev_type_to_state_before. A previous Good may
// still lead to another learning step in the source deck.
function reviewState(type) {
  if (type === 0) return 1;
  if (type === 2) return 3;
  return 2;
}

function addHistory(ctx,byCard,history) {
  const last = new Map();
  let imported = 0;
  for (const [ms,id,rating,duration,type] of history) {
    const c = byCard.get(id);
    if (!c) continue;
    check(Number.isSafeInteger(ms) && ms >= 0 && ms < 8640000000000000 && Number.isSafeInteger(duration) && duration >= 0);
    const prior = last.get(id);
    const elapsed = prior ? (ms-prior.reviewed_at_ms) / DAY : null;
    const e = {event_uid:uid(),device_uid:ctx.s.meta.device_uid,hlc_ms:ms,hlc_counter:0,
      card_uid:c.uid,note_uid:c.note_uid,deck_uid:c.deck_uid,preset_uid:ctx.preset(c).uid,
      reviewed_at_ms:ms,day_offset:ctx.getDay(ms),duration_ms:duration,rating,
      state_before:prior ? reviewState(type) : 0,is_first_review:!prior,elapsed_seconds:prior ? elapsed*86400 : null,
      elapsed_days:elapsed,scheduler_kind:'fsrs7',model_sha256:null,feature_schema_ver:1};
    ctx.v.events.push(e);
    last.set(id,e);
    imported++;
  }
  ctx.v.events.sort((a,b)=>a.reviewed_at_ms-b.reviewed_at_ms);
  const all = effectiveEvents(ctx.v);
  for (const id of last.keys()) {
    const c = byCard.get(id);
    Object.assign(c,replay(ctx,c,all));
  }
  ctx.s.daily_counters = counters(all);
  return imported;
}

async function load(ctx,io,pkg,content) {
  const {models,decks,notes,cards,history} = content;
  const grouped = new Map();
  const logged = new Set(history.map(([,cid])=>cid));
  for (const c of cards) {
    if (!grouped.has(c[1])) grouped.set(c[1],[]);
    grouped.get(c[1]).push(c);
  }
  const known = new Set([...ctx.notes.values()].map(n => n.anki_guid || n.uid));
  const pending = [], incomingMids = new Set();
  let added = 0, skipped = 0, uploaded = 0;
  for (const row of notes) {
    const [id,guid,mid,tags,raw] = row;
    if (guid && known.has(guid)) { skipped++; continue; }
    if (!grouped.has(id)) continue;
    check(models.has(mid) && typeof raw === 'string' && typeof tags === 'string' && typeof guid === 'string');
    if (guid) known.add(guid);
    if (validModelId(mid)) incomingMids.add(mid);
    pending.push(row);
  }
  if (!pending.length) {
    return {notes_imported:0,cards_imported:0,notes_skipped_duplicate:skipped,
      media_files_imported:0,replayed_events:0};
  }
  if (!ctx.s.notes.length && !ctx.v.events.length && history.length) {
    const pendingCids = new Set();
    for (const [id] of pending) for (const [cid] of grouped.get(id)) pendingCids.add(cid);
    const earliest = history.find(([,cid]) => pendingCids.has(cid));
    if (earliest) {
      const ms = earliest[0];
      check(Number.isSafeInteger(ms) && ms >= 0 && ms < 8640000000000000);
      const start = dayAt(ms,ctx.tz,ctx.s.meta.day_rollover_hour);
      ctx.s.meta.epoch_day_utc = Math.min(ctx.epoch,start);
      ctx = context(ctx.v,ctx.now,ctx.tz);
    }
  }
  if (hasExistingVaultState(ctx)) materializeModelIds(ctx.s.note_types);
  const claimedMids = new Set(), reservedMids = new Set(incomingMids);
  for (const t of ctx.types.values()) {
    if (validModelId(t.note_type.anki_mid)) claimedMids.add(t.note_type.anki_mid);
  }
  for (const t of ctx.s.note_types) {
    if (validModelId(t.note_type.anki_mid)) reservedMids.add(t.note_type.anki_mid);
  }
  const resolved = new Map(), deckIds = new Map(), byCard = new Map();
  const availableMedia = new Set([
    ...ctx.v.files.map(f => f.path.normalize('NFC')),
    ...pkg.media.map(([name]) => ('media/' + name).normalize('NFC')),
  ]);
  function deck(id) {
    if (!deckIds.has(id)) deckIds.set(id,ensureDeck(ctx,decks.get(id) || 'Anki').uid);
    return deckIds.get(id);
  }
  for (const [id,guid,mid,tags,raw] of pending) {
    if (!resolved.has(mid)) resolved.set(mid,resolveModel(ctx,mid,models.get(mid),claimedMids,reservedMids));
    const model = resolved.get(mid);
    const matches = grouped.get(id);
    const {note_uid} = saveNote(ctx,{deck_uid:deck(matches[0][2]),note_type_uid:model.note_type.uid,
      field_values:raw.split('\x1f'),tags:tags.split(/\s+/).filter(Boolean)});
    const note = ctx.notes.get(note_uid);
    note.anki_guid = guid || null;
    note.media_refs_json = JSON.stringify(
      JSON.parse(note.media_refs_json).filter(p => availableMedia.has((p.startsWith('media/') ? p : 'media/' + p).normalize('NFC'))),
    );
    if (Number.isSafeInteger(id) && id > 0 && id <= ctx.now) note.created_at_ms = id;
    const siblings = ctx.s.cards.filter(c=>c.note_uid===note_uid);
    const used = new Set();
    for (const [cid,,did,ord,type,queue,ivl,reps,lapses] of matches) {
      const c = siblings.find(c=>c.ordinal === ord + Number(model.note_type.kind === 'cloze'));
      check(c && !used.has(c) && !byCard.has(cid));
      c.deck_uid = deck(did);
      c.suspended = queue === -1;
      if (queue <= -2) c.buried_until_day = ctx.day;
      // Card type retains the learning state even for suspended/buried queues.
      // Real revlogs are authoritative. Otherwise mirror Blood's interval seed
      // without inventing reviews or consuming today's quotas.
      if (!logged.has(cid) && type === 2 && reps > 0 && ivl > 0) {
        check([ivl,reps,lapses].every(Number.isSafeInteger));
        const days = Math.min(36500,ivl);
        const due = ctx.now + days*DAY;
        Object.assign(c,{state:2,review_count:reps,lapses:Math.max(0,lapses),due_day:ctx.day+days,
          due_at_ms:due,fsrs_due_at_ms:due,last_review_ms:ctx.now,last_review_day:ctx.day,
          fsrs_s:days,fsrs_s_fast:days,fsrs_d:5});
      }
      used.add(c);
      byCard.set(cid,c);
    }
    for (const c of siblings) if (!used.has(c)) c.deleted_at_ms = ctx.stamp;
    added++;
  }
  if (added) materializeModelIds(ctx.s.note_types);
  const count = addHistory(ctx,byCard,history);
  if (added) {
    for (const [name,bytes] of pkg.media) {
      const path = 'media/' + name;
      check(validPath(path) && name && bytes.length);
      const sha = await hash(bytes);
      const old = ctx.v.files.find(f => pathKey(f.path) === pathKey(path));
      if (old) {
        requireValue(path === old.path && (old.sha256 || await hash(await io.read(old))) === sha,
          '媒体文件名冲突。Media name conflict.','MEDIA_CONFLICT',409);
      } else {
        io.add(path,bytes,sha);
        uploaded++;
      }
    }
  }
  return {notes_imported:added,cards_imported:byCard.size,notes_skipped_duplicate:skipped,
    media_files_imported:uploaded,replayed_events:count};
}

export async function importApkg(ctx,io,data) {
  try {
    const pkg = readPackage(data);
    if (pkg.media.length > limits.files) throw tooLarge();
    const content = readRows(await initSqlJs(),pkg.db,pkg.modern);
    return await load(ctx,io,pkg,content);
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem('INVALID_APKG','无法解析 Anki 卡包，请尝试本地版。Invalid or unsupported Anki package.');
  }
}
