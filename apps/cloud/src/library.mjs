import { uid, checkRevision, findLive, inDeck, integer, live, materializeModelIds, requireValue, retractReviews, scheduleOf, strings } from './vault.mjs';
import { ordinals, mediaRefs, plain, render } from './render.mjs';
import { DAY } from './fsrs.mjs';

function pathParts(name) {
  requireValue(typeof name === 'string' && name.length <= 512, 'Invalid deck name');
  const parts = name.split('::').map(s => s.trim());
  requireValue(parts.length <= 32 && parts.every(s => s && !/[\x00-\x1f/\\]/.test(s) && s !== '..' && s !== '.'), 'Invalid deck path');
  return parts;
}

export function ensureDeck(ctx, name) {
  const parts = pathParts(name);
  let parent = null;
  for (const [depth, part] of parts.entries()) {
    const path = parts.slice(0, depth + 1).join('::');
    // A deleted deck still owns its path in the native database. Restore
    // only the requested chain, leaving its old notes and siblings deleted.
    // Prefer the live row if an older vault already contains a duplicate.
    let deck = ctx.s.decks.find(d => live(d) && d.full_path === path)
      ?? ctx.s.decks.find(d => d.full_path === path);
    if (!deck || !live(deck)) {
      if (!deck) {
        deck = {uid:uid(), full_path:path, collapsed:false, daily_new_limit:20, daily_review_limit:200};
        ctx.s.decks.push(deck);
      }
      Object.assign(deck,{name:part, depth, parent_uid:parent?.uid ?? null,
        preset_uid:parent?.preset_uid ?? ctx.presets.values().next().value.uid,
        updated_at_ms:ctx.stamp, deleted_at_ms:null});
      ctx.decks.set(deck.uid, deck);
    }
    parent = deck;
  }
  return parent;
}

function remove(row, stamp) {
  row.updated_at_ms = stamp;
  row.deleted_at_ms = stamp;
}

export function deckOperation(ctx, method, p) {
  const {s, stamp} = ctx;
  if (method === 'deck.create') {
    const prefix = p.parent_path && !p.name?.startsWith(p.parent_path + '::') ? p.parent_path + '::' : '';
    const d = ensureDeck(ctx, prefix + (p.name || ''));
    return {deck_uid: d.uid, full_path: d.full_path};
  }
  const d = findLive(s.decks, p.deck_uid, 'Deck');
  if (method === 'deck.set_limits') {
    d.daily_new_limit = integer(p.new_limit, 0, 999999);
    d.daily_review_limit = integer(p.review_limit, 0, 999999);
    d.updated_at_ms = stamp;
    return {ok: true, deck_uid: d.uid, new_limit: d.daily_new_limit, review_limit: d.daily_review_limit};
  }
  const old = d.full_path;
  const subtree = s.decks.filter(x => inDeck(x.full_path, old));
  if (method === 'deck.rename') {
    const parts = pathParts(p.name);
    const name = parts.pop();
    const prefix = parts.length ? parts.join('::') : ctx.decks.get(d.parent_uid)?.full_path;
    requireValue(!prefix || !inDeck(prefix,old), 'A deck cannot contain itself');
    const path = prefix ? prefix + '::' + name : name;
    // Deleted descendants retain parent references and must move too. Check
    // the entire destination against all reserved paths before creating parents.
    const occupied = new Set(s.decks.filter(x => !inDeck(x.full_path,old)).map(x => x.full_path));
    const moves = subtree.map(item => {
      const next = path + item.full_path.slice(old.length);
      requireValue(!occupied.has(next), 'Deck name already exists', 'CONFLICT', 409);
      return {item, next, depth:pathParts(next).length-1};
    });
    d.name = name;
    d.parent_uid = prefix ? ensureDeck(ctx,prefix).uid : null;
    for (const {item,next,depth} of moves) {
      item.full_path = next;
      item.depth = depth;
      item.updated_at_ms = stamp;
    }
    return {ok: true, deck_uid: d.uid, name: d.name, full_path: d.full_path};
  }
  requireValue(method === 'deck.delete');
  for (const deck of subtree) if (live(deck)) remove(deck, stamp);
  const outside = new Map();
  for (const card of ctx.cards) {
    if (!live(ctx.decks.get(card.deck_uid))) remove(card, stamp);
    else if (!outside.has(card.note_uid) || outside.get(card.note_uid).ordinal > card.ordinal) outside.set(card.note_uid, card);
  }
  for (const note of ctx.notes.values()) {
    if (live(ctx.decks.get(note.deck_uid))) continue;
    const sibling = outside.get(note.uid);
    if (sibling) Object.assign(note, {deck_uid: sibling.deck_uid, updated_at_ms: stamp});
    else remove(note, stamp);
  }
  return {ok: true};
}

function blankCard(note, ordinal, stamp) {
  return {uid: uid(), note_uid: note.uid, deck_uid: note.deck_uid, ordinal, ...scheduleOf(),
    suspended: false, buried_until_day: -1, rwkv_due_at_ms: null, updated_at_ms: stamp, deleted_at_ms: null};
}

function cardOrdinals(type, fields) {
  if (type.note_type.kind === 'cloze') return ordinals(fields,type);
  const empty = type.fields.map(()=>'');
  return type.templates.filter(t => {
    const question = values => render(type,values,'',[],t.ord,{afmt:''});
    const {front_html,front_audio} = question(fields);
    if (front_audio.length) return true;
    if (!front_html.replace(/<[^>]+>/g,'').trim() && !/<img\b/.test(front_html)) return false;
    // A label alone is insufficient in a field-driven template. Comparing
    // expansions also handles conditional prompts whose text is all static.
    return !t.qfmt.includes('{{') || front_html !== question(empty).front_html;
  }).map(t => t.ord);
}

function syncCards(ctx, note, type, previous, oldDeck) {
  const targets = cardOrdinals(type, JSON.parse(note.fields_json));
  requireValue(targets.length <= 100, 'Too many cards for one note');
  const siblings = new Map(ctx.s.cards.filter(c => c.note_uid === note.uid).map(c=>[c.ordinal,c]));
  const active = new Map();
  for (const c of siblings.values()) {
    if (live(c) && !targets.includes(c.ordinal)) remove(c,ctx.stamp);
  }
  for (const i of targets) {
    let card = siblings.get(i);
    if (!card) {
      card = blankCard(note,i,ctx.stamp);
      ctx.s.cards.push(card);
    } else if (!live(card)) {
      // An unrelated edit must not reverse an explicit browser deletion.
      if (previous.includes(i)) continue;
      Object.assign(card,{deleted_at_ms:null, deck_uid:note.deck_uid, updated_at_ms:ctx.stamp});
    } else if (card.deck_uid === oldDeck) {
      card.deck_uid = note.deck_uid;
    }
    active.set(i, card);
  }
  return active;
}

function setTags(n, tags, stamp) {
  const unique = [...new Set(strings(tags, 200, 256).map(t => t.trim()).filter(Boolean))];
  n.tags_json = JSON.stringify(unique);
  n.search_norm = [...JSON.parse(n.fields_json).map(plain), ...unique].join(' ').toLowerCase();
  n.updated_at_ms = stamp;
}

export function saveNote(ctx, p) {
  const deck = findLive(ctx.s.decks, p.deck_uid, 'Deck');
  const raw = strings(p.field_values);
  const typeId = p.note_type_uid?.trim() || (raw.length && ordinals([raw[0]]).length
    ? '01900000-0000-7000-8000-000000000003' : '01900000-0000-7000-8000-000000000001');
  const type = ctx.types.get(typeId);
  requireValue(type, 'Note type missing', 'NOT_FOUND', 404);
  requireValue(raw.length <= type.fields.length);
  const fields = type.fields.map((_, i) => raw[i] ?? '');
  const n = p.note_uid ? findLive(ctx.s.notes, p.note_uid, 'Note')
    : {uid: uid(), created_at_ms: ctx.stamp, deleted_at_ms: null, anki_guid: null};
  if (p.note_uid) checkRevision(p.expected_revision, ctx.noteRev(n), 'NOTE');
  const previous = n.note_type_uid === typeId ? cardOrdinals(type, JSON.parse(n.fields_json)) : [];
  const oldDeck = n.deck_uid;
  const existingRefs = n.anki_guid
    ? new Set([
        ...ctx.v.files.map(f => f.path.normalize('NFC')),
        ...JSON.parse(n.media_refs_json || '[]').map(r => (r.startsWith('media/') ? r : 'media/' + r).normalize('NFC')),
      ])
    : null;
  const fieldMedia = existingRefs
    ? mediaRefs(fields).filter(r => existingRefs.has(r.normalize('NFC')))
    : mediaRefs(fields);
  Object.assign(n, {deck_uid: deck.uid, note_kind: type.note_type.kind === 'cloze' ? 'cloze' : 'basic',
    front_md: fields[0] || '', back_md: fields[1] || '', extra_md: fields[2] || '',
    note_type_uid: type.note_type.uid, fields_json: JSON.stringify(fields),
    media_refs_json: JSON.stringify([...new Set([...strings(p.media_refs || []), ...fieldMedia])])});
  setTags(n, p.tags || [], ctx.stamp);
  const active = syncCards(ctx, n, type, previous, oldDeck);
  requireValue(active.size, '没有生成卡片，请检查正面或填空标记。Check the question or cloze markers.');
  if (!p.note_uid) {
    ctx.s.notes.push(n);
    ctx.notes.set(n.uid, n);
  }
  return {revision: ctx.noteRev(n), note_uid: n.uid, card_count: active.size};
}

export function editorOperation(ctx, method, p) {
  if (method === 'editor.save_note') {
    const res = saveNote(ctx, p);
    materializeModelIds(ctx.s.note_types);
    return res;
  }
  if (method === 'editor.check_duplicate') {
    const front = plain(String(p.front || '')).toLowerCase();
    const matches = [...ctx.notes.values()].filter(n => front && n.uid !== p.exclude_note_uid && plain(n.front_md).toLowerCase() === front);
    return {duplicate_count: matches.length, first_note_uid: matches[0]?.uid ?? null,
      first_deck_path: ctx.decks.get(matches[0]?.deck_uid)?.full_path ?? null};
  }
  if (method === 'editor.load_note' || method === 'editor.delete_note') {
    const note = findLive(ctx.s.notes, p.note_uid, 'Note');
    if (method === 'editor.delete_note') {
      checkRevision(p.expected_revision, ctx.noteRev(note), 'NOTE');
      remove(note,ctx.stamp);
      for (const c of ctx.cards) if (c.note_uid === note.uid) remove(c,ctx.stamp);
      return {ok:true};
    }
    const fields = JSON.parse(note.fields_json);
    return {note_uid: note.uid, revision: ctx.noteRev(note), deck_uid: note.deck_uid,
      note_type_uid: note.note_type_uid, tags: JSON.parse(note.tags_json), field_values: fields,
      cloze_ordinals: ordinals(fields,ctx.types.get(note.note_type_uid))};
  }
  const type = ctx.types.get(p.note_type_uid);
  requireValue(type, 'Note type missing', 'NOT_FOUND', 404);
  const ordinal = p.template_ordinal ?? 0;
  if (method === 'editor.preview') {
    const fields = strings(p.field_values);
    const indices = ordinals(fields,type,p.qfmt);
    const active = indices.includes(p.cloze_ordinal) ? p.cloze_ordinal : (indices[0] || 1);
    return {...render(type, fields, ctx.decks.get(p.deck_uid)?.full_path || '', strings(p.tags || []),
      type.note_type.kind === 'cloze' ? active : ordinal, p), active_cloze: active, cloze_ordinals: indices};
  }
  requireValue(method === 'editor.save_template');
  checkRevision(p.expected_revision, ctx.typeRev(type), 'TEMPLATE');
  const template = type.templates.find(t => t.ord === ordinal);
  strings([p.qfmt,p.afmt,p.css ?? '']);
  requireValue(template && p.qfmt.trim() && p.afmt.trim(), 'Both template sides are required');
  const old = structuredClone(type);
  Object.assign(template, {qfmt: p.qfmt, afmt: p.afmt});
  Object.assign(type.note_type, {css: p.css ?? '', updated_at_ms: ctx.stamp});
  // A template may stop generating the last card and later generate it again.
  // The old ordinals distinguish this from an explicit browser deletion.
  for (const n of ctx.notes.values()) {
    if (n.note_type_uid !== type.note_type.uid) continue;
    syncCards(ctx, n, type, cardOrdinals(old, JSON.parse(n.fields_json)), n.deck_uid);
  }
  materializeModelIds(ctx.s.note_types);
  return {ok:true, revision: ctx.typeRev(type)};
}

export function bulk(ctx, p) {
  const ids = new Set(strings(p.card_uids, 5000, 150));
  const cards = ctx.cards.filter(c => ids.has(c.uid));
  const notes = new Set(cards.map(c => ctx.notes.get(c.note_uid)));
  const action = p.action;
  if (action === 'add_tag' || action === 'remove_tag') {
    const tags = String(p.tag || '').split(/[,，\s]+/).filter(Boolean);
    requireValue(tags.length);
    for (const note of notes) {
      const old = JSON.parse(note.tags_json);
      setTags(note, action === 'add_tag' ? [...old,...tags] : old.filter(t => !tags.includes(t)), ctx.stamp);
    }
    return {affected: notes.size};
  }
  if (action === 'move_deck') findLive(ctx.s.decks, p.target_deck_uid, 'Deck');
  if (action === 'reset' && cards.length) {
    const selected = new Set(cards.map(c=>c.uid));
    retractReviews(ctx, e => selected.has(e.card_uid), 'user_delete');
  }
  for (const c of cards) {
    switch (action) {
      case 'move_deck': c.deck_uid = p.target_deck_uid; break;
      case 'suspend': case 'unsuspend': c.suspended = action === 'suspend'; break;
      case 'bury': case 'unbury': c.buried_until_day = action === 'bury' ? Math.max(0,ctx.day) : -1; break;
      case 'delete': remove(c,ctx.stamp); break;
      case 'set_due': {
        const days = integer(p.days ?? 0, 0, 36500);
        c.due_day = ctx.day + days;
        c.due_at_ms = ctx.now + days * DAY;
        c.fsrs_due_at_ms = c.due_at_ms;
        c.rwkv_due_at_ms = null;
        c.buried_until_day = -1;
        if (!c.state) c.state = 2;
        break;
      }
      case 'reset': {
        const blank = blankCard(ctx.notes.get(c.note_uid), c.ordinal, ctx.stamp);
        Object.assign(c, blank, {uid:c.uid, deck_uid:c.deck_uid, suspended:c.suspended});
        break;
      }
      default: requireValue(false, 'Unknown bulk action');
    }
    c.updated_at_ms = ctx.stamp;
  }
  if (action === 'move_deck') {
    for (const note of notes) {
      if (ctx.cards.every(c => c.note_uid !== note.uid || c.deck_uid === p.target_deck_uid)) {
        note.deck_uid = p.target_deck_uid;
        note.updated_at_ms = ctx.stamp;
      }
    }
  }
  return {affected: cards.length};
}
