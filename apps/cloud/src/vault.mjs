import { DAY, clamp } from './fsrs.mjs';
import demo from '../demo.generated.json' with { type: 'json' };

export const defaults = JSON.parse(demo.snapshot.presets[0].fsrs7_params_json);
export const MODEL_ID_BASE = 1700000000000;
export const validModelId = id => Number.isSafeInteger(id) && id > 0;
export const uid = () => crypto.randomUUID();
export const live = row => row.deleted_at_ms == null;
export const inDeck = (path, prefix) => !prefix || path === prefix || path.startsWith(prefix + '::');
export const dayISO = day => new Date(day * DAY).toISOString().slice(0, 10);
export const dayAt = (ms, offset, rollover) => Math.floor((ms + offset * 1000 - rollover * 3600000) / DAY);
export const cardStates = ['new', 'learning', 'review', 'relearning'];

export function modelIds(types, extraReserved = null) {
  const byUid = new Map();
  const entries = types instanceof Map ? types.values() : types;
  for (const t of entries) {
    if (t && live(t.note_type) && !byUid.has(t.note_type.uid)) byUid.set(t.note_type.uid, t);
  }
  const ids = new Map(), used = new Set();
  const ordered = [...byUid.keys()].sort();
  for (const id of ordered) {
    const mid = byUid.get(id).note_type.anki_mid;
    if (!validModelId(mid) || used.has(mid)) continue;
    ids.set(id, mid);
    used.add(mid);
  }
  let next = MODEL_ID_BASE;
  for (const id of ordered) {
    if (ids.has(id)) continue;
    while (used.has(next) || extraReserved?.has(next)) next++;
    ids.set(id, next);
    used.add(next++);
  }
  return ids;
}

export function allocateModelId(reserved) {
  let next = MODEL_ID_BASE;
  while (reserved.has(next)) next++;
  reserved.add(next);
  return next;
}

export function materializeModelIds(noteTypes) {
  const liveMap = new Map(), deletedReserved = new Set();
  for (const t of noteTypes) {
    if (live(t.note_type)) liveMap.set(t.note_type.uid, t);
    else if (validModelId(t.note_type.anki_mid)) deletedReserved.add(t.note_type.anki_mid);
  }
  const assigned = modelIds(liveMap, deletedReserved);
  for (const [id, mid] of assigned) {
    const nt = liveMap.get(id).note_type;
    if (nt.anki_mid !== mid) nt.anki_mid = mid;
  }
  return assigned;
}

// The scheduling projection has no card identity, deck or suspension flags.
// Only these fields can be restored from a history-free card's first grade.
const newSchedule = {
  state:0, fsrs_s:null, fsrs_s_fast:null, fsrs_d:null, fsrs_due_at_ms:0, due_at_ms:0, due_day:0,
  review_count:0, lapses:0, last_review_ms:null, last_review_day:null, first_review_day:null,
  last_global_new_seen:0, last_global_rev_seen:0, cum_elapsed_days:0, cum_elapsed_seconds:0,
};
export function scheduleOf(card) {
  const result = {...newSchedule};
  if (card) for (const key of Object.keys(result)) result[key] = card[key] ?? result[key];
  return result;
}

export class Problem extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function requireValue(condition, message = 'Invalid parameters', code = 'INVALID_PARAMS', status = 400) {
  if (!condition) throw new Problem(code, message, status);
}
export function integer(n, low, high) {
  requireValue(Number.isSafeInteger(n) && n >= low && n <= high, `Expected an integer in ${low}–${high}`);
  return n;
}
export function strings(items, limit = 128, max = 65536) {
  requireValue(Array.isArray(items) && items.length <= limit && items.every(x => typeof x === 'string' && x.length <= max && !x.includes('\0')));
  return items;
}
export function checkRevision(expected, actual, kind) {
  requireValue(expected == null || expected === actual, '内容已更新，请保留草稿并重新打开。This item has changed.', 'STALE_' + kind, 409);
}
export function findLive(rows, id, name) {
  const row = rows.find(x => x.uid === id && live(x));
  requireValue(row, name + ' not found', 'NOT_FOUND', 404);
  return row;
}

export function freshVault(now, tz, withDemo = false) {
  const s = structuredClone(demo.snapshot);
  const day = dayAt(now, tz, s.meta.day_rollover_hour);
  const prefs = {language: 'zh', theme: 'light', reduced_motion: false, follow_system_zone: true, tz_offset_s: tz};
  const value = {snapshot: s, events: [], retractions: [], files: [], prefs, instance: uid(), lastMutation: now};
  if (withDemo) {
    // Preserve the native history's relative study days and local wall times.
    const delta = (day - demo.day - s.meta.epoch_day_utc) * DAY - tz * 1000;
    value.events = structuredClone(demo.events);
    for (const row of [s.meta, ...s.cards, ...s.notes, ...s.decks, ...s.presets, ...value.events]) {
      for (const k of Object.keys(row)) {
        if (k.endsWith('_ms') && k !== 'duration_ms' && row[k] > 0) row[k] += delta;
      }
    }
    value.files.push({path: 'media/chime.wav', key: null, bytes: atob(demo.chime).length});
    materializeModelIds(s.note_types);
  } else {
    s.cards = [];
    s.decks = [];
    s.notes = [];
    s.daily_counters = [];
    s.presets[0].uid = uid();
    s.presets[0].updated_at_ms = now;
    for (const t of s.note_types) t.note_type.anki_mid = null;
  }
  Object.assign(s.meta, {vault_uid: uid(), device_uid: uid(), epoch_day_utc: day - (withDemo ? demo.day : 0),
    hlc_last_ms: now, hlc_last_counter: 0});
  return value;
}

export function demoChime() {
  return Uint8Array.from(atob(demo.chime), c => c.charCodeAt(0));
}

export const canSeed = ctx => !ctx.decks.size && !ctx.s.notes.length && !ctx.v.files.length && !ctx.v.events.length;

export function effectiveEvents(v) {
  const removed = new Set(v.retractions.map(r => r.target_event_uid));
  return v.events.filter(e => !removed.has(e.event_uid));
}

export function counters(events) {
  const counts = new Map();
  for (const e of events) {
    const day = e.day_offset;
    if (!counts.has(day)) counts.set(day, {day_offset: day, new_cards_today: 0, reviews_today: 0});
    const row = counts.get(day);
    row.new_cards_today += Number(e.is_first_review);
    row.reviews_today++;
  }
  let total = 0, learned = 0;
  return [...counts.values()].sort((a,b) => a.day_offset - b.day_offset).map(row => ({
    ...row, cum_new_cards_global: learned += row.new_cards_today, cum_reviews_global: total += row.reviews_today,
  }));
}

// Keep the raw log for full backups. All projections and Anki use only the
// remaining effective events, so a repeated reset cannot retract an event twice.
export function retractReviews(ctx, matches, reason) {
  const {v,s,stamp,now} = ctx;
  let count = 0;
  const remaining = ctx.events.filter(e => {
    if (!matches(e)) return true;
    v.retractions.push({retraction_uid:uid(), target_event_uid:e.event_uid, device_uid:s.meta.device_uid,
      hlc_ms:stamp, hlc_counter:count++, reason, created_at_ms:now});
    if (v.undo?.event === e.event_uid) delete v.undo;
    return false;
  });
  if (!count) return;
  s.meta.hlc_last_ms = stamp;
  s.meta.hlc_last_counter = count-1;
  s.daily_counters = counters(remaining);
  if (reason !== 'user_delete') return;

  // Retracting an earlier review shifts subsequent global positions. Preserve
  // manual due dates and any unrelated pre-grade snapshot used by undo.
  const cards = new Map(ctx.cards.map(c=>[c.uid,c]));
  let fresh = 0;
  for (const [i,e] of remaining.entries()) {
    if (e.is_first_review) fresh++;
    const card = cards.get(e.card_uid);
    const before = v.undo?.before;
    for (const c of [card,before]) {
      if (c?.uid !== e.card_uid || c.last_review_ms !== e.reviewed_at_ms) continue;
      c.last_global_new_seen = fresh;
      c.last_global_rev_seen = i+1;
    }
  }
}

// Per-request indexes are never global. Revision tokens also change on restore.
export function context(v, now, clientOffset) {
  const s = v.snapshot;
  const tz = v.prefs.follow_system_zone ? (clientOffset ?? v.prefs.tz_offset_s) : v.prefs.tz_offset_s;
  const epoch = s.meta.epoch_day_utc;
  const getDay = ms => dayAt(ms, tz, s.meta.day_rollover_hour) - epoch;
  const day = getDay(now);
  const index = rows => new Map(rows.filter(live).map(r => [r.uid, r]));
  const decks = index(s.decks), notes = index(s.notes), presets = index(s.presets);
  const types = new Map(s.note_types.filter(t => live(t.note_type)).map(t => [t.note_type.uid, t]));
  const cards = s.cards.filter(c => live(c) && notes.has(c.note_uid) && decks.has(c.deck_uid));
  const events = effectiveEvents(v);
  const stamp = Math.max(now, v.lastMutation + 1, s.meta.hlc_last_ms + 1);
  const noteRev = note => [v.instance, note.uid, note.updated_at_ms].join('/');
  const typeRev = t => [v.instance, t.note_type.uid, t.note_type.updated_at_ms].join('/');
  const cardRev = c => {
    const n = notes.get(c.note_uid);
    return [noteRev(n), typeRev(types.get(n.note_type_uid)), c.uid, c.updated_at_ms, c.last_review_ms, c.review_count].join('/');
  };
  const buried = c => c.buried_until_day >= 0 && c.buried_until_day >= day;
  return {v,s,now,stamp,tz,epoch,day,getDay,decks,notes,presets,types,cards,events,noteRev,typeRev,cardRev,buried,
    iso: x => dayISO(epoch+x), preset: c => presets.get(decks.get(c.deck_uid).preset_uid) || presets.values().next().value,
    elapsed: c => c.last_review_ms == null ? 0 : clamp((now - c.last_review_ms) / DAY, 0, 3650000),
  };
}
