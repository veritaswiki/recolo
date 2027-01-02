import { Problem, live, requireValue, integer, scheduleOf, strings, uid } from './vault.mjs';
import { hash, utf8, text, limits, tooLarge } from './storage.mjs';
import { pathKey, validPath } from './media.mjs';
import { resolveNoteMedia } from './render.mjs';
import { pack, unpack } from './tar.mjs';

const records = ['snapshot.json','review_events.jsonl','event_retractions.jsonl','rwkv_manifest_ref.json','media/manifest.json'];
const check = ok => requireValue(ok,'备份内容不完整或已损坏。Invalid Recolo backup.','INVALID_BACKUP');
const pathOf = name => name.startsWith('media/') ? name : 'media/' + name;
const json = obj => utf8.encode(JSON.stringify(obj));
const lines = items => utf8.encode(items.map(v => JSON.stringify(v)+'\n').join(''));
const parseLines = bytes => text(bytes).split('\n').filter(Boolean).map(s => JSON.parse(s));

function references(s,files) {
  const available = new Set(files.map(f => f.path.normalize('NFC')));
  const liveDecks = new Set(s.decks.filter(live).map(d => d.uid));
  const refs = new Map();
  for (const n of s.notes) {
    if (!live(n) || !liveDecks.has(n.deck_uid)) continue;
    const {stored,fields,media_refs_json} = resolveNoteMedia(n,available);
    // Native restore also verifies the explicit list in the snapshot. Repair
    // obsolete aliases in the archive without changing the source vault.
    n.media_refs_json = media_refs_json;
    const addRef = path => {
      if (!refs.has(path)) refs.set(path,[]);
      const list = refs.get(path);
      if (list.at(-1) !== n.uid) list.push(n.uid);
    };
    for (const path of stored) {
      requireValue(available.has(path.normalize('NFC')),'Missing media file ' + path,'MISSING_MEDIA');
      addRef(path);
    }
    for (const path of fields) {
      if (available.has(path.normalize('NFC'))) addRef(path);
      else if (!n.anki_guid) requireValue(false,'Missing media file ' + path,'MISSING_MEDIA');
    }
  }
  return {entries:[...refs].map(([rel_path,note_uids]) => ({rel_path,note_uids}))};
}

export async function downloadBackup(ctx,io) {
  const {s,v} = ctx;
  const files = new Map(), index = {format:'recolo.full',version:1,records:[],media:[]};
  async function add(path,data,media=false) {
    files.set(media ? path : 'records/' + path,data);
    (media ? index.media : index.records).push({path,bytes:data.length,sha256:await hash(data)});
  }
  const snapshot = {...s,notes:s.notes.map(n => ({...n}))};
  const manifest = references(snapshot,v.files);
  await add(records[0],json(snapshot));
  await add(records[1],lines(v.events));
  await add(records[2],lines(v.retractions));
  await add(records[3],json({active_scheduler_kind:'fsrs7',model_sha256:null,manifest_sha256:null,
    feature_schema_sha256:null,converter_version:null,state_format_version:1}));
  await add(records[4],json(manifest));
  for (const file of v.files) await add(file.path,await io.read(file),true);
  files.set('backup.json',json(index));
  // Native restore inventories this directory even for a text-only vault.
  return new Response(pack(files,['media']),{headers:{
    'Content-Type':'application/gzip',
    'Content-Disposition':`attachment; filename="recolo-backup-${ctx.iso(ctx.day)}.tar.gz"`,
  }});
}

function unique(rows,field='uid') {
  check(Array.isArray(rows));
  const ids = new Set();
  for (const row of rows) {
    const id = row[field];
    check(typeof id === 'string' && id.length > 0 && id.length <= 128 && !ids.has(id));
    ids.add(id);
  }
  return ids;
}

// Validate the structure before obtaining any object-store keys or committing.
// The old vault is retained on every format, checksum or capacity error.
function validate(s,events,retractions,files) {
  check(s.schema_version === 2 && s.meta.schema_version === 2 && Array.isArray(s.daily_counters));
  integer(s.meta.epoch_day_utc,-1000000,1000000);
  integer(s.meta.day_rollover_hour,0,23);
  check(Number.isSafeInteger(s.meta.hlc_last_ms));
  requireValue(JSON.parse(s.meta.active_scheduler_json).kind === 'fsrs7',
    '请先在本地切换到 FSRS-7 再导出备份。Switch to FSRS-7 before exporting.','UNSUPPORTED_SCHEDULER');
  const presets = unique(s.presets), decks = unique(s.decks), notes = unique(s.notes), cards = unique(s.cards);
  const types = unique(s.note_types.map(t=>t.note_type));
  check(s.presets.some(live) && s.note_types.some(t=>live(t.note_type)));
  for (const p of s.presets) {
    const w = JSON.parse(p.fsrs7_params_json);
    check(Array.isArray(w) && w.length === 34 && w.every(Number.isFinite) && w[25] > 0 && w[26] > 0);
    check(p.desired_retention > 0 && p.desired_retention < 1 && Number.isFinite(p.max_interval_days) && p.max_interval_days > 0);
  }
  // Native SQLite enforces both keys across live and deleted rows. Reject
  // collisions before a restore can replace the current vault.
  const paths = new Set(), slots = new Set();
  const byId = new Map(s.decks.map(d => [d.uid,d]));
  for (const d of s.decks) {
    strings([d.full_path,d.name],2,1024);
    requireValue(!paths.has(d.full_path),'备份含重复卡组路径。Duplicate deck path in backup.','INVALID_BACKUP');
    paths.add(d.full_path);
    check(presets.has(d.preset_uid));
    let depth = 0;
    for (let p = d; p.parent_uid != null; p = byId.get(p.parent_uid)) {
      check(decks.has(p.parent_uid) && ++depth <= 64);
    }
    check(depth === d.depth);
  }
  for (const t of s.note_types) {
    check(['normal','cloze'].includes(t.note_type.kind) && t.fields.length && t.templates.length && t.templates.length <= 100);
    strings([t.note_type.css,...t.fields.map(f=>f.name)],129);
    for (const tpl of t.templates) strings([tpl.name,tpl.qfmt,tpl.afmt]);
  }
  for (const n of s.notes) {
    check(decks.has(n.deck_uid) && types.has(n.note_type_uid));
    strings([n.front_md,n.back_md,n.extra_md]);
    strings(JSON.parse(n.tags_json),200,256);
    const mrefs = strings(JSON.parse(n.media_refs_json),1024,240);
    for (const r of mrefs) check(validPath(r));
    strings(JSON.parse(n.fields_json));
  }
  for (const c of s.cards) {
    check(notes.has(c.note_uid) && decks.has(c.deck_uid) && typeof c.suspended === 'boolean');
    const slot = JSON.stringify([c.note_uid,c.ordinal]);
    check(Number.isSafeInteger(c.ordinal) && c.ordinal >= 0);
    requireValue(!slots.has(slot),'备份中同一笔记的卡片编号重复。Duplicate card ordinal in backup.','INVALID_BACKUP');
    slots.add(slot);
    integer(c.state,0,3);
    integer(c.due_at_ms,0,8640000000000000);
    if (c.fsrs_s) check(Number.isFinite(c.fsrs_s) && c.fsrs_s > 0 && Number.isFinite(c.fsrs_s_fast) && c.fsrs_s_fast > 0 && Number.isFinite(c.fsrs_d) && c.fsrs_d >= 1 && c.fsrs_d <= 10);
  }
  references(s,files);
  const ids = unique(events,'event_uid');
  unique(retractions,'retraction_uid');
  const scheduleKeys = Object.keys(scheduleOf());
  for (const e of events) {
    check(cards.has(e.card_uid) && Number.isSafeInteger(e.reviewed_at_ms) && Number.isSafeInteger(e.day_offset));
    integer(e.rating,1,4);
    if (e.baseline != null) {
      const b = e.baseline;
      check(!e.is_first_review && b.state === e.state_before && Object.keys(b).length === scheduleKeys.length);
      check(scheduleKeys.every(k => Number.isFinite(b[k]) || (k === 'first_review_day' && b[k] === null)));
      check(b.fsrs_s > 0 && b.fsrs_s_fast > 0 && b.fsrs_d >= 1 && b.fsrs_d <= 10);
      integer(b.state,0,3);
      integer(b.review_count,1,Number.MAX_SAFE_INTEGER);
      integer(b.lapses,0,Number.MAX_SAFE_INTEGER);
      for (const ms of [b.last_review_ms,b.due_at_ms,b.fsrs_due_at_ms]) integer(ms,0,8640000000000000);
    }
  }
  for (const r of retractions) check(ids.has(r.target_event_uid));
}

async function readArchive(data) {
  const files = unpack(data);
  const read = path => JSON.parse(text(files.get(path)));
  const index = read('backup.json');
  check(index.format === 'recolo.full' && index.version === 1 && Array.isArray(index.records) && Array.isArray(index.media));
  if (index.media.length > limits.files) throw tooLarge();
  const seen = new Set(['backup.json']);
  for (const group of ['records','media']) {
    for (const item of index[group]) {
      const path = item.path, record = group === 'records';
      check(validPath(path) && (record ? records.includes(path) || /^decks\/.+\.md$/.test(path) : path.startsWith('media/')));
      const entry = record ? 'records/'+path : path;
      const bytes = files.get(entry);
      check(!seen.has(pathKey(entry)) && bytes && bytes.length === item.bytes && await hash(bytes) === item.sha256);
      seen.add(pathKey(entry));
    }
  }
  check(seen.size === files.size && records.every(path => files.has('records/' + path)));
  const snapshot = read('records/' + records[0]);
  const events = parseLines(files.get('records/' + records[1]));
  const retractions = parseLines(files.get('records/' + records[2]));
  check(read('records/' + records[3]).active_scheduler_kind === 'fsrs7');
  const mediaPaths = new Set(index.media.map(m => m.path.normalize('NFC')));
  for (const f of read('records/' + records[4]).entries) check(mediaPaths.has(pathOf(f.rel_path).normalize('NFC')));
  validate(snapshot,events,retractions,index.media);
  return {snapshot,events,retractions,media:index.media.map(m => ({...m,data:files.get(m.path)}))};
}

export async function restoreBackup(ctx,io,data) {
  let parsed;
  try { parsed = await readArchive(data); }
  catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem('INVALID_BACKUP','无法读取备份。Invalid or incomplete Recolo backup.');
  }
  const {snapshot,events,retractions,media} = parsed;
  Object.assign(ctx.v,{snapshot,events,retractions,files:[],instance:uid()});
  delete ctx.v.undo;
  for (const item of media) io.add(item.path,item.data,item.sha256);
  return {restored:true,notes:snapshot.notes.filter(live).length,cards:snapshot.cards.filter(live).length,media_files:media.length};
}
