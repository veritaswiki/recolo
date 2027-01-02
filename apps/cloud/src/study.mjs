import { DAY, project, curve, presetView, advance, interval, clamp } from './fsrs.mjs';
import { checkRevision, cardStates, context, counters, retractReviews, scheduleOf, uid, inDeck, integer, requireValue, canSeed } from './vault.mjs';
import { renderedCard } from './render.mjs';
import { bulk } from './library.mjs';

export function duration(secs, preview = false) {
  const days = secs / 86400;
  const [n, zh, en] = days >= 365 ? [(days / 365).toFixed(1),'年','y'] :
    days >= 1 ? [preview && days < 10 ? Math.round(days*10)/10 : Math.round(days),'天','d'] :
    secs >= 3600 ? [Math.round(secs/3600),'时','h'] : [secs >= 60 ? Math.round(secs/60) : '<1','分','m'];
  return {label_en: n + en, label_zh: n + zh};
}

export function cardInfo(ctx, c) {
  const n = ctx.notes.get(c.note_uid), t = ctx.types.get(n.note_type_uid);
  const template = t.templates.find(item => item.ord === c.ordinal) || t.templates[0];
  const retrievability = c.fsrs_s ? curve(c, JSON.parse(ctx.preset(c).fsrs7_params_json))(ctx.elapsed(c)).recall : null;
  return {
    card_uid: c.uid, note_uid: c.note_uid, deck_uid: c.deck_uid, deck_path: ctx.decks.get(c.deck_uid).full_path,
    note_type_uid: n.note_type_uid, note_type_name: t.note_type.name, template_name: template.name,
    state: cardStates[c.state], ordinal: c.ordinal, reps: c.review_count, lapses: c.lapses, is_leech: c.lapses >= 8,
    suspended: c.suspended, buried: ctx.buried(c), retrievability, stability: c.fsrs_s, difficulty: c.fsrs_d,
    interval_days: c.last_review_ms == null ? null : Math.max(0,(c.due_at_ms - c.last_review_ms) / DAY),
    due_at_ms: c.due_at_ms, created_at_ms: n.created_at_ms, updated_at_ms: Math.max(c.updated_at_ms,n.updated_at_ms),
  };
}

function reserve(path, fresh) {
  if (path.some(d => fresh ? d.new_count >= d.new_left : d.due_count >= d.review_left)) return false;
  for (const d of path) {
    if (fresh) d.new_count++; else d.due_count++;
  }
  return true;
}

function plan(ctx, prefix) {
  const rows = new Map();
  for (const d of ctx.decks.values()) {
    rows.set(d.uid, {
      uid:d.uid, name:d.name, full_path:d.full_path, depth:d.depth, parent_uid:d.parent_uid,
      preset_uid:d.preset_uid, new_limit:d.daily_new_limit, review_limit:d.daily_review_limit,
      own_total_count:0, own_due_count:0, own_new_count:0, total_count:0, due_count:0, new_count:0,
      new_left:d.daily_new_limit, review_left:d.daily_review_limit, ready_ahead:0, new_today:0, reviewed_today:0,
    });
  }
  const ancestors = new Map();
  for (const d of rows.values()) {
    const chain = [];
    for (let item = d; item; item = rows.get(item.parent_uid)) {
      requireValue(!chain.includes(item), 'Cyclic deck hierarchy');
      chain.push(item);
    }
    ancestors.set(d.uid,chain);
  }
  let studied = 0;
  for (const e of ctx.events) {
    if (e.day_offset !== ctx.day) continue;
    studied++;
    for (const d of ancestors.get(e.deck_uid) || []) {
      if (e.is_first_review) d.new_today++; else d.reviewed_today++;
    }
  }
  // Each allowance is limited by the tightest balance on the path. The
  // study-day total above still includes every grade, including first grades.
  for (const path of ancestors.values()) {
    const deck = path[0];
    deck.new_left = Math.max(0,Math.min(...path.map(d=>d.new_limit-d.new_today)));
    deck.review_left = Math.max(0,Math.min(...path.map(d=>d.review_limit-d.reviewed_today)));
  }
  const ordered = [...ctx.cards].sort((a,b) => Number(!a.state) - Number(!b.state) ||
    a.due_at_ms - b.due_at_ms || a.uid.localeCompare(b.uid));
  const queue = [];
  // Committed reviews consume the same limits everywhere. A tentative place
  // in the global queue must not spend a selected sibling's allowance.
  const scoped = prefix ? [] : queue;
  const budget = prefix && new Map([...rows.values()].map(d => [d,{
    new_left:d.new_left, review_left:d.review_left, new_count:0, due_count:0,
  }]));
  for (const c of ordered) {
    const path = ancestors.get(c.deck_uid);
    path[0].own_total_count++;
    for (const d of path) d.total_count++;
    if (c.suspended || ctx.buried(c) || c.due_at_ms > ctx.now) continue;
    const fresh = !c.state;
    if (prefix && inDeck(path[0].full_path,prefix) && reserve(path.map(d=>budget.get(d)),fresh)) scoped.push(c);
    if (!reserve(path,fresh)) continue;
    queue.push(c);
    if (fresh) path[0].own_new_count++; else path[0].own_due_count++;
  }
  const decks = [...rows.values()].sort((a,b) => a.full_path < b.full_path ? -1 : 1);
  return {decks,queue,scoped,studied};
}

function lastReview(ctx) {
  const last = ctx.events.at(-1);
  return last && ctx.cards.some(c => c.uid === last.card_uid && c.last_review_ms === last.reviewed_at_ms) ? last : null;
}

export function state(ctx, p = {}) {
  const {s,v,day,now} = ctx;
  const {decks,queue,scoped,studied} = plan(ctx,p.include_review === false ? null : p.deck_prefix);
  const fresh = queue.filter(c => c.state === 0).length;
  const first = p.include_review === false ? null : scoped[0];
  let active = null;
  if (first) {
    const intervals = [1,2,3,4].map(rating => {
      const secs = project(first, now, rating, ctx.preset(first)).days * 86400;
      return {rating, secs, ...duration(secs, true)};
    });
    active = {...cardInfo(ctx,first), ...renderedCard(ctx, first), revision:ctx.cardRev(first), intervals,
      queue_remaining: {due: scoped.filter(c => c.state === 2).length,
        new: scoped.filter(c => !c.state).length, learning: scoped.filter(c => c.state === 1 || c.state === 3).length}};
  }
  const last = lastReview(ctx);
  return {
    vault_path: 'Recolo · Codex Sites', meta: {...v.prefs, tz_offset_s:ctx.tz, rollover_hour:s.meta.day_rollover_hour,
      active_scheduler:'fsrs7', rwkv_status:'not_loaded', rwkv_model_name:'', rwkv_rebuild_done:0, rwkv_rebuild_total:0},
    study_day: {day_offset:day, day_iso:ctx.iso(day), reset_label:String(s.meta.day_rollover_hour).padStart(2,'0') + ':00',
      studied_today:studied, daily_goal:studied + queue.length || 20},
    totals: {decks:decks.length, notes:ctx.notes.size, cards:ctx.cards.length, events:ctx.events.length,
      due:queue.length - fresh, new:fresh},
    decks, presets:[...ctx.presets.values()].map(presetView),
    note_types:[...ctx.types.values()].map(t => ({
      uid:t.note_type.uid, name:t.note_type.name, kind:t.note_type.kind, css:t.note_type.css, revision:ctx.typeRev(t),
      fields:t.fields.map(f => f.name), templates:t.templates.map(({ord,name,qfmt,afmt}) => ({ordinal:ord,name,qfmt,afmt})),
    })),
    active_card:active, can_undo:!!last, undo_event_uid:last?.event_uid ?? null, can_seed_demo:canSeed(ctx),
  };
}

function commit(ctx, card, p) {
  requireValue(!card.suspended && !ctx.buried(card), 'This card is no longer available', 'STALE_REVIEW', 409);
  const {s,v,stamp,now,day} = ctx;
  const rating = integer(p.rating, 1, 4);
  const preset = ctx.preset(card);
  const {memory, days, elapsed} = project(card, now, rating, preset);
  const due = now + Math.round(days * DAY);
  const first = card.review_count === 0;
  const event = {event_uid:uid(), device_uid:s.meta.device_uid, hlc_ms:stamp, hlc_counter:0,
    card_uid:card.uid, note_uid:card.note_uid, deck_uid:card.deck_uid, preset_uid:preset.uid, reviewed_at_ms:now,
    day_offset:day, duration_ms:integer(p.duration_ms ?? 0,0,4294967295), rating, state_before:card.state,
    is_first_review:first, elapsed_seconds:elapsed * 86400, elapsed_days:elapsed, scheduler_kind:'fsrs7',
    model_sha256:null, feature_schema_ver:1};
  // An Anki card can have a schedule but no revlog. Its first local grade
  // must carry that starting point when the one-step undo cache expires.
  if (!first && card.fsrs_s && !ctx.events.some(e => e.card_uid === card.uid)) {
    event.baseline = scheduleOf(card);
  }
  v.undo = {event:event.event_uid, before:{...card}};
  v.events.push(event);
  const counts = counters([...ctx.events,event]);
  s.daily_counters = counts;
  Object.assign(card, memory, {
    state: rating === 1 ? (card.state < 2 ? 1 : 3) : 2,
    lapses: card.lapses + Number(card.state === 2 && rating === 1), review_count:card.review_count+1,
    first_review_day:first ? day : card.first_review_day, last_review_day:day, last_review_ms:now,
    cum_elapsed_days:card.cum_elapsed_days + elapsed, cum_elapsed_seconds:card.cum_elapsed_seconds + elapsed * 86400,
    last_global_new_seen:counts.at(-1).cum_new_cards_global, last_global_rev_seen:counts.at(-1).cum_reviews_global,
    fsrs_due_at_ms:due, due_at_ms:due, due_day:ctx.getDay(due), updated_at_ms:stamp,
  });
}

export function nextState(e) {
  return e.rating === 1 ? (e.state_before < 2 ? 1 : 3) : 2;
}

// Reconstruct earlier memory after multiple undos or a restore, when the
// fast-path pre-review snapshot is no longer available.
export function replay(ctx, card, events) {
  const memory = scheduleOf();
  let fresh = 0;
  for (const [i,e] of events.entries()) {
    if (e.is_first_review) fresh++;
    if (e.card_uid !== card.uid) continue;
    if (e.baseline) Object.assign(memory,scheduleOf(e.baseline));
    const preset = ctx.presets.get(e.preset_uid) || ctx.preset(card);
    const w = JSON.parse(preset.fsrs7_params_json);
    Object.assign(memory, advance(e.is_first_review ? {} : memory, e.elapsed_days || 0, e.rating, w));
    const due = e.reviewed_at_ms + Math.round(interval(memory,w,preset.desired_retention,preset.max_interval_days) * DAY);
    Object.assign(memory, {state:nextState(e), fsrs_due_at_ms:due, due_at_ms:due, due_day:ctx.getDay(due),
      last_review_ms:e.reviewed_at_ms, last_review_day:e.day_offset, last_global_new_seen:fresh,last_global_rev_seen:i+1});
    if (e.is_first_review) memory.first_review_day = e.day_offset;
    memory.review_count++;
    memory.lapses += Number(e.rating === 1 && e.state_before === 2);
    memory.cum_elapsed_days += e.elapsed_days || 0;
    memory.cum_elapsed_seconds += e.elapsed_seconds || 0;
  }
  return memory;
}

function undo(ctx, p) {
  const {v,stamp} = ctx;
  const e = lastReview(ctx);
  checkRevision(p.expected_event_uid, e?.event_uid, 'REVIEW');
  requireValue(e, 'No review to undo', 'NO_UNDO');
  const card = ctx.cards.find(c => c.uid === e.card_uid);
  const before = v.undo?.event === e.event_uid ? v.undo.before :
    e.baseline ? scheduleOf(e.baseline) : replay(ctx,card,ctx.events.slice(0,-1));
  // A move, suspension or bury that followed the grade is a separate action.
  Object.assign(card, before, {deck_uid:card.deck_uid, suspended:card.suspended,
    buried_until_day:card.buried_until_day, updated_at_ms:stamp});
  retractReviews(ctx, event => event === e, 'undo');
  return {undone_card_uid:card.uid};
}

function custom(ctx,p) {
  const deck = p.deck_uid && p.deck_uid !== 'all' ? ctx.decks.get(p.deck_uid) : null;
  const prefix = deck?.full_path || p.deck_prefix || '';
  requireValue(!p.deck_uid || p.deck_uid === 'all' || deck, 'Deck not found', 'NOT_FOUND', 404);
  let affected = 0;
  if (p.mode === 'increase_limits') {
    for (const d of ctx.decks.values()) {
      if (prefix && prefix !== d.full_path) continue;
      d.daily_new_limit = Math.min(999999,d.daily_new_limit + integer(p.extra_new ?? 10,0,999999));
      d.daily_review_limit = Math.min(999999,d.daily_review_limit + integer(p.extra_review ?? 50,0,999999));
      d.updated_at_ms = ctx.stamp;
      affected++;
    }
  } else {
    const ahead = p.mode === 'study_ahead';
    requireValue(ahead || p.mode === 'preview_lapsed', 'Invalid custom study mode');
    const since = ctx.now - integer(p.days ?? 7, 1, 90) * DAY;
    const until = ctx.now + integer(p.ahead_days ?? 3, 1, 365) * DAY;
    const lapsed = new Set(ctx.events.filter(e => e.rating === 1 && e.reviewed_at_ms >= since).map(e => e.card_uid));
    const matches = ctx.cards.filter(c => !c.suspended && inDeck(ctx.decks.get(c.deck_uid).full_path,prefix) &&
      (ahead ? c.state && c.due_at_ms > ctx.now && c.due_at_ms <= until : c.lapses || lapsed.has(c.uid)));
    matches.sort((a,b) => (ahead ? 0 : b.lapses - a.lapses) || a.due_at_ms - b.due_at_ms);
    const selected = matches.slice(0,clamp(p.count ?? 20,1,200));
    affected = bulk(ctx,{action:'set_due',days:0,card_uids:selected.map(c => c.uid)}).affected;
  }
  return {mode:p.mode, affected};
}

export function review(ctx, method, p) {
  let extra = {};
  if (method === 'review.undo') extra = undo(ctx,p);
  else if (method === 'review.custom_study') extra = custom(ctx,p);
  else {
    const card = ctx.cards.find(c => c.uid === p.card_uid);
    checkRevision(p.expected_revision, card && ctx.cardRev(card), 'REVIEW');
    requireValue(card, 'Card not found', 'NOT_FOUND', 404);
    if (method === 'review.render') return renderedCard(ctx,card,{typed_answer:p.typed_answer});
    if (method === 'review.commit') commit(ctx,card,p);
    else if (method === 'review.bury') card.buried_until_day = Math.max(0,ctx.day);
    else if (method === 'review.suspend') {
      requireValue(p.suspended == null || typeof p.suspended === 'boolean');
      card.suspended = p.suspended ?? true;
    }
    else requireValue(false);
    card.updated_at_ms = ctx.stamp;
  }
  return {...state(context(ctx.v,ctx.now,ctx.tz),{deck_prefix:p.deck_prefix}), ...extra};
}
